import { Buffer } from '#bytes'
import { fs } from '#fs'

import { SessionError } from '../contracts/diagnostic.ts'
import type { ReadOptions } from '../contracts/provider.ts'
import type { ZstdLimits } from './binary.ts'
import { ioError, positiveLimit } from './paths.ts'
import { parseNative } from './value.ts'

const decoder = new TextDecoder('utf-8', { fatal: true })

export interface NativeLine {
  readonly position: number
  readonly native: unknown
  readonly text?: string
  readonly bytes?: readonly number[]
  readonly malformed?: boolean
}
function asBuffer(chunk: Uint8Array): Buffer {
  return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
}
async function* asBuffers(source: AsyncIterable<Uint8Array>, signal?: AbortSignal): AsyncGenerator<Buffer> {
  for await (const chunk of source) {
    signal?.throwIfAborted()
    yield asBuffer(chunk)
  }
}
async function* chunks(
  path: string,
  compressed: boolean,
  signal?: AbortSignal,
  readSize = 262144,
  zstdOptions?: ZstdLimits,
): AsyncGenerator<Buffer> {
  if (zstdOptions?.maxDecompressedBytes !== undefined)
    positiveLimit(zstdOptions.maxDecompressedBytes, 512 * 1024 * 1024)
  if (zstdOptions?.maxCompressionRatio !== undefined)
    positiveLimit(zstdOptions.maxCompressionRatio, 100)
  const decode = compressed ? (await import('./binary.ts')).zstdChunks : undefined
  signal?.throwIfAborted()
  const source = fs.readStream(path, {
    highWaterMark: readSize,
    ...(signal === undefined ? {} : { signal }),
  })
  try {
    if (decode === undefined) {
      yield* asBuffers(source, signal)
      return
    }
    yield* decode(asBuffers(source, signal), zstdOptions)
  }
  catch (error) {
    if (signal?.aborted)
      throw signal.reason
    ioError(error, path)
  }
}
function line(bytes: Buffer, position: number, decoded?: string): NativeLine | undefined {
  let first = 0
  while (first < bytes.length) {
    const byte = bytes[first]!
    if (byte !== 9 && byte !== 10 && byte !== 13 && byte !== 32)
      break
    first++
  }
  if (first === bytes.length)
    return
  let text: string
  try {
    text = decoded ?? decoder.decode(bytes)
  }
  catch {
    return {
      position,
      native: { native_bytes: [...bytes] },
      bytes: [...bytes],
      malformed: true,
    }
  }
  try {
    return { position, native: parseNative(text), text }
  }
  catch {
    return { position, native: text, text, malformed: true }
  }
}
export function jsonLines(
  path: string,
  compressed: boolean,
  options: ReadOptions = {},
): AsyncGenerator<NativeLine> {
  return jsonLinesFrom(chunks(path, compressed, options.signal, 262144, options), options)
}
/** Shared bounded framing for files and caller-owned byte streams. */
export async function* jsonLinesFrom(
  source: AsyncIterable<Uint8Array>,
  options: ReadOptions = {},
): AsyncGenerator<NativeLine> {
  const limit = positiveLimit(options.maxRecordBytes, 16 * 1024 * 1024)
  let pending: Buffer[] = []
  let size = 0
  let position = 1
  options.signal?.throwIfAborted()
  for await (const bytes of source) {
    options.signal?.throwIfAborted()
    const chunk = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let start = 0
    let batch: string | undefined
    let textOffset = 0
    let batchEnd = 0
    let attempted = false
    while (start < chunk.length) {
      options.signal?.throwIfAborted()
      // Only already acquired complete lines; a bad batch falls back to exact per-row byte evidence.
      if (options.batchDecode === true && !attempted && pending.length === 0 && chunk.length <= 262144) {
        attempted = true
        batchEnd = chunk.lastIndexOf(10) + 1
        if (batchEnd > start) {
          try {
            batch = decoder.decode(chunk.subarray(start, batchEnd))
          }
          catch { /* The original line decoder owns malformed byte evidence. */ }
        }
      }
      const newline = chunk.indexOf(10, start)
      const end = newline < 0 ? chunk.length : newline + 1
      const part = chunk.subarray(start, end)
      size += part.length
      if (size > limit) {
        throw new SessionError(
          'CorruptedSession',
          `record ${position} exceeds ${limit} bytes`,
        )
      }
      // A caller-owned stream may reuse its buffer when the next chunk is requested.
      const completeInChunk = newline >= 0 && pending.length === 0
      if (!completeInChunk)
        pending.push(Buffer.from(part))
      if (newline >= 0) {
        const recordBytes = completeInChunk ? part : Buffer.concat(pending, size)
        let decoded: string | undefined
        if (batch !== undefined && end <= batchEnd) {
          const firstDecodedLine = textOffset === 0
          const textEnd = batch.indexOf('\n', textOffset) + 1
          decoded = batch.slice(textOffset, textEnd)
          textOffset = textEnd
          // TextDecoder drops a leading BOM on each physical row in the existing reader.
          if (!firstDecodedLine && decoded.charCodeAt(0) === 0xFEFF)
            decoded = decoded.slice(1)
        }
        const record = line(recordBytes, position++, decoded)
        if (record)
          yield record
        pending = []
        size = 0
      }
      start = end
    }
  }
  if (size) {
    const record = line(Buffer.concat(pending, size), position)
    if (record)
      yield record
  }
}
const HEADER_DEFAULT_BUDGET = 65536
const HEADER_INITIAL_READ = 8192
const HEADER_POOL_MAX = 32
const headerPool: Buffer[] = []

function countNewlines(data: Buffer, start: number, end: number, limit: number): number {
  let count = 0
  let pos = start
  while (count < limit && pos < end) {
    const idx = data.indexOf(10, pos)
    if (idx < 0 || idx >= end)
      break
    count++
    pos = idx + 1
  }
  return count
}

function parseHeaderLines(
  data: Buffer,
  complete: boolean,
  acceptLine?: (bytes: Buffer, hasRecord: boolean) => boolean,
): unknown[] {
  const records: unknown[] = []
  let start = 0
  for (let position = 1; position <= 8 && start < data.length; position++) {
    const newline = data.indexOf(10, start)
    if (newline < 0 && !complete)
      break
    const end = newline < 0 ? data.length : newline + 1
    const slice = data.subarray(start, end)
    if (acceptLine === undefined || acceptLine(slice, records.length > 0)) {
      const record = line(slice, position)
      // Keep malformed physical heads so identification cannot certify a later record instead.
      if (record)
        records.push(record.native)
    }
    start = end
  }
  return records
}

/** Bounded prefix only; a truncated final header line is never parsed as a complete record. */
export async function header(
  path: string,
  compressed: boolean,
  budget = HEADER_DEFAULT_BUDGET,
  signal?: AbortSignal,
  acceptLine?: (bytes: Buffer, hasRecord: boolean) => boolean,
): Promise<unknown[]> {
  const limit = positiveLimit(budget, HEADER_DEFAULT_BUDGET)
  signal?.throwIfAborted()
  if (!compressed) {
    const pooled = limit === HEADER_DEFAULT_BUDGET ? headerPool.pop() : undefined
    const buf = pooled ?? Buffer.allocUnsafe(limit)
    let handle
    try {
      handle = await fs.open(path)
    }
    catch (error) {
      if (limit === HEADER_DEFAULT_BUDGET && headerPool.length < HEADER_POOL_MAX)
        headerPool.push(buf)
      if (signal?.aborted)
        throw signal.reason
      ioError(error, path)
    }
    try {
      let size = 0
      let complete = true
      let newlines = 0
      // Read a small initial window first; most JSONL headers fit well within 8 KiB.
      let target = Math.min(limit, HEADER_INITIAL_READ)
      while (size < limit && newlines < 8) {
        signal?.throwIfAborted()
        const { bytesRead } = await handle.read(buf, size, target - size, size)
        if (bytesRead === 0)
          break
        const nextSize = size + bytesRead
        newlines += countNewlines(buf, size, nextSize, 8 - newlines)
        size = nextSize
        if (size >= limit) {
          complete = false
          break
        }
        if (size >= target)
          target = limit
      }
      return parseHeaderLines(buf.subarray(0, size), complete, acceptLine)
    }
    catch (error) {
      if (signal?.aborted)
        throw signal.reason
      ioError(error, path)
    }
    finally {
      if (limit === HEADER_DEFAULT_BUDGET && headerPool.length < HEADER_POOL_MAX)
        headerPool.push(buf)
      await handle.close()
    }
  }
  const parts: Buffer[] = []
  let size = 0
  let complete = true
  let newlines = 0
  // The header prefix is bounded by limit; full-session reads keep the default chunk size.
  for await (const chunk of chunks(path, true, signal, limit)) {
    const take = Math.min(chunk.length, limit - size)
    const slice = chunk.subarray(0, take)
    parts.push(slice)
    size += take
    newlines += countNewlines(slice, 0, slice.length, 8 - newlines)
    if (size >= limit) {
      complete = false
      break
    }
    if (newlines >= 8)
      break
  }
  const data = parts.length === 1 ? parts[0]! : Buffer.concat(parts, size)
  return parseHeaderLines(data, complete, acceptLine)
}

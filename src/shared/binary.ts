import XXH from 'xxhashjs'

import { Buffer } from '#bytes'
import { nativeZstdDecompress } from '#zstd'

import { SessionError } from '../contracts/diagnostic.ts'
import { positiveLimit } from '../contracts/provider.ts'

const DEFAULT_MAX_DECOMPRESSED_BYTES = 512 * 1024 * 1024
const DEFAULT_MAX_COMPRESSION_RATIO = 100
const DEFAULT_RATIO_GRACE_BYTES = 1024 * 1024
const MAX_SKIPPABLE_FRAMES = 1024
const MAX_WINDOW_LOG = 25 // 32 MiB

export interface ZstdLimits {
  readonly maxDecompressedBytes?: number
  readonly maxCompressionRatio?: number
  readonly ratioGraceBytes?: number
}

function nonNegativeLimit(value: number | undefined, fallback: number): number {
  const limit = value ?? fallback
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new RangeError('resource limits must be non-negative safe integers')
  return limit
}

/**
 * Adapter for the established pure-JS XXH64 implementation; no hashing algorithm lives here.
 * Streaming input must stay a Buffer: the library's ArrayBuffer path was measured to hash
 * incrementally fed spans differently from the same bytes fed as Buffers.
 */
export class ContentHash {
  readonly #hash = XXH.h64(0)
  update(data: Buffer): void {
    this.#hash.update(data)
  }

  digest(): bigint {
    return BigInt(`0x${this.#hash.digest().toString(16)}`)
  }
}

class ByteReader {
  readonly #source: AsyncIterator<Buffer>
  #chunk: Buffer = Buffer.alloc(0)
  #offset = 0
  #bytesRead = 0
  constructor(source: AsyncIterable<Buffer>) {
    this.#source = source[Symbol.asyncIterator]()
  }

  get bytesRead(): number {
    return this.#bytesRead
  }

  async read(size: number, eof = false): Promise<Buffer | undefined> {
    const parts: Buffer[] = []
    let count = 0
    while (count < size) {
      if (this.#offset === this.#chunk.length) {
        const next = await this.#source.next()
        if (next.done) {
          if (eof && count === 0)
            return
          throw new SessionError(
            'CorruptedSession',
            'truncated Zstandard frame',
          )
        }
        this.#chunk = next.value
        this.#offset = 0
      }
      const take = Math.min(size - count, this.#chunk.length - this.#offset)
      parts.push(this.#chunk.subarray(this.#offset, this.#offset + take))
      this.#offset += take
      this.#bytesRead += take
      count += take
    }
    return Buffer.concat(parts, size)
  }

  async close() {
    await this.#source.return?.()
  }
}

function classifyNativeZstdError(error: unknown): SessionError {
  if (error instanceof SessionError)
    return error
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ZSTD_error_checksum_wrong')
    return new SessionError('CorruptedSession', 'Zstandard content checksum mismatch', { cause: error })
  if (code === 'ZSTD_error_dstSize_tooSmall' || code === 'ZSTD_error_srcSize_wrong')
    return new SessionError('CorruptedSession', 'Zstandard decoded size exceeds declared frame content size', { cause: error })
  if (code === 'ZSTD_error_dictionary_wrong' || code === 'ZSTD_error_dictionary_corrupted')
    return new SessionError('UnsupportedSchema', 'dictionary-compressed Zstandard frame is unsupported', { cause: error })
  if (code === 'ZSTD_error_frameParameter_windowTooLarge')
    return new SessionError('UnsupportedSchema', 'Zstandard window exceeds 32 MiB or declared frame size exceeds 4 GiB', { cause: error })
  if (code === 'ZSTD_error_frameParameter_unsupported')
    return new SessionError('UnsupportedSchema', 'reserved Zstandard frame flags', { cause: error })
  if (code === 'Z_BUF_ERROR')
    return new SessionError('CorruptedSession', 'truncated Zstandard frame', { cause: error })
  return new SessionError('CorruptedSession', 'invalid Zstandard block', { cause: error })
}

/**
 * Zero-copy Zstandard frame/block header validator for native streaming decompression.
 * Inspects frame magic, descriptor, window, dictionary, declared content size, skippable frame
 * count and block headers without copying block payloads, then yields original chunks intact.
 */
async function* nativeZstdChunks(
  source: AsyncIterable<Buffer>,
  maxDecompressed: bigint,
  maxRatio: bigint,
  ratioGrace: bigint,
  decompress: NonNullable<typeof nativeZstdDecompress>,
): AsyncGenerator<Buffer> {
  type State = 'magic' | 'skip_len' | 'skip_data' | 'descriptor' | 'header_rest' | 'block_head' | 'block_data' | 'checksum'
  let state: State = 'magic'
  const scratch = Buffer.allocUnsafe(16)
  let scratchLen = 0
  let need = 4
  let skipRemaining = 0
  let skippableFrames = 0
  let single = false
  let flag = 0
  let dictBytes = 0
  let sizeBytes = 0
  let hasChecksum = false
  let lastBlock = false
  let bytesRead = 0
  let totalDecodedBytes = 0n
  let declaredBytes = 0n
  let sourceFailed = false

  const validateChunk = (chunk: Buffer): Buffer[] => {
    let offset = 0
    let sliceStart = 0
    let slices: Buffer[] | undefined
    const markFrameEnd = (): void => {
      state = 'magic'
      need = 4
      // Split concatenated frames at their exact boundary so Node 22.15–22.18 zlib
      // never drops trailing frames in the same input chunk.
      if (offset < chunk.length) {
        slices ??= []
        slices.push(chunk.subarray(sliceStart, offset))
        sliceStart = offset
      }
    }
    while (offset < chunk.length) {
      if (state === 'skip_data' || state === 'block_data' || state === 'checksum') {
        const take = Math.min(skipRemaining, chunk.length - offset)
        offset += take
        skipRemaining -= take
        if (skipRemaining === 0) {
          if (state === 'skip_data' || state === 'checksum') {
            markFrameEnd()
          }
          else if (lastBlock) {
            if (hasChecksum) {
              state = 'checksum'
              skipRemaining = 4
            }
            else {
              markFrameEnd()
            }
          }
          else {
            state = 'block_head'
            need = 3
          }
        }
        continue
      }

      let data: Buffer
      let pos: number
      if (scratchLen === 0 && chunk.length - offset >= need) {
        data = chunk
        pos = offset
        offset += need
      }
      else {
        const take = Math.min(need - scratchLen, chunk.length - offset)
        chunk.copy(scratch, scratchLen, offset, offset + take)
        scratchLen += take
        offset += take
        if (scratchLen < need)
          break
        data = scratch
        pos = 0
        scratchLen = 0
      }

      if (state === 'magic') {
        const code = data.readUInt32LE(pos)
        if ((code & 0xFFFFFFF0) === 0x184D2A50) {
          if (++skippableFrames > MAX_SKIPPABLE_FRAMES) {
            throw new SessionError(
              'CorruptedSession',
              'Zstandard skippable frame count exceeds limit',
            )
          }
          state = 'skip_len'
          need = 4
          continue
        }
        if (code !== 0xFD2FB528) {
          throw new SessionError(
            'CorruptedSession',
            'invalid Zstandard frame magic',
          )
        }
        state = 'descriptor'
        need = 1
      }
      else if (state === 'skip_len') {
        skipRemaining = data.readUInt32LE(pos)
        if (skipRemaining === 0)
          markFrameEnd()
        else
          state = 'skip_data'
      }
      else if (state === 'descriptor') {
        const descriptor = data[pos]!
        single = (descriptor & 32) !== 0
        flag = descriptor >>> 6
        const dictFlag = descriptor & 3
        hasChecksum = (descriptor & 4) !== 0
        if (descriptor & 8) {
          throw new SessionError(
            'UnsupportedSchema',
            'reserved Zstandard frame flags',
          )
        }
        dictBytes = dictFlag === 3 ? 4 : dictFlag
        sizeBytes = flag ? 1 << flag : single ? 1 : 0
        const rest = (single ? 0 : 1) + dictBytes + sizeBytes
        if (rest === 0) {
          state = 'block_head'
          need = 3
        }
        else {
          state = 'header_rest'
          need = rest
        }
      }
      else if (state === 'header_rest') {
        let cursor = pos
        const wd = single ? undefined : data[cursor++]!
        for (let i = 0; i < dictBytes; i++) {
          if (data[cursor + i] !== 0) {
            throw new SessionError(
              'UnsupportedSchema',
              'dictionary-compressed Zstandard frame is unsupported',
            )
          }
        }
        cursor += dictBytes
        let contentSize = 0n
        for (let i = sizeBytes - 1; i >= 0; i--)
          contentSize = (contentSize << 8n) | BigInt(data[cursor + i]!)
        if (flag === 1)
          contentSize += 256n
        const base = wd !== undefined ? 2 ** (10 + (wd >>> 3)) : 0
        const window = single
          ? contentSize
          : BigInt(base + (base / 8) * (wd! & 7))
        if (window > 33554432n || contentSize > 4294967295n) {
          throw new SessionError(
            'UnsupportedSchema',
            'Zstandard window exceeds 32 MiB or declared frame size exceeds 4 GiB',
          )
        }
        if (sizeBytes > 0) {
          declaredBytes += contentSize
          if (totalDecodedBytes + contentSize > maxDecompressed || declaredBytes > maxDecompressed) {
            throw new SessionError(
              'CorruptedSession',
              `Zstandard decompressed size exceeds ${maxDecompressed} bytes`,
            )
          }
        }
        state = 'block_head'
        need = 3
      }
      else if (state === 'block_head') {
        const bits = data.readUIntLE(pos, 3)
        lastBlock = (bits & 1) !== 0
        const type = (bits >>> 1) & 3
        const length = bits >>> 3
        if (type === 3 || length > 131072) {
          throw new SessionError(
            'CorruptedSession',
            'invalid Zstandard block header',
          )
        }
        skipRemaining = type === 1 ? 1 : length
        if (skipRemaining === 0) {
          if (lastBlock) {
            if (hasChecksum) {
              state = 'checksum'
              skipRemaining = 4
            }
            else {
              markFrameEnd()
            }
          }
          else {
            state = 'block_head'
            need = 3
          }
        }
        else {
          state = 'block_data'
        }
      }
    }
    if (slices === undefined)
      return [chunk]
    if (sliceStart < chunk.length)
      slices.push(chunk.subarray(sliceStart))
    return slices
  }

  async function* validated(): AsyncGenerator<Buffer> {
    const iterator = source[Symbol.asyncIterator]()
    try {
      for (;;) {
        let next: IteratorResult<Buffer>
        try {
          next = await iterator.next()
        }
        catch (error) {
          sourceFailed = true
          throw error
        }
        if (next.done)
          break
        const chunk = next.value
        if (chunk.length === 0)
          continue
        const slices = validateChunk(chunk)
        for (const slice of slices) {
          bytesRead += slice.length
          yield slice
        }
      }
      if (state !== 'magic' || scratchLen !== 0) {
        throw new SessionError(
          'CorruptedSession',
          'truncated Zstandard frame',
        )
      }
    }
    finally {
      await iterator.return?.()
    }
  }

  try {
    for await (const raw of decompress(validated(), { windowLogMax: MAX_WINDOW_LOG })) {
      if (raw.byteLength === 0)
        continue
      const chunk = Buffer.isBuffer(raw)
        ? raw
        : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
      totalDecodedBytes += BigInt(chunk.length)
      if (totalDecodedBytes > maxDecompressed) {
        throw new SessionError(
          'CorruptedSession',
          `Zstandard decompressed size exceeds ${maxDecompressed} bytes`,
        )
      }
      if (
        totalDecodedBytes > ratioGrace
        && totalDecodedBytes > BigInt(bytesRead) * maxRatio
      ) {
        throw new SessionError(
          'CorruptedSession',
          `Zstandard compression ratio exceeds ${maxRatio}:1`,
        )
      }
      yield chunk
    }
  }
  catch (error) {
    if (sourceFailed || error instanceof SessionError)
      throw error
    throw classifyNativeZstdError(error)
  }
}

/** Validate frame headers before the decoder allocates a window. Prefer native zlib when available. */
export async function* zstdChunks(
  source: AsyncIterable<Buffer>,
  limits: ZstdLimits = {},
): AsyncGenerator<Buffer> {
  const maxDecompressed = BigInt(positiveLimit(limits.maxDecompressedBytes, DEFAULT_MAX_DECOMPRESSED_BYTES))
  const maxRatio = BigInt(positiveLimit(limits.maxCompressionRatio, DEFAULT_MAX_COMPRESSION_RATIO))
  const ratioGrace = BigInt(nonNegativeLimit(limits.ratioGraceBytes, DEFAULT_RATIO_GRACE_BYTES))
  if (nativeZstdDecompress !== undefined) {
    yield* nativeZstdChunks(source, maxDecompressed, maxRatio, ratioGrace, nativeZstdDecompress)
    return
  }
  const { Decompress } = await import('fzstd')
  const reader = new ByteReader(source)
  let totalDecodedBytes = 0n
  let skippableFrames = 0
  try {
    for (;;) {
      const magic = await reader.read(4, true)
      if (!magic)
        return
      const code = magic.readUInt32LE()
      if ((code & 0xFFFFFFF0) === 0x184D2A50) {
        if (++skippableFrames > MAX_SKIPPABLE_FRAMES) {
          throw new SessionError(
            'CorruptedSession',
            'Zstandard skippable frame count exceeds limit',
          )
        }
        let remaining = (await reader.read(4))!.readUInt32LE()
        while (remaining) {
          const take = Math.min(remaining, 65536)
          await reader.read(take)
          remaining -= take
        }
        continue
      }
      if (code !== 0xFD2FB528) {
        throw new SessionError(
          'CorruptedSession',
          'invalid Zstandard frame magic',
        )
      }
      const descriptor = (await reader.read(1))![0]!
      const single = (descriptor & 32) !== 0
      const flag = descriptor >>> 6
      const dictFlag = descriptor & 3
      if (descriptor & 8) {
        throw new SessionError(
          'UnsupportedSchema',
          'reserved Zstandard frame flags',
        )
      }
      const wd = single ? undefined : (await reader.read(1))!
      const dictionary = await reader.read(dictFlag === 3 ? 4 : dictFlag)
      if (dictionary!.some(b => b !== 0)) {
        throw new SessionError(
          'UnsupportedSchema',
          'dictionary-compressed Zstandard frame is unsupported',
        )
      }
      const sizeBytes = flag ? 1 << flag : single ? 1 : 0
      const size = await reader.read(sizeBytes)
      let contentSize = 0n
      for (let i = sizeBytes - 1; i >= 0; i--)
        contentSize = (contentSize << 8n) | BigInt(size![i]!)
      if (flag === 1)
        contentSize += 256n
      const base = wd ? 2 ** (10 + (wd[0]! >>> 3)) : 0
      const window = single
        ? contentSize
        : BigInt(base + (base / 8) * (wd![0]! & 7))
      if (window > 33554432n || contentSize > 4294967295n) {
        throw new SessionError(
          'UnsupportedSchema',
          'Zstandard window exceeds 32 MiB or declared frame size exceeds 4 GiB',
        )
      }
      if (sizeBytes > 0 && totalDecodedBytes + contentSize > maxDecompressed) {
        throw new SessionError(
          'CorruptedSession',
          `Zstandard decompressed size exceeds ${maxDecompressed} bytes`,
        )
      }
      const hash = new ContentHash()
      const output: Buffer[] = []
      let decodedSize = 0n
      const decoder = new Decompress((data) => {
        if (data.length) {
          const length = BigInt(data.length)
          decodedSize += length
          totalDecodedBytes += length
          if (sizeBytes > 0 && decodedSize > contentSize) {
            throw new SessionError(
              'CorruptedSession',
              'Zstandard decoded size exceeds declared frame content size',
            )
          }
          if (totalDecodedBytes > maxDecompressed) {
            throw new SessionError(
              'CorruptedSession',
              `Zstandard decompressed size exceeds ${maxDecompressed} bytes`,
            )
          }
          if (
            totalDecodedBytes > ratioGrace
            && totalDecodedBytes > BigInt(reader.bytesRead) * maxRatio
          ) {
            throw new SessionError(
              'CorruptedSession',
              `Zstandard compression ratio exceeds ${maxRatio}:1`,
            )
          }
          const block = Buffer.from(data)
          hash.update(block)
          output.push(block)
        }
      })
      const push = (data: Buffer, final = false): void => {
        try {
          decoder.push(data, final)
        }
        catch (error) {
          if (error instanceof SessionError)
            throw error
          throw new SessionError(
            'CorruptedSession',
            'invalid Zstandard block',
            { cause: error },
          )
        }
      }
      push(
        Buffer.concat([
          magic,
          Buffer.from([descriptor]),
          ...(wd ? [wd] : []),
          dictionary!,
          size!,
        ]),
      )
      let last = false
      while (!last) {
        const head = (await reader.read(3))!
        const bits = head.readUIntLE(0, 3)
        last = (bits & 1) !== 0
        const type = (bits >>> 1) & 3
        const length = bits >>> 3
        if (type === 3 || length > 131072) {
          throw new SessionError(
            'CorruptedSession',
            'invalid Zstandard block header',
          )
        }
        push(
          Buffer.concat([head, (await reader.read(type === 1 ? 1 : length))!]),
        )
        while (output.length) yield output.shift()!
      }
      const checksum = descriptor & 4 ? (await reader.read(4))! : undefined
      if (checksum)
        push(checksum)
      push(Buffer.alloc(0), true)
      if (
        checksum
        && Number(hash.digest() & 0xFFFFFFFFn) !== checksum.readUInt32LE()
      ) {
        throw new SessionError(
          'CorruptedSession',
          'Zstandard content checksum mismatch',
        )
      }
      while (output.length) yield output.shift()!
      if (sizeBytes && decodedSize !== contentSize) {
        throw new SessionError(
          'CorruptedSession',
          'Zstandard content size mismatch',
        )
      }
    }
  }
  finally {
    await reader.close()
  }
}

import { Buffer } from 'node:buffer'
import { createBrotliDecompress } from 'node:zlib'

import type { BrotliLimits } from './types.ts'

const DEFAULT_MAX_DECOMPRESSED_BYTES = 512 * 1024 * 1024
const DEFAULT_MAX_COMPRESSION_RATIO = 100
const DEFAULT_RATIO_GRACE_BYTES = 1024 * 1024

function positiveLimit(value: number | undefined, fallback: number): number {
  const limit = value ?? fallback
  if (!Number.isSafeInteger(limit) || limit <= 0)
    throw new RangeError('resource limits must be positive safe integers')
  return limit
}

function nonNegativeLimit(value: number | undefined, fallback: number): number {
  const limit = value ?? fallback
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new RangeError('resource limits must be non-negative safe integers')
  return limit
}

/** Stream Brotli-compressed bytes through Node zlib while enforcing byte and ratio bounds. */
export async function* brotliChunks(
  source: AsyncIterable<Uint8Array>,
  limits: BrotliLimits = {},
): AsyncGenerator<Buffer> {
  const maxDecompressed = BigInt(positiveLimit(limits.maxDecompressedBytes, DEFAULT_MAX_DECOMPRESSED_BYTES))
  const maxRatio = BigInt(positiveLimit(limits.maxCompressionRatio, DEFAULT_MAX_COMPRESSION_RATIO))
  const ratioGrace = BigInt(nonNegativeLimit(limits.ratioGraceBytes, DEFAULT_RATIO_GRACE_BYTES))
  const decoder = createBrotliDecompress()
  let bytesRead = 0n
  let totalDecodedBytes = 0n
  let pumpError: unknown
  let done = false

  const abort = () => {
    decoder.destroy(limits.signal?.reason instanceof Error ? limits.signal.reason : new Error('Brotli decompression aborted'))
  }
  limits.signal?.addEventListener('abort', abort, { once: true })

  const pump = (async () => {
    try {
      for await (const chunk of source) {
        if (decoder.destroyed)
          return
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        bytesRead += BigInt(bytes.length)
        if (!decoder.write(bytes)) {
          await new Promise<void>((resolve, reject) => {
            function cleanup() {
              decoder.off('drain', onDrain)
              decoder.off('error', onError)
              decoder.off('close', onClose)
            }
            function onDrain() {
              cleanup()
              resolve()
            }
            function onError(error: Error) {
              cleanup()
              reject(error)
            }
            function onClose() {
              cleanup()
              resolve()
            }
            decoder.once('drain', onDrain)
            decoder.once('error', onError)
            decoder.once('close', onClose)
          })
        }
      }
      if (!decoder.destroyed)
        decoder.end()
    }
    catch (error) {
      pumpError = error
      decoder.destroy(error instanceof Error ? error : new Error(String(error)))
    }
    finally {
      done = true
    }
  })()

  try {
    for await (const chunk of decoder as AsyncIterable<Buffer>) {
      limits.signal?.throwIfAborted()
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const length = BigInt(data.length)
      totalDecodedBytes += length
      if (totalDecodedBytes > maxDecompressed)
        throw new RangeError(`Brotli decompressed size exceeds ${maxDecompressed} bytes`)
      if (totalDecodedBytes > ratioGrace && totalDecodedBytes > bytesRead * maxRatio)
        throw new RangeError(`Brotli compression ratio exceeds ${maxRatio}:1`)
      yield data
    }
    await pump
    if (pumpError !== undefined)
      throw pumpError
    if (!done)
      decoder.destroy()
  }
  finally {
    limits.signal?.removeEventListener('abort', abort)
    if (!decoder.destroyed)
      decoder.destroy()
    await pump.catch(() => {})
  }
}

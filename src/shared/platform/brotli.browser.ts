import type { BrotliLimits } from './types.ts'

/** Browser builds keep the portable bundle dependency-free; sealed Brotli archives fail explicitly. */
export async function* brotliChunks(
  _source: AsyncIterable<Uint8Array>,
  _limits: BrotliLimits = {},
): AsyncGenerator<Uint8Array> {
  await Promise.resolve()
  throw new Error('Brotli decompression is unavailable in the browser runtime')
}

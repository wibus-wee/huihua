import { Readable } from 'node:stream'
import * as zlib from 'node:zlib'

import type { NativeZstdDecompress } from './types.ts'

/** Native streaming Zstandard decompression on Node 22.15+ / 24+ / 26+; undefined on older runtimes. */
export const nativeZstdDecompress: NativeZstdDecompress | undefined
  = typeof zlib.createZstdDecompress === 'function'
    ? async function* (source, options) {
      const iterator = source[Symbol.asyncIterator]()
      let reading = false
      let finished = false
      let sourceError: unknown
      let hasSourceError = false
      const input = new Readable({
        read() {
          if (reading || finished)
            return
          reading = true
          const pull = (): void => {
            void iterator.next().then(
              (result) => {
                if (finished) {
                  reading = false
                  return
                }
                if (result.done) {
                  reading = false
                  finished = true
                  this.push(null)
                  return
                }
                if (result.value.byteLength === 0) {
                  pull()
                  return
                }
                reading = false
                this.push(result.value)
              },
              (error: unknown) => {
                reading = false
                finished = true
                sourceError = error
                hasSourceError = true
                this.destroy(error instanceof Error ? error : new Error(String(error)))
              },
            )
          }
          pull()
        },
      })
      const decompressor = zlib.createZstdDecompress({
        chunkSize: 65536,
        params: { [zlib.constants.ZSTD_d_windowLogMax]: options.windowLogMax },
      })
      input.on('error', (error) => {
        decompressor.destroy(error)
      })
      input.pipe(decompressor)
      try {
        for await (const chunk of decompressor)
          yield chunk as Uint8Array
      }
      catch (error) {
        if (hasSourceError)
          throw sourceError
        throw error
      }
      finally {
        finished = true
        input.destroy()
        decompressor.destroy()
        await iterator.return?.()
      }
    }
    : undefined

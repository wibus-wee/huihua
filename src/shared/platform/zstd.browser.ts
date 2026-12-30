import type { NativeZstdDecompress } from './types.ts'

/** Portable builds fall back to pure-JS fzstd; Node builtins stay out of the browser arm. */
export const nativeZstdDecompress: NativeZstdDecompress | undefined = undefined

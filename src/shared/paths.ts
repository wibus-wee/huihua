import picomatch from 'picomatch'

import { fs } from '#fs'
import { isAbsolute, join, relative, resolve, sep } from '#path'

import { SessionError } from '../contracts/diagnostic.ts'
import type { ScanEvent, ScanOptions } from '../contracts/provider.ts'
import { positiveLimit, scanFailure } from '../contracts/provider.ts'
import type { DirectoryEntry, StatFacts } from './platform/types.ts'

export { positiveLimit }

const enCollator = new Intl.Collator('en')
const MAX_CONCURRENT_TRAVERSAL_IO = 16
const MAX_PREFETCHED_DIRS = 32

/** Match a native pathname against fixed provider globs, optionally within a scan root. */
export function pathMatcher(patterns: string | readonly string[]): (path: string, root?: string) => boolean {
  const matches = picomatch(typeof patterns === 'string' ? patterns : [...patterns], { dot: true, windows: false })
  return (path, root) => {
    const candidate = root === undefined ? path : relative(root, path)
    if (root !== undefined && (isAbsolute(candidate) || candidate === '..' || candidate.startsWith(`..${sep}`)))
      return false
    // Normalize native separators only: a backslash is a legal filename character on POSIX.
    return matches(sep === '/' ? candidate : candidate.split(sep).join('/'))
  }
}

/** A canonical pathname rejects symbolic links in the file and its ancestors. */
export async function canonicalPath(path: string): Promise<boolean> {
  try {
    return await fs.canonical(path)
  }
  catch (error) {
    ioError(error, path)
  }
}

export function ioErrorOf(error: unknown, path: string): SessionError {
  if (error instanceof SessionError)
    return error
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return new SessionError(
    code === 'EACCES' || code === 'EPERM'
      ? 'PermissionDenied'
      : code === 'ENOENT'
        ? 'SessionNotFound'
        : 'IOError',
    `${path}: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  )
}
export function ioError(error: unknown, path: string): never {
  throw ioErrorOf(error, path)
}
export async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return false
    ioError(error, path)
  }
}
export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory
  }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
      return false
    ioError(error, path)
  }
}
/**
 * Never recurse through symlinks; explicit symlink roots are allowed.
 * Supplying scan options and a provider reports traversal failures; read-side traversal throws.
 */
export function files(roots: readonly string[], accepts: (path: string) => boolean, signal?: AbortSignal): AsyncGenerator<string>
export function files(roots: readonly string[], accepts: (path: string) => boolean, options: ScanOptions, provider: string, descend?: (path: string, root: string) => boolean): AsyncGenerator<string | Extract<ScanEvent, { type: 'failure' }>>
export async function* files(
  roots: readonly string[],
  accepts: (path: string) => boolean,
  input?: AbortSignal | ScanOptions,
  provider?: string,
  descend?: (path: string, root: string) => boolean,
): AsyncGenerator<string | Extract<ScanEvent, { type: 'failure' }>> {
  const options: ScanOptions = input && 'throwIfAborted' in input ? { signal: input } : input ?? {}
  const signal = options.signal
  signal?.throwIfAborted()
  if (provider !== undefined)
    positiveLimit(options.headerBytes, 65536)
  const seen = new Set<string>()
  let active = 0
  let closed = false
  let prefetchedDirs = 0
  const waiters: (() => void)[] = []
  type Outcome<T> = { readonly ok: true, readonly value: T } | { readonly ok: false, readonly error: unknown }
  const runLimited = async <T>(task: () => Promise<T>): Promise<Outcome<T>> => {
    const start = async (): Promise<Outcome<T>> => {
      if (closed || signal?.aborted)
        return { ok: false, error: signal?.reason }
      active++
      try {
        return { ok: true, value: await task() }
      }
      catch (error) {
        return { ok: false, error }
      }
      finally {
        active--
        const wake = waiters.shift()
        if (wake !== undefined)
          wake()
      }
    }
    if (active < MAX_CONCURRENT_TRAVERSAL_IO)
      return start()
    return new Promise<Outcome<T>>((resolveWait) => {
      waiters.push(() => {
        void start().then(resolveWait)
      })
    })
  }
  const prefetchReaddir = async (path: string): Promise<Outcome<readonly DirectoryEntry[]>> =>
    runLimited(async () => fs.readdir(path))

  async function* visitDir(
    path: string,
    root: string,
    entries: readonly DirectoryEntry[],
  ): AsyncGenerator<string | Extract<ScanEvent, { type: 'failure' }>> {
    interface Child {
      readonly name: string
      readonly path: string
      readonly isDir: boolean
    }
    const children: Child[] = []
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const childPath = join(path, entry.name)
        if (descend === undefined || descend(childPath, root))
          children.push({ name: entry.name, path: childPath, isDir: true })
      }
      else if (entry.isFile()) {
        const childPath = join(path, entry.name)
        if (accepts(childPath))
          children.push({ name: entry.name, path: childPath, isDir: false })
      }
    }
    if (children.length === 0)
      return
    if (children.length > 1)
      children.sort((a, b) => enCollator.compare(a.name, b.name))
    const pendingDirs = new Map<string, Promise<Outcome<readonly DirectoryEntry[]>>>()
    for (const child of children) {
      if (!child.isDir || prefetchedDirs >= MAX_PREFETCHED_DIRS)
        continue
      prefetchedDirs++
      pendingDirs.set(child.path, prefetchReaddir(child.path))
    }
    for (const child of children) {
      signal?.throwIfAborted()
      if (!child.isDir) {
        if (!seen.has(child.path)) {
          seen.add(child.path)
          yield child.path
        }
        continue
      }
      const prefetched = pendingDirs.get(child.path)
      let outcome: Outcome<readonly DirectoryEntry[]>
      if (prefetched !== undefined) {
        pendingDirs.delete(child.path)
        prefetchedDirs--
        outcome = await prefetched
      }
      else {
        outcome = await prefetchReaddir(child.path)
      }
      signal?.throwIfAborted()
      if (!outcome.ok) {
        if (provider === undefined)
          ioError(outcome.error, child.path)
        yield { type: 'failure', failure: scanFailure(provider, ioErrorOf(outcome.error, child.path), { path: child.path }) }
        continue
      }
      yield* visitDir(child.path, root, outcome.value)
    }
  }

  try {
    const resolvedRoots = roots.map(root => resolve(root))
    const rootStats: Promise<Outcome<StatFacts>>[] = resolvedRoots.length > 1
      ? resolvedRoots.map(async root => runLimited(async () => fs.stat(root)))
      : []
    for (let i = 0; i < resolvedRoots.length; i++) {
      signal?.throwIfAborted()
      const resolved = resolvedRoots[i]!
      const statOutcome = rootStats[i] !== undefined
        ? await rootStats[i]!
        : await runLimited(async () => fs.stat(resolved))
      signal?.throwIfAborted()
      if (!statOutcome.ok) {
        if ((statOutcome.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT')
          continue
        if (provider === undefined)
          ioError(statOutcome.error, resolved)
        yield { type: 'failure', failure: scanFailure(provider, ioErrorOf(statOutcome.error, resolved), { path: resolved }) }
        continue
      }
      const info = statOutcome.value
      if (info.isFile) {
        if (accepts(resolved) && !seen.has(resolved)) {
          seen.add(resolved)
          yield resolved
        }
        continue
      }
      if (!info.isDirectory)
        continue
      const dirOutcome = await prefetchReaddir(resolved)
      signal?.throwIfAborted()
      if (!dirOutcome.ok) {
        if (provider === undefined)
          ioError(dirOutcome.error, resolved)
        yield { type: 'failure', failure: scanFailure(provider, ioErrorOf(dirOutcome.error, resolved), { path: resolved }) }
        continue
      }
      yield* visitDir(resolved, resolved, dirOutcome.value)
    }
  }
  finally {
    closed = true
    while (waiters.length > 0)
      waiters.shift()!()
  }
}

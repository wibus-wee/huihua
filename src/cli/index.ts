#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { isMainThread, Worker } from 'node:worker_threads'

import type { Timestamp } from '../contracts/event.ts'
import type { SessionProvider } from '../contracts/provider.ts'
import type { FrameSelection, OpenSession, SessionFrame, SessionRef, UsageFactItem } from '../contracts/session.ts'
import { createSessionRegistry } from '../registry.ts'
import { parseUsageArgs } from './options.ts'
import type { UsagePartition } from './report.ts'
import { formatUsageReport, UsageReportBuilder } from './report.ts'

// The CLI composes provider entries lazily; discovery and parsing remain provider-owned.
const providers: Readonly<Record<string, () => Promise<SessionProvider>>> = {
  claude: async () => (await import('../providers/claude/index.ts')).claudeProvider,
  codex: async () => (await import('../providers/codex/index.ts')).codexProvider,
  cursor: async () => (await import('../providers/cursor/index.ts')).cursorProvider,
  opencode: async () => (await import('../providers/opencode/index.ts')).opencodeProvider,
  pi: async () => (await import('../providers/pi/index.ts')).piProvider,
  acp: async () => (await import('../providers/acp/index.ts')).acpProvider,
  antigravity: async () => (await import('../providers/antigravity/index.ts')).antigravityProvider,
  grok: async () => (await import('../providers/grok/index.ts')).grokProvider,
  kimi: async () => (await import('../providers/kimi/index.ts')).kimiProvider,
  oar: async () => (await import('../providers/oar/index.ts')).oarProvider,
  morph: async () => (await import('../providers/morph/index.ts')).morphProvider,
  copilot: async () => (await import('../providers/copilot/index.ts')).copilotProvider,
  openclaw: async () => (await import('../providers/openclaw/index.ts')).openclawProvider,
  qwen: async () => (await import('../providers/qwen/index.ts')).qwenProvider,
  droid: async () => (await import('../providers/droid/index.ts')).droidProvider,
  deepseek: async () => (await import('../providers/deepseek/index.ts')).deepseekProvider,
  cline: async () => (await import('../providers/cline/index.ts')).clineProvider,
  fx: async () => (await import('../providers/fx/index.ts')).fxProvider,
  devin: async () => (await import('../providers/devin/index.ts')).devinProvider,
  hermes: async () => (await import('../providers/hermes/index.ts')).hermesProvider,
}

function usage(): string {
  return [
    'huihua usage [--provider ID]... [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--timezone IANA] [--json] [--workers 1|2|4]',
    'huihua-usage [--provider ID]... [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--timezone IANA] [--json] [--workers 1|2|4]',
    '',
    'Read local session usage through Huihua discovery and streaming contracts.',
    'Date bounds are inclusive calendar days in the selected timezone (default UTC).',
    'Report daily input/output/cache token totals and model breakdowns, with per-session totals in JSON.',
    'Unavailable counters are null; partial totals and unsupported cumulative scopes have diagnostics.',
    'Workers parse multiple JSONL sessions on separate CPU threads; default 1. More workers use more memory.',
  ].join('\n')
}

/** Private benchmark controls; these are not CLI flags or Huihua public API. */
export interface ExecutionOptions {
  readonly facts?: boolean
  readonly batchDecode?: boolean
  readonly pushdown?: boolean
  readonly concurrency?: number
  readonly maxRecordBytes?: number
  readonly workers?: number
}

export async function usageRegistry(ids: readonly string[]) {
  if (ids.length === 0)
    return (await import('../index.ts')).sessions
  return createSessionRegistry(await Promise.all(Array.from(new Set(ids), async (id) => {
    if (!Object.hasOwn(providers, id))
      return createSessionRegistry().require(id)
    return providers[id]!()
  })))
}

export interface UsageSink {
  add: (ref: SessionRef, frame: SessionFrame) => void
  addFact: (ref: SessionRef, item: UsageFactItem) => void
  end: (ref: SessionRef) => void
  acceptTimestamp: (ref: SessionRef, timestamp: Timestamp | undefined) => boolean
}

export async function consumeRef(builder: UsageSink, ref: SessionRef, open: OpenSession, execution: ExecutionOptions, useCallback = true): Promise<void> {
  const selection: FrameSelection = { events: ['usage'], records: true, metadata: true, metadataKeys: ['parentSessionId'] }
  if (useCallback && execution.facts && open.consumeUsageFacts) {
    await open.consumeUsageFacts(item => builder.addFact(ref, item), execution.pushdown
      ? { acceptTimestamp: timestamp => builder.acceptTimestamp(ref, timestamp) }
      : {})
  }
  else if (useCallback && open.consumeUsage) {
    await open.consumeUsage(frame => builder.add(ref, frame))
  }
  else if (useCallback && open.consume) {
    await open.consume(selection, frame => builder.add(ref, frame))
  }
  else {
    const frames = open.select?.(selection) ?? open.stream()
    for await (const frame of frames) builder.add(ref, frame)
  }
  builder.end(ref)
}

async function workerPartitions(refs: readonly SessionRef[], builder: UsageReportBuilder, execution: ExecutionOptions, options: ConstructorParameters<typeof UsageReportBuilder>[1], count: number, useCallback: boolean): Promise<void> {
  const workers: Worker[] = []
  let firstFailure: Error | undefined
  try {
    const results = await Promise.allSettled(Array.from({ length: Math.min(count, refs.length) }, async (_, index) => {
      const begin = Math.floor(refs.length * index / count)
      const end = Math.floor(refs.length * (index + 1) / count)
      const worker = new Worker(new URL('./cli-worker.js', import.meta.url), {
        workerData: { refs: refs.slice(begin, end), options, execution, useCallback },
        stdout: true,
        stderr: true,
      })
      workers.push(worker)
      // No worker may print a partial report or leak native input through diagnostics.
      worker.stdout.resume()
      worker.stderr.resume()
      return new Promise<UsagePartition>((accept, reject) => {
        let partition: UsagePartition | undefined
        let failure: Error | undefined
        const cancel = (error: Error) => {
          firstFailure ??= error
          failure ??= error
          for (const sibling of workers) sibling.postMessage('abort')
        }
        worker.on('message', (message: UsagePartition | { error: string }) => {
          if ('error' in message)
            cancel(new Error(message.error))
          else partition = message
        })
        worker.on('error', cancel)
        worker.on('exit', (code) => {
          if (failure !== undefined) {
            reject(failure)
          }
          else if (code !== 0 || partition === undefined) {
            const error = new Error(`usage worker exited without a complete partition (${code})`)
            cancel(error)
            reject(error)
          }
          else {
            accept(partition)
          }
        })
      })
    }))
    if (firstFailure !== undefined)
      throw firstFailure
    for (const result of results) {
      if (result.status === 'rejected')
        throw result.reason
    }
    // Results retain original contiguous partition order, regardless of completion order.
    for (const result of results) {
      if (result.status === 'fulfilled')
        builder.importPartition(result.value)
    }
  }
  finally {
    await Promise.allSettled(workers.map(async worker => worker.terminate()))
  }
}

export async function run(argv: readonly string[] = process.argv.slice(2), useCallback = true, execution: ExecutionOptions = {}): Promise<void> {
  const args = parseUsageArgs(argv)
  if (args.help) {
    process.stdout.write(`${usage()}\n`)
    return
  }
  const sessions = await usageRegistry(args.providers)
  let refs: Awaited<ReturnType<typeof sessions.scan>>['refs'] = []
  let failures: Awaited<ReturnType<typeof sessions.scan>>['failures'] = []
  for (let attempt = 0; attempt < 3; attempt++) {
    ({ refs, failures } = await sessions.scan(args.providers.length === 0 ? {} : { providers: args.providers }))
    if (failures.length === 0 || !failures.every(failure => failure.code === 'PartialParse'))
      break
  }
  if (failures.length !== 0)
    throw new Error(`Incomplete usage discovery: ${failures.map(failure => `${failure.provider} ${failure.code} ${failure.source?.path ?? failure.scope}: ${failure.message}`).join('; ')}`)
  const options = {
    ...(args.providers.length === 0 ? {} : { providers: args.providers }),
    providerIds: sessions.providers().map(provider => provider.id),
    ...(args.since === undefined ? {} : { since: args.since }),
    ...(args.until === undefined ? {} : { until: args.until }),
    timeZone: args.timeZone,
  }
  const builder = new UsageReportBuilder(refs, options)
  const concurrency = execution.concurrency ?? 1
  if (![1, 2, 4].includes(concurrency))
    throw new TypeError('usage concurrency must be one, two or four')
  const controller = new AbortController()
  // The measured benefit is a narrow date query, not compact envelopes alone.
  const singleDay = args.since !== undefined && args.since === args.until
  execution = { ...execution, facts: execution.facts ?? singleDay, pushdown: execution.pushdown ?? singleDay }
  const workerCount = execution.workers ?? args.workers
  if (![1, 2, 4].includes(workerCount))
    throw new TypeError('usage workers must be one, two or four')
  const readOptions = () => ({
    signal: controller.signal,
    batchDecode: execution.batchDecode === true,
    ...(execution.maxRecordBytes === undefined ? {} : { maxRecordBytes: execution.maxRecordBytes }),
  })
  async function read(ref: SessionRef, open: OpenSession): Promise<void> {
    // Delivered frames are captured per attempt so a retried read cannot double-count.
    for (let attempt = 0; attempt < 3; attempt++) {
      const captured: ((builder: UsageReportBuilder) => void)[] = []
      const sink: UsageSink = {
        add: (current, frame) => captured.push(target => target.add(current, frame)),
        addFact: (current, item) => captured.push(target => target.addFact(current, item)),
        end: () => {},
        acceptTimestamp: (current, timestamp) => builder.acceptTimestamp(current, timestamp),
      }
      try {
        await consumeRef(sink, ref, open, execution, useCallback)
        for (const apply of captured) apply(builder)
        builder.end(ref)
        return
      }
      catch (error) {
        // Any source-level SessionError can be a transient race with a live writer;
        // deterministic failures still fail after the bounded attempts.
        if (attempt === 2 || !(error instanceof Error) || error.name !== 'SessionError') {
          throw new Error(
            `${ref.provider} ${ref.id} at ${ref.source.path}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          )
        }
        open = await sessions.open(ref, readOptions())
      }
    }
  }
  const parallel: SessionRef[] = []
  let pending: { ref: SessionRef, open: OpenSession }[] = []
  async function flush(): Promise<void> {
    const batch = pending
    pending = []
    const outcomes = await Promise.allSettled(batch.map(async ({ ref, open }) => {
      try {
        await read(ref, open)
      }
      catch (error) {
        controller.abort(error)
        throw error
      }
    }))
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected')
        throw outcome.reason
    }
  }
  for (const ref of refs) {
    const open = await sessions.open(ref, readOptions())
    if (workerCount > 1 && open.readMode === 'incremental' && ['jsonl', 'jsonl_zstd'].includes(ref.source.format)) {
      parallel.push(ref)
    }
    else if (open.readMode === 'buffered') {
      await flush()
      await read(ref, open)
    }
    else {
      pending.push({ ref, open })
      if (pending.length === concurrency)
        await flush()
    }
  }
  await flush()
  if (parallel.length > 1 && new Set(parallel.map(ref => JSON.stringify([ref.provider, ref.source]))).size === parallel.length) {
    await workerPartitions(parallel, builder, execution, options, Math.min(workerCount, parallel.length), useCallback)
  }
  else {
    for (const ref of parallel)
      await read(ref, await sessions.open(ref, readOptions()))
  }
  const report = builder.finish()
  process.stdout.write(`${args.json ? JSON.stringify(report, null, 2) : formatUsageReport(report)}\n`)
}

function invokedEntry(): boolean {
  const entry = process.argv[1]
  if (entry === undefined)
    return false
  try {
    return pathToFileURL(realpathSync(resolve(entry))).href === new URL('./cli.js', import.meta.url).href
  }
  catch {
    return false
  }
}

if (isMainThread && invokedEntry()) {
  run().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

import type { SessionFrame, SessionRef } from '../contracts/session.ts'
import type {
  UsageLedgerOptions,
  UsageLedgerPartition,
  UsageSummary,
  UsageTokenSummary,
} from '../observe/index.ts'
import { UsageLedger } from '../observe/index.ts'

export interface ReportOptions extends UsageLedgerOptions {}

export type UsagePartition = UsageLedgerPartition

export interface UsageReport extends UsageSummary {
  readonly schema: 'huihua-usage/v2'
  readonly filters: {
    readonly providers: readonly string[]
    readonly since?: string
    readonly until?: string
    readonly timeZone: string
  }
  readonly semantics: readonly string[]
}

const semantics = [
  'Daily/model/session totals sum validated native token counters; partial totals include only known components, and null means unavailable rather than zero.',
  'Repeated native records are retained and counted. Repeated response identities, forks and replay uncertainty mark affected totals partial; this is not deduplicated billable work.',
  'Cumulative checkpoints without safe request/date allocation are excluded with diagnostics; no snapshot deltas are invented.',
  'Claude and Pi-style cache counters are additional; Codex cached input is a subset of input and reasoning output is a subset of output.',
  'Models come from explicit usage, same-record native/normalized facts, or recorded Codex turn context with provenance. Null denotes unknown; no session-wide last-model guess is used.',
  'Native timestamps determine local calendar dates. Undated usage has a null-date bucket without bounds and is excluded when bounds are active.',
  'No price estimates, native cost sums or actual billing claims are produced.',
]

/** CLI report wrapper over the public usage ledger; filters, schema and diagnostics labels stay CLI-owned. */
export class UsageReportBuilder {
  readonly #ledger: UsageLedger
  readonly #timeZone: string
  readonly #selected: Set<string> | undefined
  readonly #providerIds: readonly string[]
  readonly #since: string | undefined
  readonly #until: string | undefined

  constructor(refs: readonly SessionRef[], options: ReportOptions = {}) {
    this.#ledger = new UsageLedger(refs, options)
    this.#timeZone = options.timeZone ?? 'UTC'
    this.#since = options.since
    this.#until = options.until
    this.#selected = options.providers === undefined ? undefined : new Set(options.providers)
    this.#providerIds = [...new Set(options.providerIds ?? refs.map(ref => ref.provider))]
      .filter(provider => !this.#selected || this.#selected.has(provider))
      .sort()
  }

  add(ref: SessionRef, frame: SessionFrame): void {
    this.#ledger.add(ref, frame)
  }

  addFact(ref: SessionRef, item: Parameters<UsageLedger['addFact']>[1]): void {
    this.#ledger.addFact(ref, item)
  }

  acceptTimestamp(ref: SessionRef, timestamp: Parameters<UsageLedger['acceptTimestamp']>[1]): boolean {
    return this.#ledger.acceptTimestamp(ref, timestamp)
  }

  end(ref: SessionRef): void {
    this.#ledger.end(ref)
  }

  partition(): UsagePartition {
    return this.#ledger.partition()
  }

  importPartition(partition: UsagePartition): void {
    this.#ledger.importPartition(partition)
  }

  finish(): UsageReport {
    const summary = this.#ledger.finish()
    return {
      schema: 'huihua-usage/v2',
      filters: {
        providers: this.#selected === undefined ? this.#providerIds : [...this.#selected].sort(),
        ...(this.#since === undefined ? {} : { since: this.#since }),
        ...(this.#until === undefined ? {} : { until: this.#until }),
        timeZone: this.#timeZone,
      },
      ...summary,
      semantics,
    }
  }
}

export function createUsageReport(refs: readonly SessionRef[], frames: ReadonlyMap<string, readonly SessionFrame[]>, options: ReportOptions = {}): UsageReport {
  const builder = new UsageReportBuilder(refs, options)
  for (const ref of refs) {
    for (const frame of frames.get(JSON.stringify([ref.provider, ref.source])) ?? []) builder.add(ref, frame)
    builder.end(ref)
  }
  return builder.finish()
}

export function formatUsageReport(report: UsageReport): string {
  const header = ['DATE', 'PROVIDER / MODEL', 'INPUT', 'OUTPUT', 'CACHE WRITE', 'CACHE READ', 'TOTAL', 'STATUS']
  const fields = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens', 'totalTokens'] as const
  const row = (date: string, model: string, tokens: UsageTokenSummary): string[] => [date, model, ...fields.map(field => tokens[field] === null ? 'unavailable' : tokens[field].toLocaleString('en-US')), tokens.availability]
  const rows = [header]
  for (const day of report.daily) {
    rows.push(row(day.date ?? 'undated', 'all models', day))
    for (const model of day.modelBreakdowns) rows.push(row('', `${model.provider} / ${model.model ?? 'unknown'}`, model))
  }
  rows.push(row('TOTAL', 'all models', report.totals))
  const widths = header.map((_, index) => Math.max(...rows.map(cells => cells[index]!.length)))
  const table = rows.map(cells => cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  ')).join('\n')
  const diagnostics = report.providers.flatMap(provider => provider.diagnostics.map(message => `[${provider.provider}] ${message}`))
  return [table, '', `${report.sessionsScanned} sessions; timezone ${report.filters.timeZone}. Partial totals include only known counters; unavailable is not zero.`, ...(report.undatedUsageEventCount > 0 ? [`${report.undatedUsageEventCount} usage events have no usable timestamp.`] : []), ...diagnostics].join('\n')
}

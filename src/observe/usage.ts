import type { SessionEvent, Timestamp } from '../contracts/event.ts'
import type { SessionFrame, SessionRef, UsageFact, UsageFactItem } from '../contracts/session.ts'
import type { RawRecord } from '../contracts/source.ts'
import type { UsagePrice } from '../contracts/usage.ts'
import { estimateUsageCost, usageObservation } from '../contracts/usage.ts'

export type UsagePricingResolver = (model: string | null, provider: string) => UsagePrice | undefined

export interface UsageLedgerOptions {
  readonly providers?: readonly string[]
  readonly providerIds?: readonly string[]
  readonly since?: string
  readonly until?: string
  readonly timeZone?: string
  /** Caller-supplied prices; evaluated once per provider and model, with no catalog lookup or network access. */
  readonly pricing?: UsagePricingResolver
}

export type UsageAvailability = 'complete' | 'partial' | 'unavailable'
export interface UsageTokenTotals {
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly cacheCreationTokens: number | null
  readonly cacheReadTokens: number | null
  readonly totalTokens: number | null
}
export interface UsageCostSummary {
  readonly currency: string
  readonly amount: number
  readonly source: 'estimated'
  readonly pricedEventCount: number
  readonly partial: boolean
}
export interface UsageTokenSummary extends UsageTokenTotals {
  readonly availability: UsageAvailability
  readonly usageEventCount: number
  /** Present only when a pricing resolver was supplied. */
  readonly costs?: readonly UsageCostSummary[]
  /** Mapped token events with positive tokens and no usable price; present only with a pricing resolver. */
  readonly unpricedUsageEventCount?: number
}
export interface UsageModelBreakdown extends UsageTokenSummary {
  readonly provider: string
  readonly model: string | null
}
export interface UsageDailySummary extends UsageTokenSummary {
  readonly date: string | null
  readonly modelsUsed: readonly string[]
  readonly modelBreakdowns: readonly UsageModelBreakdown[]
}
export interface UsageProviderSummary extends UsageTokenSummary {
  readonly provider: string
  readonly sessionCount: number
  readonly undatedUsageEventCount: number
  readonly diagnostics: readonly string[]
}
export interface UsageSessionSummary extends UsageTokenSummary {
  readonly provider: string
  readonly id: string
  readonly title?: string
  readonly source: SessionRef['source']
  readonly undatedUsageEventCount: number
  readonly daily: readonly UsageDailySummary[]
  readonly diagnostics: readonly string[]
}
export interface UsageSummary {
  readonly sessionsScanned: number
  readonly usageEventCount: number
  readonly undatedUsageEventCount: number
  readonly daily: readonly UsageDailySummary[]
  readonly totals: UsageTokenSummary
  readonly providers: readonly UsageProviderSummary[]
  readonly sessions: readonly UsageSessionSummary[]
}
interface MutableTotals {
  inputTokens: number | null
  outputTokens: number | null
  cacheCreationTokens: number | null
  cacheReadTokens: number | null
  totalTokens: number | null
}
interface CostAccumulator {
  readonly byCurrency: Map<string, { amount: number, eventCount: number }>
  unpricedEvents: number
  partial: boolean
}
interface Aggregate extends MutableTotals {
  partial: boolean
  usageEventCount: number
  overflow: Set<keyof UsageTokenTotals>
  cost?: CostAccumulator
}
export interface UsageLedgerGroup extends Aggregate {
  date: string | null
  provider: string
  model: string | null
}
interface SessionAccumulator {
  ref: SessionRef
  current?: RawRecord
  assistant?: { record: number, id?: string, model: string } | undefined
  branches: Map<string, string>
  devinSeen?: Map<string, string>
  embeddedModels: WeakMap<object, string> | undefined
  lastGroup?: UsageLedgerGroup
  groups: Map<string, UsageLedgerGroup>
  diagnostics: Set<string>
  partial: boolean
  usageEventCount: number
  undatedUsageEventCount: number
  selectedTimestamp?: Timestamp | undefined
  selectedDate?: string | undefined
}
interface Projection {
  tokens: UsageTokenTotals
  complete: boolean
  model: string | null
  cacheAdditional: boolean
  cacheWrite1hTokens: number | null
}

/** Compact structured-clone transport; no native records/events and no finalized report arithmetic. Cost accumulators are included when pricing was configured. */
export interface UsageLedgerPartition {
  readonly schema: 'usage-partition/v2'
  readonly sessions: readonly {
    readonly key: string
    readonly groups: readonly UsageLedgerGroup[]
    readonly diagnostics: readonly string[]
    readonly partial: boolean
    readonly usageEventCount: number
    readonly undatedUsageEventCount: number
  }[]
  readonly identities: readonly (readonly [string, string])[]
}

const noUsage = new Set(['cursor', 'morph'])
const noTokenContract = new Set<string>()
const tokenKeys: readonly (keyof UsageTokenTotals)[] = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens', 'totalTokens']
const unavailableTokens: UsageTokenTotals = { inputTokens: null, outputTokens: null, cacheCreationTokens: null, cacheReadTokens: null, totalTokens: null }

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}
function count(value: unknown, field: string, diagnostics: Set<string>): number | null {
  if (value === undefined || value === null)
    return null
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    return value
  diagnostics.add(`Invalid or unsafe token counter ${field}; it was excluded, not coerced to zero.`)
  return null
}
function knownSum(values: readonly (number | null)[], diagnostics: Set<string>): number | null {
  let sum = 0
  let known = false
  for (const value of values) {
    if (value !== null) {
      known = true
      sum += value
    }
  }
  if (!known)
    return null
  if (!Number.isSafeInteger(sum)) {
    diagnostics.add('Token sum exceeds the safe integer range; that total is unavailable.')
    return null
  }
  return sum
}
function empty(costTracked = false): Aggregate {
  return {
    inputTokens: null,
    outputTokens: null,
    cacheCreationTokens: null,
    cacheReadTokens: null,
    totalTokens: null,
    partial: false,
    usageEventCount: 0,
    overflow: new Set(),
    ...(costTracked ? { cost: { byCurrency: new Map(), unpricedEvents: 0, partial: false } } : {}),
  }
}
function mergeCost(target: Aggregate, next: Aggregate): void {
  if (target.cost === undefined || next.cost === undefined)
    return
  target.cost.partial ||= next.cost.partial
  target.cost.unpricedEvents += next.cost.unpricedEvents
  for (const [currency, row] of next.cost.byCurrency) {
    const current = target.cost.byCurrency.get(currency) ?? { amount: 0, eventCount: 0 }
    current.amount += row.amount
    current.eventCount += row.eventCount
    target.cost.byCurrency.set(currency, current)
  }
}
function merge(target: Aggregate, next: UsageTokenTotals & { readonly overflow?: ReadonlySet<keyof UsageTokenTotals>, readonly cost?: CostAccumulator }, partial: boolean, eventCount = 0): void {
  target.partial ||= partial
  target.usageEventCount += eventCount
  if (next.cost !== undefined)
    mergeCost(target, next as Aggregate)
  for (const field of tokenKeys) {
    if (next.overflow?.has(field)) {
      target[field] = null
      target.overflow.add(field)
      target.partial = true
    }
    const value = next[field]
    if (value === null || target.overflow.has(field))
      continue
    const sum = (target[field] ?? 0) + value
    if (!Number.isSafeInteger(sum)) {
      target[field] = null
      target.overflow.add(field)
      target.partial = true
    }
    else {
      target[field] = sum
    }
  }
}
function summary(value: Aggregate, forcePartial = false): UsageTokenSummary {
  const cost = value.cost
  const costs = cost === undefined
    ? undefined
    : [...cost.byCurrency]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, row]): UsageCostSummary => ({
          currency,
          amount: row.amount,
          source: 'estimated',
          pricedEventCount: row.eventCount,
          partial: value.partial || forcePartial || cost.partial,
        }))
  return {
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    cacheCreationTokens: value.cacheCreationTokens,
    cacheReadTokens: value.cacheReadTokens,
    totalTokens: value.totalTokens,
    availability: value.totalTokens === null ? 'unavailable' : value.partial || forcePartial ? 'partial' : 'complete',
    usageEventCount: value.usageEventCount,
    ...(costs === undefined || cost === undefined ? {} : { costs, unpricedUsageEventCount: cost.unpricedEvents }),
  }
}
function sameRecordModel(provider: string, event: UsageFact, session: SessionAccumulator): string | null {
  const usage = object(event.data.usage)
  let model = text(usage.model) ?? text(event.providerMetadata.model)
  const context = event.providerMetadata.native_usage_context
  if (context !== undefined)
    return model ?? text(object(context).model) ?? null
  if (model !== undefined)
    return model
  const native = session.current?.sequence === event.record ? object(session.current.native) : {}
  const message = object(native.message)
  const data = object(native.data)
  if (['claude', 'pi', 'openclaw', 'droid'].includes(provider))
    model ??= text(message.model)
  else if (provider === 'codex')
    model ??= text(object(native.payload).model)
  else if (provider === 'qwen' || provider === 'kimi')
    model ??= text(native.model)
  else if (provider === 'copilot')
    model ??= text(data.model)
  else if (provider === 'deepseek')
    model ??= text(object(object(data.message).source).model)
  else if (provider === 'opencode')
    model ??= text(data.modelID) ?? text(object(data.model).id)
  else if (provider === 'devin')
    model ??= text(event.providerMetadata.generation_model)
  if (model === undefined && session.current?.sequence === event.record && typeof event.data.usage === 'object' && event.data.usage !== null)
    model = session.embeddedModels?.get(event.data.usage)
  if (model === undefined && session.assistant?.record === event.record && session.assistant.id === event.id)
    model = session.assistant.model
  return model ?? null
}
function project(provider: string, event: UsageFact, session: SessionAccumulator): Projection | undefined {
  const value = object(event.data.usage)
  const diagnostics = session.diagnostics
  const model = sameRecordModel(provider, event, session)
  let input: unknown, output: unknown, write: unknown, read: unknown, total: unknown
  let cacheAdditional = true
  let cacheWrite1hTokens: number | null = null
  let completeScope = true
  if (provider === 'claude') {
    input = value.input_tokens
    output = value.output_tokens
    read = value.cache_read_input_tokens
    write = value.cache_creation_input_tokens
    if (write === undefined && value.cache_creation !== undefined) {
      const tiers = object(value.cache_creation)
      const five = count(tiers.ephemeral_5m_input_tokens, 'cache_creation.ephemeral_5m_input_tokens', diagnostics)
      const hour = count(tiers.ephemeral_1h_input_tokens, 'cache_creation.ephemeral_1h_input_tokens', diagnostics)
      write = five !== null && hour !== null ? knownSum([five, hour], diagnostics) : undefined
      cacheWrite1hTokens = hour
    }
    else if (write !== undefined && value.cache_creation !== undefined) {
      const tiers = object(value.cache_creation)
      const five = count(tiers.ephemeral_5m_input_tokens, 'cache_creation.ephemeral_5m_input_tokens', diagnostics)
      const hour = count(tiers.ephemeral_1h_input_tokens, 'cache_creation.ephemeral_1h_input_tokens', diagnostics)
      cacheWrite1hTokens = hour
      const root = count(write, 'cache creation', diagnostics)
      if (root !== null && five !== null && hour !== null && root !== knownSum([five, hour], diagnostics)) {
        completeScope = false
        diagnostics.add('Cache creation tiers disagree with the top-level counter; the top-level counter is retained and totals are partial.')
      }
    }
  }
  else if (provider === 'codex') {
    if (value.type === 'token_count' || 'info' in value || event.providerMetadata.usage_scope === 'turn_summary') {
      diagnostics.add('Codex token_count cumulative/last snapshots cannot be safely allocated to requests and dates; excluded from additive totals.')
      return undefined
    }
    const tokens = object(value.usage)
    input = tokens.input_tokens
    output = tokens.output_tokens
    read = tokens.cached_input_tokens
    total = tokens.total_tokens
    cacheAdditional = false
  }
  else if (provider === 'pi' || provider === 'openclaw' || provider === 'sorbet') {
    // Pi, OpenClaw and Sorbet share the same assistant usage shape; all report
    // per-response additive counters with cache counters outside input.
    const observation = usageObservation({
      native: event.data.usage,
      tokens: {
        input: count(value.input, 'input', diagnostics),
        output: count(value.output, 'output', diagnostics),
        cacheRead: count(value.cacheRead, 'cache read', diagnostics),
        cacheWrite: count(value.cacheWrite, 'cache write', diagnostics),
        cacheWrite1h: count(value.cacheWrite1h, 'cache write 1h', diagnostics),
        total: count(value.totalTokens, 'total', diagnostics),
      },
      cacheReadIsSubsetOfInput: false,
      cacheWriteIsSubsetOfInput: false,
      countersAreCumulative: false,
      scope: 'response',
    })
    input = observation.tokens?.input
    output = observation.tokens?.output
    write = observation.tokens?.cacheWrite
    cacheWrite1hTokens = observation.tokens?.cacheWrite1h ?? null
    read = observation.tokens?.cacheRead
    total = observation.tokens?.total
    if (session.ref.metadata.parentSession !== undefined) {
      diagnostics.add('Pi-style parentSession may carry replayed history; all native message counters are retained and totals are partial.')
      completeScope = false
    }
  }
  else if (provider === 'opencode') {
    if (value.type === 'step-finish') {
      diagnostics.add('OpenCode step-finish counters may overlap message totals; excluded rather than added twice.')
      return undefined
    }
    const tokens = object(value.tokens)
    input = tokens.input
    output = tokens.output
    write = object(tokens.cache).write
    read = object(tokens.cache).read
    const reasoning = count(tokens.reasoning, 'tokens.reasoning', diagnostics)
    completeScope = reasoning === 0
    if (reasoning !== null && reasoning > 0)
      diagnostics.add('OpenCode reasoning/output overlap is not established by the available evidence; reasoning is not added to output.')
  }
  else if (provider === 'qwen') {
    input = value.promptTokenCount
    output = value.candidatesTokenCount
    read = value.cachedContentTokenCount
    total = value.totalTokenCount
    cacheAdditional = false
    // Google totals can include thought/tool prompt counters beyond these displayed components.
    completeScope = total !== undefined
  }
  else if (provider === 'copilot') {
    if (event.providerMetadata.type !== 'assistant.usage' && event.providerMetadata.type !== 'session.usage_record') {
      diagnostics.add('Copilot checkpoint/shutdown metrics are cumulative scopes; excluded from response token totals.')
      return undefined
    }
    input = value.inputTokens
    output = value.outputTokens
    read = value.cacheReadTokens
    write = value.cacheWriteTokens
    cacheAdditional = false
    completeScope = false
  }
  else if (provider === 'kimi') {
    if ('inputOther' in value || 'output' in value || 'inputCacheRead' in value || 'inputCacheCreation' in value) {
      input = value.inputOther
      output = value.output
      read = value.inputCacheRead
      write = value.inputCacheCreation
    }
    else {
      input = value.inputTokens
      output = value.outputTokens
      read = value.cacheReadTokens
      write = value.cacheWriteTokens
      total = value.totalTokens
      cacheAdditional = false
      completeScope = false
      diagnostics.add('Legacy Kimi token-named counters retain their partial scope; native generation fields were not present.')
    }
  }
  else if (['deepseek', 'cline'].includes(provider)) {
    input = value.inputTokens
    output = value.outputTokens
    read = value.cacheReadTokens
    write = value.cacheWriteTokens
    total = value.totalTokens
    cacheAdditional = false
    completeScope = false
    diagnostics.add(`${provider} totals use explicit token-named fields; source replay/branch or counter scope is not universally established.`)
  }
  else if (provider === 'oar') {
    input = object(value.tokens).input
    output = object(value.tokens).output
    completeScope = false
    diagnostics.add('OAR token counters have runtime-specific scopes; repeated frame counters remain partial.')
  }
  else if (provider === 'antigravity') {
    input = value.input_tokens
    output = value.output_tokens
    read = value.cache_read_tokens
    cacheAdditional = true
  }
  else if (provider === 'grok') {
    input = value.inputTokens
    output = value.outputTokens
    read = value.cachedReadTokens
    write = value.cacheCreationTokens
    total = value.totalTokens
    cacheAdditional = false
    completeScope = false
    diagnostics.add('Grok turn_completed usage aggregates model calls per turn; reasoning overlap is not universally established.')
  }
  else if (provider === 'fx') {
    input = value.input_tokens
    output = value.output_tokens
    read = value.cache_read_tokens
    write = value.cache_write_tokens
    cacheAdditional = false
    completeScope = false
    diagnostics.add('fx model_call usage omits cache counters or subset semantics; totals remain partial.')
  }
  else if (provider === 'droid') {
    input = value.inputTokens
    output = value.outputTokens
    read = value.cacheReadTokens
    write = value.cacheCreationTokens
    cacheAdditional = true
    completeScope = false
    diagnostics.add('Droid turn-figure token usage scope (per-turn vs cumulative) is not universally certified; totals remain partial.')
  }
  else if (provider === 'hermes') {
    input = value.input_tokens ?? value.inputTokens
    output = value.output_tokens ?? value.outputTokens
    read = value.cache_read_tokens ?? value.cacheReadTokens
    write = value.cache_write_tokens ?? value.cacheWriteTokens
    total = value.totalTokens
    cacheAdditional = true
    completeScope = false
    diagnostics.add('Hermes session/message usage scope and cache semantics are not universally certified; totals remain partial.')
  }
  else if (provider === 'acp') {
    if (event.providerMetadata.acp_meta_usage !== true) {
      diagnostics.add('ACP usage_update reports context capacity, not additive token usage.')
      return undefined
    }
    input = value.inputTokens
    output = value.outputTokens
    read = value.cachedReadTokens
    total = value.totalTokens
    cacheAdditional = false
    completeScope = false
    diagnostics.add('ACP _meta.usage is a server-specific extension; totals remain partial.')
  }
  else if (provider === 'devin') {
    if (!('input_tokens' in value || 'output_tokens' in value || 'cache_read_tokens' in value || 'cache_creation_tokens' in value || 'context_input_tokens' in value)) {
      diagnostics.add('No evidence-backed additive token mapping exists for this provider or usage shape.')
      return undefined
    }
    input = value.input_tokens
    output = value.output_tokens
    read = value.cache_read_tokens
    write = value.cache_creation_tokens
    const inputCount = count(input, 'input', diagnostics)
    const outputCount = count(output, 'output', diagnostics)
    const readCount = count(read, 'cache read', diagnostics)
    const writeCount = count(write, 'cache creation', diagnostics)
    const contextInput = count(value.context_input_tokens, 'context_input_tokens', diagnostics)
    const allValid = [
      [input, inputCount],
      [output, outputCount],
      [read, readCount],
      [write, writeCount],
      [value.context_input_tokens, contextInput],
    ].every(([raw, parsed]) => raw === undefined || raw === null || parsed !== null)
    if (contextInput !== null && inputCount !== null && outputCount !== null && allValid) {
      const expectedContext = knownSum([inputCount, readCount ?? 0, writeCount ?? 0], diagnostics)
      total = knownSum([contextInput, outputCount], diagnostics)
      if (expectedContext === null || contextInput !== expectedContext) {
        completeScope = false
        diagnostics.add('Devin context_input_tokens disagrees with input and cache counters; totals are partial.')
      }
    }
    else if (!allValid || inputCount === null || outputCount === null || readCount === null || writeCount === null) {
      completeScope = false
    }
  }
  else {
    diagnostics.add('No evidence-backed additive token mapping exists for this provider or usage shape.')
    return undefined
  }
  const inputTokens = count(input, 'input', diagnostics)
  const outputTokens = count(output, 'output', diagnostics)
  const cacheCreationTokens = count(write, 'cache creation', diagnostics)
  const cacheReadTokens = count(read, 'cache read', diagnostics)
  const nativeTotal = count(total, 'total', diagnostics)
  const components = cacheAdditional
    ? provider === 'antigravity'
      ? [inputTokens, outputTokens, cacheReadTokens]
      : [inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens]
    : [inputTokens, outputTokens]
  const componentSum = knownSum(components, diagnostics)
  let complete = completeScope && (nativeTotal !== null || (componentSum !== null && components.every(value => value !== null)))
  if (completeScope && nativeTotal !== null && components.every(value => value !== null) && nativeTotal !== componentSum && provider !== 'qwen') {
    diagnostics.add('Native total disagrees with mapped components; the native total is retained and completeness is partial.')
    complete = false
  }
  if (['codex', 'qwen', 'grok'].includes(provider) && inputTokens !== null && cacheReadTokens !== null && cacheReadTokens > inputTokens) {
    diagnostics.add('Cached input exceeds input tokens; subset semantics are inconsistent.')
    complete = false
  }
  if (!complete)
    diagnostics.add('Token totals are partial: missing components or ambiguous counter scope are not treated as zero.')
  return {
    tokens: { inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalTokens: nativeTotal ?? componentSum },
    complete,
    model,
    cacheAdditional,
    cacheWrite1hTokens: cacheWrite1hTokens !== null && cacheCreationTokens !== null && cacheWrite1hTokens <= cacheCreationTokens ? cacheWrite1hTokens : null,
  }
}
function identity(provider: string, event: UsageFact, session: SessionAccumulator): string | undefined {
  if (provider === 'claude') {
    const context = object(event.providerMetadata.native_usage_context)
    const native = event.providerMetadata.native_usage_context === undefined && session.current?.sequence === event.record ? object(session.current.native) : {}
    const id = text(context.message_id) ?? text(object(native.message).id)
    const request = text(context.request_id) ?? text(native.requestId)
    return id === undefined ? undefined : JSON.stringify([id, request ?? session.ref.source, request === undefined ? event.timestamp : undefined])
  }
  if (provider === 'codex')
    return text(object(event.data.usage).response_id)
  if (provider === 'deepseek') {
    const native = session.current?.sequence === event.record ? object(session.current.native) : {}
    return text(object(object(native.data).message).id)
  }
  if (provider === 'devin')
    return text(event.providerMetadata.message_id) ?? text(event.providerMetadata.request_id)
  return text(event.id)
}
function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
}
function instant(timestamp: SessionEvent['timestamp']): number | undefined {
  if (timestamp === undefined)
    return undefined
  const value = timestamp.format === 'rfc3339' ? Date.parse(timestamp.value) : timestamp.value
  const clipped = new Date(value).getTime()
  return Number.isFinite(clipped) ? clipped : undefined
}
function calendarDay(value: number, formatter: Intl.DateTimeFormat): string {
  const parts = formatter.formatToParts(value)
  const year = parts.find(part => part.type === 'year')!.value
  const month = parts.find(part => part.type === 'month')!.value
  const day = parts.find(part => part.type === 'day')!.value
  return `${year}-${month}-${day}`
}
function refKey(ref: SessionRef): string {
  return JSON.stringify([ref.provider, ref.source])
}
function groupOf(session: SessionAccumulator, date: string | null, model: string | null, costTracked: boolean): UsageLedgerGroup {
  if (session.lastGroup?.date === date && session.lastGroup.model === model)
    return session.lastGroup
  const key = JSON.stringify([date, model])
  let group = session.groups.get(key)
  if (group === undefined) {
    group = { ...empty(costTracked), date, provider: session.ref.provider, model }
    session.groups.set(key, group)
  }
  session.lastGroup = group
  return group
}
function daily(groups: readonly UsageLedgerGroup[], partial = false, costTracked = false): UsageDailySummary[] {
  const days = new Map<string | null, { total: Aggregate, models: Map<string, UsageLedgerGroup> }>()
  for (const group of groups) {
    const day = days.get(group.date) ?? { total: empty(costTracked), models: new Map<string, UsageLedgerGroup>() }
    days.set(group.date, day)
    merge(day.total, group, partial || group.partial, group.usageEventCount)
    const key = JSON.stringify([group.provider, group.model])
    const model = day.models.get(key) ?? { ...empty(costTracked), date: group.date, provider: group.provider, model: group.model }
    merge(model, group, partial || group.partial, group.usageEventCount)
    day.models.set(key, model)
  }
  return [...days].sort(([a], [b]) => a === null ? b === null ? 0 : 1 : b === null ? -1 : a.localeCompare(b)).map(([date, day]) => ({
    date,
    ...summary(day.total),
    modelsUsed: [...new Set([...day.models.values()].flatMap(model => model.model === null ? [] : [model.model]))].sort(),
    modelBreakdowns: [...day.models.values()].sort((a, b) => JSON.stringify([a.provider, a.model]).localeCompare(JSON.stringify([b.provider, b.model]))).map(model => ({ provider: model.provider, model: model.model, ...summary(model) })),
  }))
}
function aggregate(groups: readonly UsageLedgerGroup[], partial: boolean, eventCount: number, costTracked = false): Aggregate {
  const result = empty(costTracked)
  for (const group of groups)
    merge(result, group, partial || group.partial)
  result.usageEventCount = eventCount
  return result
}

export class UsageLedger {
  readonly #timeZone: string
  readonly #formatter: Intl.DateTimeFormat | undefined
  readonly #options: UsageLedgerOptions
  readonly #selected: Set<string> | undefined
  readonly #sessions = new Map<string, SessionAccumulator>()
  readonly #providerIds: readonly string[]
  readonly #identities = new Map<string, SessionAccumulator>()
  readonly #imported = new Set<string>()
  readonly #pricing: UsagePricingResolver | undefined
  readonly #priceCache = new Map<string, UsagePrice | undefined>()
  #lastRef: SessionRef | undefined
  #lastSession: SessionAccumulator | undefined
  #utcDay: number | undefined
  #utcDate = ''

  constructor(refs: readonly SessionRef[], options: UsageLedgerOptions = {}) {
    this.#timeZone = options.timeZone ?? 'UTC'
    this.#options = options
    if (options.pricing !== undefined && typeof options.pricing !== 'function')
      throw new TypeError('usage pricing must be a resolver function')
    this.#pricing = options.pricing
    this.#selected = options.providers === undefined ? undefined : new Set(options.providers)
    this.#formatter = this.#timeZone === 'UTC' ? undefined : new Intl.DateTimeFormat('en-CA', { timeZone: this.#timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    if (options.since !== undefined && !isCalendarDate(options.since))
      throw new TypeError('--since must be a calendar date in YYYY-MM-DD format')
    if (options.until !== undefined && !isCalendarDate(options.until))
      throw new TypeError('--until must be a calendar date in YYYY-MM-DD format')
    if (options.since !== undefined && options.until !== undefined && options.since > options.until)
      throw new TypeError('--since must not be later than --until')
    this.#providerIds = [...new Set(options.providerIds ?? refs.map(ref => ref.provider))].filter(provider => !this.#selected || this.#selected.has(provider)).sort()
    for (const ref of refs) {
      if (this.#selected && !this.#selected.has(ref.provider))
        continue
      const diagnostics = new Set<string>()
      const partial = ref.metadata.parentSession !== undefined || ref.metadata.fork_boundary !== undefined || text(ref.metadata.parent_id) !== undefined
      if (partial)
        diagnostics.add('Native fork/replay metadata is present; retained history may overlap other sessions.')
      this.#sessions.set(refKey(ref), { ref, groups: new Map(), branches: new Map(), embeddedModels: undefined, diagnostics, partial, usageEventCount: 0, undatedUsageEventCount: 0 })
    }
  }

  add(ref: SessionRef, frame: SessionFrame): void {
    const session = this.#lastRef === ref ? this.#lastSession : this.#sessions.get(refKey(ref))
    this.#lastRef = ref
    this.#lastSession = session
    if (!session)
      return
    if (frame.type === 'metadata') {
      if (frame.patch.parentSessionId !== undefined) {
        session.partial = true
        session.diagnostics.add('Native parent session lineage is present; retained history may overlap other sessions.')
      }
      return
    }
    if (frame.type === 'record') {
      session.current = frame.record
      session.assistant = undefined
      session.embeddedModels = undefined
      const native = object(frame.record.native)
      if (ref.provider === 'cline' && Array.isArray(native.messages)) {
        session.embeddedModels = new WeakMap()
        for (const value of native.messages) {
          const message = object(value)
          const tokens = message.usage ?? message.metrics
          const model = text(message.model) ?? text(object(message.modelInfo).id)
          if (model !== undefined && typeof tokens === 'object' && tokens !== null)
            session.embeddedModels.set(tokens, model)
        }
      }
      const parent = text(native.parentId)
      const id = text(native.id)
      if (['pi', 'openclaw'].includes(ref.provider) && native.type === 'message' && parent !== undefined && id !== undefined) {
        const sibling = session.branches.get(parent)
        if (sibling !== undefined && sibling !== id) {
          session.partial = true
          session.diagnostics.add('Multiple Pi-style branches are present; all native message counters are counted, not only a selected branch.')
        }
        session.branches.set(parent, id)
      }
      return
    }
    if (frame.type === 'diagnostic') {
      session.diagnostics.add(frame.diagnostic.message)
      session.partial = true
      return
    }
    const event = frame.event
    if (event.type === 'assistant_message' && event.data.model !== undefined) {
      session.assistant = { record: event.record, ...(event.id === undefined ? {} : { id: event.id }), model: event.data.model }
      return
    }
    if (event.type === 'user_message') {
      session.assistant = undefined
      return
    }
    if (event.type !== 'usage')
      return
    this.#addUsage(ref, event, session)
  }

  addFact(ref: SessionRef, item: UsageFactItem): void {
    if (item.type !== 'usage') {
      this.add(ref, item)
      return
    }
    const session = this.#lastRef === ref ? this.#lastSession : this.#sessions.get(refKey(ref))
    this.#lastRef = ref
    this.#lastSession = session
    if (session !== undefined)
      this.#addUsage(ref, item, session)
  }

  /** Same date policy before provider fact/envelope creation; bounded undated observations are accounted here. */
  acceptTimestamp(ref: SessionRef, timestamp: Timestamp | undefined): boolean {
    const session = this.#lastRef === ref ? this.#lastSession : this.#sessions.get(refKey(ref))
    this.#lastRef = ref
    this.#lastSession = session
    if (session === undefined)
      return false
    const time = instant(timestamp)
    const date = time === undefined ? null : this.#calendarDay(time)
    if (date === null) {
      if (this.#options.since === undefined && this.#options.until === undefined)
        return true
      session.undatedUsageEventCount++
      return false
    }
    if ((this.#options.since !== undefined && date < this.#options.since) || (this.#options.until !== undefined && date > this.#options.until))
      return false
    session.selectedTimestamp = timestamp
    session.selectedDate = date
    return true
  }

  #addUsage(ref: SessionRef, event: UsageFact, session: SessionAccumulator): void {
    let date: string | null
    if (session.selectedDate !== undefined && session.selectedTimestamp === event.timestamp) {
      date = session.selectedDate
    }
    else {
      const time = instant(event.timestamp)
      date = time === undefined ? null : this.#calendarDay(time)
    }
    session.selectedDate = undefined
    session.selectedTimestamp = undefined
    if (date === null) {
      session.undatedUsageEventCount += 1
      if (this.#options.since !== undefined || this.#options.until !== undefined)
        return
    }
    if (date !== null && ((this.#options.since !== undefined && date < this.#options.since) || (this.#options.until !== undefined && date > this.#options.until)))
      return
    const projection = project(ref.provider, event, session)
    const id = identity(ref.provider, event, session)
    let devinConflict = false
    if (ref.provider === 'devin' && id !== undefined && projection !== undefined) {
      const signature = JSON.stringify([
        projection.tokens.inputTokens,
        projection.tokens.outputTokens,
        projection.tokens.cacheCreationTokens,
        projection.tokens.cacheReadTokens,
        projection.tokens.totalTokens,
        projection.model,
      ])
      const previous = session.devinSeen?.get(id)
      if (previous === signature)
        return
      if (previous !== undefined) {
        devinConflict = true
        session.partial = true
        session.diagnostics.add('Devin repeated message/request identity has conflicting token metrics; both rows were retained and totals are partial.')
      }
      else {
        (session.devinSeen ??= new Map()).set(id, signature)
      }
    }
    session.usageEventCount += 1
    if (projection === undefined)
      session.partial = true
    if (projection?.model === null)
      session.diagnostics.add('Model is unavailable for some usage; it is grouped under unknown instead of inferred from another record.')
    const group = groupOf(session, date, projection?.model ?? null, this.#pricing !== undefined)
    merge(group, projection?.tokens ?? unavailableTokens, projection === undefined || !projection.complete || projection.model === null || date === null, 1)
    if (projection !== undefined)
      this.#addCost(group, ref.provider, projection, event)
    if (id !== undefined) {
      const identityKey = JSON.stringify([ref.provider, ['claude', 'codex'].includes(ref.provider) ? null : ref.source, id])
      const previous = this.#identities.get(identityKey)
      if (previous !== undefined && !devinConflict) {
        for (const affected of [previous, session]) {
          affected.partial = true
          affected.diagnostics.add('Repeated response identity was retained in the token sum; distinct billable work cannot be established.')
        }
      }
      this.#identities.set(identityKey, session)
    }
    else if (projection !== undefined) {
      session.partial = true
      session.diagnostics.add('Response identity is absent; repeated work cannot be ruled out for this native counter sum.')
    }
    if (ref.provider === 'claude' && Array.isArray(object(event.data.usage).iterations)) {
      // The empirical advisor_message shape is a separate model contribution. Ordinary message iterations repeat outer counters.
      for (const iteration of object(event.data.usage).iterations as unknown[]) {
        const value = object(iteration)
        if (value.type !== 'advisor_message')
          continue
        const advisorEvent = { ...event, data: { usage: value } }
        const advisor = project('claude', advisorEvent, session)!
        const advisorModel = text(value.model) ?? null
        if (advisorModel === null)
          session.diagnostics.add('Advisor model is absent; its explicit token counters are grouped under unknown.')
        const advisorGroup = groupOf(session, date, advisorModel, this.#pricing !== undefined)
        merge(advisorGroup, advisor.tokens, !advisor.complete || advisorModel === null || date === null)
        this.#addCost(advisorGroup, 'claude', { ...advisor, model: advisorModel }, advisorEvent)
      }
    }
  }

  #priceFor(provider: string, model: string | null): UsagePrice | undefined {
    const key = JSON.stringify([provider, model])
    if (this.#priceCache.has(key))
      return this.#priceCache.get(key)
    const price = this.#pricing?.(model, provider)
    this.#priceCache.set(key, price)
    return price
  }

  #addCost(group: UsageLedgerGroup, provider: string, projection: Projection, event: UsageFact): void {
    const book = group.cost
    if (book === undefined || this.#pricing === undefined)
      return
    const tokens: Partial<Record<'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheWrite1h' | 'total', number>> = {}
    if (projection.tokens.inputTokens !== null)
      tokens.input = projection.tokens.inputTokens
    if (projection.tokens.outputTokens !== null)
      tokens.output = projection.tokens.outputTokens
    if (projection.tokens.cacheReadTokens !== null)
      tokens.cacheRead = projection.tokens.cacheReadTokens
    if (projection.tokens.cacheCreationTokens !== null)
      tokens.cacheWrite = projection.tokens.cacheCreationTokens
    if (projection.cacheWrite1hTokens !== null)
      tokens.cacheWrite1h = projection.cacheWrite1hTokens
    if (projection.tokens.totalTokens !== null)
      tokens.total = projection.tokens.totalTokens
    const total = projection.tokens.totalTokens
    const billable = [projection.tokens.inputTokens, projection.tokens.outputTokens, projection.tokens.cacheCreationTokens, projection.tokens.cacheReadTokens, total]
      .some(value => value !== null && value > 0)
    if (!billable)
      return
    const price = this.#priceFor(provider, projection.model)
    if (price === undefined) {
      book.unpricedEvents += 1
      return
    }
    const observation = usageObservation({
      native: event.data.usage,
      tokens,
      cacheReadIsSubsetOfInput: !projection.cacheAdditional,
      cacheWriteIsSubsetOfInput: !projection.cacheAdditional,
      countersAreCumulative: false,
    })
    const cost = estimateUsageCost(observation, price)
    if (cost === undefined) {
      book.unpricedEvents += 1
      return
    }
    const row = book.byCurrency.get(cost.currency) ?? { amount: 0, eventCount: 0 }
    row.amount += cost.amount
    row.eventCount += 1
    book.byCurrency.set(cost.currency, row)
    if (cost.partial === true)
      book.partial = true
  }

  #calendarDay(time: number): string {
    if (this.#formatter !== undefined)
      return calendarDay(time, this.#formatter)
    const day = Math.floor(time / 86_400_000)
    if (day !== this.#utcDay) {
      this.#utcDate = new Date(time).toISOString().slice(0, 10)
      this.#utcDay = day
    }
    return this.#utcDate
  }

  end(ref: SessionRef): void {
    const session = this.#lastRef === ref ? this.#lastSession : this.#sessions.get(refKey(ref))
    if (!session)
      return
    delete session.current
    session.assistant = undefined
    session.embeddedModels = undefined
    session.branches.clear()
    session.devinSeen?.clear()
    session.selectedDate = undefined
    session.selectedTimestamp = undefined
  }

  partition(): UsageLedgerPartition {
    for (const session of this.#sessions.values()) this.end(session.ref)
    return {
      schema: 'usage-partition/v2',
      sessions: Array.from(this.#sessions, ([key, session]) => ({
        key,
        groups: [...session.groups.values()],
        diagnostics: [...session.diagnostics],
        partial: session.partial,
        usageEventCount: session.usageEventCount,
        undatedUsageEventCount: session.undatedUsageEventCount,
      })),
      identities: Array.from(this.#identities, ([identity, session]) => [identity, refKey(session.ref)] as const),
    }
  }

  importPartition(partition: UsageLedgerPartition): void {
    if (partition.schema !== 'usage-partition/v2')
      throw new TypeError('unsupported usage partition')
    const keys = new Set<string>()
    for (const state of partition.sessions) {
      if (!this.#sessions.has(state.key) || keys.has(state.key) || this.#imported.has(state.key))
        throw new TypeError('unknown or repeated usage partition session')
      keys.add(state.key)
    }
    for (const [, key] of partition.identities) {
      if (!keys.has(key))
        throw new TypeError('identity points outside its usage partition')
    }
    for (const state of partition.sessions) {
      const session = this.#sessions.get(state.key)!
      this.end(session.ref)
      session.groups = new Map(state.groups.map((group) => {
        if (this.#pricing !== undefined)
          return [JSON.stringify([group.date, group.model]), group] as const
        const { cost: _cost, ...withoutCost } = group
        return [JSON.stringify([group.date, group.model]), withoutCost] as const
      }))
      delete session.lastGroup
      session.diagnostics = new Set(state.diagnostics)
      session.partial = state.partial
      session.usageEventCount = state.usageEventCount
      session.undatedUsageEventCount = state.undatedUsageEventCount
      this.#imported.add(state.key)
    }
    for (const [identity, key] of partition.identities) {
      const session = this.#sessions.get(key)!
      const previous = this.#identities.get(identity)
      if (previous !== undefined) {
        for (const affected of [previous, session]) {
          affected.partial = true
          affected.diagnostics.add('Repeated response identity was retained in the token sum; distinct billable work cannot be established.')
        }
      }
      this.#identities.set(identity, session)
    }
    this.#lastRef = undefined
    this.#lastSession = undefined
  }

  finish(): UsageSummary {
    const costTracked = this.#pricing !== undefined
    const allGroups: UsageLedgerGroup[] = []
    const byProvider = new Map<string, { aggregate: Aggregate, sessions: number, undated: number, diagnostics: Set<string> }>()
    for (const provider of this.#providerIds) {
      const diagnostics = new Set<string>()
      if (noUsage.has(provider))
        diagnostics.add('Huihua has no native usage mapping for this provider; token totals are unavailable.')
      else if (noTokenContract.has(provider))
        diagnostics.add('Native fields do not establish an additive token contract; token totals are unavailable.')
      byProvider.set(provider, { aggregate: empty(costTracked), sessions: 0, undated: 0, diagnostics })
    }
    const sessionReports = Array.from(this.#sessions.values(), (session): UsageSessionSummary => {
      this.end(session.ref)
      const groups = [...session.groups.values()]
      if (session.partial) {
        for (const group of groups) group.partial = true
      }
      allGroups.push(...groups)
      const total = aggregate(groups, session.partial, session.usageEventCount, costTracked)
      if (total.overflow.size > 0)
        session.diagnostics.add('Token aggregation exceeds the safe integer range; affected fields are unavailable.')
      const provider = byProvider.get(session.ref.provider)
      if (provider) {
        provider.sessions += 1
        provider.undated += session.undatedUsageEventCount
        merge(provider.aggregate, total, session.partial || total.partial, session.usageEventCount)
        for (const diagnostic of session.diagnostics) provider.diagnostics.add(diagnostic)
      }
      return {
        provider: session.ref.provider,
        id: session.ref.id,
        ...(session.ref.title === undefined ? {} : { title: session.ref.title }),
        source: session.ref.source,
        ...summary(total, session.partial),
        undatedUsageEventCount: session.undatedUsageEventCount,
        daily: daily(groups, session.partial, costTracked),
        diagnostics: [...session.diagnostics].sort(),
      }
    }).sort((a, b) => JSON.stringify([a.provider, a.source, a.id]).localeCompare(JSON.stringify([b.provider, b.source, b.id])))
    const providers = Array.from(byProvider, ([provider, state]): UsageProviderSummary => ({ provider, ...summary(state.aggregate), sessionCount: state.sessions, undatedUsageEventCount: state.undated, diagnostics: [...state.diagnostics, ...(state.aggregate.overflow.size > 0 ? ['Token aggregation exceeds the safe integer range; affected fields are unavailable.'] : [])].sort() }))
    const events = sessionReports.reduce((sum, session) => sum + session.usageEventCount, 0)
    const total = aggregate(allGroups, sessionReports.some(session => session.availability !== 'complete' && session.usageEventCount > 0), events, costTracked)
    return {
      sessionsScanned: sessionReports.length,
      usageEventCount: events,
      undatedUsageEventCount: sessionReports.reduce((sum, session) => sum + session.undatedUsageEventCount, 0),
      daily: daily(allGroups, false, costTracked),
      totals: summary(total),
      providers,
      sessions: sessionReports,
    }
  }
}

export function createUsageSummary(refs: readonly SessionRef[], frames: ReadonlyMap<string, readonly SessionFrame[]>, options: UsageLedgerOptions = {}): UsageSummary {
  const ledger = new UsageLedger(refs, options)
  for (const ref of refs) {
    for (const frame of frames.get(refKey(ref)) ?? []) ledger.add(ref, frame)
    ledger.end(ref)
  }
  return ledger.finish()
}

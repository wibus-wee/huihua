/**
 * Normalized token buckets for one native usage payload.
 * A missing bucket means the producer did not report it; it is never zero.
 */
export interface UsageTokenCounts {
  readonly input?: number
  readonly output?: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  readonly reasoning?: number
  readonly total?: number
}

/** Where a native amount came from: the producer, an estimate, or an unclassified native payload. */
export type UsageCostSource = 'provider_reported' | 'estimated' | 'unclassified'

export interface UsageCost {
  readonly amount: number
  readonly currency: string
  readonly source: UsageCostSource
  /** The producer's own payload marks this amount as incomplete. */
  readonly partial?: boolean
}

/** The native counter scope: one response, an agent turn, or a whole-session checkpoint. */
export type UsageScope = 'response' | 'turn' | 'session'

/**
 * A typed view of one native usage payload.
 * It adds shape and semantics, never values: unreported counters stay absent and
 * `native` is the untouched producer object.
 */
export interface UsageObservation {
  readonly tokens?: UsageTokenCounts
  /** Cache read is already part of input (OpenAI-style cached input) rather than additional. */
  readonly cacheReadIsSubsetOfInput?: boolean
  /** Counters are running totals, not additive per-response amounts. */
  readonly countersAreCumulative?: boolean
  readonly scope?: UsageScope
  readonly cost?: UsageCost
  readonly native: unknown
}

/** Caller-supplied native values; invalid counters are omitted instead of coerced. */
export interface UsageObservationInit {
  readonly tokens?: Partial<Record<keyof UsageTokenCounts, unknown>>
  readonly cacheReadIsSubsetOfInput?: boolean
  readonly countersAreCumulative?: boolean
  readonly scope?: UsageScope
  readonly cost?: UsageCost
  readonly native: unknown
}

const tokenKeys = [
  'input',
  'output',
  'cacheRead',
  'cacheWrite',
  'reasoning',
  'total',
] as const satisfies readonly (keyof UsageTokenCounts)[]

function counter(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function reviewedCost(value: UsageCost): UsageCost {
  if (!Number.isFinite(value.amount) || value.amount < 0)
    throw new TypeError('usage cost amount must be a finite non-negative number')
  if (typeof value.currency !== 'string' || value.currency === '')
    throw new TypeError('usage cost currency must be a non-empty string')
  if (!['provider_reported', 'estimated', 'unclassified'].includes(value.source))
    throw new TypeError('usage cost source must be provider_reported, estimated or unclassified')
  return { ...value }
}

/**
 * Build a typed observation from native values.
 * Non-counter token values are dropped, not repaired; an invalid cost is a caller error.
 */
export function usageObservation(init: UsageObservationInit): UsageObservation {
  const tokens = tokenKeys.flatMap((key) => {
    const value = counter(init.tokens?.[key])
    return value === undefined ? [] : [[key, value] as const]
  })
  return {
    ...(tokens.length === 0 ? {} : { tokens: Object.fromEntries(tokens) }),
    ...(init.cacheReadIsSubsetOfInput === undefined ? {} : { cacheReadIsSubsetOfInput: init.cacheReadIsSubsetOfInput }),
    ...(init.countersAreCumulative === undefined ? {} : { countersAreCumulative: init.countersAreCumulative }),
    ...(init.scope === undefined ? {} : { scope: init.scope }),
    ...(init.cost === undefined ? {} : { cost: reviewedCost(init.cost) }),
    native: init.native,
  }
}

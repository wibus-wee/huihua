/**
 * Normalized token buckets for one native usage payload.
 * A missing bucket means the producer did not report it; it is never zero.
 */
export interface UsageTokenCounts {
  readonly input?: number
  readonly output?: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  /** Portion of cacheWrite written for a one-hour cache lifetime; a subset of cacheWrite. */
  readonly cacheWrite1h?: number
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
  /** Cache write is already part of input rather than additional. */
  readonly cacheWriteIsSubsetOfInput?: boolean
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
  readonly cacheWriteIsSubsetOfInput?: boolean
  readonly countersAreCumulative?: boolean
  readonly scope?: UsageScope
  readonly cost?: UsageCost
  readonly native: unknown
}

/** Whole-request prices in currency units per one million tokens. */
export interface UsagePrice {
  readonly currency: string
  readonly inputPerMillion: number
  readonly outputPerMillion: number
  readonly cacheReadPerMillion?: number
  readonly cacheWritePerMillion?: number
  readonly cacheWrite1hPerMillion?: number
  /**
   * Prices for whole requests whose prompt tokens exceed above. The highest
   * exceeded tier applies to the whole request; omitted cache rates inherit
   * the base price's rates.
   */
  readonly tiers?: readonly UsagePriceTier[]
}

export interface UsagePriceTier {
  readonly above: number
  readonly inputPerMillion: number
  readonly outputPerMillion: number
  readonly cacheReadPerMillion?: number
  readonly cacheWritePerMillion?: number
  readonly cacheWrite1hPerMillion?: number
}

const tokenKeys = [
  'input',
  'output',
  'cacheRead',
  'cacheWrite',
  'cacheWrite1h',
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
    ...(init.cacheWriteIsSubsetOfInput === undefined ? {} : { cacheWriteIsSubsetOfInput: init.cacheWriteIsSubsetOfInput }),
    ...(init.countersAreCumulative === undefined ? {} : { countersAreCumulative: init.countersAreCumulative }),
    ...(init.scope === undefined ? {} : { scope: init.scope }),
    ...(init.cost === undefined ? {} : { cost: reviewedCost(init.cost) }),
    native: init.native,
  }
}

function rate(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0)
    throw new TypeError(`usage price ${field} must be a finite non-negative number`)
  return value
}

function reviewedPrice(price: UsagePrice): UsagePrice {
  if (typeof price.currency !== 'string' || price.currency === '')
    throw new TypeError('usage price currency must be a non-empty string')
  rate(price.inputPerMillion, 'inputPerMillion')
  rate(price.outputPerMillion, 'outputPerMillion')
  for (const field of ['cacheReadPerMillion', 'cacheWritePerMillion', 'cacheWrite1hPerMillion'] as const) {
    const value = price[field]
    if (value !== undefined)
      rate(value, field)
  }
  for (const [index, tier] of (price.tiers ?? []).entries()) {
    if (!Number.isSafeInteger(tier.above) || tier.above < 0)
      throw new TypeError(`usage price tier ${index} above must be a non-negative safe integer`)
    rate(tier.inputPerMillion, `tiers[${index}].inputPerMillion`)
    rate(tier.outputPerMillion, `tiers[${index}].outputPerMillion`)
    for (const field of ['cacheReadPerMillion', 'cacheWritePerMillion', 'cacheWrite1hPerMillion'] as const) {
      const value = tier[field]
      if (value !== undefined)
        rate(value, `tiers[${index}].${field}`)
    }
  }
  return price
}

function tokenValue(value: number | undefined, field: string): number | undefined {
  if (value === undefined)
    return undefined
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`usage token ${field} must be a non-negative safe integer`)
  return value
}

/**
 * Estimate one call's cost from a typed observation and a caller-supplied price.
 * No catalog, network lookup or currency conversion is performed. A missing
 * reported counter or an unpriced observed bucket leaves the amount partial;
 * cumulative observations cannot be priced as one call and return undefined.
 * Cache rates the price does not name are covered by the input rate when their
 * tokens are part of input; extra cache tokens without a rate stay partial.
 * Reasoning tokens are not charged separately: vendors bill them inside output.
 */
export function estimateUsageCost(observation: UsageObservation, price: UsagePrice): UsageCost | undefined {
  reviewedPrice(price)
  if (observation.countersAreCumulative === true)
    return undefined
  const tokens = observation.tokens
  if (tokens === undefined)
    return undefined
  const input = tokenValue(tokens.input, 'input')
  const output = tokenValue(tokens.output, 'output')
  const cacheRead = tokenValue(tokens.cacheRead, 'cacheRead')
  const cacheWrite = tokenValue(tokens.cacheWrite, 'cacheWrite')
  const cacheWrite1h = tokenValue(tokens.cacheWrite1h, 'cacheWrite1h')
  if (cacheWrite1h !== undefined && (cacheWrite === undefined || cacheWrite1h > cacheWrite))
    return undefined
  const readSubset = observation.cacheReadIsSubsetOfInput === true
  const writeSubset = observation.cacheWriteIsSubsetOfInput === true
  interface Rates {
    readonly input: number
    readonly output: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly cacheWrite1h?: number
  }
  const base: Rates = {
    input: price.inputPerMillion,
    output: price.outputPerMillion,
    ...(price.cacheReadPerMillion === undefined ? {} : { cacheRead: price.cacheReadPerMillion }),
    ...(price.cacheWritePerMillion === undefined ? {} : { cacheWrite: price.cacheWritePerMillion }),
    ...(price.cacheWrite1hPerMillion === undefined ? {} : { cacheWrite1h: price.cacheWrite1hPerMillion }),
  }
  let rates = base
  if (price.tiers !== undefined && price.tiers.length > 0) {
    if (input === undefined)
      return undefined
    let prompt = input
    if (!readSubset) {
      if (cacheRead === undefined)
        return undefined
      prompt += cacheRead
    }
    if (!writeSubset) {
      if (cacheWrite === undefined)
        return undefined
      prompt += cacheWrite
    }
    let selected: UsagePriceTier | undefined
    for (const tier of price.tiers) {
      if (prompt > tier.above && (selected === undefined || tier.above > selected.above))
        selected = tier
    }
    if (selected !== undefined) {
      const cacheReadRate = selected.cacheReadPerMillion ?? base.cacheRead
      const cacheWriteRate = selected.cacheWritePerMillion ?? base.cacheWrite
      const cacheWrite1hRate = selected.cacheWrite1hPerMillion ?? base.cacheWrite1h
      rates = {
        input: selected.inputPerMillion,
        output: selected.outputPerMillion,
        ...(cacheReadRate === undefined ? {} : { cacheRead: cacheReadRate }),
        ...(cacheWriteRate === undefined ? {} : { cacheWrite: cacheWriteRate }),
        ...(cacheWrite1hRate === undefined ? {} : { cacheWrite1h: cacheWrite1hRate }),
      }
    }
  }
  let amount = 0
  let known = false
  let partial = false
  const add = (tokens: number, perMillion: number): void => {
    amount += tokens * perMillion
    known = true
  }
  // Input-rate tokens exclude cache buckets that this price bills separately.
  const splitRead = rates.cacheRead !== undefined
  const splitWrite = rates.cacheWrite !== undefined || rates.cacheWrite1h !== undefined
  if (input !== undefined) {
    if ((readSubset && cacheRead === undefined && splitRead)
      || (writeSubset && cacheWrite === undefined && splitWrite)) {
      partial = true
    }
    else {
      const fresh = input
        - (readSubset && splitRead && cacheRead !== undefined ? cacheRead : 0)
        - (writeSubset && splitWrite && cacheWrite !== undefined ? cacheWrite : 0)
      if (fresh < 0)
        return undefined
      add(fresh, rates.input)
    }
  }
  else {
    partial = true
  }
  if (output !== undefined)
    add(output, rates.output)
  else
    partial = true
  if (cacheRead !== undefined) {
    if (rates.cacheRead !== undefined)
      add(cacheRead, rates.cacheRead)
    else if (!readSubset && cacheRead > 0)
      partial = true
  }
  else if (rates.cacheRead !== undefined) {
    partial = true
  }
  if (cacheWrite !== undefined) {
    if (cacheWrite1h !== undefined) {
      const oneHourRate = rates.cacheWrite1h ?? rates.cacheWrite
      if (oneHourRate !== undefined)
        add(cacheWrite1h, oneHourRate)
      else if (cacheWrite1h > 0)
        partial = true
      const rest = cacheWrite - cacheWrite1h
      if (rest > 0) {
        if (rates.cacheWrite !== undefined)
          add(rest, rates.cacheWrite)
        else
          partial = true
      }
    }
    else if (rates.cacheWrite !== undefined) {
      add(cacheWrite, rates.cacheWrite)
    }
    else if (!writeSubset && cacheWrite > 0) {
      partial = true
    }
  }
  else if (rates.cacheWrite !== undefined) {
    partial = true
  }
  if (!known || !Number.isFinite(amount))
    return undefined
  return {
    amount: amount / 1e6,
    currency: price.currency,
    source: 'estimated',
    ...(partial ? { partial: true } : {}),
  }
}

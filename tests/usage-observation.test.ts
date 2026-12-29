import assert from 'node:assert/strict'
import { it } from 'node:test'

import type { Session, SessionEvent } from '../src/index.ts'
import { estimateUsageCost, usageObservation, usageOf } from '../src/index.ts'

void it('usageObservation keeps valid native counters and the untouched payload', () => {
  const native = { input: 10, output: 4, cacheRead: 2 }
  const observation = usageObservation({
    native,
    tokens: { input: 10, output: 4, cacheRead: 2, cacheWrite: -1, reasoning: 1.5, total: '30' },
    cacheReadIsSubsetOfInput: false,
    countersAreCumulative: false,
    scope: 'response',
    cost: { amount: 0.002, currency: 'USD', source: 'provider_reported' },
  })
  assert.equal(observation.native, native)
  assert.deepEqual(observation.tokens, { input: 10, output: 4, cacheRead: 2 })
  assert.equal(observation.cacheReadIsSubsetOfInput, false)
  assert.equal(observation.countersAreCumulative, false)
  assert.equal(observation.scope, 'response')
  assert.deepEqual(observation.cost, { amount: 0.002, currency: 'USD', source: 'provider_reported' })
  assert.equal(usageObservation({ native }).tokens, undefined)
})

void it('usage cost refuses invented amounts', () => {
  assert.throws(
    () => usageObservation({ native: {}, cost: { amount: -1, currency: 'USD', source: 'estimated' } }),
    /non-negative/,
  )
  assert.throws(
    () => usageObservation({ native: {}, cost: { amount: 1, currency: '', source: 'estimated' } }),
    /currency/,
  )
})

void it('usageObservation retains the one-hour cache-write subset bucket', () => {
  const observation = usageObservation({
    native: {},
    tokens: { input: 1, cacheWrite: 10, cacheWrite1h: 4, output: -1 },
    cacheReadIsSubsetOfInput: true,
    cacheWriteIsSubsetOfInput: false,
  })
  assert.deepEqual(observation.tokens, { input: 1, cacheWrite: 10, cacheWrite1h: 4 })
  assert.equal(observation.cacheReadIsSubsetOfInput, true)
  assert.equal(observation.cacheWriteIsSubsetOfInput, false)
})

void it('estimateUsageCost prices additive, subset and tiered token buckets', () => {
  const price = {
    currency: 'USD',
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
    cacheWrite1hPerMillion: 6,
  }
  const additional = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 200, output: 100, cacheRead: 800, cacheWrite: 100, cacheWrite1h: 40 },
    cacheReadIsSubsetOfInput: false,
    cacheWriteIsSubsetOfInput: false,
  }), price)
  assert.deepEqual(additional, { amount: 0.002805, currency: 'USD', source: 'estimated' })
  const subsetInput = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 1000, output: 100, cacheRead: 800, cacheWrite: 100, cacheWrite1h: 40 },
    cacheReadIsSubsetOfInput: true,
    cacheWriteIsSubsetOfInput: false,
  }), price)
  assert.deepEqual(subsetInput, { amount: 0.002805, currency: 'USD', source: 'estimated' })
  const subsetWrite = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 300, output: 100, cacheWrite: 100, cacheWrite1h: 40 },
    cacheReadIsSubsetOfInput: false,
    cacheWriteIsSubsetOfInput: true,
  }), { currency: 'USD', inputPerMillion: 3, outputPerMillion: 15, cacheWritePerMillion: 3.75 })
  assert.deepEqual(subsetWrite, { amount: 0.002475, currency: 'USD', source: 'estimated' })

  const tiered = {
    currency: 'USD',
    inputPerMillion: 10,
    outputPerMillion: 20,
    cacheReadPerMillion: 1,
    cacheWritePerMillion: 2,
    tiers: [
      { above: 1000, inputPerMillion: 20, outputPerMillion: 40, cacheReadPerMillion: 0.5 },
    ],
  }
  const base = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
  }), tiered)
  assert.deepEqual(base, { amount: 0.012, currency: 'USD', source: 'estimated' })
  const above = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 1001, output: 0, cacheRead: 100, cacheWrite: 0 },
  }), tiered)
  assert.deepEqual(above, { amount: 0.02007, currency: 'USD', source: 'estimated' })
})

void it('estimateUsageCost marks missing counters or rates partial instead of zero', () => {
  const partial = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 100 },
  }), { currency: 'USD', inputPerMillion: 3, outputPerMillion: 15 })
  assert.deepEqual(partial, { amount: 0.0003, currency: 'USD', source: 'estimated', partial: true })
  const unpricedCache = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 100, output: 100, cacheRead: 50 },
    cacheReadIsSubsetOfInput: false,
  }), { currency: 'USD', inputPerMillion: 3, outputPerMillion: 15 })
  assert.deepEqual(unpricedCache, { amount: 0.0018, currency: 'USD', source: 'estimated', partial: true })
  const coveredSubset = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 1000, output: 100, cacheRead: 800 },
    cacheReadIsSubsetOfInput: true,
  }), { currency: 'USD', inputPerMillion: 3, outputPerMillion: 15 })
  assert.deepEqual(coveredSubset, { amount: 0.0045, currency: 'USD', source: 'estimated' })
  const oneHourOnly = estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 300, output: 0, cacheWrite: 100, cacheWrite1h: 40 },
    cacheWriteIsSubsetOfInput: true,
  }), { currency: 'USD', inputPerMillion: 3, outputPerMillion: 15, cacheWrite1hPerMillion: 6 })
  assert.deepEqual(oneHourOnly, { amount: 0.00084, currency: 'USD', source: 'estimated', partial: true })
  assert.equal(estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 1, output: 1 },
    countersAreCumulative: true,
  }), { currency: 'USD', inputPerMillion: 1, outputPerMillion: 1 }), undefined)
  assert.equal(estimateUsageCost(usageObservation({
    native: {},
    tokens: { cacheWrite: 10, cacheWrite1h: 11 },
  }), { currency: 'USD', inputPerMillion: 1, outputPerMillion: 1 }), undefined)
  assert.equal(estimateUsageCost(usageObservation({
    native: {},
    tokens: { input: 10, cacheRead: 11 },
    cacheReadIsSubsetOfInput: true,
  }), { currency: 'USD', inputPerMillion: 1, outputPerMillion: 1, cacheReadPerMillion: 0.1 }), undefined)
  assert.equal(estimateUsageCost(usageObservation({ native: {}, tokens: { total: 10 } }), { currency: 'USD', inputPerMillion: 1, outputPerMillion: 1 }), undefined)
})

void it('estimateUsageCost rejects invalid caller prices and token counters', () => {
  const valid = { currency: 'USD', inputPerMillion: 1, outputPerMillion: 2 }
  const observation = usageObservation({ native: {}, tokens: { input: 1, output: 1 } })
  for (const price of [
    { ...valid, currency: '' },
    { ...valid, inputPerMillion: -1 },
    { ...valid, outputPerMillion: Number.NaN },
    { ...valid, cacheReadPerMillion: Number.POSITIVE_INFINITY },
    { ...valid, tiers: [{ above: 1.5, inputPerMillion: 1, outputPerMillion: 2 }] },
  ]) {
    assert.throws(() => estimateUsageCost(observation, price), /usage price/)
  }
  assert.throws(
    () => estimateUsageCost({ native: {}, tokens: { input: -1 } }, valid),
    /usage token input/,
  )
})

void it('usageOf reads usage events with an optional typed observation', () => {
  const event: SessionEvent = {
    sequence: 1,
    record: 1,
    providerMetadata: {},
    type: 'usage',
    data: {
      usage: { input: 1 },
      observation: usageObservation({ native: { input: 1 }, tokens: { input: 1 } }),
    },
  }
  const session: Pick<Session, 'events'> = { events: [event] }
  const [usage] = usageOf(session)
  assert.equal(usage?.data.observation?.tokens?.input, 1)
  assert.deepEqual(usage?.data.usage, { input: 1 })
})

import assert from 'node:assert/strict'
import { it } from 'node:test'

import type { Session, SessionEvent } from '../src/index.ts'
import { usageObservation, usageOf } from '../src/index.ts'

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

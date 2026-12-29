import assert from 'node:assert/strict'
import { it } from 'node:test'

import type { SessionFrame, SessionRef, UsageFact } from '../src/index.ts'
import { createUsageSummary, UsageLedger } from '../src/index.ts'
import {
  createUsageSummary as observeCreateUsageSummary,
  UsageLedger as ObserveUsageLedger,
} from '../src/observe/index.ts'

const ref: SessionRef = {
  id: 'session',
  provider: 'claude',
  source: { path: 'memory:usage-ledger', format: 'jsonl' },
  metadata: {},
}
const key = JSON.stringify([ref.provider, ref.source])

function usageFrame(
  sequence: number,
  date: string,
  model: string,
  usage: Record<string, unknown>,
  message: string,
): SessionFrame {
  return {
    type: 'event',
    event: {
      sequence,
      record: sequence,
      id: message,
      timestamp: { format: 'rfc3339', value: `${date}T00:00:00Z` },
      providerMetadata: { native_usage_context: { model, message_id: message } },
      type: 'usage',
      data: { usage },
    },
  }
}

function fixtureFrames(): SessionFrame[] {
  return [
    usageFrame(0, '2026-01-01', 'model-a', {
      input_tokens: 200,
      output_tokens: 100,
      cache_creation_input_tokens: 100,
      cache_read_input_tokens: 800,
      cache_creation: { ephemeral_5m_input_tokens: 60, ephemeral_1h_input_tokens: 40 },
    }, 'message-1'),
    usageFrame(1, '2026-01-01', 'model-a', {
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    }, 'message-2'),
    usageFrame(2, '2026-01-02', 'model-b', {
      input_tokens: 10,
      output_tokens: 10,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    }, 'message-3'),
    usageFrame(3, '2026-01-02', 'model-c', {
      input_tokens: 7,
      output_tokens: 3,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    }, 'message-4'),
  ]
}

const prices = {
  'model-a': { currency: 'USD', inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3, cacheWritePerMillion: 3.75, cacheWrite1hPerMillion: 6 },
  'model-b': { currency: 'EUR', inputPerMillion: 2, outputPerMillion: 4 },
}

void it('public usage ledger exposes the same API from root and observe', () => {
  assert.equal(UsageLedger, ObserveUsageLedger)
  assert.equal(createUsageSummary, observeCreateUsageSummary)
})

void it('usage summary costs estimate each event and aggregate currencies with unpriced counts', () => {
  const frames = fixtureFrames()
  const calls: { model: string | null, provider: string }[] = []
  const summary = createUsageSummary([ref], new Map([[key, frames]]), {
    timeZone: 'UTC',
    pricing: (model, provider) => {
      calls.push({ model, provider })
      return model === null ? undefined : prices[model as keyof typeof prices]
    },
  })
  assert.equal(summary.totals.inputTokens, 317)
  assert.equal(summary.totals.outputTokens, 163)
  assert.equal(summary.totals.unpricedUsageEventCount, 1)
  assert.deepEqual(summary.totals.costs, [
    { currency: 'EUR', amount: 0.00006, source: 'estimated', pricedEventCount: 1, partial: false },
    { currency: 'USD', amount: 0.003855, source: 'estimated', pricedEventCount: 2, partial: false },
  ])
  assert.deepEqual(calls, [
    { model: 'model-a', provider: 'claude' },
    { model: 'model-b', provider: 'claude' },
    { model: 'model-c', provider: 'claude' },
  ])
  const day1 = summary.daily.find(day => day.date === '2026-01-01')
  assert.deepEqual(day1?.costs, [
    { currency: 'USD', amount: 0.003855, source: 'estimated', pricedEventCount: 2, partial: false },
  ])
  const modelA = day1?.modelBreakdowns.find(model => model.model === 'model-a')
  assert.deepEqual(modelA?.costs, [
    { currency: 'USD', amount: 0.003855, source: 'estimated', pricedEventCount: 2, partial: false },
  ])
  const day2 = summary.daily.find(day => day.date === '2026-01-02')
  assert.deepEqual(day2?.costs, [
    { currency: 'EUR', amount: 0.00006, source: 'estimated', pricedEventCount: 1, partial: false },
  ])
  assert.equal(day2?.unpricedUsageEventCount, 1)
  assert.equal(summary.sessions[0]?.unpricedUsageEventCount, 1)
})

void it('usage summary omits cost fields when no pricing resolver is configured', () => {
  const summary = createUsageSummary([ref], new Map([[key, fixtureFrames()]]), { timeZone: 'UTC' })
  assert.equal('costs' in summary.totals, false)
  assert.equal('unpricedUsageEventCount' in summary.totals, false)
  assert.equal('costs' in summary.daily[0]!, false)
  assert.equal(JSON.stringify(summary).includes('"costs"'), false)
})

void it('usage ledger applies pricing to facts and transports costs through partitions', () => {
  const facts: UsageFact[] = [
    {
      type: 'usage',
      record: 0,
      id: 'fact-1',
      timestamp: { format: 'rfc3339', value: '2026-01-03T00:00:00Z' },
      providerMetadata: { native_usage_context: { model: 'model-b', message_id: 'fact-1' } },
      data: { usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
    },
  ]
  const pricing = (model: string | null) => model === 'model-b' ? prices['model-b'] : undefined
  const direct = new UsageLedger([ref], { timeZone: 'UTC', pricing })
  for (const fact of facts) direct.addFact(ref, fact)
  direct.end(ref)
  const expected = direct.finish()
  assert.deepEqual(expected.totals.costs, [
    { currency: 'EUR', amount: 0.00006, source: 'estimated', pricedEventCount: 1, partial: false },
  ])
  const child = new UsageLedger([ref], { timeZone: 'UTC', pricing })
  for (const fact of facts) child.addFact(ref, fact)
  child.end(ref)
  const partition = structuredClone(child.partition())
  const parent = new UsageLedger([ref], { timeZone: 'UTC', pricing })
  parent.importPartition(partition)
  assert.deepEqual(parent.finish(), expected)
  assert.throws(() => parent.importPartition(partition), /repeated usage partition/)
})

void it('usage ledger marks cost rows partial with fork and duplicate identity uncertainty', () => {
  const frames = fixtureFrames()
  frames.push(usageFrame(4, '2026-01-01', 'model-a', {
    input_tokens: 1,
    output_tokens: 1,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  }, 'message-1'))
  const summary = createUsageSummary([ref], new Map([[key, frames]]), {
    timeZone: 'UTC',
    pricing: model => model === 'model-a' ? prices['model-a'] : undefined,
  })
  assert.equal(summary.totals.costs?.length, 1)
  assert.equal(summary.totals.costs?.[0]?.partial, true)
  assert.ok(summary.sessions[0]?.diagnostics.some(message => message.startsWith('Repeated response identity')))
})

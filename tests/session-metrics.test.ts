import assert from 'node:assert/strict'
import { it } from 'node:test'

import type { SessionEvent } from '../src/index.ts'
import { createSessionMetrics, sessionMetricsOf, usageObservation } from '../src/index.ts'

function event(
  sequence: number,
  type: SessionEvent['type'],
  timestamp?: SessionEvent['timestamp'],
  data: unknown = {},
): SessionEvent {
  return {
    sequence,
    record: sequence,
    providerMetadata: {},
    ...(timestamp === undefined ? {} : { timestamp }),
    type,
    data,
  } as SessionEvent
}

void it('sessionMetricsOf counts explicit event facts and sorted tool names without pairing IDs', () => {
  const events: SessionEvent[] = [
    event(0, 'user_message', { format: 'rfc3339', value: '2026-01-01T00:00:02Z' }, { content: [] }),
    event(1, 'assistant_message', { format: 'rfc3339', value: '2026-01-01T00:00:01Z' }, { content: [], model: 'model-b' }),
    event(2, 'assistant_message', { format: 'unix_millis', value: 1767225605000 }, { content: [], model: 'model-a' }),
    event(3, 'reasoning', undefined, {}),
    event(4, 'tool_call', { format: 'unix_millis', value: 1767225603000 }, { callId: 'same', toolName: 'bash', arguments: {} }),
    event(5, 'tool_call', undefined, { callId: 'same', toolName: 'read', arguments: {} }),
    event(6, 'tool_result', undefined, { callId: 'same', toolName: 'bash', result: null, isError: true }),
    event(7, 'tool_result', undefined, { callId: 'unattributed', result: null, isError: true }),
    event(8, 'file_change', undefined, { path: 'a.ts', operation: 'modify' }),
    event(9, 'subagent', undefined, { agentId: 'child', kind: 'started', metadata: {} }),
    event(10, 'command', undefined, { command: 'pwd' }),
    event(11, 'permission_request', undefined, { request: {} }),
    event(12, 'error', undefined, { details: {} }),
    event(13, 'system', undefined, { sourceType: 'x', payload: {} }),
    event(14, 'unknown', undefined, { sourceType: 'y', payload: {} }),
    event(15, 'usage', { format: 'rfc3339', value: 'not-a-date' }, {
      usage: { input: 1 },
      observation: usageObservation({ native: { input: 1 }, tokens: { input: 1 } }),
    }),
  ]
  const metrics = sessionMetricsOf({ events })
  assert.equal(metrics.events, 16)
  assert.equal(metrics.userMessages, 1)
  assert.equal(metrics.assistantMessages, 2)
  assert.equal(metrics.reasoning, 1)
  assert.equal(metrics.toolCalls, 2)
  assert.equal(metrics.toolResults, 2)
  assert.equal(metrics.toolResultErrors, 2)
  assert.equal(metrics.unattributedToolResults, 1)
  assert.equal(metrics.fileChanges, 1)
  assert.equal(metrics.subagents, 1)
  assert.equal(metrics.commands, 1)
  assert.equal(metrics.permissionRequests, 1)
  assert.equal(metrics.errors, 1)
  assert.equal(metrics.systems, 1)
  assert.equal(metrics.unknowns, 1)
  assert.equal(metrics.usageEvents, 1)
  assert.equal(metrics.observedUsageEvents, 1)
  assert.deepEqual(metrics.models, ['model-a', 'model-b'])
  assert.deepEqual(metrics.tools, [
    { toolName: 'bash', calls: 1, results: 1, resultErrors: 1 },
    { toolName: 'read', calls: 1, results: 0, resultErrors: 0 },
  ])
  assert.deepEqual(metrics.time, {
    earliest: { format: 'rfc3339', value: '2026-01-01T00:00:01Z' },
    latest: { format: 'unix_millis', value: 1767225605000 },
    durationMs: 4000,
    timestamped: 4,
    undated: 12,
  })
})

void it('incremental session metrics return immutable snapshots and tolerate future event types', () => {
  const accumulator = createSessionMetrics()
  accumulator.add(event(0, 'user_message', undefined, { content: [] }))
  const first = accumulator.result()
  accumulator.add(event(1, 'tool_call', { format: 'unix_millis', value: 10 }, { toolName: 'write', arguments: {} }))
  const second = accumulator.result()
  assert.equal(first.events, 1)
  assert.equal(first.toolCalls, 0)
  assert.equal(second.events, 2)
  assert.equal(second.toolCalls, 1)
  assert.equal(second.time.durationMs, 0)
  assert.notEqual(first.tools, second.tools)
  const future = { ...event(2, 'usage'), type: 'future' } as unknown as SessionEvent
  accumulator.add(future)
  assert.equal(accumulator.result().unknowns, 1)
})

void it('sessionMetricsOf accepts a minimal event collection like other observe projections', () => {
  const metrics = sessionMetricsOf({ events: [] })
  assert.equal(metrics.events, 0)
  assert.equal(metrics.time.timestamped, 0)
  assert.deepEqual(metrics.tools, [])
})

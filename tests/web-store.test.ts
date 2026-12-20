import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'

import { createSessionViewAccumulator } from '../packages/web/src/session-view.ts'
import type { Diagnostic, SessionEvent, SessionFrame, SessionRef } from '../src/browser/index.ts'

function makeRef(id: string, title?: string): SessionRef {
  return {
    id,
    provider: 'claude',
    ...(title === undefined ? {} : { title }),
    source: {
      format: 'jsonl',
      path: `/sessions/${id}.jsonl`,
    },
    metadata: {},
  }
}

function userMessage(sequence: number, text: string): SessionEvent {
  return {
    sequence,
    record: sequence,
    type: 'user_message',
    providerMetadata: {},
    data: { content: [{ type: 'text', data: text }] },
  }
}

function toolCall(sequence: number, callId: string | undefined, toolName = 'shell'): SessionEvent {
  return {
    sequence,
    record: sequence,
    type: 'tool_call',
    providerMetadata: {},
    data: {
      ...(callId === undefined ? {} : { callId }),
      toolName,
      arguments: { command: `cmd-${sequence}` },
    },
  }
}

function toolResult(sequence: number, callId: string | undefined, result: unknown, isError = false): SessionEvent {
  return {
    sequence,
    record: sequence,
    type: 'tool_result',
    providerMetadata: {},
    data: {
      ...(callId === undefined ? {} : { callId }),
      toolName: 'shell',
      result,
      isError,
    },
  }
}

function usageEvent(sequence: number): SessionEvent {
  return {
    sequence,
    record: sequence,
    type: 'usage',
    providerMetadata: {},
    data: { usage: { input_tokens: 10, output_tokens: 5 } },
  }
}

function diagnostic(code: Diagnostic['code'], message: string): Diagnostic {
  return {
    code,
    message,
  }
}

function eventFrame(event: SessionEvent): SessionFrame {
  return { type: 'event', event }
}

void describe('createSessionViewAccumulator', () => {
  void it('pairs tool_call and tool_result arriving in the same batch', () => {
    const acc = createSessionViewAccumulator(makeRef('s-same'))
    const call = toolCall(1, 'c1')
    const result = toolResult(2, 'c1', { ok: true })
    const msg = userMessage(3, 'done')

    const view = acc.applyFrames(acc.view, [
      eventFrame(call),
      eventFrame(result),
      eventFrame(msg),
    ])

    assert.equal(view.rows.length, 2)
    assert.equal(view.rows[0]?.key, 'e1')
    assert.equal(view.rows[0]?.event, call)
    assert.equal(view.rows[0]?.result, result)
    assert.equal(view.rows[1]?.key, 'e3')
    assert.equal(view.rows[1]?.event, msg)
    assert.equal(view.rows[1]?.result, undefined)
  })

  void it('pairs tool_call and tool_result across batches and preserves earlier results', () => {
    const acc = createSessionViewAccumulator(makeRef('s-cross'))
    const call1 = toolCall(1, 'c1')
    const result1 = toolResult(2, 'c1', 'r1')
    const call2 = toolCall(3, 'c2')
    const result2 = toolResult(4, 'c2', 'r2')
    const msg = userMessage(5, 'after')

    let view = acc.applyFrames(acc.view, [eventFrame(call1), eventFrame(result1), eventFrame(call2)])
    assert.equal(view.rows.length, 2)
    assert.equal(view.rows[0]?.result, result1)
    assert.equal(view.rows[1]?.result, undefined)

    view = acc.applyFrames(view, [eventFrame(result2)])
    assert.equal(view.rows.length, 2)
    assert.equal(view.rows[0]?.result, result1)
    assert.equal(view.rows[1]?.result, result2)

    view = acc.applyFrames(view, [eventFrame(msg)])
    assert.equal(view.rows.length, 3)
    assert.equal(view.rows[0]?.result, result1)
    assert.equal(view.rows[1]?.result, result2)
    assert.equal(view.rows[2]?.event, msg)
  })

  void it('absorbs out-of-order tool_result before tool_call and keeps index maps consistent', () => {
    const acc = createSessionViewAccumulator(makeRef('s-ooo'))
    const call0 = toolCall(1, 'c0')
    const result1 = toolResult(2, 'c1', 'early-r1')
    const call2 = toolCall(3, 'c2')
    const result3 = toolResult(4, 'c3', 'early-r3')

    let view = acc.applyFrames(acc.view, [
      eventFrame(call0),
      eventFrame(result1),
      eventFrame(call2),
      eventFrame(result3),
    ])
    assert.deepEqual(view.rows.map(row => row.key), ['e1', 'e2', 'e3', 'e4'])

    // c1 arrives in a later batch: absorbs e2 and removes standalone row at index 1,
    // shifting c2 (index 2 -> 1) and unpaired c3 (index 3 -> 2).
    const call1 = toolCall(5, 'c1')
    view = acc.applyFrames(view, [eventFrame(call1)])
    assert.deepEqual(view.rows.map(row => row.key), ['e1', 'e3', 'e4', 'e5'])
    assert.equal(view.rows[3]?.event, call1)
    assert.equal(view.rows[3]?.result, result1)

    // Subsequent results/calls for shifted indices must still pair with the right rows.
    const result2 = toolResult(6, 'c2', 'late-r2')
    const call3 = toolCall(7, 'c3')
    const result0 = toolResult(8, 'c0', 'late-r0')
    view = acc.applyFrames(view, [
      eventFrame(result2),
      eventFrame(call3),
      eventFrame(result0),
    ])

    assert.deepEqual(view.rows.map(row => row.key), ['e1', 'e3', 'e5', 'e7'])
    assert.equal(view.rows[0]?.event, call0)
    assert.equal(view.rows[0]?.result, result0)
    assert.equal(view.rows[1]?.event, call2)
    assert.equal(view.rows[1]?.result, result2)
    assert.equal(view.rows[2]?.event, call1)
    assert.equal(view.rows[2]?.result, result1)
    assert.equal(view.rows[3]?.event, call3)
    assert.equal(view.rows[3]?.result, result3)
  })

  void it('keeps unpaired tool_result events as standalone rows', () => {
    const acc = createSessionViewAccumulator(makeRef('s-unpaired'))
    const withId = toolResult(1, 'orphan', 'orphan-out')
    const withoutId = toolResult(2, undefined, 'no-id-out')
    const callWithoutId = toolCall(3, undefined)

    const view = acc.applyFrames(acc.view, [
      eventFrame(withId),
      eventFrame(withoutId),
      eventFrame(callWithoutId),
    ])

    assert.equal(view.rows.length, 3)
    assert.equal(view.rows[0]?.event, withId)
    assert.equal(view.rows[0]?.result, undefined)
    assert.equal(view.rows[1]?.event, withoutId)
    assert.equal(view.rows[2]?.event, callWithoutId)
  })

  void it('keeps the latest tool_result when a callId repeats', () => {
    const acc = createSessionViewAccumulator(makeRef('s-dup'))
    const call = toolCall(1, 'dup')
    const first = toolResult(2, 'dup', 'first')
    const second = toolResult(3, 'dup', 'second')

    let view = acc.applyFrames(acc.view, [eventFrame(call), eventFrame(first)])
    const rowAfterFirst = view.rows[0]
    assert.equal(rowAfterFirst?.result, first)

    view = acc.applyFrames(view, [eventFrame(second)])
    assert.equal(view.rows.length, 1)
    assert.equal(view.rows[0]?.event, call)
    assert.equal(view.rows[0]?.result, second)
    assert.notEqual(view.rows[0], rowAfterFirst)

    // Out-of-order duplicate results before call: latest result is absorbed.
    const oooFirst = toolResult(4, 'dup-ooo', 'ooo-1')
    const oooSecond = toolResult(5, 'dup-ooo', 'ooo-2')
    const oooCall = toolCall(6, 'dup-ooo')
    view = acc.applyFrames(view, [eventFrame(oooFirst), eventFrame(oooSecond), eventFrame(oooCall)])
    assert.equal(view.rows.length, 3)
    assert.equal(view.rows[1]?.event, oooFirst)
    assert.equal(view.rows[2]?.event, oooCall)
    assert.equal(view.rows[2]?.result, oooSecond)
  })

  void it('updates diagnosticCounts, usageCount, title, and workspace incrementally', () => {
    const acc = createSessionViewAccumulator(makeRef('s-meta', 'initial'))

    let view = acc.applyFrames(acc.view, [
      { type: 'diagnostic', diagnostic: diagnostic('PartialParse', 'bad line 1') },
      { type: 'diagnostic', diagnostic: diagnostic('CorruptedSession', 'no ts') },
      eventFrame(usageEvent(1)),
      { type: 'metadata', patch: { title: 'updated title' } },
    ])

    assert.equal(view.diagnostics.length, 2)
    assert.equal(view.diagnosticCounts.get('PartialParse'), 1)
    assert.equal(view.diagnosticCounts.get('CorruptedSession'), 1)
    assert.equal(view.usageCount, 1)
    assert.equal(view.title, 'updated title')
    assert.equal(view.workspace, undefined)

    view = acc.applyFrames(view, [
      { type: 'diagnostic', diagnostic: diagnostic('PartialParse', 'bad line 2') },
      eventFrame(usageEvent(2)),
      { type: 'metadata', patch: { workspace: { path: '/repo' } } },
    ])

    assert.equal(view.diagnostics.length, 3)
    assert.equal(view.diagnosticCounts.get('PartialParse'), 2)
    assert.equal(view.diagnosticCounts.get('CorruptedSession'), 1)
    assert.equal(view.usageCount, 2)
    assert.equal(view.title, 'updated title')
    assert.deepEqual(view.workspace, { path: '/repo' })
  })

  void it('preserves exact TimelineRow object identity for unchanged rows across batches', () => {
    const acc = createSessionViewAccumulator(makeRef('s-identity'))
    const msg1 = userMessage(1, 'hello')
    const call1 = toolCall(2, 'c1')

    let view = acc.applyFrames(acc.view, [eventFrame(msg1), eventFrame(call1)])
    const msg1Row = view.rows[0]
    const call1RowBefore = view.rows[1]
    const backingRows = view.rows

    // Empty batch is a no-op and returns the same view reference.
    assert.equal(acc.applyFrames(view, []), view)

    // Batch pairing c1 creates a new TimelineRow only for c1, keeping msg1Row identical.
    view = acc.applyFrames(view, [eventFrame(toolResult(3, 'c1', 'ok')), eventFrame(userMessage(4, 'next'))])
    assert.equal(view.rows, backingRows)
    assert.equal(view.rows[0], msg1Row)
    assert.notEqual(view.rows[1], call1RowBefore)
    assert.equal(view.rows[1]?.event, call1)
    const call1RowPaired = view.rows[1]
    const msg4Row = view.rows[2]

    // Later unrelated batch keeps all earlier TimelineRow objects strictly identical.
    view = acc.applyFrames(view, [eventFrame(userMessage(5, 'final'))])
    assert.equal(view.rows[0], msg1Row)
    assert.equal(view.rows[1], call1RowPaired)
    assert.equal(view.rows[2], msg4Row)
  })

  void it('isolates state across session switches and resets', async () => {
    const first = createSessionViewAccumulator(makeRef('s1'))
    const firstView = first.applyFrames(first.view, [
      eventFrame(toolCall(1, 'shared-call')),
      { type: 'diagnostic', diagnostic: diagnostic('PartialParse', 'first') },
    ])
    assert.equal(firstView.rows.length, 1)
    assert.equal(firstView.diagnosticCounts.get('PartialParse'), 1)

    // A fresh accumulator for a new session does not share indexes or backing arrays.
    const second = createSessionViewAccumulator(makeRef('s2'))
    const secondView = second.applyFrames(second.view, [
      eventFrame(toolResult(1, 'shared-call', 'should-stay-unpaired')),
    ])
    assert.equal(secondView.rows.length, 1)
    assert.equal(secondView.rows[0]?.event.type, 'tool_result')
    assert.equal(secondView.diagnostics.length, 0)
    assert.equal(secondView.diagnosticCounts.size, 0)
    assert.equal(firstView.rows[0]?.result, undefined)

    // Verify store wiring resets activeAccumulator on selectSession, reset, and mountEntries,
    // and Timeline memoizes TimelineRowItem.
    const storeSource = await readFile(resolve('packages/web/src/store.ts'), 'utf8')
    assert.match(storeSource, /let activeAccumulator:\s*SessionViewAccumulator \| undefined/)
    assert.match(storeSource, /async reset\(\)[\s\S]*?activeAccumulator = undefined/)
    assert.match(storeSource, /async selectSession\(ref\)[\s\S]*?const accumulator = createSessionViewAccumulator\(ref\)[\s\S]*?activeAccumulator = accumulator/)
    assert.match(storeSource, /activeAccumulator !== accumulator/)

    const timelineSource = await readFile(resolve('packages/web/src/components/Timeline.tsx'), 'utf8')
    assert.match(timelineSource, /const MemoizedTimelineRowItem = memo\(TimelineRowItem\)/)
  })

  void it('preserves all paired results and stays within linear event-visit bounds across batches', () => {
    const acc = createSessionViewAccumulator(makeRef('s-linear'))
    const totalEvents = 6400 // 100 batches of 64 frames; 1,600 tool_call/tool_result pairs
    const batchSize = 64
    let typeReads = 0

    function trackedEvent(event: SessionEvent): SessionEvent {
      return new Proxy(event, {
        get(target, prop, receiver): unknown {
          if (prop === 'type')
            typeReads += 1
          return Reflect.get(target, prop, receiver) as unknown
        },
      })
    }

    const frames: SessionFrame[] = []
    for (let i = 0; i < totalEvents; i += 4) {
      const callId = `call-${i / 4}`
      frames.push(eventFrame(trackedEvent(userMessage(i + 1, `u-${i}`))))
      frames.push(eventFrame(trackedEvent(toolCall(i + 2, callId))))
      frames.push(eventFrame(trackedEvent(toolResult(i + 3, callId, `res-${i}`))))
      frames.push(eventFrame(trackedEvent(usageEvent(i + 4))))
    }

    let view = acc.view
    for (let offset = 0; offset < frames.length; offset += batchSize)
      view = acc.applyFrames(view, frames.slice(offset, offset + batchSize))

    // 6,400 events with 1,600 tool_results absorbed -> 4,800 rows.
    assert.equal(view.rows.length, 4800)
    assert.equal(view.usageCount, 1600)

    const toolCallRows = view.rows.filter(row => row.event.type === 'tool_call')
    assert.equal(toolCallRows.length, 1600)
    const pairedCount = toolCallRows.filter(row => row.result !== undefined).length
    assert.equal(pairedCount, 1600)

    // Subtract the 4,800 reads performed by our own assertion filter above.
    const accumulatorTypeReads = typeReads - view.rows.length
    // O(N) accumulator visits each incoming event at most a small constant number of times
    // (quadratic O(N^2 / 64) would exceed 300,000 reads here).
    assert.ok(
      accumulatorTypeReads <= totalEvents * 4,
      `expected linear event visits (<= ${totalEvents * 4}), got ${accumulatorTypeReads}`,
    )
  })
})

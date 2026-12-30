import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { it } from 'node:test'
import { brotliCompressSync } from 'node:zlib'

import type { SessionFrame } from '../src/contracts/session.ts'
import { createUsageSummary, sessions } from '../src/index.ts'
import { brotliChunks } from '../src/shared/platform/brotli.node.ts'
import { assertSessionContract } from '../src/testing/index.ts'

function unitFrame(unitId: string, firstSequence: number, entries: readonly { scope: 'unit' | 'session', fact: Record<string, unknown> }[]) {
  return JSON.stringify({
    format: 'sorbet.unit',
    storageVersion: 1,
    unitId,
    epochId: 'epoch-1',
    commitId: `commit-${firstSequence}`,
    firstSequence,
    entries,
  })
}

function sampleUnitLines(unitId = 'unit-1', rootSession = 'sess-root', childSession = 'sess-child'): string {
  const created = {
    id: 'f-1',
    recordedAt: '2026-12-01T10:00:00Z',
    schemaVersion: 1,
    kind: 'unit.created',
    payload: { rootSessionId: rootSession },
  }
  const sessRoot = {
    id: 'f-2',
    recordedAt: '2026-12-01T10:00:00Z',
    schemaVersion: 1,
    kind: 'session.created',
    payload: {
      sessionId: rootSession,
      owner: 'ownerless',
      creationKey: 'root',
      origin: 'created',
      metadata: {
        title: 'Root session',
        createdAt: '2026-12-01T10:00:00Z',
        workspace: { root: '/repo' },
      },
    },
  }
  const sessChild = {
    id: 'f-3',
    recordedAt: '2026-12-01T10:00:01Z',
    schemaVersion: 1,
    kind: 'session.created',
    payload: {
      sessionId: childSession,
      owner: { session: rootSession },
      creationKey: 'child-1',
      origin: 'created',
      metadata: { title: 'Child session' },
    },
  }
  const userRun = {
    id: 'f-4',
    sessionId: rootSession,
    runId: 'run-1',
    sequence: 1,
    cursor: 'c1',
    recordedAt: '2026-12-01T10:00:02Z',
    schemaVersion: 3,
    kind: 'run.accepted',
    payload: {
      cause: 'user-message',
      messageId: 'm-user-1',
      message: { role: 'user', content: 'hello sorbet', timestamp: 1796119202000 },
    },
  }
  const modelResponse = {
    storageVersion: 1,
    fact: {
      id: 'f-5',
      sessionId: rootSession,
      runId: 'run-1',
      sequence: 2,
      cursor: 'c2',
      recordedAt: '2026-12-01T10:00:03Z',
      schemaVersion: 3,
      kind: 'model.response.committed',
      payload: {
        messageId: 'm-asst-1',
        message: {
          role: 'assistant',
          model: 'test-model',
          provider: 'test-provider',
          api: 'test-api',
          content: [
            { type: 'thinking', thinking: 'planning' },
            { type: 'text', text: 'calling tool' },
            { type: 'toolCall', id: 'tc-1', name: 'read_file', arguments: { path: 'a.ts' } },
          ],
          usage: {
            input: 10,
            output: 5,
            cacheRead: 2,
            cacheWrite: 0,
            totalTokens: 17,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: 'toolUse',
        },
      },
    },
    strings: [{ path: ['payload', 'message', 'content', 1, 'text'], ref: { id: 'art-1', byteLength: 100 } }],
  }
  const effectReq = {
    id: 'f-6',
    sessionId: rootSession,
    runId: 'run-1',
    sequence: 3,
    cursor: 'c3',
    recordedAt: '2026-12-01T10:00:04Z',
    schemaVersion: 3,
    kind: 'effect.requested',
    payload: { effectAttemptId: 'att-1', toolCallId: 'tc-1', toolName: 'read_file' },
  }
  const effectOk = {
    id: 'f-7',
    sessionId: rootSession,
    runId: 'run-1',
    sequence: 4,
    cursor: 'c4',
    recordedAt: '2026-12-01T10:00:05Z',
    schemaVersion: 3,
    kind: 'effect.succeeded',
    payload: { effectAttemptId: 'att-1', result: { content: [{ type: 'text', text: 'ok' }], isError: false } },
  }
  const inlineToolResult = {
    id: 'f-8',
    sessionId: rootSession,
    runId: 'run-1',
    sequence: 5,
    cursor: 'c5',
    recordedAt: '2026-12-01T10:00:06Z',
    schemaVersion: 3,
    kind: 'tool.result.message.committed',
    payload: {
      messageId: 'm-tool-1',
      source: {
        kind: 'inline',
        message: { role: 'toolResult', toolCallId: 'tc-2', toolName: 'check', content: [{ type: 'text', text: 'bad' }], isError: true },
      },
    },
  }
  const approval = {
    id: 'f-9',
    sessionId: rootSession,
    runId: 'run-1',
    sequence: 6,
    cursor: 'c6',
    recordedAt: '2026-12-01T10:00:07Z',
    schemaVersion: 3,
    kind: 'approval.requested',
    payload: { requestId: 'req-1', toolCallId: 'tc-1' },
  }
  const failed = {
    id: 'f-10',
    sessionId: rootSession,
    runId: 'run-1',
    sequence: 7,
    cursor: 'c7',
    recordedAt: '2026-12-01T10:00:08Z',
    schemaVersion: 3,
    kind: 'run.failed',
    payload: { errorCode: 'provider_error', message: 'boom' },
  }
  const bgUsage = {
    id: 'f-11',
    sessionId: rootSession,
    operationId: 'op-1',
    sequence: 8,
    cursor: 'c8',
    recordedAt: '2026-12-01T10:00:09Z',
    schemaVersion: 3,
    kind: 'model.invocation.response.committed',
    payload: { usage: { input: 3, output: 1, totalTokens: 4 } },
  }
  const mystery = {
    id: 'f-12',
    sessionId: rootSession,
    runId: 'run-1',
    sequence: 9,
    cursor: 'c9',
    recordedAt: '2026-12-01T10:00:10Z',
    schemaVersion: 3,
    kind: 'future.unknown.fact',
    payload: { extra: true },
  }
  const txRef = JSON.stringify({
    format: 'sorbet.unit',
    storageVersion: 2,
    unitId,
    epochId: 'epoch-1',
    commitId: 'commit-tx',
    firstSequence: 13,
    transaction: { id: '00000000-0000-0000-0000-000000000001', count: 2, byteLength: 1024 },
  })
  return [
    unitFrame(unitId, 1, [
      { scope: 'unit', fact: created },
      { scope: 'unit', fact: sessRoot },
      { scope: 'unit', fact: sessChild },
    ]),
    unitFrame(unitId, 4, [
      { scope: 'session', fact: userRun },
      { scope: 'session', fact: modelResponse },
      { scope: 'session', fact: effectReq },
      { scope: 'session', fact: effectOk },
      { scope: 'session', fact: inlineToolResult },
      { scope: 'session', fact: approval },
      { scope: 'session', fact: failed },
      { scope: 'session', fact: bgUsage },
      { scope: 'session', fact: mystery },
    ]),
    txRef,
  ].join('\n')
}

void it('scans and normalizes plain sorbet unit.jsonl while pruning non-journal dirs', async () => {
  const home = await mkdtemp(join(tmpdir(), 'huihua-sorbet-jsonl-'))
  try {
    const unitDir = join(home, '.sorbet/units/unit-1')
    await mkdir(join(unitDir, 'artifacts'), { recursive: true })
    await mkdir(join(unitDir, 'session-files'), { recursive: true })
    await mkdir(join(home, '.sorbet/units/unit-trash/ignored'), { recursive: true })
    await writeFile(join(unitDir, 'unit.jsonl'), sampleUnitLines())
    await writeFile(join(unitDir, 'artifacts/unit.jsonl'), 'not a journal')
    await writeFile(join(home, '.sorbet/units/unit-trash/ignored/unit.jsonl'), 'ignored')

    const scan = await sessions.scan({ providers: ['sorbet'], homeDir: home })
    assert.deepEqual(scan.failures, [])
    assert.equal(scan.refs.length, 2)
    const rootRef = scan.refs.find(r => r.id === 'sess-root')!
    const childRef = scan.refs.find(r => r.id === 'sess-child')!
    assert.equal(rootRef.source.format, 'sorbet_jsonl')
    assert.equal(rootRef.title, 'Root session')
    assert.deepEqual(rootRef.workspace, { path: '/repo' })
    assert.equal(childRef.parentSessionId, 'sess-root')

    const session = await sessions.read(rootRef)
    assertSessionContract(session)
    assert.equal(session.events.filter(e => e.type === 'user_message').length, 1)
    assert.equal(session.events.filter(e => e.type === 'assistant_message').length, 1)
    assert.equal(session.events.filter(e => e.type === 'reasoning').length, 1)
    assert.equal(session.events.filter(e => e.type === 'tool_call').length, 1)
    assert.equal(session.events.filter(e => e.type === 'usage').length, 2)
    const toolResults = session.events.filter(e => e.type === 'tool_result')
    assert.equal(toolResults.length, 2)
    assert.equal(toolResults[0]!.data.callId, 'tc-1')
    assert.equal(toolResults[0]!.data.toolName, 'read_file')
    assert.equal(toolResults[0]!.data.isError, false)
    assert.equal(toolResults[1]!.data.callId, 'tc-2')
    assert.equal(toolResults[1]!.data.isError, true)
    assert.equal(session.events.filter(e => e.type === 'permission_request').length, 1)
    assert.equal(session.events.filter(e => e.type === 'error').length, 1)
    assert.equal(session.events.filter(e => e.type === 'unknown' && e.data.sourceType === 'future.unknown.fact').length, 1)
    assert.ok(session.diagnostics.some(d => d.message.includes('offloaded journal envelope')))
    assert.ok(session.diagnostics.some(d => d.message.includes('referenced transaction batch')))

    const child = await sessions.read(childRef)
    assertSessionContract(child)
    assert.equal(child.parentSessionId, 'sess-root')
    assert.equal(child.events.filter(e => e.type === 'user_message').length, 0)

    // Oversized frame after initial session.created stops header discovery cleanly without failing.
    const bigDir = join(home, '.sorbet/units/big-unit')
    await mkdir(bigDir, { recursive: true })
    const bigPayload = 'x'.repeat(80 * 1024)
    await writeFile(join(bigDir, 'unit.jsonl'), [
      unitFrame('big-unit', 1, [{
        scope: 'unit',
        fact: { id: 'b-1', recordedAt: '2026-12-01T10:00:00Z', schemaVersion: 1, kind: 'session.created', payload: { sessionId: 'sess-big', owner: 'ownerless', creationKey: 'root', origin: 'created', metadata: {} } },
      }]),
      unitFrame('big-unit', 2, [{
        scope: 'session',
        fact: { storageVersion: 1, fact: { id: 'b-2', sessionId: 'sess-big', runId: 'r-1', sequence: 1, cursor: 'c1', recordedAt: '2026-12-01T10:00:01Z', schemaVersion: 3, kind: 'run.accepted', payload: { cause: 'user-message', messageId: 'm-1', message: { role: 'user', content: [] } } }, strings: [{ path: ['payload', 'message', 'content'], ref: { id: 'art-big', byteLength: 80000 } }] },
      }]),
      JSON.stringify({ format: 'sorbet.unit', storageVersion: 1, unitId: 'big-unit', epochId: 'e', commitId: 'c', firstSequence: 3, entries: [{ scope: 'session', fact: { id: 'b-3', sessionId: 'sess-big', kind: 'model.request.base.committed', payload: { blob: bigPayload } } }] }),
    ].join('\n'))
    const bigScan = await sessions.scan({ providers: ['sorbet'], roots: { sorbet: [join(bigDir, 'unit.jsonl')] } })
    assert.deepEqual(bigScan.failures, [])
    assert.equal(bigScan.refs.length, 1)
    const bigSession = await sessions.read(bigScan.refs[0]!)
    assertSessionContract(bigSession)
    assert.ok(bigSession.events.some(e => e.type === 'system' && e.data.sourceType === 'run.accepted'))
  }
  finally {
    await rm(home, { recursive: true, force: true })
  }
})

void it('reads Brotli sealed unit archives, prefers plain unit.jsonl, and rejects tampered manifests', async () => {
  const home = await mkdtemp(join(tmpdir(), 'huihua-sorbet-sealed-'))
  try {
    const sealedDir = join(home, '.sorbet/units/sealed-unit')
    const bothDir = join(home, '.sorbet/units/both-unit')
    const badDir = join(home, '.sorbet/units/bad-unit')
    await mkdir(sealedDir, { recursive: true })
    await mkdir(bothDir, { recursive: true })
    await mkdir(badDir, { recursive: true })

    const raw = Buffer.from(sampleUnitLines('sealed-unit', 's-sealed', 's-sealed-child'), 'utf8')
    const compressed = brotliCompressSync(raw)
    await writeFile(join(sealedDir, 'unit.jsonl.sealed'), compressed)
    await writeFile(join(sealedDir, 'unit.jsonl.sealed.json'), JSON.stringify({
      format: 'sorbet.unit.sealed',
      storageVersion: 1,
      codec: 'brotli',
      journalBytes: raw.byteLength,
      sealedBytes: compressed.byteLength,
      sealedAt: '2026-12-01T10:05:00Z',
    }))

    // Plain unit.jsonl is authoritative when beside a seal.
    const bothRaw = Buffer.from(sampleUnitLines('both-unit', 's-both', 's-both-child'), 'utf8')
    await writeFile(join(bothDir, 'unit.jsonl'), bothRaw)
    await writeFile(join(bothDir, 'unit.jsonl.sealed'), compressed)
    await writeFile(join(bothDir, 'unit.jsonl.sealed.json'), JSON.stringify({
      format: 'sorbet.unit.sealed',
      storageVersion: 1,
      codec: 'brotli',
      journalBytes: 1,
      sealedBytes: 1,
      sealedAt: '2026-12-01T10:05:00Z',
    }))

    await writeFile(join(badDir, 'unit.jsonl.sealed'), compressed)
    await writeFile(join(badDir, 'unit.jsonl.sealed.json'), JSON.stringify({
      format: 'sorbet.unit.sealed',
      storageVersion: 1,
      codec: 'brotli',
      journalBytes: raw.byteLength + 10,
      sealedBytes: compressed.byteLength,
      sealedAt: '2026-12-01T10:05:00Z',
    }))

    const scan = await sessions.scan({ providers: ['sorbet'], homeDir: home })
    assert.deepEqual(scan.failures, [])
    const sealedRef = scan.refs.find(r => r.source.format === 'sorbet_jsonl_sealed' && r.id === 'sealed-unit')
    assert.ok(sealedRef !== undefined)
    assert.equal(scan.refs.some(r => r.source.format === 'sorbet_jsonl_sealed' && r.id === 'both-unit'), false)
    assert.ok(scan.refs.some(r => r.source.format === 'sorbet_jsonl' && r.id === 's-both'))

    const sealedSession = await sessions.read(sealedRef)
    assertSessionContract(sealedSession)
    assert.equal(sealedSession.events.filter(e => e.type === 'user_message').length, 1)
    assert.equal(sealedSession.events.filter(e => e.type === 'tool_result').length, 2)

    const badRef = scan.refs.find(r => r.id === 'bad-unit')!
    await assert.rejects(sessions.read(badRef), { code: 'CorruptedSession' })
  }
  finally {
    await rm(home, { recursive: true, force: true })
  }
})

void it('reads v2 indexed and v1 fallback sessions from Sorbet units.sqlite', async () => {
  const home = await mkdtemp(join(tmpdir(), 'huihua-sorbet-sqlite-'))
  try {
    const dir = join(home, '.sorbet')
    await mkdir(dir, { recursive: true })
    const dbPath = join(dir, 'units.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sorbet_sessions_v1 (
        session_id TEXT PRIMARY KEY,
        root_unit_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        metadata TEXT NOT NULL
      );
      CREATE TABLE sorbet_unit_kv_v1 (
        unit_id TEXT NOT NULL,
        ns TEXT NOT NULL,
        k TEXT NOT NULL,
        v TEXT NOT NULL,
        PRIMARY KEY (unit_id, ns, k)
      );
      CREATE TABLE sorbet_unit_records_v2 (
        unit_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        commit_id TEXT NOT NULL,
        epoch_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        fact_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        fact TEXT NOT NULL,
        PRIMARY KEY (unit_id, sequence),
        UNIQUE (fact_id, unit_id)
      );
      CREATE INDEX sorbet_unit_records_v2_session ON sorbet_unit_records_v2 (unit_id, session_id, sequence);
      CREATE INDEX sorbet_unit_records_v2_unit_only ON sorbet_unit_records_v2 (unit_id, sequence) WHERE scope = 'unit';
      CREATE TABLE sorbet_unit_records_v1 (
        unit_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        commit_id TEXT NOT NULL,
        epoch_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        fact TEXT NOT NULL,
        PRIMARY KEY (unit_id, sequence)
      );
    `)
    db.prepare('INSERT INTO sorbet_sessions_v1 VALUES (?, ?, ?, ?)').run(
      's-v2',
      'u-v2',
      1796119200000,
      JSON.stringify({ title: 'V2 session', createdAt: '2026-12-01T10:00:00Z', workspace: { root: '/v2' }, providerId: 'p', modelId: 'm' }),
    )
    db.prepare('INSERT INTO sorbet_sessions_v1 VALUES (?, ?, ?, ?)').run(
      's-v1',
      'u-v1',
      1796119201000,
      JSON.stringify({ title: 'V1 session', workspace: { root: '/v1' } }),
    )
    db.prepare('INSERT INTO sorbet_unit_kv_v1 VALUES (?, ?, ?, ?)').run(
      'u-v2',
      's',
      's-v2',
      JSON.stringify({ sessionId: 's-v2', owner: { session: 's-parent' }, creationKey: 'k', sequence: 1, closing: false, closed: false }),
    )
    db.prepare('INSERT INTO sorbet_unit_records_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'u-v2',
      1,
      'c-1',
      'e-1',
      'session',
      'f-v2-1',
      's-v2',
      JSON.stringify({
        id: 'f-v2-1',
        sessionId: 's-v2',
        runId: 'r-1',
        sequence: 1,
        cursor: 'c1',
        recordedAt: '2026-12-01T10:00:02Z',
        schemaVersion: 3,
        kind: 'run.accepted',
        payload: { cause: 'user-message', messageId: 'm-1', message: { role: 'user', content: 'from v2', timestamp: 1 } },
      }),
    )
    db.prepare('INSERT INTO sorbet_unit_records_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'u-v2',
      2,
      'c-2',
      'e-1',
      'session',
      'f-v2-2',
      's-v2',
      JSON.stringify({
        storageVersion: 1,
        fact: {
          id: 'f-v2-2',
          sessionId: 's-v2',
          runId: 'r-1',
          sequence: 2,
          cursor: 'c2',
          recordedAt: '2026-12-01T10:00:03Z',
          schemaVersion: 3,
          kind: 'model.response.committed',
          payload: { messageId: 'm-2', message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: null }], usage: { input: 1, output: 2, totalTokens: 3 } } },
        },
        strings: [{ path: ['payload', 'message', 'content', 0, 'text'], ref: { id: 'a-1', byteLength: 5000 } }],
      }),
    )
    db.prepare('INSERT INTO sorbet_unit_records_v1 VALUES (?, ?, ?, ?, ?, ?)').run(
      'u-v1',
      1,
      'c-1',
      'e-1',
      'session',
      JSON.stringify({
        id: 'f-v1-1',
        sessionId: 's-v1',
        runId: 'r-1',
        sequence: 1,
        cursor: 'c1',
        recordedAt: '2026-12-01T10:00:04Z',
        schemaVersion: 3,
        kind: 'run.accepted',
        payload: { cause: 'user-message', messageId: 'm-1', message: { role: 'user', content: 'from v1', timestamp: 2 } },
      }),
    )
    db.close()

    const scan = await sessions.scan({ providers: ['sorbet'], homeDir: home })
    assert.deepEqual(scan.failures, [])
    assert.equal(scan.refs.length, 2)
    const v2Ref = scan.refs.find(r => r.id === 's-v2')!
    const v1Ref = scan.refs.find(r => r.id === 's-v1')!
    assert.equal(v2Ref.parentSessionId, 's-parent')
    assert.equal(v2Ref.title, 'V2 session')
    assert.deepEqual(v2Ref.workspace, { path: '/v2' })
    assert.equal(v1Ref.title, 'V1 session')

    const v2 = await sessions.read(v2Ref)
    assertSessionContract(v2)
    assert.equal(v2.events.filter(e => e.type === 'user_message').length, 1)
    assert.equal(v2.events.filter(e => e.type === 'assistant_message').length, 1)
    assert.equal(v2.events.filter(e => e.type === 'usage').length, 1)
    assert.ok(v2.diagnostics.some(d => d.message.includes('offloaded journal envelope')))

    const v1 = await sessions.read(v1Ref)
    assertSessionContract(v1)
    assert.equal(v1.events.filter(e => e.type === 'user_message').length, 1)
  }
  finally {
    await rm(home, { recursive: true, force: true })
  }
})

void it('aggregates Sorbet Pi-style usage across response, invocation, compaction, and approval facts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'huihua-sorbet-usage-'))
  try {
    const unitDir = join(home, '.sorbet/units/usage-unit')
    await mkdir(unitDir, { recursive: true })
    const lines = [
      unitFrame('usage-unit', 1, [
        {
          scope: 'unit',
          fact: { id: 'u-1', recordedAt: '2026-12-01T10:00:00Z', schemaVersion: 1, kind: 'session.created', payload: { sessionId: 's-root', owner: 'ownerless', creationKey: 'root', origin: 'created', metadata: {} } },
        },
        {
          scope: 'unit',
          fact: { id: 'u-2', recordedAt: '2026-12-01T10:00:00Z', schemaVersion: 1, kind: 'session.created', payload: { sessionId: 's-child', owner: { session: 's-root' }, creationKey: 'child', origin: 'created', metadata: {} } },
        },
      ]),
      unitFrame('usage-unit', 3, [
        {
          scope: 'session',
          fact: {
            id: 'u-3',
            sessionId: 's-root',
            runId: 'r-1',
            sequence: 1,
            cursor: 'c1',
            recordedAt: '2026-12-01T10:00:01Z',
            schemaVersion: 3,
            kind: 'model.response.committed',
            payload: {
              messageId: 'm-1',
              message: {
                role: 'assistant',
                model: 'main-model',
                content: [{ type: 'text', text: 'hi' }],
                usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0, reasoning: 2, totalTokens: 17 },
              },
            },
          },
        },
        {
          scope: 'session',
          fact: {
            id: 'u-4',
            sessionId: 's-root',
            operationId: 'op-1',
            sequence: 2,
            cursor: 'c2',
            recordedAt: '2026-12-01T10:00:02Z',
            schemaVersion: 3,
            kind: 'model.invocation.response.committed',
            payload: {
              requestId: 'req-1',
              response: {
                role: 'assistant',
                model: 'bg-model',
                content: [],
                usage: { input: 3, output: 1, cacheRead: 0, cacheWrite: 4, cacheWrite1h: 4, totalTokens: 8 },
              },
            },
          },
        },
        {
          scope: 'session',
          fact: {
            id: 'u-5',
            sessionId: 's-root',
            operationId: 'op-2',
            sequence: 3,
            cursor: 'c3',
            recordedAt: '2026-12-01T10:00:03Z',
            schemaVersion: 3,
            kind: 'compaction.model.response.committed',
            payload: {
              attemptId: 'cmp-1',
              response: {
                role: 'assistant',
                model: 'compact-model',
                content: [],
                usage: { input: 6, output: 2, cacheRead: 1, cacheWrite: 0, totalTokens: 9 },
              },
            },
          },
        },
        {
          scope: 'session',
          fact: {
            id: 'u-6',
            sessionId: 's-root',
            runId: 'r-1',
            sequence: 4,
            cursor: 'c4',
            recordedAt: '2026-12-01T10:00:04Z',
            schemaVersion: 3,
            kind: 'approval.reviewed',
            payload: {
              model: { provider: 'p', id: 'review-model' },
              promptVersion: 'v1',
              outcome: 'allow',
              reason: 'safe',
              usage: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 3 },
            },
          },
        },
        {
          scope: 'session',
          fact: {
            id: 'u-7',
            sessionId: 's-root',
            runId: 'r-1',
            sequence: 5,
            cursor: 'c5',
            recordedAt: '2026-12-01T10:00:05Z',
            schemaVersion: 3,
            kind: 'effect.succeeded',
            payload: {
              effectAttemptId: 'att-1',
              result: { content: [{ type: 'text', text: 'ok' }], usage: { input: 99, output: 99, cacheRead: 0, cacheWrite: 0, totalTokens: 198 } },
            },
          },
        },
        {
          scope: 'session',
          fact: {
            id: 'u-8',
            sessionId: 's-child',
            runId: 'r-2',
            sequence: 6,
            cursor: 'c6',
            recordedAt: '2026-12-01T10:00:06Z',
            schemaVersion: 3,
            kind: 'model.response.committed',
            payload: {
              messageId: 'm-2',
              message: {
                role: 'assistant',
                model: 'child-model',
                content: [{ type: 'text', text: 'sub' }],
                usage: { input: 4, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 6 },
              },
            },
          },
        },
      ]),
    ].join('\n')
    await writeFile(join(unitDir, 'unit.jsonl'), lines)

    const scan = await sessions.scan({ providers: ['sorbet'], homeDir: home })
    const rootRef = scan.refs.find(r => r.id === 's-root')!
    const childRef = scan.refs.find(r => r.id === 's-child')!
    const rootFrames: SessionFrame[] = []
    for await (const frame of (await sessions.open(rootRef)).stream())
      rootFrames.push(frame)
    const rootSummary = createUsageSummary([rootRef], new Map([[JSON.stringify([rootRef.provider, rootRef.source]), rootFrames]]), {
      timeZone: 'UTC',
      pricing: () => ({ currency: 'USD', inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.5, cacheWritePerMillion: 1.5, cacheWrite1hPerMillion: 3 }),
    })
    assert.equal(rootSummary.totals.availability, 'complete')
    assert.equal(rootSummary.totals.usageEventCount, 4)
    assert.equal(rootSummary.totals.inputTokens, 21)
    assert.equal(rootSummary.totals.outputTokens, 9)
    assert.equal(rootSummary.totals.cacheReadTokens, 3)
    assert.equal(rootSummary.totals.cacheCreationTokens, 4)
    assert.equal(rootSummary.totals.totalTokens, 37)
    assert.deepEqual(rootSummary.daily[0]?.modelsUsed, ['bg-model', 'compact-model', 'main-model', 'review-model'])
    assert.equal(rootSummary.totals.costs?.[0]?.pricedEventCount, 4)
    // 21*1 + 9*2 + 3*0.5 + 4*3 = 21 + 18 + 1.5 + 12 = 52.5 / 1e6
    assert.ok(Math.abs((rootSummary.totals.costs?.[0]?.amount ?? 0) - 0.0000525) < 1e-12)

    const childFrames: SessionFrame[] = []
    for await (const frame of (await sessions.open(childRef)).stream())
      childFrames.push(frame)
    const childSummary = createUsageSummary([childRef], new Map([[JSON.stringify([childRef.provider, childRef.source]), childFrames]]), { timeZone: 'UTC' })
    assert.equal(childSummary.totals.availability, 'partial')
    assert.equal(childSummary.totals.totalTokens, 6)
  }
  finally {
    await rm(home, { recursive: true, force: true })
  }
})

void it('enforces byte and compression ratio limits in brotliChunks', async () => {
  const payload = Buffer.alloc(1024 * 64, 0x61)
  const compressed = brotliCompressSync(payload)
  const source = async function* () {
    yield compressed
  }
  await assert.rejects(async () => {
    for await (const _ of brotliChunks(source(), { maxDecompressedBytes: 1024 })) {
      void _
    }
  }, RangeError)
  await assert.rejects(async () => {
    for await (const _ of brotliChunks(source(), { maxCompressionRatio: 2, ratioGraceBytes: 0 })) {
      void _
    }
  }, RangeError)
})

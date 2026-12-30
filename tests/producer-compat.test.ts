import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { Session } from '../src/index.ts'
import { sessions } from '../src/index.ts'
import { activeProviders, manifest, selectProviders } from '../tools/producer-compat/catalog.ts'
import { assertDiscovery, assertNativeRead, assertSubagentScenario, inventoryNativeStores } from '../tools/producer-compat/claude.ts'
import { assertCodexBaseline, assertCodexRead, assertCodexScenario } from '../tools/producer-compat/codex.ts'
import { assertKimiFacts, assertKimiReplies, normalizeKimiWorkspacePaths } from '../tools/producer-compat/kimi.ts'
import { assertGrokRequests, grokTitleRequests, run as runProducer } from '../tools/producer-compat/live.ts'
import { assertFxCancellation, assertFxToolJourney, inventoryStore, nativeDriftSummary } from '../tools/producer-compat/native.ts'
import { anomalyKey, laneResult, renderCompatibilitySummary, renderDailyReport } from '../tools/producer-compat/report.ts'
import type { DriftSummary } from '../tools/producer-compat/runtime.ts'
import { assertNativeBaseline, assertNoProducerDrift, assertSimulatorRequests, json, NativeDriftError, nativeFieldPaths, startSimulator } from '../tools/producer-compat/runtime.ts'

await test('Kimi normalizes only generated workspace map keys in drift paths', () => {
  const paths = ['["changeNotifier.snapshot",null]:$.workspacePrimaryByWorkspace.wd_workspace_abc123:string']
  assert.deepEqual(normalizeKimiWorkspacePaths(paths), ['["changeNotifier.snapshot",null]:$.workspacePrimaryByWorkspace.<workspace>:string'])
  assert.deepEqual(normalizeKimiWorkspacePaths(['$.other.wd_workspace_abc123:string']), ['$.other.wd_workspace_abc123:string'])
  assert.deepEqual(normalizeKimiWorkspacePaths(['$.workspacePrimaryByWorkspace.wd_workspace_xyz:string']), ['$.workspacePrimaryByWorkspace.wd_workspace_xyz:string'])
})

await test('anomaly key is stable when drift grows within the same lane', () => {
  const base = laneResult('acp', 'latest', '0.29.8', 'test', 'failure', { stage: 'baseline', completed: [], error: 'NativeDriftError: native per-record-type field/type drift', drift: { added: ['a'], removed: [] } })
  const grown = laneResult('acp', 'latest', '0.30.3', 'test', 'failure', { stage: 'baseline', completed: [], error: 'NativeDriftError: native per-record-type field/type drift', drift: { added: ['a', 'b', 'c'], removed: ['x'] } })
  assert.equal(anomalyKey(base), anomalyKey(grown), 'growing drift must update the existing anomaly issue, not open a new one (#156-#172)')
  const other = laneResult('qwen', 'latest', '0.30.3', 'test', 'failure', { stage: 'baseline', completed: [], error: 'NativeDriftError: native per-record-type field/type drift', drift: { added: ['a'], removed: [] } })
  assert.notEqual(anomalyKey(base), anomalyKey(other))
})

await test('Kimi latest baseline still detects unreviewed native changes', async () => {
  const baseline = JSON.parse(await readFile(new URL('../tools/producer-compat/baselines/kimi-latest.json', import.meta.url), 'utf8')) as DriftSummary
  assertNoProducerDrift(baseline, baseline)
  assert.throws(() => assertNoProducerDrift({ ...baseline, groupedFieldPaths: [...baseline.groupedFieldPaths!, '["new.record",null]:$.newField:string'] }, baseline), NativeDriftError)
})

await test('test launcher disables automatic model replies and checks unconsumed exchanges', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'huihua-simulator-launch-'))
  await mkdir(join(directory, 'src'))
  await mkdir(join(directory, 'node_modules/tsx/dist'), { recursive: true })
  await writeFile(join(directory, 'node_modules/tsx/dist/loader.mjs'), '')
  // Stub only the external package's public lifecycle API; no model/schema/parser fake.
  await writeFile(join(directory, 'src/index.ts'), `
    import assert from 'node:assert/strict'
    export async function startModelApiSimulator(options) {
      assert.equal(options.autoRespond, false)
      let pending = 0
      return {
        controller: {
          enqueue() { pending++ }, reset() { pending = 0 }, requests() { return [] },
          assertExhausted() { assert.equal(pending, 0, 'unconsumed exchange') }
        }, close: async () => {}
      }
    }
  `)
  const port = 19731
  const simulator = startSimulator(directory, port)
  try {
    await simulator.ready()
    await simulator.assertExhausted()
    await json(`http://127.0.0.1:${port + 1}/_simulator/enqueue`, {})
    await assert.rejects(simulator.assertExhausted(), /unconsumed exchange/)
    await json(`http://127.0.0.1:${port + 1}/_simulator/reset`, {})
    await simulator.assertExhausted()
  }
  finally {
    await simulator.stop(join(directory, 'simulator.log'))
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'ledger.json'), 'utf8')), { requests: [] })
    await rm(directory, { recursive: true, force: true })
  }
})

await test('model request ledger rejects extra, missing, reordered and wrong-protocol turns', () => {
  const plan = [{ path: '/v1/messages', marker: 'first' }, { path: '/v1/messages', marker: 'resumed' }]
  const requests = plan.map(({ path, marker }) => ({ method: 'POST', path, body: { stream: true, messages: [{ role: 'user', content: marker }] } }))
  assertSimulatorRequests({ requests }, plan)
  assert.throws(() => assertSimulatorRequests({ requests: requests.slice(1) }, plan), /model requests/)
  assert.throws(() => assertSimulatorRequests({ requests: [...requests, requests[0]!] }, plan), /model requests/)
  assert.throws(() => assertSimulatorRequests({ requests: [...requests].reverse() }, plan), /marker/)
  assert.throws(() => assertSimulatorRequests({ requests: requests.map(request => ({ ...request, path: '/v1/responses' })) }, plan), /protocol/)
  assert.throws(() => assertSimulatorRequests({ requests: requests.map(request => ({ ...request, body: { ...request.body, stream: false } })) }, plan), /streaming/)
  assert.throws(() => assertSimulatorRequests({ requests: [...requests, { method: 'GET', path: '/unreviewed-endpoint' }] }, plan), /auxiliary/)
  const metadata = { method: 'POST', path: '/v1/chat/completions', body: { messages: [{ role: 'system', content: 'You name chat sessions' }, { role: 'user', content: 'first' }] } }
  const metadataPlan = [...plan, { path: metadata.path, marker: 'first', stream: false, bodyIncludes: 'You name chat sessions' }]
  assertSimulatorRequests({ requests: [...requests, metadata] }, metadataPlan)
  assert.throws(() => assertSimulatorRequests({ requests: [...requests, { ...metadata, body: { ...metadata.body, stream: true } }] }, metadataPlan), /streaming/)
  assert.throws(() => assertSimulatorRequests({ requests: [...requests, { ...metadata, body: { messages: [{ role: 'user', content: 'first' }] } }] }, metadataPlan), /purpose/)
})

await test('shared live audit rejects user, usage and envelope loss with native records intact', async () => {
  const home = await mkdtemp(join(tmpdir(), 'huihua-live-facts-'))
  try {
    const directory = join(home, '.pi/agent/sessions/synthetic')
    await mkdir(directory, { recursive: true })
    const path = join(directory, 'session.jsonl')
    const rows = [
      { type: 'session', version: 3, id: 'native', timestamp: '2026-01-01T00:00:00Z', cwd: '/synthetic' },
      { type: 'message', id: 'user', timestamp: '2026-01-01T00:00:01Z', message: { role: 'user', content: [{ type: 'text', text: 'HUIHUA_PI_FIRST' }] } },
      { type: 'message', id: 'assistant', timestamp: '2026-01-01T00:00:02Z', message: { role: 'assistant', model: 'native-model', content: [{ type: 'text', text: 'HUIHUA_PI_REPLY' }], usage: { input: 3, output: 2, nested: { future: 7 } } } },
    ]
    await writeFile(path, rows.map(row => `${JSON.stringify(row)}\n`).join(''))
    const inventory = await inventoryStore('pi', home)
    const scan = await sessions.scan({ providers: ['pi'], homeDir: home })
    const session = await sessions.read(scan.refs[0]!)
    inventory.assertRecords(session)
    const baseline = nativeDriftSummary('pi', rows, session)
    for (const mutate of [
      (native: Record<string, unknown>) => {
        native.speaker = native.role
        delete native.role
      },
      (native: Record<string, unknown>) => { native.content = { text: 'HUIHUA_PI_FIRST' } },
      (native: Record<string, unknown>) => { native.content = [{ type: 'text', text: 123 }] },
    ]) {
      const changed = structuredClone(rows)
      mutate(changed[1]!.message!)
      assert.throws(() => assertNoProducerDrift(nativeDriftSummary('pi', changed, session), baseline), NativeDriftError, 'native field rename/nesting/type changes must not silently pass')
    }
    for (const type of ['user_message', 'usage'])
      assert.throws(() => inventory.assertRecords({ ...session, events: session.events.filter(event => event.type !== type) }), /./, type)
    assert.throws(() => inventory.assertRecords({ ...session, events: session.events.map(({ timestamp: _time, ...event }) => event) }), /./, 'timestamp')
    assert.throws(() => inventory.assertRecords({ ...session, id: 'foreign' }), /./, 'identity')
    const mutations: [string, (input: Session) => Session][] = [
      ['usage payload', input => ({ ...input, events: input.events.map(event => event.type === 'usage' ? { ...event, data: { usage: {} } } : event) })],
      ['usage association', input => ({ ...input, events: input.events.map(event => event.type === 'usage' ? { ...event, record: 1 } : event) })],
      ['assistant model', input => ({ ...input, events: input.events.map(event => event.type === 'assistant_message' ? { ...event, data: { ...event.data, model: 'foreign' } } : event) })],
      ['raw bytes', input => ({ ...input, records: input.records.map(record => ({ ...record, text: '{}' })) })],
      ['physical line', input => ({ ...input, records: input.records.map(record => ({ ...record, source: { ...record.source, position: 0 } })) })],
      ['workspace', input => ({ ...input, workspace: { path: 'foreign' } })],
      ['parent', input => ({ ...input, parentSessionId: 'foreign' })],
      ['diagnostics', input => ({ ...input, diagnostics: [{ code: 'PartialParse', message: 'unreviewed' }] })],
    ]
    for (const [name, mutate] of mutations)
      assert.throws(() => inventory.assertRecords(mutate(session)), /./, name)
    // A changed input field can fool an oracle that derives expected roles from that same field.
    const renamed = structuredClone(rows) as Record<string, unknown>[]
    const user = renamed[1]!.message as Record<string, unknown>
    user.speaker = user.role
    delete user.role
    await writeFile(path, renamed.map(row => `${JSON.stringify(row)}\n`).join(''))
    const changedInventory = await inventoryStore('pi', home)
    const changedSession = await sessions.read(scan.refs[0]!)
    changedInventory.assertRecords(changedSession)
    assert.equal(changedSession.events.filter(event => event.type === 'user_message').length, 0)
    assert.throws(() => assertNoProducerDrift(nativeDriftSummary('pi', renamed, changedSession), baseline), NativeDriftError)
  }
  finally { await rm(home, { recursive: true, force: true }) }
})

await test('independent native inventory detects omissions hidden by the old summary', async () => {
  const home = await mkdtemp(join(tmpdir(), 'huihua-audit-test-'))
  try {
    const directory = join(home, '.claude', 'projects', 'test')
    await mkdir(directory, { recursive: true })
    const row = { type: 'user', sessionId: 'one', uuid: 'repeated', timestamp: '2026-01-01T00:00:00Z', cwd: '/synthetic', message: { content: 'same' }, newField: { retained: 1 } }
    const path = join(directory, 'one.jsonl')
    // Repeated IDs and a blank physical line must not erase evidence or change line numbers.
    await writeFile(path, `${JSON.stringify(row)}\n\n${JSON.stringify(row)}\n`)
    const stores = await inventoryNativeStores(home)
    const scan = await sessions.scan({ providers: ['claude'], homeDir: home })
    assertDiscovery(stores, scan, ['one'])
    const session = await sessions.read(scan.refs[0]!)
    assertNativeRead(stores[0]!, session)
    const summary = { unknown: {}, structured: 0, fieldPaths: nativeFieldPaths(stores, false) }
    // Reproduction: deleting a same-shape row leaves the old verdict unchanged.
    const dropped = [{ ...stores[0]!, rows: stores[0]!.rows.slice(1) }]
    assertNoProducerDrift({ ...summary, fieldPaths: nativeFieldPaths(dropped, false) }, summary)
    const mutations: [string, (input: Session) => Session][] = [
      ['drop record', input => ({ ...input, records: input.records.slice(1) })],
      ['duplicate record', input => ({ ...input, records: [...input.records, input.records[0]!] })],
      ['drop field', input => ({ ...input, records: input.records.map((record, i) => i ? record : { ...record, native: { ...row, newField: undefined } }) })],
      ['raw text', input => ({ ...input, records: input.records.map(record => ({ ...record, text: '{}' })) })],
      ['wrong line', input => ({ ...input, records: input.records.map(record => ({ ...record, source: { ...record.source, position: 1 } })) })],
      ['drop event', input => ({ ...input, events: input.events.slice(1) })],
      ['wrong association', input => ({ ...input, events: input.events.map(event => ({ ...event, record: 0 })) })],
      ['wrong time', input => ({ ...input, events: input.events.map(event => ({ ...event, timestamp: { format: 'rfc3339' as const, value: 'wrong' } })) })],
      ['wrong identity', input => ({ ...input, id: 'other' })],
    ]
    for (const [name, mutate] of mutations)
      assert.throws(() => assertNativeRead(stores[0]!, mutate(session)), /./, name)
    assert.throws(() => assertDiscovery(stores, { ...scan, refs: [] }, ['one']), /discovery/)
    assert.throws(() => assertDiscovery(stores, { ...scan, refs: [...scan.refs, ...scan.refs] }, ['one']), /discovery/)
    assert.throws(() => assertDiscovery(stores, { ...scan, refs: scan.refs.map(ref => ({ ...ref, id: 'wrong' })) }, ['one']), /discovery/)
    assert.throws(() => assertDiscovery(stores, scan, ['one', 'missing']), /producer inventory/)
    await writeFile(join(directory, 'new.jsonl'), '{"new_private_store":true}\n')
    await assert.rejects(inventoryNativeStores(home), /unclassified/)
  }
  finally { await rm(home, { recursive: true, force: true }) }
})

await test('same-record semantic checks reject loss even when raw evidence is intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-audit-facts-'))
  try {
    const path = join(root, 'facts.jsonl')
    const native = [
      { type: 'assistant', sessionId: 'facts', uuid: 'call', message: { model: 'synthetic', content: [{ type: 'tool_use', id: 'tool', name: 'Read', input: { file_path: '/synthetic' } }], usage: { input_tokens: 3, nested: { future: 7 } } } },
      { type: 'user', sessionId: 'facts', uuid: 'result', parentUuid: 'call', message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'exact result', is_error: false }] } },
      { type: 'assistant', sessionId: 'facts', message: { content: [{ type: 'text', text: 'exact text' }], model: 'synthetic' } },
      { type: 'future_private', sessionId: 'facts', payload: { value: 1 } },
    ]
    await writeFile(path, native.map(row => JSON.stringify(row)).join('\n'))
    const stores = await inventoryNativeStores(root)
    const scan = await sessions.scan({ providers: ['claude'], roots: { claude: [root] } })
    const session = await sessions.read(scan.refs[0]!)
    assertNativeRead(stores[0]!, session)
    for (const type of ['tool_call', 'tool_result', 'assistant_message', 'usage', 'unknown']) {
      const modified = { ...session, events: session.events.map(event => event.type === type ? { ...event, data: {} } : event) } as Session
      assert.throws(() => assertNativeRead(stores[0]!, modified), /./, type)
    }
    const swapped = { ...session, records: [session.records[1]!, session.records[0]!, ...session.records.slice(2)] }
    assert.throws(() => assertNativeRead(stores[0]!, swapped))
    const altered = structuredClone(stores)
    altered[0]!.rows[0]!.native.extra = 1
    altered[0]!.rows[1]!.native.extra = 'one'
    const changed = structuredClone(altered)
    changed[0]!.rows[0]!.native.extra = 'one'
    changed[0]!.rows[1]!.native.extra = 1
    assert.deepEqual(nativeFieldPaths(altered, false), nativeFieldPaths(changed, false))
    assert.notDeepEqual(nativeFieldPaths(altered), nativeFieldPaths(changed))
    assert.throws(() => assertNoProducerDrift(
      { unknown: {}, structured: 0, fieldPaths: [], groupedFieldPaths: nativeFieldPaths(changed) },
      { unknown: {}, structured: 0, fieldPaths: [], groupedFieldPaths: nativeFieldPaths(altered) },
    ), /per-record-type/)
    assert.throws(() => assertNativeRead(stores[0]!, { ...session, diagnostics: [] }), /diagnostics/)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

await test('Claude native audit distinguishes parent and child identity and checks companion evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-audit-subagents-'))
  try {
    const path = join(root, 'parent', 'subagents', 'agent-child.jsonl')
    const companion = path.replace('.jsonl', '.meta.json')
    await mkdir(join(root, 'parent', 'subagents'), { recursive: true })
    const metadata = { agentType: 'general-purpose', description: 'Synthetic child', toolUseId: 'spawn', spawnDepth: 1, requestShape: 'foreground', requestNonInteractive: true }
    await writeFile(companion, JSON.stringify(metadata))
    await writeFile(path, `${JSON.stringify({ type: 'user', uuid: 'child-user', sessionId: 'parent', agentId: 'child', isSidechain: true, message: { content: 'task' } })}\n`)
    const stores = await inventoryNativeStores(root)
    assert.equal(stores[0]!.id, 'child')
    const scan = await sessions.scan({ providers: ['claude'], roots: { claude: [root] } })
    assertDiscovery(stores, scan, ['child'])
    const session = await sessions.read(scan.refs[0]!)
    assertNativeRead(stores[0]!, session)
    assert.throws(() => assertNativeRead(stores[0]!, { ...session, id: 'parent' }), /session id/)
    assert.throws(() => assertNativeRead(stores[0]!, { ...session, parentSessionId: 'foreign' }), /parentSessionId/)
    assert.throws(() => assertNativeRead(stores[0]!, { ...session, metadata: { ...session.metadata, subagent: {} } }), /companion/)
    assert.throws(() => assertNativeRead(stores[0]!, { ...session, records: session.records.slice(1) }), /record count/)
    const wrongSource = { ...session, records: session.records.map((record, index) => index ? record : { ...record, source: { path: 'wrong' } }) }
    assert.throws(() => assertNativeRead(stores[0]!, wrongSource), /source/)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

await test('Claude child inventory accepts only request telemetry without sidechain flags', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-audit-subagent-requests-'))
  try {
    const directory = join(root, 'parent', 'subagents')
    const path = join(directory, 'agent-child.jsonl')
    await mkdir(directory, { recursive: true })
    const identity = { sessionId: 'parent', agentId: 'child' }
    const rows = [
      { type: 'user', ...identity, isSidechain: true, uuid: 'child-user', message: { content: 'task' } },
      ...['api-request-shape', 'api-request-blob', 'api-request'].map(type => ({ type, ...identity })),
    ]
    await writeFile(path, `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
    const stores = await inventoryNativeStores(root)
    assert.equal(stores.length, 1)
    assert.equal(stores[0]!.id, 'child')
    assert.equal(stores[0]!.parentSessionId, 'parent')
    const scan = await sessions.scan({ providers: ['claude'], roots: { claude: [root] } })
    assertDiscovery(stores, scan, ['child'])
    const session = await sessions.read(scan.refs[0]!)
    assertNativeRead(stores[0]!, session)

    for (const invalid of [
      { type: 'future-request', ...identity },
      { type: 'api-request', ...identity, isSidechain: false },
      { type: 'api-request', sessionId: 'foreign', agentId: 'child' },
      { type: 'api-request', sessionId: 'parent', agentId: 'foreign' },
    ]) {
      await writeFile(path, `${[rows[0], invalid].map(row => JSON.stringify(row)).join('\n')}\n`)
      await assert.rejects(inventoryNativeStores(root), /inconsistent native subagent identity|unclassified or mixed-session/)
    }
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

await test('Claude subagent journey rejects absent children and broken native spawn references', () => {
  type Stores = Awaited<ReturnType<typeof inventoryNativeStores>>
  const rows = (native: Record<string, unknown>[]) => native.map((value, index) => ({ native: value, text: JSON.stringify(value), position: index + 1 }))
  const stores: Stores = [{ path: '/synthetic/parent.jsonl', id: 'parent', rows: [] }]
  for (const [index, ordinal] of ['FIRST', 'SECOND'].entries()) {
    const id = `child-${index}`
    const callId = `huihua_spawn_${index + 1}`
    const description = `${index === 0 ? 'First' : 'Second'} synthetic compatibility child`
    const prompt = `HUIHUA_CHILD_${ordinal}`
    const reply = `${prompt}_REPLY`
    stores[0]!.rows.push(...rows([
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: callId, name: 'Agent', input: { description, prompt, subagent_type: 'general-purpose', run_in_background: false } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: callId, content: reply }] }, toolUseResult: { agentId: id, status: 'completed' } },
    ]))
    stores.push({ path: `/synthetic/parent/subagents/agent-${id}.jsonl`, id, parentSessionId: 'parent', rows: rows([
      { type: 'user', message: { content: prompt } },
      { type: 'assistant', message: { content: [{ type: 'text', text: reply }] } },
    ]), companion: { path: `/synthetic/parent/subagents/agent-${id}.meta.json`, text: '', native: { agentType: 'general-purpose', description, toolUseId: callId, spawnDepth: 1, requestShape: 'foreground', requestNonInteractive: true } } })
  }
  stores[0]!.rows.push(...rows([{ type: 'assistant', message: { content: 'HUIHUA_SUBAGENTS_COMPLETE' } }]))
  assert.deepEqual(assertSubagentScenario(stores, 'parent'), ['child-0', 'child-1'])
  const mutations: [string, (input: Stores) => void][] = [
    ['missing child', input => input.pop()],
    ['colliding identity', (input) => { input[1]!.id = 'parent' }],
    ['wrong parent', (input) => { input[1]!.parentSessionId = 'foreign' }],
    ['missing companion', (input) => { delete input[1]!.companion }],
    ['wrong spawn reference', (input) => { input[1]!.companion!.native.toolUseId = 'foreign' }],
    ['missing child reply', (input) => { input[1]!.rows.pop() }],
    ['missing parent call', (input) => { input[0]!.rows.shift() }],
    ['failed tool result', (input) => { input[0]!.rows[1]!.native.message = { content: [{ type: 'tool_result', tool_use_id: 'huihua_spawn_1', content: 'HUIHUA_CHILD_FIRST_REPLY', is_error: true }] } }],
    ['wrong result agent', (input) => { input[0]!.rows[1]!.native.toolUseResult = { agentId: 'foreign', status: 'completed' } }],
    ['swapped sibling results', (input) => {
      input[0]!.rows[1]!.native.toolUseResult = { agentId: 'child-1', status: 'completed' }
      input[0]!.rows[3]!.native.toolUseResult = { agentId: 'child-0', status: 'completed' }
    }],
    ['unfinished agent', (input) => { input[0]!.rows[1]!.native.toolUseResult = { agentId: 'child-0', status: 'running' } }],
  ]
  for (const [name, mutate] of mutations) {
    const copy = structuredClone(stores)
    mutate(copy)
    assert.throws(() => assertSubagentScenario(copy, 'parent'), /subagent scenario/, name)
  }
})

await test('Kimi native facts reject missing user messages, usage mirrors and broken associations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'huihua-kimi-facts-'))
  try {
    const path = join(directory, 'agents/main/wire.jsonl')
    await mkdir(join(directory, 'agents/main'), { recursive: true })
    const state = { id: 'native', createdAt: 1000, updatedAt: 2000, agents: {} }
    const rows = [
      { type: 'metadata', protocol_version: '1.5', time: 1000 },
      { type: 'context.append_message', time: 1100, message: { role: 'user', content: [{ type: 'text', text: 'prompt' }] } },
      { type: 'usage.record', time: 1200, usage: { inputOther: 3, output: 2 } },
      { type: 'context.append_loop_event', time: 1300, event: { type: 'content.part', part: { type: 'text', text: 'reply' } } },
      { type: 'context.append_loop_event', time: 1400, event: { type: 'step.end', usage: { inputOther: 3, output: 2 } } },
    ]
    await writeFile(join(directory, 'state.json'), JSON.stringify(state))
    await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n'))
    const scan = await sessions.scan({ providers: ['kimi'], roots: { kimi: [directory] } })
    const session = await sessions.read(scan.refs[0]!)
    assertKimiFacts(rows, state, session)
    for (const type of ['user_message', 'usage'])
      assert.throws(() => assertKimiFacts(rows, state, { ...session, events: session.events.filter(event => event.type !== type) }), /./, type)
    const usage = session.events.find(event => event.type === 'usage')!
    assert.throws(() => assertKimiFacts(rows, state, { ...session, events: [...session.events, { ...usage, sequence: session.events.length, record: 5, timestamp: { format: 'unix_millis', value: 1400 } }] }), /usage/)
    assert.throws(() => assertKimiFacts(rows, state, { ...session, events: session.events.map(event => ({ ...event, timestamp: { format: 'unix_millis' as const, value: 0 } })) }), /time/)
  }
  finally { await rm(directory, { recursive: true, force: true }) }
})

await test('Kimi native reply oracle rejects missing, duplicated and changed assistant content', async () => {
  const messages = ['HUIHUA_KIMI_REPLY', 'HUIHUA_KIMI_RESUMED'].map(text => ({ role: 'assistant', content: [{ type: 'text', text }] }))
  const rows = messages.map(message => ({ type: 'agent.message.appended', message: { message } }))
  // Obtain a valid output shape with the older supported record vocabulary.
  const session = await sessions.parse('kimi', { jsonl: messages.map(message => JSON.stringify({ type: 'context.append_message', message })).join('\n') })
  assertKimiReplies(rows, session.events)
  assert.throws(() => assertKimiReplies(rows, []), /assistant replies/)
  assert.throws(() => assertKimiReplies(rows, session.events.slice(1)), /assistant replies/)
  assert.throws(() => assertKimiReplies(rows, [...session.events, ...session.events]), /assistant replies/)
  assert.throws(() => assertKimiReplies(rows, [...session.events].reverse()), /assistant replies/)
  assert.throws(() => assertKimiReplies([], session.events), /must persist/)
})

await test('Codex audit catches raw loss, missing replies and tool association errors', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'huihua-codex-audit-'))
  try {
    const path = join(directory, 'rollout.jsonl')
    const timestamp = '2026-01-01T00:00:00Z'
    const native = [
      { type: 'session_meta', timestamp, payload: { id: 'codex-test', cwd: directory } },
      { type: 'response_item', timestamp, payload: { type: 'function_call', call_id: 'huihua_codex_read', name: 'exec_command', arguments: '{"cmd":"cat synthetic.txt"}' } },
      { type: 'response_item', timestamp, payload: { type: 'function_call_output', call_id: 'huihua_codex_read', output: 'HUIHUA_CODEX_TOOL_RESULT' } },
      ...['HUIHUA_CODEX_REPLY', 'HUIHUA_CODEX_RESUMED'].map(text => ({ type: 'response_item', timestamp, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } })),
      { type: 'event_msg', timestamp, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1, output_tokens: 2 } } } },
    ]
    const rows = native.map((value, index) => ({ native: value, text: `${JSON.stringify(value)}\n`, position: index + 1 }))
    await writeFile(path, rows.map(row => row.text).join(''))
    const scan = await sessions.scan({ providers: ['codex'], roots: { codex: [directory] } })
    const session = await sessions.read(scan.refs[0]!)
    const store = { path, id: 'codex-test', rows }
    assertCodexRead(store, session)
    assertCodexScenario(store, session)
    assert.throws(() => assertCodexRead(store, { ...session, records: session.records.slice(1) }), /record count/)
    assert.throws(() => assertCodexRead(store, { ...session, events: session.events.filter(event => event.type !== 'assistant_message') }), /no event|text lost/)
    assert.throws(() => assertCodexRead(store, { ...session, events: session.events.map(event => event.type === 'tool_result' ? { ...event, data: { ...event.data, callId: 'wrong' } } : event) }))
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
})

await test('reviewed optional paths accept new metadata without hiding type drift or required-field loss', () => {
  const baseline = { unknown: {}, structured: 0, fieldPaths: ['$.message:object'], optionalFieldPaths: ['$.permissionDecision:object', '$.permissionDecision.decision:string'] }
  assertNoProducerDrift(baseline, baseline)
  assertNoProducerDrift({ ...baseline, fieldPaths: [...baseline.fieldPaths, ...baseline.optionalFieldPaths] }, baseline)
  assert.throws(() => assertNoProducerDrift({ ...baseline, fieldPaths: ['$.message:object', '$.permissionDecision.decision:number'] }, baseline), (error: unknown) => {
    assert(error instanceof NativeDriftError)
    assert.deepEqual(error.drift, { added: ['$.permissionDecision.decision:number'], removed: [] })
    return true
  })
  assert.throws(() => assertNoProducerDrift({ ...baseline, fieldPaths: [] }, baseline), (error: unknown) => {
    assert(error instanceof NativeDriftError)
    assert.deepEqual(error.drift, { added: [], removed: ['$.message:object'] })
    return true
  })
})

await test('SQLite drift observations include decoded payloads and bounded binary types', () => {
  const session = { id: 'native', events: [], diagnostics: [] } as unknown as Session
  const rows = [{ id: 'native' }, { id: 'message', data: '{"role":"user","content":"first"}' }]
  const baseline = nativeDriftSummary('opencode', rows, session)
  const changed = [rows[0]!, { ...rows[1], data: '{"role":"user","text":"first"}' }]
  assert.throws(() => assertNoProducerDrift(nativeDriftSummary('opencode', changed, session), baseline), NativeDriftError)
  const bytes = nativeFieldPaths([{ id: 'native', path: '', rows: [{ native: { compressed: new Uint8Array([1, 2]) }, position: 1, text: '' }] }], false)
  assert.deepEqual(bytes, ['$.compressed:bytes', '$:object'])
})

await test('provider manifest covers the registry without turning blocked or partial journeys green', () => {
  assert.deepEqual(manifest.providers.map(provider => provider.id).sort(), sessions.providers().map(provider => provider.id).sort())
  assert.equal(new Set(manifest.providers.map(provider => provider.id)).size, manifest.providers.length)
  assert.match(manifest.simulator.commit, /^[a-f\d]{40}$/)
  for (const provider of manifest.providers) {
    if (provider.ci) {
      assert(provider.install !== undefined)
      assert(provider.checks.includes('read'))
      assert(provider.checks.includes('baseline'), `${provider.id} must detect upstream native field drift`)
      assert(provider.runner !== undefined)
    }
    else {
      assert(provider.reason !== undefined && provider.reason.length > 20)
      assert.deepEqual(provider.checks, [])
    }
  }
  const partial = { stage: 'passed', completed: ['scan', 'read', 'snapshot', 'records', 'events'], auditedSessions: 1, auditedRecords: 2 }
  assert.equal(laneResult('cline', 'pinned', '3.0.70', 'test', 'success', partial).verdict, 'incomplete')
  const complete = { ...partial, completed: [...partial.completed, 'scenario', 'baseline'] }
  const summary = renderCompatibilitySummary(complete, 'success', 'cline')
  assert.match(summary, /first-turn store only/)
  assert.doesNotMatch(summary, /Text \/ tool roundtrip \/ resume.*PASS/)
  assert.match(summary, /Native shape.*PASS/)
  const report = renderDailyReport([], '2026-10-08', 'https://github.com/wibus-wee/huihua/actions', 'test')
  assert.match(report, /cursor: NOT CERTIFIED|cursor\*\*: NOT CERTIFIED/)
  assert.match(report, new RegExp(`0/${activeProviders.length * 2} covered lanes passed`))
})

await test('path scopes and manual labels never shrink required provider coverage', () => {
  const all = activeProviders.map(provider => provider.id)
  assert.deepEqual(selectProviders(['docs/guide.md', 'README.md', 'src/providers/fx/RESEARCH.md']).providers, [])
  assert.deepEqual(selectProviders(['src/cli/index.ts']).providers, [])
  assert.deepEqual(selectProviders(['tests/provider-imports.test.ts', 'tools/policy.ts']).providers, [])
  assert.deepEqual(selectProviders(['src/providers/pi/index.ts']).providers, ['pi'])
  assert.deepEqual(selectProviders(['fixtures/compatibility/qwen/new.jsonl', 'tools/producer-compat/baselines/claude.json']).providers, ['claude', 'qwen'])
  assert.deepEqual(selectProviders(['src/providers/pi/index.ts', 'src/providers/qwen/index.ts']).providers, ['pi', 'qwen'])
  for (const path of ['src/shared/jsonl.ts', 'src/contracts/event.ts', 'src/registry.ts', 'tools/producer-compat/manifest.json', 'tools/producer-compat/live.ts', 'pnpm-lock.yaml', 'new-unknown-reader.ts']) {
    assert.deepEqual(selectProviders([path]).providers, all, path)
  }
  assert.deepEqual(selectProviders(['src/providers/pi/index.ts'], ['ci:provider:qwen', 'ci:none']).providers, ['pi', 'qwen'])
  assert.deepEqual(selectProviders(['docs/guide.md'], ['ci:all']).providers, all)
  assert.deepEqual(selectProviders(['docs/guide.md'], ['ci:provider:typo']).providers, all)
  assert.deepEqual(selectProviders([], [], true).providers, all)
  const blocked = selectProviders(['src/providers/cursor/index.ts'])
  assert.deepEqual(blocked.providers, [])
  assert.deepEqual(blocked.unavailable, ['cursor'])
  assert(blocked.scopeLabels.includes('scope:provider:cursor'))
})

await test('provider-local manifest differences select only affected native checks', () => {
  const path = 'tools/producer-compat/manifest.json'
  const changed = structuredClone(manifest)
  changed.providers.find(provider => provider.id === 'fx')!.gaps = ['resolved failure; tool coverage remains incomplete']
  const changes = { before: manifest, after: changed }
  const select = (delta: typeof changes) => selectProviders([path], [], false, delta)
  assert.deepEqual(select(changes).providers, ['fx'])
  assert.deepEqual(selectProviders([path], ['ci:provider:qwen'], false, changes).providers, ['fx', 'qwen'])
  assert.deepEqual(selectProviders(['src/providers/fx/index.ts', 'fixtures/fx/current/events.jsonl', 'tests/provider-imports.test.ts', 'tools/policy.ts', path], [], false, changes).providers, ['fx'])
  assert.deepEqual(select({ before: manifest, after: structuredClone(manifest) }).providers, [])
  const global = structuredClone(manifest)
  global.simulator.commit = '0'.repeat(40)
  assert.equal(select({ before: manifest, after: global }).full, true)
  const routing = structuredClone(manifest)
  routing.providers.find(provider => provider.id === 'fx')!.paths.prefixes.push('other/')
  assert.equal(select({ before: manifest, after: routing }).full, true)
  const inventory = structuredClone(manifest)
  inventory.providers.pop()
  assert.equal(select({ before: manifest, after: inventory }).full, true)
  assert.equal(selectProviders([path], [], false, { before: null, after: manifest }).full, true)
  const two = structuredClone(changed)
  two.providers.find(provider => provider.id === 'pi')!.install!.version = 'synthetic-version'
  assert.deepEqual(select({ before: manifest, after: two }).providers, ['fx', 'pi'])
  const blocked = structuredClone(manifest)
  blocked.providers.find(provider => provider.id === 'cursor')!.reason = 'synthetic changed blocker'
  assert.deepEqual(select({ before: manifest, after: blocked }).unavailable, ['cursor'])
})

await test('real git comparison handles doc-only changes, cross-provider renames and missing bases', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'huihua-scope-test-'))
  const catalog = fileURLToPath(new URL('../tools/producer-compat/catalog.ts', import.meta.url))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Synthetic Test', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', 'synthetic change')
    return git('rev-parse', 'HEAD')
  }
  const selected = async (before: string, after: string, pr = false) => {
    const eventPath = join(directory, 'event.json')
    await writeFile(eventPath, JSON.stringify(pr ? { pull_request: { number: 1, base: { sha: before }, head: { sha: after }, labels: [] } } : { before, after }))
    const output = execFileSync(process.execPath, [catalog, 'matrix'], { cwd: directory, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', GITHUB_EVENT_NAME: pr ? 'pull_request' : 'push', GITHUB_EVENT_PATH: eventPath } })
    return (JSON.parse(output) as { id: string }[]).map(provider => provider.id)
  }
  try {
    git('init', '-q')
    await mkdir(join(directory, 'tools/producer-compat'), { recursive: true })
    const manifestPath = join(directory, 'tools/producer-compat/manifest.json')
    await writeFile(manifestPath, JSON.stringify(manifest))
    await mkdir(join(directory, 'src/providers/pi'), { recursive: true })
    await writeFile(join(directory, 'src/providers/pi/index.ts'), '// synthetic\n')
    await writeFile(join(directory, 'README.md'), 'Before\n')
    const first = commit()
    await writeFile(join(directory, 'README.md'), 'After\n')
    const docs = commit()
    assert.deepEqual(await selected(first, docs), [])
    // event.json is test transport, not a repository change.
    await rm(join(directory, 'event.json'))
    await mkdir(join(directory, 'src/providers/qwen'), { recursive: true })
    await rename(join(directory, 'src/providers/pi/index.ts'), join(directory, 'src/providers/qwen/index.ts'))
    const renamed = commit()
    assert.deepEqual(await selected(docs, renamed), ['pi', 'qwen'])
    assert.deepEqual(await selected('0'.repeat(40), renamed), activeProviders.map(provider => provider.id))
    await rm(join(directory, 'event.json'))
    const fx = structuredClone(manifest)
    fx.providers.find(provider => provider.id === 'fx')!.gaps = ['remaining tool coverage gap']
    await writeFile(manifestPath, JSON.stringify(fx))
    await mkdir(join(directory, 'src/providers/fx'), { recursive: true })
    await mkdir(join(directory, 'tests'))
    await writeFile(join(directory, 'src/providers/fx/index.ts'), '// fx fix\n')
    await writeFile(join(directory, 'tests/provider-imports.test.ts'), '// fx regression\n')
    await writeFile(join(directory, 'tools/policy.ts'), '// fx policy\n')
    const fxCommit = commit()
    assert.deepEqual(await selected(renamed, fxCommit), ['fx'])
    await rm(join(directory, 'event.json'))
    fx.simulator.commit = '1'.repeat(40)
    await writeFile(manifestPath, JSON.stringify(fx))
    const global = commit()
    assert.deepEqual(await selected(fxCommit, global), activeProviders.map(provider => provider.id))
    await rm(join(directory, 'event.json'))
    await writeFile(manifestPath, '{broken')
    const malformed = commit()
    assert.deepEqual(await selected(global, malformed), activeProviders.map(provider => provider.id))
    await rm(join(directory, 'event.json'))
    git('checkout', '-qb', 'base-side', renamed)
    const advanced = structuredClone(manifest)
    advanced.providers.find(provider => provider.id === 'pi')!.install!.version = 'synthetic-new-base'
    await writeFile(manifestPath, JSON.stringify(advanced))
    const advancedBase = commit()
    // Main advanced independently; its Pi change is not part of the fx PR diff.
    assert.deepEqual(await selected(advancedBase, fxCommit, true), ['fx'])
  }
  finally { await rm(directory, { recursive: true, force: true }) }
})

await test('reviewed Codex shapes preserve pinned requirements and reject partial hybrids', async () => {
  const baseline = JSON.parse(await readFile(new URL('../tools/producer-compat/baselines/codex.json', import.meta.url), 'utf8')) as DriftSummary & { groupedFieldPaths: string[], reviewedPathVariants: { fieldPaths: string[], groupedFieldPaths: string[] }[] }
  const latest = { ...baseline, ...baseline.reviewedPathVariants[0]! }
  assertCodexBaseline(baseline, baseline)
  assertCodexBaseline(latest, baseline)
  for (const shape of [baseline, latest]) {
    const missing = { ...shape, groupedFieldPaths: shape.groupedFieldPaths.filter((path: string) => path !== '"response_item":$.payload.output:string') }
    assert.throws(() => assertCodexBaseline(missing, baseline), NativeDriftError)
    assert.throws(() => assertCodexBaseline({ ...shape, unknown: { ...shape.unknown, new_kind: 1 } }, baseline), /unknown native/)
    assert.throws(() => assertCodexBaseline({ ...shape, structured: 1 }, baseline), /structured fallback/)
    assert.throws(() => assertCodexBaseline({ ...shape, groupedFieldPaths: [...shape.groupedFieldPaths, '"event_msg":$.future:string'] }, baseline), NativeDriftError)
  }
  // Removing old stdout without the complete reviewed new shape is not accepted.
  assert.throws(() => assertCodexBaseline({ ...baseline, groupedFieldPaths: baseline.groupedFieldPaths.filter((path: string) => path !== '"event_msg":$.payload.item.stdout:string') }, baseline), NativeDriftError)
  const attribution = '"event_msg":$.payload.turn_attribution.turn_id:string'
  assert.throws(() => assertCodexBaseline({ ...latest, groupedFieldPaths: latest.groupedFieldPaths.filter((path: string) => path !== attribution) }, baseline), NativeDriftError)
  assert.throws(() => assertCodexBaseline({ ...latest, groupedFieldPaths: latest.groupedFieldPaths.map((path: string) => path === attribution ? attribution.replace(':string', ':number') : path) }, baseline), NativeDriftError)
})

await test('reviewed Claude requestedModel metadata stays raw and cannot replace response model', async () => {
  const native = { type: 'assistant', sessionId: 'reviewed', requestedModel: 'requested-alias', message: { model: 'actual-response-model', content: [{ type: 'text', text: 'exact reply' }], usage: { input_tokens: 1, output_tokens: 2 } } }
  const session = await sessions.parse('claude', { jsonl: JSON.stringify(native) })
  assert.deepEqual(session.records[0]!.native, native)
  const message = session.events.find(event => event.type === 'assistant_message')
  assert(message?.type === 'assistant_message')
  assert.equal(message.data.model, 'actual-response-model')
  const baseline = JSON.parse(await readFile(new URL('../tools/producer-compat/baselines/claude.json', import.meta.url), 'utf8')) as DriftSummary & { groupedFieldPaths: string[] }
  assertNoProducerDrift(baseline, baseline)
  assertNoProducerDrift({ ...baseline, fieldPaths: [...baseline.fieldPaths, '$.requestedModel:string'], groupedFieldPaths: [...baseline.groupedFieldPaths, '"assistant":$.requestedModel:string'] }, baseline)
  assert.throws(() => assertNoProducerDrift({ ...baseline, groupedFieldPaths: [...baseline.groupedFieldPaths, '"assistant":$.requestedModel:number'] }, baseline), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...baseline, groupedFieldPaths: [...baseline.groupedFieldPaths, '"user":$.requestedModel:string'] }, baseline), NativeDriftError)
})

await test('reviewed Claude child metadata is narrow and unknown repetition stays bounded', async () => {
  const baseline = JSON.parse(await readFile(new URL('../tools/producer-compat/baselines/claude-subagents.json', import.meta.url), 'utf8')) as DriftSummary & { groupedFieldPaths: string[] }
  const latest = {
    ...baseline,
    unknown: { ...baseline.unknown, 'atis-latch': 3, 'last-prompt': 3, 'api-request-shape': 2, 'api-request-blob': 2, 'api-request': 2 },
    fieldPaths: [...baseline.fieldPaths, '$.requestedModel:string', '$.toolUseResult.canContinueAgent:boolean', '$.shape:object', '$.requestRef:string'],
    groupedFieldPaths: [...baseline.groupedFieldPaths, '"assistant":$.requestedModel:string', '"assistant":$.requestRef:string', '"user":$.toolUseResult.canContinueAgent:boolean', '"api-request-shape":$.shape:object', '"api-request-blob":$.type:string', '"api-request":$.params.model:string'],
  }
  assertNoProducerDrift(latest, baseline)
  assertNoProducerDrift(baseline, baseline)
  assert.throws(() => assertNoProducerDrift({ ...latest, unknown: { ...latest.unknown, 'atis-latch': 4 } }, baseline), /unknown native/)
  assert.throws(() => assertNoProducerDrift({ ...latest, unknown: { ...latest.unknown, 'last-prompt': 4 } }, baseline), /unknown native/)
  assert.throws(() => assertNoProducerDrift({ ...latest, unknown: { ...latest.unknown, new_kind: 1 } }, baseline), /unknown native/)
  assert.throws(() => assertNoProducerDrift({ ...latest, groupedFieldPaths: [...latest.groupedFieldPaths, '"user":$.toolUseResult.canContinueAgent:string'] }, baseline), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...latest, groupedFieldPaths: latest.groupedFieldPaths.filter(path => path !== '"assistant":$.message.role:string') }, baseline), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...latest, unknown: { ...latest.unknown, 'api-request': 6 } }, baseline), /unknown native/)
  assert.throws(() => assertNoProducerDrift({ ...latest, groupedFieldPaths: [...latest.groupedFieldPaths, '"api-request-shape":$.shapeHash:number'] }, baseline), NativeDriftError)
})

await test('Hermes state metadata accepts only reviewed pinned/latest value variants', async () => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/hermes.json', 'utf8')) as DriftSummary & { groupedFieldPaths: string[] }
  const prefix = '["state",null,null,null,null,null,null,null]:'
  const variants: [string, string][] = [
    ['chat_id:null', 'chat_id:string'],
    ['chat_type:null', 'chat_type:string'],
    ['created_source:string', 'created_source:null'],
    ['end_reason:string', 'end_reason:null'],
    ['ended_at:number', 'ended_at:null'],
    ['origin_json:null', 'origin_json:string'],
    ['session_key:null', 'session_key:string'],
    ['user_id:null', 'user_id:string'],
  ]
  const oldPaths = variants.map(([oldPath]) => oldPath)
  const newPaths = [...variants.map(([, newPath]) => newPath), 'runtime_generation:number', 'runtime_revision:number']
  const latest = {
    ...baseline,
    fieldPaths: [...baseline.fieldPaths.filter(path => !oldPaths.some(variant => path === `$.${variant}`)), ...newPaths.map(path => `$.${path}`)],
    groupedFieldPaths: [...baseline.groupedFieldPaths.filter(path => !oldPaths.some(variant => path === `${prefix}$.${variant}`)), ...newPaths.map(path => `${prefix}$.${path}`)],
  }
  assertNoProducerDrift(latest, baseline)
  assert.throws(() => assertNoProducerDrift({ ...latest, groupedFieldPaths: [...latest.groupedFieldPaths, `${prefix}$.runtime_generation:string`] }, baseline), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...latest, groupedFieldPaths: latest.groupedFieldPaths.filter(path => path !== `${prefix}$.source:string`) }, baseline), NativeDriftError)
})

await test('captured producer baselines accept reviewed versions and reject future drift', async () => {
  for (const provider of ['copilot', 'oar']) {
    const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${provider}.json`, 'utf8')) as DriftSummary
    for (const version of provider === 'copilot' ? ['pinned', 'live'] : ['live']) {
      const session = await sessions.parse(provider, { path: `fixtures/${provider}/${version}-2026-10-10.jsonl` })
      const rows = session.records.map(r => r.native as Record<string, unknown>)
      const summary = nativeDriftSummary(provider, rows, session)
      assertNoProducerDrift(summary, baseline)
      assert.throws(() => assertNoProducerDrift({ ...summary, fieldPaths: [...summary.fieldPaths, '$.future:string'] }, baseline))
      assert.throws(() => assertNoProducerDrift({ ...summary, unknown: { ...summary.unknown, future_event: 1 } }, baseline))
    }
  }
})

await test('captured native oracle rejects dropped usage and active-turn mappings', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-captured-oracle-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  for (const provider of ['copilot', 'oar']) {
    const home = join(root, provider, 'home')
    const directory = provider === 'copilot' ? join(home, '.copilot/session-state/captured') : join(root, provider)
    await mkdir(directory, { recursive: true })
    const path = join(directory, provider === 'copilot' ? 'events.jsonl' : 'session.voyage.jsonl')
    await writeFile(path, await readFile(`fixtures/${provider}/live-2026-10-10.jsonl`))
    const inventory = await inventoryStore(provider, home)
    const session = await sessions.parse(provider, { path })
    inventory.assertRecords(session)
    const events = session.events.filter(event => provider === 'copilot'
      ? event.providerMetadata.type !== 'session.usage_record'
      : !(event.type === 'system' && event.data.sourceType === 'turn_active')).map((event, sequence) => ({ ...event, sequence }))
    assert.throws(() => inventory.assertRecords({ ...session, events }), provider === 'copilot' ? /native usage/ : /native active-turn/)
  }
})

await test('Copilot watermark IDs are dynamic while their value types remain checked', async () => {
  const source = await sessions.parse('copilot', { path: 'fixtures/copilot/live-2026-10-10.jsonl' })
  const rows = source.records.map(r => r.native as Record<string, unknown>)
  const baseline = nativeDriftSummary('copilot', rows, source)
  const changed = structuredClone(rows)
  const shutdown = changed.find(r => r.type === 'session.shutdown')!
  const data = shutdown.data as Record<string, unknown>
  data.usageAccountingWatermarks = { '5c5c81b4-4381-4d97-9c6d-5f15c2090fe2': 1 }
  assertNoProducerDrift(nativeDriftSummary('copilot', changed, source), baseline)
  data.usageAccountingWatermarks = { '5c5c81b4-4381-4d97-9c6d-5f15c2090fe2': 'invalid' }
  assert.throws(() => assertNoProducerDrift(nativeDriftSummary('copilot', changed, source), baseline), /field\/type drift/)
  data.usageAccountingWatermarks = { future_field: 1 }
  assert.throws(() => assertNoProducerDrift(nativeDriftSummary('copilot', changed, source), baseline), /field\/type drift/)
})

await test('Copilot native oracle rejects system-message loss with raw records intact', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'huihua-copilot-system-'))
  t.after(async () => rm(home, { recursive: true, force: true }))
  const directory = join(home, '.copilot/session-state/captured')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'events.jsonl')
  await writeFile(path, await readFile('fixtures/copilot/live-2026-10-10.jsonl'))
  const inventory = await inventoryStore('copilot', home)
  const session = await sessions.parse('copilot', { path })
  inventory.assertRecords(session)
  const mutations: [string, (input: Session) => Session][] = [
    ['dropped event', input => ({ ...input, events: input.events.filter(event => !(event.type === 'system' && event.data.sourceType === 'system.message')).map((event, sequence) => ({ ...event, sequence })) })],
    ['truncated body', input => ({ ...input, events: input.events.map(event => event.type === 'system' && event.data.sourceType === 'system.message' ? { ...event, data: { ...event.data, payload: { data: { content: 'truncated' } } } } : event) })],
    ['wrong association', input => ({ ...input, events: input.events.map(event => event.type === 'system' && event.data.sourceType === 'system.message' ? { ...event, record: 0 } : event) })],
  ]
  for (const [name, mutate] of mutations)
    assert.throws(() => inventory.assertRecords(mutate(session)), /native/, name)
})

await test('captured Copilot system bodies survive both native representations', async (t) => {
  for (const version of ['1.0.95', '1.0.97']) {
    await t.test(version, async (t) => {
      const home = await mkdtemp(join(tmpdir(), 'huihua-copilot-body-'))
      t.after(async () => rm(home, { recursive: true, force: true }))
      const directory = join(home, '.copilot/session-state/captured')
      await mkdir(directory, { recursive: true })
      const path = join(directory, 'events.jsonl')
      await writeFile(path, await readFile(`fixtures/copilot/cli-${version}-2026-10-15.jsonl`))
      const inventory = await inventoryStore('copilot', home)
      const scan = await sessions.scan({ providers: ['copilot'], homeDir: home })
      assert.deepEqual(scan.failures, [])
      assert.equal(scan.refs.length, 1)
      const ref = scan.refs[0]!
      const handle = await sessions.open(ref)
      const read = await sessions.read(ref)
      const nativeSystems = read.records.flatMap((record, index) => {
        const native = record.native as { type: string, data: { content: string, contentBlocks?: unknown[] } }
        return native.type === 'system.message' ? [{ record: index, native }] : []
      })
      assert.equal(nativeSystems.length, 1)
      assert.equal(Array.from(nativeSystems[0]!.native.data.content).length, 22515)
      assert.equal('contentBlocks' in nativeSystems[0]!.native.data, version === '1.0.95')
      const records = []
      for await (const record of handle.records()) records.push(record)
      const events = []
      for await (const event of handle.events()) events.push(event)
      for (const session of [read, await handle.snapshot(), { ...read, records }, { ...read, events }]) {
        inventory.assertRecords(session)
        assert.deepEqual(session.events.flatMap(event => event.type === 'system' && event.data.sourceType === 'system.message' ? [{ record: event.record, native: event.data.payload }] : []), nativeSystems)
        assert.deepEqual(session.events.flatMap(event => event.type === 'user_message' || event.type === 'assistant_message' ? event.data.content : []).map(block => block.data), ['HUIHUA_COPILOT_FIRST', 'HUIHUA_COPILOT_REPLY', 'HUIHUA_COPILOT_RESUME', 'HUIHUA_COPILOT_RESUMED'])
        const changed = { ...session, events: session.events.map((event) => {
          if (event.type !== 'system' || event.data.sourceType !== 'system.message')
            return event
          const payload = event.data.payload as { data: { content: string } }
          return { ...event, data: { ...event.data, payload: { ...payload, data: { ...payload.data, content: payload.data.content.slice(0, -1) } } } }
        }) }
        assert.throws(() => inventory.assertRecords(changed), /native system-message/)
      }
    })
  }
})

await test('Copilot baseline accepts only the reviewed system block omissions', async () => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/copilot.json', 'utf8')) as DriftSummary
  const prefix = '["system.message",null,null,null,null,null,null,null]:'
  const paths = ['$.data.contentBlocks:array', '$.data.contentBlocks[].content:string', '$.data.contentBlocks[].isStatic:boolean', '$.data.contentBlocks[]:object']
  for (const version of ['1.0.95', '1.0.97']) {
    const session = await sessions.parse('copilot', { path: `fixtures/copilot/cli-${version}-2026-10-15.jsonl` })
    const summary = nativeDriftSummary('copilot', session.records.map(record => record.native as Record<string, unknown>), session)
    assertNoProducerDrift(summary, baseline)
    assert.deepEqual(summary.diagnosticCodes, [])
    if (version === '1.0.97') {
      assert.throws(() => assertNoProducerDrift(summary, { ...baseline, optionalFieldPaths: (baseline.optionalFieldPaths ?? []).filter(path => !paths.includes(path)), optionalGroupedFieldPaths: (baseline.optionalGroupedFieldPaths ?? []).filter(path => !paths.map(path => prefix + path).includes(path)) }), (error: unknown) => {
        assert(error instanceof NativeDriftError)
        assert.deepEqual(error.drift, { added: [], removed: paths.map(path => prefix + path) })
        return true
      })
    }
    for (const path of ['$.data.contentBlocks[].isStatic:string', '$.data.contentBlocks[].future:boolean', '$.data.content:number'])
      assert.throws(() => assertNoProducerDrift({ ...summary, groupedFieldPaths: [...summary.groupedFieldPaths!, prefix + path] }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...summary, groupedFieldPaths: summary.groupedFieldPaths!.filter(path => path !== `${prefix}$.data.content:string`) }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...summary, groupedFieldPaths: [...summary.groupedFieldPaths!, '["assistant.message",null,null,null,null,null,null,null]:$.data.contentBlocks:array'] }, baseline), NativeDriftError)
  }
})

await test('Copilot 1.0.98 resume activity stays raw and narrowly baselined', async (t) => {
  const native = { type: 'session.resume', data: { sessionWasActive: false }, id: 'resume', timestamp: '2026-10-15T00:00:00Z', parentId: null }
  const home = await mkdtemp(join(tmpdir(), 'huihua-copilot-resume-'))
  t.after(async () => rm(home, { recursive: true, force: true }))
  const directory = join(home, '.copilot/session-state/captured')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'events.jsonl')
  await writeFile(path, `${await readFile('fixtures/copilot/live-2026-10-10.jsonl', 'utf8')}\n${JSON.stringify(native)}`)
  const inventory = await inventoryStore('copilot', home)
  const session = await sessions.parse('copilot', { path })
  inventory.assertRecords(session)
  assert.deepEqual(session.records.at(-1)!.native, native)
  const resumed = session.events.filter(event => event.type === 'system' && event.data.sourceType === 'session.resume').at(-1)
  assert.deepEqual(resumed?.type === 'system' ? resumed.data : undefined, { sourceType: 'session.resume', payload: native })
  assert.throws(() => inventory.assertRecords({ ...session, events: session.events.filter(event => !(event.type === 'system' && event.data.sourceType === 'session.resume' && (event.data.payload as { id?: string }).id === 'resume')).map((event, sequence) => ({ ...event, sequence })) }), /native session-resume/)

  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/copilot.json', 'utf8')) as DriftSummary
  const prefix = '["session.resume",null,null,null,null,null,null,null]:'
  const observed = {
    ...baseline,
    fieldPaths: [...baseline.fieldPaths, '$.data.sessionWasActive:boolean'],
    groupedFieldPaths: [...baseline.groupedFieldPaths!, `${prefix}$.data.sessionWasActive:boolean`],
  }
  assertNoProducerDrift(observed, baseline)
  assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `${prefix}$.data.sessionWasActive:string`] }, baseline), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, '["session.start",null,null,null,null,null,null,null]:$.data.sessionWasActive:boolean'] }, baseline), NativeDriftError)
})

await test('Codex 0.163.0 complete writer shape is reviewed without allowing partial hybrids', async () => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/codex.json', 'utf8')) as DriftSummary & { reviewedPathVariants: Pick<DriftSummary, 'fieldPaths' | 'groupedFieldPaths'>[] }
  const additions = ['$.payload.content[].annotations:array', '$.payload.content[].logprobs:array', '$.payload.status:string']
  const previous = baseline.reviewedPathVariants[0]!
  const current = { ...baseline, unknown: { ...baseline.unknown, thread_settings_applied: 3 }, fieldPaths: [...previous.fieldPaths, ...additions].sort(), groupedFieldPaths: [...previous.groupedFieldPaths!, ...additions.map(path => `"response_item":${path}`)].sort() }
  assertCodexBaseline(current, baseline)
  assert.throws(() => assertCodexBaseline({ ...current, unknown: { ...current.unknown, thread_settings_applied: 4 } }, baseline), /unknown native/)
  for (const addition of additions) {
    assert.throws(() => assertCodexBaseline({ ...current, groupedFieldPaths: current.groupedFieldPaths.filter(path => path !== `"response_item":${addition}`) }, baseline), NativeDriftError)
    assert.throws(() => assertCodexBaseline({ ...current, groupedFieldPaths: current.groupedFieldPaths.map(path => path === `"response_item":${addition}` ? `${path}:wrong` : path) }, baseline), NativeDriftError)
  }
  assert.throws(() => assertCodexBaseline({ ...current, groupedFieldPaths: [...current.groupedFieldPaths, '"response_item":$.payload.future:string'] }, baseline), NativeDriftError)
  const native = { type: 'response_item', payload: { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'preserved reply', annotations: [], logprobs: [] }] } }
  const session = await sessions.parse('codex', { jsonl: JSON.stringify(native) })
  assert.deepEqual(session.records[0]!.native, native)
  const reply = session.events.find(event => event.type === 'assistant_message')
  assert.deepEqual(reply?.type === 'assistant_message' ? reply.data.content.map(block => block.data) : undefined, ['preserved reply'])
})

await test('Claude request telemetry does not override explicit sidechain rejection or acquired provenance', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-request-identity-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'subagents')
  await mkdir(directory)
  const path = join(directory, 'agent-child.jsonl')
  const row = { type: 'api-request', sessionId: 'parent', agentId: 'child' }
  await writeFile(path, JSON.stringify({ ...row, isSidechain: false }))
  const rejected = await sessions.parse('claude', { path })
  assert.equal(rejected.id, 'parent')
  assert.equal(rejected.parentSessionId, undefined)
  const acquired = await sessions.parse('claude', { jsonl: JSON.stringify(row), source: path })
  assert.equal(acquired.id, 'parent')
  assert.equal(acquired.parentSessionId, undefined)
  await writeFile(path, JSON.stringify(row))
  const accepted = await sessions.parse('claude', { path })
  assert.equal(accepted.id, 'child')
  assert.equal(accepted.parentSessionId, 'parent')
})

await test('Claude 2.1.301 parent and child request telemetry stays bounded and typed', async () => {
  for (const [name, counts, paths] of [
    ['claude', { 'api-request': 2, 'api-request-shape': 1 }, ['"api-request":$.params.model:string', '"api-request-shape":$.shape.tools[].input_schema.properties.allow_large.type:string', '"assistant":$.requestRef:string']],
    ['claude-subagents', { 'api-request': 5, 'api-request-blob': 5, 'api-request-shape': 3 }, ['"api-request":$.base:string', '"api-request-blob":$.message.content[].tool_use_id:string', 'null:$.finished:boolean']],
  ] as const) {
    const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${name}.json`, 'utf8')) as DriftSummary
    const current = { ...baseline, unknown: { ...baseline.unknown, ...counts }, groupedFieldPaths: [...baseline.groupedFieldPaths!, ...paths] }
    assertNoProducerDrift(current, baseline)
    for (const kind of Object.keys(counts))
      assert.throws(() => assertNoProducerDrift({ ...current, unknown: { ...current.unknown, [kind]: baseline.unknown[kind]! + 1 } }, baseline), /unknown native/)
    for (const path of paths)
      assert.throws(() => assertNoProducerDrift({ ...current, groupedFieldPaths: [...current.groupedFieldPaths, `${path}:wrong`] }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...current, groupedFieldPaths: [...current.groupedFieldPaths, '"api-request":$.future:string'] }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...current, groupedFieldPaths: current.groupedFieldPaths.filter(path => path !== '"assistant":$.message.role:string') }, baseline), NativeDriftError)
  }
})

await test('metadata fallback checks exact tool choice and unchanged request body', () => {
  const forced = { type: 'function', name: 'session_title' }
  const plan = [
    { path: '/v1/responses', marker: 'first', bodyIncludes: 'session title', toolChoice: forced },
    { path: '/v1/responses', marker: 'first', bodyIncludes: 'session title', toolChoice: 'auto', sameBodyAsPrevious: true },
  ]
  const requests = plan.map(item => ({ method: 'POST', path: item.path, body: { stream: true, input: 'first session title', model: 'synthetic', tool_choice: item.toolChoice } }))
  assertSimulatorRequests({ requests }, plan)
  assert.throws(() => assertSimulatorRequests({ requests: [requests[0]!, { ...requests[1]!, body: { ...requests[1]!.body, tool_choice: forced } }] }, plan), /tool choice/)
  assert.throws(() => assertSimulatorRequests({ requests: [requests[0]!, { ...requests[1]!, body: { ...requests[1]!.body, model: 'different' } }] }, plan), /fallback body/)
  assert.throws(() => assertSimulatorRequests({ requests: requests.slice(0, 1) }, plan), /model requests/)
  assert.throws(() => assertSimulatorRequests({ requests: [...requests, requests[1]!] }, plan), /model requests/)
})

await test('Grok title fallback is limited to the observed producer version', () => {
  const latest = grokTitleRequests('1.0.62', 'FIRST')
  assert.equal(latest.length, 2)
  assert.equal(grokTitleRequests('1.0.89', 'FIRST').length, 2)
  assert.equal(grokTitleRequests('1.0.100', 'FIRST').length, 2)
  const requests = latest.map(item => ({ method: 'POST', path: item.path, body: { stream: true, input: 'FIRST generating the session title', model: 'synthetic', tool_choice: item.toolChoice } }))
  assertSimulatorRequests({ requests }, latest)
  for (const version of ['1.0.46', '1.0.63', undefined]) {
    const plan = grokTitleRequests(version, 'FIRST')
    assert.equal(plan.length, 1)
    assertSimulatorRequests({ requests: requests.slice(0, 1) }, plan)
    assert.throws(() => assertSimulatorRequests({ requests }, plan), /model requests/)
  }
  for (const [field, value] of Object.entries({ model: 'changed', input: 'FIRST changed title', stream: false, tool_choice: { type: 'function', name: 'wrong' } })) {
    const changed = structuredClone(requests)
    Object.assign(changed[1]!.body, { [field]: value })
    assert.throws(() => assertSimulatorRequests({ requests: changed }, latest))
  }
  assert.throws(() => assertSimulatorRequests({ requests: [...requests].reverse() }, latest), /tool choice/)
  assert.throws(() => assertSimulatorRequests({ requests: requests.map(item => ({ ...item, path: '/v1/chat/completions' })) }, latest), /protocol/)
})

await test('October 20 metadata drift is narrowly reviewed without hiding future changes', async (t) => {
  const cases = [
    { provider: 'claude-subagents', prefix: '"attachment":', paths: ['$.attachment.builtInPluginTypes:array'] },
    { provider: 'copilot', prefix: '["session.usage_record",null,null,null,null,null,null,null]:', paths: ['$.data.usage.providerType:string'] },
    { provider: 'deepseek', prefix: '["request/header",null,null,null,null,null,null,null]:', paths: ['cd', 'cwd'].flatMap(key => [`$.data.header.tools[].parameters.properties.${key}:object`, `$.data.header.tools[].parameters.properties.${key}.type:string`, `$.data.header.tools[].parameters.properties.${key}.description:string`]) },
    { provider: 'hermes', prefix: '["state",null,null,null,null,null,null,null]:', paths: ['$.transcript_revision:number'] },
  ]
  for (const { provider, prefix, paths } of cases) {
    await t.test(provider, async () => {
      const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${provider}.json`, 'utf8')) as DriftSummary
      const observed = { ...baseline, fieldPaths: [...baseline.fieldPaths, ...paths], groupedFieldPaths: [...baseline.groupedFieldPaths!, ...paths.map(path => prefix + path)] }
      assertNoProducerDrift(baseline, baseline)
      assertNoProducerDrift(observed, baseline)
      for (const path of paths) {
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `${prefix}${path.replace(/:[^:]+$/, ':boolean')}`] }, baseline), NativeDriftError)
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `"other":${path}`] }, baseline), NativeDriftError)
      }
      const required = baseline.groupedFieldPaths!.find(path => !baseline.optionalGroupedFieldPaths?.includes(path))!
      assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: observed.groupedFieldPaths.filter(path => path !== required) }, baseline), NativeDriftError)
      assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `${prefix}$.future:string`] }, baseline), NativeDriftError)
      assert.throws(() => assertNoProducerDrift({ ...observed, unknown: { ...observed.unknown, future: 1 } }, baseline), /unknown native/)
    })
  }
})

await test('October 20 native metadata retains its existing canonical meaning', async () => {
  const attachment = { type: 'attachment', sessionId: 'synthetic', attachment: { type: 'agent_listing_delta', builtInPluginTypes: [] } }
  const claude = await sessions.parse('claude', { jsonl: JSON.stringify(attachment) })
  assert.deepEqual(claude.records[0]!.native, attachment)
  assert.equal(claude.events[0]!.type, 'unknown')
  assert.equal(claude.events.some(event => event.type === 'subagent'), false)

  const usage = { model: 'synthetic-model', providerType: 'anthropic', inputTokens: 1, outputTokens: 12 }
  const copilot = await sessions.parse('copilot', { jsonl: JSON.stringify({ type: 'session.usage_record', data: { usage } }) })
  const event = copilot.events.find(event => event.type === 'usage')
  assert(event?.type === 'usage')
  assert.deepEqual(event.data.usage, usage)
  assert.equal(event.record, 0)

  const header = { type: 'request/header', seq: 1, time: 1000, data: { header: { tools: [{ name: 'synthetic', parameters: { properties: { cd: { type: 'string', description: 'Captured command directory' }, cwd: { type: 'string', description: 'Captured working directory' } } } }] } } }
  const deepseek = await sessions.parse('deepseek', { jsonl: JSON.stringify(header) })
  const system = deepseek.events.find(event => event.type === 'system')
  assert(system?.type === 'system')
  assert.deepEqual(system.data.payload, header)
  assert.equal(system.record, 0)
  assert.equal(deepseek.events.some(event => event.type === 'tool_call'), false)
})

await test('Hermes transcript revision remains native state across every read surface', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const root = await mkdtemp(join(tmpdir(), 'huihua-hermes-revision-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const path = join(root, 'state.db')
  const db = new DatabaseSync(path)
  try {
    db.exec(await readFile('fixtures/hermes/sessions.sql', 'utf8'))
    db.exec('ALTER TABLE sessions ADD COLUMN transcript_revision INTEGER; UPDATE sessions SET transcript_revision = 7')
  }
  finally {
    db.close()
  }
  const scan = await sessions.scan({ providers: ['hermes'], roots: { hermes: [path] } })
  assert.deepEqual(scan.failures, [])
  assert.equal(scan.refs.length, 1)
  const ref = scan.refs[0]!
  const read = await sessions.read(ref)
  assert.equal((read.records[0]!.native as Record<string, unknown>).transcript_revision, 7)
  assert.equal(read.id, 'hermes-db')
  assert.equal(read.title, 'Hermes fixture')
  assert.deepEqual(read.updatedAt, undefined)
  const handle = await sessions.open(ref)
  assert.deepEqual(await handle.snapshot(), read)
  const records = []
  for await (const record of handle.records()) records.push(record)
  const events = []
  for await (const event of handle.events()) events.push(event)
  assert.deepEqual(records, read.records)
  assert.deepEqual(events, read.events)
})

await test('October 21 native additions remain exact and bounded', async (t) => {
  const cases = [
    { provider: 'claude', groups: { '"api-request":': ['$.base:string'], '"api-request-blob":': ['$:object', '$.type:string', '$.sessionId:string', '$.hash:string', '$.message:object', '$.message.role:string', '$.message.content:array', '$.message.content[]:object', '$.message.content[].type:string', '$.message.content[].text:string'] }, counts: { 'api-request-blob': 1, 'api-request': 3 } },
    { provider: 'copilot', groups: { '["session.usage_record",null,null,null,null,null,null,null]:': ['$.data.usage.customToolCallCount:number', '$.data.usage.orphanToolCallCount:number', '$.data.usage.unmatchedToolResultCount:number'] }, counts: {} },
    { provider: 'kimi', groups: { '["changeNotifier.snapshot",null]:': ['$:object', '$.type:string', '$.agentId:string', '$.time:number', '$.agentsMdHash:null', '$.agentsMdFiles:object', '$.skillsHash:string', '$.subagentNames:array', '$.subagentNames[]:string', '$.modelPool:null'] }, counts: { 'changeNotifier.snapshot': 1 } },
  ]
  for (const { provider, groups, counts } of cases) {
    await t.test(provider, async () => {
      const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${provider}.json`, 'utf8')) as DriftSummary
      const paths = Object.values(groups).flat()
      const grouped = Object.entries(groups).flatMap(([prefix, paths]) => paths.map(path => prefix + path))
      const observed = { ...baseline, unknown: { ...baseline.unknown, ...counts }, fieldPaths: [...baseline.fieldPaths, ...paths], groupedFieldPaths: [...baseline.groupedFieldPaths!, ...grouped] }
      assertNoProducerDrift(observed, baseline)
      assertNoProducerDrift({ ...baseline, unknown: Object.fromEntries(Object.entries(baseline.unknown).filter(([kind]) => !(kind in counts))) }, baseline)
      for (const path of grouped) {
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, path.replace(/:[^:]+$/, ':boolean')] }, baseline), NativeDriftError)
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `"other":${path.slice(path.indexOf(':') + 1)}`] }, baseline), NativeDriftError)
      }
      for (const [kind, count] of Object.entries(counts))
        assert.throws(() => assertNoProducerDrift({ ...observed, unknown: { ...observed.unknown, [kind]: count + 1 } }, baseline), /unknown native/)
      const required = baseline.groupedFieldPaths!.find(path => !baseline.optionalGroupedFieldPaths?.includes(path))!
      assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: observed.groupedFieldPaths.filter(path => path !== required) }, baseline), NativeDriftError)
      assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `${Object.keys(groups)[0]}$.future:string`] }, baseline), NativeDriftError)
    })
  }
})

await test('October 21 telemetry preserves raw evidence without inventing conversation or child events', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-oct21-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const usage = { inputTokens: 1, outputTokens: 12, customToolCallCount: 2, orphanToolCallCount: 3, unmatchedToolResultCount: 4 }
  const cases = [
    { provider: 'claude', row: { type: 'api-request-blob', sessionId: 'synthetic', hash: 'opaque-hash', message: { role: 'user', content: [{ type: 'text', text: 'request copy, not a new message' }] } } },
    { provider: 'kimi', row: { type: 'changeNotifier.snapshot', agentId: 'main', time: 1234, agentsMdHash: null, agentsMdFiles: {}, skillsHash: 'opaque-hash', subagentNames: ['plan', 'coder'], modelPool: null } },
    { provider: 'copilot', row: { type: 'session.usage_record', data: { usage } } },
  ]
  for (const { provider, row } of cases) {
    const path = join(root, `${provider}.jsonl`)
    const text = `${JSON.stringify(row)}\n`
    await writeFile(path, text)
    const parsed = await sessions.parse(provider, { jsonl: text })
    const ref = { id: parsed.id, provider, metadata: parsed.metadata, source: { path, format: 'jsonl' as const } }
    const handle = await sessions.open(ref)
    const read = await sessions.read(ref)
    const records = []
    for await (const record of handle.records()) records.push(record)
    const events = []
    for await (const event of handle.events()) events.push(event)
    for (const session of [parsed, read, await handle.snapshot(), { ...read, records }, { ...read, events }]) {
      assert.deepEqual(session.records.map(record => record.native), [row])
      assert.equal(session.events.length, 1)
      const event = session.events[0]!
      assert.equal(event.record, 0)
      if (provider === 'copilot') {
        assert(event.type === 'usage')
        assert.deepEqual(event.data.usage, usage)
      }
      else {
        assert(event.type === 'unknown')
        assert.deepEqual(event.data.payload, row)
        assert.equal(session.diagnostics.length, 1)
        assert.equal(session.diagnostics[0]!.code, 'PartialParse')
      }
    }
  }
})

await test('Claude 2.1.311 accounting and tool inventory remain exact and bounded', async (t) => {
  const cachePaths = ['5m', '1h'].map(ttl => `$.modelUsage.claude-sonnet-4-5.cacheCreationEphemeral${ttl}InputTokens:number`)
  const toolPaths = ['$:object', '$.type:string', '$.sessionId:string', '$.tools:array', '$.tools[]:string']
  const grouped = [...cachePaths.map(path => `"cost-state":${path}`), ...toolPaths.map(path => `"tools-used":${path}`)]
  for (const scope of ['claude', 'claude-subagents']) {
    await t.test(scope, async () => {
      const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${scope}.json`, 'utf8')) as DriftSummary
      const observed = { ...baseline, unknown: { ...baseline.unknown, 'tools-used': 1 }, fieldPaths: [...baseline.fieldPaths, ...cachePaths, ...toolPaths], groupedFieldPaths: [...baseline.groupedFieldPaths!, ...grouped] }
      assertNoProducerDrift(observed, baseline)
      // Older producers omit these records and accounting fields entirely.
      const added = new Set([...cachePaths, '$.tools:array', '$.tools[]:string'])
      assertNoProducerDrift({ ...observed, unknown: { ...observed.unknown, 'tools-used': 0 }, fieldPaths: observed.fieldPaths.filter(path => !added.has(path)), groupedFieldPaths: observed.groupedFieldPaths.filter(path => !grouped.includes(path)) }, baseline)
      for (const path of grouped) {
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, path.replace(/:[^:]+$/, ':null')] }, baseline), NativeDriftError)
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `"other":${path.slice(path.indexOf(':') + 1)}`] }, baseline), NativeDriftError)
      }
      assert.throws(() => assertNoProducerDrift({ ...observed, unknown: { ...observed.unknown, 'tools-used': 2 } }, baseline), /unknown native record growth/)
      assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, '"tools-used":$.future:string'] }, baseline), NativeDriftError)
      assert.throws(() => assertNoProducerDrift({ ...observed, structured: 1 }, baseline), /structured fallback/)
      const required = baseline.groupedFieldPaths!.find(path => !baseline.optionalGroupedFieldPaths?.includes(path))!
      assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: observed.groupedFieldPaths.filter(path => path !== required) }, baseline), NativeDriftError)
    })
  }
})

await test('Claude 2.1.311 tool inventory stays raw rather than inventing tool calls', async () => {
  for (const tools of [['Read'], ['Agent']]) {
    const rows = [
      { type: 'tools-used', sessionId: 'synthetic', tools },
      { type: 'cost-state', sessionId: 'synthetic', modelUsage: { 'claude-sonnet-4-5': { cacheCreationEphemeral5mInputTokens: 0, cacheCreationEphemeral1hInputTokens: 0 } } },
    ]
    const text = rows.map(row => `${JSON.stringify(row)}\n`).join('')
    const session = await sessions.parse('claude', { jsonl: text })
    assert.deepEqual(session.records.map(record => record.native), rows)
    assert.deepEqual(session.records.map(record => record.text).join(''), text)
    assert.equal(session.events.length, 2)
    for (const [index, event] of session.events.entries()) {
      assert(event.type === 'unknown')
      assert.equal(event.record, index)
      assert.equal(event.data.sourceType, rows[index]!.type)
      assert.deepEqual(event.data.payload, rows[index])
    }
    assert.equal(session.diagnostics.length, 2)
    assert(session.diagnostics.every(diagnostic => diagnostic.code === 'PartialParse'))
  }
})

await test('October 22 exact metadata additions preserve drift detection', async (t) => {
  const cases = [
    { provider: 'acp', prefix: '["state",null,null,null,null,null,null,null]:', paths: ['$.result._meta.generatedUi:object', '$.result._meta.generatedUi.enabled:boolean', '$.result._meta.generatedUi.reason:string', '$.result._meta.generatedUi.version:number'] },
    { provider: 'claude', prefix: '"user":', paths: ['$.permissionDecision.ruleSource:string'] },
    { provider: 'claude-subagents', prefix: '"user":', paths: ['$.permissionDecision.ruleSource:string'] },
    { provider: 'qwen', prefix: '["system",null,null,null,null,null,null,null]:', paths: ['$.systemPayload.uiEvent.generation_ms:number'] },
  ]
  for (const { provider, prefix, paths } of cases) {
    await t.test(provider, async () => {
      const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${provider}.json`, 'utf8')) as DriftSummary
      const observed = { ...baseline, fieldPaths: [...baseline.fieldPaths, ...paths], groupedFieldPaths: [...baseline.groupedFieldPaths!, ...paths.map(path => prefix + path)] }
      assertNoProducerDrift(observed, baseline)
      for (const path of paths) {
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, prefix + path.replace(/:[^:]+$/, ':null')] }, baseline), NativeDriftError)
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `"unreviewed":${path}`] }, baseline), NativeDriftError)
      }
      assert.throws(() => assertNoProducerDrift({ ...observed, fieldPaths: [...observed.fieldPaths, '$.unreviewed:string'] }, baseline), NativeDriftError)
      const required = baseline.groupedFieldPaths!.find(path => !baseline.optionalGroupedFieldPaths?.includes(path))!
      assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: observed.groupedFieldPaths.filter(path => path !== required) }, baseline), NativeDriftError)
    })
  }
})

await test('Kimi optional snapshot accounts for exactly its own PartialParse diagnostic', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-kimi-diagnostic-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/kimi.json', 'utf8')) as DriftSummary & { diagnosticCodes: string[] }
  for (const count of [0, 1]) {
    const summary = { ...baseline, unknown: { ...baseline.unknown, 'changeNotifier.snapshot': count }, diagnosticCodes: [...baseline.diagnosticCodes, ...Array.from<string>({ length: count }).fill('PartialParse')] }
    await assertNativeBaseline('kimi', summary, root, { stage: 'baseline', completed: [] })
    await assert.rejects(assertNativeBaseline('kimi', { ...summary, diagnosticCodes: [...summary.diagnosticCodes, 'PartialParse'] }, root, { stage: 'baseline', completed: [] }), /diagnostic drift/)
    await assert.rejects(assertNativeBaseline('kimi', { ...summary, diagnosticCodes: summary.diagnosticCodes.slice(1) }, root, { stage: 'baseline', completed: [] }), /diagnostic drift/)
    await assert.rejects(assertNativeBaseline('kimi', { ...summary, diagnosticCodes: [...summary.diagnosticCodes.slice(1), 'InvalidData'] }, root, { stage: 'baseline', completed: [] }), /diagnostic drift/)
  }
  await assert.rejects(assertNativeBaseline('kimi', { ...baseline, unknown: { ...baseline.unknown, 'changeNotifier.snapshot': 2 } }, root, { stage: 'baseline', completed: [] }), /unknown native record growth/)
})

await test('Grok 1.0.67 uses the reviewed exact title fallback pair', () => {
  const plan = grokTitleRequests('1.0.67', 'FIRST')
  assert.equal(plan.length, 2)
  assert.equal(plan[1]!.toolChoice, 'auto')
  assert.equal(plan[1]!.sameBodyAsPrevious, true)
  assert.equal(grokTitleRequests('1.0.68', 'FIRST').length, 1)
})

await test('Grok 1.0.70 retains the exact reviewed title fallback', () => {
  assert.equal(grokTitleRequests('1.0.70', 'FIRST').length, 2)
  assert.equal(grokTitleRequests('1.0.71', 'FIRST').length, 1)
})

await test('Codex 0.164.0 provenance is a complete reviewed shape, not optional hybrids', async () => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/codex.json', 'utf8')) as DriftSummary & { reviewedPathVariants: DriftSummary[] }
  const previous = baseline.reviewedPathVariants[1]!
  const prefix = '$.payload.internal_chat_message_metadata_passthrough.content_item_metadata'
  const added = [`${prefix}:array`, `${prefix}[]:object`, `${prefix}[].provenance:object`, `${prefix}[].provenance.type:string`, `${prefix}[].provenance.hook:boolean`]
  const actual = { ...baseline, ...previous, fieldPaths: [...previous.fieldPaths, ...added].sort(), groupedFieldPaths: [...previous.groupedFieldPaths!, ...added.map(path => `"response_item":${path}`)].sort() }
  assertCodexBaseline(actual, baseline)
  for (const path of added) {
    assert.throws(() => assertCodexBaseline({ ...actual, groupedFieldPaths: actual.groupedFieldPaths.filter(value => value !== `"response_item":${path}`) }, baseline), NativeDriftError)
  }
  assert.throws(() => assertCodexBaseline({ ...actual, groupedFieldPaths: [...actual.groupedFieldPaths, '"response_item":$.future:string'] }, baseline), NativeDriftError)
})

await test('failed producer installation preserves resolved version and explicit failed stage', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-install-failure-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'npm'), `#!${process.execPath}\nif (process.argv[2] === 'view') console.log('2026.10.6'); else process.exit(23);\n`, { mode: 0o755 })
  const prefix = join(root, 'producer')
  const report = join(root, 'report.json')
  const envFile = join(root, 'env')
  const env = { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}`, COMPAT_PROVIDER: 'openclaw', COMPAT_LANE: 'latest', PRODUCER_PREFIX: prefix, COMPAT_REPORT: report, GITHUB_ENV: envFile }
  assert.throws(() => execFileSync(process.execPath, ['tools/producer-compat/catalog.ts', 'install'], { env, stdio: 'pipe' }))
  const progress = JSON.parse(await readFile(`${report}.progress.json`, 'utf8')) as { stage: string, completed: string[], error: string }
  assert.equal(progress.stage, 'producer-install')
  assert.deepEqual(progress.completed, [])
  assert.match(progress.error, /2026\.10\.6/)
  assert.match(await readFile(envFile, 'utf8'), /COMPAT_CLI_VERSION=2026\.10\.6/)
  await assert.rejects(readFile(join(prefix, 'install-manifest.json')), /ENOENT/)
  assert.equal(laneResult('openclaw', 'latest', '2026.10.6', 'test', 'skipped', progress).verdict, 'environment-blocked')
})

await test('Claude child isBuiltIn metadata preserves the exact boolean type', async () => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/claude-subagents.json', 'utf8')) as DriftSummary
  const actual = { ...baseline, fieldPaths: [...new Set([...baseline.fieldPaths, '$.isBuiltIn:boolean'])], groupedFieldPaths: [...new Set([...baseline.groupedFieldPaths!, 'null:$.isBuiltIn:boolean'])] }
  assertNoProducerDrift(actual, baseline)
  assert.throws(() => assertNoProducerDrift({ ...actual, groupedFieldPaths: [...actual.groupedFieldPaths.filter(path => path !== 'null:$.isBuiltIn:boolean'), 'null:$.isBuiltIn:string'] }, baseline), NativeDriftError)
})

await test('unresolved producer versions never inherit the pinned version as evidence', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-install-unresolved-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'npm'), `#!${process.execPath}\nprocess.exit(23);\n`, { mode: 0o755 })
  const prefix = join(root, 'producer')
  const envFile = join(root, 'env')
  assert.throws(() => execFileSync(process.execPath, ['tools/producer-compat/catalog.ts', 'install'], { env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}`, COMPAT_PROVIDER: 'openclaw', COMPAT_LANE: 'latest', PRODUCER_PREFIX: prefix, COMPAT_REPORT: join(root, 'report'), GITHUB_ENV: envFile }, stdio: 'pipe' }))
  const attempt = JSON.parse(await readFile(join(prefix, 'install-attempt.json'), 'utf8')) as { resolvedVersion: string | null, status: string }
  assert.equal(attempt.resolvedVersion, null)
  assert.equal(attempt.status, 'failed')
  await assert.rejects(readFile(envFile), /ENOENT/)
})

await test('missing installation progress is blocked and never certified by artifact success', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-report-install-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const result = join(root, 'result.json')
  execFileSync(process.execPath, ['tools/producer-compat/report.ts'], { env: { ...process.env, COMPAT_PROVIDER: 'openclaw', COMPAT_LANE: 'latest', COMPAT_REPORT: join(root, 'missing'), COMPAT_RESULT_PATH: result, COMPAT_INSTALL_OUTCOME: 'failure', COMPAT_OUTCOME: 'skipped', COMPAT_EVIDENCE_OUTCOME: 'success', GITHUB_STEP_SUMMARY: '' }, stdio: 'pipe' })
  const report = JSON.parse(await readFile(result, 'utf8')) as { stage: string, verdict: string }
  assert.equal(report.stage, 'producer-install')
  assert.equal(report.verdict, 'environment-blocked')
})

await test('Codex reviewed settings counts account for exactly their diagnostics', async () => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/codex.json', 'utf8')) as DriftSummary & { diagnosticCodes: string[], reviewedPathVariants: (DriftSummary & { diagnosticCodes: string[] })[] }
  const shape = { ...baseline, ...baseline.reviewedPathVariants.find(variant => variant.unknown?.thread_settings_applied === 3)! }
  for (const count of [2, 3]) {
    const actual = { ...shape, unknown: { ...shape.unknown, thread_settings_applied: count } }
    const reviewed = assertCodexBaseline(actual, baseline)
    assert.deepEqual(reviewed.diagnosticCodes, Array.from({ length: 8 + count }).fill('PartialParse'))
    assert.throws(() => assertCodexBaseline({ ...actual, unknown: { ...actual.unknown, thread_settings_applied: 4 } }, baseline), /unknown native/)
  }
})

await test('Codex archived session discovery preserves tool facts after a simulated move', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'huihua-codex-archive-'))
  t.after(async () => rm(home, { recursive: true, force: true }))
  const active = join(home, '.codex/sessions')
  const archived = join(home, '.codex/archived_sessions')
  await mkdir(active, { recursive: true })
  await mkdir(archived, { recursive: true })
  const file = 'synthetic.jsonl'
  await writeFile(join(active, file), await readFile('fixtures/codex/tool-call.jsonl'))
  const before = await sessions.scan({ providers: ['codex'], homeDir: home })
  assert.equal(before.refs.length, 1)
  const previous = await sessions.read(before.refs[0]!)
  await rename(join(active, file), join(archived, file))
  const after = await sessions.scan({ providers: ['codex'], homeDir: home })
  assert.deepEqual(after.failures, [])
  assert.equal(after.refs.length, 1)
  assert.equal(after.refs[0]!.source.path, join(archived, file))
  assert.equal(after.refs[0]!.id, before.refs[0]!.id)
  const restored = await sessions.read(after.refs[0]!)
  assert.deepEqual(restored.events, previous.events)
  assert.deepEqual(restored.records.map(record => record.native), previous.records.map(record => record.native))
  assert(restored.events.some(event => event.type === 'tool_call'))
  assert(restored.events.some(event => event.type === 'tool_result'))
})

await test('native Fx tool captures retain the full roundtrip in both storage formats', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-fx-tool-oracle-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  for (const version of ['v1', 'v2']) {
    const home = join(root, version)
    const directory = join(home, version === 'v1' ? '.fx/sessions/native' : '.fx/sessions/v2/native')
    await mkdir(directory, { recursive: true })
    for (const name of version === 'v1' ? ['session.json', 'events.jsonl'] : ['log.jsonl'])
      await writeFile(join(directory, name), await readFile(`fixtures/fx/tool-${version}/${name}`))
    const inventory = await inventoryStore('fx', home)
    const scan = await sessions.scan({ providers: ['fx'], homeDir: home })
    assert.equal(scan.refs.length, 1)
    const session = await sessions.read(scan.refs[0]!)
    inventory.assertRecords(session)
    assertFxToolJourney(session)
    assert.throws(() => assertFxToolJourney({ ...session, events: session.events.filter(event => event.type !== 'tool_result') }), /tool result/)
    assert.throws(() => assertFxToolJourney({ ...session, events: session.events.filter(event => event.type !== 'tool_call') }), /tool call/)
    const changed = session.events.map(event => event.type === 'tool_result' ? { ...event, data: { ...event.data, result: 'wrong output' } } : event)
    assert.throws(() => assertFxToolJourney({ ...session, events: changed }), /lost synthetic file contents/)
    const summary = nativeDriftSummary('fx', inventory.rows, session)
    await assertNativeBaseline('fx', summary, home, { stage: 'baseline', completed: [] })
  }
})

await test('native Fx v1 cancellation remains a system fact even without partial text', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-fx-cancel-v1-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const directory = join(root, '.fx/sessions/native')
  await mkdir(directory, { recursive: true })
  for (const name of ['session.json', 'events.jsonl'])
    await writeFile(join(directory, name), await readFile(`fixtures/fx/cancel-v1/${name}`))
  const inventory = await inventoryStore('fx', root)
  const scan = await sessions.scan({ providers: ['fx'], homeDir: root })
  const session = await sessions.read(scan.refs[0]!)
  inventory.assertRecords(session)
  assertFxCancellation(inventory.rows, session)
  assert.throws(() => assertFxCancellation(inventory.rows, { ...session, events: session.events.filter(event => event.type !== 'system' || event.data.sourceType !== 'interrupted') }), /cancellation fact/)
})

await test('native Fx v2 cancellation retains partial assistant text and interruption fact', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-fx-cancel-oracle-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const directory = join(root, '.fx/sessions/v2/native')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'log.jsonl'), await readFile('fixtures/fx/cancel-v2/log.jsonl'))
  const inventory = await inventoryStore('fx', root)
  const scan = await sessions.scan({ providers: ['fx'], homeDir: root })
  const session = await sessions.read(scan.refs[0]!)
  inventory.assertRecords(session)
  assertFxCancellation(inventory.rows, session)
  const partial = session.events.find(event => event.type === 'assistant_message' && event.data.content.some(block => block.data === 'HUIHUA_FX_PARTIAL'))
  const interrupted = session.events.find(event => event.type === 'system' && event.data.sourceType === 'interruption')
  assert(partial && interrupted, 'cancellation must preserve partial text and native interruption')
  assert.equal(partial.record, interrupted.record)
  assert(session.events.some(event => event.type === 'system' && event.data.sourceType === 'turn_interrupted'))
})

await test('native Fx v1 compaction preserves its context checkpoint and prior tool facts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-fx-compact-v1-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const directory = join(root, '.fx/sessions/native')
  await mkdir(directory, { recursive: true })
  for (const name of ['session.json', 'events.jsonl'])
    await writeFile(join(directory, name), await readFile(`fixtures/fx/compact-v1/${name}`))
  const inventory = await inventoryStore('fx', root)
  const scan = await sessions.scan({ providers: ['fx'], homeDir: root })
  const session = await sessions.read(scan.refs[0]!)
  inventory.assertRecords(session)
  assertFxToolJourney(session)
  const checkpoint = inventory.rows.findIndex(row => row.event !== undefined && Object.hasOwn(row.event as object, 'context_checkpoint'))
  assert(checkpoint >= 0)
  assert(session.events.some(event => event.record === checkpoint && event.type === 'system' && event.data.sourceType === 'context_checkpoint' && JSON.stringify(event.data.payload).includes('Synthetic session summary.')))
})

await test('native Fx v2 compaction keeps original evidence and the checkpoint', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-fx-compact-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const directory = join(root, '.fx/sessions/v2/native')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'log.jsonl'), await readFile('fixtures/fx/compact-v2/log.jsonl'))
  const inventory = await inventoryStore('fx', root)
  const scan = await sessions.scan({ providers: ['fx'], homeDir: root })
  const session = await sessions.read(scan.refs[0]!)
  inventory.assertRecords(session)
  assertFxToolJourney(session)
  const compacted = inventory.rows.findIndex(row => row.kind === 'compacted')
  const snapshot = inventory.rows.findIndex(row => row.kind === 'snapshot')
  assert(compacted >= 0 && snapshot > compacted)
  assert(session.events.some(event => event.record === compacted && event.type === 'system' && event.data.sourceType === 'compacted' && JSON.stringify(event.data.payload).includes('Synthetic session summary.')))
  assert(session.events.some(event => event.record === snapshot && event.type === 'system' && event.data.sourceType === 'snapshot'))
})

await test('fx v2 native oracle and separate baseline reject lost evidence and unreviewed fields', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-fx-v2-oracle-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const directory = join(root, '.fx/sessions/v2/native')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'log.jsonl'), await readFile('fixtures/fx/v2/log.jsonl'))
  const inventory = await inventoryStore('fx', root)
  const scan = await sessions.scan({ providers: ['fx'], homeDir: root })
  const session = await sessions.read(scan.refs[0]!)
  inventory.assertRecords(session)
  const summary = nativeDriftSummary('fx', inventory.rows, session)
  await assertNativeBaseline('fx', summary, root, { stage: 'baseline', completed: [] })
  await assert.rejects(assertNativeBaseline('fx', { ...summary, fieldPaths: [...summary.fieldPaths, '$.future:string'] }, root, { stage: 'baseline', completed: [] }), NativeDriftError)
  await assert.rejects(assertNativeBaseline('fx', { ...summary, diagnosticCodes: ['PartialParse'] }, root, { stage: 'baseline', completed: [] }), /diagnostic drift/)
  assert.throws(() => inventory.assertRecords({ ...session, records: session.records.slice(1) }))
  assert.throws(() => inventory.assertRecords({ ...session, events: session.events.filter(event => event.type !== 'assistant_message') }))
})

await test('Qwen ACP workflow mode metadata is preserved and reviewed narrowly', async () => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/acp.json', 'utf8')) as DriftSummary
  const prefix = '["state",null,null,null,null,null,null,null]:'
  const paths = [
    '$.result.configOptions[]._meta:object',
    '$.result.configOptions[]._meta.qwen.workflowMode:object',
    '$.result.configOptions[]._meta.qwen.workflowMode.available:boolean',
    '$.result.configOptions[]._meta.qwen.workflowMode.effective:boolean',
    '$.result.configOptions[]._meta.qwen.workflowMode.reason:string',
  ]
  const observed = { ...baseline, fieldPaths: [...baseline.fieldPaths, ...paths], groupedFieldPaths: [...baseline.groupedFieldPaths!, ...paths.map(path => prefix + path)] }
  assertNoProducerDrift(observed, baseline)
  for (const path of paths) {
    assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, prefix + path.replace(/:[^:]+$/, ':null')] }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `"other":${path}`] }, baseline), NativeDriftError)
  }
  assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `${prefix}$.result.configOptions[]._meta.future:string`] }, baseline), NativeDriftError)
  const required = baseline.groupedFieldPaths!.find(path => !baseline.optionalGroupedFieldPaths?.includes(path))!
  assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: observed.groupedFieldPaths.filter(path => path !== required) }, baseline), NativeDriftError)
  const row = { jsonrpc: '2.0', id: 2, result: { sessionId: 'synthetic', configOptions: [{ id: 'workflow_mode', _meta: { 'qwen.workflowMode': { available: false, effective: false, reason: 'workflow_unavailable' } } }] } }
  const session = await sessions.parse('acp', { jsonl: `${JSON.stringify(row)}\n` })
  assert.deepEqual(session.records[0]?.native, row)
})

await test('October 30 Fx and Codex additions stay narrowly scoped', async () => {
  const fx = JSON.parse(await readFile('tools/producer-compat/baselines/fx-v2.json', 'utf8')) as DriftSummary
  // fx 0.0.17 reads runtime_context/tool_running as system evidence; neither stays unknown.
  assert.deepEqual(fx.unknown, {})
  const fxPath = '["runtime_context",null,"",null,null,null,null,null]:$.data.messages:array'
  const observedFx = { ...fx, groupedFieldPaths: [...fx.groupedFieldPaths!, fxPath] }
  assertNoProducerDrift(observedFx, fx)
  assert.throws(() => assertNoProducerDrift({ ...observedFx, groupedFieldPaths: [...observedFx.groupedFieldPaths, fxPath.replace(':array', ':string')] }, fx), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...observedFx, unknown: { runtime_context: 2 } }, fx), /unknown native/)

  const codex = JSON.parse(await readFile('tools/producer-compat/baselines/codex.json', 'utf8')) as DriftSummary & { reviewedPathVariants: DriftSummary[] }
  const latest = codex.reviewedPathVariants.at(-1)!
  const field = '$.payload.info.last_usage_includes_reasoning:boolean'
  const group = `"event_msg":${field}`
  const observedCodex = { ...codex, ...latest, fieldPaths: [...latest.fieldPaths, field], groupedFieldPaths: [...latest.groupedFieldPaths!, group] }
  assertCodexBaseline(observedCodex, codex)
  assert.throws(() => assertCodexBaseline({ ...observedCodex, groupedFieldPaths: [...observedCodex.groupedFieldPaths, group.replace(':boolean', ':string')] }, codex), NativeDriftError)
})

await test('Pi provider cost provenance and OAR native frames remain evidence, not inferred cost', async () => {
  for (const flag of [true, false, undefined]) {
    const cost = { input: 0.1, output: 0.2, total: 0.7, ...(flag === undefined ? {} : { totalFromProvider: flag }) }
    const usage = { input: 1, output: 2, cost }
    const piRow = { type: 'message', message: { role: 'assistant', content: 'answer', usage } }
    const pi = await sessions.parse('pi', { jsonl: JSON.stringify(piRow) })
    assert.deepEqual(pi.records[0]?.native, piRow)
    const piUsage = pi.events.find(event => event.type === 'usage')
    assert(piUsage?.type === 'usage')
    assert.deepEqual(piUsage.data.usage, usage)

    const oarRow = { kind: 'record', record: { kind: 'frame', body: { native: { message: { usage } }, events: [{ kind: 'usage', usage }] } } }
    const oar = await sessions.parse('oar', { jsonl: JSON.stringify(oarRow) })
    assert.deepEqual(oar.records[0]?.native, oarRow)
    const oarUsage = oar.events.find(event => event.type === 'usage')
    assert(oarUsage?.type === 'usage')
    assert.deepEqual(oarUsage.data.usage, usage)
    const nativeOnly = { kind: 'record', record: { kind: 'frame', body: { native: { message: { usage } }, events: [{ kind: 'text_delta', text: 'answer' }] } } }
    const oarNativeOnly = await sessions.parse('oar', { jsonl: JSON.stringify(nativeOnly) })
    assert.deepEqual(oarNativeOnly.records[0]?.native, nativeOnly)
    assert.equal(oarNativeOnly.events.some(event => event.type === 'usage'), false)
  }
})

await test('November 2 Pi and OAR drift accepts only reviewed field shapes', async (t) => {
  const cases = [
    { provider: 'pi', prefix: '["message","assistant",null,null,null,null,null,null]:', added: ['$.message.usage.cost.totalFromProvider:boolean'], removed: [] as string[] },
    { provider: 'oar', prefix: '["record",null,null,null,"frame",null,null,null]:', added: ['$.record.body.native.assistantMessageEvent.partial.usage.cost.totalFromProvider:boolean', '$.record.body.native.message.usage.cost.totalFromProvider:boolean', '$.record.body.native.messages[].usage.cost.totalFromProvider:boolean'], removed: ['$.record.body.native.message.content[].index:number'] },
  ]
  for (const { provider, prefix, added, removed } of cases) {
    await t.test(provider, async () => {
      const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${provider}.json`, 'utf8')) as DriftSummary
      const observed = { ...baseline, fieldPaths: [...baseline.fieldPaths.filter(path => !removed.includes(path)), ...added], groupedFieldPaths: [...baseline.groupedFieldPaths!.filter(path => !removed.map(item => prefix + item).includes(path)), ...added.map(path => prefix + path)] }
      assertNoProducerDrift(observed, baseline)
      assertNoProducerDrift(baseline, baseline)
      for (const path of added)
        assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, prefix + path.replace(':boolean', ':string')] }, baseline), NativeDriftError)
      assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `${prefix}$.unexpected:boolean`] }, baseline), NativeDriftError)
    })
  }
})

await test('November 3 Claude and OpenClaw native additions remain bounded', async () => {
  const claude = JSON.parse(await readFile('tools/producer-compat/baselines/claude-subagents.json', 'utf8')) as DriftSummary
  const cf = '$.pickedEffortModel:string'
  const cg = `null:${cf}`
  const c = { ...claude, fieldPaths: [...claude.fieldPaths, cf], groupedFieldPaths: [...claude.groupedFieldPaths!, cg] }
  assertNoProducerDrift(claude, claude)
  assertNoProducerDrift(c, claude)
  assert.throws(() => assertNoProducerDrift({ ...c, groupedFieldPaths: [...c.groupedFieldPaths, 'null:$.pickedEffortModel:number'] }, claude), NativeDriftError)
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/openclaw.json', 'utf8')) as DriftSummary
  const fields = ['$.decoded.message.__openclaw.modelPromptProjection.text:string', '$.decoded.message.__openclaw.modelPromptProjection.version:number', '$.decoded.message.__openclaw.modelPromptProjection:object', '$.decoded.message.usage.usageReport.state:string', '$.decoded.message.usage.usageReport:object', '$.row.message_role:null', '$.row.message_role:string', '$.row.navigation_custom_type:null', '$.row.navigation_custom_type:string', '$.row.navigation_display:number', '$.row.navigation_last_custom_type:null', '$.row.navigation_last_custom_type:string', '$.row.navigation_last_type:null', '$.row.navigation_last_type:string', '$.row.navigation_type:null', '$.row.navigation_type:string', '$.row.navigation_valid:number', '$.row_transcript_json:string', '$.row_transcript_updated_at:number']
  const groups = ['["state",null,null,null,null,null,"custom",null]:$.row.message_role:null', '["state",null,null,null,null,null,"custom",null]:$.row.navigation_custom_type:null', '["state",null,null,null,null,null,"custom",null]:$.row.navigation_custom_type:string', '["state",null,null,null,null,null,"custom",null]:$.row.navigation_display:number', '["state",null,null,null,null,null,"custom",null]:$.row.navigation_last_custom_type:null', '["state",null,null,null,null,null,"custom",null]:$.row.navigation_last_custom_type:string', '["state",null,null,null,null,null,"custom",null]:$.row.navigation_last_type:string', '["state",null,null,null,null,null,"custom",null]:$.row.navigation_type:string', '["state",null,null,null,null,null,"custom",null]:$.row.navigation_valid:number', '["state",null,null,null,null,null,"message",null]:$.decoded.message.__openclaw.modelPromptProjection.text:string', '["state",null,null,null,null,null,"message",null]:$.decoded.message.__openclaw.modelPromptProjection.version:number', '["state",null,null,null,null,null,"message",null]:$.decoded.message.__openclaw.modelPromptProjection:object', '["state",null,null,null,null,null,"message",null]:$.decoded.message.usage.usageReport.state:string', '["state",null,null,null,null,null,"message",null]:$.decoded.message.usage.usageReport:object', '["state",null,null,null,null,null,"message",null]:$.row.message_role:string', '["state",null,null,null,null,null,"message",null]:$.row.navigation_custom_type:null', '["state",null,null,null,null,null,"message",null]:$.row.navigation_display:number', '["state",null,null,null,null,null,"message",null]:$.row.navigation_last_custom_type:null', '["state",null,null,null,null,null,"message",null]:$.row.navigation_last_type:string', '["state",null,null,null,null,null,"message",null]:$.row.navigation_type:string', '["state",null,null,null,null,null,"message",null]:$.row.navigation_valid:number', '["state",null,null,null,null,null,"model_change",null]:$.row.message_role:null', '["state",null,null,null,null,null,"model_change",null]:$.row.navigation_custom_type:null', '["state",null,null,null,null,null,"model_change",null]:$.row.navigation_display:number', '["state",null,null,null,null,null,"model_change",null]:$.row.navigation_last_custom_type:null', '["state",null,null,null,null,null,"model_change",null]:$.row.navigation_last_type:null', '["state",null,null,null,null,null,"model_change",null]:$.row.navigation_type:null', '["state",null,null,null,null,null,"model_change",null]:$.row.navigation_valid:number', '["state",null,null,null,null,null,"session",null]:$.row.message_role:null', '["state",null,null,null,null,null,"session",null]:$.row.navigation_custom_type:null', '["state",null,null,null,null,null,"session",null]:$.row.navigation_display:number', '["state",null,null,null,null,null,"session",null]:$.row.navigation_last_custom_type:null', '["state",null,null,null,null,null,"session",null]:$.row.navigation_last_type:string', '["state",null,null,null,null,null,"session",null]:$.row.navigation_type:string', '["state",null,null,null,null,null,"session",null]:$.row.navigation_valid:number', '["state",null,null,null,null,null,"thinking_level_change",null]:$.row.message_role:null', '["state",null,null,null,null,null,"thinking_level_change",null]:$.row.navigation_custom_type:null', '["state",null,null,null,null,null,"thinking_level_change",null]:$.row.navigation_display:number', '["state",null,null,null,null,null,"thinking_level_change",null]:$.row.navigation_last_custom_type:null', '["state",null,null,null,null,null,"thinking_level_change",null]:$.row.navigation_last_type:null', '["state",null,null,null,null,null,"thinking_level_change",null]:$.row.navigation_type:null', '["state",null,null,null,null,null,"thinking_level_change",null]:$.row.navigation_valid:number', '["state",null,null,null,null,null,null,null]:$.row_transcript_json:string', '["state",null,null,null,null,null,null,null]:$.row_transcript_updated_at:number']
  const actual = { ...baseline, fieldPaths: [...baseline.fieldPaths, ...fields], groupedFieldPaths: [...baseline.groupedFieldPaths!, ...groups] }
  assertNoProducerDrift(baseline, baseline)
  assertNoProducerDrift(actual, baseline)
  assert.throws(() => assertNoProducerDrift({ ...actual, groupedFieldPaths: [...actual.groupedFieldPaths, '[\"state\",null,null,null,null,null,\"message\",null]:$.row.navigation_valid:string'] }, baseline), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...actual, groupedFieldPaths: [...actual.groupedFieldPaths, 'null:$.future:string'] }, baseline), NativeDriftError)
})

await test('Grok 1.0.77 uses the observed exact title fallback', () => {
  const plan = grokTitleRequests('1.0.77', 'FIRST')
  assert.equal(plan.length, 2)
  assert.equal(plan[1]!.toolChoice, 'auto')
  assert.equal(plan[1]!.sameBodyAsPrevious, true)
  assert.equal(grokTitleRequests('1.0.78', 'FIRST').length, 1)
})

await test('reviewed November provider metadata remains narrow', async () => {
  for (const provider of ['acp', 'copilot', 'deepseek', 'oar']) {
    const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${provider}.json`, 'utf8')) as DriftSummary
    assertNoProducerDrift(baseline, baseline)
    const withReviewed = { ...baseline, fieldPaths: [...baseline.fieldPaths, ...(baseline.optionalFieldPaths ?? [])], groupedFieldPaths: [...baseline.groupedFieldPaths!, ...(baseline.optionalGroupedFieldPaths ?? [])] }
    assertNoProducerDrift(withReviewed, baseline)
    assert.throws(() => assertNoProducerDrift({ ...withReviewed, groupedFieldPaths: [...withReviewed.groupedFieldPaths, '["future",null]:$.unreviewed:string'] }, baseline), /drift/)
  }
})

await test('Claude tool input timing drift is narrowly reviewed', async () => {
  for (const provider of ['claude', 'claude-subagents']) {
    const baseline = JSON.parse(await readFile(`tools/producer-compat/baselines/${provider}.json`, 'utf8')) as DriftSummary
    const actual = { ...baseline, fieldPaths: [...baseline.fieldPaths, '$.toolInputStreamMs:number'], groupedFieldPaths: [...baseline.groupedFieldPaths!, '"assistant":$.toolInputStreamMs:number'] }
    assertNoProducerDrift(baseline, baseline)
    assertNoProducerDrift(actual, baseline)
    assert.throws(() => assertNoProducerDrift({ ...actual, groupedFieldPaths: [...actual.groupedFieldPaths, '"assistant":$.toolInputStreamMs:string'] }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...actual, groupedFieldPaths: [...actual.groupedFieldPaths, '"user":$.toolInputStreamMs:number'] }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...actual, groupedFieldPaths: [...actual.groupedFieldPaths, '"assistant":$.futureField:number'] }, baseline), NativeDriftError)
  }
})

await test('November 9 ACP prompt-time notification retains unknown evidence within exact bounds', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-acp-prompt-time-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/acp.json', 'utf8')) as DriftSummary & { diagnosticCodes: string[] }
  const method = 'qwen/notify/session/last-user-prompt'
  const row = { jsonrpc: '2.0', method, params: { v: 1, sessionId: 'synthetic-acp', timestamp: '2026-11-09T13:59:40.389Z' } }
  const session = await sessions.parse('acp', { jsonl: JSON.stringify(row) })
  assert.deepEqual(session.records[0]?.native, row)
  assert.equal(session.id, row.params.sessionId)
  assert.equal(session.updatedAt, undefined, 'prompt time is not session activity time')
  assert.equal(session.events.length, 1)
  assert.equal(session.events[0]?.type, 'unknown')
  if (session.events[0]?.type === 'unknown')
    assert.deepEqual(session.events[0].data, { sourceType: method, payload: row })
  const native = nativeDriftSummary('acp', [row], session)
  const observed = { ...baseline, fieldPaths: [...baseline.fieldPaths, ...native.fieldPaths], groupedFieldPaths: [...baseline.groupedFieldPaths!, ...native.groupedFieldPaths!], unknown: native.unknown, diagnosticCodes: native.diagnosticCodes }
  await assertNativeBaseline('acp', observed, root, { stage: 'baseline', completed: [] })
  await assertNativeBaseline('acp', { ...baseline, unknown: {}, diagnosticCodes: [] }, root, { stage: 'baseline', completed: [] })
  assert.throws(() => assertNoProducerDrift({ ...observed, unknown: { [method]: 2 } }, baseline), /unknown native/)
  assert.throws(() => assertNoProducerDrift({ ...observed, unknown: { unexpected: 1 } }, baseline), /unknown native/)
  for (const path of native.groupedFieldPaths!) {
    assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, path.replace(/:[^:]+$/, ':boolean')] }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, path.replace(method, 'qwen/notify/session/unreviewed')] }, baseline), NativeDriftError)
  }
  await assert.rejects(assertNativeBaseline('acp', { ...observed, diagnosticCodes: [] }, root, { stage: 'baseline', completed: [] }), /diagnostic drift/)
  await assert.rejects(assertNativeBaseline('acp', { ...observed, diagnosticCodes: ['PartialParse', 'PartialParse'] }, root, { stage: 'baseline', completed: [] }), /diagnostic drift/)
})

await test('November 9 Kimi latest keeps lastTurnReason optional only as a state string', async () => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/kimi-latest.json', 'utf8')) as DriftSummary
  const field = '$.lastTurnReason:string'
  const grouped = `["state",null]:${field}`
  const observed = { ...baseline, fieldPaths: baseline.fieldPaths.filter(path => path !== field), groupedFieldPaths: baseline.groupedFieldPaths!.filter(path => path !== grouped) }
  assertNoProducerDrift(observed, baseline)
  assertNoProducerDrift(baseline, baseline)
  assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, '["state",null]:$.lastTurnReason:number'] }, baseline), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, '["turn.end",null]:$.lastTurnReason:string'] }, baseline), NativeDriftError)
  assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: observed.groupedFieldPaths.filter(path => path !== '["state",null]:$.createdAt:number') }, baseline), NativeDriftError)
  for (const lastTurnReason of ['completed', undefined]) {
    const state = { id: 'synthetic-kimi', agents: { main: { type: 'main' } }, createdAt: 1, ...(lastTurnReason === undefined ? {} : { lastTurnReason }) }
    const session = await sessions.parse('kimi', { jsonl: JSON.stringify(state) })
    assert.deepEqual(session.records[0]?.native, state)
    assert.equal(session.id, state.id)
    assert(session.events.some(event => event.type === 'system' && JSON.stringify(event.data.payload) === JSON.stringify(state)))
  }
})

await test('November 9 Hermes untitled state accepts null without permitting other drift', async (t) => {
  const baseline = JSON.parse(await readFile('tools/producer-compat/baselines/hermes.json', 'utf8')) as DriftSummary
  const prefix = '["state",null,null,null,null,null,null,null]:'
  const replace = (path: string) => path.replace(/\$\.(title|title_source):string$/, '$.$1:null')
  const observed = { ...baseline, fieldPaths: baseline.fieldPaths.map(replace), groupedFieldPaths: baseline.groupedFieldPaths!.map(replace) }
  assertNoProducerDrift(observed, baseline)
  assertNoProducerDrift(baseline, baseline)
  for (const key of ['title', 'title_source']) {
    assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `${prefix}$.${key}:number`] }, baseline), NativeDriftError)
    assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, `["user",null,null,null,null,null,null,null]:$.${key}:null`] }, baseline), NativeDriftError)
  }
  // Do not approve error-message fields from the failed RESUME capture as successful output.
  assert.throws(() => assertNoProducerDrift({ ...observed, groupedFieldPaths: [...observed.groupedFieldPaths, '["assistant",null,null,null,null,null,null,null]:$.display_kind:string'] }, baseline), NativeDriftError)
  const root = await mkdtemp(join(tmpdir(), 'huihua-hermes-untitled-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const path = join(root, 'state.db')
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path)
  try {
    db.exec(await readFile('fixtures/hermes/sessions.sql', 'utf8'))
    db.exec('ALTER TABLE sessions ADD COLUMN title_source TEXT; UPDATE sessions SET title = NULL')
  }
  finally {
    db.close()
  }
  const session = await sessions.parse('hermes', { path, format: 'hermes_sqlite', id: 'hermes-db' })
  assert.equal(session.title, undefined)
  assert.equal((session.records[0]?.native as Record<string, unknown>).title, null)
  assert.equal((session.records[0]?.native as Record<string, unknown>).title_source, null)
})

await test('November 9 producer failures retain stdout diagnostics and both output artifacts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-producer-error-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  const path = join(root, 'RESUME')
  await assert.rejects(runProducer(process.execPath, ['-e', 'process.stdout.write("Scenario FIRST-title mismatch"); process.exitCode = 2'], {}, root, path), /Producer exited 2: .*Scenario FIRST-title mismatch/)
  assert.equal(await readFile(`${path}.stdout`, 'utf8'), 'Scenario FIRST-title mismatch')
  assert.equal(await readFile(`${path}.stderr`, 'utf8'), '')
})

void test('Grok accepts either resume metadata order but rejects a repeated purpose', () => {
  const path = '/v1/chat/completions'
  const plan = ['summary', 'refresh'].map(bodyIncludes => ({ path, marker: 'resume', bodyIncludes }))
  const request = (purpose: string) => ({ path, method: 'POST', body: { stream: true, prompt: `resume ${purpose}` } })
  assertGrokRequests({ requests: [request('refresh'), request('summary')] }, plan)
  assert.throws(() => assertGrokRequests({ requests: [request('summary'), request('summary')] }, plan), /missing purpose/)
})

await test('native oracle handles absent ACP _meta, Grok turn_completed without modelUsage, and Hermes session summary usage', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'huihua-native-oracle-usage-'))
  t.after(async () => rm(root, { recursive: true, force: true }))

  const acpRoot = join(root, 'acp')
  const acpHome = join(acpRoot, 'home')
  await mkdir(acpHome, { recursive: true })
  const acpPath = join(acpRoot, 'session.acp.jsonl')
  await writeFile(acpPath, `${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'a-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } } })}\n`)
  const acpInv = await inventoryStore('acp', acpHome)
  acpInv.assertRecords(await sessions.parse('acp', { path: acpPath, format: 'jsonl' }))

  const grokHome = join(root, 'grok')
  const grokDir = join(grokHome, '.grok/sessions/g-1')
  await mkdir(grokDir, { recursive: true })
  await writeFile(join(grokDir, 'summary.json'), JSON.stringify({ info: { id: 'g-1', cwd: '/w' } }))
  await writeFile(join(grokDir, 'updates.jsonl'), `${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', timestamp: 1798592400, params: { sessionId: 'g-1', update: { sessionUpdate: 'turn_completed', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } } } })}\n`)
  const grokInv = await inventoryStore('grok', grokHome)
  const grokScan = await sessions.scan({ providers: ['grok'], homeDir: grokHome })
  grokInv.assertRecords(await sessions.read(grokScan.refs[0]!))

  const hermesHome = join(root, 'hermes')
  const hermesDir = join(hermesHome, '.hermes')
  await mkdir(hermesDir, { recursive: true })
  const hermesDb = join(hermesDir, 'state.db')
  await writeFile(hermesDb, await readFile('fixtures/hermes/sessions.db'))
  const hermesInv = await inventoryStore('hermes', hermesHome)
  hermesInv.assertRecords(await sessions.parse('hermes', { path: hermesDb, format: 'hermes_sqlite', id: 'hermes-db' }))
})

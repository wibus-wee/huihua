import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

import { sessions } from '../../src/index.ts'
import { assertFxCancellation, assertFxCompaction, assertFxToolJourney, auditNativeStore, inventoryStore } from './native.ts'
import type { CompatibilityProgress } from './report.ts'
import { assertSimulatorRequests, chatExchange, exchange, json, NativeDriftError, required, startSimulator } from './runtime.ts'

export function grokTitleRequests(version: string | undefined, prompt: string): Parameters<typeof assertSimulatorRequests>[1] {
  const title = { path: '/v1/responses', marker: prompt, bodyIncludes: 'generating the session title' }
  return [
    { ...title, toolChoice: { type: 'function', name: 'session_title' } },
    // Grok retries the title call with tool_choice auto when the function
    // variant fails; newer releases keep both requests. Reviewed in 1.0.62,
    // 1.0.67, 1.0.70, 1.0.77, and every release since 1.0.89.
    ...(['1.0.62', '1.0.67', '1.0.70', '1.0.77'].includes(version ?? '') || Number(version?.split('.')[2]) >= 89
      ? [{ ...title, toolChoice: 'auto', sameBodyAsPrevious: true }]
      : []),
  ]
}

// On resume the dashboard and title refresh race. Only these final two
// metadata calls may trade places; validate the entire ledger in either case.
export function assertGrokRequests(ledger: Record<string, unknown>, plan: Parameters<typeof assertSimulatorRequests>[1]): void {
  try {
    assertSimulatorRequests(ledger, plan)
  }
  catch {
    assertSimulatorRequests(ledger, [...plan.slice(0, -2), ...plan.slice(-2).reverse()])
  }
}

export function openCodeConfig(base: string) {
  // Override inherited catalog deprecation for this simulator-only model.
  return { model: 'anthropic/claude-sonnet-4-5', small_model: 'anthropic/claude-sonnet-4-5', provider: { anthropic: { models: { 'claude-sonnet-4-5': { name: 'Synthetic compatibility model', status: 'active', limit: { context: 200000, output: 1024 } } }, options: { baseURL: `${base}/v1`, apiKey: 'synthetic-test-key' } } }, permission: { '*': 'deny' }, share: 'disabled', autoupdate: false }
}

async function main(): Promise<void> {
  const provider = required('COMPAT_PROVIDER')
  assert(['pi', 'qwen', 'copilot', 'opencode', 'cline', 'deepseek', 'openclaw', 'fx', 'grok', 'droid', 'hermes'].includes(provider), 'unsupported live producer')
  const port = Number(process.env.SIMULATOR_PORT ?? 18889)
  assert(Number.isSafeInteger(port) && port > 1024 && port < 65535)
  const root = await mkdtemp(join(process.env.RUNNER_TEMP ?? tmpdir(), `huihua-live-${provider}-`))
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  await mkdir(home)
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: join(home, '.cache'), ANTHROPIC_API_KEY: 'synthetic-test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, PI_OFFLINE: '1', NO_COLOR: '1' }
  const base = `http://127.0.0.1:${port}`
  const control = `http://127.0.0.1:${port + 1}/_simulator`
  const bin = resolve(required('PRODUCER_BIN'))
  let args: string[] = []
  if (provider === 'pi') {
    const config = join(home, '.pi/agent')
    await mkdir(config, { recursive: true })
    await writeFile(join(config, 'models.json'), JSON.stringify({ providers: { synthetic: { baseUrl: base, api: 'anthropic-messages', apiKey: 'synthetic-test-key', models: [{ id: 'claude-sonnet-4-5', contextWindow: 200000, maxTokens: 1024 }] } } }))
    args = ['--print', '--mode', 'json', '--provider', 'synthetic', '--model', 'claude-sonnet-4-5', '--offline', '--no-tools', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-context-files']
  }
  if (provider === 'qwen') {
    const config = join(home, '.qwen')
    await mkdir(config)
    await writeFile(join(config, 'settings.json'), JSON.stringify({ $version: 4, modelProviders: { anthropic: [{ id: 'claude-sonnet-4-5', envKey: 'ANTHROPIC_API_KEY', baseUrl: base }] }, telemetry: { enabled: false }, general: { enableAutoUpdate: false } }))
    args = ['--bare', '--auth-type', 'anthropic', '--model', 'claude-sonnet-4-5', '--output-format', 'json', '--chat-recording', '--telemetry=false', '--approval-mode', 'plan']
  }
  if (provider === 'copilot') {
    Object.assign(env, { COPILOT_PROVIDER_TYPE: 'anthropic', COPILOT_PROVIDER_BASE_URL: base, COPILOT_PROVIDER_API_KEY: 'synthetic-test-key', COPILOT_MODEL: 'claude-sonnet-4-5', COPILOT_OFFLINE: 'true' })
    args = ['--disable-builtin-mcps', '--output-format', 'json']
  }
  if (provider === 'opencode') {
    const config = join(home, '.config/opencode')
    await mkdir(config, { recursive: true })
    await writeFile(join(config, 'opencode.json'), JSON.stringify(openCodeConfig(base)))
    Object.assign(env, { OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_LSP_DOWNLOAD: 'true', OPENCODE_PRINT_LOGS: '1' })
    args = ['run', '--pure', '--format', 'json', '--title', 'Synthetic Huihua compatibility']
  }
  if (provider === 'cline') {
    const config = join(home, '.cline/data/settings')
    await mkdir(config, { recursive: true })
    await writeFile(join(config, 'providers.json'), JSON.stringify({ version: 1, lastUsedProvider: 'anthropic', modes: {}, providers: { anthropic: { settings: { provider: 'anthropic', model: 'claude-sonnet-4-5', protocol: 'anthropic', client: 'anthropic', baseUrl: `${base}/v1`, apiKey: 'synthetic-test-key', maxTokens: 1024, contextWindow: 200000 }, updatedAt: new Date().toISOString(), tokenSource: 'manual' } } }))
    // The workspace is a fresh synthetic directory, never a user checkout; acknowledge trust so the isolated first-turn capture can run.
    Object.assign(env, { CLINE_TRUST_WORKSPACE: '1' })
    args = ['--json', '--provider', 'anthropic', '--model', 'claude-sonnet-4-5', '--auto-approve', 'false', '--retries', '1', '--timeout', '45']
  }
  if (provider === 'deepseek') {
    env.DSH_HOME = join(home, '.dsh')
    await mkdir(env.DSH_HOME)
    const patch = join(root, 'synthetic.yml')
    await writeFile(patch, `- id: agent-default-model\n  config:\n    provider: synthetic\n    model: claude-sonnet-4-5\n- id: llm-pi-ai\n  config:\n    providers:\n      synthetic:\n        api: anthropic-messages\n        baseURL: ${base}\n        apiKeyEnv: ANTHROPIC_API_KEY\n        models:\n          - id: claude-sonnet-4-5\n- id: session-title-llm\n  disabled: true\n`)
    args = ['--profile', 'headless', '--patch', patch, '--json']
  }
  if (provider === 'openclaw') {
    const config = join(home, '.openclaw')
    await mkdir(config)
    await writeFile(join(config, 'openclaw.json'), JSON.stringify({ agents: { defaults: { workspace, skipBootstrap: true, model: { primary: 'synthetic/claude-sonnet-4-5' } } }, models: { mode: 'replace', providers: { synthetic: { baseUrl: base, api: 'anthropic-messages', apiKey: 'synthetic-test-key', models: [{ id: 'claude-sonnet-4-5', name: 'Synthetic', reasoning: false, input: ['text'], contextWindow: 200000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }, tools: { profile: 'minimal' } }))
    args = ['agent', '--local', '--agent', 'main', '--session-id', '11111111-2222-4333-8444-555555555555', '--json', '--timeout', '45']
  }
  if (provider === 'fx') {
    const config = join(home, '.fx')
    await mkdir(config)
    await writeFile(join(config, 'settings.json'), JSON.stringify({ provider: 'synthetic', providers: { synthetic: { protocol: 'openai-chat-completions', base_url: `${base}/v1`, auth: { type: 'bearer', env: 'SYNTHETIC_API_KEY' }, model_metadata: { 'gpt-test': { context_window: 200000, max_output_tokens: 1024, supports_tool_use: true } } } }, models: { synthetic: 'gpt-test' }, permission_mode: 'ask' }))
    Object.assign(env, { SYNTHETIC_API_KEY: 'synthetic-test-key', FX_PROVIDER: 'synthetic', FX_MODEL: 'gpt-test' })
    args = ['ask', '--json', '--no-color']
    await writeFile(join(workspace, 'synthetic.txt'), 'HUIHUA_FX_TOOL_RESULT\n')
  }
  if (provider === 'grok') {
    const config = join(home, '.grok')
    await mkdir(config)
    await writeFile(join(config, 'config.toml'), `[cli]
auto_update = false
[telemetry]
otel_enabled = false
trace_upload = false
[model.synthetic]
model = "gpt-test"
api_backend = "chat_completions"
base_url = "${base}/v1"
env_key = "SYNTHETIC_API_KEY"
context_window = 200000
max_completion_tokens = 1024
max_retries = 0
supports_backend_search = false
`)
    Object.assign(env, { SYNTHETIC_API_KEY: 'synthetic-test-key', GROK_DISABLE_AUTOUPDATER: '1', GROK_XAI_API_BASE_URL: `${base}/v1`, GROK_MODELS_BASE_URL: `${base}/v1`, XAI_API_KEY: 'synthetic-test-key' })
    args = ['--model', 'synthetic', '--output-format', 'json', '--disable-web-search', '--max-turns', '1']
  }
  if (provider === 'droid') {
    const config = join(home, '.factory')
    await mkdir(config)
    await writeFile(join(config, 'settings.json'), JSON.stringify({ customModels: [{ model: 'gpt-test', displayName: 'Synthetic', baseUrl: `${base}/v1`, apiKey: 'synthetic-test-key', provider: 'generic-chat-completion-api', maxOutputTokens: 1024 }] }))
    env.FACTORY_HOME = config
    args = ['exec', '--output-format', 'json', '--model', 'custom:Synthetic-0', '--disable-builtin-skills']
  }
  if (provider === 'hermes') {
    Object.assign(env, { HERMES_HOME: join(home, '.hermes'), CUSTOM_BASE_URL: `${base}/v1`, CUSTOM_API_KEY: 'synthetic-test-key', OPENAI_BASE_URL: `${base}/v1`, OPENAI_API_KEY: 'synthetic-test-key' })
    await mkdir(env.HERMES_HOME!)
    // Both reviewed writers support this setting. Newer oneshot sessions skip titles
    // entirely; disable them on the old writer too instead of guessing request counts.
    await writeFile(join(env.HERMES_HOME!, 'config.yaml'), 'auxiliary:\n  title_generation:\n    enabled: false\n')
    args = ['--safe-mode', '--provider', 'custom', '--model', 'gpt-test']
  }
  const simulator = startSimulator(resolve(required('SIMULATOR_DIR')), port)
  const output = resolve(process.env.COMPAT_REPORT ?? `${provider}-compat-report.json`)
  const progress: CompatibilityProgress = { stage: 'simulator-startup', completed: [] }
  let resumeId: string | undefined
  try {
    await simulator.ready()
    const template = await simulator.template()
    await json(`${control}/reset`, {})
    // Cline --id explicitly discards the prompt and forces interactive mode in 3.0.70.
    // Certify first-turn storage, and expose the missing resume journey in the manifest.
    const turns = provider === 'cline' ? ['FIRST'] : ['FIRST', 'RESUME']
    const requestPlan: Parameters<typeof assertSimulatorRequests>[1] = []
    for (const [index, label] of turns.entries()) {
      progress.stage = index ? 'producer-resume' : 'producer'
      const prompt = `${provider === 'cline' ? 'Reply to ' : ''}HUIHUA_${provider.toUpperCase()}_${label}`
      const reply = `HUIHUA_${provider.toUpperCase()}_${index ? 'RESUMED' : 'REPLY'}`
      const response = exchange(label, prompt, { type: 'text', text: reply, citations: null }, 'end_turn', template)
      if (['copilot', 'openclaw'].includes(provider))
        standardAnthropic(response)
      const chat = ['fx', 'grok', 'droid', 'hermes'].includes(provider)
      // These metadata services deliberately fail in this text/resume journey.
      // Queue their observed requests too, so ignored failures cannot hide extra turns.
      if (provider === 'grok' && !index) {
        const title = 'generating the session title'
        const titles = grokTitleRequests(process.env.COMPAT_CLI_VERSION, prompt)
        requestPlan.push(...titles)
        await json(`${control}/enqueue`, { provider: 'openai', exchanges: titles.map((_, attempt) => metadataFailure(`${label}-title-${attempt}`, '/v1/responses', prompt, title)) })
      }
      requestPlan.push({ path: chat ? '/v1/chat/completions' : '/v1/messages', marker: prompt })
      if (provider === 'fx' && !index) {
        const base = { id: 'chatcmpl_fx_tool', object: 'chat.completion.chunk', created: 1, model: 'gpt-test' }
        await json(`${control}/enqueue`, { provider: 'openai', exchanges: [{ label: 'fx-tool', request: { method: 'POST', path: '/v1/chat/completions', bodyTextIncludes: [prompt] }, response: { kind: 'stream', steps: [
          { kind: 'event', event: { ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'huihua_fx_read', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'synthetic.txt' }) } }] }, finish_reason: null }] } },
          { kind: 'event', event: { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] } },
          { kind: 'event', event: '[DONE]' },
          { kind: 'close' },
        ] } }] })
        requestPlan.push({ path: '/v1/chat/completions', marker: 'HUIHUA_FX_TOOL_RESULT' })
      }
      await json(`${control}/enqueue`, { provider: chat ? 'openai' : 'anthropic', exchanges: [chat ? chatExchange(label, provider === 'fx' && !index ? 'HUIHUA_FX_TOOL_RESULT' : prompt, reply) : response] })
      if (provider === 'grok') {
        const summary = 'ultra-short dashboard line'
        requestPlan.push({ path: '/v1/chat/completions', marker: prompt, bodyIncludes: summary })
        await json(`${control}/enqueue`, { provider: 'openai', exchanges: [metadataFailure(`${label}-summary`, '/v1/chat/completions', prompt, index ? undefined : summary)] })
        if (index) {
          const refresh = 'Generate a session title for the conversation above'
          requestPlan.push({ path: '/v1/chat/completions', marker: prompt, bodyIncludes: refresh })
          await json(`${control}/enqueue`, { provider: 'openai', exchanges: [metadataFailure(`${label}-title-refresh`, '/v1/chat/completions', prompt, undefined)] })
        }
      }
      const continuation = !index || provider === 'openclaw' ? [] : ['deepseek', 'droid'].includes(provider) ? ['--session-id', resumeId!] : provider === 'fx' ? ['--resume', 'last'] : ['--continue']
      const promptArgs = ['qwen', 'copilot'].includes(provider) ? ['--prompt', prompt] : provider === 'openclaw' ? ['--message', prompt] : provider === 'grok' ? ['-p', prompt] : provider === 'hermes' ? ['-z', prompt] : [prompt]
      const stdout = await run(bin, [...args, ...continuation, ...promptArgs], env, workspace, join(root, label))
      assert(stdout.includes(reply), 'native producer did not return the scenario reply')
      if (!index && provider === 'droid') {
        const result = JSON.parse(stdout) as { session_id?: string }
        assert.equal(typeof result.session_id, 'string')
        resumeId = result.session_id
      }
      if (!index && provider === 'deepseek') {
        const session = stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as {
          type?: string
          sessionId?: string
        }).find(row => row.type === 'session')
        assert(session?.sessionId !== undefined && session.sessionId !== '', 'DeepSeek did not disclose the native session ID')
        resumeId = session.sessionId
      }
    }
    const ledger = await json(`${control}/requests`)
    await writeFile(join(root, 'ledger.json'), JSON.stringify(ledger, null, 2))
    progress.stage = 'producer-requests'
    if (provider === 'grok')
      assertGrokRequests(ledger, requestPlan)
    else
      assertSimulatorRequests(ledger, requestPlan)
    await simulator.assertExhausted()
    await auditNativeStore(provider, home, root, progress)
    if (provider === 'fx') {
      progress.stage = 'fx-cancellation'
      await runFxCancellation(bin, args, env, home, workspace, root, control, simulator)
      progress.completed.push('fx-cancellation')
      progress.stage = 'fx-compaction'
      await runFxCompaction(bin, env, home, workspace, root, control, simulator)
      progress.completed.push('fx-compaction')
    }
    progress.completed.push('scenario')
    progress.stage = 'passed'
  }
  catch (error) {
    progress.error = String(error)
    if (error instanceof NativeDriftError)
      progress.drift = error.drift
    process.exitCode = 1
  }
  finally {
    await simulator.stop(join(root, 'simulator.log'))
    await writeFile(output, JSON.stringify({ ...progress, artifacts: root }, null, 2))
    await writeFile(`${output}.progress.json`, JSON.stringify(progress, null, 2))
    console.log(JSON.stringify({ ...progress, artifacts: root }))
  }
}
async function runFxCancellation(binary: string, args: string[], env: NodeJS.ProcessEnv, home: string, workspace: string, root: string, control: string, simulator: ReturnType<typeof startSimulator>): Promise<void> {
  const cancelHome = join(root, 'cancel-home')
  await mkdir(join(cancelHome, '.fx'), { recursive: true })
  await writeFile(join(cancelHome, '.fx/settings.json'), await readFile(join(home, '.fx/settings.json')))
  await json(`${control}/reset`, {})
  const base = { id: 'chatcmpl_fx_cancel', object: 'chat.completion.chunk', created: 1, model: 'gpt-test' }
  await json(`${control}/enqueue`, { provider: 'openai', exchanges: [{ label: 'cancel', request: { method: 'POST', path: '/v1/chat/completions', bodyTextIncludes: ['HUIHUA_FX_CANCEL'] }, response: { kind: 'stream', steps: [
    { kind: 'event', event: { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'HUIHUA_FX_PARTIAL' }, finish_reason: null }] } },
    { kind: 'gate', name: 'fx-cancel' },
    { kind: 'event', event: { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } },
    { kind: 'event', event: '[DONE]' },
    { kind: 'close' },
  ] } }] })
  const child = spawn(binary, [...args, 'HUIHUA_FX_CANCEL'], { env: { ...env, HOME: cancelHome }, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', data => stdout += String(data))
  child.stderr.on('data', data => stderr += String(data))
  const exit = new Promise<{ code: number | null, signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 15000)
  try {
    await json(`${control}/wait-for-gate`, { name: 'fx-cancel' })
    assert(child.kill('SIGINT'), 'Fx cancellation signal was not delivered')
    const outcome = await exit
    assert(outcome.signal === 'SIGINT' || outcome.code === 130, `unexpected Fx cancellation exit: ${JSON.stringify(outcome)}`)
  }
  finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await exit
    }
    await writeFile(join(root, 'cancel.stdout'), stdout)
    await writeFile(join(root, 'cancel.stderr'), stderr)
  }
  const ledger = await json(`${control}/requests`)
  assertSimulatorRequests(ledger, [{ path: '/v1/chat/completions', marker: 'HUIHUA_FX_CANCEL' }])
  await simulator.assertExhausted()
  const inventory = await inventoryStore('fx', cancelHome)
  const scan = await sessions.scan({ providers: ['fx'], homeDir: cancelHome })
  assert.deepEqual(scan.failures, [])
  assert.deepEqual(scan.refs.map(ref => ref.id), [inventory.id])
  const ref = scan.refs[0]!
  const handle = await sessions.open(ref)
  for (const kind of ['read', 'snapshot', 'records', 'events']) {
    let session = kind === 'snapshot' ? await handle.snapshot() : await sessions.read(ref)
    if (kind === 'records') {
      const records = []
      for await (const record of handle.records()) records.push(record)
      session = { ...session, records }
    }
    if (kind === 'events') {
      const events = []
      for await (const event of handle.events()) events.push(event)
      session = { ...session, events }
    }
    inventory.assertRecords(session)
    assertFxCancellation(inventory.rows, session)
    await writeFile(join(root, `cancel-${kind}.json`), JSON.stringify(session, null, 2))
  }
}
async function runFxCompaction(binary: string, env: NodeJS.ProcessEnv, home: string, workspace: string, root: string, control: string, simulator: ReturnType<typeof startSimulator>): Promise<void> {
  await json(`${control}/reset`, {})
  await json(`${control}/enqueue`, { provider: 'openai', exchanges: [chatExchange('compact', 'HUIHUA_FX_FIRST', 'HUIHUA_FX_COMPACT_SUMMARY')] })
  // util-linux script supplies a real TTY for the official interactive /compact command.
  const quoted = `'${binary.replaceAll('\'', '\'\\\'\'')}'`
  const child = spawn('script', ['-q', '-c', `stty rows 40 cols 120; exec ${quoted} --resume last`, '/dev/null'], { env: { ...env, TERM: 'xterm-256color' }, cwd: workspace, stdio: ['pipe', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', data => output += String(data))
  child.stderr.on('data', data => output += String(data))
  const exit = new Promise<{ code: number | null, signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  try {
    for (let attempt = 0; !output.includes('session resumed'); attempt++) {
      assert(attempt < 100 && child.exitCode === null, 'Fx interactive resume did not become ready')
      await delay(100)
    }
    child.stdin.write('/compact\r')
    let found = false
    for (let attempt = 0; attempt < 150; attempt++) {
      const inventory = await inventoryStore('fx', home)
      found = inventory.rows.some(row => row.kind === 'compacted' || objectIsCheckpoint(row))
      if (found)
        break
      assert(child.exitCode === null, 'Fx exited before compaction was persisted')
      await delay(100)
    }
    assert(found, 'Fx did not persist compaction before the deadline')
    child.stdin.write('/quit\r')
    const result = await Promise.race([exit, delay(5000).then(() => {
      throw new Error('Fx did not exit after /quit')
    })])
    assert.equal(result.code, 0)
  }
  finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      await Promise.race([exit, delay(2000)])
    }
    await writeFile(join(root, 'compact-terminal.txt'), output)
  }
  const ledger = await json(`${control}/requests`)
  assertSimulatorRequests(ledger, [{ path: '/v1/chat/completions', marker: 'HUIHUA_FX_FIRST' }])
  await simulator.assertExhausted()
  const inventory = await inventoryStore('fx', home)
  const scan = await sessions.scan({ providers: ['fx'], homeDir: home })
  assert.deepEqual(scan.failures, [])
  assert.deepEqual(scan.refs.map(ref => ref.id), [inventory.id])
  const ref = scan.refs[0]!
  const handle = await sessions.open(ref)
  for (const kind of ['read', 'snapshot', 'records', 'events']) {
    let session = kind === 'snapshot' ? await handle.snapshot() : await sessions.read(ref)
    if (kind === 'records') {
      const records = []
      for await (const record of handle.records()) records.push(record)
      session = { ...session, records }
    }
    if (kind === 'events') {
      const events = []
      for await (const event of handle.events()) events.push(event)
      session = { ...session, events }
    }
    inventory.assertRecords(session)
    assertFxToolJourney(session)
    assertFxCompaction(inventory.rows, session)
    await writeFile(join(root, `compact-${kind}.json`), JSON.stringify(session, null, 2))
  }
}
function objectIsCheckpoint(row: Record<string, unknown>): boolean {
  return row.event !== null && typeof row.event === 'object' && 'context_checkpoint' in row.event
}
function metadataFailure(label: string, path: string, marker: string, purpose: string | undefined) {
  return { label, request: { method: 'POST', path, bodyTextIncludes: purpose === undefined ? [marker] : [marker, purpose] }, response: { kind: 'json', status: 400, body: { error: { type: 'invalid_request_error', message: 'Synthetic metadata service unavailable' } } } }
}
function standardAnthropic(response: ReturnType<typeof exchange>): void {
  // The template is the beta profile;
  // These clients deliberately use standard Messages.
  for (const step of response.response.steps) {
    const event = 'event' in step ? step.event as Record<string, unknown> : undefined
    if (event?.type === 'message_start') {
      const message = event.message as Record<string, unknown>
      delete message.context_management
      const usage = message.usage as Record<string, unknown>
      for (const key of ['fallback_credit', 'iterations'])
        delete usage[key]
    }
    if (event?.type === 'message_delta') {
      delete event.context_management
      const usage = event.usage as Record<string, unknown>
      for (const key of ['fallback_credit', 'iterations'])
        delete usage[key]
    }
  }
}
export async function run(binary: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.on('data', (data) => {
      stdout += String(data)
    })
    child.stderr.on('data', (data) => {
      stderr += String(data)
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, 90000)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      void Promise.all([writeFile(`${path}.stdout`, stdout), writeFile(`${path}.stderr`, stderr)]).then(() => {
        if (code === 0 && !timedOut)
          resolve(stdout)
        else
          reject(new Error(timedOut ? 'Producer timed out' : `Producer exited ${code}: stderr=${stderr.slice(-2000)} stdout=${stdout.slice(-2000)}`))
      }, reject)
    })
  })
}
if (import.meta.main)
  await main()

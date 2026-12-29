import type { SessionEvent, Timestamp } from '../contracts/event.ts'
import type { Session } from '../contracts/session.ts'

/** Explicit per-tool event counts; calls and results are never paired by ID. */
export interface SessionToolMetrics {
  readonly toolName: string
  readonly calls: number
  readonly results: number
  readonly resultErrors: number
}

/** Event timestamps reduced to the earliest and latest parseable instants. */
export interface SessionMetricsTime {
  readonly earliest?: Timestamp
  readonly latest?: Timestamp
  readonly durationMs?: number
  readonly timestamped: number
  readonly undated: number
}

/**
 * Count-based session projection from normalized events only. It never merges
 * blocks, pairs call/result IDs, infers active time or borrows native payloads.
 */
export interface SessionMetrics {
  readonly events: number
  readonly userMessages: number
  readonly assistantMessages: number
  readonly reasoning: number
  readonly toolCalls: number
  readonly toolResults: number
  readonly toolResultErrors: number
  readonly unattributedToolResults: number
  readonly fileChanges: number
  readonly subagents: number
  readonly commands: number
  readonly permissionRequests: number
  readonly errors: number
  readonly systems: number
  readonly unknowns: number
  readonly usageEvents: number
  readonly observedUsageEvents: number
  readonly models: readonly string[]
  readonly tools: readonly SessionToolMetrics[]
  readonly time: SessionMetricsTime
}

export interface SessionMetricsAccumulator {
  add: (event: SessionEvent) => void
  result: () => SessionMetrics
}

function instantOf(timestamp: Timestamp | undefined): number | undefined {
  if (timestamp === undefined)
    return undefined
  if (timestamp.format === 'unix_millis')
    return Number.isFinite(timestamp.value) ? timestamp.value : undefined
  const parsed = Date.parse(timestamp.value)
  return Number.isNaN(parsed) ? undefined : parsed
}

/** Incremental counters for consumers that list sessions without retaining events. */
export function createSessionMetrics(): SessionMetricsAccumulator {
  let events = 0
  let userMessages = 0
  let assistantMessages = 0
  let reasoning = 0
  let toolCalls = 0
  let toolResults = 0
  let toolResultErrors = 0
  let unattributedToolResults = 0
  let fileChanges = 0
  let subagents = 0
  let commands = 0
  let permissionRequests = 0
  let errors = 0
  let systems = 0
  let unknowns = 0
  let usageEvents = 0
  let observedUsageEvents = 0
  let timestamped = 0
  let undated = 0
  let earliest: Timestamp | undefined
  let latest: Timestamp | undefined
  let earliestMillis: number | undefined
  let latestMillis: number | undefined
  const models = new Set<string>()
  const tools = new Map<string, { calls: number, results: number, resultErrors: number }>()

  function tool(name: string) {
    let entry = tools.get(name)
    if (entry === undefined) {
      entry = { calls: 0, results: 0, resultErrors: 0 }
      tools.set(name, entry)
    }
    return entry
  }

  function add(event: SessionEvent): void {
    events += 1
    const at = instantOf(event.timestamp)
    if (at === undefined) {
      undated += 1
    }
    else {
      timestamped += 1
      if (earliestMillis === undefined || at < earliestMillis) {
        earliestMillis = at
        earliest = event.timestamp
      }
      if (latestMillis === undefined || at > latestMillis) {
        latestMillis = at
        latest = event.timestamp
      }
    }
    switch (event.type) {
      case 'user_message':
        userMessages += 1
        break
      case 'assistant_message':
        assistantMessages += 1
        if (typeof event.data.model === 'string' && event.data.model !== '')
          models.add(event.data.model)
        break
      case 'reasoning':
        reasoning += 1
        break
      case 'tool_call':
        toolCalls += 1
        if (typeof event.data.toolName === 'string' && event.data.toolName !== '')
          tool(event.data.toolName).calls += 1
        break
      case 'tool_result': {
        toolResults += 1
        const name = event.data.toolName
        if (typeof name === 'string' && name !== '') {
          const entry = tool(name)
          entry.results += 1
          if (event.data.isError) {
            toolResultErrors += 1
            entry.resultErrors += 1
          }
        }
        else {
          unattributedToolResults += 1
          if (event.data.isError)
            toolResultErrors += 1
        }
        break
      }
      case 'file_change':
        fileChanges += 1
        break
      case 'subagent':
        subagents += 1
        break
      case 'command':
        commands += 1
        break
      case 'permission_request':
        permissionRequests += 1
        break
      case 'error':
        errors += 1
        break
      case 'system':
        systems += 1
        break
      case 'unknown':
        unknowns += 1
        break
      case 'usage':
        usageEvents += 1
        if (event.data.observation !== undefined)
          observedUsageEvents += 1
        break
      default:
        unknowns += 1
        break
    }
  }

  function result(): SessionMetrics {
    return {
      events,
      userMessages,
      assistantMessages,
      reasoning,
      toolCalls,
      toolResults,
      toolResultErrors,
      unattributedToolResults,
      fileChanges,
      subagents,
      commands,
      permissionRequests,
      errors,
      systems,
      unknowns,
      usageEvents,
      observedUsageEvents,
      models: [...models].sort(),
      tools: [...tools]
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([toolName, entry]) => ({ toolName, calls: entry.calls, results: entry.results, resultErrors: entry.resultErrors })),
      time: {
        ...(earliest === undefined ? {} : { earliest }),
        ...(latest === undefined ? {} : { latest }),
        ...(earliestMillis === undefined || latestMillis === undefined ? {} : { durationMs: latestMillis - earliestMillis }),
        timestamped,
        undated,
      },
    }
  }

  return { add, result }
}

export function sessionMetricsOf(session: Pick<Session, 'events'>): SessionMetrics {
  const metrics = createSessionMetrics()
  for (const event of session.events)
    metrics.add(event)
  return metrics.result()
}

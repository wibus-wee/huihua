import type { Diagnostic, SessionEvent, SessionFrame, SessionRef } from 'huihua/browser'

/** One rendered timeline row: a single event, or a tool call paired with its result. */
export interface TimelineRow {
  readonly key: string
  readonly event: SessionEvent
  readonly result?: SessionEvent
}

export interface SessionView {
  readonly ref: SessionRef
  readonly readMode: 'incremental' | 'buffered'
  readonly done: boolean
  readonly rows: readonly TimelineRow[]
  readonly diagnostics: readonly Diagnostic[]
  /** diagnostics grouped by code, for the collapsed footer bar */
  readonly diagnosticCounts: ReadonlyMap<string, number>
  /** Late-arriving metadata patches, merged as they stream in. */
  readonly title: string | undefined
  readonly workspace: SessionRef['workspace']
  readonly usageCount: number
  readonly openError: string | undefined
}

export interface SessionViewAccumulator {
  readonly view: SessionView
  applyFrames: (view: SessionView, frames: readonly SessionFrame[]) => SessionView
}

function decrementIndicesAfter(indexById: Map<string, number>, removedIndex: number): void {
  for (const [id, index] of indexById) {
    if (index > removedIndex)
      indexById.set(id, index - 1)
  }
}

/**
 * Incrementally ingests SessionFrame batches into per-session backing arrays and index maps
 * in O(batch.length) time, preserving exact TimelineRow object identity for unchanged rows.
 */
export function createSessionViewAccumulator(ref: SessionRef): SessionViewAccumulator {
  const rows: TimelineRow[] = []
  const diagnostics: Diagnostic[] = []
  const diagnosticCounts = new Map<string, number>()
  const callIndexById = new Map<string, number>()
  const unpairedResultIndexById = new Map<string, number>()

  const initialView: SessionView = {
    ref,
    readMode: 'incremental',
    done: false,
    rows,
    diagnostics,
    diagnosticCounts,
    title: ref.title,
    workspace: ref.workspace,
    usageCount: 0,
    openError: undefined,
  }

  function applyEvent(event: SessionEvent): void {
    if (event.type === 'tool_call' && event.data.callId !== undefined) {
      const callId = event.data.callId
      const unpairedIndex = unpairedResultIndexById.get(callId)
      if (unpairedIndex !== undefined) {
        const unpairedRow = rows[unpairedIndex]
        unpairedResultIndexById.delete(callId)
        if (unpairedRow !== undefined) {
          rows.splice(unpairedIndex, 1)
          decrementIndicesAfter(callIndexById, unpairedIndex)
          decrementIndicesAfter(unpairedResultIndexById, unpairedIndex)
          rows.push({ key: `e${event.sequence}`, event, result: unpairedRow.event })
          callIndexById.set(callId, rows.length - 1)
          return
        }
      }
      rows.push({ key: `e${event.sequence}`, event })
      callIndexById.set(callId, rows.length - 1)
      return
    }

    if (event.type === 'tool_result' && event.data.callId !== undefined) {
      const callId = event.data.callId
      const callIndex = callIndexById.get(callId)
      if (callIndex !== undefined) {
        const existing = rows[callIndex]
        if (existing !== undefined) {
          rows[callIndex] = { key: existing.key, event: existing.event, result: event }
          return
        }
      }
      rows.push({ key: `e${event.sequence}`, event })
      unpairedResultIndexById.set(callId, rows.length - 1)
      return
    }

    rows.push({ key: `e${event.sequence}`, event })
  }

  function applyFrames(view: SessionView, frames: readonly SessionFrame[]): SessionView {
    if (frames.length === 0)
      return view
    let title = view.title
    let workspace = view.workspace
    let usageCount = view.usageCount
    for (const frame of frames) {
      if (frame.type === 'event') {
        applyEvent(frame.event)
        if (frame.event.type === 'usage')
          usageCount += 1
      }
      else if (frame.type === 'diagnostic') {
        diagnostics.push(frame.diagnostic)
        diagnosticCounts.set(frame.diagnostic.code, (diagnosticCounts.get(frame.diagnostic.code) ?? 0) + 1)
      }
      else if (frame.type === 'metadata') {
        if (frame.patch.title !== undefined)
          title = frame.patch.title
        if (frame.patch.workspace !== undefined)
          workspace = frame.patch.workspace
      }
      // record frames stay worker-side; the inspector fetches them on demand.
    }
    return { ...view, rows, diagnostics, diagnosticCounts, title, workspace, usageCount }
  }

  return {
    view: initialView,
    applyFrames,
  }
}

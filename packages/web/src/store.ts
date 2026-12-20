import * as Comlink from 'comlink'
import type { ScanEvent, ScanFailure, SessionFrame, SessionRef } from 'huihua/browser'
import { millisOf } from 'huihua/browser'
import { create } from 'zustand'

import type { HuihuaWorkerApi, MountSummary, RawRecordEnvelope } from './huihua.worker.ts'
import type { SessionView, SessionViewAccumulator, TimelineRow } from './session-view.ts'
import { createSessionViewAccumulator } from './session-view.ts'

export type { TimelineRow }

interface MountedFile {
  readonly path: string
  readonly size: number
}

interface ViewerState {
  readonly mount: MountSummary | undefined
  readonly mountedFiles: readonly MountedFile[]
  readonly walWarnings: readonly string[]
  readonly scanning: boolean
  readonly scanDone: boolean
  readonly refs: readonly { ref: SessionRef, displayPath: string }[]
  readonly failures: readonly ScanFailure[]
  readonly view: SessionView | undefined
  readonly inspectorSequence: number | undefined
  readonly inspectorRecord: RawRecordEnvelope | undefined
  readonly inspectorTrigger: HTMLElement | undefined
  readonly status: string | undefined
  readonly error: string | undefined

  setStatus: (status: string | undefined) => void
  setError: (error: string | undefined) => void
  mountEntries: (entries: readonly { path: string, blob: Blob }[]) => Promise<void>
  reset: () => Promise<void>
  selectSession: (ref: SessionRef) => Promise<void>
  inspectEvent: (sequence: number, trigger?: HTMLElement) => void
  closeInspector: () => void
  exportSession: () => Promise<void>
}

const worker = Comlink.wrap<HuihuaWorkerApi>(
  new Worker(new URL('./huihua.worker.ts', import.meta.url), { type: 'module' }),
)

/**
 * Only refs that resolve to a SQLite session store get a -wal warning. IDE-internal
 * databases (memories/goals/thread_history) are not session stores and never warned.
 */
function walWarningsFor(refs: readonly { ref: SessionRef, displayPath: string }[], mountedPaths: ReadonlySet<string>): string[] {
  const warnings: string[] = []
  for (const { ref, displayPath } of refs) {
    if (!/sqlite|vscdb/i.test(ref.source.format))
      continue
    if (!mountedPaths.has(`${displayPath}-wal`))
      warnings.push(displayPath)
  }
  return warnings
}

export const useViewer = create<ViewerState>()((set, get) => {
  let activeAccumulator: SessionViewAccumulator | undefined

  return {
    mount: undefined,
    mountedFiles: [],
    walWarnings: [],
    scanning: false,
    scanDone: false,
    refs: [],
    failures: [],
    view: undefined,
    inspectorSequence: undefined,
    inspectorRecord: undefined,
    inspectorTrigger: undefined,
    status: undefined,
    error: undefined,

    setStatus: status => set({ status }),
    setError: error => set({ error }),

    async mountEntries(entries) {
      if (entries.length === 0)
        return
      set({ status: `Mounting ${entries.length} files…`, error: undefined })
      try {
        const summary = await worker.mount(entries.map(entry => ({ path: entry.path, blob: entry.blob })))
        const mountedPaths = new Set(entries.map(entry => entry.path))
        activeAccumulator = undefined
        set({
          mount: summary,
          mountedFiles: entries.map(entry => ({ path: entry.path, size: entry.blob.size })),
          walWarnings: [],
          refs: [],
          failures: [],
          view: undefined,
          inspectorSequence: undefined,
          inspectorRecord: undefined,
          inspectorTrigger: undefined,
          scanDone: false,
          scanning: true,
          status: `Scanning ${summary.files} files (${(summary.bytes / 1024 / 1024).toFixed(1)} MiB)…`,
        })
        await worker.scan(Comlink.proxy((event: ScanEvent) => {
          set((state) => {
            if (event.type === 'ref') {
              const displayPath = event.ref.source.path
              const existing = state.refs.findIndex(item => item.ref.id === event.ref.id && item.ref.provider === event.ref.provider)
              const next = [...state.refs]
              const item = { ref: event.ref, displayPath }
              if (existing >= 0)
                next[existing] = item
              else
                next.push(item)
              return { refs: next }
            }
            return { failures: [...state.failures, event.failure] }
          })
        }))
        set(state => ({
          scanning: false,
          scanDone: true,
          walWarnings: walWarningsFor(state.refs, mountedPaths),
          status: `Found ${state.refs.length} sessions${state.failures.length > 0 ? `, ${state.failures.length} scan failures` : ''}`,
          refs: [...state.refs].sort((a, b) =>
            (millisOf(b.ref.updatedAt) ?? millisOf(b.ref.createdAt) ?? 0)
            - (millisOf(a.ref.updatedAt) ?? millisOf(a.ref.createdAt) ?? 0)),
        }))
      }
      catch (error) {
        set({ scanning: false, error: error instanceof Error ? error.message : String(error), status: undefined })
      }
    },

    async reset() {
      await worker.dispose()
      activeAccumulator = undefined
      set({
        mount: undefined,
        mountedFiles: [],
        walWarnings: [],
        scanning: false,
        scanDone: false,
        refs: [],
        failures: [],
        view: undefined,
        inspectorSequence: undefined,
        inspectorRecord: undefined,
        inspectorTrigger: undefined,
        status: undefined,
        error: undefined,
      })
    },

    async selectSession(ref) {
      const accumulator = createSessionViewAccumulator(ref)
      activeAccumulator = accumulator
      set({
        view: accumulator.view,
        inspectorSequence: undefined,
        inspectorRecord: undefined,
        inspectorTrigger: undefined,
        status: `Opening ${ref.id}…`,
      })
      try {
        const opened = await worker.open(ref)
        set(state => state.view === undefined || state.view.ref !== ref || activeAccumulator !== accumulator
          ? state
          : {
              view: { ...state.view, readMode: opened.readMode },
              status: `Reading ${ref.id}…`,
            })
        await worker.read(Comlink.proxy((frames: readonly SessionFrame[]) => {
          set(state => state.view === undefined || state.view.ref !== ref || activeAccumulator !== accumulator
            ? state
            : {
                view: accumulator.applyFrames(state.view, frames),
              })
        }))
        set(state => state.view === undefined || state.view.ref !== ref || activeAccumulator !== accumulator
          ? state
          : {
              view: { ...state.view, done: true },
              status: undefined,
            })
      }
      catch (error) {
        set(state => ({
          view: state.view === undefined || state.view.ref !== ref || activeAccumulator !== accumulator
            ? state.view
            : { ...state.view, done: true, openError: error instanceof Error ? error.message : String(error) },
          status: undefined,
        }))
      }
    },

    inspectEvent(sequence, trigger) {
      set({ inspectorSequence: sequence, inspectorRecord: undefined, inspectorTrigger: trigger })
      const { view } = get()
      const row = view?.rows.find(item => item.event.sequence === sequence)
      if (view === undefined || row === undefined)
        return
      worker.recordAt(view.ref, row.event.record)
        .then((record) => {
          set(state => state.inspectorSequence === sequence ? { inspectorRecord: record } : state)
        })
        .catch(() => {
          set(state => state.inspectorSequence === sequence ? { inspectorRecord: undefined } : state)
        })
    },

    closeInspector() {
      set({ inspectorSequence: undefined, inspectorRecord: undefined, inspectorTrigger: undefined })
    },

    async exportSession() {
      const { view } = get()
      if (view === undefined)
        return
      const json = await worker.snapshot(view.ref)
      const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${view.ref.provider}-${view.ref.id}.session.json`
      anchor.click()
      URL.revokeObjectURL(url)
    },
  }
})

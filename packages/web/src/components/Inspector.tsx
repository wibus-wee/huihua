import { useCallback, useEffect } from 'react'

import { useViewer } from '../store.ts'

export function Inspector() {
  const view = useViewer(state => state.view)
  const sequence = useViewer(state => state.inspectorSequence)
  const record = useViewer(state => state.inspectorRecord)
  const inspectorTrigger = useViewer(state => state.inspectorTrigger)
  const closeInspector = useViewer(state => state.closeInspector)

  const row = view?.rows.find(item => item.event.sequence === sequence)
  const isOpen = view !== undefined && row !== undefined

  const handleClose = useCallback(() => {
    const target = (inspectorTrigger?.isConnected === true ? inspectorTrigger : null)
      ?? (sequence !== undefined
        ? document.querySelector<HTMLElement>(`[data-inspect-sequence="${sequence}"]`)
        : null)
      ?? document.querySelector<HTMLElement>('.timeline')
    closeInspector()
    target?.focus()
  }, [closeInspector, inspectorTrigger, sequence])

  useEffect(() => {
    if (!isOpen)
      return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        handleClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleClose, isOpen])

  if (!isOpen)
    return null

  return (
    <aside className="inspector" aria-label="Event inspector">
      <div className="inspector-head">
        <span>
          Event #
          {row.event.sequence}
        </span>
        <button type="button" aria-label="Close inspector" onClick={handleClose}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <div className="inspector-body">
        <h4>Event</h4>
        <pre className="json">{JSON.stringify(row.event, null, 2)}</pre>
        {row.result !== undefined && (
          <>
            <h4>Paired result</h4>
            <pre className="json">{JSON.stringify(row.result, null, 2)}</pre>
          </>
        )}
        <h4>Raw record</h4>
        {record === undefined
          ? <p className="dim">Loading…</p>
          : (
              <>
                <p className="dim">{record.displayPath}</p>
                <pre className="json">
                  {record.record.text ?? JSON.stringify(record.record.native, null, 2)}
                </pre>
              </>
            )}
      </div>
    </aside>
  )
}

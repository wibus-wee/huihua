import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { it } from 'node:test'

async function webFile(relativePath: string): Promise<string> {
  return readFile(resolve('packages/web/src', relativePath), 'utf8')
}

void it('CollapsibleCard renders a native disclosure button linked by aria-expanded and aria-controls', async () => {
  const source = await webFile('components/CollapsibleCard.tsx')
  assert.match(source, /<button\s+type="button"\s+className="card-head"/)
  assert.match(source, /aria-expanded=\{open\}/)
  assert.match(source, /aria-controls=\{bodyId\}/)
  assert.match(source, /<span className="chevron" aria-hidden="true">/)
  assert.match(source, /id=\{bodyId\}/)
})

void it('Timeline uses CollapsibleCard, non-nested TimelineRowItem, and accessible diagnostics toggle', async () => {
  const source = await webFile('components/Timeline.tsx')

  // No clickable div.card-head or clickable div.row elements remain.
  assert.doesNotMatch(source, /<div[^>]*className="card-head"[^>]*onClick=/)
  assert.doesNotMatch(source, /<div[^>]*className=\{`row[^`]*`\}[^>]*onClick=/)

  // ToolCallCard + 8 collapsible EventCard branches all use CollapsibleCard.
  const collapsibleUsages = source.match(/<CollapsibleCard\b/g) ?? []
  assert.equal(collapsibleUsages.length, 9)

  // Non-nested TimelineRowItem exposes a sibling native button inspect action.
  assert.match(source, /function TimelineRowItem\b/)
  assert.match(source, /className="row-inspect"/)
  assert.match(source, /aria-current=\{selected \? 'true' : undefined\}/)
  assert.match(source, /aria-label=\{`Inspect event #\$\{row\.event\.sequence\}/)

  // Virtualized scroll container supports programmatic fallback focus.
  assert.match(source, /className="timeline"\s+tabIndex=\{-1\}/)

  // Diagnostics toggle exposes aria-expanded, aria-controls, and hidden chevron.
  assert.match(source, /className="diag-toggle"[\s\S]*?aria-expanded=\{diagOpen\}[\s\S]*?aria-controls=\{diagListId\}/)
  assert.match(source, /<span className="chevron" aria-hidden="true">\{diagOpen \? '▾' : '▸'\}<\/span>/)
  assert.match(source, /<div id=\{diagListId\} className="diag-list">/)
})

void it('SessionList exposes aria-current on active sessions and keyboard-accessible scan failure details', async () => {
  const source = await webFile('components/SessionList.tsx')
  assert.match(source, /className=\{`session-item \$\{selected \? 'selected' : ''\}`\}[\s\S]*?aria-current=\{selected \? 'true' : undefined\}/)
  assert.doesNotMatch(source, /<div[^>]*className="failure-item"/)
  assert.match(source, /<details[^>]*className="failure-item">/)
  assert.match(source, /<summary className="failure-summary">/)
  assert.match(source, /className="failure-message">\{failure\.message\}/)
})

void it('Inspector labels landmark and close button, handles Escape, and restores focus with timeline fallback', async () => {
  const source = await webFile('components/Inspector.tsx')
  assert.match(source, /<aside className="inspector" aria-label="Event inspector">/)
  assert.match(source, /<button type="button" aria-label="Close inspector" onClick=\{handleClose\}>/)
  assert.match(source, /<span aria-hidden="true">×<\/span>/)
  assert.match(source, /event\.key === 'Escape'/)
  assert.match(source, /querySelector<HTMLElement>\('\.timeline'\)/)
})

void it('app.css resets button.card-head and defines visible :focus-visible outlines', async () => {
  const css = await webFile('app.css')
  assert.match(css, /button\.card-head\s*\{/)
  assert.match(css, /:focus-visible\s*\{[\s\S]*?outline:\s*2px solid var\(--accent\)/)
})

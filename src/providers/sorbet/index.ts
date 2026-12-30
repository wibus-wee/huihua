import { brotliChunks } from '#brotli'
import { Buffer } from '#bytes'
import { fs } from '#fs'
import { homedir } from '#os'
import { basename, dirname, join } from '#path'

import { SessionError } from '../../contracts/diagnostic.ts'
import type { ReadOptions, ScanEvent, ScanOptions } from '../../contracts/provider.ts'
import type { Session, SessionFrame, SessionRef } from '../../contracts/session.ts'
import { chatMessageEvents, Ingestion, openFrom } from '../../shared/ingestion.ts'
import { jsonLines } from '../../shared/jsonl.ts'
import { exists, files, isDirectory, positiveLimit } from '../../shared/paths.ts'
import { scanSource } from '../../shared/scan.ts'
import type { Row } from '../../shared/sqlite.ts'
import { binarySafe, decodeValue, SqliteReader } from '../../shared/sqlite.ts'
import { object, optional, parseNative, string, timestamp } from '../../shared/value.ts'

const RECORDS_V2 = 'sorbet_unit_records_v2'
const RECORDS_V1 = 'sorbet_unit_records_v1'
const SESSIONS_TABLE = 'sorbet_sessions_v1'
const KV_TABLE = 'sorbet_unit_kv_v1'
const PRUNED_DIRS = new Set(['artifacts', 'session-files', 'unit-trash'])
const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024

const SYSTEM_FACT_KINDS = new Set([
  'unit.created',
  'unit.epoch.started',
  'unit.epoch.closed',
  'unit.record.written',
  'session.created',
  'session.metadata.changed',
  'session.closing',
  'session.closed',
  'session.forked',
  'session.behavior.changed',
  'run.started',
  'run.completed',
  'run.cancelled',
  'run.cancel.requested',
  'run.yield.decided',
  'run.resumed',
  'run.parked',
  'run.input.transformed',
  'submission.accepted',
  'submission.placed',
  'submission.withdrawn',
  'submission.applied',
  'model.requested',
  'model.request.unknown',
  'model.request.base.committed',
  'model.invocation.requested',
  'model.invocation.unknown',
  'tool.preparation.committed',
  'tool.permission.decided',
  'tool.permission.failed',
  'tool.retry.requested',
  'tool.result.message.committed',
  'effect.requested',
  'effect.unknown',
  'approval.resolved',
  'permission.grant.revoked',
  'compaction.requested',
  'compaction.committed',
  'compaction.model.response.committed',
  'goal.created',
  'goal.status.changed',
  'goal.continuation.requested',
  'goal.removed',
  'task.created',
  'task.reserved',
  'task.transitioned',
  'task.settled',
  'task.abort.requested',
  'signal.created',
  'signal.resolved',
  'plugin.record.committed',
])

interface AttemptLink {
  readonly callId?: string
  readonly toolName?: string
}

interface UnwrappedFact {
  readonly fact: Record<string, unknown>
  readonly offloadedVersion?: 1 | 2
}

interface SealedManifest {
  readonly journalBytes: number
  readonly sealedBytes: number
}

function defaultRoots(options: ScanOptions): readonly string[] {
  if (options.roots?.sorbet !== undefined)
    return options.roots.sorbet
  const base = join(options.homeDir ?? homedir(), '.sorbet')
  return [join(base, 'units.sqlite'), join(base, 'units')]
}

function parentFromOwner(owner: unknown): string | undefined {
  const o = object(owner)
  return string(o.session)
}

function metadataFromSessionRecord(value: unknown): Partial<Session> {
  const meta = object(value)
  const workspace = object(meta.workspace)
  const workspaceRoot = string(workspace.root) ?? string(meta.cwd)
  return {
    ...optional('title', string(meta.title)),
    ...optional('createdAt', timestamp(meta.createdAt)),
    ...optional('updatedAt', timestamp(meta.updatedAt)),
    ...optional('workspace', workspaceRoot === undefined ? undefined : { path: workspaceRoot }),
  }
}

function unwrapFact(raw: unknown): UnwrappedFact {
  const v = object(raw)
  if ((v.storageVersion === 1 || v.storageVersion === 2) && typeof v.fact === 'object' && v.fact !== null && !Array.isArray(v.fact)) {
    const offloaded = (v.storageVersion === 1 && Array.isArray(v.strings))
      || (v.storageVersion === 2 && v.payload !== undefined)
    return offloaded
      ? { fact: object(v.fact), offloadedVersion: v.storageVersion }
      : { fact: object(v.fact) }
  }
  return { fact: v }
}

function sequenceOf(value: unknown): number {
  if (typeof value === 'number')
    return value
  if (typeof value === 'bigint')
    return Number(value)
  return 0
}

function createFactNormalizer(ingest: Ingestion) {
  const attempts = new Map<string, AttemptLink>()
  let warnedOffload = false

  return function normalizeFact(rawFact: unknown, rawNative: unknown, sessionFilter?: string): void {
    const { fact, offloadedVersion } = unwrapFact(rawFact)
    if (offloadedVersion !== undefined && !warnedOffload) {
      warnedOffload = true
      ingest.diagnostic(
        'PartialParse',
        `Sorbet offloaded journal envelope (storageVersion ${offloadedVersion}) references external artifacts; raw envelope is preserved without reading artifact bodies`,
      )
    }
    const kind = string(fact.kind) ?? 'sorbet_fact'
    const payload = object(fact.payload)
    if (sessionFilter !== undefined) {
      const factSession = string(fact.sessionId)
      const payloadSession = string(payload.sessionId)
      const matchesSession = factSession === sessionFilter || payloadSession === sessionFilter
      const isUnitRoot = kind === 'unit.created' || kind === 'unit.epoch.started' || kind === 'unit.epoch.closed'
      if (!matchesSession && !isUnitRoot)
        return
    }
    const envelope: Record<string, unknown> = {
      ...fact,
      ...optional('id', string(fact.id)),
      ...optional('timestamp', fact.recordedAt),
    }

    if (kind === 'session.created') {
      const createdId = string(payload.sessionId)
      if (sessionFilter === undefined || createdId === sessionFilter) {
        ingest.patch({
          ...optional('parentSessionId', parentFromOwner(payload.owner)),
          ...metadataFromSessionRecord(payload.metadata),
        })
      }
      ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      return
    }

    if (kind === 'session.metadata.changed') {
      const changedId = string(payload.sessionId)
      if (sessionFilter === undefined || changedId === sessionFilter)
        ingest.patch(metadataFromSessionRecord(payload.metadata))
      ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      return
    }

    if (kind === 'run.accepted' || kind === 'run.input.accepted') {
      const message = object(payload.message)
      const hasContent = typeof message.content === 'string'
        || (Array.isArray(message.content) && message.content.length > 0)
      if (payload.cause === 'user-message' && (hasContent || 'usage' in message || 'metrics' in message)) {
        chatMessageEvents(ingest, payload.message, {
          ...envelope,
          ...optional('id', string(payload.messageId) ?? string(fact.id)),
          ...optional('timestamp', fact.recordedAt ?? message.timestamp),
        })
      }
      else {
        ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      }
      return
    }

    if (kind === 'model.response.committed') {
      const message = object(payload.message)
      const hasContent = typeof message.content === 'string'
        || (Array.isArray(message.content) && message.content.length > 0)
      const hasUsage = 'usage' in message || 'metrics' in message
      const model = string(message.model)
      const messageEnvelope = {
        ...envelope,
        ...optional('id', string(payload.messageId) ?? string(fact.id)),
        ...optional('timestamp', fact.recordedAt ?? message.timestamp),
      }
      if (hasContent) {
        const { usage: _usage, metrics: _metrics, ...withoutUsage } = message
        chatMessageEvents(ingest, withoutUsage, messageEnvelope)
      }
      if (hasUsage) {
        ingest.emit('usage', { usage: message.usage ?? message.metrics }, {
          ...envelope,
          ...optional('id', string(fact.id) ?? string(payload.messageId)),
          ...optional('timestamp', fact.recordedAt ?? message.timestamp),
        }, optional('model', model))
      }
      if (!hasContent && !hasUsage)
        ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      return
    }

    if (kind === 'effect.requested') {
      const attemptId = string(payload.effectAttemptId)
      if (attemptId !== undefined) {
        attempts.set(attemptId, {
          ...optional('callId', string(payload.toolCallId)),
          ...optional('toolName', string(payload.toolName)),
        })
      }
      ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      return
    }

    if (kind === 'effect.succeeded' || kind === 'effect.failed') {
      const attemptId = string(payload.effectAttemptId)
      const link = attemptId === undefined ? undefined : attempts.get(attemptId)
      const result = object(payload.result)
      ingest.emit('tool_result', {
        ...optional('callId', link?.callId ?? string(payload.toolCallId)),
        ...optional('toolName', link?.toolName ?? string(payload.toolName)),
        result: payload.result ?? null,
        isError: kind === 'effect.failed' || result.isError === true,
      }, envelope)
      return
    }

    if (kind === 'tool.result.message.committed') {
      const source = object(payload.source)
      if ((source.kind === 'inline' || source.kind === 'hook') && source.message !== undefined) {
        const message = object(source.message)
        ingest.emit('tool_result', {
          ...optional('callId', string(message.toolCallId)),
          ...optional('toolName', string(message.toolName)),
          result: source.message,
          isError: message.isError === true,
        }, {
          ...envelope,
          ...optional('id', string(payload.messageId) ?? string(fact.id)),
          ...optional('timestamp', fact.recordedAt ?? message.timestamp),
        })
      }
      else {
        ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      }
      return
    }

    if (kind === 'approval.requested') {
      ingest.emit('permission_request', {
        ...optional('requestId', string(payload.requestId) ?? string(payload.id) ?? string(payload.toolCallId)),
        request: payload,
      }, envelope)
      return
    }

    if (kind === 'run.failed') {
      ingest.emit('error', {
        ...optional('message', string(payload.message)),
        details: payload,
      }, envelope)
      return
    }

    if (kind === 'model.invocation.response.committed' || kind === 'compaction.model.response.committed') {
      const response = object(payload.response)
      if ('usage' in payload || 'usage' in response) {
        const model = string(response.model) ?? string(object(payload.model).id)
        ingest.emit('usage', { usage: payload.usage ?? response.usage }, {
          ...envelope,
          ...optional('timestamp', fact.recordedAt ?? response.timestamp),
        }, optional('model', model))
      }
      else {
        ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      }
      return
    }

    if (kind === 'approval.reviewed') {
      if ('usage' in payload && payload.usage !== undefined && payload.usage !== null) {
        const model = string(object(payload.model).id)
        ingest.emit('usage', { usage: payload.usage }, envelope, optional('model', model))
      }
      else {
        ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      }
      return
    }

    if (SYSTEM_FACT_KINDS.has(kind)) {
      ingest.emit('system', { sourceType: kind, payload: fact }, envelope)
      return
    }

    ingest.unknown(kind, rawNative, undefined, envelope)
  }
}

function frameHasSessionEntry(native: unknown, sessionFilter: string): boolean {
  const frame = object(native)
  if (frame.format === 'sorbet.unit') {
    if (frame.storageVersion === 1 && Array.isArray(frame.entries)) {
      return frame.entries.some((entry) => {
        const { fact } = unwrapFact(object(entry).fact)
        const kind = string(fact.kind)
        const payload = object(fact.payload)
        return string(fact.sessionId) === sessionFilter
          || string(payload.sessionId) === sessionFilter
          || kind === 'unit.created'
          || kind === 'unit.epoch.started'
          || kind === 'unit.epoch.closed'
      })
    }
    return true
  }
  if (typeof frame.kind === 'string') {
    const { fact } = unwrapFact(frame)
    const kind = string(fact.kind)
    const payload = object(fact.payload)
    return string(fact.sessionId) === sessionFilter
      || string(payload.sessionId) === sessionFilter
      || kind === 'unit.created'
      || kind === 'unit.epoch.started'
      || kind === 'unit.epoch.closed'
  }
  return true
}

function normalizeFrameEntries(
  ingest: Ingestion,
  normalizeFact: (rawFact: unknown, rawNative: unknown, sessionFilter?: string) => void,
  native: unknown,
  sessionFilter?: string,
  warnedExternal?: { value: boolean },
): void {
  const frame = object(native)
  if (frame.format === 'sorbet.unit') {
    if (frame.storageVersion === 1 && Array.isArray(frame.entries)) {
      for (const entry of frame.entries) {
        const e = object(entry)
        normalizeFact(e.fact, entry, sessionFilter)
      }
      return
    }
    if (frame.storageVersion === 2 && frame.transaction !== undefined) {
      if (warnedExternal !== undefined && !warnedExternal.value) {
        warnedExternal.value = true
        ingest.diagnostic(
          'PartialParse',
          'Sorbet referenced transaction batch (storageVersion 2) is preserved raw without reading external batch files',
        )
      }
      ingest.emit('system', { sourceType: 'sorbet_transaction_ref', payload: native }, frame)
      return
    }
  }
  if (typeof frame.kind === 'string') {
    normalizeFact(frame, native, sessionFilter)
    return
  }
  ingest.unknown(string(frame.format) ?? 'sorbet_frame', native)
}

function sealedManifestPath(path: string): string {
  return path.endsWith('.sealed.json')
    ? path
    : path.endsWith('.sealed')
      ? `${path}.json`
      : `${path}.sealed.json`
}

function sealedArchivePath(path: string): string {
  return path.endsWith('.sealed.json')
    ? path.slice(0, -'.json'.length)
    : path.endsWith('.sealed')
      ? path
      : `${path}.sealed`
}

function plainJournalForSeal(path: string): string {
  return sealedArchivePath(path).slice(0, -'.sealed'.length)
}

async function readSealedManifest(path: string): Promise<SealedManifest> {
  const manifestPath = sealedManifestPath(path)
  const handle = await fs.open(manifestPath)
  try {
    const info = await handle.stat()
    if (info.size > 65536)
      throw new SessionError('CorruptedSession', `Sorbet sealed manifest exceeds limit: ${manifestPath}`)
    const buf = Buffer.alloc(info.size)
    const { bytesRead } = await handle.read(buf, 0, info.size, 0)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, bytesRead))
    const parsed = object(JSON.parse(text))
    if (parsed.format !== 'sorbet.unit.sealed' || parsed.storageVersion !== 1 || parsed.codec !== 'brotli')
      throw new SessionError('UnsupportedSchema', `unsupported Sorbet sealed manifest: ${manifestPath}`)
    const journalBytes = parsed.journalBytes
    const sealedBytes = parsed.sealedBytes
    if (
      typeof journalBytes !== 'number'
      || !Number.isSafeInteger(journalBytes)
      || journalBytes <= 0
      || typeof sealedBytes !== 'number'
      || !Number.isSafeInteger(sealedBytes)
      || sealedBytes <= 0
    ) {
      throw new SessionError('CorruptedSession', `invalid Sorbet sealed manifest byte sizes: ${manifestPath}`)
    }
    return { journalBytes, sealedBytes }
  }
  catch (error) {
    if (error instanceof SessionError)
      throw error
    throw new SessionError('CorruptedSession', `invalid Sorbet sealed manifest: ${manifestPath}`, { cause: error })
  }
  finally {
    await handle.close()
  }
}

async function* readSealedLines(
  archivePath: string,
  manifest: SealedManifest,
  options: ReadOptions,
): AsyncGenerator<{ line: string, position: number }> {
  const info = await fs.stat(archivePath)
  if (info.size !== manifest.sealedBytes)
    throw new SessionError('CorruptedSession', `Sorbet sealed archive size mismatch: ${archivePath}`)
  const maxRecordBytes = positiveLimit(options.maxRecordBytes, DEFAULT_MAX_LINE_BYTES)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let totalBytes = 0
  let pending: Buffer = Buffer.alloc(0)
  let position = 0
  const stream = fs.readStream(archivePath, {
    highWaterMark: 65536,
    ...optional('signal', options.signal),
  })
  let decompressed: AsyncGenerator<Uint8Array>
  try {
    decompressed = brotliChunks(stream, {
      ...optional('signal', options.signal),
      maxDecompressedBytes: Math.max(manifest.journalBytes, 1),
    })
    for await (const chunk of decompressed) {
      options.signal?.throwIfAborted()
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      totalBytes += data.length
      if (totalBytes > manifest.journalBytes)
        throw new SessionError('CorruptedSession', `Sorbet sealed archive exceeds declared journalBytes: ${archivePath}`)
      let buf = pending.length === 0 ? data : Buffer.concat([pending, data])
      for (;;) {
        const nl = buf.indexOf(0x0A)
        if (nl === -1)
          break
        const lineBytes = nl > 0 && buf[nl - 1] === 0x0D ? buf.subarray(0, nl - 1) : buf.subarray(0, nl)
        if (lineBytes.length > maxRecordBytes)
          throw new SessionError('CorruptedSession', `Sorbet sealed journal line exceeds ${maxRecordBytes} bytes`)
        position += 1
        if (lineBytes.length > 0)
          yield { line: decoder.decode(lineBytes), position }
        buf = buf.subarray(nl + 1)
      }
      if (buf.length > maxRecordBytes)
        throw new SessionError('CorruptedSession', `Sorbet sealed journal line exceeds ${maxRecordBytes} bytes`)
      pending = buf
    }
  }
  catch (error) {
    if (error instanceof SessionError)
      throw error
    if (error instanceof Error && error.message.includes('unavailable in the browser runtime'))
      throw new SessionError('UnsupportedSchema', 'Sorbet sealed Brotli archives are unavailable in the browser runtime', { cause: error })
    throw new SessionError('CorruptedSession', `failed to decompress Sorbet sealed archive: ${archivePath}`, { cause: error })
  }
  if (totalBytes !== manifest.journalBytes)
    throw new SessionError('CorruptedSession', `Sorbet sealed archive byte count mismatch: ${archivePath}`)
  if (pending.length > 0) {
    position += 1
    yield { line: decoder.decode(pending), position }
  }
}

function unitIdFromPath(path: string): string {
  return basename(dirname(path))
}

function descendSorbet(path: string): boolean {
  return !PRUNED_DIRS.has(basename(path))
}

function isSorbetDatabase(path: string): boolean {
  return basename(path) === 'units.sqlite'
}

function isSorbetJournal(path: string): boolean {
  return basename(path) === 'unit.jsonl' || basename(path) === 'unit.jsonl.sealed'
}

async function readSqliteCatalog(
  db: SqliteReader,
  sourcePath: string,
  options: ScanOptions,
): Promise<readonly SessionRef[]> {
  const parents = new Map<string, string>()
  const kvSessions: { unitId: string, sessionId: string, owner?: string }[] = []
  if (db.tables.has(KV_TABLE)) {
    for await (const row of db.rows(KV_TABLE)) {
      options.signal?.throwIfAborted()
      if (row.ns !== 's' || typeof row.unit_id !== 'string' || typeof row.v !== 'string')
        continue
      const decoded = decodeValue(row.v)
      const val = object(decoded.native)
      const sessionId = string(val.sessionId) ?? string(row.k)
      if (sessionId === undefined)
        continue
      const parent = parentFromOwner(val.owner)
      if (parent !== undefined)
        parents.set(`${row.unit_id}\0${sessionId}`, parent)
      kvSessions.push({ unitId: row.unit_id, sessionId, ...optional('owner', parent) })
    }
  }
  const refs: SessionRef[] = []
  const seen = new Set<string>()
  if (db.tables.has(SESSIONS_TABLE)) {
    for await (const row of db.rows(SESSIONS_TABLE)) {
      options.signal?.throwIfAborted()
      const sessionId = string(row.session_id)
      const unitId = string(row.root_unit_id)
      if (sessionId === undefined || unitId === undefined)
        continue
      seen.add(`${unitId}\0${sessionId}`)
      const decoded = typeof row.metadata === 'string' ? decodeValue(row.metadata) : { native: undefined }
      const meta = object(decoded.native)
      const parent = parents.get(`${unitId}\0${sessionId}`)
      refs.push({
        id: sessionId,
        provider: 'sorbet',
        ...metadataFromSessionRecord(meta),
        ...optional('updatedAt', metadataFromSessionRecord(meta).updatedAt ?? timestamp(row.updated_at)),
        ...optional('parentSessionId', parent),
        source: {
          path: sourcePath,
          format: 'sorbet_sqlite',
          locator: { id: sessionId, unitId },
        },
        metadata: {
          id_origin: 'native',
          unit_id: unitId,
          ...optional('provider_id', string(meta.providerId)),
          ...optional('model_id', string(meta.modelId)),
        },
      })
    }
  }
  for (const item of kvSessions) {
    const key = `${item.unitId}\0${item.sessionId}`
    if (seen.has(key))
      continue
    refs.push({
      id: item.sessionId,
      provider: 'sorbet',
      ...optional('parentSessionId', item.owner),
      source: {
        path: sourcePath,
        format: 'sorbet_sqlite',
        locator: { id: item.sessionId, unitId: item.unitId },
      },
      metadata: { id_origin: 'native', unit_id: item.unitId },
    })
  }
  return refs
}

async function* streamSqliteSession(ref: SessionRef, options: ReadOptions): AsyncGenerator<SessionFrame> {
  const sessionId = string(ref.source.locator?.id)
  const unitId = string(ref.source.locator?.unitId)
  if (sessionId === undefined || unitId === undefined)
    throw new SessionError('UnsupportedSchema', 'sorbet_sqlite requires locator.id and locator.unitId')
  const db = await SqliteReader.open(ref.source.path, options)
  try {
    const hasV2 = db.tables.has(RECORDS_V2)
    const hasV1 = db.tables.has(RECORDS_V1)
    if (!hasV2 && !hasV1)
      throw new SessionError('UnsupportedSchema', 'unsupported Sorbet SQLite database: missing unit records tables')

    const ingest = new Ingestion('sorbet')
    const normalizeFact = createFactNormalizer(ingest)

    if (db.tables.has(SESSIONS_TABLE)) {
      const sessionIndex = db.indexes(SESSIONS_TABLE).find(index => index.columns[0] === 'session_id')
      let sessionRow: Row | undefined
      if (sessionIndex !== undefined) {
        const ids = await db.rowIds(sessionIndex, [sessionId])
        if (ids[0] !== undefined)
          sessionRow = await db.rowById(SESSIONS_TABLE, ids[0])
      }
      if (sessionRow !== undefined) {
        const decodedMeta = typeof sessionRow.metadata === 'string' ? decodeValue(sessionRow.metadata) : undefined
        const native = binarySafe(sessionRow)
        ingest.record(native, { path: ref.source.path, table: SESSIONS_TABLE, key: sessionId }, optional('text', decodedMeta?.text))
        if (decodedMeta !== undefined)
          ingest.patch(metadataFromSessionRecord(decodedMeta.native))
        ingest.emit('system', { sourceType: 'session_metadata', payload: native })
      }
    }

    if (db.tables.has(KV_TABLE)) {
      const kvIndex = db.indexes(KV_TABLE).find(index => index.columns[0] === 'unit_id' && index.columns[1] === 'ns')
      if (kvIndex !== undefined) {
        for (const rowid of await db.rowIds(kvIndex, [unitId, 's'])) {
          options.signal?.throwIfAborted()
          const row = await db.rowById(KV_TABLE, rowid)
          if (row === undefined || typeof row.v !== 'string')
            continue
          const val = object(decodeValue(row.v).native)
          if (val.sessionId === sessionId || row.k === sessionId) {
            const parent = parentFromOwner(val.owner)
            if (parent !== undefined)
              ingest.patch({ parentSessionId: parent })
            break
          }
        }
      }
    }
    yield* ingest.drain()

    let tableName: string | undefined
    const rows: Row[] = []
    if (hasV2) {
      const v2Index = db.indexes(RECORDS_V2).find(index => index.columns[0] === 'unit_id' && index.columns[1] === 'session_id')
      if (v2Index !== undefined) {
        for (const rowid of await db.rowIds(v2Index, [unitId, sessionId])) {
          options.signal?.throwIfAborted()
          const row = await db.rowById(RECORDS_V2, rowid)
          if (row !== undefined)
            rows.push(row)
        }
      }
      if (rows.length > 0)
        tableName = RECORDS_V2
    }
    if (rows.length === 0 && hasV1) {
      const v1Index = db.indexes(RECORDS_V1).find(index => index.columns[0] === 'unit_id')
      if (v1Index !== undefined) {
        for (const rowid of await db.rowIds(v1Index, [unitId])) {
          options.signal?.throwIfAborted()
          const row = await db.rowById(RECORDS_V1, rowid)
          if (row !== undefined)
            rows.push(row)
        }
      }
      else {
        for await (const row of db.rows(RECORDS_V1)) {
          options.signal?.throwIfAborted()
          if (row.unit_id === unitId)
            rows.push(row)
        }
      }
      if (rows.length > 0)
        tableName = RECORDS_V1
    }

    rows.sort((a, b) => sequenceOf(a.sequence) - sequenceOf(b.sequence))
    for (const row of rows) {
      options.signal?.throwIfAborted()
      const decoded = decodeValue(row.fact)
      const seqKey = String(row.sequence ?? '')
      if (tableName === RECORDS_V1) {
        const { fact } = unwrapFact(decoded.native)
        const payload = object(fact.payload)
        const kind = string(fact.kind)
        const factSession = string(fact.sessionId)
        const payloadSession = string(payload.sessionId)
        const isUnitRoot = kind === 'unit.created' || kind === 'unit.epoch.started' || kind === 'unit.epoch.closed'
        if (factSession !== sessionId && payloadSession !== sessionId && !isUnitRoot)
          continue
      }
      const evidence = {
        ...optional('text', decoded.text),
        ...optional('bytes', decoded.bytes),
      }
      ingest.record(binarySafe(row), { path: ref.source.path, ...optional('table', tableName), key: seqKey }, evidence)
      if (decoded.malformed)
        ingest.diagnostic('PartialParse', `Sorbet record ${seqKey} contains malformed JSON`)
      else
        normalizeFact(decoded.native, binarySafe(row), tableName === RECORDS_V1 ? sessionId : undefined)
      yield* ingest.drain()
    }

    const changed = await db.changedPaths()
    if (changed.length !== 0)
      ingest.diagnostic('PartialParse', `SQLite store changed during reading: ${changed.join(', ')}; delivered rows may span inconsistent snapshots`)
    yield* ingest.drain()
    yield* ingest.finish()
  }
  finally {
    await db.close(false)
  }
}

async function* streamPlainJsonl(ref: SessionRef, options: ReadOptions): AsyncGenerator<SessionFrame> {
  const sessionFilter = string(ref.source.locator?.id)
  const ingest = new Ingestion('sorbet')
  const normalizeFact = createFactNormalizer(ingest)
  const warnedExternal = { value: false }
  for await (const line of jsonLines(ref.source.path, false, options)) {
    options.signal?.throwIfAborted()
    if (!line.malformed && sessionFilter !== undefined && !frameHasSessionEntry(line.native, sessionFilter))
      continue
    ingest.record(
      line.native,
      { path: ref.source.path, position: line.position },
      optional('text', line.text),
    )
    if (line.malformed)
      ingest.diagnostic('PartialParse', `malformed JSON at line ${line.position}`)
    else
      normalizeFrameEntries(ingest, normalizeFact, line.native, sessionFilter, warnedExternal)
    yield* ingest.drain()
  }
  yield* ingest.finish()
}

async function* streamSealedJsonl(ref: SessionRef, options: ReadOptions): AsyncGenerator<SessionFrame> {
  const archivePath = sealedArchivePath(ref.source.path)
  const manifest = await readSealedManifest(archivePath)
  const sessionFilter = string(ref.source.locator?.id)
  const ingest = new Ingestion('sorbet')
  const normalizeFact = createFactNormalizer(ingest)
  const warnedExternal = { value: false }
  for await (const entry of readSealedLines(archivePath, manifest, options)) {
    options.signal?.throwIfAborted()
    let native: unknown
    let malformed = false
    try {
      native = parseNative(entry.line)
    }
    catch {
      native = entry.line
      malformed = true
    }
    if (!malformed && sessionFilter !== undefined && !frameHasSessionEntry(native, sessionFilter))
      continue
    ingest.record(native, { path: archivePath, position: entry.position }, { text: entry.line })
    if (malformed)
      ingest.diagnostic('PartialParse', `malformed JSON at sealed line ${entry.position}`)
    else
      normalizeFrameEntries(ingest, normalizeFact, native, sessionFilter, warnedExternal)
    yield* ingest.drain()
  }
  yield* ingest.finish()
}

async function scanPlainJournal(path: string, options: ScanOptions): Promise<readonly SessionRef[]> {
  const maxHeaderBytes = positiveLimit(options.headerBytes, 65536)
  let unitId = unitIdFromPath(path)
  const sessions = new Map<string, Partial<Session>>()
  let bytes = 0
  try {
    for await (const line of jsonLines(path, false, { ...optional('signal', options.signal), maxRecordBytes: maxHeaderBytes })) {
      options.signal?.throwIfAborted()
      bytes += Buffer.byteLength(line.text ?? '', 'utf8')
      if (bytes > maxHeaderBytes && sessions.size > 0)
        break
      if (line.malformed)
        continue
      const frame = object(line.native)
      if (frame.format !== 'sorbet.unit')
        continue
      unitId = string(frame.unitId) ?? unitId
      if (frame.storageVersion === 1 && Array.isArray(frame.entries)) {
        for (const entry of frame.entries) {
          const { fact } = unwrapFact(object(entry).fact)
          const kind = string(fact.kind)
          const payload = object(fact.payload)
          if (kind === 'unit.created') {
            const root = string(payload.rootSessionId)
            if (root !== undefined && !sessions.has(root))
              sessions.set(root, { ...optional('createdAt', timestamp(fact.recordedAt)) })
          }
          else if (kind === 'session.created') {
            const sid = string(payload.sessionId)
            if (sid !== undefined) {
              sessions.set(sid, {
                ...sessions.get(sid),
                ...metadataFromSessionRecord(payload.metadata),
                ...optional('parentSessionId', parentFromOwner(payload.owner)),
                ...optional('createdAt', timestamp(fact.recordedAt)),
              })
            }
          }
        }
      }
      if (bytes > maxHeaderBytes)
        break
    }
  }
  catch (error) {
    // Later batched frames (such as model.request.base.committed) routinely exceed headerBytes;
    // once initial unit/session facts are discovered, stop at the header boundary cleanly.
    if (sessions.size === 0 || !(error instanceof SessionError) || error.code !== 'CorruptedSession' || !error.message.includes('exceeds'))
      throw error
  }
  if (sessions.size === 0) {
    return [{
      id: unitId,
      provider: 'sorbet',
      source: { path, format: 'sorbet_jsonl', locator: { id: unitId, unitId } },
      metadata: { id_origin: 'source_locator', unit_id: unitId },
    }]
  }
  return Array.from(sessions.entries(), ([id, facts]) => ({
    id,
    provider: 'sorbet',
    ...facts,
    source: { path, format: 'sorbet_jsonl', locator: { id, unitId } },
    metadata: { id_origin: 'native', unit_id: unitId },
  }))
}

async function scanSealedJournal(path: string): Promise<readonly SessionRef[]> {
  const archivePath = sealedArchivePath(path)
  const manifest = await readSealedManifest(archivePath)
  const unitId = unitIdFromPath(archivePath)
  return [{
    id: unitId,
    provider: 'sorbet',
    source: { path: archivePath, format: 'sorbet_jsonl_sealed', locator: { unitId } },
    metadata: {
      id_origin: 'source_locator',
      unit_id: unitId,
      journal_bytes: manifest.journalBytes,
      sealed_bytes: manifest.sealedBytes,
    },
  }]
}

async function open(ref: SessionRef, options: ReadOptions = {}) {
  if (ref.provider !== 'sorbet')
    throw new SessionError('ProviderNotFound', `expected sorbet, got ${ref.provider}`)
  if (ref.source.format === 'sorbet_sqlite')
    return openFrom(ref, () => streamSqliteSession(ref, options), 'buffered')
  if (ref.source.format === 'sorbet_jsonl' || ref.source.format === 'jsonl')
    return openFrom(ref, () => streamPlainJsonl(ref, options), 'incremental')
  if (ref.source.format === 'sorbet_jsonl_sealed')
    return openFrom(ref, () => streamSealedJsonl(ref, options), 'incremental')
  throw new SessionError('UnsupportedSchema', `unsupported sorbet source format ${ref.source.format}`)
}

export const sorbetProvider = {
  id: 'sorbet',
  async detect(options: ScanOptions = {}) {
    const roots: string[] = []
    for (const root of defaultRoots(options)) {
      if (await exists(root))
        roots.push(root)
    }
    return { provider: 'sorbet', roots, available: roots.length > 0 }
  },
  async* scan(options: ScanOptions = {}): AsyncGenerator<ScanEvent> {
    const accepts = (path: string) => isSorbetDatabase(path) || isSorbetJournal(path)
    for await (const path of files(defaultRoots(options), accepts, options, 'sorbet', descendSorbet)) {
      if (typeof path !== 'string') {
        yield path
        continue
      }
      if (isSorbetDatabase(path)) {
        yield* scanSource('sorbet', { path, format: 'sorbet_sqlite' }, options, async function* () {
          const db = await SqliteReader.open(path, {
            ...optional('signal', options.signal),
            maxRecordBytes: positiveLimit(options.headerBytes, 65536),
          })
          try {
            for (const ref of await readSqliteCatalog(db, path, options))
              yield { type: 'ref', ref }
          }
          finally {
            await db.close()
          }
        })
      }
      else if (basename(path) === 'unit.jsonl') {
        yield* scanSource('sorbet', { path, format: 'sorbet_jsonl' }, options, async function* () {
          for (const ref of await scanPlainJournal(path, options))
            yield { type: 'ref', ref }
        })
      }
      else if (basename(path) === 'unit.jsonl.sealed') {
        // Plain unit.jsonl is authoritative when it sits beside a seal (interrupted seal).
        if (await exists(plainJournalForSeal(path)) || !(await isDirectory(dirname(path))))
          continue
        yield* scanSource('sorbet', { path, format: 'sorbet_jsonl_sealed' }, options, async function* () {
          for (const ref of await scanSealedJournal(path))
            yield { type: 'ref', ref }
        })
      }
    }
  },
  open,
  async read(ref: SessionRef, options?: ReadOptions) {
    return (await open(ref, options)).snapshot()
  },
}

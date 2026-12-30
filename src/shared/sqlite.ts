import { Buffer } from '#bytes'
import { fs } from '#fs'

import { SessionError } from '../contracts/diagnostic.ts'
import type { ReadOptions } from '../contracts/provider.ts'
import { ioError, positiveLimit } from './paths.ts'
import type { ReadHandle } from './platform/types.ts'

export type Row = Record<string, unknown>
interface Table {
  root: number
  columns: string[]
  defaults: ({ value: unknown } | { unsupported: string })[]
  integerKey?: number
  unsupported?: string
  autoindexes?: (string[] | undefined)[]
}
export interface Index {
  root: number
  table: string
  columns: string[]
}
interface WalIndex {
  readonly salt: string
  s0: number
  s1: number
  pages: number
  readonly pending: Map<number, number>
  readonly overlay: Map<number, number>
  offset: number
}
/** Bounded per-path WAL index; appended frames extend the validated prefix, a new salt rebuilds it. */
const walIndexes = new Map<string, Promise<WalIndex>>()
/** Cached non-streaming fatal decoders reused across SQLite text columns and value decoding. */
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })
const textDecoders: Readonly<Record<number, TextDecoder>> = {
  1: utf8Decoder,
  2: new TextDecoder('utf-16le', { fatal: true }),
  3: new TextDecoder('utf-16be', { fatal: true }),
}
async function fingerprint(path: string): Promise<{ readonly tag: string, readonly size: number }> {
  try {
    const s = await fs.identity(path)
    return { tag: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`, size: s.size }
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { tag: 'absent', size: 0 }
    ioError(error, path)
  }
}
function fail(message: string): never {
  throw new SessionError('DatabaseError', message)
}
function ident(sql: string): string | undefined {
  const match = /^"([^"]+)"|^'([^']+)'|^`([^`]+)`|^\[([^\]]+)\]|^([A-Z_][\w$]*)/i.exec(sql.trimStart())
  return match?.slice(1).find(value => value !== undefined)
}
/** Plain-column BINARY ASC index definitions only; partial, descending, collated and expression indexes stay unsupported. */
function indexDef(sql: string): { table: string, columns: string[] } | undefined {
  if (/\bwhere\b|\bcollate\b/i.test(sql))
    return undefined
  const on = /\bon\s+("([^"]+)"|'([^']+)'|`([^`]+)`|\[([^\]]+)\]|([A-Z_][\w$]*))\s*\(([^)]*)\)/i.exec(sql)
  const table = on?.slice(2, 7).find(value => value !== undefined)
  if (on === null || table === undefined)
    return undefined
  const columns = on[7]!.split(',').map((part) => {
    const column = /^\s*("[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]|[A-Z_][\w$]*)\s*(?:asc\s*)?$/i.exec(part)
    return column === null ? undefined : ident(column[1]!)
  })
  if (columns.some(column => column === undefined || !/^[\w$]+$/.test(column)))
    return undefined
  return { table, columns: columns as string[] }
}
function serialLength(type: number): number {
  return type <= 4
    ? type
    : type === 5
      ? 6
      : type === 6 || type === 7
        ? 8
        : type < 12
          ? 0
          : Math.floor((type - 12) / 2)
}
function rank(value: unknown): number {
  return value === null || value === undefined
    ? 0
    : typeof value === 'number' || typeof value === 'bigint'
      ? 1
      : typeof value === 'string'
        ? 2
        : 3
}
/** SQLite BINARY collation: null < numeric < text < blob, text compared as UTF-8 bytes. */
function compareOne(a: unknown, b: unknown): number {
  const difference = rank(a) - rank(b)
  if (difference !== 0)
    return difference
  if (rank(a) === 1)
    return Number(a) < Number(b) ? -1 : Number(a) > Number(b) ? 1 : 0
  const left = typeof a === 'string' ? Buffer.from(a) : (a as Buffer)
  const right = typeof b === 'string' ? Buffer.from(b) : (b as Buffer)
  return Buffer.compare(left, right)
}
/** Negative when the key's leading columns precede the prefix, zero when the key starts with it. */
function comparePrefix(key: readonly unknown[], prefix: readonly unknown[]): number {
  for (let i = 0; i < prefix.length && i < key.length; i++) {
    const difference = compareOne(key[i], prefix[i])
    if (difference !== 0)
      return difference
  }
  return key.length < prefix.length ? -1 : 0
}
function varint(data: Buffer, offset: number): [bigint, number] {
  let value = 0n
  for (let i = 0; i < 9; i++) {
    const b = data[offset + i]
    if (b === undefined)
      fail('truncated SQLite varint')
    value = (value << BigInt(i === 8 ? 8 : 7)) | BigInt(i === 8 ? b : b & 127)
    if (b < 128 || i === 8)
      return [value, offset + i + 1]
  }
  return fail('invalid SQLite varint')
}
function safe(value: bigint): number | bigint {
  return value >= BigInt(Number.MIN_SAFE_INTEGER)
    && value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value)
    : value
}
function unsigned(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER))
    fail('oversized SQLite value')
  return Number(value)
}
/** Index of the closing quote token opening at `start`, or `sql.length` when unterminated. */
function quotedEnd(sql: string, start: number): number {
  const quote = sql[start] === '[' ? ']' : sql[start]!
  for (let i = start + 1; i < sql.length; i++) {
    if (sql[i] === quote) {
      if (quote !== ']' && sql[i + 1] === quote)
        i++
      else return i
    }
  }
  return sql.length
}
function isQuoteStart(c: string): boolean {
  return c === '"' || c === '\'' || c === '`' || c === '['
}
function splitTopLevel(sql: string): string[] {
  const out: string[] = []
  let begin = 0
  let depth = 0
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!
    if (isQuoteStart(c)) {
      i = quotedEnd(sql, i)
    }
    else if (c === '(') {
      depth++
    }
    else if (c === ')') {
      depth--
    }
    else if (c === ',' && depth === 0) {
      out.push(sql.slice(begin, i).trim())
      begin = i + 1
    }
  }
  out.push(sql.slice(begin).trim())
  return out
}
function definitions(sql: string): { parts: string[], syntax: string } {
  let cleaned = ''
  let syntax = ''
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!
    if (isQuoteStart(c)) {
      const end = quotedEnd(sql, i)
      const slice = sql.slice(i, end < sql.length ? end + 1 : sql.length)
      cleaned += slice
      syntax += ' '.repeat(slice.length)
      i = end
    }
    else if (c === '-' && sql[i + 1] === '-') {
      cleaned += ' '
      syntax += ' '
      while (i + 1 < sql.length && sql[i + 1] !== '\n') i++
    }
    else if (c === '/' && sql[i + 1] === '*') {
      cleaned += ' '
      syntax += ' '
      const end = sql.indexOf('*/', i + 2)
      i = end < 0 ? sql.length : end + 1
    }
    else {
      cleaned += c
      syntax += c
    }
  }
  const start = syntax.indexOf('(')
  const end = syntax.lastIndexOf(')')
  if (start < 0 || end < start)
    fail('invalid SQLite table definition')
  return { parts: splitTopLevel(cleaned.slice(start + 1, end)), syntax }
}
function columnDefault(
  definition: string,
): { value: unknown } | { unsupported: string } {
  let depth = 0
  let tail: string | undefined
  for (let i = 0; i < definition.length; i++) {
    const c = definition[i]!
    if (isQuoteStart(c)) {
      i = quotedEnd(definition, i)
    }
    else if (c === '(') {
      depth++
    }
    else if (c === ')') {
      depth--
    }
    else if (
      depth === 0
      && /^DEFAULT\b/i.test(definition.slice(i))
      && (i === 0 || /\s/.test(definition[i - 1]!))
    ) {
      tail = definition.slice(i + 7).trim()
      break
    }
  }
  if (tail === undefined)
    return { value: null }
  const literal
    = /^(?:'((?:''|[^'])*)'|"((?:""|[^"])*)"|x'([\da-f]*)'|(NULL|TRUE|FALSE)\b|([+-]?(?:0x[\da-f]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?))(?=\s|$))/i.exec(
      tail,
    )
  if (!literal)
    return { unsupported: 'nonliteral default for an absent SQLite column' }
  let value: unknown
  if (literal[1] !== undefined) {
    value = literal[1].replaceAll('\'\'', '\'')
  }
  else if (literal[2] !== undefined) {
    value = literal[2].replaceAll('""', '"')
  }
  else if (literal[3] !== undefined) {
    if (literal[3].length % 2)
      return { unsupported: 'invalid blob default' }
    value = Buffer.from(literal[3], 'hex')
  }
  else if (literal[4] !== undefined) {
    value
      = literal[4].toUpperCase() === 'NULL'
        ? null
        : literal[4].toUpperCase() === 'TRUE'
          ? 1
          : 0
  }
  else {
    const lexeme = literal[5]!
    value = /^[+-]?\d+$|^0x[\da-f]+$/i.test(lexeme)
      ? safe(BigInt(lexeme))
      : Number(lexeme)
  }
  const declared = definition.split(
    /\b(?:PRIMARY|NOT|UNIQUE|CHECK|DEFAULT|COLLATE|REFERENCES|GENERATED|AS)\b/i,
  )[0]!
  if (
    /CHAR|CLOB|TEXT/i.test(declared)
    && (typeof value === 'number' || typeof value === 'bigint')
  ) {
    value = String(value)
  }
  else if (
    !/BLOB/i.test(declared)
    && declared.trim()
    && typeof value === 'string'
    && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
  ) {
    value = /^[+-]?\d+$/.test(value.trim())
      ? safe(BigInt(value.trim()))
      : Number(value)
  }
  return { value }
}
/** Read a single SQLite identifier without a backtracking regex over persisted SQL. */
function columnDefinition(part: string): { name: string, rest: string } {
  const first = part[0]!
  const close = first === '[' ? ']' : first
  if (['"', '\'', '`', '['].includes(first)) {
    let name = ''
    for (let i = 1; i < part.length; i++) {
      const c = part[i]!
      if (c === close) {
        if (first !== '[' && part[i + 1] === close) {
          name += close
          i++
        }
        else {
          return { name, rest: part.slice(i + 1).trimStart() }
        }
      }
      else {
        name += c
      }
    }
    fail('unterminated SQLite column identifier')
  }
  const name = /^\S+/.exec(part)?.[0]
  if (name === undefined)
    fail('missing SQLite column identifier')
  return { name, rest: part.slice(name.length).trimStart() }
}
/** Exclusive UTF-8 byte upper bound for a string prefix; undefined when empty or all 0xFF. */
function prefixUpperBound(bytes: Buffer): Buffer | undefined {
  for (let i = bytes.length - 1; i >= 0; i--) {
    if (bytes[i]! < 0xFF) {
      const next = Buffer.from(bytes.subarray(0, i + 1))
      next[i] = next[i]! + 1
      return next
    }
  }
  return undefined
}
/** Replace quoted literals and parenthesized groups with spaces (preserving offsets) for constraint scanning. */
function stripQuotedAndParens(sql: string): string {
  let out = ''
  let depth = 0
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!
    if (isQuoteStart(c)) {
      const end = quotedEnd(sql, i)
      out += ' '.repeat(Math.min(end, sql.length - 1) - i + 1)
      i = end
    }
    else if (c === '(') {
      depth++
      out += ' '
    }
    else if (c === ')') {
      depth = Math.max(0, depth - 1)
      out += ' '
    }
    else {
      out += depth === 0 ? c : ' '
    }
  }
  return out
}
function stripConstraintName(part: string): string {
  const match = /^CONSTRAINT\s+/i.exec(part)
  if (!match)
    return part
  return columnDefinition(part.slice(match[0].length)).rest
}
function extractParenGroup(sql: string): string | undefined {
  const start = sql.indexOf('(')
  if (start < 0)
    return undefined
  let depth = 0
  for (let i = start; i < sql.length; i++) {
    const c = sql[i]!
    if (isQuoteStart(c)) {
      i = quotedEnd(sql, i)
    }
    else if (c === '(') {
      depth++
    }
    else if (c === ')') {
      depth--
      if (depth === 0)
        return sql.slice(start + 1, i)
    }
  }
  return undefined
}
function columnCollation(rest: string, top: string): string {
  const match = /\bCOLLATE\s+/i.exec(top)
  if (!match)
    return 'BINARY'
  const name = ident(rest.slice(match.index + match[0].length))
  return name === undefined ? '' : name.toUpperCase()
}
function parseConstraintColumns(
  inner: string,
  columnMeta: ReadonlyMap<string, { name: string, isInteger: boolean, collation: string }>,
): { columns: string[], collations: string[], itemCount: number, supported: boolean } {
  const items = splitTopLevel(inner)
  const columns: string[] = []
  const collations: string[] = []
  let supported = true
  for (const item of items) {
    if (!item || item.startsWith('(')) {
      supported = false
      continue
    }
    const { name, rest } = columnDefinition(item)
    const meta = columnMeta.get(name.toLowerCase())
    if (meta === undefined) {
      supported = false
      continue
    }
    let collation = meta.collation
    let tail = rest
    const collateMatch = /^COLLATE\s+/i.exec(tail)
    if (collateMatch) {
      const afterCollate = tail.slice(collateMatch[0].length)
      if (!afterCollate) {
        collation = ''
        supported = false
        tail = ''
      }
      else {
        const parsedCollation = columnDefinition(afterCollate)
        collation = parsedCollation.name.toUpperCase()
        tail = parsedCollation.rest
      }
    }
    columns.push(meta.name)
    collations.push(collation)
    if (collation !== 'BINARY' || (tail !== '' && !/^ASC$/i.test(tail)))
      supported = false
  }
  return {
    columns,
    collations,
    itemCount: items.length,
    supported: supported && columns.length > 0 && columns.length === items.length,
  }
}
function schema(sql: string, root: number): Table {
  const columns: string[] = []
  const defaults: ({ value: unknown } | { unsupported: string })[] = []
  const columnMeta = new Map<string, { name: string, isInteger: boolean, collation: string }>()
  let integerKey: number | undefined
  const definition = definitions(sql)
  const parts = definition.parts
  sql = definition.syntax
  for (const part of parts) {
    if (/^(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b/i.test(part))
      continue
    const { name, rest } = columnDefinition(part)
    const top = stripQuotedAndParens(rest)
    const declared = top.split(/\b(?:CONSTRAINT|PRIMARY|NOT|NULL|UNIQUE|CHECK|DEFAULT|COLLATE|REFERENCES|GENERATED|AS)\b/i)[0]!.trim()
    const isInteger = /^INTEGER$/i.test(declared)
    const collation = columnCollation(rest, top)
    if (isInteger && /\bPRIMARY\s+KEY\b(?!\s+DESC\b)/i.test(top))
      integerKey = columns.length
    columns.push(name)
    defaults.push(columnDefault(rest))
    columnMeta.set(name.toLowerCase(), { name, isInteger, collation })
  }
  // Parse PRIMARY KEY / UNIQUE constraints in declaration order to match sqlite_autoindex_<table>_<n>.
  const autoindexes: (string[] | undefined)[] = []
  const seenConstraints = new Set<string>()
  const pushAutoindex = (
    keyCols: readonly string[] | undefined,
    collations: readonly string[] | undefined,
    supported: boolean,
  ): void => {
    if (keyCols !== undefined && collations !== undefined) {
      const signature = JSON.stringify(
        keyCols.map((col, i) => [col.toLowerCase(), collations[i]!]),
      )
      if (seenConstraints.has(signature))
        return
      seenConstraints.add(signature)
    }
    autoindexes.push(supported && keyCols !== undefined ? [...keyCols] : undefined)
  }
  for (const part of parts) {
    if (!/^(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b/i.test(part)) {
      const { name, rest } = columnDefinition(part)
      const meta = columnMeta.get(name.toLowerCase())!
      const top = stripQuotedAndParens(rest)
      for (const match of top.matchAll(/\b(PRIMARY\s+KEY(?:\s+(ASC|DESC))?|UNIQUE)\b/gi)) {
        if (/^PRIMARY/i.test(match[1]!)) {
          const desc = match[2]?.toUpperCase() === 'DESC'
          if (meta.isInteger && !desc)
            continue
          pushAutoindex([meta.name], [meta.collation], meta.collation === 'BINARY' && !desc)
        }
        else {
          pushAutoindex([meta.name], [meta.collation], meta.collation === 'BINARY')
        }
      }
      continue
    }
    const body = stripConstraintName(part)
    const kindMatch = /^(PRIMARY\s+KEY|UNIQUE)\s*\(/i.exec(body)
    if (!kindMatch)
      continue
    const inner = extractParenGroup(body)
    if (inner === undefined) {
      pushAutoindex(undefined, undefined, false)
      continue
    }
    const parsed = parseConstraintColumns(inner, columnMeta)
    if (/^PRIMARY/i.test(kindMatch[1]!) && parsed.itemCount === 1 && parsed.columns.length === 1) {
      const colName = parsed.columns[0]!
      if (columnMeta.get(colName.toLowerCase())?.isInteger) {
        integerKey = columns.indexOf(colName)
        continue
      }
    }
    pushAutoindex(
      parsed.columns.length > 0 ? parsed.columns : undefined,
      parsed.collations.length === parsed.columns.length ? parsed.collations : undefined,
      parsed.supported,
    )
  }
  const unsupported = /WITHOUT\s+ROWID|\bVIRTUAL\b|\bGENERATED\b|\bAS\s*\(/i.test(sql)
    ? 'virtual, generated-column or WITHOUT ROWID table'
    : undefined
  return {
    root,
    columns,
    defaults,
    ...(integerKey === undefined ? {} : { integerKey }),
    ...(unsupported === undefined ? { autoindexes } : { unsupported }),
  }
}
/** Read-only rowid-table reader. No SQL execution, source writes, migrations or database index. */
export class SqliteReader {
  readonly tables = new Map<string, Table>()
  readonly #indexes: Index[] = []
  readonly #db: ReadHandle
  #wal: ReadHandle | undefined
  readonly #path: string
  readonly #options: ReadOptions
  #fingerprints = new Map<string, string>()
  #pageSize = 0
  #usable = 0
  #pages = 0
  #mainPages = 0
  #encoding = 1
  #decoder: TextDecoder = utf8Decoder
  #overlay = new Map<number, number>()
  #cache = new Map<number, Buffer>()
  #overflowScratch: Buffer | undefined
  #closed = false
  private constructor(db: ReadHandle, path: string, options: ReadOptions) {
    this.#db = db
    this.#path = path
    this.#options = options
  }

  static async open(
    path: string,
    options: ReadOptions = {},
  ): Promise<SqliteReader> {
    options.signal?.throwIfAborted()
    let reader: SqliteReader
    try {
      reader = new SqliteReader(await fs.open(path), path, options)
    }
    catch (error) {
      ioError(error, path)
    }
    try {
      await reader.#initialize()
      return reader
    }
    catch (error) {
      await reader.close(false)
      if (error instanceof SessionError)
        throw error
      throw new SessionError('DatabaseError', `${path}: ${String(error)}`, {
        cause: error,
      })
    }
  }

  async #readInto(file: ReadHandle, offset: number, target: Buffer, targetOffset: number, size: number): Promise<void> {
    this.#options.signal?.throwIfAborted()
    let done = 0
    while (done < size) {
      const { bytesRead } = await file.read(
        target,
        targetOffset + done,
        size - done,
        offset + done,
      )
      if (!bytesRead)
        fail('truncated SQLite page')
      done += bytesRead
    }
  }

  async #read(file: ReadHandle, offset: number, size: number): Promise<Buffer> {
    const data = Buffer.allocUnsafe(size)
    await this.#readInto(file, offset, data, 0, size)
    return data
  }

  async #initialize(): Promise<void> {
    const paths = [this.#path, `${this.#path}-wal`, `${this.#path}-journal`]
    const infos = await Promise.all(paths.map(fingerprint))
    this.#fingerprints = new Map(paths.map((path, i) => [path, infos[i]!.tag]))
    if (infos[2]!.tag !== 'absent' && infos[2]!.size > 0) {
      throw new SessionError(
        'PartialParse',
        'nonempty SQLite rollback journal; read a quiescent backup',
      )
    }
    const size = infos[0]!.size
    if (size === 0 && infos[1]!.tag === 'absent')
      return
    const head = await this.#read(this.#db, 0, 100)
    if (head.toString('ascii', 0, 16) !== 'SQLite format 3\0') {
      throw new SessionError(
        'UnsupportedSchema',
        'not an unencrypted SQLite 3 database',
      )
    }
    const ps = head.readUInt16BE(16)
    this.#pageSize = ps === 1 ? 65536 : ps
    if (
      this.#pageSize < 512
      || this.#pageSize > 65536
      || (this.#pageSize & (this.#pageSize - 1)) !== 0
    ) {
      fail('invalid SQLite page size')
    }
    if (head[19]! > 2) {
      throw new SessionError(
        'UnsupportedSchema',
        'unsupported SQLite read version',
      )
    }
    this.#usable = this.#pageSize - head[20]!
    if (this.#usable < 480)
      fail('invalid usable page size')
    if (size % this.#pageSize !== 0)
      fail('truncated SQLite database')
    this.#pages = size / this.#pageSize
    this.#mainPages = this.#pages
    if (this.#fingerprints.get(paths[1]!) !== 'absent') {
      this.#wal = await fs.open(paths[1]!)
      await this.#loadWal()
    }
    const effective = await this.#page(1)
    this.#encoding = effective.readUInt32BE(56) || 1
    const decoder = textDecoders[this.#encoding]
    if (decoder === undefined)
      fail('unsupported SQLite text encoding')
    this.#decoder = decoder
    const autoindexes: { name: string, table: string, root: number }[] = []
    for await (const record of this.#tree(1)) {
      const values = this.#decode(record.payload)
      if (
        values[0] === 'table'
        && typeof values[1] === 'string'
        && typeof values[3] === 'number'
        && typeof values[4] === 'string'
      ) {
        this.tables.set(values[1], schema(values[4], values[3]))
      }
      else if (
        this.#encoding === 1
        && values[0] === 'index'
        && typeof values[1] === 'string'
        && typeof values[3] === 'number'
        && values[3] > 0
      ) {
        if (typeof values[4] === 'string') {
          const index = indexDef(values[4])
          if (index !== undefined)
            this.#indexes.push({ root: values[3], ...index })
        }
        else if (values[4] === null && typeof values[2] === 'string') {
          autoindexes.push({ name: values[1], table: values[2], root: values[3] })
        }
      }
    }
    if (this.#encoding === 1 && autoindexes.length > 0) {
      const byTable = new Map<string, { slot: number, root: number }[]>()
      for (const entry of autoindexes) {
        const prefix = `sqlite_autoindex_${entry.table}_`
        if (!entry.name.startsWith(prefix))
          continue
        const suffix = entry.name.slice(prefix.length)
        if (!/^[1-9]\d*$/.test(suffix))
          continue
        const list = byTable.get(entry.table) ?? []
        list.push({ slot: Number(suffix), root: entry.root })
        byTable.set(entry.table, list)
      }
      for (const [tableName, entries] of byTable) {
        const table = this.tables.get(tableName)
        if (
          table === undefined
          || table.unsupported !== undefined
          || table.autoindexes === undefined
          || entries.length !== table.autoindexes.length
        ) {
          continue
        }
        for (const { slot, root } of entries) {
          const columns = table.autoindexes[slot - 1]
          if (columns !== undefined)
            this.#indexes.push({ root, table: tableName, columns })
        }
      }
    }
  }

  async #scanWal(
    file: ReadHandle,
    head: Buffer,
    little: boolean,
    salt: string,
    prior: WalIndex | undefined,
  ): Promise<WalIndex> {
    const size = (await file.stat()).size
    const index: WalIndex
      = prior !== undefined && prior.salt === salt && prior.offset <= size
        ? {
            salt,
            s0: prior.s0,
            s1: prior.s1,
            pages: prior.pages,
            pending: new Map(prior.pending),
            overlay: prior.overlay,
            offset: prior.offset,
          }
        : {
            salt,
            s0: 0,
            s1: 0,
            pages: this.#pages,
            pending: new Map(),
            overlay: new Map(),
            offset: 32,
          }
    let { s0, s1 } = index
    const checksum = (data: Buffer): void => {
      for (let i = 0; i < data.length; i += 8) {
        const a = little ? data.readUInt32LE(i) : data.readUInt32BE(i)
        const b = little ? data.readUInt32LE(i + 4) : data.readUInt32BE(i + 4)
        s0 = (s0 + a + s1) >>> 0
        s1 = (s1 + b + s0) >>> 0
      }
    }
    if (index.offset === 32) {
      checksum(head.subarray(0, 24))
      if (s0 !== head.readUInt32BE(24) || s1 !== head.readUInt32BE(28))
        fail('SQLite WAL header checksum mismatch')
    }
    const frameSize = 24 + this.#pageSize
    const batchFrames = Math.max(1, Math.floor(262144 / frameSize))
    const saltSlice = head.subarray(16, 24)
    for (
      let offset = index.offset;
      offset + frameSize <= size;
    ) {
      const available = Math.floor((size - offset) / frameSize)
      const count = Math.min(available, batchFrames)
      const batch = await this.#read(file, offset, count * frameSize)
      let stopped = false
      for (let i = 0; i < count; i++) {
        const frameOffset = offset + i * frameSize
        const frame = batch.subarray(i * frameSize, (i + 1) * frameSize)
        if (!frame.subarray(8, 16).equals(saltSlice)) {
          stopped = true
          break // Stale frames after a WAL reset are not part of this transaction.
        }
        checksum(frame.subarray(0, 8))
        checksum(frame.subarray(24))
        if (s0 !== frame.readUInt32BE(16) || s1 !== frame.readUInt32BE(20)) {
          stopped = true
          break // Stop at the first incomplete/invalid transaction.
        }
        const page = frame.readUInt32BE(0)
        if (page === 0)
          fail('invalid WAL page number')
        index.pending.set(page, frameOffset + 24)
        const commitSize = frame.readUInt32BE(4)
        if (commitSize) {
          for (const [key, value] of index.pending) index.overlay.set(key, value)
          index.pending.clear()
          index.pages = commitSize
        }
        index.offset = frameOffset + frameSize
      }
      if (stopped)
        break
      offset += count * frameSize
    }
    index.s0 = s0
    index.s1 = s1
    return index
  }

  async #loadWal(): Promise<void> {
    const file = this.#wal!
    const size = (await file.stat()).size
    if (size === 0)
      return
    if (size < 32)
      throw new SessionError('PartialParse', 'incomplete SQLite WAL header')
    const head = await this.#read(file, 0, 32)
    const magic = head.readUInt32BE(0)
    if (
      (magic !== 0x377F0682 && magic !== 0x377F0683)
      || head.readUInt32BE(4) !== 3007000
      || head.readUInt32BE(8) !== this.#pageSize
    ) {
      fail('unsupported SQLite WAL header')
    }
    const salt = head.subarray(16, 24).toString('hex')
    const prior = walIndexes.get(this.#path) ?? Promise.resolve(undefined)
    const built = prior.then(async index => this.#scanWal(file, head, magic === 0x377F0682, salt, index))
    walIndexes.set(this.#path, built)
    if (walIndexes.size > 8)
      walIndexes.delete(walIndexes.keys().next().value!)
    const index = await built.catch((error: unknown) => {
      if (walIndexes.get(this.#path) === built)
        walIndexes.delete(this.#path)
      throw error
    })
    this.#overlay = new Map(index.overlay)
    this.#pages = index.pages
    for (const page of this.#overlay.keys()) {
      if (page > this.#pages)
        this.#overlay.delete(page)
    }
  }

  async #page(number: number): Promise<Buffer> {
    this.#options.signal?.throwIfAborted()
    if (!Number.isSafeInteger(number) || number <= 0 || number > this.#pages)
      fail('SQLite page out of bounds')
    const cached = this.#cache.get(number)
    if (cached)
      return cached
    const offset = this.#overlay.get(number)
    const page = await this.#read(
      offset === undefined ? this.#db : this.#wal!,
      offset ?? (number - 1) * this.#pageSize,
      this.#pageSize,
    )
    if (
      this.#cache.size
      >= Math.max(1, Math.floor((1024 * 1024) / this.#pageSize))
    ) {
      this.#cache.delete(this.#cache.keys().next().value!)
    }
    this.#cache.set(number, page)
    return page
  }

  async* #tree(
    root: number,
    visited = new Set<number>(),
    depth = 0,
  ): AsyncGenerator<{ rowid: number | bigint, payload: Buffer }> {
    if (visited.has(root) || depth > 64)
      fail('cyclic or excessive SQLite btree')
    visited.add(root)
    const page = await this.#page(root)
    const h = root === 1 ? 100 : 0
    const kind = page[h]
    if (kind !== 5 && kind !== 13) {
      throw new SessionError(
        'UnsupportedSchema',
        'expected SQLite rowid table btree',
      )
    }
    const count = page.readUInt16BE(h + 3)
    const interior = kind === 5
    const pointerStart = h + (interior ? 12 : 8)
    if (pointerStart + count * 2 > this.#usable)
      fail('invalid btree cell count')
    for (let i = 0; i < count; i++) {
      this.#options.signal?.throwIfAborted()
      const cell = page.readUInt16BE(pointerStart + i * 2)
      if (cell < pointerStart + count * 2 || cell >= this.#usable)
        fail('invalid btree cell pointer')
      if (interior) {
        yield* this.#tree(page.readUInt32BE(cell), visited, depth + 1)
        continue
      }
      const [length, keyOffset] = varint(page, cell)
      const [id, body] = varint(page, keyOffset)
      yield {
        rowid: safe(BigInt.asIntN(64, id)),
        payload: await this.#payload(page, body, unsigned(length), false),
      }
    }
    if (interior)
      yield* this.#tree(page.readUInt32BE(h + 8), visited, depth + 1)
  }

  /** Local payload plus its overflow chain; index and table cells share bounds except maxLocal. */
  async #payload(page: Buffer, offset: number, total: number, index: boolean): Promise<Buffer> {
    if (total > positiveLimit(this.#options.maxRecordBytes, 16 * 1024 * 1024)) {
      throw new SessionError(
        'CorruptedSession',
        'SQLite record exceeds maxRecordBytes',
      )
    }
    const maxLocal
      = index
        ? Math.floor(((this.#usable - 12) * 64) / 255) - 23
        : this.#usable - 35
    const minLocal = Math.floor(((this.#usable - 12) * 32) / 255) - 23
    let local = total
    if (total > maxLocal) {
      local = minLocal + ((total - minLocal) % (this.#usable - 4))
      if (local > maxLocal)
        local = minLocal
    }
    if (offset + local + (local < total ? 4 : 0) > this.#usable)
      fail('truncated btree payload')
    let remaining = total - local
    if (!remaining)
      return Buffer.from(page.subarray(offset, offset + local))
    const out = Buffer.allocUnsafe(total)
    page.copy(out, 0, offset, offset + local)
    let cursor = local
    let overflow = page.readUInt32BE(offset + local)
    let prevOverflow = -2
    const seen = new Set<number>()
    const payloadPerPage = this.#usable - 4
    const scratch = this.#overflowScratch ??= Buffer.allocUnsafe(Math.max(this.#pageSize, 65536))
    const maxRunPages = Math.max(1, Math.floor(scratch.length / this.#pageSize))
    let runStart = 0
    let runLen = 0
    while (remaining) {
      this.#options.signal?.throwIfAborted()
      if (!Number.isSafeInteger(overflow) || overflow <= 0 || overflow > this.#pages)
        fail('SQLite page out of bounds')
      if (seen.has(overflow))
        fail('cyclic SQLite overflow chain')
      seen.add(overflow)
      const walOffset = this.#overlay.get(overflow)
      let pageStart: number
      if (walOffset !== undefined) {
        runStart = 0
        runLen = 0
        await this.#readInto(this.#wal!, walOffset, scratch, 0, this.#pageSize)
        pageStart = 0
      }
      else if (overflow >= runStart && overflow < runStart + runLen) {
        pageStart = (overflow - runStart) * this.#pageSize
      }
      else {
        const neededPages = Math.ceil(remaining / payloadPerPage)
        const want = overflow === prevOverflow + 1 && neededPages > 1 && overflow <= this.#mainPages
          ? Math.min(maxRunPages, neededPages, this.#mainPages - overflow + 1)
          : 1
        await this.#readInto(this.#db, (overflow - 1) * this.#pageSize, scratch, 0, want * this.#pageSize)
        runStart = overflow
        runLen = want
        pageStart = 0
      }
      prevOverflow = overflow
      overflow = scratch.readUInt32BE(pageStart)
      const take = Math.min(remaining, payloadPerPage)
      scratch.copy(out, cursor, pageStart + 4, pageStart + 4 + take)
      cursor += take
      remaining -= take
    }
    if (overflow)
      fail('excess SQLite overflow chain')
    return out
  }

  /** Index cells open with a payload-length varint, like table cells but without the rowid. */
  async #indexRecord(page: Buffer, offset: number): Promise<Buffer> {
    const [length, start] = varint(page, offset)
    return this.#payload(page, start, unsigned(length), true)
  }

  async* #indexTree(
    root: number,
    compare: (key: readonly unknown[]) => number,
    minLength: number,
    visited: Set<number>,
    depth = 0,
  ): AsyncGenerator<number | bigint> {
    if (visited.has(root) || depth > 64)
      fail('cyclic or excessive SQLite btree')
    visited.add(root)
    const page = await this.#page(root)
    const h = root === 1 ? 100 : 0
    const kind = page[h]
    if (kind !== 2 && kind !== 10) {
      throw new SessionError(
        'UnsupportedSchema',
        'expected SQLite index btree',
      )
    }
    const interior = kind === 2
    const count = page.readUInt16BE(h + 3)
    const pointerStart = h + (interior ? 12 : 8)
    const pointerEnd = pointerStart + count * 2
    if (pointerEnd > this.#usable)
      fail('invalid btree cell count')
    const readCell = (index: number): number => {
      this.#options.signal?.throwIfAborted()
      const cell = page.readUInt16BE(pointerStart + index * 2)
      if (cell < pointerEnd || cell >= this.#usable)
        fail('invalid btree cell pointer')
      return cell
    }
    const readKey = async (cell: number): Promise<unknown[]> =>
      this.#decode(await this.#indexRecord(page, interior ? cell + 4 : cell))
    let low = 0
    let high = count
    let lowCell = 0
    let lowKey: unknown[] | undefined
    let lowCmp = 0
    while (low < high) {
      const mid = (low + high) >>> 1
      const cell = readCell(mid)
      const key = await readKey(cell)
      const cmp = compare(key)
      if (cmp < 0) {
        low = mid + 1
      }
      else {
        high = mid
        lowCell = cell
        lowKey = key
        lowCmp = cmp
      }
    }
    if (interior) {
      for (let i = low; i < count; i++) {
        const cell = i === low ? lowCell : readCell(i)
        const key = i === low ? lowKey! : await readKey(cell)
        const cmp = i === low ? lowCmp : compare(key)
        yield* this.#indexTree(
          page.readUInt32BE(cell),
          compare,
          minLength,
          visited,
          depth + 1,
        )
        if (cmp > 0)
          return
        if (cmp === 0 && key.length > minLength)
          yield key.at(-1) as number | bigint
      }
      yield* this.#indexTree(page.readUInt32BE(h + 8), compare, minLength, visited, depth + 1)
      return
    }
    for (let i = low; i < count; i++) {
      const key = i === low ? lowKey! : await readKey(readCell(i))
      const cmp = i === low ? lowCmp : compare(key)
      if (cmp > 0)
        return
      if (cmp === 0 && key.length > minLength)
        yield key.at(-1) as number | bigint
    }
  }

  async #cellById(
    root: number,
    target: bigint,
    depth = 0,
  ): Promise<{ rowid: number | bigint, payload: Buffer } | undefined> {
    if (depth > 64)
      fail('cyclic or excessive SQLite btree')
    const page = await this.#page(root)
    const h = root === 1 ? 100 : 0
    const kind = page[h]
    if (kind !== 5 && kind !== 13) {
      throw new SessionError(
        'UnsupportedSchema',
        'expected SQLite rowid table btree',
      )
    }
    const count = page.readUInt16BE(h + 3)
    const interior = kind === 5
    const pointerStart = h + (interior ? 12 : 8)
    const pointerEnd = pointerStart + count * 2
    if (pointerEnd > this.#usable)
      fail('invalid btree cell count')
    const readCell = (index: number): number => {
      this.#options.signal?.throwIfAborted()
      const cell = page.readUInt16BE(pointerStart + index * 2)
      if (cell < pointerEnd || cell >= this.#usable)
        fail('invalid btree cell pointer')
      return cell
    }
    if (interior) {
      let low = 0
      let high = count
      let matchedCell = 0
      while (low < high) {
        const mid = (low + high) >>> 1
        const cell = readCell(mid)
        const [rawSeparator] = varint(page, cell + 4)
        const separator = BigInt.asIntN(64, rawSeparator)
        if (separator < target) {
          low = mid + 1
        }
        else {
          high = mid
          matchedCell = cell
        }
      }
      return this.#cellById(
        low < count ? page.readUInt32BE(matchedCell) : page.readUInt32BE(h + 8),
        target,
        depth + 1,
      )
    }
    let low = 0
    let high = count - 1
    while (low <= high) {
      const mid = (low + high) >>> 1
      const cell = readCell(mid)
      const [length, keyOffset] = varint(page, cell)
      const [rawId, body] = varint(page, keyOffset)
      const id = BigInt.asIntN(64, rawId)
      if (id === target)
        return { rowid: safe(id), payload: await this.#payload(page, body, unsigned(length), false) }
      if (id < target)
        low = mid + 1
      else
        high = mid - 1
    }
    return undefined
  }

  #decode(payload: Buffer): unknown[] {
    const [headerLength, start] = varint(payload, 0)
    const end = unsigned(headerLength)
    if (end > payload.length || end < start)
      fail('invalid SQLite record header')
    const types: number[] = []
    for (let cursor = start; cursor < end;) {
      const [type, next] = varint(payload, cursor)
      if (next > end)
        fail('invalid serial type')
      types.push(unsigned(type))
      cursor = next
    }
    const values: unknown[] = []
    let cursor = end
    for (const type of types) {
      const length = serialLength(type)
      if (cursor + length > payload.length)
        fail('truncated SQLite record value')
      const data = payload.subarray(cursor, cursor + length)
      cursor += length
      if (type === 0) {
        values.push(null)
      }
      else if (type <= 6) {
        let integer = 0n
        for (const b of data) integer = (integer << 8n) | BigInt(b)
        if (data[0]! & 128)
          integer -= 1n << BigInt(length * 8)
        values.push(safe(integer))
      }
      else if (type === 7) {
        values.push(data.readDoubleBE(0))
      }
      else if (type === 8 || type === 9) {
        values.push(type - 8)
      }
      else if (type === 10 || type === 11) {
        fail('reserved SQLite serial type')
      }
      else if (type % 2 === 0) {
        values.push(Buffer.from(data))
      }
      else {
        try {
          values.push(this.#decoder.decode(data))
        }
        catch {
          values.push(Buffer.from(data))
        }
      }
    }
    return values
  }

  columns(table: string): readonly string[] {
    return this.tables.get(table)?.columns ?? []
  }

  #rowOf(table: Table, rowid: number | bigint, payload: Buffer): Row {
    const values = this.#decode(payload)
    const row: Row = {}
    for (let i = 0; i < table.columns.length; i++) {
      let value = values[i]
      if (i >= values.length) {
        const fallback = table.defaults[i]!
        if ('unsupported' in fallback)
          throw new SessionError('UnsupportedSchema', fallback.unsupported)
        value = fallback.value
      }
      Object.defineProperty(row, table.columns[i]!, {
        value: i === table.integerKey && value === null ? rowid : value,
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    return row
  }

  async* rows(name: string): AsyncGenerator<Row> {
    const table = this.tables.get(name)
    if (!table)
      return
    if (table.unsupported !== undefined || !table.root) {
      throw new SessionError(
        'UnsupportedSchema',
        `${name}: ${table.unsupported ?? 'table has no btree'}`,
      )
    }
    for await (const record of this.#tree(table.root))
      yield this.#rowOf(table, record.rowid, record.payload)
  }

  /** Native indexes on this table with plain ascending BINARY columns; other definitions are skipped. */
  indexes(table: string): Index[] {
    return this.#indexes.filter(index => index.table === table)
  }

  /** Rowids whose leading index columns equal the prefix, in index order. */
  async rowIds(index: Index, prefix: readonly unknown[]): Promise<readonly (number | bigint)[]> {
    const ids: (number | bigint)[] = []
    for await (const id of this.#indexTree(index.root, key => comparePrefix(key, prefix), prefix.length, new Set()))
      ids.push(id)
    return ids
  }

  /** Rowids whose leading TEXT index column starts with the UTF-8 prefix, in index order. */
  async rowIdsByPrefix(index: Index, prefix: string): Promise<readonly (number | bigint)[]> {
    if (this.#encoding !== 1) {
      throw new SessionError(
        'UnsupportedSchema',
        'prefix index seeks require UTF-8 SQLite encoding',
      )
    }
    const lower = Buffer.from(prefix, 'utf8')
    const upper = prefixUpperBound(lower)
    const compare = (key: readonly unknown[]): number => {
      if (key.length < 2)
        return -1
      const value = key[0]
      const valueRank = rank(value)
      if (valueRank < 2)
        return -1
      if (valueRank > 2)
        return 1
      const bytes = Buffer.from(value as string, 'utf8')
      if (Buffer.compare(bytes, lower) < 0)
        return -1
      if (upper !== undefined && Buffer.compare(bytes, upper) >= 0)
        return 1
      return 0
    }
    const ids: (number | bigint)[] = []
    for await (const id of this.#indexTree(index.root, compare, 1, new Set()))
      ids.push(id)
    return ids
  }

  async rowById(name: string, rowid: number | bigint): Promise<Row | undefined> {
    const table = this.tables.get(name)
    if (!table)
      return undefined
    if (table.unsupported !== undefined || !table.root) {
      throw new SessionError(
        'UnsupportedSchema',
        `${name}: ${table.unsupported ?? 'table has no btree'}`,
      )
    }
    const cell = await this.#cellById(
      table.root,
      typeof rowid === 'bigint' ? rowid : BigInt(rowid),
    )
    return cell === undefined ? undefined : this.#rowOf(table, cell.rowid, cell.payload)
  }

  /** Files whose fingerprints moved since open; a nonempty result means delivered rows may span inconsistent snapshots. */
  async changedPaths(): Promise<readonly string[]> {
    // The WAL overlay is frozen at open, so appended frames are never read;
    // only a checkpoint or rollback journal can move evidence mid-read.
    const checked = [this.#path, `${this.#path}-journal`]
    const now = await Promise.all(checked.map(fingerprint))
    return checked.filter(
      (path, index) => now[index]!.tag !== this.#fingerprints.get(path),
    )
  }

  async close(verify = true): Promise<void> {
    if (this.#closed)
      return
    this.#closed = true
    try {
      if (verify) {
        const changed = await this.changedPaths()
        if (changed.length !== 0) {
          throw new SessionError(
            'PartialParse',
            `SQLite store changed during reading: ${changed.join(', ')}; retry a quiescent source`,
          )
        }
      }
    }
    finally {
      await Promise.all([this.#db.close(), this.#wal?.close()])
      this.#cache.clear()
      this.#overflowScratch = undefined
    }
  }
}
export async function selectRows(
  db: SqliteReader,
  table: string,
  column: string,
  value: string,
  signal?: AbortSignal,
): Promise<Row[]> {
  const index = db.indexes(table).find(candidate => candidate.columns[0] === column)
  if (index !== undefined) {
    const found: { rowid: number | bigint, row: Row }[] = []
    for (const rowid of await db.rowIds(index, [value])) {
      signal?.throwIfAborted()
      const row = await db.rowById(table, rowid)
      if (row !== undefined)
        found.push({ rowid, row })
    }
    found.sort((a, b) => (a.rowid < b.rowid ? -1 : a.rowid > b.rowid ? 1 : 0))
    return found.map(entry => entry.row)
  }
  const rows: Row[] = []
  for await (const row of db.rows(table)) {
    signal?.throwIfAborted()
    if (row[column] === value)
      rows.push(row)
  }
  return rows
}
export function binarySafe(value: unknown): unknown {
  if (Buffer.isBuffer(value))
    return { native_bytes: [...value] }
  if (typeof value === 'bigint')
    return { native_integer: value.toString() }
  if (Array.isArray(value))
    return value.map(binarySafe)
  if (typeof value === 'object' && value !== null) {
    let copied: Record<string, unknown> | undefined
    const source = value as Record<string, unknown>
    for (const key of Object.keys(source)) {
      const item = source[key]
      const converted = binarySafe(item)
      if (converted !== item) {
        copied ??= { ...source }
        copied[key] = converted
      }
    }
    return copied ?? source
  }
  return value
}
export function decodeValue(value: unknown): {
  native: unknown
  text?: string
  bytes?: readonly number[]
  malformed?: boolean
} {
  if (typeof value !== 'string' && !Buffer.isBuffer(value))
    return { native: binarySafe(value) }
  let text: string
  try {
    text
      = typeof value === 'string'
        ? value
        : utf8Decoder.decode(value)
  }
  catch {
    return {
      native: { native_bytes: [...(value as Buffer)] },
      bytes: [...(value as Buffer)],
      malformed: true,
    }
  }
  try {
    return { native: JSON.parse(text) as unknown, text }
  }
  catch {
    return { native: text, text, malformed: true }
  }
}

import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { it } from 'node:test'

import { SessionError, sessions } from '../src/index.ts'
import { binarySafe, SqliteReader } from '../src/shared/sqlite.ts'
import { cases } from './oracle.ts'

async function directory(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'huihua-sqlite-'))
  t.after(async () => rm(root, { recursive: true, force: true }))
  return root
}

void it('preserves columns named __proto__ as evidence', async (t) => {
  const path = join(await directory(t), 'names.db')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE names ("__proto__" TEXT); INSERT INTO names VALUES (\'evidence\')')
  db.close()
  const reader = await SqliteReader.open(path)
  try {
    const rows = []
    for await (const row of reader.rows('names')) rows.push(row)
    assert.ok(rows[0])
    assert.equal(Object.getOwnPropertyDescriptor(rows[0], '__proto__')?.value as unknown, 'evidence')
    assert.ok(Object.hasOwn(rows[0], '__proto__'))
  }
  finally { await reader.close() }
})
function hasCode(code: string) {
  return (error: unknown) =>
    error instanceof SessionError && error.code === code
}
void it('OpenCode reads the part table once per selected session while preserving ordered parts and orphans', async (t) => {
  const rows = t.mock.method(SqliteReader.prototype, 'rows')
  const path = join(await directory(t), 'parts.db')
  const producer = new DatabaseSync(path)
  producer.exec(await readFile(resolve('fixtures/opencode/simple.sql'), 'utf8'))
  producer.exec(`INSERT INTO message VALUES ('m2','session-1',1767225601000,'{"role":"assistant"}'), ('foreign','other',0,'{}');
    INSERT INTO part VALUES ('p2','m2','session-1',0,'{"type":"text","text":"second"}'), ('orphan','missing','session-1',0,'{}'), ('foreign','foreign','other',0,'{}');`)
  producer.close()
  const session = await sessions.parse('opencode', { path, format: 'opencode_sqlite', id: 'session-1', locator: { id: 'session-1' } })
  assert.deepEqual(session.records.filter(r => r.source.table === 'part').map(r => (r.native as { id: string }).id), ['p0', 'p2', 'orphan'])
  assert.ok(session.diagnostics.some(d => d.message.includes('orphan part')))
  assert.equal(rows.mock.calls.filter(call => call.arguments[0] === 'part').length, 1)
  assert.equal(rows.mock.calls.filter(call => call.arguments[0] === 'message').length, 1)
})
void it('scan preserves database rows yielded before an invalid session identity', async (t) => {
  const path = join(await directory(t), 'partial.db')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE session(id); INSERT INTO session VALUES (\'retained\'), (42), (\'unread\');')
  db.close()
  const before = await readFile(path)
  const result = await sessions.scan({ providers: ['opencode'], roots: { opencode: [path] } })
  assert.deepEqual(result.refs.map(ref => ref.id), ['retained'])
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0]!.code, 'UnsupportedSchema')
  assert.equal(result.failures[0]!.scope, 'source')
  assert.deepEqual(result.failures[0]!.source, { path, format: 'opencode_sqlite' })
  assert.deepEqual(await readFile(path), before)
})
void it('shared SQLite scans preserve rows before a bad identity and continue other stores', async (t) => {
  const path = join(await directory(t), 'partial.db')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE sessions(id); CREATE TABLE messages(id, session_id, role, content); INSERT INTO sessions VALUES (\'retained\'), (42);')
  db.close()
  const result = await sessions.scan({ providers: ['hermes'], roots: { hermes: [path, resolve('fixtures/hermes/sessions.db')] } })
  assert.ok(result.refs.some(ref => ref.id === 'retained'))
  assert.ok(result.refs.some(ref => ref.source.path === resolve('fixtures/hermes/sessions.db')))
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0]!.source?.path, path)
  assert.equal(result.failures[0]!.code, 'UnsupportedSchema')
})
void it('scanStream closes database readers on early return and cancellation', async (t) => {
  const close = t.mock.method(SqliteReader.prototype, 'close')
  const options = { providers: ['opencode'], roots: { opencode: [resolve('fixtures/opencode/simple.db')] } }
  const early = sessions.scanStream(options)
  assert.equal((await early.next()).value?.type, 'ref')
  assert.equal(close.mock.callCount(), 0)
  await early.return(undefined)
  assert.equal(close.mock.callCount(), 1)
  const controller = new AbortController()
  const cancelled = sessions.scanStream({ ...options, signal: controller.signal })
  assert.equal((await cancelled.next()).value?.type, 'ref')
  const reason = new Error('stop database scan')
  controller.abort(reason)
  await assert.rejects(cancelled.next(), error => error === reason)
  assert.equal(close.mock.callCount(), 2)
})
void it('Cursor scan retains its prefix when changed-store validation fails on close', async (t) => {
  const path = join(await directory(t), 'state.vscdb')
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  db.exec('CREATE TABLE cursorDiskKV(key TEXT, value TEXT); INSERT INTO cursorDiskKV VALUES (\'composerData:retained\', \'{}\');')
  const events = []
  for await (const event of sessions.scanStream({ providers: ['cursor'], roots: { cursor: [path, resolve('fixtures/cursor/simple.jsonl')] } })) {
    events.push(event)
    if (event.type === 'ref' && event.ref.source.path === path)
      db.exec('UPDATE cursorDiskKV SET value = \'{"name":"changed"}\'')
  }
  assert.equal(events.filter(event => event.type === 'ref').length, 2)
  const failures = events.flatMap(event => event.type === 'failure' ? [event.failure] : [])
  assert.equal(failures.length, 1)
  assert.equal(failures[0]!.code, 'PartialParse')
  assert.deepEqual(failures[0]!.source, { path, format: 'cursor_sqlite' })
})
function oracleRows(db: DatabaseSync, table: string) {
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
  const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all().map(row => String(row.name))
  // Node 22.18's SQLite binding truncates TEXT at NUL; JSON quoting preserves it across the binding.
  const selected = columns.map((name, i) => {
    const column = quote(name)
    return `typeof(${column}) AS "type${i}", CASE WHEN typeof(${column}) = 'text' THEN json_quote(${column}) ELSE ${column} END AS "value${i}"`
  })
  const statement = db.prepare(`SELECT ${selected.join(', ')} FROM ${quote(table)}`)
  statement.setReadBigInts(true)
  return statement.all().map(row => Object.fromEntries(columns.map((name, i) => {
    const value = row[`value${i}`]
    return [name, row[`type${i}`] === 'text'
      ? JSON.parse(String(value)) as unknown
      : typeof value === 'bigint' && Number.isSafeInteger(Number(value))
        ? Number(value)
        : value instanceof Uint8Array
          ? Buffer.from(value)
          : value]
  })))
}
void it('SQLite native DDL comments cannot change columns, defaults or decoded rows', async (t) => {
  const path = join(await directory(t), 'commented.db')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE nodes (
    row_id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    node_id INTEGER NOT NULL, -- node_id within this session's forest (, GENERATED
    parent_node_id INTEGER, /* commas, quotes ' ) WITHOUT ROWID */
    chat_message TEXT,
    created_at REAL,
    "literal--/*()*/" TEXT DEFAULT 'text--/*()*/ WITHOUT ROWID GENERATED'
  ); INSERT INTO nodes VALUES (1, 'native', 7, 3, '{"role":"user"}', 1000, 'unchanged');
  ALTER TABLE nodes ADD COLUMN extra TEXT /* DEFAULT 42 */ DEFAULT 'kept--/*value*/';`)
  const expected = oracleRows(db, 'nodes')
  const columns = Object.keys(expected[0]!)
  db.close()
  const before = await readFile(path)
  const reader = await SqliteReader.open(path)
  try {
    assert.deepEqual(reader.columns('nodes'), columns)
    const rows = []
    for await (const row of reader.rows('nodes')) rows.push(row)
    assert.deepEqual(rows, expected)
  }
  finally { await reader.close() }
  assert.deepEqual(await readFile(path), before)
})
void it('SQLite oracle preserves NUL text and distinguishes blobs, integers and null', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE "quoted""table" ("__proto__" TEXT, empty TEXT, b BLOB, n INTEGER, missing TEXT)')
    db.prepare('INSERT INTO "quoted""table" VALUES (?, ?, ?, ?, ?)').run('\0json:before\0after😀', '', Buffer.from([0, 255]), 9007199254740993n, null)
    assert.deepEqual(oracleRows(db, 'quoted"table'), [{
      ['__proto__']: '\0json:before\0after😀',
      empty: '',
      b: Buffer.from([0, 255]),
      n: 9007199254740993n,
      missing: null,
    }])
  }
  finally {
    db.close()
  }
})
for (const fixture of (await cases()).filter(c => /\.(?:db|sqlite)$/.test(c.path))) {
  void it(`${fixture.path}: rows agree with independent SQLite engine and SQL source`, async () => {
    const path = resolve('fixtures', fixture.path)
    const sqlPath = path.replace(/\.(?:db|sqlite)$/, '.sql')
    const oracle = new DatabaseSync(':memory:')
    oracle.exec(await readFile(sqlPath, 'utf8'))
    const reader = await SqliteReader.open(path)
    try {
      for (const name of reader.tables.keys()) {
        const expected = oracleRows(oracle, name)
        const actual = []
        for await (const row of reader.rows(name)) actual.push(row)
        assert.deepEqual(actual, expected, name)
      }
    }
    finally {
      await reader.close()
      oracle.close()
    }
  })
}
void it('committed WAL overlays are visible, uncommitted transactions are excluded, source files unchanged', async (t) => {
  const root = await directory(t)
  const path = join(root, 'state.vscdb')
  const db = new DatabaseSync(path)
  t.after(() => {
    db.close()
  })
  db.exec(
    `PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY,value TEXT); INSERT INTO cursorDiskKV VALUES('composerData:wal-session','{"name":"WAL-only","fullConversationHeadersOnly":[{"bubbleId":"b"}]}'); INSERT INTO cursorDiskKV VALUES('bubbleId:wal-session:b','{"type":1,"text":"committed in WAL"}'); BEGIN; INSERT INTO cursorDiskKV VALUES('composerData:uncommitted','{}');`,
  )
  const names = await readdir(root)
  const before = new Map(
    await Promise.all(
      names.map(
        async name => [name, await readFile(join(root, name))] as const,
      ),
    ),
  )
  const { refs } = await sessions.scan({
    providers: ['cursor'],
    roots: { cursor: [path] },
  })
  assert.deepEqual(
    refs.map(r => r.id),
    ['wal-session'],
  )
  const session = await sessions.read(refs[0]!)
  assert.ok(JSON.stringify(session).includes('committed in WAL'))
  assert.deepEqual(await readdir(root), names)
  for (const [name, data] of before)
    assert.deepEqual(await readFile(join(root, name)), data)
  db.exec('ROLLBACK')
})
void it('SQLite changed-store detection and nonempty rollback journal fail explicitly', async (t) => {
  const root = await directory(t)
  const path = join(root, 's.db')
  const db = new DatabaseSync(path)
  db.exec(
    'CREATE TABLE t(id INTEGER PRIMARY KEY,v TEXT); INSERT INTO t VALUES(1,\'before\');',
  )
  const reader = await SqliteReader.open(path)
  db.exec('UPDATE t SET v=\'after\'')
  assert.deepEqual(await reader.changedPaths(), [path])
  await assert.rejects(async () => reader.close(), hasCode('PartialParse'))
  db.close()
  await writeFile(`${path}-journal`, 'unresolved transaction')
  await assert.rejects(async () => SqliteReader.open(path), hasCode('PartialParse'))
})
void it('SQLite WAL appends after open are excluded as a consistent prefix, not a store change', async (t) => {
  const root = await directory(t)
  const path = join(root, 's.db')
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(id INTEGER PRIMARY KEY,v TEXT); INSERT INTO t VALUES(1,\'before\');',
  )
  const reader = await SqliteReader.open(path)
  db.exec('INSERT INTO t VALUES(2,\'after-open\')')
  const rows = []
  for await (const row of reader.rows('t')) rows.push(row)
  assert.deepEqual(rows.map(row => [row.id, row.v]), [[1, 'before']])
  assert.deepEqual(await reader.changedPaths(), [])
  await reader.close()
})
void it('SQLite reopen extends the WAL index so later commits stay visible', async (t) => {
  const root = await directory(t)
  const path = join(root, 's.db')
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(id INTEGER PRIMARY KEY,v TEXT); INSERT INTO t VALUES(1,\'one\');',
  )
  const first = await SqliteReader.open(path)
  db.exec('INSERT INTO t VALUES(2,\'two\')')
  const second = await SqliteReader.open(path)
  const rows = []
  for await (const row of second.rows('t')) rows.push(row)
  assert.deepEqual(rows.map(row => row.id), [1, 2])
  await first.close()
  await second.close()
})
for (const pageSize of [512, 4096, 65536]) {
  void it(`SQLite ${pageSize}-byte pages: interior trees, overflow chains, UTF-16 and 64-bit integers`, async (t) => {
    const root = await directory(t)
    const path = join(root, 's.db')
    const db = new DatabaseSync(path)
    db.exec(
      `PRAGMA page_size=${pageSize}; PRAGMA encoding='UTF-16be'; CREATE TABLE t(id INTEGER PRIMARY KEY,v TEXT,n INTEGER,b BLOB);`,
    )
    const stmt = db.prepare('INSERT INTO t VALUES(?,?,?,?)')
    const text = 'evidence😀'.repeat(300)
    db.exec('BEGIN')
    for (let i = 0; i < 100; i++)
      stmt.run(i, text, 9007199254740993n, Buffer.from([255, 0, 128]))
    db.exec('COMMIT')
    db.close()
    const reader = await SqliteReader.open(path)
    try {
      const rows = []
      for await (const row of reader.rows('t')) rows.push(row)
      assert.equal(rows.length, 100)
      assert.equal(rows[99]!.id, 99)
      assert.equal(rows[0]!.v, text)
      assert.equal(rows[0]!.n, 9007199254740993n)
      assert.deepEqual(rows[0]!.b, Buffer.from([255, 0, 128]))
      assert.deepEqual(binarySafe(rows[0]!.n), {
        native_integer: '9007199254740993',
      })
    }
    finally {
      await reader.close()
    }
  })
}
void it('unsupported table structures and record limits never produce a silent empty history', async (t) => {
  const root = await directory(t)
  const path = join(root, 's.db')
  const db = new DatabaseSync(path)
  db.exec(
    `CREATE TABLE t(id TEXT PRIMARY KEY,v TEXT) WITHOUT ROWID; INSERT INTO t VALUES('s','data'); CREATE TABLE big(id INTEGER PRIMARY KEY,v TEXT); INSERT INTO big VALUES(1,'${
      'x'.repeat(3000)
    }');`,
  )
  db.close()
  const reader = await SqliteReader.open(path, { maxRecordBytes: 1024 })
  try {
    await assert.rejects(async () => {
      for await (const row of reader.rows('t')) void row
    }, hasCode('UnsupportedSchema'))
    await assert.rejects(async () => {
      for await (const row of reader.rows('big')) void row
    }, hasCode('CorruptedSession'))
  }
  finally {
    await reader.close()
  }
})
void it('empty databases are empty and invalid headers are reported', async (t) => {
  const root = await directory(t)
  const path = join(root, 's.db')
  const db = new DatabaseSync(path)
  db.exec('PRAGMA user_version=1')
  db.close()
  assert.deepEqual(
    await sessions.scan({
      providers: ['cursor', 'opencode'],
      roots: { cursor: [path], opencode: [path] },
    }),
    { refs: [], failures: [] },
  )
  await writeFile(path, Buffer.alloc(100))
  await assert.rejects(
    async () => SqliteReader.open(path),
    hasCode('UnsupportedSchema'),
  )
})

void it('added columns retain native defaults in pre-migration rows', async (t) => {
  const root = await directory(t)
  const path = join(root, 'defaults.db')
  const db = new DatabaseSync(path)
  db.exec(
    'CREATE TABLE t(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO t VALUES(1,\'old\'); ALTER TABLE t ADD COLUMN count INTEGER DEFAULT 7; ALTER TABLE t ADD COLUMN label TEXT DEFAULT \'native\';',
  )
  const expected = db
    .prepare('SELECT * FROM t')
    .all()
    .map(row => ({ ...row }))
  db.close()
  const reader = await SqliteReader.open(path)
  try {
    const actual = []
    for await (const row of reader.rows('t')) actual.push(row)
    assert.deepEqual(actual, expected)
  }
  finally {
    await reader.close()
  }
})

void it('native indexes seek session rows without a full table scan', async (t) => {
  const path = join(await directory(t), 'indexed.db')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE t(id INTEGER PRIMARY KEY, session_id, seq, payload TEXT);
    CREATE INDEX idx_session ON t(session_id);
    INSERT INTO t VALUES (1,'a',1,'one'),(2,'b',1,'skip'),(3,'a',2,'two'),(4,NULL,1,'null-session'),(5,'a',3,'three'),(6,'a',4,'four'),(7,42,1,'numeric');`)
  const expected = db.prepare('SELECT * FROM t WHERE session_id = \'a\'').all().map(row => ({ ...row }))
  db.close()
  const reader = await SqliteReader.open(path)
  try {
    const indexes = reader.indexes('t')
    assert.equal(indexes.length, 1)
    assert.deepEqual(indexes[0]!.columns, ['session_id'])
    const ids = await reader.rowIds(indexes[0]!, ['a'])
    const sought = []
    for (const rowid of ids) sought.push(await reader.rowById('t', rowid))
    assert.deepEqual(sought, expected)
    assert.equal(await reader.rowById('t', 999), undefined)
  }
  finally { await reader.close() }
})

void it('composite indexes answer leading-column and deeper prefix seeks', async (t) => {
  const path = join(await directory(t), 'composite.db')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE t(id INTEGER PRIMARY KEY, session_id TEXT, seq INTEGER, payload TEXT);
    CREATE INDEX idx_session_seq ON t(session_id, seq);
    INSERT INTO t VALUES (1,'a',2,'second'),(2,'a',1,'first'),(3,'b',1,'skip'),(4,'a',3,'third'),(5,'a',2,'dup');`)
  const sessionRows = db.prepare('SELECT * FROM t WHERE session_id = \'a\'').all().map(row => ({ ...row }))
  const deepRows = db.prepare('SELECT * FROM t WHERE session_id = \'a\' AND seq = 2').all().map(row => ({ ...row }))
  db.close()
  const reader = await SqliteReader.open(path)
  try {
    const index = reader.indexes('t').find(candidate => candidate.columns.length === 2)
    assert.ok(index)
    const all = []
    for (const rowid of await reader.rowIds(index, ['a']))
      all.push(await reader.rowById('t', rowid))
    assert.deepEqual(all, sessionRows)
    assert.deepEqual(all.map(row => row.id), [2, 1, 5, 4])
    const deep = []
    for (const rowid of await reader.rowIds(index, ['a', 2]))
      deep.push(await reader.rowById('t', rowid))
    assert.deepEqual(deep, deepRows)
    assert.deepEqual(await reader.rowIds(index, ['missing']), [])
  }
  finally { await reader.close() }
})

void it('index definitions outside the supported subset are skipped', async (t) => {
  const path = join(await directory(t), 'unsupported-indexes.db')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE t(id INTEGER PRIMARY KEY, session_id TEXT, seq INTEGER, payload TEXT);
    CREATE INDEX partial ON t(session_id) WHERE seq > 0;
    CREATE INDEX descending ON t(session_id DESC);
    CREATE INDEX collated ON t(session_id COLLATE NOCASE);
    CREATE INDEX expression ON t(session_id || '');
    CREATE INDEX supported ON t(session_id);
    INSERT INTO t VALUES (1,'a',1,'row');`)
  db.close()
  const reader = await SqliteReader.open(path)
  try {
    assert.deepEqual(reader.indexes('t').map(index => index.columns), [['session_id']])
    const rows = []
    for await (const row of reader.rows('t')) rows.push(row)
    assert.equal(rows.length, 1)
  }
  finally { await reader.close() }
})

void it('index seeks prune across interior pages', async (t) => {
  const path = join(await directory(t), 'deep-index.db')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, session_id TEXT, payload TEXT); CREATE INDEX idx_session ON t(session_id);')
  const insert = db.prepare('INSERT INTO t(session_id, payload) VALUES (?, ?)')
  db.exec('BEGIN')
  for (let i = 0; i < 24000; i++)
    insert.run(`s${i % 500}`, `payload-${i}`)
  db.exec('COMMIT')
  const expected = db.prepare('SELECT * FROM t WHERE session_id = \'s250\' ORDER BY id').all().map(row => ({ ...row }))
  const absent = db.prepare('SELECT * FROM t WHERE session_id = \'s999\'').all()
  db.close()
  const reader = await SqliteReader.open(path)
  try {
    const index = reader.indexes('t')[0]!
    const found = []
    for (const rowid of await reader.rowIds(index, ['s250']))
      found.push(await reader.rowById('t', rowid))
    found.sort((a, b) => Number(a!.id) - Number(b!.id))
    assert.deepEqual(found, expected)
    assert.deepEqual(await reader.rowIds(index, ['s999']), [])
    assert.equal(absent.length, 0)
  }
  finally { await reader.close() }
})

void it('WAL-resident rows remain visible through index seeks', async (t) => {
  const path = join(await directory(t), 'wal-index.db')
  const producer = new DatabaseSync(path)
  producer.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE t(id INTEGER PRIMARY KEY, session_id TEXT, payload TEXT);
    CREATE INDEX idx_session ON t(session_id);
    INSERT INTO t VALUES (1,'a','main');`)
  producer.exec('INSERT INTO t VALUES (2,\'a\',\'wal-resident\'),(3,\'b\',\'other\')')
  const reader = await SqliteReader.open(path)
  try {
    const index = reader.indexes('t')[0]!
    const found = []
    for (const rowid of await reader.rowIds(index, ['a']))
      found.push(await reader.rowById('t', rowid))
    assert.deepEqual(found.map(row => row!.payload), ['main', 'wal-resident'])
  }
  finally {
    await reader.close()
    producer.close()
  }
})

void it('indexed Devin sessions parse identically to full-table scans', async (t) => {
  const root = await directory(t)
  const sql = await readFile(resolve('fixtures/devin/sessions.sql'), 'utf8')
  const parsed = []
  for (const [name, extra] of [
    ['plain.db', ''],
    ['indexed.db', 'CREATE INDEX idx_message_nodes_session ON message_nodes(session_id);'],
  ] as const) {
    const path = join(root, name)
    const producer = new DatabaseSync(path)
    producer.exec(sql + extra)
    producer.close()
    parsed.push(await sessions.parse('devin', { path, format: 'devin_sqlite', id: 'devin-session' }))
  }
  const normalize = (session: unknown) => JSON.parse(
    JSON.stringify(session).replaceAll(/huihua-sqlite-[^/]+\/(?:plain|indexed)\.db/g, 'sessions.db'),
  ) as unknown
  assert.deepEqual(normalize(parsed[0]), normalize(parsed[1]))
})

void it('autoindex registration maps plain PRIMARY KEY and UNIQUE constraints while skipping unsupported ones', async (t) => {
  const fixtureReader = await SqliteReader.open(resolve('fixtures/cursor/ide-current.db'))
  try {
    assert.deepEqual(fixtureReader.indexes('cursorDiskKV').map(index => index.columns), [['key']])
  }
  finally {
    await fixtureReader.close()
  }
  const path = join(await directory(t), 'autoindexes.db')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE cursor_pk(key TEXT PRIMARY KEY, value BLOB);
    CREATE TABLE rowid_alias(id INTEGER PRIMARY KEY, code TEXT UNIQUE);
    CREATE TABLE table_rowid_alias(id INTEGER, code TEXT UNIQUE, PRIMARY KEY (id));
    CREATE TABLE desc_and_collate(
      a TEXT COLLATE NOCASE PRIMARY KEY,
      b TEXT UNIQUE,
      c TEXT,
      d TEXT,
      CONSTRAINT uq_desc UNIQUE (c DESC),
      CONSTRAINT uq_plain UNIQUE (c, d)
    );
    CREATE TABLE inherited_collate(a TEXT COLLATE NOCASE, b TEXT, UNIQUE (a), UNIQUE (b));
    CREATE TABLE dedup_constraints(a TEXT PRIMARY KEY UNIQUE, b TEXT UNIQUE, UNIQUE (a));
    CREATE TABLE without_rowid(k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
    CREATE TABLE int_desc(id INTEGER PRIMARY KEY DESC, k TEXT UNIQUE);
  `)
  db.close()
  const reader = await SqliteReader.open(path)
  try {
    assert.deepEqual(reader.indexes('cursor_pk').map(i => i.columns), [['key']])
    assert.deepEqual(reader.indexes('rowid_alias').map(i => i.columns), [['code']])
    assert.deepEqual(reader.indexes('table_rowid_alias').map(i => i.columns), [['code']])
    assert.deepEqual(reader.indexes('desc_and_collate').map(i => i.columns), [['b'], ['c', 'd']])
    assert.deepEqual(reader.indexes('inherited_collate').map(i => i.columns), [['b']])
    assert.deepEqual(reader.indexes('dedup_constraints').map(i => i.columns), [['a'], ['b']])
    assert.deepEqual(reader.indexes('without_rowid'), [])
    assert.deepEqual(reader.indexes('int_desc').map(i => i.columns), [['k']])
  }
  finally {
    await reader.close()
  }
})

void it('rowIdsByPrefix matches SQLite LIKE across ASCII, multi-byte UTF-8, interior B-tree pages, and WAL rows', async (t) => {
  const path = join(await directory(t), 'prefix-oracle.db')
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  db.exec(`
    PRAGMA page_size=512;
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    PRAGMA case_sensitive_like=ON;
    CREATE TABLE t(key TEXT PRIMARY KEY, value TEXT);
  `)
  const insert = db.prepare('INSERT INTO t VALUES (?, ?)')
  db.exec('BEGIN')
  for (let i = 0; i < 400; i++) {
    const group = i % 10
    insert.run(`bubbleId:s${group}:b${String(i).padStart(4, '0')}`, `v-${i}`)
  }
  for (const [key, value] of [
    ['Alpha:1', 'upper'],
    ['alpha:1', 'lower'],
    ['\u07FF:inside', 'utf8-boundary-hit'],
    ['\u0800:after', 'utf8-boundary-miss'],
    ['😀:one', 'emoji-1'],
    ['😀:two', 'emoji-2'],
    ['😁:other', 'emoji-next'],
    ['中文:a', 'cjk-a'],
    ['中文:b', 'cjk-b'],
    ['中文字:c', 'cjk-miss'],
  ] as const) {
    insert.run(key, value)
  }
  db.exec('COMMIT')
  // Add WAL-resident rows in a separate committed transaction.
  db.exec(`
    INSERT INTO t VALUES
      ('bubbleId:s3:wal-1', 'wal-bubble'),
      ('😀:wal', 'wal-emoji'),
      ('中文:wal', 'wal-cjk');
  `)

  const prefixes = [
    'bubbleId:s3:',
    'bubbleId:s9:',
    'bubbleId:missing:',
    'alpha:',
    'Alpha:',
    '\u07FF',
    '😀:',
    '中文:',
    '',
  ]
  const expectedByPrefix = new Map<string, Record<string, unknown>[]>()
  for (const prefix of prefixes) {
    const rows = db.prepare('SELECT key, value FROM t WHERE key LIKE ? ORDER BY key').all(`${prefix}%`).map(row => ({ ...row }))
    expectedByPrefix.set(prefix, rows)
  }

  const reader = await SqliteReader.open(path)
  try {
    const index = reader.indexes('t')[0]
    assert.ok(index)
    assert.deepEqual(index.columns, ['key'])
    for (const prefix of prefixes) {
      const ids = await reader.rowIdsByPrefix(index, prefix)
      const actual = []
      for (const rowid of ids) {
        const row = await reader.rowById('t', rowid)
        if (row !== undefined)
          actual.push(row)
      }
      assert.deepEqual(actual, expectedByPrefix.get(prefix), `prefix=${JSON.stringify(prefix)}`)
    }
  }
  finally {
    await reader.close()
  }
})

void it('openCursor avoids cursorDiskKV scans when indexed and uses a single pass when unindexed', async (t) => {
  const root = await directory(t)
  const fixtureSql = await readFile(resolve('fixtures/cursor/ide-current.sql'), 'utf8')
  const extraSql = `
    INSERT INTO cursorDiskKV VALUES
      ('composerData:composer-2', '{"composerId":"composer-2","name":"other","fullConversationHeadersOnly":[{"bubbleId":"x1"}]}'),
      ('bubbleId:composer-2:x1', '{"type":1,"text":"unrelated"}'),
      ('checkpointId:composer-2:cp-9', '{"files":[]}'),
      ('messageRequestContext:composer-2:x1', '{"attachedFiles":{}}');
  `
  const indexedPath = join(root, 'indexed-state.vscdb')
  const indexedDb = new DatabaseSync(indexedPath)
  indexedDb.exec(fixtureSql + extraSql)
  indexedDb.close()

  const unindexedPath = join(root, 'unindexed-state.vscdb')
  const unindexedDb = new DatabaseSync(unindexedPath)
  unindexedDb.exec(fixtureSql.replace('key TEXT PRIMARY KEY', 'key TEXT') + extraSql)
  unindexedDb.close()

  const rowsMock = t.mock.method(SqliteReader.prototype, 'rows')

  await sessions.parse('cursor', {
    path: indexedPath,
    format: 'cursor_sqlite',
    id: 'composer-1',
    locator: { id: 'composer-1', storage: 'modern' },
  })
  assert.equal(
    rowsMock.mock.calls.filter(call => call.arguments[0] === 'cursorDiskKV').length,
    0,
  )

  rowsMock.mock.resetCalls()

  await sessions.parse('cursor', {
    path: unindexedPath,
    format: 'cursor_sqlite',
    id: 'composer-1',
    locator: { id: 'composer-1', storage: 'modern' },
  })
  assert.equal(
    rowsMock.mock.calls.filter(call => call.arguments[0] === 'cursorDiskKV').length,
    1,
  )
})

void it('indexed modern Cursor sessions parse identically to unindexed cursorDiskKV tables', async (t) => {
  const root = await directory(t)
  const schemaAndRows = `
    CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY, value BLOB);
    INSERT INTO cursorDiskKV VALUES
      ('composerData:c-1', '{"composerId":"c-1","name":"parity","createdAt":1767225600000,"cwd":"/repo","fullConversationHeadersOnly":[{"bubbleId":"b1"},{"bubbleId":"b2"},{"bubbleId":"missing-b"}],"conversationMap":{"b1":{"type":1,"text":"from-map-overridden"},"b2":{"type":2,"text":"from-map-only"}}}'),
      ('bubbleId:c-1:b1', '{"type":1,"text":"from-kv-override"}'),
      ('bubbleId:c-1:orphan-z', '{"type":2,"text":"orphan-z"}'),
      ('bubbleId:c-1:orphan-a', '{"type":1,"text":"orphan-a"}'),
      ('checkpointId:c-1:cp-2', '{"step":2}'),
      ('checkpointId:c-1:cp-1', '{"step":1}'),
      ('messageRequestContext:c-1:b2', '{"ctx":2}'),
      ('messageRequestContext:c-1:b1', '{"ctx":1}'),
      ('composerData:c-other', '{"composerId":"c-other","name":"other"}'),
      ('bubbleId:c-other:b1', '{"type":1,"text":"other-session"}');
  `
  const indexedPath = join(root, 'indexed.vscdb')
  const indexedDb = new DatabaseSync(indexedPath)
  indexedDb.exec(schemaAndRows)
  indexedDb.close()

  const unindexedPath = join(root, 'unindexed.vscdb')
  const unindexedDb = new DatabaseSync(unindexedPath)
  unindexedDb.exec(schemaAndRows.replace('key TEXT PRIMARY KEY', 'key TEXT'))
  unindexedDb.close()

  const indexedSession = await sessions.parse('cursor', {
    path: indexedPath,
    format: 'cursor_sqlite',
    id: 'c-1',
    locator: { id: 'c-1', storage: 'modern' },
  })
  const unindexedSession = await sessions.parse('cursor', {
    path: unindexedPath,
    format: 'cursor_sqlite',
    id: 'c-1',
    locator: { id: 'c-1', storage: 'modern' },
  })

  const normalize = (session: unknown) => JSON.parse(
    JSON.stringify(session).replaceAll(/huihua-sqlite-[^/]+\/(?:indexed|unindexed)\.vscdb/g, 'state.vscdb'),
  ) as unknown
  assert.deepEqual(normalize(indexedSession), normalize(unindexedSession))
  assert.ok(indexedSession.diagnostics.some(d => d.message.includes('missing bubble missing-b')))
  assert.ok(indexedSession.diagnostics.some(d => d.message.includes('bubbles absent from header ordering')))
  assert.ok(JSON.stringify(indexedSession).includes('from-kv-override'))
  assert.ok(JSON.stringify(indexedSession).includes('from-map-only'))

  for (const path of [indexedPath, unindexedPath]) {
    await assert.rejects(
      async () => sessions.parse('cursor', {
        path,
        format: 'cursor_sqlite',
        id: 'does-not-exist',
        locator: { id: 'does-not-exist', storage: 'modern' },
      }),
      hasCode('SessionNotFound'),
    )
  }
})

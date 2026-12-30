import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { it } from 'node:test'
import * as zlib from 'node:zlib'

import { SessionError, sessions } from '../src/index.ts'
import { ContentHash, zstdChunks } from '../src/shared/binary.ts'

function rawFrame(text: string, checksum = true): Buffer {
  const data = Buffer.from(text)
  assert.ok(data.length < 256)
  const block = Buffer.alloc(3)
  block.writeUIntLE((data.length << 3) | 1, 0, 3)
  const hash = new ContentHash()
  hash.update(data)
  const tail = Buffer.alloc(4)
  tail.writeUInt32LE(Number(hash.digest() & 0xFFFFFFFFn))
  return Buffer.concat([
    Buffer.from([
      0x28,
      0xB5,
      0x2F,
      0xFD,
      0x20 | (checksum ? 4 : 0),
      data.length,
    ]),
    block,
    data,
    ...(checksum ? [tail] : []),
  ])
}
function rawBlock(text: string, last = false): Buffer {
  const data = Buffer.from(text)
  const head = Buffer.alloc(3)
  head.writeUIntLE((data.length << 3) | (last ? 1 : 0), 0, 3)
  return Buffer.concat([head, data])
}
function rleBlock(byte: number, size: number, last = false): Buffer {
  const head = Buffer.alloc(3)
  head.writeUIntLE((size << 3) | (1 << 1) | (last ? 1 : 0), 0, 3)
  return Buffer.concat([head, Buffer.from([byte])])
}
function rleNewlineArchive(rleBlocks: number, options?: { prefix?: string, suffix?: string, spoofedContentSize?: number }): Buffer {
  const parts: Buffer[] = []
  if (options?.spoofedContentSize !== undefined) {
    // Frame_Header_Descriptor: FCS_Flag=1 (2-byte FCS, value = field + 256), Single_Segment=0, Window_Descriptor=0x38 (128 KiB)
    const fcs = Buffer.alloc(2)
    fcs.writeUInt16LE(options.spoofedContentSize - 256)
    parts.push(Buffer.from([0x28, 0xB5, 0x2F, 0xFD, 0x40, 0x38]), fcs)
  }
  else {
    // Frame_Header_Descriptor: FCS_Flag=0, Single_Segment=0 (no FCS), Window_Descriptor=0x38 (128 KiB)
    parts.push(Buffer.from([0x28, 0xB5, 0x2F, 0xFD, 0x00, 0x38]))
  }
  if (options?.prefix !== undefined)
    parts.push(rawBlock(options.prefix, false))
  for (let i = 0; i < rleBlocks; i++)
    parts.push(rleBlock(0x0A, 131072, i === rleBlocks - 1 && options?.suffix === undefined))
  if (options?.suffix !== undefined)
    parts.push(rawBlock(options.suffix, true))
  return Buffer.concat(parts)
}
async function* bytes(data: Buffer) {
  for (const byte of data) yield Buffer.from([byte])
}
async function* singleChunk(data: Buffer) {
  yield data
}
async function decompress(data: Buffer) {
  const parts = []
  for await (const chunk of zstdChunks(bytes(data))) parts.push(chunk)
  return Buffer.concat(parts).toString()
}
void it('XXH64 checksums use published vectors and chunk boundaries', () => {
  for (const [text, expected] of [
    ['', 'ef46db3751d8e999'],
    ['hello', '26c7827d889f6da3'],
  ]) {
    const hash = new ContentHash()
    for (const b of Buffer.from(text!)) hash.update(Buffer.from([b]))
    assert.equal(hash.digest().toString(16), expected)
  }
})
void it('zstandard frames stream across byte boundaries and concatenated checksummed frames', async () => {
  const combined = Buffer.concat([rawFrame('hello'), rawFrame('world')])
  assert.equal(await decompress(combined), 'helloworld')
  const parts: Buffer[] = []
  for await (const chunk of zstdChunks(singleChunk(combined))) parts.push(chunk)
  assert.equal(Buffer.concat(parts).toString(), 'helloworld')
})
void it('truncated, corrupt-checksum, dictionary and oversized-window frames fail explicitly', async () => {
  const valid = rawFrame('hello')
  const bad = Buffer.from(valid)
  bad[bad.length - 1] = bad[bad.length - 1]! ^ 1
  await assert.rejects(
    async () => decompress(valid.subarray(0, valid.length - 1)),
    error =>
      error instanceof SessionError && error.code === 'CorruptedSession',
  )
  await assert.rejects(async () => decompress(bad), /checksum mismatch/)
  await assert.rejects(
    async () => decompress(Buffer.from([0x28, 0xB5, 0x2F, 0xFD, 0, 128])),
    error =>
      error instanceof SessionError && error.code === 'UnsupportedSchema',
  )
  await assert.rejects(
    async () => decompress(Buffer.from([0x28, 0xB5, 0x2F, 0xFD, 0x21, 1, 0])),
    error =>
      error instanceof SessionError && error.code === 'UnsupportedSchema',
  )
})

void it('independently produced compressed blocks verify long-content checksum and source drift', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = JSON.parse(
    await readFile('fixtures/binary/checksummed-source.json', 'utf8'),
  ) as { repeat: number, text: string }
  const encoded = await readFile('fixtures/binary/checksummed.zst')
  assert.equal(await decompress(encoded), source.text.repeat(source.repeat))
  encoded[encoded.length - 1] = encoded[encoded.length - 1]! ^ 1
  await assert.rejects(async () => decompress(encoded), /checksum mismatch/)
})

void it('historical Codex compressed fixture has no drift from its JSONL source', async () => {
  const { readFile } = await import('node:fs/promises')
  assert.equal(
    await decompress(await readFile('fixtures/codex/simple.jsonl.zst')),
    await readFile('fixtures/codex/simple.jsonl', 'utf8'),
  )
})

void it('RLE newline amplification bomb fails fast in zstdChunks and sessions.read', async () => {
  const prefix = `${JSON.stringify({ type: 'session_meta', payload: { id: 'bomb-session', cwd: '/tmp' } })}\n`
  const suffix = `${JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'marker' } })}\n`
  const bomb = rleNewlineArchive(128, { prefix, suffix })

  await assert.rejects(
    async () => {
      for await (const _chunk of zstdChunks(singleChunk(bomb))) { /* drain */ }
    },
    error => error instanceof SessionError && error.code === 'CorruptedSession',
  )

  const dir = await mkdtemp(join(tmpdir(), 'huihua-zstd-bomb-'))
  try {
    const file = join(dir, 'bomb.jsonl.zst')
    await writeFile(file, bomb)
    const scan = await sessions.scan({ providers: ['codex'], roots: { codex: [dir] } })
    assert.equal(scan.refs.length, 1)
    await assert.rejects(
      sessions.read(scan.refs[0]!),
      error => error instanceof SessionError && error.code === 'CorruptedSession' && /compression ratio exceeds/.test(error.message),
    )
    await assert.rejects(
      sessions.read(scan.refs[0]!, { maxDecompressedBytes: 64 }),
      error => error instanceof SessionError && error.code === 'CorruptedSession' && /decompressed size exceeds 64 bytes/.test(error.message),
    )
    await assert.rejects(
      sessions.read(scan.refs[0]!, { maxDecompressedBytes: 0 }),
      RangeError,
    )
    await assert.rejects(
      sessions.read(scan.refs[0]!, { maxCompressionRatio: 0 }),
      RangeError,
    )
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

void it('spoofed small contentSize fails immediately during streaming', async () => {
  const spoofed = rleNewlineArchive(4, { spoofedContentSize: 256 })
  let yielded = 0
  await assert.rejects(
    async () => {
      for await (const _chunk of zstdChunks(singleChunk(spoofed)))
        yielded++
    },
    error => error instanceof SessionError && error.code === 'CorruptedSession' && /exceeds declared frame content size/.test(error.message),
  )
  assert.equal(yielded, 0)
})

void it('concatenated frames exceeding cumulative decompressed ratio or byte cap fail fast', async () => {
  // 16 frames * 128 KiB = 2 MiB (> 1 MiB grace floor) from ~160 bytes compressed (> 100:1)
  const frames = Buffer.concat(Array.from<Buffer>({ length: 16 }).fill(rleNewlineArchive(1)))
  await assert.rejects(
    async () => {
      for await (const _chunk of zstdChunks(singleChunk(frames))) { /* drain */ }
    },
    error => error instanceof SessionError && error.code === 'CorruptedSession' && /compression ratio exceeds/.test(error.message),
  )

  // Explicit maxDecompressedBytes cap across concatenated frames
  const twoFrames = Buffer.concat([rawFrame('hello'), rawFrame('world')])
  await assert.rejects(
    async () => {
      for await (const _chunk of zstdChunks(singleChunk(twoFrames), { maxDecompressedBytes: 8 })) { /* drain */ }
    },
    error => error instanceof SessionError && error.code === 'CorruptedSession' && /decompressed size exceeds 8 bytes/.test(error.message),
  )

  // Invalid limits throw RangeError
  await assert.rejects(
    async () => {
      for await (const _chunk of zstdChunks(singleChunk(twoFrames), { maxDecompressedBytes: 0 })) { /* drain */ }
    },
    RangeError,
  )
  await assert.rejects(
    async () => {
      for await (const _chunk of zstdChunks(singleChunk(twoFrames), { maxCompressionRatio: 0 })) { /* drain */ }
    },
    RangeError,
  )
})

void it('excessive skippable frames fail fast with SessionError', async () => {
  const emptySkippable = Buffer.from([0x50, 0x2A, 0x4D, 0x18, 0x00, 0x00, 0x00, 0x00])
  const stream = Buffer.concat([...Array.from<Buffer>({ length: 1025 }).fill(emptySkippable), rawFrame('ok')])
  await assert.rejects(
    async () => {
      for await (const _chunk of zstdChunks(singleChunk(stream))) { /* drain */ }
    },
    error => error instanceof SessionError && error.code === 'CorruptedSession',
  )
})

void it('small valid high-ratio compressed payloads under the 1 MiB grace floor still pass', async () => {
  // 4 RLE blocks = 512 KiB (< 1 MiB grace floor) from ~22 bytes compressed (> 20,000:1 ratio)
  const smallHighRatio = rleNewlineArchive(4)
  let total = 0
  for await (const chunk of zstdChunks(singleChunk(smallHighRatio)))
    total += chunk.length
  assert.equal(total, 4 * 131072)
})

void it('native zlib.createZstdDecompress is preferred on Node 22.15+ without importing fzstd', async (t) => {
  assert.equal(typeof zlib.createZstdDecompress, 'function')
  const dir = await mkdtemp(join(tmpdir(), 'huihua-zstd-native-'))
  t.after(async () => rm(dir, { recursive: true, force: true }))
  const hook = join(dir, 'forbid-fzstd.mjs')
  await writeFile(hook, `
    import { registerHooks } from 'node:module';
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier === 'fzstd')
          throw new Error('fzstd must not be imported when native zlib.createZstdDecompress is available');
        return next(specifier, context);
      },
    });
  `)
  const script = join(dir, 'run.ts')
  await writeFile(script, `
    import assert from 'node:assert/strict';
    import { readFile } from 'node:fs/promises';
    import { sessions } from ${JSON.stringify(resolve('src/index.ts'))};
    const path = ${JSON.stringify(resolve('fixtures/codex/simple.jsonl.zst'))};
    const expected = await readFile(${JSON.stringify(resolve('fixtures/codex/simple.jsonl'))}, 'utf8');
    const scan = await sessions.scan({ providers: ['codex'], roots: { codex: [path] } });
    assert.equal(scan.refs.length, 1);
    const session = await sessions.read(scan.refs[0]!);
    assert.equal(session.records.map(r => r.text ?? '').join(''), expected);
  `)
  execFileSync(process.execPath, ['--import', hook, script], { stdio: 'inherit' })
})

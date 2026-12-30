# OpenClaw compatibility evidence

Reviewed upstream source and documentation on 2026-10-05.

## Official facts

- [Source](https://github.com/openclaw/openclaw/blob/main/docs/reference/session-management-compaction/store.md): Current runtime transcripts live in per-agent agent/openclaw-agent.sqlite; sessions directories retain legacy JSONL artifacts. session_windows owns transcript generations.
- [Source](https://github.com/openclaw/openclaw/blob/main/src/state/openclaw-agent-schema.sql): transcript_events selects session_id and orders by seq.
  Payloads are event_json TEXT or event_zstd BLOB with declared event_utf8_bytes; unrelated indexing and runtime tables are separate owners.
- [Source](https://github.com/openclaw/openclaw/blob/main/docs/reference/session-management-compaction/schema.md): Transcript entries retain the session header, messages, parentId edges, model/thinking changes, compaction and reset observations.

## Third-party compatibility experience

Older compatibility readers commonly cover Pi-shaped JSONL rather than the current SQLite store.
A session parentSession path is evidence, not necessarily a canonical session ID.
These observations do not establish coverage of every database migration.

## Huihua decisions

Discover OPENCLAW_STATE_DIR/agents or ~/.openclaw/agents, plus legacy ~/.clawdbot/agents when no override exists.
Exclude trajectory logs.
Select a SQLite session window through locator.id, preserve its row and all selected transcript rows, and decode Zstandard through the existing bounded binary reader.
Verify declared decompressed size.
Keep resets, branches and compactions as observations; do not reconstruct current context.
Native compressed bytes and decoded JSON text remain reachable.
Cold archives, encrypted storage locations, incognito memory and live Gateway calls are outside coverage.

The [pinned discovery](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/AgentSessions/Services/OpenClawSessionDiscovery.swift) includes .jsonl.deleted.* history.
Huihua admits those physical recordings through the existing JSONL mapper while retaining trajectory exclusions.
Deleted files are independent evidence; they are never restored or rewritten.

Fixtures combine local synthetic examples and pinned independent compatibility inputs; they do not establish release-wide correctness.
[Fixture provenance](../../../fixtures/compatibility/README.md) distinguishes upstream validation from the facts asserted through Huihua's public API.
[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns acquisition, evidence and resource-limit contracts.

## October 24 runtime compatibility

The official npm package openclaw@2026.10.6 declares Node >=24.22.1 <25 or >=26.12.1.
The failed daily installer used 24.21.0; no parser verdict followed that failed installation.
A fresh isolated 2026.10.6 run on Node 24.22.1, using simulator commit
4357945b88d16a1a3155c39305ce135dc66b9510, passes first/resume, request-plan checking,
queue exhaustion, discovery, all four read surfaces and the unchanged baseline (one session, eleven records).
The correction belongs to CI runtime selection and installation failure reporting, not the production reader.
No third-party interpretation or unexercised tool/compaction coverage is claimed.

## November 3 SQLite metadata

Official OpenClaw 2026.10.10 synthetic capture in
[run 41639210755](https://github.com/wibus-wee/huihua/actions/runs/41639210755)
adds navigation and role columns, `modelPromptProjection`, and `usageReport` paths.
The exact observed typed paths are optional for older stores.
Huihua retains the native
rows and emits the original usage object; no new cross-provider primitive is inferred.
The capture covers first turn and resume, not a tool roundtrip or all SQLite migrations.
No third-party interpretation is used.

## OpenClaw 2026.11.5 system-prompt payload

Run 44321480142 captured OpenClaw 2026.11.5 (requested 2026.9.8).
`openclaw.system-prompt` events now decode to `data` carrying `hash`, `prefix`,
`renderedPrefix`, `restart`, `historyId`, `routeKey`, `toolPolicy` and a full
`tools[]` schema.
All are additive reviewed paths; no reader mapping changes.

### Latest synthetic capture: 2026.12.1

[Run 47040554790](https://github.com/wibus-wee/huihua/actions/runs/47040554790)
exercised 2026.12.1.
The custom state record adds 97 grouped paths under `decoded.data.tools[].parameters.properties`, describing tool inputs including attachments and voice settings.
These are schema declarations, not tool calls or their arguments.

### Latest synthetic capture: 2026.12.23

The [December 29 run](https://github.com/wibus-wee/huihua/actions/runs/52532665409)
exercised OpenClaw 2026.12.23 (1 session, 14 records, 0 diagnostics).
Official capture facts:

- The `openclaw.system-prompt` custom state record adds `decoded.data.permissionNotice: string`
  describing the workspace permission mode text.
- No removals, unknown records or diagnostic changes occurred.

Decision: record `decoded.data.permissionNotice:string` and its `custom` grouped path as optional in
`openclaw-latest`.
No reader mapping or pinned baseline changes.

# Sorbet format research

## Confirmed storage facts

Local Sorbet installations store durable unit journals under `~/.sorbet/` (or a caller-supplied root):

- **SQLite hub (`units.sqlite`)**: A WAL-mode SQLite database holding multiple units.
  - `sorbet_sessions_v1` catalogs sessions (`session_id`, `root_unit_id`, `updated_at`, `metadata` JSON with `sessionId`, `providerId`, `modelId`, `thinkingLevel`, `createdAt`, `updatedAt`, `depth`, `workspace.root`, `title`).
  - `sorbet_unit_kv_v1` stores per-unit state keyed by `(unit_id, ns, k)`; namespace `'s'` contains session records (`sessionId`, `owner`, `creationKey`, `sequence`, `closing`, `closed`), where `owner.session` identifies a parent session.
  - `sorbet_unit_records_v2` stores committed journal records (`unit_id`, `sequence`, `commit_id`, `epoch_id`, `scope`, `fact_id`, `session_id`, `fact`) with primary key `(unit_id, sequence)` and index `sorbet_unit_records_v2_session (unit_id, session_id, sequence)`.
    Its partial index `sorbet_unit_records_v2_unit_only (unit_id, sequence) WHERE scope = 'unit'` is skipped by Huihua's plain-column SQLite index reader.
  - Older records may remain in `sorbet_unit_records_v1` (`unit_id`, `sequence`, `commit_id`, `epoch_id`, `scope`, `fact`) with primary key `(unit_id, sequence)` and no `session_id` column.
- **Plain JSONL units (`units/<unitId>/unit.jsonl`)**: NDJSON lines carrying frames with `format: "sorbet.unit"`, `unitId`, `epochId`, `commitId`, `firstSequence`, and `storageVersion`:
  - `storageVersion: 1` embeds `entries: [{ scope: "session" | "unit", fact }]`.
  - `storageVersion: 2` references an externalized transaction batch (`transaction: { id, count, byteLength }`).
- **Sealed unit archives (`units/<unitId>/unit.jsonl.sealed` + `unit.jsonl.sealed.json`)**: Brotli-compressed copies of `unit.jsonl`.
  The manifest records `{ format: "sorbet.unit.sealed", storageVersion: 1, codec: "brotli", journalBytes, sealedBytes, sealedAt }`.
  When a plain `unit.jsonl` exists beside a seal, `unit.jsonl` is authoritative.
- **Offloaded envelopes**: Large strings (`storageVersion: 1`, `{ storageVersion: 1, fact, strings: [{ path, ref }] }`) or whole payloads (`storageVersion: 2`, `{ storageVersion: 2, fact, payload: ref }`) may replace inline values with `null` and artifact references pointing at sibling `artifacts/` or `sorbet_artifacts_v1`.
- **Journal facts**: Facts carry `id`, `kind`, `schemaVersion`, `recordedAt`, `payload`, and either `sessionId` (session/run scope) or unit-scope payloads (`unit.created`, `session.created`, `session.metadata.changed`, `task.*`, `signal.*`).
  Conversation and model messages use Pi-style shapes (`role`, `content` blocks including `text`, `image`, `thinking`, and `toolCall`, plus `usage` counters).

## Compatibility observations

- A local store can simultaneously contain `units.sqlite` (holding both v1 and v2 record tables), plain `unit.jsonl` files, and sealed `unit.jsonl.sealed` archives.
- Unit directories also contain `artifacts/`, `session-files/`, and sibling `unit-trash/` directories that are not session journals and should be pruned during discovery.
- Real hubs grow into multiple gigabytes; scanning `sorbet_unit_records_v2` directly is impractical, while `sorbet_sessions_v1` and `sorbet_unit_kv_v1` stay small and indexed.

## Decisions

- **Provider ID and formats**: Add `sorbet` with explicit source formats `sorbet_sqlite`, `sorbet_jsonl`, and `sorbet_jsonl_sealed`, exported from `huihua/providers/sorbet`.
- **Read-only pure-JS SQLite**: Reuse `src/shared/sqlite.ts` against `units.sqlite` (no native SQLite addon).
  Discover sessions from `sorbet_sessions_v1` (falling back to `sorbet_unit_kv_v1` namespace `'s'` when absent), read `sorbet_unit_records_v2` through its `(unit_id, session_id, sequence)` index, and fall back to `sorbet_unit_records_v1` through its `(unit_id, sequence)` autoindex only when `v2` yields no rows for that session.
- **Brotli seam (`#brotli`)**: Add a platform seam implementing streaming Brotli decompression via `node:zlib` in `src/shared/platform/brotli.node.ts` with decompressed byte, compression ratio, and manifest `journalBytes`/`sealedBytes` checks.
  `tools/policy.ts` allows `node:zlib` solely in that file so the browser bundle stays dependency-free (`brotli.browser.ts` fails explicitly on sealed archives).
- **Offloaded envelopes and external transactions**: Preserve the complete raw envelope in `RawRecord.native`, unwrap `envelope.fact` for event normalization, and emit a `PartialParse` diagnostic instead of reading external `artifacts/` files in v1.
  Reference frames (`storageVersion: 2`) are likewise kept raw with a `PartialParse` diagnostic.
- **Event normalization**: Share one fact normalizer across SQLite, plain JSONL, and sealed JSONL.
  Map `run.accepted`/`run.input.accepted` (`cause: "user-message"`) to `user_message`, `model.response.committed` to Pi-style message/reasoning/tool_call/usage events, `effect.succeeded`/`effect.failed` (linked with `effect.requested` attempt IDs) and inline/hook `tool.result.message.committed` to `tool_result`, `approval.requested` to `permission_request`, `run.failed` to `error`, `model.invocation.response.committed` usage to `usage`, known lifecycle/task/signal/unit facts to `system`, and unrecognized facts to `unknown`.
- **Usage reporting**: Retain native `usage` events from `model.response.committed`, `model.invocation.response.committed`, `compaction.model.response.committed`, and `approval.reviewed` (when `payload.usage` is present), attaching the recorded model in `providerMetadata.model`.
  Do not emit `usage` from `effect.succeeded`/`effect.failed` to avoid double-counting nested tool/sub-session calls.
  Aggregate checks on real local `units.sqlite` stores confirm `input + output + cacheRead + cacheWrite === totalTokens` across sampled v2 (2,000/2,000) and v1 (1,000/1,000) records, with `reasoning` already included in `output` (0 mismatches) and distinct `fact.id`/`responseId` across 10,064 `model.response.committed` rows.
  `UsageLedger` therefore projects `sorbet` with the same Pi/OpenClaw additive-cache shape, while parent/fork lineage marks affected totals `partial`.

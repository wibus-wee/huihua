# Hermes Agent compatibility evidence

Reviewed upstream source and documentation on 2026-10-05.

## Official facts

- [Source](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/sessions.md): Current canonical storage is HERMES_HOME/state.db; sessions.json is a routing mirror, not the session list.
  JSONL exports contain a complete session with messages in each record.
  Historical snapshots and JSONL may remain on disk.
- [Source](https://github.com/NousResearch/hermes-agent/blob/main/hermes_state_common.py): sessions and messages are rowid tables.
  Message IDs define persisted order; timestamp, started_at and ended_at use epoch seconds.
  Native tool_calls are serialized JSON.
- [Source](https://github.com/NousResearch/hermes-agent/blob/main/hermes_state_messages.py): Structured content is sentinel-prefixed JSON.
  Ordinary text stays unchanged; inactive and compacted rows remain part of stored evidence.
- [Source](https://github.com/NousResearch/hermes-agent/blob/main/hermes_state.py): The content sentinel is the six-character string \0json:.
  Default database resolution follows HERMES_HOME.

## Third-party compatibility experience

Historical compatibility observations include per-session JSON snapshots with session_id/messages, and legacy JSONL.
Reading only those files misses current SQLite sessions.
Routing indexes do not establish conversation history.

## Huihua decisions

Discover state.db and sessions under HERMES_HOME or ~/.hermes; ignore sessions.json and index.json.
Accept hermes_sqlite with locator.id, hermes_json snapshots, and supplied JSONL captures/exports.
Preserve selected metadata, every message row including inactive rows, native JSON strings and complete snapshot objects.
Decode only the documented content sentinel, never arbitrary JSON-looking text.
Convert documented seconds to milliseconds without guessing other units.
Native tool calls, results and reasoning use the shared message mapper.
Do not traverse parent-session lineage, invoke repair/export commands, or query FTS/index tables.

The [pinned schema-drift fixture](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/Resources/Fixtures/stage0/agents/hermes/schema_drift.json) records role=tool with finish_reason=error.
The provider-local wrapper recognizes that explicit failure before delegating ordinary messages to the shared mapper.
Snapshot, JSONL and SQLite paths use this same rule and retain the original result object and native usage.

Fixtures combine local synthetic examples and pinned independent compatibility inputs; they do not establish release-wide correctness.
[Fixture provenance](../../../fixtures/compatibility/README.md) distinguishes upstream validation from the facts asserted through Huihua's public API.
[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns acquisition, evidence and resource-limit contracts.

## Observed pinned/latest session-state rows (2026-10-15)

The official pinned Hermes commit `0240fa4a84123406a0e5e6e7262e5b772b43f0bd`
and latest commit `30463589eb54fa0f48724594cc0e98e6b995729b` both produced a
readable `state.db` for the same text/resume journey.
All five inventory rows were
read; the first and resumed assistant replies remained attached to the expected
native message rows, and scan/read/snapshot/records/events completed before the
baseline check.

The sole observed drift was in the `state` inventory row.
Eight sampled metadata
fields changed between null and populated values (`chat_id`, `chat_type`,
`created_source`, `end_reason`, `ended_at`, `origin_json`, `session_key`, and
`user_id`); latest also populated `runtime_generation:number` and
`runtime_revision:number`.
Huihua currently maps only its established identity,
title, timestamps, workspace and parent fields, and preserves the complete native
row.
The new runtime counters and routing/account metadata are not given new
canonical meanings.

Keep the exact observed type alternatives optional only for the `state` record
kind and its global native paths, so both producer versions pass.
The variants
remain type-specific: any other type, record kind, field, or mapping regression
continues to fail.
These captures establish writer variation for this journey, not
a release-wide schema guarantee.

## October 20 native metadata review

### Official writer observations

The [2026-10-20 synthetic CI run](https://github.com/wibus-wee/huihua/actions/runs/39405791409)
used e3f75a002557cf20ee29a80b88b07d273066fad5.
The native session row adds `transcript_revision: 0`.
This sampled number is not a timestamp, message count, or documented canonical revision contract.
The SQLite reader already retains the whole state row.
Keep it raw and accept only the numeric path on the state inventory kind; do not derive updatedAt or rewrite message order.

### Third-party evidence and decision

No third-party interpretation is used for these new fields.
These are empirical
writer observations, not a release-wide storage contract.
Production mappings,
public primitives and dependency versions stay unchanged.
Focused tests retain
old-writer acceptance and reject wrong types, wrong record kinds, unknown growth
and missing required fields.
See the capture hashes and replay scope in
[producer compatibility](../../../docs/producer-compatibility.md#october-20-metadata-review).

## November 9 one-shot title suppression

### Official source and observed failure

At upstream commit `8a5a7ace84ca34e655a73f328701e1e9e1eb555c`,
[`_maybe_title_session_at_turn_start`](https://github.com/NousResearch/hermes-agent/blob/8a5a7ace84ca34e655a73f328701e1e9e1eb555c/agent/turn_context.py#L219-L232)
skips one-shot sessions, with a matching
[upstream regression](https://github.com/NousResearch/hermes-agent/blob/8a5a7ace84ca34e655a73f328701e1e9e1eb555c/tests/agent/test_turn_context_oneshot_title.py).
The pinned `0240fa4a84123406a0e5e6e7262e5b772b43f0bd` writer lacks that guard.
In [daily run 42630266010](https://github.com/wibus-wee/huihua/actions/runs/42630266010),
the first reply succeeds, but the harness leaves `FIRST-title` queued.
The resumed model request
then receives HTTP 400 because it is not a title request.
The useful error is on stdout;
reporting only stderr obscured the cause.
No parser verdict was reached.

### Decision and limits

Both reviewed writers support `auxiliary.title_generation.enabled: false`.
Set it in the
isolated compatibility home and omit title exchanges for both versions.
Continue requiring
exact first/resumed model requests, an exhausted queue, one native session and both native replies.
The runner retains separate stdout/stderr artifacts and includes bounded tails of both on failure.
The state baseline accepts only string/null alternatives for `title` and `title_source`;
null titles stay absent from canonical metadata.
Error-message-specific fields from the failed
resume capture are not accepted as successful conversation drift.

These are official source and synthetic-writer observations, not third-party claims.
Production parsers and public contracts remain unchanged.
Tool roundtrips remain unverified.
See [validation and provenance](../../../docs/producer-compatibility.md#november-9-compatibility-review).

## Hermes 0922303 state columns

Run 44321480142 captured Hermes commit 0922303631b7ee4ae9a1c3512eab8002da153888
(pinned 0240fa4a). `state` rows gained `prompt_cache_clock`, and `title`/
`title_source` now appear as `null` in this capture where earlier captures wrote
strings.
Both type variants are optional in the baseline; the new column is a
required reviewed path.

## December 3 latest state rows

[Run 47040554790](https://github.com/wibus-wee/huihua/actions/runs/47040554790)
captured five rows at `64932eb7`.
The session row carries numeric
`runtime_generation`, `runtime_revision` and `transcript_revision`; chat and
origin fields can be populated while end and title fields remain null.
These are native session metadata, not additional messages.
The latest lane
checks their typed paths independently of the pinned producer.

[Run 47251968873](https://github.com/wibus-wee/huihua/actions/runs/47251968873)
captured five rows at `1bcc0459`.
The only new typed path was `project_id: null`
on the `state` row; the previous capture omitted the column.
The latest baseline
accepts absence or null on that row, not another type or a new message field.

## December 29: latest state columns and user display_metadata

Runs [52315368073](https://github.com/wibus-wee/huihua/actions/runs/52315368073) (`03a6979`) and
[52532665409](https://github.com/wibus-wee/huihua/actions/runs/52532665409) (`07169de`) passed
`scan`, `read`, `snapshot`, `records` and `events` (1 session, 5 records) before stopping at the
native baseline.
Logged capture facts:

- `state` adds `turn_started_at: null` (both runs) and `compression_count: number` (run 52532665409).
- `user` emits `display_metadata: string` instead of `null`; `assistant` retains `null`.
- Run 52532665409 failed evidence upload with `ENOENT` on a transient
  `home/.hermes/backups/config/config.yaml.good.*` file, so reconciliation uses the logged drift
  summary rather than an archived `drift-report.json`.

Decision: record the three added paths and `user` `display_metadata:null` as optional in
`hermes-latest` (retaining `$.display_metadata:null` for `assistant`), and exclude
`home/.hermes/backups/**` from the CI evidence upload.
No reader mapping or pinned baseline changes.

## Token usage evidence (2026-12-30)

- Reviewed compatibility baselines (`hermes-latest.json`), `fixtures/hermes/sessions.sql`, and third-party compatibility reference ([`yetone/magpie` `hermes.go`](https://github.com/yetone/magpie/blob/main/internal/sessions/hermes.go)) confirm `sessions` rows carry `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, and `reasoning_tokens`.
- Decision: emit a `usage` event on the `sessions` metadata record when numeric token columns exist, and project `hermes` in `UsageLedger` with additional-cache semantics marked `partial`.

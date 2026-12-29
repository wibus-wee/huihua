# OpenCode compatibility evidence

Directory recognition now requires native identity matching the metadata filename and session facts
(title, native creation time or the confirmed older directory/time shape).
Current legacy ses_*.json names
are accepted; older full directory/time metadata remains compatible with the historical fixture.
Message/part records and JSON without session facts cannot become refs merely because a path contains session/info.
Exact caller-supplied metadata files remain supported for portable and damaged-source acquisition.

| Official facts                                                                                                                                                                                                                                                                                 | Third-party compatibility experience                                                                                                                                                                                    | Huihua decisions                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Official session SQL](https://github.com/anomalyco/opencode/blob/fd9bd448a2e68990e7aed3495e5590cecb934bfb/packages/core/src/session/sql.ts) defines `session`, legacy `message`/`part`, and newer `session_message` tables. `info.ts` maps directory, parent_id and native millisecond times. | Older consumers target only message/part schemas.                                                                                                                                                                       | Introspect tables and columns; support both generations. New typed session_message entries are preserved even when not normalized. Never execute provider migrations.                                          |
| [Official storage.ts](https://github.com/anomalyco/opencode/blob/fd9bd448a2e68990e7aed3495e5590cecb934bfb/packages/opencode/src/storage/storage.ts) retains filesystem JSON storage compatibility.                                                                                             | Third-party adapters commonly read storage/session, message and part directories.                                                                                                                                       | Support the legacy directory layout using explicit IDs and relationships; scan session metadata only, read related messages/parts lazily.                                                                      |
| Official message/part types carry text, reasoning, tool state, usage and file references.                                                                                                                                                                                                      | Provider versions add new variants.                                                                                                                                                                                     | Keep complete row data, native part ordering, tool names and statuses; unsupported types are Unknown with diagnostics, not silently dropped. Missing migration tables produce partial results and diagnostics. |
| Store paths evolve with platform and XDG data policy.                                                                                                                                                                                                                                          | Hardcoded `~/.local/share/opencode` is common.                                                                                                                                                                          | Defaults are discovery policy; XDG_DATA_HOME can override in the facade. Portable DB/file roots work without installing OpenCode.                                                                              |
| The pinned official schema does not define session_v2.                                                                                                                                                                                                                                         | [ccusage loader](https://github.com/ccusage/ccusage/blob/b8bfa6aa2f179de118c2ef3bf066b1e4372878d2/rust/adapters/opencode/src/loader.rs) tests session_v2/fork_session_id/fork_boundary and session_message without seq. | Support this empirical variant with an exact table selector; preserve boundaries and copied history. Missing seq uses time/id fallback with a diagnostic.                                                      |

Reviewed official local checkout at commit fd9bd448a2e68990e7aed3495e5590cecb934bfb, 2026-10-05.
SQLite acquisition follows the shared storage policy described in the architecture decision.
Fixtures are synthetic schema contracts, not private user history.

## Implementation decisions

The SQLite reader uses the shared native-index lookup helper for `session_message`, `message`, `part` and auxiliary `session_id` tables when plain-column ascending indexes exist, and otherwise performs one message-table pass and one part-table pass per selected session.
It groups selected parts (including cross-session `message_id` references), retains selected-session orphans, and checks candidate orphan IDs against `message` only when candidates exist so foreign-session parts are not mislabeled as orphans.
Existing native message ordering and part-ID ordering remain unchanged.
Regressions check exact indexed-vs-unindexed equivalence, orphan diagnostics and table-scan counts, rather than inferring performance from compilation or running a benchmark.

[Provider coverage and format ownership](../../../docs/architecture.md#provider-coverage-and-format-ownership)
owns the behavior inventory; [Dependency and ingestion decisions](../../../docs/architecture.md#dependency-and-ingestion-decisions)
and [Reading and streaming](../../../docs/architecture.md#reading-and-streaming) own ingestion and read-only boundaries.
This research file owns provider-native compatibility evidence.
The adjacent TypeScript implementation and shared compatibility fixtures are the maintained sources of truth.

## OpenCode 1.19.6 producer model selection

Runs 44544229373 (#117) and 44750241419 (#120) use the same 1.19.6
binary SHA-256 and fail before the first simulator request.
Their stdout exposes
only an UnknownError with a random error reference.
An isolated 1.19.6 run with
`OPENCODE_PRINT_LOGS=1` exposes the underlying ProviderModelNotFoundError for
`anthropic/claude-sonnet-4-5`; this is producer configuration, not reader drift.

Official [v1.19.6 provider implementation](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/provider/provider.ts#L1568) inherits a configured
model's status from the bundled catalog (line 1568) and removes deprecated models
(line 1748).
Merely adding model limits does not override that status.
The harness
explicitly declares this synthetic model active and supplies its limits, rather
than depending on a changing catalog's availability.
This changes only synthetic
producer configuration; native reader contracts and baselines remain unchanged.
The existing deny-all permissions, pure mode, and disabled remote model fetching
remain in force.
Producer stderr logging preserves the internal cause on failure.

Local validation with the official 1.18.35 and 1.19.6 binaries and simulator commit
4357945b88d16a1a3155c39305ce135dc66b9510 passed the complete first-turn/resume
journey, request ledger, scan, read, snapshot, records, events, and native baseline
checks (one session, 13 records).
No baseline update was needed.

### December 3 latest-lane review (#144)

The [OpenCode 1.19.6 capture](https://github.com/wibus-wee/huihua/actions/runs/47040554790)
and three preceding incident captures completed both turns.
Each SQLite store
replayed through discovery, read, snapshot and both streams with 13 records,
no unknown records and no diagnostics.
The incident was a missing latest-lane
baseline after the native checks, not a repeat of the model-selection failure.
The reviewed latest baseline does not change the pinned contract or reader.

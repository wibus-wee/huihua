# Grok Build compatibility evidence

Reviewed official Grok Build at `2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8` on 2026-10-05.

| Official facts                                                                                                                                                                                                                                                                                                                                                        | Third-party compatibility experience                                                                                                                                                        | Huihua decisions                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Session guide](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/17-sessions.md) identifies `$GROK_HOME/sessions` (default `~/.grok/sessions`).                                                                                                                                      | [OAR Grok evidence](https://github.com/botiverse/oar/blob/9ca3162b0ea7a937ae8230cabd8967ec3855c5d2/docs/runtimes/grok.md) confirms ACP-visible activity and separate native child sessions. | Discover each native session, including child directories. Prefer updates.jsonl and fall back to chat_history.jsonl. Do not attach a runtime, restore code or invoke session/load.                                                                                               |
| [Storage implementation](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/storage/mod.rs) owns updates.jsonl and summary.json; chat_history.jsonl is a derived cache. Disk update envelopes timestamp in epoch seconds, method, params; legacy bare notifications are accepted upstream. | Reading both history and updates double-counts the same source facts.                                                                                                                       | Read authoritative updates with the offline ACP mapper; the derived chat-history surface uses explicit native chat facts. Convert documented seconds to canonical milliseconds while preserving original native timestamp and text. Do not guess units for legacy missing times. |
| [Summary schema](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/persistence.rs) records info.id/cwd, created_at, updated_at, parent_session_id and generated_title.                                                                                                                    | Session directories alone do not establish workspace or parent links.                                                                                                                       | Preserve complete summary.json as a companion record, use only explicit metadata fields, prefer explicit generated_title over session_summary.                                                                                                                                   |
| `_x.ai/session/update` carries extensions alongside standard ACP updates.                                                                                                                                                                                                                                                                                             | Extension layouts evolve independently of ACP.                                                                                                                                              | Preserve currently unmapped xAI extensions as unknown records with diagnostics. Do not infer subagent lifecycle, code restoration, usage or file changes from prose.                                                                                                             |

The [pinned reference parser](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/AgentSessions/Services/GrokSessionParser.swift) and captured chat histories provide third-party evidence for the additional history surface.
Directory scans select one surface (updates preferred); an exact chat_history.jsonl file root requests history explicitly.
If both files are explicitly supplied they remain independent evidence sources; no cross-source fold or deduplication is invented.
History maps native roles, model_id, reasoning and explicit tool_results/errors, retaining unknown backend tools.
summary current_model_id is preserved metadata, never a historical assistant model.
The provider-owned async metadata hook searches sibling subagents/<child-id>/meta.json only for updates.jsonl or chat_history.jsonl with an existing adjacent summary.json.
Portable files with other names, or native transcript names without that summary, acquire only adjacent metadata and never enumerate sibling directories.
This native-layout gate preserves existing child associations without treating an arbitrary import directory as a session collection; it adds no public API or serialized schema change.
Selecting companions remains separate from the shared bounded reader: denied summaries still fail at their actual companion path rather than being silently omitted.
Only its explicit parent_session_id establishes lineage; native directory ancestry alone does not.
Empty GROK_HOME uses the documented default, and explicit homeDir isolates process environment.

Synthetic fixtures cover modern and legacy update envelopes, summary metadata and unknown extensions.
This is a local update-log reader, not the cloud session-export/import API or a reconstruction of model context.
Native files can be rewritten by rewind; each replay reflects the current saved source without applying those operations itself.

[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns time conversion and evidence boundaries.

## October 22 compatibility review

### Official writer observations and decision

[Daily run 39761943610](https://github.com/wibus-wee/huihua/actions/runs/39761943610) supplies the real writer captures.
Grok 1.0.67 retries its initial Responses title request with tool_choice:auto after a forced session_title call.
The two captured bodies differ only in tool_choice, matching the previously reviewed 1.0.62 fallback.
The scenario now queues and expects this exact pair for 1.0.67 as well; no version range, optional arbitrary request or relaxed body check is introduced.
Captured ledger validation and native-store replay pass.
This does not prove a newly launched producer consumed every queued exchange; a fresh live run remains separate evidence.

### Evidence limits

No third-party behavior claim is used.
These are synthetic official-writer captures, not a universal format specification.
Production mapping and public APIs are unchanged.
See the [capture review](../../../docs/producer-compatibility.md#october-22-compatibility-review) for replay scope and remaining limits.

A subsequent fresh local 1.0.67 run with the pinned simulator also passed the
complete request plan, queue exhaustion, all native read surfaces and baseline.
This closes the live-plan verification gap described above for this exact version
and journey, not for unobserved versions or additional scenarios.

## October 24 exact title retry

Official Grok 1.0.70 capture in [run 40082602386](https://github.com/wibus-wee/huihua/actions/runs/40082602386)
contains seven POST requests: a forced/auto title pair, first reply and dashboard summary,
then resumed reply, dashboard summary and title refresh.
The title bodies are equal except tool_choice.
Extend the exact reviewed version list to 1.0.70;
retain ordering, body equality, request-purpose assertions and queue exhaustion.
No arbitrary retry allowance or version wildcard is accepted.
Native capture replay passes eight records across all four surfaces and the baseline.
Artifact 12555837460 SHA-256: 0560225c5a2d0bdea12073e8519504f1fefcd406c74681b073037b6f318ad453.
No third-party interpretation is used; production mapping remains unchanged.

## Grok 1.0.89 title fallback

Run 44321480142 captured Grok 1.0.89 (requested 1.0.46).
The reviewed
forced-then-`auto` title pair now ships in every release at or after 1.0.89, so
the accepted-version list covers the range instead of enumerating releases.
Ordering, same-body-except-tool-choice, request-purpose and queue-exhaustion
assertions are unchanged; no wildcard retry tolerance is accepted.

## November 19 native drift review

Official synthetic writer captures from run [44544229373](https://github.com/wibus-wee/huihua/actions/runs/44544229373) were downloaded as original ZIPs and SHA-256 checked against GitHub artifact metadata.

Grok 1.0.89 adds numeric `timestamp_us` to the four observed update kinds.
Existing mapping remains unchanged; complete native records retain the timestamp.
Only these exact field/type and record-kind combinations are optional across pinned/latest captures.
Unknown future paths, wrong types/kinds and unrelated required-field loss still fail.
No third-party format claim or production parser change is introduced.

- `synthetic-grok-compatibility-latest` (artifact 14540530538): SHA-256 `4a463769c31457affb205aceac36f21675f9b70ec533487e667981e9eb217767`.
- `synthetic-grok-compatibility-pinned` (artifact 14539676357): SHA-256 `fcb30d0e7a8b9ad43a795a82bc21bf8fe1bac3197218cd8b38502621bd51346a`.

### November 20 confirmation

The pinned/latest artifacts from [run 44750241419](https://github.com/wibus-wee/huihua/actions/runs/44750241419) were independently downloaded and their ZIP SHA-256 verified against GitHub metadata.
Both lanes pass the existing independent native-store audit, discovery, read/snapshot/record/event surfaces and the reviewed baseline.
The original pinned field arrays remain unchanged; only exact reviewed optional paths extend compatibility.

- `synthetic-grok-compatibility-latest` (artifact 14634862777): SHA-256 `c443247ab48951943dd3d0cd9ff129238b3aeaac9b1b2148dc4a423388d9a632`.
- `synthetic-grok-compatibility-pinned` (artifact 14633994784): SHA-256 `4fc3fa79abda144c868fcc91983a640f3b99377a5293d5690098c292e86b69fc`.

### Resumed metadata request order

In [run 46272318934](https://github.com/wibus-wee/huihua/actions/runs/46272318934),
1.0.92 requested the title refresh before the dashboard summary on resume.
Both calls were present; their order, not the model protocol, failed the audit.
The simulator returns the same synthetic failure to either call and verifies
both distinct purposes after the turn.
All other requests remain ordered.
[Run 47040554790](https://github.com/wibus-wee/huihua/actions/runs/47040554790)
recorded eight native rows with 1.0.100, including numeric `timestamp_us`.
The latest baseline retains the three existing partial-parse diagnostics.

## Token usage evidence (2026-12-30)

- Reviewed compatibility baselines (`grok-latest.json`) show `_x.ai/session/update` `turn_completed` carries `usage.{inputTokens, outputTokens, cachedReadTokens, cacheCreationTokens, reasoningTokens, totalTokens, modelUsage}`.
- Third-party compatibility reference ([`yetone/magpie` `grok.go`](https://github.com/yetone/magpie/blob/main/internal/sessions/grok.go)) subtracts `cachedReadTokens` and `cacheCreationTokens` from `inputTokens` (subset semantics).
- Decision: emit per-model `usage` events from `modelUsage` when present (otherwise top-level `usage`) in `src/shared/acp.ts`, and project them in `UsageLedger` with subset cache semantics and `partial` availability.

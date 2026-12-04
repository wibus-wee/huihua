# Codex compatibility research

The existing per-replay parser owns Usage model attribution in all delivery modes.
An explicit payload.model wins; otherwise a compatible native turn_context supplies model with model_origin=turn_context and the recorded context.
No model is inferred from session metadata, prose or a different turn ID.
New contexts (even without a model), session/task starts, completion/abort and malformed records clear the window.
Full, selective, callback, evidence-free and timestamp-filtered facts agree; replay and source state are isolated.
Default event metadata with only same-record facts remains unchanged; inherited turn models add provenance, and evidence-free delivery explicitly carries either kind of model fact.
Request response identity stays in the native token_usage_record payload.
Cumulative token_count and turn.completed counters remain observations, excluded from additive request totals without deltas or deduplication.

Reviewed 2026-10-05.
Primary source: openai/codex
[`80cce09`](https://github.com/openai/codex/tree/80cce09d059780528e59353ab3d87e4c97d1e944/codex-rs).
Secondary: recall [`47a2252`](https://github.com/pratikgajjar/recall/blob/47a2252f3c60dffdeafa50a25c6923c1ef2568ee/codex.go).

| Official facts                                                                                                                                                        | Third-party compatibility experience                                                                                                                                                                                           | Huihua decisions                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| rollout crate owns JSONL persistence; protocol SessionMeta records id, cwd, timestamp, forked_from_id/parent_thread_id and optional git                               | recall discovers active and archived JSONL without launching Codex                                                                                                                                                             | Discovery owns default CODEX_HOME roots; parsers accept explicit files; scan reads a bounded header only                                                                                                            |
| Records use timestamp/type/payload; response_item contains message, reasoning, function/custom tool calls and outputs                                                 | Existing consumers often extract only text from event_msg/response_item                                                                                                                                                        | Keep both evidence streams, label native record type, never merge/delete mirrored records; consumers can select their projection                                                                                    |
| Function arguments are JSON encoded inside a string; outputs may be text or structured arrays                                                                         | Historical rollouts omit fields newer recorders provide                                                                                                                                                                        | Decode valid argument JSON, preserve the original record; invalid JSON stays a string with a diagnostic                                                                                                             |
| Reasoning may have summary/content/encrypted_content                                                                                                                  | Tool outputs and schema additions drift across versions                                                                                                                                                                        | Separate reasoning; preserve encryption as evidence; unknown and malformed records remain Unknown                                                                                                                   |
| [Official compression reader](https://github.com/openai/codex/blob/80cce09d059780528e59353ab3d87e4c97d1e944/codex-rs/rollout/src/compression.rs) accepts `.jsonl.zst` | Flat JSONL-only adapters omit compressed archives                                                                                                                                                                              | Use streaming zstd decoding, bounded decompressed headers/records and a 32 MiB window ceiling and 4 GiB declared-frame-size ceiling; reject dictionaries and validate content checksums; no materialized transcript |
| Official protocol defines collab_agent_spawn_end / collab_agent_interaction and native agent statuses                                                                 | Flat consumers often discard collab lifecycle records                                                                                                                                                                          | Normalize only explicitly identified agents/stages; no invented ID for spawn_begin before an agent exists                                                                                                           |
| Native lineage and history_base/subagent ordinals exist                                                                                                               | Flat viewers often do not reconstruct inheritance                                                                                                                                                                              | Expose explicit parent IDs; retain history_base/ordinals raw, never chase another store or fabricate inherited events                                                                                               |
| Our pinned official recorder does not define token_usage_record                                                                                                       | [ccusage Codex parser](https://github.com/ccusage/ccusage/blob/b8bfa6aa2f179de118c2ef3bf066b1e4372878d2/rust/adapters/codex/src/parser.rs) tests separate request/compaction usage records and cumulative/last token snapshots | Accept the empirical shape as Usage with complete payload; preserve repeated/cumulative snapshots, never calculate deltas or drop replay history; model attribution uses recorded provenance                        |

Fixtures are authored minimal examples derived from these published shapes, not copied private
transcripts.
No claim of compatibility with every future Codex version.
Compressed rollouts use the same JSONL semantics after bounded streaming decompression.

## Implementation decisions

The existing metadata mapper accepts selected patch keys from shared ingestion.
Session-meta identity extraction always runs, including conflicting later headers;
workspace/git/time/parent fields are constructed only when selected.
Discovery and default full reads retain all original fields, and no usage field,
timestamp or branch is inferred by this allocation change.
Recorded turn-model attribution is a separate explicit provider decision above.

[Pinned reference fixtures](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/Resources/Fixtures/stage0/agents/codex/schema_drift.jsonl) establish empirical historical chat/function/tool aliases.
They are normalized by this same mapper while retaining complete native records.
Nested source.subagent.thread_spawn.parent_thread_id supplies lineage only after explicit top-level parent_thread_id/forked_from_id, so precedence remains deterministic.
These private aliases and request-usage observations are third-party compatibility evidence, distinct from the official protocol facts.

[Provider coverage and format ownership](../../../docs/architecture.md#provider-coverage-and-format-ownership)
owns the behavior inventory; [Dependency and ingestion decisions](../../../docs/architecture.md#dependency-and-ingestion-decisions)
and [Reading and streaming](../../../docs/architecture.md#reading-and-streaming) own ingestion and read-only boundaries.
This research file owns provider-native compatibility evidence.
The adjacent TypeScript implementation and shared compatibility fixtures are the maintained sources of truth.

## Observed 0.162.0 lifecycle and mirror changes

The [2026-10-09 native CI capture](https://github.com/wibus-wee/huihua/actions/runs/37926896716)
adds task_started turn attribution and removes old turn-context and command-mirror fields.
These are empirical official-CLI outputs, not a guarantee of a stable schema.
No third-party
parser behavior is used to infer their meaning.
The existing provider preserves task_started
and item_completed as complete unknown payloads and turn_context as system evidence.
The actual tool result still comes from response_item, not removed mirror output fields.
The reviewed compatibility baseline keeps two complete shapes rather than making all changed
paths independently optional.
See docs/producer-compatibility.md for exact changes and digests.

## Observed 0.163.0 response metadata

The [2026-10-16 official CLI capture](https://github.com/wibus-wee/huihua/actions/runs/38883684544/job/116916234134)
completed discovery, read, snapshot, records, events and the text/tool/resume
journey before the baseline rejected three added paths.
The two synthetic assistant responses now retain `payload.status: "completed"`
and empty `annotations` and `logprobs` arrays in their output-text blocks.
These values were already sent by the loopback scenario; this is an observed
writer-preservation change, not evidence of lost text or a new stable protocol.
No third-party interpretation is used.

Keep the complete 0.163.0 field/type shape as a third reviewed variant beside
0.161.0 and 0.162.0, rather than making the three paths independently optional.
The original native records and response text remain unchanged by Huihua.
Nonempty annotation/logprob contents, other types, unknown fields and partial
hybrids remain unreviewed and fail the baseline.
No new canonical primitive or production Codex parser change is needed.

Evidence: artifact `12038696030` (`synthetic-codex-compatibility-latest`),
archive SHA-256 `a5d78925fee36f63ff3dbc215bd1d5061642691f9baac0f8eb17dc4fb6db481d`,
producer 0.163.0, Huihua source `93d3d064c89b07a5c2b87bca18066b88387e0aed`,
one session and 30 native records.
The artifact is a synthetic isolated CI journey, not a user store.

The same capture repeats `thread_settings_applied` three times instead of two,
with identical native settings at initial start and resume.
Only this reviewed shape accepts up to three such unknown records and its
eleven `PartialParse` diagnostics; a fourth occurrence remains rejected.
The pinned variants retain their previous counts and diagnostic expectations.

## October 24 provenance metadata review

Official CLI 0.164.0 in [daily run 40082602386](https://github.com/wibus-wee/huihua/actions/runs/40082602386)
adds five field/type paths under response_item payload internal_chat_message_metadata_passthrough.content_item_metadata.
Observed entries identify skills, harness (hook:false), or user provenance.
These are native content-origin hints, not authority grants or additional messages.
Huihua retains them in raw evidence; no canonical mapping is added.
The complete shape is a fourth reviewed variant, preserving the existing unknown counts and eleven PartialParse diagnostics.
Partial shapes, wrong types and unrelated fields still fail review.
No third-party interpretation is used.
Replay checks discovery, all four read surfaces,
text/tool/resume facts and exact native evidence, without executing Codex.
Artifact 12556025867 has SHA-256 5859d23a8fe94be85706ac37eacab8746d04205d337d406daca0e84420109092.

## 0.165.0 diagnostic count review

[Daily capture 40679658980](https://github.com/wibus-wee/huihua/actions/runs/40679658980)
contains 29 intact native rows, including two `thread_settings_applied` notifications
rather than the three observed in 0.164.0.
Its grouped and ungrouped field/type sets
exactly match the already reviewed provenance shape.
Discovery, text/tool/resume scenarios
and raw-record preservation passed before the fixed-length diagnostic assertion failed.
The synthetic artifact 12811688448 has SHA-256
`ee8581b601b61c4ac0bfeaac91baaadff59606d68f7d67c328ba90442616391f`.
Only this reviewed two-versus-three settings count adjusts its expected PartialParse count
by one.
Each actual unknown record must still have its diagnostic; field changes, other
diagnostic loss, new unknown kinds and count growth remain rejected.
No production mapping changes.

## Codex 0.166.0 usage metadata

The synthetic official-writer capture in [daily run 41048114939](https://github.com/wibus-wee/huihua/actions/runs/41048114939), artifact 12972409860 (ZIP SHA-256 `f325ae292b07f96c7a2c7ec78574883241cdf25480935379d1ba078c9915534b`), adds the boolean `last_usage_includes_reasoning` inside usage information.
The observed 29 rows preserve native evidence and first-turn, resume, tool and usage records.
This single capture does not prove behavior for every version.

Only this typed path in the reviewed event message shape is optional.
It remains native evidence, without a new public mapping; other changes remain subject to drift checks.

## 0.170.0 fourth reviewed shape

Run 44321480142 captured Codex 0.170.0 (requested 0.161.0) matching the third
baseline variant plus four additions: `thread_settings_applied` gained
`requested_approvals_reviewer`, `turn_context` no longer carries
`current_date`/`timezone`/`workspace_roots`, and `exec_command_end` items dropped
`formatted_output`/`stdout`/`stderr`.
A fourth `reviewedPathVariants` entry records
this complete shape with its unknown counts (`task_started:2`,
`world_state:1`, `thread_settings_applied:3`, `item_completed:5`) and eleven
`PartialParse` diagnostics.
Earlier variants remain accepted verbatim; unknown
growth and removed required paths still fail.

## Codex 0.171.0 response metadata (2026-11-20)

Run [44750241419](https://github.com/wibus-wee/huihua/actions/runs/44750241419)
retains `metadata.model_search_state: "unused"` on a response item in the latest
lane; pinned 0.161.0 omits it.
This is captured compatibility evidence, not a
claim about all official producer states.
The reader already preserves the
complete native record.
Accept only this optional string at the response-item
path; do not infer a message, model selection or search action from it.

### Latest synthetic capture: 0.173.0

[Run 47040554790](https://github.com/wibus-wee/huihua/actions/runs/47040554790)
exercised 0.173.0.
Compared with 0.172.0, the capture omits response-item MCP attribution and model search state, and the collaboration-mode object on turn context.
Absence does not establish a replacement mode.
Keep this complete shape separate from pinned and previously reviewed variants.

[Run 47251968873](https://github.com/wibus-wee/huihua/actions/runs/47251968873)
recorded `payload.model: "gpt-5.4"` on all three `token_usage_record` rows from 0.174.0.
The existing reader attributes these usage facts to the explicit record model rather than the turn context.
This capture also has one `thread_settings_applied` notification instead of two and nine corresponding unknown-record diagnostics in total.

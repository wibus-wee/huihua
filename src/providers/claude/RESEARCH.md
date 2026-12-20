# Claude Code compatibility research

Reviewed 2026-10-05.
Primary compatibility implementation:
[claude-session-parser 81b4aa5](https://github.com/sevenevesai/claude-session-parser/tree/81b4aa5a1280c234dbb65db77bda18d9d57d83fe).
Secondary: [recall 47a2252](https://github.com/pratikgajjar/recall/blob/47a2252f3c60dffdeafa50a25c6923c1ef2568ee/claude.go).

| Official facts                                                                                                                                           | Third-party compatibility experience                                                                                                                                                                  | Huihua decisions                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Claude documentation](https://code.claude.com/docs/en/how-claude-code-works) describes local sessions; it does not promise a stable JSONL wire contract | Both parsers locate projects/encoded-path/session-id.jsonl; subagents may live under session-id/subagents                                                                                             | Scan recursive JSONL under explicit roots; default ~/.claude/projects; never decode directory names as factual workspace paths                                                               |
| Anthropic message content includes text/thinking/tool_use/tool_result/image blocks, but Claude Code's outer records are private                          | 2.1+ split assistant content into records sharing message.id; usage fields may repeat                                                                                                                 | Preserve every physical record and block order, including synthetic and sidechain rows; no ID-based deduplication or billing aggregation                                                     |
| No public guarantee for file history/hook/session index representation                                                                                   | file-history-snapshot, system, attachment and summaries coexist with chat records                                                                                                                     | Preserve every unsupported record as Unknown; system lifecycle rows stay System; summary may supply title only when explicitly recorded as such                                              |
| No guaranteed branch/subagent tree protocol                                                                                                              | parentUuid/isSidechain/agentId and nested subagent directories appear in compatible data                                                                                                              | Keep explicit envelope lineage; never invent parent session IDs from filenames or turn parentUuid into a session ID                                                                          |
| Provider stores can be interrupted or partially written                                                                                                  | Reference parser skips malformed lines and synthetic rows for its viewer                                                                                                                              | Do not adopt its skip rules: malformed bytes survive with diagnostics; bounded streaming reads, no repair                                                                                    |
| The private outer transcript has no stable public schema                                                                                                 | [ccusage Claude adapter](https://github.com/ccusage/ccusage/blob/b8bfa6aa2f179de118c2ef3bf066b1e4372878d2/rust/adapters/claude/src/lib.rs) reads usage-only records and nested advisor iterations     | Emit native Usage even without content; retain nested fields and repeated IDs, without billing deduplication or invented advisor messages                                                    |
| Config discovery and parsing are separate concerns                                                                                                       | [ccusage paths](https://github.com/ccusage/ccusage/blob/b8bfa6aa2f179de118c2ef3bf066b1e4372878d2/rust/adapters/claude/src/paths.rs) accepts config roots, projects roots and XDG config installations | Discover both conventional roots, honor absolute XDG_CONFIG_HOME and avoid doubling projects in CLAUDE_CONFIG_DIR; keep environment paths literal, use ScanOptions.roots for multiple stores |

Fixtures are authored anonymized examples of these shapes.
Third-party workarounds are compatibility
evidence, not official protocol.
This adapter deliberately does not infer token cost or classification.

## Observed Claude Code 2.1.292 / 2.1.300 subagent request records (2026-10-15)

### Producer observations

The pinned 2.1.292 and latest 2.1.300 foreground-child journeys each produced two
subagent transcripts with matching filename `agent-<agentId>.jsonl`, native
`agentId`/`sessionId`, companion metadata, and parent spawn/result references.
In 2.1.300 each child transcript additionally contained one each of
`api-request-shape`, `api-request-blob`, and `api-request`.
Those records retained
the child `agentId` and parent `sessionId`, but omitted `isSidechain`; ordinary
child user/assistant rows still recorded `isSidechain: true`.

### Huihua decision

Treat the three observed request record kinds as raw unknown records.
Do not turn
the request blob into duplicate user messages or infer provider semantics from its
payload.
For child identity, accept these exact kinds as child rows only when they
are inside a recognized `subagents/agent-<agentId>.jsonl` file and their native
`agentId` matches that filename.
Continue to require the native parent
`sessionId`, and require all other rows to explicitly confirm sidechain identity.
The inventory checks filename, companion and parent spawn/result associations;
the read oracle verifies every native record and the child prompt/reply.

The 2.1.300 baseline adds only the observed per-kind field/type variants and
bounded unknown counts for these three records.
New kinds, wrong types, changed
identity, or additional occurrences still fail review.
This is a private format
observation, not a stable Claude Code contract.

## Observed Claude Code 2.1.311 tool inventory and accounting (2026-10-27)

### Producer observations

[Daily compatibility run 40490209978](https://github.com/wibus-wee/huihua/actions/runs/40490209978)
captured five synthetic sessions and 89 records at Huihua commit `6521c6bd`.
The raw artifact `12729056154` has SHA-256
`2f7fb4212454a4ea75e3fb0f6765ec164153ede03c5663feedff1eac67a43bb4`.
The first/resumed session contains one `tools-used` record with `tools: ["Read"]`;
the foreground-subagent parent contains one with `tools: ["Agent"]`.
Both also carry `type` and `sessionId`, but no call ID, arguments, result or timestamp.
Neither child transcript nor the second text-only session contains this record.
`cost-state.modelUsage.claude-sonnet-4-5` adds numeric
`cacheCreationEphemeral5mInputTokens` and `cacheCreationEphemeral1hInputTokens`.
These are private writer observations, not an official stable storage contract or
third-party compatibility claim.
The pinned producer remains 2.1.292.

### Huihua decision

Keep both record kinds as unknown events with complete native payloads and diagnostics.
A tool-name inventory cannot establish individual calls or child lifecycle events;
session accounting does not establish additional per-response usage.
The existing mapper already preserves these records, so no runtime mapping or public
schema change is required.
Only the compatibility baselines need reconciliation.
Both the ordinary and foreground-subagent baselines admit the seven exact grouped
field/type additions and four ungrouped additions as optional for older writers.
Each exercised scope permits at most one unknown `tools-used` record.
Other unknown-count limits, required fields and structured-fallback checks remain intact.
Focused regressions cover old/new shapes, wrong types and record kinds, future fields,
count growth, required-field loss and raw preservation without invented tool/usage events.

## Implementation decisions

Reviewed Agent Sessions [Claude discovery](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/AgentSessions/Services/SessionDiscovery.swift)
on 2026-10-07 as third-party compatibility evidence for CLAUDE_CONFIG_DIRS, `.claude*` sibling installations,
and Desktop/Cowork `local-agent-mode-sessions/**/local_*/.claude/projects` transcripts.
These private Desktop paths are not an official stable storage contract.
Huihua combines these roots with CLAUDE_CONFIG_DIR and conventional/XDG projects rather than replacing
defaults when an environment root is present.
CLAUDE_CONFIG_DIRS uses the platform path-list delimiter.
Explicit roots still replace defaults; explicit homeDir excludes process environment roots.
Directory discovery requires native sessionId in the bounded prefix; exact supplied files remain readable
even without native identity.
Desktop discovery admits only the transcript subtree and excludes journals.
A failed home sibling listing produces a source failure while independently configured/default roots still scan.

[Pinned reference discovery/parser](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/AgentSessions/Services/ClaudeSessionParser.swift) also establishes `.ndjson` acquisition and historical top-level tool_use/tool_call/tool_result shapes as third-party compatibility evidence.
They reuse the existing discovery and mapper; native block names, arguments, results and error flags remain intact.
For Desktop transcripts under local_*/.claude/projects, the bounded metadata prelude reads the adjacent local_*.json.
Only matching native local sessionId and cliSessionId/file identity establish a title association; custom-title records override the sidecar title.
The local sidecar ID is preserved separately as desktop_session_id and never replaces the transcript ID.
Foreign sidecar metadata stays raw; its model is not a historical response model.
Supplied JSONL opens no sidecar.

Reviewed [Huihua issue #24](https://github.com/wibus-wee/huihua/issues/24) on 2026-10-09
as third-party compatibility evidence: current Claude Code subagent records carry
the enclosing session's `sessionId`, their own `agentId`, and `isSidechain: true`.
The adjacent `agent-<agentId>.meta.json` records the agent type, description,
spawn tool call and depth.
This private layout is not an official wire contract.
The Claude mapper uses native `agentId` as `id` and native `sessionId` as
`parentSessionId` when both subagent markers are present and no explicit
`parentSessionId` already identifies a legacy independently named child session.
It retains both native IDs in metadata and the original event envelopes.
Neither filenames nor `parentUuid` establish a session identity or parent.
As with other providers, IDs remain native and source-scoped rather than
promising global uniqueness across stores.

File-backed `subagents/agent-*.jsonl` and `.ndjson` select only their exact sibling
`.meta.json` through the existing bounded companion hook.
A metadata object with
native `agentType` and `toolUseId` is preserved as `metadata.subagent` and a System
event with source type `subagent_metadata`; complete native records retain its
actual source path and unknown fields.
Missing sidecars do not prevent the
transcript's explicit identity and parent mapping.
Metadata does not invent a
title, response model, lifecycle event or parent from a directory or tool ID.
The same mapper serves discovery, direct acquisition, snapshots and selected
usage delivery.
Focused regressions cover a parent with two child transcripts,
optional sidecars, acquired text/bytes/chunks, preserved legacy lineage and
foreign-identity diagnostics without rewriting historical goldens.

On 2026-10-09 the pinned real Claude Code 2.1.292, driven by the loopback simulator,
independently reproduced this private layout for two foreground general-purpose children.
Both native child transcripts reuse the parent's `sessionId` and carry their own `agentId`.
The real companions contain `requestShape: "foreground"`, `requestNonInteractive: true`
and `spawnDepth: 1`; their `toolUseId` values match parent Agent calls and completed results.
The test-only live journey and reviewed structural baseline are documented in
[producer compatibility](../../../docs/producer-compatibility.md#foreground-subagent-baseline-provenance).
This producer observation corroborates issue #24 without making the private layout an official
contract or certifying background, nested or resumed children.

[Provider coverage and format ownership](../../../docs/architecture.md#provider-coverage-and-format-ownership)
owns the behavior inventory; [Dependency and ingestion decisions](../../../docs/architecture.md#dependency-and-ingestion-decisions)
and [Reading and streaming](../../../docs/architecture.md#reading-and-streaming) own ingestion and read-only boundaries.
This research file owns provider-native compatibility evidence.
The adjacent TypeScript implementation and shared compatibility fixtures are the maintained sources of truth.

`consumeUsage` reuses this mapping without delivering native records.
Its opt-in
`native_usage_context` copies only message.model, message.id and outer requestId
from the same record.
It does not infer a session model or distinct billable work.
Normal streams retain complete evidence and unchanged event metadata.
UTF-8/JSON,
identity, unknown-record and tool diagnostics still run; native JSON decoding is
not bypassed.
Fixture and daily-report equivalence cover repeated IDs, missing
fields, advisor iterations, malformed input and interrupted tools.

`consumeUsageFacts` shares this mapper and native context; it omits the canonical
event/frame envelope and optionally applies a caller's timestamp predicate.
Context extraction is lazy after that predicate; framing, JSON, identity,
unknown-record and tool/EOF checks still run for rejected rows.
No usage, date, model, identity or branch fact is inferred.

The same metadata function accepts the existing selected patch keys internally.
It always resolves native session/agent identity for validation, and only constructs
requested workspace/title/time/parent/metadata fields; discovery and full reads
omit that selector and retain their complete original facts.

## Observed 2.1.295 request metadata

The [2026-10-09 native CI capture](https://github.com/wibus-wee/huihua/actions/runs/37926896716)
adds outer `assistant.requestedModel`.
This is empirical private-writer evidence, not an official
stable contract or third-party inference.
Huihua retains it in the native record while continuing
to derive canonical response model from `message.model`.
The compatibility harness accepts only
the reviewed string path; see the artifact provenance in docs/producer-compatibility.md.

The v0.4.4 foreground-subagent journey was also exercised with 2.1.292 and 2.1.295.
Both wrote three repeated parent latch/last-prompt records in this capture.
The newer writer adds typed `requestedModel` and `toolUseResult.canContinueAgent`
metadata; no public meaning is inferred for the latter.
Full raw preservation and
independent child/spawn/result assertions remain required.
These are empirical
CLI observations, not an official format contract or a new production mapping.

The request-record exception requires file-backed acquisition and an absent
`isSidechain` field.
An explicit `false` or an invalid flag is not equivalent to
an omitted flag.
Acquired JSONL's caller-supplied source label cannot establish
that the bytes came from a native subagent directory.
Focused regressions enforce both boundaries while preserving the recognized
file-backed, matching-agent request record case.

## Fresh 2.1.301 full-journey telemetry review

[Manual matrix 38922885945](https://github.com/wibus-wee/huihua/actions/runs/38922885945/job/117047101172)
on Huihua `da12bb7` independently captured five native sessions and 86 records.
Inventory, discovery, complete raw reads and first-turn/tool/resume/foreground-child
assertions passed before the baseline rejected newly retained request telemetry.
This is fresh official-CLI output; no third-party inference establishes its meaning.

The ordinary journey adds 64 global and 75 record-kind-specific typed paths,
all within `api-request`, `api-request-shape` and assistant `requestRef` metadata.
It records two requests and one shape.
The foreground-child journey includes its parent: three parent requests/blobs
plus one per child, hence five request/blob records and three shape records.
Parent continuation requests add `base:string`; request blobs retain nested tool
result content; companion metadata adds `finished:boolean`.
These remain raw evidence, not duplicate conversation/tool events or inferred
canonical completion.

The existing reviewed optional-path mechanism accepts only these observed
field/type pairs, retaining old-writer requirements and explicit unknown-count
bounds of 2/1 for ordinary requests/shapes and 5/5/3 for the child journey.
Additional counts, new fields, wrong types and missing required assistant fields
remain failures.
The companion flag supplies no new lifecycle primitive.
This is bounded journey evidence, not certification of arbitrary telemetry or
background/nested/resumed subagent workflows.

## October 20 native metadata review

### Official writer observations

The [2026-10-20 synthetic CI run](https://github.com/wibus-wee/huihua/actions/runs/39405791409)
used 2.1.304.
The foreground-child parent attachment `agent_listing_delta` adds `builtInPluginTypes: []`.
The ordinary Read/resume capture has no new path.
The empty array establishes no element type or new child identity.
Preserve the attachment as native unknown evidence; do not infer plugin discovery or subagent lifecycle.
Only the exact array path in the child baseline is optional; a populated array introduces unreviewed element paths and still fails.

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

## October 21 native metadata review

### Official writer observations and decision

The official 2.1.306 capture in [daily run 39583348520](https://github.com/wibus-wee/huihua/actions/runs/39583348520) adds request `base:string` and one `api-request-blob` to the ordinary journey.
The blob contains the already recorded first user prompt, not another conversation message.
Three ordinary `api-request` records are now present instead of two.
The foreground-child capture still fits its existing five-request/five-blob bounds.

Keep request telemetry as complete unknown evidence with its PartialParse diagnostic.
Review exactly eleven grouped typed paths (two newly observed global paths), allow one ordinary blob and three ordinary requests, and retain every other bound.
Do not promote embedded messages to duplicate user/tool events.
Wrong types, wrong kinds, future fields and growth above these exact counts still fail.

### Evidence limits

No third-party interpretation is used.
These are observed synthetic official-writer captures, not a release-wide storage contract.
Pinned and latest captures pass local replay; existing journey coverage gaps remain.
See [capture evidence](../../../docs/producer-compatibility.md#october-21-telemetry-review).

## October 22 compatibility review

### Official writer observations and decision

[Daily run 39761943610](https://github.com/wibus-wee/huihua/actions/runs/39761943610) supplies the real writer captures.
Claude Code 2.1.308 adds permissionDecision.ruleSource:string to user records in both ordinary and foreground-child journeys.
This names native permission-decision provenance; it does not grant Huihua permission or create a new conversation event.
Preserve the complete native record and review only this exact typed path in both baselines.

### Evidence limits

No third-party behavior claim is used.
These are synthetic official-writer captures, not a universal format specification.
Production mapping and public APIs are unchanged.
See the [capture review](../../../docs/producer-compatibility.md#october-22-compatibility-review) for replay scope and remaining limits.

## October 24 foreground-child metadata

Official 2.1.310 captures in [run 40082602386](https://github.com/wibus-wee/huihua/actions/runs/40082602386)
contain isBuiltIn:true in both foreground-child companion files.
This was hidden behind the earlier ordinary permissionDecision.ruleSource drift in the daily summary.
The companion's exact boolean path is reviewed as optional for older writers;
other types and unrelated additions remain rejected.
Huihua already preserves the whole companion
in raw records and subagent metadata, so no new canonical meaning is inferred.
All five captured sessions pass independent native evidence and four-surface replay.
No third-party claim or fresh CLI execution is implied by replay.
Artifact 12555931348 SHA-256: b47b8d41941f47b367a46e33338a46e72656043469a8d4689c8cb68aab3983be.

## November 3 foreground-child metadata

The official Claude Code 2.1.317 synthetic producer run
[41639210755](https://github.com/wibus-wee/huihua/actions/runs/41639210755)
recorded `pickedEffortModel` as a string in both foreground child sidecars.
Huihua retained the complete sidecars in native records and subagent metadata.
Review this exact optional path for compatibility with older recordings; do not infer a
cross-provider model-selection event from it.
No third-party interpretation is used.

## November 7 tool input timing

The official Claude Code 2.1.319 synthetic capture in [daily run 42369600010](https://github.com/wibus-wee/huihua/actions/runs/42369600010) contains `toolInputStreamMs: 1` on three assistant records with tool-use content.
The exact numeric field is reviewed as optional in the ordinary and foreground-child baselines; unrelated fields, record types and value types remain subject to drift checks.
Huihua retains the native record and maps the tool call as before.
No new canonical timing semantics are inferred from the name alone.

This is an observed synthetic capture, not a universal storage contract.
Background, nested and resumed subagents remain unverified.

## Claude 2.1.327 assistant writer metadata

Run 44321480142 captured Claude Code 2.1.327 (requested 2.1.292).
Every assistant row now carries `madeBy: "model"`; `promptCacheRequested` and
`toolInputStreamMs` (already optional since the November 7 review) remain
optional. `madeBy` is a writer-attribution constant, not conversation content.
`claude.json` accepts `madeBy` on `assistant`; the foreground-child
`claude-subagents.json` accepts it too — no subagent-specific shape change was
observed.

## November 19–20, 2026: foreground child companion model

The official producer's synthetic captures in runs
[44544229373](https://github.com/wibus-wee/huihua/actions/runs/44544229373) and
[44750241419](https://github.com/wibus-wee/huihua/actions/runs/44750241419)
use Claude Code 2.1.328 and 2.1.329 respectively; pinned remains 2.1.292.
Both latest captures add `model: "claude-sonnet-4-5"` to both foreground
children's `.meta.json` companions, alongside `pickedEffortModel`.
This is
observed native producer behavior, not a documented stable storage guarantee;
no third-party compatibility claim is needed for this change.

The independent inventory groups companions under `null` because they have no
`type`.
Accept only `null:$.model:string` as optional in both `claude.json` and
`claude-subagents.json`: the ordinary inventory includes companion records too.
The ordinary global `$.model:string` path already exists; accept that exact
optional path in the child baseline too.
Preserve the complete companion
as native evidence; do not infer new canonical model semantics.
Other record
kinds, value types, future fields and required-field losses still fail drift
review.
The latest captures contain 88 and 89 records respectively across five
sessions; the changed record count does not broaden the reviewed field contract.

### Latest synthetic capture: 2.1.335

[Run 47040554790](https://github.com/wibus-wee/huihua/actions/runs/47040554790)
exercised 2.1.335.
Both parent and child transcripts add `toolResultScreened` (boolean) and `turnPromptId` (string) on user records.
The same paths occur in run 46774606878.
Preserve these as native evidence; neither field changes message content.

[Run 47251968873](https://github.com/wibus-wee/huihua/actions/runs/47251968873)
recorded empty `toolUseResult.adviceNotes` arrays on two user rows in the
2.1.336 child transcripts.
Allow that array in the child baseline only;
no element shape or message content was observed.
The parent shape did not change.

### Latest synthetic capture: 2.1.337

[Run 47875373608](https://github.com/wibus-wee/huihua/actions/runs/47875373608)
exercised Claude Code 2.1.337.
The ordinary first/resume transcript writes four `api-request-route` records; the foreground-subagent parent writes three.
Each record contains `type`, `provider`, `credential` and `sessionId`; the reviewed values (`customEndpoint` and `key`) identify routing metadata for the loopback producer, not message content.
Keep these records as complete unknown evidence with their PartialParse diagnostics, alongside the existing `api-request*` telemetry records.
Do not infer provider identity, credential authority or routing behavior for canonical events.

The same capture adds `toolLimits.tools` on child user, attachment and assistant rows.
The observed array contains only `"*"` and accompanies subagent-scoped rows; it is writer metadata about available tools, not a permission decision or conversation content.
Huihua already retains the complete native rows, so no reader mapping changes.
Only the exact observed field/type paths and unknown-count ceilings enter the latest baselines; child `toolUseResult.adviceNotes` remains the narrower optional path reviewed earlier.

## December 20: toolResultParts writer metadata

The [December 20 run](https://github.com/wibus-wee/huihua/actions/runs/50615889570)
kept Claude Code 2.1.353 captures failing at the native baseline after all four
read surfaces passed.
User tool-result rows add `toolResultParts`, an array of
objects with `kind:string` and `length:number`.
This is additive writer metadata about persisted tool-result parts; no Huihua
reader reads it and message content is unchanged.
Allow only the observed field/type paths as optional in both the latest and
latest-subagent baselines; captures with or without the field remain accepted,
and any other field or type still fails review.

# Live producer compatibility

This opt-in CI harness tests Huihua discovery and reading against independently inventoried,
real producer-owned stores.
Agent execution only prepares the input:
Native CLI / official recorder → pinned model-api-simulator → producer-owned disk records → Huihua scan/read/open/events.
The manifest declares the exact producer, wire protocol, journey, and remaining gaps for every registered provider.
A successful Agent run is not a successful Huihua compatibility result.
It does not replace historical fixtures or claim all-provider compatibility.

## Ownership and isolation

`tools/producer-compat/claude.ts` owns process execution, loopback requests and scenario assertions.
Huihua production code remains read-only and has no new dependencies or runtime-control API.
Huihua is exercised only through public session entry points; the harness never fabricates or repairs
the live stores.
A test-only independent inventory reads their bytes for comparison.
The simulator and CLI are installed separately from Huihua's dependency graph.
This adds no runtime dependency or alternate production parser.

Each attempt creates a fresh HOME/config/workspace and uses a synthetic key and loopback model URL.
The original Read/resume journey keeps bare mode with only Read allowed.
A separate parent session enables only Agent, disables external setting sources, and runs two
foreground general-purpose subagents sequentially; bare mode disables Agent even when requested.
Nonessential traffic is disabled throughout.
The scenarios use generated sentinels; no real credentials or user stores are inherited.
The simulator CLI's model and control listeners use adjacent loopback ports; the default test ports
are 18887/18888.
Use SIMULATOR_PORT to select another pair.
The explicit queued replies and expected final text prevent an automatic fallback reply from passing.
The CLI reports synthetic model-cost estimates; no paid model endpoint is configured.

All existing runners launch the pinned simulator's public API with `autoRespond: false` on the
producer listener, rather than its permissive standalone demo runner.
Only template synthesis uses an isolated setup-only automatic listener.
Every runner checks its ordered model-request markers, protocol and streaming flag and requires
all queued exchanges to be consumed; missing, extra or mismatched turns fail.
Auxiliary requests remain restricted to explicitly recognized model/token-count endpoints and
must receive an explicitly queued response if the producer requires them.
Failed producer runs preserve their request ledger during shutdown.
Grok's initial title, per-turn summaries and resumed title refresh receive explicitly queued
HTTP 400 metadata-service responses in this text/resume journey.
Their exact order, protocol, streaming mode and purpose markers are audited alongside
the successful conversation requests; ignored metadata failures cannot conceal unexpected calls.
Successful title/summary generation is not certified by this journey.
Hermes title generation is explicitly disabled with its supported
`auxiliary.title_generation.enabled: false` setting in the isolated home for both versions.
Newer one-shot writers already skip titles; the old writer must not leave an unconsumed
title exchange in front of the resumed conversation request.
Grok 1.0.62 retries the initial Responses title request after the synthetic HTTP 400 with
`tool_choice: "auto"`, following the forced `session_title` function request.
Only that exact observed version gets one queued fallback; 1.0.46 and unreviewed versions keep
the single-request expectation.
The ledger checks both tool choices and equality of every
other body field, so changed models, prompts, extra retries and reordered requests still fail.
Request-ledger failures are reported at `producer-requests`, before native-store auditing.
This is a test-harness adjustment, with no reader API, native baseline or package-version change.
Historical evidence: [Grok compatibility run](https://github.com/wibus-wee/huihua/actions/runs/39021214953).

## Checks and evidence

`tools/producer-compat/claude.ts` independently walks the isolated HOME with Node fs and decodes
JSONL with TextDecoder and JSON.parse.
It does not import Huihua's walker, line framer, provider,
or mapper.
Expected session IDs come from the scenario, not scan output.
Child IDs come from native `agentId` with `isSidechain: true`; their native `sessionId` identifies
the parent.
The child filename corroborates this identity and never supplies it.
The child journey requires both native transcripts and exact sibling `.meta.json` files.
Each sidecar's `toolUseId` must match the parent's Agent call and successful result, whose native
`toolUseResult.agentId` must match the child.
Child replies must reach the parent, and the parent must persist its completion sentinel.
Exactly nine model requests cover the original four exchanges and the five subagent exchanges;
extra turns or missing native children cannot pass through a simulator fallback.
Unexpected JSONL without
one native identity fails inventory review rather than disappearing through the provider's filters.
This deliberately small oracle supports this isolated Claude scenario only; it is not a discovery
framework or a second general provider implementation.

- Compare the complete session inventory against scan: provider, source path, format and ID;
  missing, duplicate and extra refs fail.
- For every source, compare every nonblank physical row against records: count, order, sequence,
  original text (including line endings), complete native value, provider, path and physical line.
  Raw text retains number spellings that JavaScript numbers cannot represent exactly.
- Verify every event's source record, ID, timestamp and explicit envelope lineage.
  Check exact
  same-record text, model, tool arguments/results, call IDs, error flags and complete native usage;
  unsupported record types retain complete unknown payloads.
  Check created/updated/workspace facts.
- Compare companion records against their complete native bytes and actual source paths, without
  inventing a physical JSONL line; check child `id`, `parentSessionId` and sidecar metadata.
- Run the independent assertions against read, snapshot, streamed records and streamed events;
  agreement between Huihua interfaces alone is not the oracle.
- Negative output mutations cover missing/duplicate/reordered rows, lost fields/text, wrong physical
  lines, missing events, wrong associations/times/identity and corrupted text/tool/usage/unknown data.
  These tests alter copies of outputs, never the live Agent stores.
  Subagent mutations additionally cover absent children/sidecars, colliding identities, lost parent
  lineage, broken spawn references and failed or unfinished child results.

The semantic assertions intentionally cover the produced text/tool/usage surface, not every
possible Claude block.
A new unreviewed content shape stops the check for review; raw evidence
preservation alone does not establish normalization support.
Diagnostics still distinguish known
unsupported metadata.
Source generation/inventory failures are not labeled Huihua parser defects.

The shared native audits now compare both user and assistant text and native model fields,
complete native usage payloads and their record associations, record/event sequences, source
identity and unexpected or missing unknown diagnostics.
Physical JSONL evidence retains exact line endings and physical positions; companion evidence
uses its own source path and complete bytes.
Provider-specific timestamp checks cover the formats exercised by these journeys.
Kimi separately verifies context user messages, loop text, usage records and timestamps; usage
mirrors in `step.end` must not become additional usage events.
These checks do not certify ungenerated tool, permission, reasoning or lifecycle scenarios, or
infer usage from raw-only metadata.
Every enabled producer now has a reviewed structural baseline from real synthetic CLI evidence.
Native field renames, removals, nesting changes, added fields and type changes fail with explicit
added/removed paths, grouped by native record kind; no baseline is automatically accepted.
SQLite checks observe decoded JSON payloads as well as table columns.
Unknown-event growth, structured fallback growth and changed diagnostic counts also fail.
This detects upstream format drift that could break Huihua reading; a shape-only change is a
review signal, not proof of a reader defect.
Semantic native-to-Huihua assertions still detect wrong interpretation when field types stay the same.
Baselines certify the fields produced by the declared journey, not ungenerated provider features.
In a copy of the pinned Pi CLI capture, renaming both user messages' `message.role` to
`message.speaker` made Huihua emit zero user messages while the prior native audit still passed.
The new baseline rejected the changed record layout.
This is an upstream-field-change regression, distinct from corrupt or truncated input files.
Twelve independent captures also passed their reviewed baselines; Kimi's observed optional
`lastTurnReason:string` is narrowly allowlisted without accepting other types.

On 2026-10-09, the pinned real Pi, Qwen, Copilot, OpenCode, Cline, ACP/Qwen, OAR/Pi and
DeepSeek captures were compared against the prior audit and these strengthened assertions.
All eight intact captures passed.
Across 29 output mutations, the prior raw-only audit accepted every case and the new audit
rejected every case: lost user messages or usage, changed assistant models, and wrong evidence
sources.
Event sequences remained contiguous during event-removal mutations and native records remained
unchanged, so semantic failures did not depend on incidental sequence holes or missing raw data.
The original unqueued-model-request reproduction returned HTTP 200; the strict producer listener
returns HTTP 400 instead.

The test requires discovery without scan failures, preserved user/assistant sentinels, exact tool
arguments, matching call/result IDs and ordering, successful tool output, and equality between
read(), open().snapshot() and open().events().
It reports unknown types/counts, diagnostics, structured fallback blocks and value-free native
field/type paths, collected directly from disk before Huihua parsing.
The checked-in baselines come from the pinned real producer, not an invented store.
The original Read/resume baseline remains separate from `baselines/claude-subagents.json`, which
covers the new parent, both children and their companions together.
Paths are additionally grouped by outer native record type so a field in one record type cannot
mask its disappearance or type change in another.
New unknown types, increased unknown counts, structured fallback growth, extra diagnostics or
field/type drift fail distinctly at the compatibility-baseline stage.
Existing known unknown records remain raw evidence, not newly supported semantics.

Field paths are structural observations, not an authoritative inferred JSON Schema.
An added optional
field can intentionally trigger review without constituting a breaking change.
Missing expected text
or tool semantics is a hard failure even if unknown counts do not increase.
Baseline updates require inspecting the report and native evidence; the harness never auto-accepts them.
Unknown events and their diagnostics are not counted as two separate unknown records.

Pinned versions and the simulator commit are owned by tools/producer-compat/manifest.json.
The daily scheduled canary resolves the latest Claude Code version while keeping simulator/scenarios
fixed, and records the version in the run summary.
Producer jobs emit CI results and synthetic artifacts; the trusted daily reporter described
below owns issue publication.
Startup, scenario, producer, read and drift failures retain a stage.

## Run locally

Install the simulator at the pinned commit with its locked dependencies, and install the pinned
Claude Code package in a separate directory.
Then run:

```sh
SIMULATOR_DIR=/absolute/path/to/model-api-simulator \
PRODUCER_BIN=/absolute/path/to/producer/node_modules/.bin/claude \
COMPAT_REPORT=/tmp/producer-compat-report.json \
pnpm test:producer-compat
```

The harness requires Node 24.
Its output includes the isolated artifact directory.
Data is synthetic,
but inspect artifacts before sharing them.
This test is opt-in and is not run by ordinary pnpm check.

## Current limits

A Codex 0.160.1 pilot on the development host failed before model requests because its app-server
sandbox helper rejected the socket directory.
This is an environment/startup blocker, not a Huihua
parse result.
Codex is not silently skipped or marked green in this workflow; no Codex CI lane is
claimed yet.
Tool failures, cancellation, compaction and other providers remain future scenarios.
Claude background, nested and resumed subagents are not certified by the foreground journey.

## Foreground subagent baseline provenance

On 2026-10-09 Claude Code 2.1.292 and simulator 4357945b88d16a1a3155c39305ce135dc66b9510
generated five sessions and 72 evidence records, including two real `.meta.json` companions,
from nine model requests in a fresh isolated HOME.
The new parent and children contributed 213 field/type paths and 258 per-record-type paths.
Review covered native child identity/sidechain envelopes, both Agent inputs and results, companion
spawn references, tool schemas and foreground completion; all four Huihua read surfaces passed.
The already-reviewed optional gitStatus and permissionDecision metadata paths remain optional;
child IDs, parent lineage, companion fields and spawn/result associations remain required.
The harness has no baseline-update mode and never writes the producer's transcripts or companions.
Running this same real journey with the pre-fix adapter at 991d2f5 failed discovery because both
child refs used the parent ID.
The adapter after #25 passes discovery and all independent evidence checks; this regression
therefore exercises the actual #24 failure rather than only a hand-authored child example.

## Cross-host calibration

The first GitHub-hosted run completed the semantic journey but failed the initial local baseline.
Inspection of its synthetic native JSONL showed an extra initialization `last-prompt` and
`atis-latch` record.
Observed maxima are therefore 3 and 2 respectively; other unknown counts
remain unchanged.
The attachment's `context.gitStatus` string was absent on GitHub's runner,
so that one field path is explicitly optional.
New field paths, other missing paths and counts above
these observed bounds still fail.
This is reviewed environment variation, not automatic acceptance
of an upstream schema change. [Initial CI evidence](https://github.com/wibus-wee/huihua/actions/runs/37650773174).

## Independent audit baseline provenance

On 2026-10-08 the pinned Claude Code 2.1.292 and simulator 5bdf08c produced an 18-record
resumed session and a 9-record independent session in a fresh isolated HOME.
All 27 raw rows
passed the new independent read audit.
The 151 per-record-type paths for the original resumed
scenario were reviewed against those native files; the old ungrouped paths had no additions or
removals.
Only the already-reviewed attachment.context.gitStatus remains optional in the grouped
baseline.
Existing unknown maxima are unchanged; there is no automatic baseline-update mode.

The report includes each discovered native source and record count.
A separate `.failure.json`
records the failed stage and exact assertion, preserving any structural report already written.
Native inventory and request ledger remain in synthetic artifacts.
Exact assertions identify the
session, file and physical row; deep equality differences identify changed fields or values.

## GitHub Actions summary

The always-run summary step displays independently inventoried session and raw-row counts,
plus separate scan, read, snapshot, record-stream, event-stream, scenario and baseline results.
A check passes only after every native source has passed that check.
Failed and unrun checks
remain distinct; producer/setup failures do not imply a Huihua parser failure.
The progress sidecar retains completed checks and the failing stage/assertion.
Missing progress after setup failure or interruption cannot produce a successful summary.
Detailed reports and synthetic evidence remain in the run artifact.
This presentation is CI-only
and does not change the library API or compatibility baseline.

## Kimi live lane

The independent `kimi` job pins Kimi Code 2.1.1 for PR/push runs; scheduled canaries
resolve its latest npm release.
It tests the PR checkout, not a downloaded Huihua release.
Kimi runs with a fresh HOME, telemetry/title generation disabled and a synthetic
loopback Anthropic provider, then persists a first turn and a resumed reply.
No tool or subagent is requested by the simulator.

The harness independently inventories wire.jsonl and state.json, verifies scan identity,
and compares raw native values before checking the two persisted assistant messages
against read, snapshot, record streaming and event streaming.
The reply oracle reads `agent.message.appended.message.message` directly from disk when present.
When this projection is absent, it instead reads persisted `context.append_loop_event` text parts;
the Kimi 2.6.1 capture in daily run 43431594662 contains both scenario replies in that form and no message projections.
The two representations are not added together because they may mirror the same replies.
missing, changed, reordered or duplicate normalized replies fail.
It is scenario-local, not a full Kimi parser or a baseline for all Kimi shapes.
There is no expected-failure allowance or continue-on-error: a compatibility defect makes
this job red while the ordinary quality suite can still pass.
Summary and artifacts run even on failure, preserving exact stage and source evidence.

The published Huihua 0.4.0 reproduced zero normalized assistant messages for two
native Kimi replies on 2026-10-08; raw values were preserved as unknown evidence.
The live lane guards this behavior without changing the provider implementation.
Run locally with SIMULATOR_DIR, PRODUCER_BIN and optionally COMPAT_REPORT set, then
`pnpm test:producer-compat:kimi`.

## Codex live lane

The Codex job pins CLI 0.161.0 and uses the OpenAI Responses simulator, a fresh
HOME/CODEX_HOME and workspace-write sandbox by default.
It requests only a deterministic read of a synthetic file, then resumes the same
thread for a second reply.
It never delegates repository work or uses real model credentials.
The oracle independently inventories native rollout JSONL, compares every raw row,
checks same-record messages and tool call/result IDs, and requires both reply sentinels.
Codex's mirrored event_msg and response_item evidence is not silently deduplicated.

The native shape/unknown/diagnostic baseline must be reviewed against a real writer run.
A missing baseline is a failing review gate, not an expected-failure exemption.
Startup errors are reported separately and never counted as parser failures or passes.
Synthetic output and failure evidence are uploaded even when a stage fails.
The development cloud's 0.161.0 pilot failed before model requests because the
app-server sandbox rejected its socket directory; GitHub runner verification is required.
The user approved disabling the inner Codex sandbox only for this synthetic GitHub job
on 2026-10-08 after its shell read failed with bwrap loopback Operation not permitted.
Both GITHUB_ACTIONS=true and CODEX_COMPAT_UNSANDBOXED=1 are required for that override;
local runs keep workspace-write.
No credentials, real workspace data or upstream model endpoints are used.

### Codex baseline provenance

Reviewed the real Codex CLI 0.161.0 run at commit b905038 on 2026-10-08:
[calibration evidence](https://github.com/wibus-wee/huihua/actions/runs/37727960950).
It persisted one resumed rollout with 29 rows; raw acquisition, both replies, a successful
synthetic file read and resume passed before the deliberately missing baseline review gate.
The reviewed baseline contains 214 ungrouped and 248 outer-record-type field paths,
zero structured fallback blocks, and ten PartialParse diagnostics corresponding to
known unknown evidence: task_started (2), world_state (1), item_completed (5), and
thread_settings_applied (2).
These are retained lifecycle/state or mirrored item records, not newly supported semantics.
Canonical assistant replies and tool outputs are independently checked against response_item
rows, so accepting these known unknowns does not excuse missing message content.
There are no optional field paths, automatic updates or widened unknown limits.

## Daily tracking and incident issues

Daily schedule: 05:17 UTC (13:17 Asia/Shanghai).
After this workflow is merged to the default branch, each provider runs both pinned and
latest CLI lanes against the same Huihua commit; PR/push runs keep pinned lanes only.
Manual runs can choose both lanes and opt into issue publishing on the default branch.
The live jobs have read-only repository permissions and separate synthetic artifacts.
A default-branch-only publisher has issues:write and never installs or executes artifacts;
it reads validated structured lane results, not native stores or arbitrary scripts.
No issue is published from pull requests or non-default branches.

One fixed issue, identified by `huihua-daily-compatibility:v1`, holds the current six-lane
matrix and one bot-owned history comment per UTC day.
Re-runs update that day's bot comment; human notes outside the managed body section remain intact.
Missing, duplicate or wrong-commit artifacts are incomplete, never passing.
Provider versions, the Huihua commit, stage, native counts, Actions links and uncovered
Kimi/tool/schema scenarios stay visible even when all implemented checks pass.

Anomalies use provider, verdict, stage and a normalized error fingerprint for deduplication
across pinned/latest, versions, temporary paths and run timestamps.
Read failures, schema review and environment/incomplete incidents are titled distinctly;
an issue is not an automatic claim of a Huihua parser root cause.
Existing incident issues receive a dated evidence comment, including closed incidents;
the publisher does not automatically close or reopen any issue.
A closed daily tracker stops publication for manual review.
Failed or uncertain writes are not blindly retried; later runs reconcile stable markers first.
It never accepts a baseline automatically or patches product code.

The publisher supports read-only preview with COMPAT_PUBLISH unset; production writes
require schedule/workflow_dispatch on the default branch plus an explicit publish flag.
The reporter classifies missing/stale/duplicate results, preserves managed text boundaries,
deduplicates incidents and escapes Markdown/mentions.
Layout is reviewed through a read-only
preview, not a separate unit-test suite for each reporting script.
The dashboard leads with actionable exceptions, then three provider rows with pinned/latest
columns, explicit coverage gaps and collapsible evidence.
Native counts are evidence, not a score.

Evidence upload is part of daily completeness: successful parser checks with failed
artifact delivery produce an incomplete lane, not a daily PASS.
Codex uploads only stable reports, native rollouts and the synthetic input file;
its background plugin-clone locks and unrelated runtime databases are excluded.
The 2026-10-08 PR validation exposed a disappearing .git/shallow.lock during archive
creation; narrowing evidence paths fixes that delivery race without weakening parsing checks.

## Reviewed Claude 2.1.293 permission metadata

[Issue #19](https://github.com/wibus-wee/huihua/issues/19) was produced by the
[2026-10-08 six-lane run](https://github.com/wibus-wee/huihua/actions/runs/37737328660).
Claude 2.1.292 passed; 2.1.293 preserved two sessions and 31 rows, passed discovery,
read/snapshot/stream, tool roundtrip and resume, then failed the native shape baseline.
Its user/tool-result row added permissionDecision with decision=accept, source=config
and reasonType=rule.
Only this object and these three string paths are accepted as reviewed optional fields,
including their user-record grouping; other additions, type changes and missing required
paths still fail.
The pre-existing optional gitStatus path is unrelated.
Raw preservation does not establish that permission semantics are fully represented by
canonical events, and this automatic config/rule decision is not evidence of human approval.
No production mapper or event schema changes are included.

Native shape failures carry an explicit added/removed path diff through progress and lane
results into the Summary and incident report.
Reports bound visible paths and retain the complete diff in synthetic artifacts.
Distinct path diffs receive distinct incident fingerprints; unchanged diffs still deduplicate
across lanes and runs.

## Reviewed producer metadata additions (2026-10-13)

The [2026-10-13 scheduled run](https://github.com/wibus-wee/huihua/actions/runs/38399732301)
completed discovery, read, snapshot, record-stream and event-stream checks for all four latest
lanes below.
Each stopped only at the structural baseline gate, with added paths and no removals.
The `synthetic-{acp,copilot,grok,qwen}-compatibility-latest` artifacts contain the
native evidence for these lanes.
The exact observed paths are recorded as optional in the provider baselines: pinned versions need
not contain them, while any other new path, type change, removal of a required path, new unknown
record or semantic mismatch remains a review/failure.
The baseline evidence still identifies the
pinned producer capture; this section records the separate latest-lane evidence for these additions.

| Provider and latest version | Reviewed native additions                                                                                                                                                   | Decision                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| ACP / Qwen Code 0.25.1      | `session/update` agent-message metadata: `executionLifecycle` object, with duration/end/start times, execution/session/prompt IDs, model, kind, phase, outcome and version. | Producer-specific lifecycle metadata; preserve as native evidence. No generic ACP event mapping from one Qwen capture. |
| Copilot 1.0.96              | `session.usage_record.data.usage.requestBodyEncoding` and `requestBodyWireBytes`.                                                                                           | Request transport metadata, not token usage. Keep out of usage totals.                                                 |
| Grok 1.0.52                 | `session/update` agent-message metadata `requestTrimmedTokens`.                                                                                                             | Request-trimming telemetry, not billed input usage. Keep out of usage totals.                                          |
| Qwen Code 0.25.1            | Eleven `systemPayload.uiEvent` execution-lifecycle fields, plus `executionContext` and its `approvalMode`, `authType` and `modelId` fields on user records.                 | Preserve as system/user native evidence; no new canonical events or session model inference.                           |

These are reviewed optional shape additions, not a release-wide schema guarantee and not evidence of
new consumer-facing semantics.
The ordinary native-to-Huihua assertions remain responsible for
messages, tools, errors and usage; a future request to expose these metadata fields should be reviewed
separately against a consumer need and more than this single synthetic journey.

## All-provider manifest and reusable runners

`tools/producer-compat/manifest.json` is the inventory of all 20 registry providers.
A policy test rejects omissions/duplicates.
The workflow derives its matrix from
that file; the same entries drive installation, required checks, job summaries,
and the daily dashboard.
A missing result cannot make an enabled lane disappear.
Disabled entries remain visible as NOT CERTIFIED with a concrete reason.

- `catalog.ts` resolves pinned/latest installations and records exact versions,
  executable hashes, manifest hash, source, and simulator commit in an installation manifest.
  Native fx/Grok pinned binaries are hash-checked; Python/Hermes pins an upstream
  commit and uses its frozen lockfile.
  The publisher imports only data/Node-builtins,
  installs no packages, and does not execute downloaded evidence.
- `live.ts` shares isolated HOME/config, real first-turn/resume execution, expected
  simulator replies, and bounded process cleanup across the CLI producers.
- `native.ts` owns scenario-scoped independent oracles: Node filesystem/JSON,
  Node's native SQLite reader, and the zstd executable.
  It never imports Huihua's
  discovery, decoder, or mapper.
  Native rows and assistant text/record association
  are checked across read, snapshot, streamed records, and streamed events.
- `recording.ts` records actual Qwen ACP JSON-RPC and official OAR voyages from
  a Pi runtime.
  These are format+producer checks, not fabricated notifications,
  and do not certify all ACP servers or every OAR runtime.
  Both currently cover
  a first turn, not process-restart resume.

Cline 3.0.70's `--id` switches to interactive mode and clears the prompt, so its
`--json` resume is rejected by the producer.
Its first-turn lane declares that gap.
New lanes do not inherit Claude/Codex's tool or reviewed native-baseline claims.
The model replies are deterministic local protocol scenarios; no paid model or
real account credential is used.
Native tools need their own runtimes (including
Python 3.14 for Hermes); these are test-only, not Huihua dependencies.

### Verified discovery from the new live checks

On 2026-10-08, fx 0.0.13 wrote a schema-version-4 `session.json` plus an
`events.jsonl` containing both sentinel replies in one resumed conversation.
Huihua discovered the native ID, but `read` raised `UnsupportedSchema: unsupported
fx snapshot schema`.
The old reader expected schema version 3 and checkpoint snapshots.
The fx parser now reads schema-4 metadata with the current conversation log while preserving the legacy snapshot path.
The captured regression first reproduced that failure; a fresh fx 0.0.13 first-turn/resume run then passed scan/read/snapshot/records/events, independently matching all seven native records.
No continue-on-error, fabricated old store, or automatically accepted baseline hides the failure.
Tool roundtrip and reviewed shape-baseline certification remain explicit gaps.

## Primitive-review inputs

Every successful read emits `primitive-review.json` and
`primitive-review.prompt.txt`; a failed read emits a packet with native inventory
and an explicit unavailable canonical result.
Packets include current contract
and mapping source with hashes, producer/version/protocol, exact record pointers,
canonical events, diagnostics, and bounded neighbor context.
Complete evidence
remains in the uploaded synthetic artifacts; truncation is explicit.

The prompt distinguishes metadata-only, missing existing mapping, extension of
an existing primitive, a candidate new primitive, and insufficient evidence.
It
requires a concrete consumer need and source-record/pointer citations, and treats
all native/model text as untrusted data.
Existing unknown/raw-only records are
included even without shape drift.
A config/rule permission decision is not
assumed to be human approval.
No external LLM is called, and no review can accept
a baseline or change the public event contract automatically.

## Change-scoped PR checks

The same manifest maps source/fixture paths to provider scope labels and those
scopes to runnable lanes.
The catalog summary lists selected providers, scope
labels, selection reasons, and affected providers without a certified producer.
These scope labels are internal classifications shown in the summary; the job
has no permission to write labels onto a PR.

- A provider's code, native fixtures, or dedicated oracle/baseline selects that
  provider.
  A rename across providers selects both the old and new paths.
- Documentation, provider RESEARCH files, tests, tools/policy.ts and the usage consumer run regular
  quality checks without installing native CLIs.
- Manifest changes compare parsed base/head JSON: changed provider entries select
  those providers; formatting and provider order alone select none.
  PR comparisons use the same merge base as the path diff, not an independently advanced main.
  Global fields, inventory, availability or path-routing changes require every lane.
  Missing, malformed or unsupported comparison data also require every lane.
- Shared ingestion/contracts/registry, shared harness/selector, dependency
  changes, and any unclassified path conservatively select every runnable lane.
- Scheduled and manual runs keep the full pinned/latest matrix, independently
  of repository paths, to detect upstream producer changes.
- Manual `ci:all` or `ci:provider:ID` PR labels can only expand the selection.
  They are read fresh when a PR check runs or is rerun.
  Adding a label alone does
  not start a new workflow; rerun the check after applying an override.
  There is
  no skip label that can hide a required lane.

Native checks run on PRs and main-branch pushes, avoiding duplicate real-CLI runs
for both a feature-branch push and its PR update.
The selector uses the real Git comparison with full checkout history and
`--no-renames`, and treats missing comparison data or failed label reads as full
coverage.
An empty matrix is intentionally skipped, not an Actions matrix error.
The stable `producer compatibility result` job fails on selector failure,
selected-lane failure, or cancellation; it succeeds on a justified empty
selection without claiming any missing native-reader coverage.
Quality CI keeps
running separately.
The captured fx fix (PR #22) is a regression case: its parser, fixtures, shared
test file, policy assertions and fx-only manifest gap update now select only fx.
A PR changing the selector itself still selects all lanes to validate that shared infrastructure.
Live failures remain red whenever their scope is
selected; routing never changes an assertion or accepts a baseline.

## Reviewed Claude 2.1.295 and Codex 0.162.0 drift

The [2026-10-09 scheduled run](https://github.com/wibus-wee/huihua/actions/runs/37926896716)
at Huihua 8d7e728 passed acquisition, same-record semantic assertions, tool roundtrip and resume
for both versions, then raised [Claude #31](https://github.com/wibus-wee/huihua/issues/31)
and [Codex #32](https://github.com/wibus-wee/huihua/issues/32) at the structural baseline.
These observations concern the synthetic journey, not a complete private-format specification.

Claude 2.1.295 adds `assistant.requestedModel` (string).
In this capture it equals the requested
model; `message.model` still supplies the recorded response model.
The new outer field remains
in raw evidence and must not overwrite the response model.
Only that exact record/type path is
accepted as optional, alongside the existing reviewed permission metadata; different types or
placement still fail.

Codex 0.162.0 adds `task_started.turn_attribution` containing turn/root identifiers, `exec`
trigger and null parent/initiating-agent fields.
It omits the three old turn-context fields
`current_date`, `timezone`, `workspace_roots`, and the `CommandExecution` mirror's `stdout`,
`stderr`, `formatted_output`.
The mirror retains `aggregated_output`, exit code and command;
the `response_item.function_call_output` retains the successful tool result.
The new attribution
remains complete unknown evidence; turn context remains complete system evidence.
No new
public primitive or production parser change is justified by this journey alone.

The Codex harness owns two complete reviewed path shapes in its existing baseline file.
It reuses `assertNoProducerDrift` for each, retaining the pinned shape and all common unknown,
structured-fallback and diagnostic checks.
This is deliberately not a union of optional additions
and removals: a partial hybrid, lost tool-result path, attribution type change or unknown growth
still fails.
When neither shape matches, report the smaller exact drift for review.
Future shapes
are never accepted automatically.
Shared runtime and provider code are unchanged.

Native artifacts were checked against GitHub's SHA-256 digests before inspection:

| Artifact                                | SHA-256                                                          |
| --------------------------------------- | ---------------------------------------------------------------- |
| synthetic-producer-compatibility-pinned | 98d6e6bd66f5c9d0ecfbf8e8660a01805aeed187561785ad94e5301d44718a88 |
| synthetic-producer-compatibility-latest | c7ce0c4384886dce3e7ab72987a0f3ebf93dd8743c2b2eb4e3cc69870f2a1f6d |
| synthetic-codex-compatibility-pinned    | 827c397ffbfb35cb0ed242fc472d4a208b48a1ea2c8fbb56b2efb6080fa26a27 |
| synthetic-codex-compatibility-latest    | e8651cacbbd6ea9c3a8156422ceb1a3a268c1096813308367adb5bca3f2e5053 |

Local replay first reproduced both baseline errors with the previous code.
After this review,
all four archived captures pass scan/read/snapshot/record-stream/event-stream audits and exact
native paths: six sessions, 120 rows total.
Codex scenario assertions also pass.
Replay does not
claim a fresh CLI execution; synthetic historical captures are inputs, never repaired stores.

### Refresh against v0.4.4

The PR refresh retains main dd63e93's exact simulator request ledger, exhausted-queue
checks, independent native oracles and foreground Claude subagent journey.
Fresh local runs of Claude 2.1.292 and 2.1.295 both passed scan/read/snapshot/record/event
and scenario assertions before exposing a separate subagent-baseline mismatch:
three parent `atis-latch` and `last-prompt` records instead of the earlier two.
The reviewed upper bounds are three, not an unbounded allowance; unknown kinds and
fourth occurrences still fail.
Records are retained without deduplication.
Claude 2.1.295 additionally writes `assistant.requestedModel:string` and
`user.toolUseResult.canContinueAgent:boolean` in this journey.
Only those typed
metadata paths are optional.
Native child identity, spawn/result association and
response text checks remain required; the new boolean remains native evidence.
The focused regression failed before this baseline update.

Local Codex 0.161.0 and 0.162.0 attempts stopped before producing sessions because
the cloud sandbox helper rejected its app-server socket directory.
No sandbox
setting was changed to bypass that failure.
Fresh verification uses GitHub-hosted
synthetic CI, where the existing runner already has its reviewed CI-only override.

After the narrow update, fresh 2.1.292 and 2.1.295 runs both passed every required
stage, including five independently audited sessions each, native child lineage,
tool roundtrip, resume, exact request ledger and exhausted simulator queue.

[Fresh GitHub-hosted Codex validation](https://github.com/wibus-wee/huihua/actions/runs/37956554952)
passed both manifest-pinned 0.161.0 and current 0.162.0 against the refreshed code.
Both jobs independently produced native stores and passed tool roundtrip, resume,
scan/read/snapshot/records/events, semantic, native-shape and diagnostic assertions.
The temporary two-lane workflow was removed after retaining its CI evidence.
Final changes are limited to the compatibility code, reviewed baselines, regression
checks and their documentation; the ordinary workflow remains unchanged.

### Grok fallback recovery validation

On 2026-10-18, the recovered fix passed the full `pnpm check` (476 tests, no failures or skips,
plus lint, types, dependency policy and installed ESM package checks).
Fresh isolated live journeys for Grok 1.0.46 and 1.0.62 each passed scan, read, snapshot, records,
events, native baseline and scenario checks, independently auditing one session and eight records.
The simulator was pinned to `4357945b88d16a1a3155c39305ce135dc66b9510`.
Official binary SHA256 values were `41626a53292324140b92556b9d42ff5542e3dcd04aff85eafb8689dd4adb44fc`
for 1.0.46 and `2a46d9e4d7ebd7a9cff7f95716714b19dad5f21dd2a497822400b1fb128969aa` for 1.0.62.
These results cover synthetic loopback text/resume journeys, not every provider or paid service.

## October 20 metadata review

Source: [daily run 39405791409](https://github.com/wibus-wee/huihua/actions/runs/39405791409)
on Huihua `24220a2a`.
All pinned lanes passed; four latest lanes reached baseline
review after discovery and all read surfaces passed.
No removed field was reported.
The downloaded ZIP digests were independently verified:

| Provider            | Artifact    | SHA-256                                                          |
| ------------------- | ----------- | ---------------------------------------------------------------- |
| Claude 2.1.304      | 12257930238 | 3c1151c0098daba80092c64598beb050a073c332eed11a9140eee1a19107431d |
| Copilot 1.0.100     | 12257940154 | 22e5c181bccdffef02b4ebdcb761971dbba19f28f9f2070a29ad43e4d77cb61e |
| DeepSeek 0.2.1-rc.2 | 12257520867 | ccd5f54cf487b69db78402880ac8465cec1c543ca17368fd9b77d383afab8f20 |
| Hermes e3f75a0      | 12258035126 | 5d8d9a2e5808dc629608c30586ee906f6b724efd0ab032f4a961f09ae1901e90 |

Only nine exact typed paths are added to the existing optional-path mechanism:
one Claude child-journey array, one Copilot usage string, six DeepSeek tool-schema
paths, and one Hermes state number.
No wildcard, unknown-count budget, diagnostic
allowance or required-field set is changed.
Provider research files document the
meaning and why existing raw/system/usage representations suffice.

The four focused drift cases failed against the old baselines and passed after
these additions.
Negative cases retain wrong-type, wrong-kind, required-loss and
future-field rejection.
Metadata regressions check Claude does not invent a child,
Copilot retains the complete usage object, DeepSeek retains declarations without
inventing execution, and Hermes preserves the revision through SQLite read,
snapshot, records and events without turning it into updatedAt.

Local replay of the downloaded native stores passed discovery and all four read
surfaces: Claude five sessions/86 records plus foreground-child associations,
Copilot one/15, DeepSeek one/27 and Hermes one/five.
The updated exact baselines
also passed.
This is replay of genuine CI captures, not a newly launched producer
journey or a claim that background/nested subagents and other existing gaps are certified.

The same run's pinned captures were also downloaded, hash-verified and replayed
through the same native oracles and read surfaces.
All four passed: Claude five
sessions/72 records, Copilot one/15, DeepSeek one/27 and Hermes one/five.
The pinned ZIPs are artifacts 12257695338, 12256771288, 12257161011 and 12257735437;
their SHA-256 values are respectively
`3fe4abdd361785f754830f1069407284ca3786521f3884ae22b1a8f26be9cb46`,
`2571834a904b99cf656949ea5157cab2b767f7d79d601b771c3fbb825d145b64`,
`06a9dc3623918226ec04995e63e00bbcbe25c5511b46eb66fdf89b35231cd89c`, and
`7d8a4b9beea20fb0093e6c41fdcde496986a19dd6689e12968f51d1ca7605282`.
This verifies the reviewed additions did not displace the old writer requirements.

## October 21 telemetry review

[Daily run 39583348520](https://github.com/wibus-wee/huihua/actions/runs/39583348520)
on `4548c788` reached native-baseline review for Claude 2.1.306, Copilot 1.0.101
and Kimi 2.3.0 after the read surfaces passed.
The changes are additive metadata,
not confirmed conversation loss.
Three focused drift reproductions fail against
the previous baselines and pass with the exact reviewed field/type additions.

The downloaded ZIP SHA-256 values were verified before inspection:

| Capture        | Artifact    | SHA-256                                                          |
| -------------- | ----------- | ---------------------------------------------------------------- |
| Claude latest  | 12338281961 | d11183949c3a2c04697032499dd7438fdfcc3cc93c22469471a070af61a38c7f |
| Claude pinned  | 12338521002 | 1e6f4f3fb87dd8b1b2daa7943a8c06120889fb7e54b2f9fe615280cb3434a7c7 |
| Copilot latest | 12338346800 | 65f1b1f5d6268a8a68e9658f2007484e4b413cc42acdd01840f90aa35b9aeecd |
| Copilot pinned | 12338276944 | 4da2dc7f7ea35b2b5f8028f9036469c475e18e5e4a7f5af1c3027c93f598a4f8 |
| Kimi latest    | 12337847231 | de3d11bea2a80e82bb88db17a15fed0bde64e33d548fab99d614240a2ed39398 |
| Kimi pinned    | 12338087159 | d9533aa8f1e6e440074853b59595280c7769dda58ce4d7b303b900b6a19cef51 |

The October 21 report stated that local native replay passed discovery, read,
snapshot, records, events and exact baselines for all six captures.
The October 22
run disproved the complete-baseline claim for Kimi latest: its additional diagnostic
was not accounted for (see correction below).
Reported read-surface counts were: Claude latest five sessions/88 records and pinned
five/72; Copilot one/15 per lane; Kimi one/41 per lane.
Claude foreground-child
associations and Kimi native reply/fact checks also passed.
This replays captured
real writer output; it is not a fresh producer run or broader journey certification.

The review adds 24 exact grouped optional paths and 11 global optional paths.
Claude ordinary request telemetry now permits three requests and one blob; Kimi
permits one change-notifier snapshot.
Other unknown bounds, required fields and
structured-content checks remain unchanged.
New regression cases reject wrong
types/kinds, future fields, required-field loss and growth above the reviewed bounds.
Read-surface tests retain complete payloads and diagnostics without turning request
copies into messages, configuration names into spawned children, or usage counters
into tool executions.
Production parsers, public APIs and dependencies are unchanged.

The complete local `pnpm check` passed on 2026-10-21: 488 tests, zero failures or
skips, lint, strict types, Knip, dependency/layer policy and the installed ESM
package check (66 files).
No production parser, dependency, package version or
workflow change is needed for this compatibility-only review.

## October 22 compatibility review

[Daily run 39761943610](https://github.com/wibus-wee/huihua/actions/runs/39761943610)
on c47ae8fa produced 27/32 passing lanes, with all pinned lanes passing.
Issues #61, #62 and #65 report additive typed metadata in ACP, Claude and Qwen;
Issue #64 exposes the Kimi diagnostic-count omission from the previous review;
Issue #63 is a Grok request-plan mismatch before native reading, not confirmed parser loss.

Exact optional fields are reviewed in both global and record-kind-specific paths.
Claude's addition occurs in ordinary and foreground-child baselines.
No production parser, public API, dependency, workflow or package version changes.
The focused reproductions failed before the changes and passed afterward.
Negative cases retain wrong-type/kind, future-field, required-loss and extra/missing
diagnostic rejection.
The Grok fallback is restricted to observed versions 1.0.62
and 1.0.67 and preserves same-body-except-tool-choice assertions.

### Kimi correction

The earlier latest replay claim was too broad: allowing changeNotifier.snapshot
fields and its unknown count does not also allow its diagnostic.
The pinned base
contains 14 PartialParse entries; a capture with the optional snapshot contains 15.
optionalDiagnosticRecords declares only the reviewed record-to-code contribution;
assertNoProducerDrift still bounds unknown counts before diagnostic expansion.
The independent Kimi oracle verifies one diagnostic per unknown record.
No generic diagnostic range or ignored diagnostic is introduced.

### Native replay and evidence

All ten downloaded pinned/latest captures pass local discovery and the read,
snapshot, records and events surfaces, using the independent native oracles.
Exact baselines pass, including the actual assertNativeBaseline diagnostic check
for Kimi and the foreground-child baseline and identity checks for Claude.
ACP latest/pinned contain 12/10 records; Qwen 12/8; Grok 8/8;
Claude five sessions with 88/72 records; Kimi one session with 41 records per lane.
Grok's captured request ledger passes the corrected complete request plan.
This is offline replay of real captured writer output, not a new live producer run;
it cannot certify simulator queue exhaustion for the changed Grok live plan.

ZIP digests were checked against GitHub artifact metadata before reporting replay:

| Capture       | Artifact    | SHA-256                                                          |
| ------------- | ----------- | ---------------------------------------------------------------- |
| qwen-pinned   | 12419215074 | 1401bdb6803ce89be15dfe15155a6bade913081bf9ca1dc99de31f09c9392f1d |
| acp           | 12419105439 | 733128374f63626dd5243dc8fa5900ef2544c56db9b1a4ec3e455defdee9428d |
| kimi-pinned   | 12418841126 | 430ad9aec49cd229ce31f6b739494fb0f4dbf6d4bcb97d38830b038bf1ab8865 |
| kimi          | 12418751386 | dc8d8001d95117f06030a29c93c165a824d8a3b8b0c10d2565b70f79d45114c7 |
| grok-pinned   | 12418661400 | 44c2365f514528475d67e3dd49b677b80973634a01c6e6ef92f0f03d559530f4 |
| claude        | 12418486767 | a0f3058b4048b2ce7c1782fe2b601a8e1c2d62575febd863201d3b63c27d23e6 |
| claude-pinned | 12418446357 | 0725875b650a538c63eeb2be8c84cdd698c652a897e80274961754f4c9d616c0 |
| acp-pinned    | 12418107994 | d01c13871926334eeeac30cb2fb658eb7628be675496d93bd8e0dad02fd348ab |
| qwen          | 12417914513 | 8af71675d76dde11cd21aeab762a0e24989b3f35d88c6174a70a886affec251c |
| grok          | 12417724100 | e37c213bc60cabd55e0fffecdbaa972f9e8fe43947491ea9921df14b895874f0 |

A fresh local Grok 1.0.67 live journey also passed on October 22 with simulator
commit 4357945b88d16a1a3155c39305ce135dc66b9510, not just captured-ledger replay.
The official x.ai executable SHA-256 matched the CI install manifest:
ce33b1a29e37901f56fe59916cda7a1149e6fd377118f918e90d89f9abb52a51.
The first/resume model request plan, simulator queue exhaustion, scan, all four
read surfaces and exact native baseline passed for one session/eight records.

## October 24 compatibility maintenance

Reviewed synthetic captures from run 40082602386 retain the October 22 checks and add:

- Codex 0.164.0: complete fourth provenance-metadata shape, without treating provenance as authority.
- Claude 2.1.310: optional boolean isBuiltIn in foreground-child companions, beyond the ordinary ruleSource drift.
- Grok 1.0.70: exact forced/auto title pair; no wildcard retry tolerance.

ACP 0.26.0, Qwen 0.26.0, Kimi 2.3.1 and the three providers above pass capture replay
through independent native checks and read/snapshot/records/events surfaces.
Replay is not fresh producer execution or a full 32-lane certification.
Provider research records the new capture digests and reviewed semantics.

Producer installation now preserves resolved version before invoking installers and emits
producer-install failure progress, including Node version, without fabricating a successful install manifest.
The attempt artifact distinguishes installing, failed and verified states.
Only a verified binary/version/hash creates the successful provenance manifest.
The CI Node range is at least 24.22.1 within major 24, with latest resolution enabled,
matching OpenClaw 2026.10.6's observed minimum instead of accepting a stale cached 24.21.0.
Missing capture/check evidence remains incomplete and never PASS.

Fresh local Grok 1.0.70 and OpenClaw 2026.10.6 journeys also pass the full ordered
request plan, simulator queue exhaustion, native inventory, all four read surfaces and baseline,
with eight and eleven records respectively, on Node 24.22.1 against pinned simulator 4357945b.
The package's own minimum supported Node version is not raised by this CI-only producer requirement.

### Fx real tool, cancellation and compaction journeys

The Fx live lane uses the loopback simulator to request `read_file` on a
synthetic workspace file, verifies the actual result is returned to the model,
then checks the native session and resumes it.
A separate gated stream is
interrupted by SIGINT; its independent inventory is checked through scan,
read, snapshot, records and events.
The recorded interruption and any native
partial text must survive.
This tests the real producer, not a manufactured
journal.
An interactive pseudo-terminal then resumes the same session and runs
`/compact`; the native checkpoint and earlier evidence must survive.
The live journey does not cover a native archive transition.
A separate simulated Codex active-to-archive filesystem move checks discovery and
read preservation; it is not a real Codex archive operation.
See [Fx evidence](../src/providers/fx/RESEARCH.md#november-1-native-tool-cancellation-and-compaction-journeys).

### November 6 producer observations

The [latest compatibility run](https://github.com/wibus-wee/huihua/actions/runs/42183864123) captured additional ACP model metadata, Copilot instruction and usage metadata, and OAR prompt/frame metadata.
DeepSeek's observed latest tool definitions omit the `plan` and `queries` properties present in the pinned capture.
Only the observed field paths are optional; unrelated drift remains an error.
Copilot's runtime `instruction.update` is retained as a system event, not an authorization decision.
Grok 1.0.77 retries the forced title request with `tool_choice: auto` after the synthetic metadata endpoint fails; the request ledger still checks the exact pair and unchanged body.
These are scenario-specific observations, not guarantees about future releases.

### November 9 compatibility review

The [November 9 daily run](https://github.com/wibus-wee/huihua/actions/runs/42630266010)
reported three different failures, not three confirmed parser regressions:

- [ACP #94](https://github.com/wibus-wee/huihua/issues/94): Qwen 0.27.1 adds
  `qwen/notify/session/last-user-prompt`.
  Preserve it as an unknown native record with
  its existing `PartialParse` diagnostic.
  The baseline permits only the observed typed
  paths, at most one such record in this single-prompt scenario, and its matching diagnostic.
- [Kimi #96](https://github.com/wibus-wee/huihua/issues/96): 2.5.2 omits the state
  `lastTurnReason` string.
  The latest baseline now has the same narrow optional-field
  rule as the pinned baseline.
  No reason is inferred when it is absent.
- [Hermes #95](https://github.com/wibus-wee/huihua/issues/95): the writer intentionally
  stopped requesting titles in one-shot mode.
  The old harness left a title response
  queued, so resume received a request-mismatch error before the reader audit.
  Disable auxiliary titles for both writers, accept string/null title metadata, and
  preserve useful stdout in failure summaries.
  Error-message fields from that failed
  resume are not accepted as successful native output.

Reviewed original ZIP provenance:

| Provider | Artifact ID | SHA-256                                                            |
| -------- | ----------- | ------------------------------------------------------------------ |
| ACP      | 13680537075 | `6be806fc000550541b5165ee1ab3496bf8cc0678b7754edf06335824e46d2c98` |
| Hermes   | 13679739312 | `d88f95313b79486679fd4b790c180b25710d59095725ff720a2ebd5fc74d6c6a` |
| Kimi     | 13679294318 | `696de3b29c0e81a10e41b38fbe465567883f4f185770b9ddce241d005d83ff33` |

Four focused regressions failed before the changes and passed afterward.
`pnpm check` passed all 540 tests and the 70-file installed-package verification on
Node 24.22.1.
Fresh local runs against pinned simulator
`4357945b88d16a1a3155c39305ce135dc66b9510` passed native inventory,
scan/read/snapshot/records/events, baseline checks and their existing scenario assertions:

- ACP 0.25.0 and 0.27.1: one session, 10 and 13 records respectively; single-prompt
  protocol recording only, not a resume certification.
- Kimi 2.1.1 and 2.5.2: one session, 41 and 42 records respectively; first turn and resume.
- Hermes pinned `0240fa4a84123406a0e5e6e7262e5b772b43f0bd`: one session, five records;
  first turn and resume with titles disabled and the exact request queue exhausted.

Hermes daily `8a5a7ace84ca34e655a73f328701e1e9e1eb555c` and newly resolved latest
`b3746e35ddd32079697728e2df57a9d78f1e9e32` could not start their gateway in the local
execution environment: its Unix control socket returned `Operation not permitted`.
Those attempts reached no parser verdict and are not passes.
They require CI validation;
this local result is not a full pinned/latest matrix certification.
The original daily
capture and official source establish the stale title-queue failure separately.
No production parser, public contract, dependency, CI permission or security setting changed.

## November 18 compatibility review

[Daily run 44321480142](https://github.com/wibus-wee/huihua/actions/runs/44321480142)
produced drift-review anomalies in the Claude, Codex, Copilot, Droid, fx, Hermes and
OpenClaw latest lanes and environment-blocked Grok, OAR and Opencode lanes.
All pinned lanes passed.

Benign native additions were reviewed into baselines without reader changes:

- Claude 2.1.327: `assistant` rows gained `madeBy`, `promptCacheRequested` and
  `toolInputStreamMs` in main stores; `madeBy` and `promptCacheRequested` in
  foreground-child stores.
  Both `claude.json` and `claude-subagents.json` accept
  exactly the observed record kind and types.
- Droid 1.14.0: `session_start` gained `isSessionTitleLoadRetryDisabled` and a user
  message gained `message.systemNotice`.
- Hermes `0922303`: `state` rows gained `prompt_cache_clock`; `title`/`title_source`
  now also appear as `null`, so both type variants are optional.
- OpenClaw 2026.11.5: `system-prompt` events carry `hash`, `prefix`,
  `renderedPrefix`, `restart` and the expanded decoded tool schema.
- Copilot 1.0.114: `session.resume` gained `remoteSteerable`; `reasoningEffort`
  moved record kinds, so prior paths stay optional.
- Codex 0.170.0: a fourth `reviewedPathVariants` shape —
  `thread_settings_applied` now carries `requested_approvals_reviewer`,
  `turn_context` dropped `current_date`/`timezone`/`workspace_roots`, and
  `exec_command_end` items dropped `formatted_output`/`stdout`/`stderr`.
  Earlier variants remain accepted; unknown counts stay bounded.

fx 0.0.17 was real producer evolution, not benign drift: the v2 journal added
`model_call`, `tool_running` and `runtime_context` items that previously fell into
`ingest.unknown` with `PartialParse` diagnostics.
The fx reader now maps them to
`system` events preserving the full payload; `tool_running` is a provisional copy
of the later `tool_call`, `model_call` carries token/finish/outcome telemetry, and
`runtime_context` carries `data.messages[]`.
The `fx-v2` baseline records the new
field paths and returns to zero tolerated unknowns/diagnostics; capture-only paths
that the fixture does not cover are optional.

Grok 1.0.89 keeps the reviewed title-fallback pair (`tool_choice` function then
`auto`, identical bodies).
The accepted-version list now covers every release at
or after 1.0.89 instead of only 1.0.62/1.0.67/1.0.70; ordering, body equality and
queue exhaustion checks are unchanged.

OAR was blocked by an SDK breaking change: `@botiverse/oar` 0.118.0 no longer
re-exports `piSession` at the package root and moved `awaitTurnEnd` under
`observe`.
The recorder now resolves `piSession` or `piRuntime.session` and loads
observe relative to the producer entrypoint, so the lane works across both
layouts.
Opencode 1.19.6 failed before its first simulator request with the
producer's own `UnknownError` before producing a readable session; no reader
verdict was established.
The model-catalog cause and harness fix are documented
in the November 19–20 review below.

No release-wide storage contract is inferred from these captures.

## November 19–20 compatibility review

The [November 19 run](https://github.com/wibus-wee/huihua/actions/runs/44544229373)
reported four baseline reviews and one producer startup failure; the
[November 20 run](https://github.com/wibus-wee/huihua/actions/runs/44750241419)
added Codex and OAR baseline reviews on the same Huihua commit, `d2152961`.
All pinned lanes passed in both runs.
A baseline review is not a confirmed reader
regression, and a producer failure before the first model request establishes no
reader verdict.

The provider research files own the native-field decisions and capture evidence:
[Claude](../src/providers/claude/RESEARCH.md),
[Copilot](../src/providers/copilot/RESEARCH.md),
[DeepSeek](../src/providers/deepseek/RESEARCH.md),
[Grok](../src/providers/grok/RESEARCH.md),
[Codex](../src/providers/codex/RESEARCH.md) and
[OAR](../src/providers/oar/RESEARCH.md).
Reviewed optional metadata uses the existing exact field/type and record-kind
mechanism; it does not authorize future fields, wrong types, missing required
facts, additional unknown records or additional diagnostics.
No public contract, runtime dependency or serialized session schema changes.

OpenCode #117/#120 share a synthetic-model setup failure: the bundled catalog
marks the configured model deprecated.
The harness explicitly registers its
loopback-only model as active, supplies limits and retains producer stderr logs.
Pure mode, deny-all permissions and disabled remote model fetching remain unchanged.
Fresh official 1.18.35 and 1.19.6 first-turn/resume journeys pass the ordered
request plan, native inventory, all four read surfaces and unchanged baseline.
[OpenCode research](../src/providers/opencode/RESEARCH.md#opencode-1196-producer-model-selection)
owns the upstream cause and validation scope.

Hash-verified archived captures are replayed through the existing independent
native oracles, not reconstructed stores.
Claude replay includes both ordinary
and foreground-child baselines and lineage checks; Copilot, DeepSeek, Grok,
Codex and OAR retain complete native records and compare read, snapshot, record
stream and event stream.
This is captured-writer replay, not a fresh full-matrix
producer certification; existing journey gaps remain visible.

## November 29–December 3 compatibility review

The [December 3 run](https://github.com/wibus-wee/huihua/actions/runs/47040554790)
reported 13 latest-lane baseline failures and one pinned-lane install failure.
The previous baseline split selected a latest file even for providers with no such file.
Each active provider now has a reviewed latest baseline, and the repository policy checks that both lane files exist and route to the owning provider.
Codex selects its latest shape separately from its historical pinned variants.
No pinned baseline changed.

Two incidents needed more than a baseline review:

- [fx](../src/providers/fx/RESEARCH.md#0018-recovery-items) now preserves v2 `recovery` items as system evidence rather than unknown records.
- [Grok](../src/providers/grok/RESEARCH.md#resumed-metadata-request-order) issued its two resume metadata requests in reverse order in the [November 29 run](https://github.com/wibus-wee/huihua/actions/runs/46272318934).
  The ledger still requires both distinct requests and verifies all other exchanges in order.

For Qwen #151, npm timed out fetching from the registry during simulator setup, before the producer or reader ran.
A fresh install and first-turn/resume run of pinned Qwen Code 0.25.0 against the pinned simulator passed the unchanged native oracle and baseline (one session, eight records).
This incident does not warrant changing the reader, producer pin or baseline.

A [fresh 32-lane matrix](https://github.com/wibus-wee/huihua/actions/runs/47251968873) on December 4 passed all pinned journeys, including Qwen.
Four newer latest captures required follow-up review: Claude child advice notes, Codex model attribution on usage records, Hermes session metadata and the Kimi tool catalog.
See the corresponding provider research notes for the accepted paths and record associations.

## December 5–8 compatibility review

The [December 7 run](https://github.com/wibus-wee/huihua/actions/runs/47875373608) passed every pinned lane and 30/32 covered lanes.
Claude and Copilot latest failed only at baseline review after scan, read, snapshot, record/event streams and scenario checks had passed.
The reviewed evidence is additive writer metadata rather than a demonstrated reader regression:

- Claude Code 2.1.337 writes `api-request-route` unknown records and child `toolLimits.tools` metadata.
- Copilot CLI 1.0.122 writes assistant `data.requestId` and resume `data.responsesReasoningSource`.

[Claude research](../src/providers/claude/RESEARCH.md#latest-synthetic-capture-21337) and [Copilot research](../src/providers/copilot/RESEARCH.md#latest-synthetic-capture-10122) own the exact accepted paths and interpretation.
No parser mapping, public API, serialized session schema or pinned producer version changes.

The simulator pin moves from `4357945b88d16a1a3155c39305ce135dc66b9510` to `99d85b41a595fe1acea4d4378a73e8da429782ce`.
That simulator main adds opt-in concurrent exchange matching while preserving strict FIFO behavior for unmarked exchanges, and its refreshed Anthropic schema requires `speed` in the standard message-start usage object.
The live harness therefore keeps `speed` when deriving a standard Messages response from the beta template; it still removes the beta-only fallback/iterations fields.
Baseline `simulatorCommit` values remain capture provenance, so policy validates their shape instead of equating historical evidence with the moving manifest pin.

Fresh local live runs against simulator `99d85b41a595fe1acea4d4378a73e8da429782ce` passed native inventory, scan/read/snapshot/records/events, baseline and scenario checks for:

- Claude Code pinned 2.1.292: five sessions, 72 records.
- Claude Code latest 2.1.337: five sessions, 98 records, including the reviewed route/tool-limit metadata.
- Copilot CLI pinned 1.0.95: one session, 15 records.
- Copilot CLI latest 1.0.122: one session, 19 records, including the reviewed request/resume metadata.
- Codex pinned 0.161.0: one session, 29 records.
- fx pinned 0.0.13: one session, nine records, including cancellation and compaction checks.

Because the manifest's global simulator configuration changed, the PR lane selection intentionally expands to the full pinned provider matrix.

## December 9-16 compatibility review

Runs [48381270791](https://github.com/wibus-wee/huihua/actions/runs/48381270791) through
[49691636960](https://github.com/wibus-wee/huihua/actions/runs/49691636960) reported drift on the
same Huihua commit `a1028225`.
Every failing lane passed discovery, read, snapshot, record/event
streams and (where exercised) scenario checks, then stopped only at the native baseline stage.
No lane showed a reader regression: scan/read/scenario completed before `baseline` in every
captured progress report.
The drift is producer writer metadata added or omitted between the
pinned capture and the latest producer, reviewed lane by lane below.
No parser mapping, public
API or serialized session schema changed; unknown records (ACP `qwen/notify/session/recency`,
fx `toolbox_menu`) remain complete native evidence with their `PartialParse` diagnostics.

- **acp/latest (Qwen Code 0.30.3):** new `qwen/notify/session/recency` notification (same shape
  family as the reviewed `last-user-prompt` notification), `availableCommands[]._meta.isSkill`
  and `_meta.automaticMemory` / `agentCapabilities._meta.automaticMemory.optOut` handshake
  metadata.
  The recency paths are optional in the latest baseline with at most one unknown
  record and one diagnostic; the other paths are optional typed additions.
- **claude/latest (2.1.348):** `user.brief` ("asked") on child user records.
  Added as a required
  typed path in both `claude-latest` and `claude-subagents-latest`.
- **codex/latest (0.178.0):** `thread_settings.guardian_retention.*` on `event_msg` and
  `world_state.payload.state.model_catalog_change`.
  Added to the reviewed
  `thread_settings_applied=1` variant in `codex-latest`; the base shape is unchanged.
- **copilot/latest (1.0.127):** `data.managedModelControls.defaultsEnforced` on session
  start/resume records.
  Required in `copilot-latest`.
- **deepseek/latest (0.3.0-rc.2):** the `request/header` tool catalog renames the bash-like
  tool's `cd`/`cwd` parameters to a single `input` patch parameter (the `apply_patch` tool),
  and `system/message` gains `source.sections[]` provenance.
  The latest baseline is the exact
  new shape; the grouped paths come from the aggregate `tools[]` schema, not from a Huihua
  mapping change, and the reader preserves the header record verbatim.
- **droid/latest (1.34.0):** `agent_turn_outcome.answerMessageId` and
  `message.toolCallsTracked` on assistant messages.
  Required in `droid-latest`.
- **fx/latest (0.0.20):** a `toolbox_menu` journal item (toolbox skill/tool listing text, kept
  as one unknown record with one diagnostic via `optionalDiagnosticRecords`) and additive
  `model_call.data.request_estimate.*` plus retry/served-model telemetry fields.
  Required
  typed paths in `fx-latest`; the item is evidence, not a tool call or message.
- **kimi/latest (2.10.1):** `state.clientKind`, `state.visibility[]`,
  `state.snapshot.organizationInstructions`, and `step.end` `model`/`provider`/`requestId`
  are optional typed additions.
  The `token_counting.measured`/`turn_recorded` records are
  absent in this capture, so their grouped paths and the two ungrouped-only paths
  (`$.length`, `$.tokens`) are optional and their diagnostics use
  `optionalDiagnosticRecords`; presence up to the previous counts still passes.
- **oar/pinned and oar/latest:** Pi system messages now carry `message.sections.model`
  (and `messages[].sections.model`), visible through the OAR frame in both lanes.
  Optional
  in `oar` and `oar-latest`.
- **openclaw/latest (2026.12.12):** the `custom` system-prompt record in this capture carries
  metadata only, not the `tools[]` schema the pinned capture recorded.
  The 148
  `decoded.data.tools` paths move to optional in `openclaw-latest` (mirroring the pinned
  baseline), and `decoded.details.beforeUserIdempotencyKey` on the `custom_message`
  runtime-context record is optional.
  No tool record is synthesized from absent schema.
- **pi/latest (1.10.0):** `message.sections.model` on the system message.
  Required in
  `pi-latest` (the same Pi change as OAR, seen directly).
- **qwen/latest (0.30.3):** the `systemPayload.snapshot.*` records, `uiEvent.response_text`,
  and `usageMetadata.thoughtsTokenCount` are absent in this capture.
  They are optional in
  `qwen-latest`, so both shapes pass; no usage fact is invented when the producer omits it.

The five issues opened on 2026-12-16 (#168-#172) are one run's report split by lane, and the
December 9-14 issues (#156-#167) are the same lanes drifting further.
The anomaly key included
the exact drift path set, so every additional field opened a new issue instead of updating the
existing one. `anomalyKey` now identifies provider + verdict + stage only; the exact drift
remains in the issue body and daily comment.
Historical duplicate issues are closed as
superseded by this review.

Hermes latest remains `incomplete` (evidence upload failure before any baseline verdict): the upload glob
stat-ed a transient `home/.hermes/cache/default-plugins.installing-*` file that the latest producer had
already removed.
The workflow now excludes `home/.hermes/cache/**` from the evidence artifact, matching the
existing `.cache/**` and `.hermes/installs/**` exclusions; the cache holds derived state, not session
evidence.
The next scheduled run confirms the fix.

## December 16-18 compatibility review

Issues #173 (claude), #175 (acp), #177 (openclaw) and #178 (qwen) reported native baseline
drift in runs [49840789607](https://github.com/wibus-wee/huihua/actions/runs/49840789607),
[50045104795](https://github.com/wibus-wee/huihua/actions/runs/50045104795) and
[50285413254](https://github.com/wibus-wee/huihua/actions/runs/50285413254).
Every affected lane passed discovery, read, snapshot, record/event streams and scenario checks
before stopping at the native baseline, so the reports do not establish a reader regression.
No parser mapping, public API or serialized session schema changed.

- **acp/latest (Qwen Code 0.30.6):** `result.models.availableModels[]._meta.channelBaseUrlDigest`
  is a new optional model-handshake string.
  Added as optional in `acp-latest`.
- **claude/latest (2.1.352) and the subagent journey:** `user.brief` is no longer emitted.
  It was reviewed as required for 2.1.348 and is now optional in `claude-latest` and
  `claude-subagents-latest`.
  No Huihua code reads it.
- **openclaw/latest (2026.12.15):** `decoded.data.tools[].mcpIdentity` (null when no MCP
  identity is recorded) and `decoded.message.usage.cacheTelemetry` (`state:string` plus the
  object) are additive writer metadata.
  They are optional in `openclaw-latest`.
  The usage payload remains preserved verbatim.
- **qwen/latest (0.30.6):** the report lists 39 removed paths, all in the `system` record
  group: the `systemPayload.uiEvent.*` family and the legacy top-level `cwd`, `parentUuid`,
  `provenance`, `sessionId` and `subtype` fields.
  The issue truncates the list to the first 20 paths, and 34 removals are identifiable from
  the checked-in baseline.
  The remaining 5 are only in the synthetic progress artifact.
  The lane is intentionally **not** reconciled here rather than accepting a guessed baseline.
  `uiEvent` fields are writer telemetry (the Qwen reader only reads
  `systemPayload.customTitle`, `parentSessionId` and `toolCallId`), so the reviewed fix is to
  make them optional once the complete diff is available.
- **cline:** producer install/trust failures are environment-blocked, not parser verdicts.

The optional entries are permissive by design: a field that reappears still passes, while a
new unlisted field still fails for review.

## December 20 compatibility review

The [December 20 run](https://github.com/wibus-wee/huihua/actions/runs/50615889570)
reported six latest-lane failures; every pinned lane and the other latest lanes passed.
fx, qwen, droid and claude passed scan, read, snapshot, records and events before stopping at
the native baseline. acp stopped at the producer request ledger and cline at producer startup.
No parser mapping, public API or serialized session schema changed.

- **fx/latest (0.0.21):** the v2 journal adds one `sent_rules` item carrying the workspace root,
  instructions and copy metadata.
  Like `toolbox_menu`, it stays unknown evidence with one
  `PartialParse` diagnostic rather than incident or message semantics. `model_call` also gains
  nullable `data.failure_detail` and `data.routed_model` writer telemetry.
  `fx-latest` records the new paths, unknown ceiling and diagnostic binding.
- **claude/latest (2.1.353):** user tool-result rows add `toolResultParts` (an array of objects
  with `kind:string` and `length:number`).
  It is additive writer metadata; no Huihua reader
  reads it and message content is unchanged.
  Both `claude-latest` and
  `claude-subagents-latest` accept only those exact field/type paths as optional, so captures
  with or without the field still pass.
- **qwen/latest (0.30.8):** the full #178 diff is now available.
  The 39 grouped removed paths
  belong to the older role-less `system` record group, including `systemPayload.uiEvent.*`
  and the `cwd`, `parentUuid`, `provenance`, `sessionId`, `subtype` envelope fields.
  Current 0.30.8 writes the permission context snapshot as a `system` record with a user
  `message.parts` payload, which is already covered by the `system,user` group.
  Those paths move to the optional lists in `qwen-latest`; the Qwen reader still maps the
  surviving snapshot and usage fields, and all four read surfaces passed.
- **droid/latest (1.38.0):** two new `agent_turn_figures` records carry token usage, child
  usage, tool-call counts, duration, CLI version and turn id.
  They remain unknown evidence with
  two `PartialParse` diagnostics, like `agent_turn_outcome`; `droid-latest` records the
  observed paths and raises only those unknown/diagnostic ceilings.
  No usage fact is synthesized
  from these records.
- **acp/latest (Qwen Code 0.30.8):** the ACP agent now runs follow-up prompt-suggestion
  generation after a turn, adding a second nonessential `/v1/messages` request.
  The isolated
  `.qwen/settings.json` disables it with the documented `ui.enableFollowupSuggestions: false`
  setting, so the request ledger still requires exactly one model request and each queued
  exchange stays audited.
  The handshake also adds `result.agentCapabilities.sessionCapabilities`
  entries `.close`, `.delete` and `.fork`; those exact object paths are recorded in
  `acp-latest`.
- **cline/latest (3.0.77):** the CLI refuses a fresh workspace with
  `... is not a trusted folder ... set CLINE_TRUST_WORKSPACE=1`.
  The harness now passes that
  documented environment flag to its isolated synthetic workspace; trust only allows the
  producer to start and does not alter inventory, baseline or reader assertions.

The 2026-12-20 index issue #184 and earlier per-lane incidents #173–#178, #181 and #182 are
superseded by this review once the restored matrix passes.

## December 29 compatibility review

Runs [52315368073](https://github.com/wibus-wee/huihua/actions/runs/52315368073) (2026-12-28) and
[52532665409](https://github.com/wibus-wee/huihua/actions/runs/52532665409) (2026-12-29) on Huihua
`a2fc7c3d` passed every pinned lane and 27/32 covered lanes.
All five latest-lane failures passed `scan`, `read`, `snapshot`, `records` and `events` before
stopping at the native baseline; Hermes latest in run 52532665409 additionally failed artifact
upload on a transient backup file after logging its baseline drift.
No parser mapping, public API, serialized session schema, unknown ceiling or diagnostic allowance
changed.

- **acp/latest (Qwen Code 0.34.0):** adds one `session/update` `session_info_update` notification
  carrying `_meta.modelChannel` (`channelKey`, `executionId`, `at`, `success`, `ttftMs`) plus
  `channelKey` metadata on `state` `configOptions[].options[]._meta` and
  `models.availableModels[]._meta`.
  Unknown counts and `PartialParse` diagnostics remain unchanged (2).
  The 9 ungrouped and 17 grouped paths are recorded as optional in `acp-latest`.
- **deepseek/latest (DeepSeek Harness 0.4.0-rc.1):** omits 44 `request/header` tool-schema paths
  under `data.header.tools[].parameters.properties.{args,meta,script}` from the default tool
  catalog.
  The 27-record session retains all 10 `PartialParse` diagnostics and existing unknown kinds.
  Those 44 paths move from required to optional in `deepseek-latest` so both catalog shapes pass.
- **hermes/latest (`03a6979` / `07169de`):** the job log for run 52532665409 records
  `compression_count:number` and `turn_started_at:null` added on `state`, and `display_metadata`
  changing from `null` to `string` on `user` (`assistant` retains `null`).
  Artifact upload failed with `ENOENT` on `home/.hermes/backups/config/config.yaml.good.*`;
  the workflow now excludes `home/.hermes/backups/**`, matching `.hermes/cache/**`.
  Because the run 52532665409 archive was not uploaded, this reconciliation uses the logged drift
  summary (run 52315368073 independently observed `turn_started_at:null` and the `user`
  `display_metadata` type change).
  The next scheduled run will confirm artifact upload and full replay.
- **kimi/latest (2.11.1):** adds `lastPrompt`, `title` and `titleKind` strings on `state`, plus
  `tools[].parameters.properties.timeout.minimum:number` on `llm.tools_snapshot`,
  `tool_select.initialized` and `tools.settled` (describing the `TaskOutput` parameter schema).
  Unknown counts and `PartialParse` diagnostics remain unchanged (10).
  The 4 ungrouped and 6 grouped paths are optional in `kimi-latest`.
- **openclaw/latest (2026.12.23):** adds `decoded.data.permissionNotice:string` to the
  `openclaw.system-prompt` custom state record.
  Unknown counts and diagnostics remain 0.
  The path is optional in `openclaw-latest`.

The downloaded synthetic captures for acp, deepseek, kimi and openclaw from run 52532665409 were
verified directly against the updated baselines.
Focused negative tests in `tests/december29-drift.test.ts` confirm wrong types, wrong record kinds,
missing required paths and future fields still fail.
Open incident issues #192 (hermes), #193 (kimi) and #194 (deepseek) are superseded once the next
scheduled matrix passes.

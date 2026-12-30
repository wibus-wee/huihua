# DeepSeek Harness compatibility evidence

Reviewed upstream source and documentation on 2026-10-05.

## Official facts

- [Source](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/persistence-changes/historical-formats/README.md): Historical formats are independently versioned immutable session generations, with adjacent migration contracts.
- [Source](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/persistence-changes/2026-09-16-session-format-v4.md): Version 4 records developer messages and first-class tool results; user/message stores a direct message while assistant/message and tool/result use wrappers.
- [Source](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-format/src/filename.ts): Version zero uses session.jsonl; later generations use session.vN.jsonl.
  Compression adds .zstd.
- [Source](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-format-v0-to-v1/src/codec.ts): Historical packed text/reasoning observations use seq0/time0 and dt deltas.
  Surface edits and source-event references are native evidence.

## Third-party compatibility experience

Compatibility observations distinguish immutable generations from separate sessions and independently framed Zstandard artifacts from plain JSONL.
A successful streamed prefix cannot establish that a later frame is intact.

## Huihua decisions

Discover DSH_HOME/sessions or ~/.dsh/sessions.
Select the highest generation in each session directory; equal-generation plain/compressed ambiguity fails explicitly.
Support known v0–v4 facts without applying upstream migrations, rebuilding a model surface, or rewriting history.
Preserve packed observations, mirrored calls, surfaceOp, sourceEventSeqs and physical record order.
Unknown/future events remain evidence with diagnostics.
Zstandard uses the existing checksum/window-limited reader.
No runtime/plugin dependency or native decoder is installed; dictionary frames and oversized windows remain unsupported.

The [pinned historical decoder](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/AgentSessions/DeepSeekHarness/DeepSeekHarnessFormatTypes.swift) distinguishes wrapped v2/v3 results and explicit parentSession headers.
Huihua keeps parentSessionId precedence, then accepts parentSession; origin and delegationDepth remain native metadata.
Historical result IDs come from nested toolCallId, source.callId or native callId/subCallId fields; nested isError establishes failure.
The result projection retains the whole native wrapper and does not chase the parent or reconstruct seeded history.

Fixtures combine local synthetic examples and pinned independent compatibility inputs; they do not establish release-wide correctness.
[Fixture provenance](../../../fixtures/compatibility/README.md) distinguishes upstream validation from the facts asserted through Huihua's public API.
[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns acquisition, evidence and resource-limit contracts.

## October 20 native metadata review

### Official writer observations

The [2026-10-20 synthetic CI run](https://github.com/wibus-wee/huihua/actions/runs/39405791409)
used 0.2.1-rc.2.
The request header tool declarations add `cwd` to `subagent` and `subagent_fork`, and `cd` to `working_directory`.
Each is an object with string `type` and `description`.
These are available-tool schemas, not evidence of an executed tool or a session-directory change.
The existing request/header system payload preserves them completely.
Accept only the six observed typed paths on request/header; do not synthesize calls or workspace facts.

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

## November 19 native drift review

Official synthetic writer captures from run [44544229373](https://github.com/wibus-wee/huihua/actions/runs/44544229373) were downloaded as original ZIPs and SHA-256 checked against GitHub artifact metadata.

DeepSeek 0.2.2-rc.5 adds response `prefixDigest` in assistant message source and stream replay state; request tool schemas replace `agent_id` and `scope` with `agent`.
These are native evidence, not new normalized semantics.
Only these exact field/type and record-kind combinations are optional across pinned/latest captures.
Unknown future paths, wrong types/kinds and unrelated required-field loss still fail.
No third-party format claim or production parser change is introduced.

- `synthetic-deepseek-compatibility-latest` (artifact 14540156274): SHA-256 `6d884cb7848d4e550e6ed8614aa1bba50c048d2e29cde3e26d486c14f64190da`.
- `synthetic-deepseek-compatibility-pinned` (artifact 14539413158): SHA-256 `1d26c164212c4d7c84be1d97460a509e1bada8b7e47e88566287ac47911fa819`.

### November 20 confirmation

The pinned/latest artifacts from [run 44750241419](https://github.com/wibus-wee/huihua/actions/runs/44750241419) were independently downloaded and their ZIP SHA-256 verified against GitHub metadata.
Both lanes pass the existing independent native-store audit, discovery, read/snapshot/record/event surfaces and the reviewed baseline.
The original pinned field arrays remain unchanged; only exact reviewed optional paths extend compatibility.

- `synthetic-deepseek-compatibility-pinned` (artifact 14635360682): SHA-256 `4852f4b245f9f75d60166bd1d18ae6e3c6a6071215f362509225f361379498f0`.
- `synthetic-deepseek-compatibility-latest` (artifact 14634782479): SHA-256 `f020b17c15931aacb5a06016c3cdc12958473cce54578f3b5b1b2504d59084a3`.

## December 3 latest baseline

The `synthetic-deepseek-compatibility-latest` captures from runs 46272318934, 46468809085, 46774606878 and [47040554790](https://github.com/wibus-wee/huihua/actions/runs/47040554790) cover DeepSeek Harness 0.2.2-rc.5.
All four drift reports are byte-identical.
The 27-record resumed session retains the reviewed tool parameter schemas and replay prefix digest.
Ten `PartialParse` diagnostics correspond to the existing unknown record kinds, including four `agent/inbox/spliced` records.

The failure was a missing latest-lane baseline, not a reader mismatch.
The latest baseline requires the observed field types and record groupings without importing the pinned lane’s optional paths.
No reader or pinned baseline changed.

## December 29: DeepSeek Harness 0.4.0-rc.1 tool catalog

The [December 29 run](https://github.com/wibus-wee/huihua/actions/runs/52532665409)
captured DeepSeek Harness 0.4.0-rc.1 (1 session, 27 records, 10 `PartialParse` diagnostics).
Official capture facts:

- `request/header` omits 44 schema paths under `data.header.tools[].parameters.properties.args`,
  `.meta` and `.script` compared with the 0.3.0-rc.2 catalog.
- No new field paths, unknown kinds or diagnostic changes appeared.

Decision: move those 44 paths from required to optional in `deepseek-latest` so both tool-catalog
shapes pass without modifying the reader, pinned baseline or unknown ceilings.

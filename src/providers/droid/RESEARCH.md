# Factory Droid compatibility evidence

Reviewed upstream source and documentation on 2026-10-05.

## Official facts

- [Source](https://docs.factory.com/droid-cli/settings): The official settings reference places local configuration under ~/.factory.
  This is not an authoritative session-store schema.
- [Source](https://github.com/Factory-AI/droid-sdk-typescript/blob/main/docs/sdk-usage-guide.md): Official SDK documentation describes exec-mode streaming and JSON-RPC acquisition.
  Executing the CLI is a different acquisition layer from reading stored history.

## Third-party compatibility experience

Legacy compatibility observations show ~/.factory/sessions/<workspace>/<id>.jsonl with a session_start header and nested message blocks.
Captured stream-json records can instead carry system/session_id or sessionId, flat message text, tool_call/toolCall, tool_result and completion.
Observed variants include working_directory, uppercase roles, tool_call_id/toolCallID or native event id, name/input, final text, completion usage, boolean/string error flags and numeric exit codes.
Streams can begin with a message rather than an initialization header.
The private interactive store is empirical, not an official versioned interchange contract.

## Huihua decisions

Read these legacy JSONL shapes using independent droid identity.
Preserve tool names, arguments, embedded tool results, repeated IDs, system wrappers and unknown records.
Use explicitly recorded session identities even in headerless captures; a first observed message does not establish session creation time.
Normalize confirmed field aliases without changing raw records.
Tool failures use explicit flags and nonzero integer exit codes, never output prose.
Also discover legacy ~/.factory/projects recordings.
Do not strip system-reminder text or infer failures from output prose.
Companion settings, current remote sessions and newer private schemas are not certified.

The [pinned reference parser](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/AgentSessions/Services/DroidSessionParser.swift) confirms workingDirectory, camel toolResult events and nested toolResult roles.
The existing mapper accepts those aliases, restores toolResult after role case normalization, and preserves native call IDs and explicit error flags.
Current settings are never used to fill historical model/workspace facts.

Fixtures combine local synthetic examples and pinned independent compatibility inputs; they do not establish release-wide correctness.
[Fixture provenance](../../../fixtures/compatibility/README.md) distinguishes upstream validation from the facts asserted through Huihua's public API.
[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns acquisition, evidence and resource-limit contracts.

## Droid 1.14.0 session metadata

Run 44321480142 captured Droid 1.14.0 (requested 0.236.0). `session_start` gained
`isSessionTitleLoadRetryDisabled` and one user message gained
`message.systemNotice`.
Both are additive writer fields reviewed into the
baseline at their observed record kinds; no reader mapping changes.

## December 3 latest baseline

The `synthetic-droid-compatibility-latest` captures from runs 46272318934, 46468809085, 46774606878 and [47040554790](https://github.com/wibus-wee/huihua/actions/runs/47040554790) cover Droid 1.23.0, 1.24.0 and 1.26.0.
All four drift reports are byte-identical.
The nine-record resumed session retains two `agent_turn_outcome` records as unknown evidence with two `PartialParse` diagnostics.

The failure was a missing latest-lane baseline, not a reader mismatch.
The latest baseline requires the observed field types and record groupings without importing the pinned lane’s optional paths.
No reader or pinned baseline changed.

## Droid 1.38.0 agent_turn_figures

The [December 20 run](https://github.com/wibus-wee/huihua/actions/runs/50615889570)
captured Droid 1.38.0 (requested 0.236.0).
Besides the existing two
`agent_turn_outcome` unknowns, each resumed turn now writes an
`agent_turn_figures` record with token usage, child token usage, tool-call
counts, duration, CLI version and turn id.

These records remain unknown evidence with two corresponding `PartialParse`
diagnostics; `droid-latest` adds their observed field/type paths and the two
unknown and diagnostic ceilings.
Do not synthesize usage or tool facts from
this summarized telemetry.
All read surfaces already passed before the
baseline check.

## Token usage evidence (2026-12-30)

- Reviewed compatibility baselines (`droid-latest.json`) show `agent_turn_figures` carries `figures.tokenUsage.{inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, thinkingTokens, byModel}` alongside `childTokenUsage`.
- Third-party compatibility reference ([`yetone/magpie` `calls_droid.go`](https://github.com/yetone/magpie/blob/main/internal/sessions/calls_droid.go)) documents cache counters as additional (outside `inputTokens`) and output including thinking.
- Decision: emit per-model `usage` events from `figures.tokenUsage.byModel` (excluding `childTokenUsage` to avoid overlap with subagent transcripts) and aggregate as `partial` until turn vs cumulative scope is certified.

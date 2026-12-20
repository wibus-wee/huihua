# Qwen Code compatibility evidence

Reviewed upstream source and documentation on 2026-10-05.

## Official facts

- [Source](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/services/chatRecordingService.ts): ChatRecord is ordered JSONL with sessionId, uuid, parentUuid, timestamp, cwd, a native Google Content message with parts, usageMetadata, and systemPayload/subtype metadata.
- [Source](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/services/session-transcript-reader.ts): The upstream reader distinguishes conversation records, system records, transcript topology and non-conversation telemetry.

## Third-party compatibility experience

Compatibility observations include project-local chats directories, tool results with systemPayload.toolCallId, and native functionCall/functionResponse parts.
Tool-result UI metadata can retain callId and error status when functionResponse omits them.
Historical installations can predate QWEN_HOME.
Agent Sessions' [Qwen discovery](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/AgentSessions/Services/QwenSessionDiscovery.swift)
records the older-version QWEN_HOME failure, exact project/chats and chats/archive layouts,
32–36 character hexadecimal/hyphen filenames, and first-record sessionId certification.
This is compatibility experience, not a release-wide captured transcript guarantee.
No release-wide compatibility claim follows from synthetic examples.

## Huihua decisions

Use QWEN_HOME/projects only when it is a directory; otherwise fall back to ~/.qwen/projects.
An empty configured projects directory still wins; explicit homeDir isolates the environment.
Directory scans accept only <project>/chats/<id>.jsonl and <project>/chats/archive/<id>.jsonl relative to the projects root.
The first complete nonblank physical record must match the native session-ID filename; missing, malformed,
oversized/truncated or mismatched heads cannot be certified from later records.
Exact explicit file roots bypass native layout certification for portable evidence acquisition.
Exclude system.jsonl and system_telemetry.jsonl.
Read ordinary UTF-8 JSONL through the existing framer; malformed or glued JSON objects remain unknown evidence rather than repaired data.
Normalize text, thought parts, tools, explicit attachment data and native usage.
Prefer functionResponse.id, then systemPayload.toolCallId, then toolCallResult.callId for result identity; explicit response/UI errors and UI error status establish failure.
Use custom_title and parent_session only when recorded.
Preserve compression/rewind records without replaying them.
Managed daemon stores and arbitrary JSON exports are not supported.

The [pinned parser](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/AgentSessions/Services/QwenSessionParser.swift) records a toolCallResult-only display surface.
Huihua emits that explicit result only when no functionResponse part is present, labels result_origin=resultDisplay and preserves its native call ID/error.
This third-party display surface is not claimed to be a complete model-facing result.
Runtime-user notification/cron/goal_runtime records stay system evidence rather than human conversation.
No active-chain folding, hook stripping or glued-JSON repair is applied.

Fixtures combine local synthetic examples and pinned independent compatibility inputs; they do not establish release-wide correctness.
[Fixture provenance](../../../fixtures/compatibility/README.md) distinguishes upstream validation from the facts asserted through Huihua's public API.
[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns acquisition, evidence and resource-limit contracts.

## October 22 compatibility review

### Official writer observations and decision

[Daily run 39761943610](https://github.com/wibus-wee/huihua/actions/runs/39761943610) supplies the real writer captures.
Qwen Code 0.26.0 adds systemPayload.uiEvent.generation_ms:number.
Preserve the raw telemetry under the existing system representation; do not turn this duration into an absolute timestamp or synthesize additional model usage.
Only this exact typed system path is reviewed.

### Evidence limits

No third-party behavior claim is used.
These are synthetic official-writer captures, not a universal format specification.
Production mapping and public APIs are unchanged.
See the [capture review](../../../docs/producer-compatibility.md#october-22-compatibility-review) for replay scope and remaining limits.

## December 20 latest baseline: role-less system group removed

The [December 20 run](https://github.com/wibus-wee/huihua/actions/runs/50615889570)
exercised Qwen Code 0.30.8.
The 39 grouped paths removed since the pinned
capture are the complete old role-less `system` record group: its
`systemPayload.uiEvent.*` telemetry and top-level `cwd`, `parentUuid`,
`provenance`, `sessionId`, `subtype` envelope fields.
The current capture writes only the `system` permission-context snapshot with
a user `message.parts` payload, already represented by the `system,user`
group, plus unchanged user and assistant records.

These paths move from required to optional in `qwen-latest`, so both the old
and new latest shapes pass while future unlisted fields still fail.
The reader
still maps the surviving snapshot and usage fields, and scan, read, snapshot,
record and event checks all passed before the baseline.

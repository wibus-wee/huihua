# ACP recording compatibility evidence

Reviewed official stable v1 and v2 schemas at `e73e5603c54f9435123d609c3503ec16aa8ab0d8` on 2026-10-05.

| Official facts                                                                                                                                                                                                                                                                                                                                                                                                           | Third-party compatibility experience                                                   | Huihua decisions                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [v1 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/e73e5603c54f9435123d609c3503ec16aa8ab0d8/schema/v1/schema.json) and [v2 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/e73e5603c54f9435123d609c3503ec16aa8ab0d8/schema/v2/schema.json) define session/update notifications and JSON-RPC methods. ACP does not define a universal export container or directory. | Export wrappers are client-specific; none was supplied for this task.                  | Accept one JSON-RPC object or bare SessionNotification per JSONL line. Do not claim support for arbitrary client archives, JSON arrays, Markdown or live protocol connections.                                                                                                            |
| Loading a session can replay chunks with repeated message IDs. v2 also reports complete message upserts and nullable patches.                                                                                                                                                                                                                                                                                            | A capture may include outbound prompt requests and the corresponding replay or echo.   | Keep every chunk, request and complete-message observation in order, without merging or deduplication. Null/omitted message content stays system evidence instead of inventing text.                                                                                                      |
| Tool updates are patches; v1 tool_call has a display title, while v2 may have a programmatic name. Only status completed/failed establishes a final outcome.                                                                                                                                                                                                                                                             | Joining partial updates requires state and can hide the original facts.                | A v1 call uses its explicit title, labeled tool_name_origin; a v2 call requires name and rawInput. Keep incomplete patches as system events, complete updates as separate results, with the whole update object. Never guess a missing name or input from earlier updates.                |
| v1 diff carries path/newText and optional oldText. v2 diff carries authoritative operations and paths, with optional patch text.                                                                                                                                                                                                                                                                                         | Locations identify affected paths but do not prove a file change.                      | Emit file_change only for explicit diffs. Missing oldText gives unknown operation; null gives create. Map v2 add/copy to create and move to rename; retain oldPath, original operation and patch format in metadata. Do not read referenced files.                                        |
| Multiple sessions may use one transport. Session IDs are explicit notification fields.                                                                                                                                                                                                                                                                                                                                   | Combining them into one conversation contaminates history and matches unrelated tools. | This provider reads one session capture: first native identity wins; foreign-session lines stay unknown records with diagnostics. Use separate captures for independently selectable sessions. Numeric request IDs remain in metadata even when a string canonical requestId is provided. |

The shared ACP mapper is owned by `src/shared/acp.ts`; native Grok storage reuses it without importing another provider.
Unknown methods, updates and future handshake versions remain evidence.
No JSON-RPC client, agent execution, response matching, protocol migration or relationship cache is installed.
Fixtures exercise both stable schemas and preservation of partial/unknown data, not live product behavior.

[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns source and schema boundaries.

## October 22 compatibility review

### Official writer observations and decision

[Daily run 39761943610](https://github.com/wibus-wee/huihua/actions/runs/39761943610) supplies the real writer captures.
Qwen ACP 0.26.0 initialization metadata adds result._meta.generatedUi with enabled:boolean, reason:string and version:number.
These are capability/availability observations, not generated UI content or proof that UI rendering occurred.
The recording reader preserves the entire native result.
Review only these four typed paths on the state response group; other nesting, types and record kinds remain drift.

### Evidence limits

No third-party behavior claim is used.
These are synthetic official-writer captures, not a universal format specification.
Production mapping and public APIs are unchanged.
See the [capture review](../../../docs/producer-compatibility.md#october-22-compatibility-review) for replay scope and remaining limits.

## October 29 compatibility review

The real Qwen ACP 0.26.3 writer capture in [daily run 40866439284](https://github.com/wibus-wee/huihua/actions/runs/40866439284) adds a `workflow_mode` configuration option with `_meta["qwen.workflowMode"]`: `available` and `effective` booleans and a `reason` string.
The observed value was unavailable, not proof that workflow execution occurred.
This is an observed producer extension, not an ACP-wide requirement or a third-party compatibility claim.
Huihua retains the complete response as native evidence without mapping the metadata into a new public event.
Only the five observed typed paths on the state response are optional in the compatibility baseline; other types, groups and fields remain strict.
This one first-turn capture does not establish resume, tool roundtrips or other Qwen versions.

## November 9 prompt-time notification review

### Official facts and capture

Qwen ACP 0.27.1 emits `qwen/notify/session/last-user-prompt` with numeric `v`,
string `sessionId` and string `timestamp` after recording a human prompt.
The [upstream design](https://github.com/QwenLM/qwen-code/blob/v0.27.1/docs/design/session-last-user-prompt-time.md)
distinguishes this time from session creation and assistant/tool activity.
The [synthetic daily capture](https://github.com/wibus-wee/huihua/actions/runs/42630266010)
contains one such JSON-RPC notification.
Its raw record and one unknown event are already retained.

### Decision and limits

Keep this vendor extension as unknown evidence with `PartialParse`; do not invent a second
user message or set canonical `updatedAt` from a human-prompt-only clock.
Review exactly seven grouped field/type paths and the two new global paths, with a maximum
of one occurrence and exactly one corresponding diagnostic.
Pinned captures without the
notification remain accepted; wrong types, other methods and extra occurrences still fail.
No third-party interpretation is used.
The capture exercises one turn, not resume or tool calls.
See [validation and provenance](../../../docs/producer-compatibility.md#november-9-compatibility-review).

## December 3 latest baseline

The `synthetic-acp-compatibility-latest` captures from runs 46272318934, 46468809085, 46774606878 and [47040554790](https://github.com/wibus-wee/huihua/actions/runs/47040554790) cover Qwen Code 0.29.0, 0.29.1 and 0.29.3.
All four drift reports are byte-identical.
The 13-record exchange includes generated UI and model metadata on the session response.
The last-user-prompt notification remains one unknown record with one `PartialParse`; it is not another user message.

The failure was a missing latest-lane baseline, not a reader mismatch.
The latest baseline requires the observed field types and record groupings without importing the pinned lane’s optional paths.
No reader or pinned baseline changed.

## Qwen Code 0.30.8 capabilities and follow-up suggestions

The [December 20 run](https://github.com/wibus-wee/huihua/actions/runs/50615889570)
exercised Qwen Code 0.30.8 in ACP mode.
Two changes appear:

- After a turn, the ACP agent generates a nonessential follow-up prompt
  suggestion through a second `/v1/messages` request.
  The isolated harness
  settings now set `ui.enableFollowupSuggestions: false`, so the ordered
  ledger still requires exactly one model request and each queued response
  stays audited.
  This follows the existing rule to disable nonessential
  producer traffic instead of adding an unneeded model exchange.
- The initialize result adds `agentCapabilities.sessionCapabilities.close`,
  `.delete` and `.fork` objects.
  The exact typed paths are recorded in
  `acp-latest`; no reader mapping changes.

The capture passes scan, read, snapshot, records, events and the request ledger
after those adjustments.

## Qwen Code 0.34.0 model-channel metadata

The [December 29 run](https://github.com/wibus-wee/huihua/actions/runs/52532665409)
exercised Qwen Code 0.34.0 in ACP mode (1 session, 15 records).
Official capture facts:

- One `session/update` notification with `sessionUpdate: "session_info_update"` records
  `_meta.modelChannel` (`channelKey`, `executionId`, `at`, `success`, `ttftMs`).
- `state` adds `_meta.channelKey` to `result.configOptions[].options[]` and
  `result.models.availableModels[]`.
- Unknown record counts and `PartialParse` diagnostics remain unchanged (2).

Decision: preserve these fields as native evidence and record the exact 9 ungrouped and 17 grouped
paths as optional in `acp-latest`; no reader mapping or canonical event changes.

## Extension `_meta.usage` evidence (2026-12-30)

- Reviewed compatibility baselines (`acp-latest.json`) show `agent_message_chunk` can carry server-specific `_meta.usage.{inputTokens, outputTokens, cachedReadTokens, totalTokens}`.
- Standard `usage_update` (`used`/`size`) remains context capacity and is excluded from additive token totals.
- Decision: emit `usage` with `providerMetadata.acp_meta_usage: true` when `_meta.usage` contains numeric token counters, and project it in `UsageLedger` as `partial`.

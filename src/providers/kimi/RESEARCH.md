# Kimi Code compatibility evidence

Reviewed official Kimi Code at `21406fb4c805cc8c715e6d1f16ad3fb5f25f4fe3` on 2026-10-05.

| Official facts                                                                                                                                                                                                                                                          | Third-party compatibility experience                                                                                                                                                                                    | Huihua decisions                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Session guide](https://github.com/MoonshotAI/kimi-code/blob/21406fb4c805cc8c715e6d1f16ad3fb5f25f4fe3/docs/en/guides/sessions.md) documents `$KIMI_CODE_HOME/sessions/<workspace>/<session>/state.json` and `agents/<agent>/wire.jsonl`.                                | [Session-search compatibility report](https://github.com/Dicklesworthstone/coding_agent_session_search/issues/351) warns older Kimi readers miss these roots and schemas. It is not authoritative format documentation. | Discover each agent wire independently, including children. Preserve state.json once as a companion record before the wire. Optional native state ID, cwd/workDir and forkedFrom supply metadata independently; missing ID retains source identity; workspace directory encoding is never reversed. |
| [Wire manifest](https://github.com/MoonshotAI/kimi-code/blob/21406fb4c805cc8c715e6d1f16ad3fb5f25f4fe3/packages/agent-core-v2/docs/wire-manifest.d.ts) lists flat durable records, metadata protocol_version 1.5, context messages, subagent lifecycle and interactions. | Older Python/nested event logs are a different format.                                                                                                                                                                  | Support the confirmed flat 1.0–1.5 wire vocabulary without applying migrations. Other versions are diagnosed with known-record best effort. Unknown records remain complete.                                                                                                                        |
| [Kosong messages](https://github.com/MoonshotAI/kimi-code/blob/21406fb4c805cc8c715e6d1f16ad3fb5f25f4fe3/packages/kosong/src/message.ts) have think/text/media parts and separate function toolCalls; tool messages reference toolCallId.                                | Flattened transcripts can lose signatures, arguments and branches.                                                                                                                                                      | Normalize persisted context messages, reasoning, tool calls/results and native usage. Keep argument JSON strings unchanged, encrypted signatures and partial/origin evidence. Audio/video and unrecognized media remain structured.                                                                 |
| Wire time is epoch milliseconds; captured state metadata may use RFC3339 strings. Native timestamp representations remain explicit. Interaction kind distinguishes approval, question and user_tool.                                                                    | Treating every interaction as approval invents permission requests.                                                                                                                                                     | Normalize only explicit approval requests. Prompt/control/context undo and compaction records stay system evidence; no current-context rebuild or hidden deduplication.                                                                                                                             |

The official [loop fold](https://github.com/MoonshotAI/kimi-code/blob/21406fb4c805cc8c715e6d1f16ad3fb5f25f4fe3/packages/agent-core-v2/src/agent/contextMemory/loopEventFold.ts) defines content.part, tool.call, tool.result and step boundaries.
The synthetic 2026-11-05 Kimi Code 2.5.1 capture records date and permission-mode reminders as user-role messages with `origin.kind: injection`.
Huihua preserves those complete records as system evidence rather than attributing them to the user; user-role messages without this explicit origin retain the existing mapping.
The provider maps recorded text/image_url/think parts, raw arguments and nested result/error facts without rebuilding loop state.
The [pinned capture](https://github.com/jazzyalex/agent-sessions/blob/6fa9a73f489d37f655873871e5e6a5cf6975d1ff/Resources/Fixtures/stage0/agents/kimi/assistant_tools.jsonl) independently exercises those mappings and an ID-less state sidecar.
The official [usage helper](https://github.com/MoonshotAI/kimi-code/blob/21406fb4c805cc8c715e6d1f16ad3fb5f25f4fe3/packages/agent-core-v2/src/agent/usage/usage.ts) sums inputOther/inputCacheRead/inputCacheCreation plus output as generation tokens.
Both turn and session scope contribute, including compaction.
Usage arithmetic belongs to the CLI, not ingestion.
step.end mirrors and agent.message.appended projections remain system evidence, avoiding duplicate additive usage/conversation.
Known permission/tool/plan/compaction controls stay system evidence; future vocabulary remains complete unknown evidence.
The captured 23 usage records total 697,193 tokens without adding step.end mirrors.

Native read/open consumes associated state.json; supplied JSONL never opens the provenance label or companion files.
A wire file is one agent's physical stream; no global order is invented across child files.
IDs alone can repeat across refs for agents in one native session, so retain the full SessionRef.
Refs and file-backed reads now expose metadata.agentId and metadata.agentRole (main or subagent)
from the native agents/<agent>/wire.jsonl layout, and metadata.nativeSessionId from state.json when present.
These additive fields distinguish physical streams without merging them or inferring parentSessionId.
Acquired JSONL without that native directory layout does not invent an agent role.
Even a supplied provenance label shaped like agents/main/wire.jsonl cannot establish an agent role;
the shared metadata context distinguishes native file reads from supplied byte acquisition.
ZIP debug exports and Markdown are not decoded; extracted native directories are supported.
Synthetic fixtures are schema examples, not anonymized captures or a release-wide certification.

[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns companion-file acquisition and limits.

## October 21 native metadata review

### Official writer observations and decision

The official 2.3.0 capture in [daily run 39583348520](https://github.com/wibus-wee/huihua/actions/runs/39583348520) contains one `changeNotifier.snapshot`: `agentId: "main"`, empty `agentsMdFiles`, null `agentsMdHash` and `modelPool`, a string `skillsHash`, string `subagentNames` entries and numeric `time`.
These are persisted configuration observations, not proof that any named subagent was spawned.

Preserve the entire snapshot as unknown evidence and keep its PartialParse diagnostic.
No new lifecycle or configuration primitive is introduced.
Review ten exact grouped typed paths (six new global paths) and a maximum of one unknown snapshot for this text/resume journey.
Populated objects, non-null values, new fields, wrong types, wrong kinds and extra snapshot records remain unreviewed drift.
Existing Kimi time and canonical mappings are unchanged.

### Evidence limits

No third-party interpretation is used.
These are observed synthetic official-writer captures, not a release-wide storage contract.
Pinned and latest captures pass local replay; existing journey coverage gaps remain.
See [capture evidence](../../../docs/producer-compatibility.md#october-21-telemetry-review).

## October 22 compatibility review

### Official writer observations and decision

[Daily run 39761943610](https://github.com/wibus-wee/huihua/actions/runs/39761943610) supplies the real writer captures.
The same Kimi 2.3.0 changeNotifier.snapshot reviewed on October 21 contributes one PartialParse diagnostic.
The earlier baseline allowed its native fields and unknown record but left the fixed pinned diagnostic count at 14.
A real latest capture has 15; this was a compatibility-check defect, not a production reader failure.
The baseline now explicitly maps this optional record to one PartialParse per observed occurrence.
Its existing maximum count of one and assertKimiFacts one-to-one unknown/diagnostic checks remain enforced.
Extra, missing or different diagnostics still fail.

### Evidence limits

No third-party behavior claim is used.
These are synthetic official-writer captures, not a universal format specification.
Production mapping and public APIs are unchanged.
See the [capture review](../../../docs/producer-compatibility.md#october-22-compatibility-review) for replay scope and remaining limits.

## November 9 optional turn-reason review

The official Kimi Code 2.5.2 capture in
[daily run 42630266010](https://github.com/wibus-wee/huihua/actions/runs/42630266010)
omits `state.json.lastTurnReason` after both text turns.
The original pinned baseline already
reviewed this field as an optional string; the separate latest baseline accidentally required it.
The [upstream metadata interface](https://github.com/MoonshotAI/kimi-code/blob/823c159a3825a2abaa163c1945893935c3fbab42/packages/agent-core-v2/src/session/sessionMetadata/sessionMetadata.ts)
also declares it optional.
That source snapshot supports the interpretation, while the
versioned writer capture remains the evidence for 2.5.2.

Restore only `$.lastTurnReason:string` and its `state` grouped path as optional in the latest
baseline.
Preserve the native state unchanged and do not derive an outcome from absence.
Other field removal, types, record kinds and unknown/diagnostic growth remain strict.
No production mapping or third-party interpretation is added.
This text/resume capture does
not certify tool roundtrips or all possible session-end states.

## November 13 Kimi 2.6.1 compatibility review

The official writer capture in daily run 43431594662 persisted the first and resumed assistant replies as `context.append_loop_event` / `content.part` text, with no `agent.message.appended` projection.
Huihua already maps these loop parts.
The scenario oracle now uses those native parts when projections are absent, without combining both representations.
The latest-only baseline records five observed new typed paths (`block`, `startedAt`, `durationMs`, `min_protocol_version`, and `trigger`) and the observed absence of projection, turn-start/end, and request records.
This is evidence from one synthetic two-turn journey, not a claim that all Kimi versions or scenarios have changed.
The pinned baseline is unchanged; unknown records and unreviewed fields continue to be checked.

## Kimi Code 2.9.0: settled tool catalog

[Run 47251968873](https://github.com/wibus-wee/huihua/actions/runs/47251968873), artifact `synthetic-kimi-compatibility-latest` (15803165996), captured one state record and 33 wire records across the first and resumed turns.
The main agent's `tools.settled` record lists 25 available tools and their parameter schemas.
It describes availability, not execution.
Two `changeNotifier.snapshot` records include a string `agentsMdHash`.

Keep all three records as unknown evidence with `PartialParse`, not tool calls or messages.
The latest baseline requires the 351 added record-specific field/type paths; 350 belong to the catalog and one to the snapshot.
No existing path disappeared.
The native reply oracle still finds both assistant replies in order, and the complete capture has 14 `PartialParse` diagnostics.
No pinned contract or reader mapping changes.

## Kimi Code 2.11.1: state title fields and TaskOutput minimum

The [December 29 run](https://github.com/wibus-wee/huihua/actions/runs/52532665409)
captured Kimi Code 2.11.1 (1 session, 30 records, 10 `PartialParse` diagnostics).
Official capture facts:

- `state.json` adds `lastPrompt` (string), `title` (string) and `titleKind` (`"replaceable"`).
- `llm.tools_snapshot`, `tool_select.initialized` and `tools.settled` include
  `tools[].parameters.properties.timeout.minimum: number` (on the `TaskOutput` schema).
- Unknown counts and diagnostic counts are unchanged.

Decision: add those exact 4 ungrouped and 6 grouped paths as optional in `kimi-latest`.
The reader already preserves native state records verbatim; no parser mapping or pinned baseline
changes.

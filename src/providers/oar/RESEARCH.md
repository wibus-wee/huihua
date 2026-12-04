# OAR recording compatibility evidence

Reviewed upstream at `9ca3162b0ea7a937ae8230cabd8967ec3855c5d2` on 2026-10-05.

| Official facts                                                                                                                                                                                                                                                 | Third-party compatibility experience                                                | Huihua decisions                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Voyage writer](https://github.com/botiverse/oar/blob/9ca3162b0ea7a937ae8230cabd8967ec3855c5d2/packages/oar/src/voyage.ts) defines `oar-voyage/3`: header, wrapped record, end. Missing end means a truncated capture.                                         | No separate exporter format was verified.                                           | Accept voyage/3 and unwrapped RawEvent JSONL from CLI `--json` or `session.records()`. Other voyage versions are retained and diagnosed; no speculative migration. No default export directory.              |
| [Record contracts](https://github.com/botiverse/oar/blob/9ca3162b0ea7a937ae8230cabd8967ec3855c5d2/packages/oar/src/contracts/records.ts) distinguish frame, request and response. Frames include full native payload and ordered projected events.             | Existing Huihua native providers are independent readers, not OAR runtime adapters. | Keep each complete export line as one RawRecord. Interpret the recorded `body.events`; do not reparse native payload through another provider or emit its projection twice.                                  |
| `sessionId`, `agentPath`, `spanId`, `seq` and `receivedAt` attribute records; call identity includes the agent path. Observation time is epoch milliseconds.                                                                                                   | Bare call IDs collide between agents.                                               | Preserve these fields in event metadata; canonical sequence remains physical read order. Scope missing-result diagnostics by native session and agent path.                                                  |
| Prompt/steer/queue are request facts; user_message is a separate runtime observation. Text deltas and tool progress are not assembled results.                                                                                                                 | Deduplicating request and echo loses delivery evidence.                             | Keep both, label requests, retain chunks and repeated IDs. Progress is system evidence; only tool_call_ended becomes a result. Requested model/effort stays header metadata, not a reported assistant model. |
| [Runtime composition](https://github.com/botiverse/oar/blob/9ca3162b0ea7a937ae8230cabd8967ec3855c5d2/packages/oar/src/index.ts) includes Claude, Codex, Grok, Kimi, Antigravity and Pi; Cursor is supplied separately. Community Morph is included by its CLI. | A runtime connection does not establish its disk schema.                            | The OAR provider reads recordings from any runtime, including custom ones. Native stores have independent providers and evidence boundaries; recording support does not certify every harness-private store. |

Fixtures are synthetic schema examples.
Unknown projected events and frames with no interpreted events remain unknown evidence.
Task updates and ends remain system facts unless the individual record establishes agent identity; no task-history fold is used to guess subagent relationships. `isError` means an explicit `failed` result was recorded; absent outcome is retained in the complete result object.

[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns acquisition, streaming and compatibility decisions.

## Captured OAR 0.54.3 active turns (2026-10-10)

The [official records contract](https://github.com/botiverse/oar/blob/b36b439e328d836fd24d838bdadea6d2ecbcaeb5/packages/oar/src/contracts/records.ts)
and the live capture in [run 38047648682](https://github.com/wibus-wee/huihua/actions/runs/38047648682)
include `turn_active`; the captured Pi `agent_start` frame contains this projection.
Map it to the existing system primitive with the entire projected payload and native
record association.
It establishes activity, not completion, a response model or a new
message.
Unknown projections remain unknown.
The older 0.40.0 fixture is replayed separately;
the strict live baseline now describes the reviewed 0.54.3 writer.

## Pi cost provenance in OAR frames (2026-11-02)

### Official facts

Pi documents `usage.cost.totalFromProvider` as distinguishing provider-reported total cost
from catalog estimates.
OAR recordings retain native frames separately from projected events.

### Third-party compatibility experience

The [daily run](https://github.com/wibus-wee/huihua/actions/runs/41454440874) observed this
boolean at three native Pi frame paths in OAR 0.54.3 and 0.84.0, and did not observe one
previously recorded native content `index`.
A missing field in this journey does not prove
that future frames omit it.
Both lanes reached the baseline after the independent read checks;
this text-only journey does not certify tool calls or resume.

### Huihua decisions

Retain the entire native OAR record and interpret only its projected events.
Do not manufacture
an OAR usage event from the nested native field or assume the projected usage contains the flag.
The reviewed baseline allows exactly these boolean paths and the presence or absence of the
previously observed numeric index; unrelated paths and types still cause drift.
No producer
dependency is constrained and no public primitive is added.

## OAR 0.118.0 SDK layout

`@botiverse/oar` 0.118.0 (requested 0.54.3, run 44321480142) no longer re-exports
`piSession` at the package root; the session factory lives under
`piRuntime.session`, and `awaitTurnEnd` moved from the top level to the `observe`
entrypoint.
The recorder resolves both export layouts and loads `observe`
relative to the producer entrypoint (`dist/observe/index.js`), keeping the
pinned-0.54.3 and latest lanes working.
No reader or baseline changes — this was
a harness import fix, not format drift.

## OAR 0.125.0 cache-write TTL evidence (2026-11-20)

Run [44750241419](https://github.com/wibus-wee/huihua/actions/runs/44750241419)
records projected usage with `cacheWriteByTtl.1h` in latest 0.125.0, absent in
pinned 0.54.3.
This is captured compatibility experience rather than a universal
official schema guarantee.
The existing usage mapping retains the projected
usage object, including this numeric TTL breakdown; native Pi usage separately
retains `cacheWrite1h`.
Do not add the breakdown to the aggregate count or
manufacture another usage event.
The baseline permits only the optional object
and numeric `1h` leaf at the projected frame-event path; other types and paths
still require review.
This text-only journey does not establish tool or resume
compatibility.

### December 3 latest-lane review (#143)

The [latest capture](https://github.com/wibus-wee/huihua/actions/runs/47040554790)
from OAR 0.143.0 has the same native field/type inventory as the three preceding
captures (0.141.2, 0.141.3 and 0.142.0).
The prompt carries `admission: "native"`;
the frame carries `responseTo`, native `disposition: "started"`, and the projected
`turn_active.inputId` matches the prompt input ID.
Preserve these associations
in the native records and active-turn payload; they are not extra messages.
Native usage carries `cost.totalFromProvider`; projected usage retains the TTL
breakdown.
The older native content `index` is absent in this journey.

All four 19-record captures passed native-oracle replay with the latest baseline,
including assistant text, usage and active-turn record associations.
Nine raw-only
frames still produce nine `PartialParse` diagnostics.
This is a single text turn.

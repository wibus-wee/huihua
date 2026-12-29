# Magpie session acquisition, scanning and spend metrics

Research note for the Huihua SDK primitive review.
The reference is
[`yetone/magpie`](https://github.com/yetone/magpie) at commit
`69156927f5d08e03b9391672211d0a392631e58a` (2026-12-29, Go), read without
executing or installing it.
Huihua's own decisions remain in
<architecture.md>.

## What Magpie does

### Session acquisition

- `internal/sessions/sessions.go` (`Dirs`, `allFilesWith`, per-agent listers)
  enumerates each agent's native stores, multiple homes and account folders,
  desktop/Cowork folders, WSL homes, symlinks and archived/compressed rollouts.
  A file is listed once by path; shared folders are de-duplicated by file
  identity.
  Huihua already owns the equivalent roots for its twenty providers.
- Files are grouped into one session by native key (`byKey`, `assemble`,
  `sortSessionFiles`): a main file, subagent files, copies across folders,
  Codex rollouts and forks.
  Subagent ids are preserved as keys for gateway
  attribution (`subIDs`), and a Claude Desktop session can be attributed to its
  app (`entrypoint`).
- Session rows carry title precedence, workspace, timestamps, resume command,
  carry targets, transcript availability, per-model/token/cost totals,
  subagents and a `Whole` rollup.
  Huihua keeps every independently persisted
  stream as its own `SessionRef`; its architecture deliberately does not merge
  child files into parents or infer a relationship framework.

### Scanning and caching mechanics

- `internal/sessions/discovery.go` caches directory listings by directory
  mtime/size with a two-second racy window, so repeated polls do not re-read
  every folder while membership is unchanged.
  File contents and new entries
  are never hidden by the listing cache.
- `parseRead`/`growCalls` and `prepareCalls` keep per-file parse state keyed
  by path, size and time, plus head and prefix hashes.
  An append-only file is
  read from its previous offset; a replaced prefix triggers a full re-read.
  Incomplete trailing lines are left for the next pass.
- Long files are scanned without materializing every line: head checks can
  reject lines early, and oversized lines are stepped over or thinned.
  Parsed
  state and per-call caches are versioned, persisted beside the settings/cache
  directory, shared between concurrent readers, and released when idle.
- The cache is a product index for a long-running desktop UI that polls for
  changes.
  Huihua's public contract instead opens a fresh read-only source per
  replay, so a consumer can always observe file changes and no hidden process
  state changes evidence.
  Reintroducing that cache inside the SDK would
  conflict with replay and evidence semantics.

### Calls, spend and other metrics

- `internal/sessions/calls.go` extracts per-request `Call` facts from native
  session files: response/message ids, model and requested model, input/output,
  cache read/write/one-hour cache write, reasoning, effort, upstream/account
  metadata, credits, error kind/text, TTFT/compaction/timing, cwd and byte
  offsets for transcript reads.
  These come from Magpie's knowledge of each
  agent's latest private shape and are gateway/product oriented.
- `internal/usage/usage.go` is the gateway ledger: records, token totals,
  cache hit rate, TTFT/speed, retries/errors, credit and cost summaries.
  `Record.CostAt` prices a call from the caller's model catalog.
- `internal/catalog` holds a synced model price catalog: per-million input,
  output, cache read/write, one-hour cache write, context-size tiers, peak
  hour multipliers, canonical ids, aliases and user overrides. `Price.CostSplit`
  bills the whole request at the highest reached input tier; Claude's one-hour
  cache write defaults to twice input. `sessions.priceOf` resolves model names
  to those prices.
  This is product policy backed by a catalog, network sync
  and user settings, not a fact established by local session files.
- `internal/sessions/stats.go` aggregates daily usage by agent/folder/model,
  per-session model shares, cost, active seconds, prompt/reply counts, tool and
  skill call counts and per-day trends.
  Huihua has no equivalent public
  projection today; its usage arithmetic lives only in the private
  built-in `huihua usage` CLI.

## Gaps found in Huihua

1. Session refs did not type `parentSessionId` even though several providers
   already put bounded header/companion lineage on the runtime ref object.
2. `UsageObservation` had no one-hour cache-write bucket or cache-write subset
   flag, and no public way to turn an observation into a labeled estimated cost.
3. Provider-aware token arithmetic and model attribution existed only inside
   the private usage CLI, so every other SDK consumer would have to duplicate
   the rules or read native payloads again.
4. There was no public streaming projection for counts, tool names, explicit
   models and timestamp spans without collecting a full `Session`.

## Adopted in this change

- `SessionRef.parentSessionId` is public and populated when bounded discovery
  facts establish ancestry; late ancestry remains a `Session` metadata patch.
- `UsageTokenCounts.cacheWrite1h` and
  `UsageObservation.cacheWriteIsSubsetOfInput` extend the typed observation.
- `estimateUsageCost(observation, price)` is a pure caller-supplied price and
  tier estimator.
  It never fetches a catalog, converts currency or invents
  missing counters; partial amounts and cumulative refusals are explicit.
- `UsageLedger` and `createUsageSummary` are public projection primitives in
  `huihua/observe` (also exported from the root).
  Optional
  `UsageLedgerOptions.pricing` adds estimated currency totals and an unpriced
  event count without changing the default CLI report.
- `createSessionMetrics` and `sessionMetricsOf` provide streaming and snapshot
  event counts, tool-name breakdowns, explicit assistant models and the
  earliest/latest parseable timestamp span.
- The built-in `huihua usage` CLI (shipped as `bin.huihua` and
  `bin.huihua-usage` in the main package) keeps its schema, filters, semantics
  labels, formatting, worker orchestration and failure policy, but delegates
  arithmetic and partitions to the public ledger.
  No separate usage package is
  published.

## Deliberately not adopted

- **Incremental parse/cache/index state in the SDK.** It conflicts with fresh
  replay and evidence contracts.
  Consumers can cache refs, frames or ledger
  summaries themselves; the public ledger returns compact state suitable for
  that.
- **Merging subagent/copy files into one session.** Huihua's explicit decision
  preserves separately persisted streams and exposes lineage instead.
  Magpie's
  grouping depends on provider-specific product rules and gateway identities.
- **Resume commands, deletion/management, transcript search, export or UI.**
  These are runtime/product actions outside Huihua's read-only evidence scope.
- **A bundled or network-synced price catalog, peak-hour calendars, aliases or
  canonical model mappings.** The SDK accepts caller prices; catalog policy and
  any sync belong to the consumer.
- **Active seconds, TTFT/speed, error/credit extraction, skill/tool categories
  and gateway-only sessions.** These require product heuristics, gateway
  telemetry or format assumptions that local normalized facts do not establish.
- **New provider formats.** Magpie covers more agents; adding any provider still
  needs its own `RESEARCH.md`, fixtures and compatibility evidence.

## Verification pointers

- `tests/usage-observation.test.ts`: observation buckets, cache subset flags,
  tier/cache arithmetic and refusal cases.
- `tests/usage-ledger.test.ts`: public ledger costs, currencies, unpriced
  events, facts, partition transport and partial uncertainty.
- `tests/session-metrics.test.ts`: streaming/snapshot parity, tool breakdowns,
  timestamp spans and future event types.
- `tests/behavior.test.ts`: scan-visible Claude parent lineage.
- `tools/policy.ts`: ownership, public exports and no source I/O in projections.
- `tools/package.ts`: installed ESM and TypeScript consumer declarations.

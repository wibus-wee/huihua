# Session data architecture

Huihua discovers, scans and reads local session stores.
It normalizes common facts and preserves
native evidence.
It does not execute agents, connect to networks, mutate stores or provide runtime
control, search, indexing, memory, analytics or UI.

| Layer / owner       | Contract                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------ |
| src/contracts       | Public types, validation and thin provider SPI; depends only on contracts                  |
| src/registry.ts     | Consumer-extensible composition, scan orchestration and dispatch; no builtin identities    |
| src/index.ts        | The sole builtin composition root; exports sessions and its AgentSession alias             |
| src/providers/*     | Discovery policy and native-to-canonical mapping; no inter-provider imports                |
| src/shared          | Provider-independent discovery failures, paths and bounded ingestion primitives            |
| src/observe         | Disposable projections over public contracts and sibling projections; no provider import   |
| src/cli             | Built-in usage CLI: options, report schema wrapper, worker and lazy provider loading       |
| src/ingest          | Provider-authoring kit re-exporting the bounded shared primitives and store factories      |
| src/shared/platform | The only platform boundary: #fs, #path, #bytes, #os, #env, #crypto, #brotli and #zstd arms |
| src/browser         | Portable entry: mounts handed-over Blobs and exposes gesture adapters; owns no parser      |
| src/testing         | Runner-independent evidence and ordering assertions                                        |

## Evidence and schema

A Session uses agent-session/v1. records contains one RawRecord per persisted record read for that
session; events refers to record.sequence.
Multiple block/usage/tool events can share one record.
Sequence numbers are stable read order starting at zero, independent of timestamps or native IDs.
Do not deduplicate repeated IDs, mirrored records or branches.
Unknown semantics produce unknown
events and diagnostics.
Raw SQL rows, JSON fields and original text remain reachable.

Optional properties are absent when the source does not establish a fact.
SessionRef exposes optional parentSessionId when discovery's bounded header or companion facts establish native lineage; late ancestry discovered during a full read remains a Session metadata patch, not a scan guarantee.
Timestamps retain a
discriminator for native RFC3339 strings versus millisecond epochs, without guessing units.
Grok's documented epoch seconds are converted to milliseconds; raw records retain their original seconds.
SessionRef.source identifies the exact store and selector: IDs alone need not be globally unique.
Scan-derived titles and IDs are metadata, not reconstructed conversation content.
Fallback IDs
are labeled in metadata.
Pi parentSession is a native path; event parentId/parentUuid is an edge,
not an invented session lineage.
Source native usage objects are not summed or rewritten.

RawRecord.native is the decoded value. text retains original JSON numeric lexemes, including
unsafe integer and decimal spellings that ordinary JavaScript JSON.parse cannot represent
exactly.
Consumers needing those lexemes should read text, not rounded JS numbers.
Binary values
use native_bytes; SQLite integers outside the safe range use native_integer decimal strings.
This is evidence preservation, not a bit-perfect database roundtrip.
Public JSON is JSON.stringify
or jsonOf; it includes records as well as events.
Consumers must tolerate future optional fields
and unknown event sourceType values.
agent-session/v1 is the first public schema; its version is independent of the npm package version.
Breaking representation or meaning changes require a new schema.

## Scanning and failure reports

scan inspects directory entries, bounded JSONL headers (64 KiB, eight physical lines) and database
session metadata.
It never normalizes a full transcript.
Explicit roots replace defaults;
explicit homeDir isolates discovery from process environment.
Relative XDG roots are ignored.

### Candidate identification

[shared/ingestion.ts](../src/shared/ingestion.ts) owns the internal JsonlAdapter seam.
Roots may resolve asynchronously. accepts(path, candidate) is a cheap path filter;
identify({ path, roots, explicitFile, header, companions }) runs after bounded header and companion reads.
Returning false omits the candidate without a failure; returning identity fields certifies and overrides
provisional id/metadata.
Source and provider ownership remain fixed by the adapter.
Malformed physical header records remain in the prefix so Qwen cannot certify a later valid row as the head.
No identification hook runs during read, open, parse or stream; supplied evidence remains readable.
metadata receives a fileBacked context so a supplied provenance label cannot establish native directory facts.
Adapters without identify retain their existing discovery behavior.

Provider modules own certification policy.
Pi directory candidates require the first bounded header record to have type=session;
extension transcript artifacts, empty files and later session headers do not certify a session.
Genuine nested run sessions remain discoverable by content, regardless of directory names.
Exact file roots and direct read/open/parse/stream keep their existing evidence-acquisition behavior.
Pi session_info names remain titles: third-party display/routing names do not establish native
subagent identity or parent lineage.
Qwen directory candidates require exactly
<projects>/<project>/chats/<id>.jsonl or chats/archive/<id>.jsonl, a native ID filename and a matching first record.
An existing but empty QWEN_HOME/projects remains authoritative; a missing or non-directory child falls back.
Claude combines environment roots, conventional/XDG projects, `.claude*` sibling projects and Desktop/Cowork
`local_*/.claude/projects` trees; Desktop journals and unrelated JSONL are excluded.
Cursor has separate CLI transcript, IDE state.vscdb, chat store and ACP store families.
Directory candidates undergo path and bounded content checks; exact caller-supplied file roots remain
an explicit acquisition surface, including standalone historical OpenCode metadata.
OpenCode directory discovery requires matching filename/native identity and session metadata facts;
ses_ filenames are the current legacy shape, while older full directory/time metadata remains compatible.

This replaces overloading accepts with content checks.
A second discovery/parser framework was rejected:
the existing walker, source failure boundaries, bounded framer and provider mapping already own those concerns.
The seam is internal, adds no package export or public SPI requirement, and does not change agent-session/v1.
[Discovery regressions](../tests/behavior.test.ts) enforce layout, identity, bounds, environment isolation,
explicit file authority, companion failures and preservation of independent sources.

[contracts/provider.ts](../src/contracts/provider.ts) owns ScanResult, ScanEvent, ScanFailure and
the provider scan SPI.
Provider scan returns `AsyncIterable<ScanEvent>`, emitting ref or failure
at each discovery boundary. [SessionRegistry](../src/registry.ts) exposes lazy sequential
provider consumption through `scanStream`, while collected `scan` runs selected providers
concurrently and merges their refs and failures in deterministic provider order before sorting.
No progress events or retries are part of this contract.

Both registry methods retain the first ref for each JSON.stringify([ref.provider, ref.source]) key.
IDs from different paths or selectors remain separate. scanStream emits refs in discovery order;
scan sorts its collected refs by provider, path and ID with the existing English locale comparator.
Failures retain discovery order and are not deduplicated.
A failure never retracts earlier refs.
Those refs establish discovered sources, not successful transcript reads or an atomic store snapshot.

| Condition                                                         | Outcome                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| Missing store or no matching entries                              | No refs or failures                                                |
| Source permission, I/O, corruption, schema or changed-store error | Source failure; retain its prefix and continue independent sources |
| Unexpected provider exception                                     | Provider failure; retain its prefix and continue later providers   |
| Unregistered requested provider or invalid headerBytes            | Throw before entering providers                                    |
| Aborted caller signal                                             | Propagate the signal reason and stop; collected scan rejects       |

ScanFailure.provider accepts custom IDs. scope identifies a source boundary or a terminated provider;
source, when known, contains the failing path and optional format.
Discovery directory failures do
not fabricate a format or session selector.
Companion metadata failures name the companion path
and skip that transcript's ref rather than fabricate metadata. code reuses ErrorCode; unclassified
exceptions use Unknown.
message is display text; cause retains the original thrown value or SessionError with its native cause.
ScanFailure is an in-process report, not a new serialized Session schema.
There is no partial boolean: even a scan with zero refs can have incomplete coverage.

[shared/paths.ts](../src/shared/paths.ts) owns one filesystem traversal.
Read-side files(roots, accepts, signal) throws on I/O errors; scan-side
files(roots, accepts, options, provider) emits failure events and continues sibling entries and roots.
The same walker stats roots and uses directory entry kinds for children (skipping redundant child
stats), filters entries before sorting with a cached English `Intl.Collator`, prefetches bounded
concurrent `readdir`/`stat` calls while preserving deterministic depth-first order, and supports
optional directory pruning (`descend`); ENOENT means no source, and scan options are validated
before traversal even when roots are empty.
Shared JSONL header reads (`shared/jsonl.ts`) open plain files directly with an adaptive 8 KiB
initial prefix read and a bounded 64 KiB scratch buffer pool (avoiding per-file stream setup),
stop once eight physical lines are available, and allow provider-owned raw-line prefilters
(`headerFilter`) to skip JSON parsing of lines that cannot contribute discovery metadata.
Provider scan loops use adaptive bounded `prefetch` windows (`shared/scan.ts`, ramping from 8 to 32
on sustained scans while keeping early-return laziness bounded at 8) and per-scan companion read
deduplication.

[shared/scan.ts](../src/shared/scan.ts) owns scanSource, the shared source failure boundary.
It converts SessionError and native filesystem exceptions into failure events; unexpected adapter
exceptions escape to the registry.
Shared JSONL, JSON and SQLite adapters reuse it; providers own native selectors, metadata and
which sources are independent.
Source handles close on completion, error, cancellation or early return.
The yielding guards distinguish source/provider exceptions from consumer throw()/return() and
cleanup errors while returning early; consumer errors propagate instead of becoming discovery events.

Async generators provide backpressure without another stream framework or dependency.
DeepSeek still gathers candidate filenames before emitting refs so it can select the highest
generation per directory; an ambiguous or mismatched selection fails that source without falling
back to an older generation.
Cursor's modern metadata rows are emitted as discovered; legacy
indexes are used only when no modern composer metadata exists.
SQLite close-time validation can
emit a source failure after refs have already been emitted.

This changes both public scan's former array return and the third-party `Promise<SessionRef[]>` SPI.
Consumers must destructure { refs, failures }; adapters must yield ScanEvent values and close their
sources in finally.
No legacy array-returning SPI is retained.
An array-returning scan loses its prefix on rejection; a refs-only iterable cannot recover from a
source exception without ending its iterator.
The event SPI provides one ordered channel with a collected convenience API.
Session evidence and agent-session/v1 remain unchanged.
The existing resource-limit validator lives with the contracts so registry preflight and source
helpers share it without reversing the registry's dependency direction.

[Behavior regressions](../tests/behavior.test.ts), [SQLite regressions](../tests/sqlite.test.ts) and
[provider compatibility tests](../tests/provider-imports.test.ts) enforce isolation, prefix retention,
source identity, ordering, cancellation and cleanup. [Installed-package checks](../tools/package.ts)
validate report types and the event SPI through supported package exports.

## Reading and streaming

open returns a lazy handle.
Each stream(), events(), records() or snapshot() invocation opens a
fresh source and closes it on completion, early return, cancellation or error.
Replays can observe
source changes; they are not a shared cached snapshot. stream includes evidence, events, metadata
patches and diagnostics. events/records are convenience filters, so use stream to inspect partial
parse diagnostics while iterating. read is equivalent to open().snapshot() and necessarily stores
the complete result in memory.
ReadOptions.signal supports cancellation and maxRecordBytes limits
native records (16 MiB default, including a JSONL newline).

OpenSession.readMode describes the selected source's iteration strategy.
incremental delivers records as read; buffered may collect selected rows for ordering or a complete snapshot before delivering them.
JSONL (including Antigravity CLI transcripts and Grok histories), compressed JSONL, Morph journal segments and historical OpenCode filesystem reads are incremental.
Cursor IDE, OpenCode, Antigravity, Hermes, Devin and OpenClaw SQLite reads, JSON snapshots, Antigravity Markdown artifacts, and the registry's read-only SPI fallback, are buffered.
Both modes remain lazy and open a fresh source for each replay; neither promises a fixed memory ceiling.
snapshot collects the full session in either mode.
Providers own this declaration; the registry does not infer it from provider IDs or file extensions.

JSONL is read incrementally with backpressure; malformed JSON/UTF-8 becomes unknown evidence and
later records continue.
A record exceeding the limit fails explicitly.
Compressed frames have a
32 MiB window ceiling, a 4 GiB declared-frame-size ceiling, dictionary rejection, skippable-frame
and compression-ratio ceilings, and content checksum/size validation.
On Node 22.15+ / 24+ / 26+, `zstdChunks()` routes through the `#zstd` platform seam
(`shared/platform/zstd.node.ts`) using native `zlib.createZstdDecompress()` with a zero-copy
frame/block header validator, skipping `fzstd` and JS XXH64 hashing; older runtimes and the
portable browser arm (`shared/platform/zstd.browser.ts`) fall back to `fzstd` and `ContentHash`.
A streamed prefix is provisional until the iterator completes: a later
record/checksum/store-change error can still occur. snapshot never returns such an incomplete
success.
Early return intentionally does not validate an unread suffix.

SQLite reads rowid tables and overflow pages directly.
It maintains a 1 MiB page cache, validates
WAL header/frame checksums and overlays only committed transactions.
It never opens a source
through a SQLite engine, creates sidecars, checkpoints, repairs or acquires write locks.
Nonempty
rollback journals fail PartialParse.
File identity/size/time checks reject changing stores; this
is not atomic isolation against an active writer.
Scan still walks relevant table pages when unindexed, batches WAL frame reads in 256 KiB chunks,
and repeated opens of one path extend an in-memory prefix of already-validated WAL frames instead
of rescanning the whole log.
Session-scoped row reads and Cursor discovery scans seek the store's own plain-column ascending
BINARY indexes when present (including UTF-8 rowid-table `sqlite_autoindex_<table>_<n>` entries
derived from `PRIMARY KEY` and `UNIQUE` constraints, skipping `INTEGER PRIMARY KEY`, `DESC`,
non-`BINARY` `COLLATE`, expressions, and `WITHOUT ROWID`) and walk the table otherwise; no
persistent index, copy or live-store cache is created.
`rowIdsByPrefix` performs UTF-8 byte-range seeks over leading `TEXT` index columns; modern Cursor
scans and reads use exact/prefix seeks on `cursorDiskKV.key`, legacy `ItemTable.key`, and persisted
`meta.key`/`blobs.id` when indexed and fall back to a single table pass otherwise.
Cursor ordering and OpenCode SQL sorting can buffer
a selected session's rows, so database adapters do not promise JSONL's bounded streaming memory.
Virtual, generated-column, encrypted and WITHOUT ROWID stores are explicitly unsupported.
The existing schema lexer treats SQLite line/block comments as whitespace outside quoted tokens.
Quoted identifiers and string defaults retain comment-like bytes, parentheses and keyword spellings.
Only unquoted syntax can trigger generated-column/WITHOUT ROWID rejection.
OpenCode's SQLite reader reuses the shared plain-column index lookup helper for session_message, message, part and auxiliary session_id tables when native indexes are present, and falls back to one table pass per selected session otherwise.
It groups only selected parts (including cross-session message_id references), retains selected-session orphans with diagnostics, and verifies orphan candidates against message only when candidates exist.
It keeps native message time/ID and existing part-ID ordering without introducing a persistent index, caching a live store or changing row-store acquisition for other providers.

The minimal third-party SPI requires detect/scan/read; defineProvider preserves the adapter's
type.
Implement open for streaming.
Otherwise the registry offers an explicitly eager fallback that groups snapshot events by their
record sequence rather than rescanning them per record.
Duplicate provider registration fails rather than silently replacing an owner.

`huihua/ingest` is the supported provider-authoring surface.
Owner is src/ingest, which re-exports the existing shared implementations — jsonlProvider, the
JSON and selected-row SQLite store factories, Ingestion and openFrom, bounded JSONL framing,
traversal, failure and value helpers — instead of duplicating them behind a parallel SPI.
Adapters written against it get the same scan failure boundaries, ordering, cancellation,
single-consumer and evidence rules as builtin providers; the unchanged contracts/provider.ts
SPI remains sufficient for fully custom sources.
Alternatives were keeping the helpers internal, which pushed third parties toward reimplementing
failure and framing semantics incorrectly, or exporting all of src/shared, which would freeze
SQLite pager and codec internals.
The export is additive: contracts, registry dispatch, provider subpaths and agent-session/v1
are unchanged.

### Additive JSONL decoders

[contracts/decoder.ts](../src/contracts/decoder.ts) owns the optional SessionDecoder contract,
exported from huihua/ingest.
[shared/decoders.ts](../src/shared/decoders.ts) owns contribution validation and combination;
the existing shared JSONL replay loop owns its lifecycle.
Providers opt in through JsonlAdapter.decoders, and the independent Pi subpath exposes
createPiProvider({ decoders }) alongside the unchanged default piProvider.
Registry dispatch and the SessionProvider SPI remain unchanged.

Decoder configuration belongs to a provider; mutable correlation state belongs inside create(),
which runs once per invocation of the existing ingestion replay, including concurrent invocations.
decode() receives original record references, or a gap input for a malformed row.
Input text and bytes are independent of output selection: configured decoders require full
record envelopes even when the consumer omits record frames.
The default path retains existing compact evidence-free behavior.
finish() runs after successful source EOF and the native parser's finish(), before ingestion
emits unmatched-tool diagnostics.
Source errors, decoder errors, cancellation and early return do not call finish().
Existing acquisition owns resource cleanup; decoders have no acquisition, async or disposal API.
EOF establishes complete input, not agent success, failure or completion.

Contributions can add existing EventBody values, publish a decoder-owned metadata snapshot, or
submit an explicit parent-session ID.
Every contribution references a RawRecord previously delivered to its replay; a weak identity
set validates ownership without retaining all native records.
Core assigns event envelopes from that evidence, sequence numbers and providerMetadata.decoder.
Contributed tool calls/results use decoder-specific tool scopes so extension IDs cannot satisfy
unrelated native calls or another decoder's calls.
Contributions can refer to earlier evidence at EOF without fabricating a last-record association.
Native mapper events and unknown fallback remain unchanged; contributions append in configuration order.
There is no record claiming, deduplication or replacement hook.
Decoder authors should recognize their own extension envelope rather than repeat builtin mapping.

Metadata snapshots live in metadata.decoders[id].metadata as { record, data }.
This is complete state from that decoder, not an arbitrary Partial<Session> patch.
Core replaces the submitting decoder's snapshot and combines independent namespaces; previous
contributions are private state until normal EOF publishes the latest snapshots once.
Parent candidates remain in that namespace's parentSessionIds list with their record numbers.
Candidate lists append privately without copying their growing prefixes, and no published array is mutated.
Event contributions stay incremental; aggregate metadata and candidate provenance are final EOF output.
Early return, cancellation and failures retain their emitted native/event prefix without a final aggregate.
When the consumer omits metadata, the runner skips namespaces and candidate evidence arrays;
it still validates contribution ownership and retains distinct parent IDs for conflict detection.
metadata.decoders is reserved when the integration is enabled; adapters must not use that key for native metadata.
Native parent facts are tracked before delivery selection, including patches emitted by the mapper.
Configured decoders request parentSessionId alongside selected mapper keys to validate lineage
even when that field is unselected; other metadata retains demand-driven mapping.
At EOF, native lineage takes precedence; without it, one agreed candidate becomes parentSessionId.
Disagreement adds a PartialParse diagnostic and retains candidates without silently choosing a decoder.
Canonical decoder lineage is delayed because existing metadata patches cannot retract a fact.

These are ordinary trusted library callbacks under a read-only contract.
Private decoder state may mutate; original evidence and published contributions must not.
Core does not deep-freeze, clone, sandbox or swallow failures.
Errors name the decoder and lifecycle phase, retain their cause, and propagate through existing
source cleanup.
Configuration rejects empty or duplicate decoder IDs.
No new dependency, schema version, discovery policy or default mapping semantics are introduced.

The design borrows per-run creation/reporting from
[ESLint rules](https://eslint.org/docs/latest/extend/custom-rules), host-owned combination from
[CodeMirror facets](https://github.com/codemirror/state/blob/9c801279cb83011e6f92af778f4443406e8f1200/src/facet.ts),
and separation of physical evidence from extension meaning from
[Arrow extension types](https://arrow.apache.org/docs/format/Columnar.html#extension-types).
[WHATWG transform streams](https://streams.spec.whatwg.org#transformer-api) distinguish normal flush
from cancellation; the existing generator already supplies that boundary here.
An assembled-provider read() wrapper misses other replay entry points; exporting mutable builtin
adapters exposes their mapping internals without establishing contribution ownership.
A transform/waterfall pipeline permits replacement and order-dependent interpretation of rewritten inputs.
Existing JSONL acquisition and typed callbacks meet this scope without a general plugin framework.
[Decoder tests](../tests/decoders.test.ts), architecture policy and installed-package consumers
enforce isolation, provenance, selection, EOF and compatibility.
[Decoder performance](decoder-performance.md) records the opt-in aggregation adjustment and measurements.

### Selective frame delivery

`OpenSession.select(selection)` is an optional public capability for file-backed JSONL handles.
The session contract owns `FrameSelection`; shared ingestion owns its implementation and each provider still owns native mapping.
`events` selects canonical event types, while `records: false` and `metadata: false` omit those frame kinds from delivery.
The optional `metadataKeys` selects existing top-level patch keys and suppresses patches with no selected key; omission retains complete patches, and `metadata: false` takes precedence.
Owner is the session contract and shared `Ingestion.patch`, with no provider-specific routing.
The Usage CLI selects `parentSessionId`, the only metadata-patch field its current projection consumes, retaining late lineage while avoiding unrelated timestamps/workspace delivery.
Alternatives were suppressing all metadata (loses late lineage) or adding a parallel usage reader (duplicates parsing).
This additive optional selector preserves existing calls and serialization; adapters ignoring it still deliver complete patches and produce the same report.
Native identity validation always runs before delivery selection; the demand-driven metadata decision below lets supporting mappers avoid constructing unrequested facts.
Fixture equivalence, late-parent/identity regressions, installed types and `tools/policy.ts` enforce the selected keys and compatibility boundary.
Diagnostics are always delivered, including malformed records, unknown semantics, identity conflicts and unmatched tool calls.
Selected event and record sequence numbers remain those of a full stream, so gaps are expected.
Selection preserves order and repeated IDs; it does not deduplicate, infer usage, choose branches or avoid parsing source JSON.
Each invocation opens a fresh source with the existing limits, cancellation, cleanup and provisional-prefix rules.
The shared parser still tracks metadata identity and tool lifecycle, but avoids constructing unselected event envelopes, emitting their frames, and converting unselected message content.
Record evidence is available when selected and remains complete in the existing full stream/snapshot APIs.

This optional method keeps existing providers and every default API compatible; adapters without the capability use their full stream in the Usage CLI.
SQLite, JSON snapshots and custom readers do not claim this optimized capability.
There is no change to agent-session/v1 or the Usage report schema, and no dependency is added.
Using `events()` would still normalize all events and lose diagnostics; a CLI-native parser would duplicate provider mapping.
Skipping metadata or tool tracking would lose identity checks and end-of-input diagnostics, so only their unwanted frame delivery is omitted.
Selection is introduced after profiling both usage-only and content-bearing synthetic fixtures; the Usage CLI owns its formatter reuse and aggregation optimizations.
Fixture equivalence/lifecycle tests and installed-package checks enforce this boundary together with the public-contract guard in `tools/policy.ts`.

## Direct acquisition

### JSONL forwarding and evidence allocation

Owner is the existing shared JSONL framer and ingestion pipeline.
The file chunk reader loads the existing binary module only for compressed sources, before creating the stream, and checks cancellation after the load.
This avoids unused hash/codec initialization for plain JSONL without changing zstd decoding or checksum ownership.
Alternatives were eager binary loading (visible initialization cost on the selected plain-JSONL CLI profile) or a separate plain/usage reader (duplicates ownership).
Selected-provider subprocess module-graph checks reject eager xxhash/fzstd imports; compressed fixture, cancellation and checksum tests retain the existing archive boundary.
The file helper returns `jsonLinesFrom(chunks(...))` directly instead of forwarding every native line through another async generator.
Both source generators remain lazy; the existing framer owns record limits and chunk cancellation, and `chunks` still owns file/zstd cleanup.
Ingestion passes the existing line as its text/byte evidence argument instead of reconstructing an equivalent temporary evidence object; it selects the same optional fields into each public record.
Alternatives were retaining the redundant forwarding/allocation, using a replacement decoder (a local Node Buffer validation/decode probe was slower), or adding a narrow usage parser (would duplicate provider ownership).
There is no new dependency, abstraction, public API or serialized field, and full native JSON/strict UTF-8 decoding remain unchanged.
Encoding/evidence tests compare file and acquired paths for Unicode/BOM, invalid sequences, exact numeric text and record positions; existing limits, cleanup, cancellation, golden and selective-report tests remain the compatibility boundary.
Complete before/after daily/model JSON equality is required before accepting performance results.

### Callback frame consumption

The session contract owns optional `OpenSession.consume(selection, consumer): Promise<void>` and `FrameConsumer`.
The existing shared JSONL ingestion pipeline owns its implementation: it drains the same per-record frames to a callback after mapping, rather than yielding/awaiting every frame through an async iterator.
The callback can return void or a Promise; only promised work is awaited, with the existing cancellation checks before and after every delivery.
Completion means successful EOF, including suffix validation and parser/tool diagnostics; callback throws/rejections and cancellation propagate and close the source.
Frame order, sequences, selected metadata/evidence, per-record mapping-before-delivery and provisional prefixes match `select` exactly.
Consumer callbacks own cancellation of their own pending work, as iterator consumers do.

Alternatives were a new usage parser (breaks provider ownership), batching through another mandatory iterator layer (changes default delivery and adds forwarding), or omitting callback errors/cancellation/EOF diagnostics (weakens the contract).
Profiling identified repeated per-line and per-frame iterator work as avoidable overhead in the reporting path.
`consume` is optional; existing and third-party handles need not implement it, and all existing APIs/default frames and `agent-session/v1` remain unchanged.
Usage uses this capability when present, otherwise existing select/full-stream fallback, without a private provider import.
Fixture/callback equivalence, async backpressure, error/cancellation cleanup, installed declarations and the optional-capability/public-consumer guards in `tools/policy.ts` enforce this boundary.
The same-worker selected/callback benchmark isolates delivery mode while before/after CLI JSON and ccusage counters remain required comparison gates.

### Evidence-free usage consumption

The session contract owns optional `OpenSession.consumeUsage(consumer)`; shared ingestion owns delivery and each supporting provider owns the native context attached to its existing Usage event.
This is an extension of the same parser, not another provider parser or an incomplete RawRecord projection.
It delivers only Usage events, parentSessionId patches and all existing diagnostics, with the same sequences, UTF-8/JSON validation, limits, identity checks, tool tracking, cancellation and EOF behavior.
Usage events additionally carry `providerMetadata.native_usage_context`: Claude supplies same-record `model`, `message_id` and `request_id`; Codex supplies explicit usage-row model or the model in a compatible recorded turn_context, with model_origin and the originating context (response identity remains in its native usage payload).
Codex owns that attribution in its existing per-replay parser factory, so full, selective, callback and direct-fact reads agree.
An explicit usage model wins; a conflicting turn ID cannot inherit context.
Session/task starts, new turn contexts (including missing models), turn completion/abort and malformed records reset the window.
A date filter never skips context validation or changes attribution; context does not cross sources or replays.
Missing facts stay absent; context does not establish token arithmetic, deduplication or billing.
The shared ingestion cursor retains native data needed by the mapper, but only constructs a complete RawRecord and its text/byte evidence fields when records are requested.
The Usage CLI prefers this optional capability and otherwise uses consume/select/stream with complete records.
Only Claude and Codex advertise it; other providers must establish all required model, identity and branch facts before opting in.

Alternatives were dropping records without moving their required facts to the provider (loses model and duplicate diagnostics), changing default canonical events (breaks static goldens), or adding a private CLI parser (duplicates format ownership).
The public methods and agent-session/v1 schema remain compatible.

### Typed usage observations and caller-supplied costs

`src/contracts/usage.ts` owns the optional `UsageObservation` carried by Usage events and facts: normalized token buckets (including the one-hour cache-write subset), explicit cache-subset/cumulative/scope semantics, an optional cost with its source, and the untouched native payload.
The native `data.usage` remains the source of truth; the observation never invents a counter, and invalid values are omitted rather than coerced.
Providers may attach it additively, so existing `agent-session/v1` serialization and static goldens are unchanged; `usageOf` in the observe entry returns the Usage events with the typed optional field.
`estimateUsageCost(observation, price)` is a pure public primitive in the same contract.
Prices are caller-supplied per-million-token rates in one currency; no built-in catalog, network lookup, currency conversion or billing claim is added.
It supports additive and subset cache counts, cache-write one-hour TTL rates, whole-request prompt tiers, and explicit partial results when counters or rates are missing.
Cumulative observations cannot price one call and return undefined; invalid caller prices or token counters throw TypeError.
Reasoning tokens are not billed separately because vendors include them in output.
Alternatives were per-provider private interfaces (no shared consumer type), shipping a price catalog (violates local evidence scope) or replacing the native payload (loses evidence).
Codex Usage metadata gains additive provenance when attribution needs a recorded turn context, consistently across delivery modes; default events with only same-record facts retain their original metadata, while evidence-free delivery includes those facts explicitly; native records, sequences and accounting scopes remain preserved.
Static v1 semantic baselines remain immutable.
The report schema and token rules remain unchanged, and no dependency is added.
JSON.parse still validates and decodes a complete row: evidence-free consumption does not claim selective JSON decoding.
Maintained selective JSON codecs must be measured before adoption; smaller objects alone do not establish a faster complete report.
Provider fixture/report equivalence, callback lifecycle tests, installed declarations and executable policy checks enforce the capability and ownership boundary.
The private CLI runner's optional delivery boolean belongs to Usage validation, not a user flag or public Huihua API.
The harness generates a small ESM entry calling the same `run` with callback disabled to isolate actual CLI delivery using the same built package; it records the wrapper and its small additional module-loading cost.

### Public usage ledger and session metrics

`src/observe/usage.ts` owns the provider-aware usage ledger over public frames and facts: `UsageLedger`, its compact partition transport and `createUsageSummary`.
This moves daily/model/session token arithmetic and evidence-backed model attribution from the private Usage CLI into the SDK without adding a parser, dependency, native format mapping or schema change.
The ledger retains only compact accumulators and diagnostics; `add`, `addFact`, `acceptTimestamp`, `end`, `partition`, `importPartition` and `finish` preserve the existing repeated-identity, fork, branch, timestamp and overflow semantics.
`UsageLedgerOptions.pricing` is an optional caller-supplied resolver evaluated once per provider and model.
Priced events add optional `costs` (estimated currency totals) and `unpricedUsageEventCount` fields to summaries only when that resolver is configured; the CLI supplies none, so `huihua-usage/v2` output is unchanged.
The CLI wrapper in `src/cli/report.ts` owns report filters, schema, semantics labels, formatting, options and worker orchestration.
Provider-specific storage and mapping remain owned by `src/providers/<id>`; the SDK ledger contains consumer arithmetic over public facts, with no second parser, source I/O or provider discovery.
The alternative of leaving arithmetic private would force every SDK consumer to duplicate provider rules; the alternative of provider-owned canonical billing fields would change serialized session semantics and goldens.
`src/observe/metrics.ts` owns `createSessionMetrics()` and `sessionMetricsOf(session)` for explicit event counts, tool-name breakdowns, explicit assistant model strings and the earliest/latest parseable timestamp span.
The accumulator returns fresh snapshots and counts future/unknown event types instead of predicting them.
It never pairs call/result IDs, merges blocks, infers active time or reads native payloads; those remain caller or provider responsibilities.
The [Magpie research note](magpie-research.md) records the session-acquisition, scanning and spend-metric comparison that motivated these primitives and the parts deliberately left to callers.

### Compiled Usage executable

The usage report executable ships directly in the main `huihua` package: `package.json` exposes `bin.huihua` as `./dist/cli.js`, and the root `tsdown.config.ts` emits the `cli` and `cli-worker` entries.
Source remains TypeScript under `src/cli`: the entry accepts `huihua usage ...` and direct flags, composes the existing registry, and lazily imports provider entry modules so selected-provider startup loads neither the root composition nor unselected providers.
The installed package therefore exposes usage reporting immediately after `npm install huihua` without publishing or resolving a separate usage subpackage.
The former private `@huihua/usage` workspace package was unreleased; it is removed rather than kept as a compatibility package.
The main build emits the library, declarations, CLI entry and worker in one pass, and the package `files` list already ships `dist`.
Alternatives were keeping a separate workspace subpackage (rejected by the direct-install requirement), retaining runtime TypeScript stripping (adds startup cost without a separate package), adding a second compiler, or eagerly importing the all-provider root from every CLI invocation (loses selective startup).
Architecture checks enforce the package `bin`, `check:cli`/`bench:usage` scripts, tsdown entries, lazy provider loader inventory matching public provider exports, no eager root import and absence of a usage workspace package.
Subprocess regressions exercise the built executable; the benchmark hashes the emitted CLI and compares its full report to a previous source executable.
Benchmark generation/building remain outside complete-output timings, as with the prebuilt ccusage binary.

### Four usage optimization experiments

The session contract owns optional `consumeUsageFacts(consumer, options)` and compact `UsageFact`/`UsageFactConsumer` types.
Shared Ingestion routes the existing provider's Usage mapping to compact facts instead of constructing a canonical event plus frame; metadata/diagnostics retain their original order and EOF guarantees.
Only providers already supplying complete native usage context advertise it.
The Usage builder shares its existing arithmetic and confidence code across facts and canonical events; there is no additional provider projection.
Alternatives were removing provenance/diagnostics (changes trust), creating CLI parsers (duplicates ownership), or retaining unnecessary canonical envelopes (the measured profile shows allocation/ingestion work).
Existing default frames, optional consumeUsage, agent-session/v1 and report JSON remain compatible; this is an additive optional capability.

The ReadOptions contract and shared JSONL framer own optional `batchDecode` (JSONL only).
The experiment decodes at most 256 KiB of complete lines already in the current acquired chunk, then parses each original physical row with the existing JSON.parse.
Spanning lines and invalid UTF-8 batches use the original per-line decoder; per-line BOM behavior, original text/bytes, blank positions and byte limits remain unchanged.
There is no additional source read ahead, row array, parser, dependency or unbounded materialization.
Alternatives were larger whole-file buffers (memory/provisional-prefix costs), a new codec (the evaluated selective library was slower), or keeping per-row TextDecoder calls.
Decode selection changes only acquisition work, not native values, error positions, delivery, cancellation or evidence semantics.
This measured prototype remains explicitly opt-in (`batchDecode: true`), including in the private benchmark runner; the CLI does not enable it automatically because most measured cases regress.

Optional `UsageFactOptions.acceptTimestamp` is a synchronous consumer-owned predicate over the same native normalized timestamp.
It runs after framing/JSON/identity validation and tool tracking, before usage context/event-envelope construction; rejected usage still contributes to parser sequence bookkeeping and all source diagnostics remain active.
The Usage builder owns date/timezone/DST rules and accounts excluded undated observations; it reuses the accepted date when consuming the fact.
Alternatives were filtering on source mtime/session start (unsafe across dates), moving calendar policy into providers (wrong owner), or repeated date parsing after acceptance.
The predicate cannot skip native validation or source EOF and introduces no inferred time/model or serialization changes.
The Usage runner automatically chooses compact facts plus this predicate only when explicit `since` and `until` name the same calendar day.
An unbounded or multi-day report keeps evidence-free canonical consumption: compact envelopes alone did not show consistent gains across the tested fixture workloads.
This conservative query-shape decision belongs to the consumer, not to provider discovery or native parsing; it is not a general speed guarantee.

The built-in Usage CLI runner owns a bounded scheduling experiment (one, two or four files).
It opens references in scan order, groups incremental handles only, serializes buffered handles, and awaits every started read before returning or throwing.
Sibling reads are aborted on failure and no partial final JSON is printed.
The builder's per-session state and sorted final output retain deterministic sums, cross-source duplicate diagnostics and provenance despite interleaved delivery.
Alternatives in that experiment were unbounded Promise.all (memory/file-descriptor costs), workers/native execution (then outside scope), or parallel buffered snapshots (retains multiple large native objects).
Concurrency remains serial by default because small-file gains are inconsistent and worker memory costs are substantial.
Two/four-file controls and batch decoding remain explicit, tested benchmark prototypes rather than user flags; all four candidates are reproducible through the same maintained harness.
The maintained harness compares complete reports, first-result latency and process peak memory; generation/building remain outside output timings.
These tuning options belong to the private benchmark runner, not new user-facing CLI flags; production defaults depend on full-output measurements.
Executable policy, installed types, fixture/report equivalence, decoder boundaries, callback cleanup and concurrency/failure regressions enforce each owner and compatibility boundary.

### Demand-driven metadata and CPU worker experiment

Shared JSONL ingestion owns passing existing FrameSelection metadata keys as the fourth argument to the existing adapter metadata function.
The third argument retains the fileBacked acquisition context used by Kimi; async discovery roots and certified provider discovery remain intact.
Claude and Codex own honoring that optional internal argument inside their current mapper; native ID extraction always runs for identity validation, regardless of requested delivery keys.
Workspace/title/createdAt/metadata extraction and shared updatedAt patch construction can be omitted before allocation when they are not requested.
The other adapters keep their current mapper and ignore the optional argument; default discovery/full streams and every serialized core field remain unchanged.
The existing public metadata selector is sufficient: no new public API, parser or dependency is introduced.
Alternatives were filtering only after allocation (current measured overhead), skipping identity checks (changes trust), or creating another metadata parser (duplicates provider ownership).
Default selection equivalence, foreign identities, late lineage, full snapshots and immutable goldens remain compatibility checks.
The internal ingestion cursor keeps provider identity and returns the original default RawRecord handle so Cursor persisted graph edges can associate previously ingested evidence without copying rows.
Evidence-free selections omit type/text/bytes and record-frame construction; default record evidence and graph associations remain unchanged.

The explicitly requested CPU-parallel experiment belongs only to the built-in Usage CLI, not Huihua's provider runtime.
Node worker_threads runs the same emitted TypeScript consumer and public provider contracts in bounded two/four worker partitions; there is no sidecar, native core, network ingestion or provider-owned scheduler.
Each reference is read sequentially to EOF inside one worker; workers return private compact accumulator partitions rather than records/events or source bytes.
The public UsageLedger owns exporting/importing these partitions, including sticky overflow state, partial flags, diagnostics, token groups, cost accumulators and identity-to-session associations.
All totals and report serialization use its arithmetic; parent merges partitions in original reference order and restores cross-partition duplicate diagnostics without deleting observations.
The usage-partition/v2 structured-clone transport used by CLI workers is not a report or storage format and never invents provider facts.
Workers use selected provider entry modules; unselected providers stay outside their runtime module graph.
Errors cancel siblings, await worker exits, and print no partial report; buffered providers stay on the serial consumer path.
Alternatives were Promise-only concurrency (does not parallelize CPU), transferring every usage event (clone/queue overhead), merging finalized numeric reports (loses overflow and cross-source identity evidence), or adding native/foreign execution (outside constraints).
Worker startup and per-isolate memory must be included in full-output and process-wide RSS measurements; one file and buffered fallback remain serial.
Repeated identical source selectors also fall back to serial reads so native repeated acquisitions are counted rather than discarded or rejected by partition merging.
Private worker-count controls stay off by default until an identical-report benchmark establishes a useful workload and memory tradeoff.
A repeated large-file comparison supports an explicit CLI --workers 1|2|4 option, owned by Usage argument parsing and scheduling; the default remains one because worker RSS and small-file startup costs are substantial.
The alternative of automatic file-count/size thresholds would extrapolate beyond the available fixture measurements.
This additive command option changes execution only, not discovery facts, token arithmetic, report filters/schema, public Huihua APIs or dependencies; private benchmark overrides still isolate each mode.
Usage argument parsing also accepts one leading -- forwarded literally by pinned pnpm 12; a focused regression reproduces the old error before the fix and verifies the compiled executable.
This affects runner argument transport only and introduces no report/schema/provider change.
Executable architecture checks enforce public imports, emitted worker entry, bounded counts, compact partitions and sibling cleanup; fixture and adversarial partition regressions enforce trust and overflow semantics.
The CLI build has a separate worker entry and may share emitted chunks; its main-thread entry guard recognizes the actual cli.js path without launching another CLI inside a worker.
Comparisons use the emitted consumer and a preserved baseline where available.
Measurements use fixture-derived inputs and include worker isolates in process peak memory.
The actual emitted CLI accepts bounded --workers 2/4 options; single-file input remains serial.

SessionRegistry.parse(provider, input, options) separates acquisition from discovery.
FileInput supplies a path, optional format (JSONL by default), id and locator; the registry dispatches directly to the existing read SPI.
A caller id is also the default locator.id; an explicit locator can retain provider-specific selectors.
There is no provider identity switch, scan fallback, directory discovery or header pre-read.
SQLite inputs need selectors because a database is not a single transcript; historical filesystem sessions still read their associated message/part layout.

JsonlInput supplies uncompressed UTF-8 text, bytes or an asynchronous byte iterable and an optional provenance label.
The optional provider.parse capability returns an acquired snapshot; provider.stream returns acquired SessionFrame values.
The registry dispatches each capability independently through the [public SPI](../src/contracts/provider.ts), with no provider identity switch or snapshot fallback for stream.
Adapters without the requested capability fail UnsupportedSchema; registry.stream reports capability/lookup and pre-aborted signal errors synchronously, before returning an iterable.
All JSONL adapters share one bounded line framer and native-to-event pipeline for file and memory ingestion.
Incomplete JSON, invalid UTF-8, unknown records, limits and tool diagnostics retain the same behavior.
Caller-owned chunks are copied before requesting another chunk, allowing producers to reuse buffers.
Text encoding uses bounded chunks without splitting surrogate pairs.
Ill-formed UTF-16 input strings fail instead of silently replacing evidence; escaped JSON surrogate lexemes remain valid.
No temporary files or filesystem access are used for supplied JSONL.

An explicit id is authoritative; otherwise the first observed native identity is selected and later mismatches are diagnosed without removing evidence.
A source label is not a workspace fact or file path to read.
Changing acquisition can change provenance and fallback identities, but does not change event mapping.
The serialized schema remains agent-session/v1.
parse returns a snapshot; byte iterables are consumed once, and events/raw evidence accumulate in the result.
stream returns a lazy sequence of record/event/diagnostic/metadata frames without collecting a Session.
The shared JSONL adapter owns acquired-input identity, encoding and single-consumer enforcement; both capabilities use its acquisition helper and ingestLines mapping, while openFrom owns snapshot collection.
ingestLines owns cancellation at frame yields and EOF, so acquisition does not forward every frame through another async generator.
Acquired byte iterables go directly to the existing framer; only text and byte arrays need encoding/chunk adaptation.
The companion-file prelude uses a source wrapper only for file adapters with metadataFiles; ordinary JSONL lines retain their native position and use the reference's provenance path directly.
No input iterator is opened or advanced until the consumer requests a frame.
Frame delivery follows consumer backpressure without prefetching another source chunk; one input chunk or native record may contain multiple frames.
Parser state and outstanding tool diagnostics can still grow, so incremental output does not promise a fixed memory ceiling.

Each acquired sequence accepts one consumer, including for text and byte-array inputs.
Obtaining its iterator claims the sequence; a second iterator request throws TypeError while active, after completion, after early return or after failure.
To replay, call stream again with text/bytes or a fresh iterable.
Reusing an exhausted producer across separate calls cannot reconstruct its input.
This lifecycle differs from file-backed OpenSession, whose methods open a fresh source for each replay.
Early return, consumer failure and parser errors close the acquired producer through iterator return.
Producer failures propagate unchanged; producers own cleanup when their next() fails.
Cancellation is checked between acquired frames and chunks, including before successful completion; an external producer waiting on its own I/O must also handle the caller's signal.
Previously emitted prefixes remain provisional until successful EOF; early return intentionally skips unread suffix validation and end-of-input diagnostics.
read/open still accept caller-constructed SessionRef values without discovery, including custom providers that implement only the minimal SPI.

An additive stream capability preserves existing parse, read, open, third-party SPI and agent-session/v1 semantics.
Overloading OpenSession for acquired iterables would weaken its replay contract; returning a snapshot-backed stream would retain the full-session accumulation this capability avoids.
A separate parser, downstream internal imports or temporary files would duplicate mapping or mix acquisition with filesystem access.
The existing framer, ingestion pipeline and Node APIs suffice; no dependency or provider-format change is required.
Network acquisition, uploads and batch persistence remain caller responsibilities; this capability does not certify a separate Worker runtime.
[Acquisition tests](../tests/parse.test.ts) enforce frame equivalence using the existing fixture manifest, backpressure, evidence, lifecycle and capability dispatch.
The [installed-package checks](../tools/package.ts) enforce runtime access and emitted declaration types for both the registry and provider subpaths.
The [stream performance experiment](performance.md) compares each removed forwarding layer with the retained lifecycle protections and records reproducible benchmark commands and raw measurements.

## Portable platform seams

[src/shared/platform](../src/shared/platform) owns the only platform boundary in the package.
Eight internal specifiers (`#brotli`, `#bytes`, `#crypto`, `#env`, `#fs`, `#os`, `#path`, `#zstd`) are
declared once in package.json#imports and resolved per condition.
Node arms delegate to the builtins this package uses (including native `node:zlib` Brotli and
Zstandard decompression when supported); browser arms implement the same shapes
over Blob, a POSIX path subset, a maintained Buffer implementation, a synthetic home, an empty
environment, @noble/hashes SHA-256 and `fzstd` fallback.
Providers, mapping, decoding and projections import the seam rather than a builtin, so one parser
graph runs on both platforms without a platform branch in discovery, failure boundaries or schema.
[tools/policy.ts](../tools/policy.ts) enforces arm pairing, forbids builtins inside browser arms and
the browser layer, restricts browser-only dependencies to that arm, and keeps the portable layer
DOM-free so a worker can import it.

[src/browser](../src/browser) is the portable entry surface.
It re-exports the builtin composition and adds mount helpers plus gesture adapters; it owns no
parser, no discovery policy and no UI.
A mount is a read-only virtual POSIX tree over handed-over Blobs: `home` mode places the tree under a
synthetic home so provider default roots resolve unchanged, while `files` mode passes explicit roots
for every registered provider.
Synthetic paths stay in evidence and `describe` maps them back to what the caller handed over.
[The portable guide](browser-portable.md) owns the API, gestures, limits and validation evidence.

Two alternatives were rejected.
Injecting a driver object through ScanOptions/ReadOptions would leave a node:fs fallback inside
providers, so a portable bundle would still contain builtins unless every consumer configured
externals.
A second browser parser would duplicate twenty providers and let the fixture corpus drift from the
portable behaviour.
Buffer stays behind a seam instead of a Uint8Array migration because the JSONL framing hot path is
shared and the rewrite would need benchmarks this change does not authorize.
The maintained `buffer` implementation is inlined into the portable bundle and installed as the host
global only when the host has none, because XXH64 allocates its scratch buffer through that global.
The Node build keeps resolving every seam to its original builtin, which the unchanged v1 goldens
verify.

## Provider coverage and format ownership

Each `src/providers/<id>/RESEARCH.md` owns its native format evidence and limitations.
The composition root registers providers; each provider also has an independent package subpath.
The public schema remains agent-session/v1 and existing provider mappings remain compatible.
New provider IDs and source formats are additive; consumers should continue accepting custom provider IDs and unknown events.

| Provider    | Source and discovery                                                                                  | Mapping boundary                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| claude      | Combined CLAUDE_CONFIG_DIRS/CLAUDE_CONFIG_DIR, conventional/XDG and .claude* projects; Desktop/Cowork | Native Claude JSONL; no inference of workspace or lineage from directory names                                       |
| cursor      | IDE global/workspace state.vscdb; .cursor/projects agent-transcripts; .cursor/chats and acp-sessions  | IDE rows and confirmed persisted text graph; private steps and unreferenced blobs remain evidence                    |
| oar         | Explicit voyage/3 or RawEvent JSONL; no default directory                                             | Recorded OAR projections for any harness; complete wrappers/native payloads retained                                 |
| acp         | Explicit JSON-RPC or bare SessionNotification JSONL; no default directory                             | Stable v1/v2 updates; no universal ACP export archive or live connection                                             |
| kimi        | KIMI_CODE_HOME/sessions or ~/.kimi-code/sessions; each agents/*/wire.jsonl                            | Confirmed flat durable wire records and companion state.json; no Python kimi-cli or ZIP decoder                      |
| grok        | GROK_HOME/sessions or ~/.grok/sessions; updates.jsonl or chat_history.jsonl                           | ACP journal or explicit chat-history facts, summary and native subagent metadata; unknown extensions preserved       |
| antigravity | AGY_CONVERSATIONS_DIR or ~/.gemini/antigravity-cli/conversations; CLI/IDE brain directories           | Observed CLI SQLite steps, brain transcript JSONL and bounded Markdown artifacts; private schema coverage is partial |
| morph       | MISTER_MORPH_FILE_STATE_DIR or ~/.morph; stats/topics_projection.json and journal/events.*.jsonl      | Current topic/task journal; repeated snapshots retained; custom config paths use explicit roots                      |
| copilot     | ~/.copilot/session-state; flat JSONL and events.jsonl                                                 | Native messages, mirrored tool requests/execution and usage; no quota accounting                                     |
| hermes      | HERMES_HOME or ~/.hermes; state.db and historical sessions                                            | All selected SQLite rows, JSON snapshots and JSONL captures/exports; no routing/index ingestion                      |
| openclaw    | OPENCLAW_STATE_DIR/agents or ~/.openclaw/agents and legacy ~/.clawdbot/agents                         | Selected session_windows/transcript_events, Zstandard payloads and legacy JSONL; no cold restoration                 |
| qwen        | Existing QWEN_HOME/projects or ~/.qwen/projects; certified chats[/archive] JSONL                      | Native Google parts, usage and system subtypes; telemetry excluded, malformed data never repaired                    |
| devin       | Absolute XDG_DATA_HOME or ~/.local/share; devin/cli/sessions.db                                       | All selected message nodes; native chain order and branch markers; no inferred usage                                 |
| fx          | ~/.fx/sessions; v2/*/log.jsonl, session.json with events.jsonl or checkpoint.json                     | Metadata-4/conversation-1–3 frames; legacy manifest-3/checkpoint-1 snapshots retain their partial-tail diagnostic    |
| cline       | CLINE_DATA_DIR/sessions or ~/.cline/data/sessions; <id>.json and adjacent <id>.messages.json          | Version-1 CLI/Desktop messages, metrics and surface; external paths never followed                                   |
| deepseek    | DSH_HOME/sessions or ~/.dsh/sessions; session[.vN].jsonl[.zstd]                                       | Highest immutable generation, known v0–v4 facts; no migration or surface replay                                      |
| droid       | ~/.factory/sessions and ~/.factory/projects; JSONL                                                    | Legacy stored messages and stream-json captures; no current private-store certification                              |
| sorbet      | ~/.sorbet/units.sqlite and ~/.sorbet/units; unit.jsonl and unit.jsonl.sealed (Brotli)                 | Unit/session catalog, v2/v1 records, Pi-style facts; offloaded envelopes and ref batches stay raw with diagnostics   |

Together with Claude, Codex, Cursor and Pi, these cover readable native formats for OAR's current harness inventory, including community Morph.
Coverage is defined by the table and adjacent research, not by harness name alone.
OpenCode remains independently supported.
OAR recordings carry their runtime name in metadata; it never replaces source provider=oar or dispatches to another provider.
The recording reader works for future/custom runtime names when the recorded event vocabulary is known.

ACP does not impose a storage format.
Its provider accepts recorded protocol objects, not arbitrary exports from every ACP client.
One ACP capture represents one native session.
Its first identity wins; foreign session records stay unknown with diagnostics and are excluded from the selected conversation.
An explicit caller id labels the result and does not select an unrelated session from a multiplexed log.
Chunks, complete-message upserts, outbound prompts and echoes remain separate observations.
Partial tool updates never acquire fields from earlier updates; native update objects retain patch/null semantics.
v1 tool_call titles are explicit display labels, marked tool_name_origin, and v2 programmatic names are used where supplied.
Only explicit completed/failed statuses become tool results.
ACP diff operations are normalized only from native structured facts; copy/move provenance remains in event metadata.

OAR records preserve sessionId, agentPath, spanId, seq and receivedAt in normalized event metadata.
Canonical sequence is physical read order; OAR observation time is distinct from any timestamp inside its native payload.
Tool diagnostics use an optional native tool_scope to keep same-ID calls from different agents separate; this does not establish a call/result relationship API.
Unknown event vocabulary and empty frame projections stay unknown evidence.
A voyage header without an end marker receives a truncation diagnostic on complete consumption.
Early return does not inspect an unread suffix.
RawEvent-only captures have a labeled source identity when no authoritative voyage header exists.

Claude Desktop/subagents, Kimi and Grok may supply adjacent metadata files through the shared JSONL adapter's metadataFiles hook.
The hook may resolve paths asynchronously; the adapter remains the sole owner of native layout and associations.
Scan reads bounded metadata prefixes; open reads each complete companion within maxRecordBytes, preserves its native value/text and actual path, then reads the wire.
The companion is a metadata prelude, not an invented historical event in the transcript's chronology.
Missing companions do not fabricate workspace or identity; malformed companions remain unknown evidence.
Supplied JSONL never opens companion files, even when its provenance label looks like a real local path.
Claude owns resolving sidechain records with native agentId and isSidechain into a child id and parentSessionId from the recorded sessionId.
An explicit parentSessionId preserves the existing independently named session convention.
The original IDs remain in provider metadata and event envelopes; no filename supplies an identity or parent.
The existing session fields suffice, so there is no new relationship primitive, public contract or shared provider routing.
Claude's exact subagent companion is retained under metadata.subagent and as System evidence through the same bounded prelude.
Missing companions do not remove transcript-native lineage, and direct acquired JSONL resolves it without filesystem access.
The alternative of merging child files into the parent would hide separately persisted streams; identity/lineage regressions verify discovery, direct reads and selected usage with unchanged legacy goldens.
Kimi agent files remain separate refs; no timestamp sort invents a global order among independent streams.
ID-less state metadata supplies title, workspace and timestamps independently of source identity.
Loop content/tool facts are normalized directly; step.end and agent.message.appended remain system evidence to avoid adding mirrored usage or conversation projections.
Grok directory discovery prefers updates.jsonl when present and otherwise accepts chat_history.jsonl; an exact history file root overrides that preference.
The Grok metadata hook searches sibling subagent sidecars only when a recognized native transcript has an existing adjacent summary.json.
Portable imports without that native pair acquire only adjacent metadata; their parent directory is not searched as a session collection.
The shared bounded reader retains ownership of companion evidence and reports denied summaries at their actual source paths.
Only recorded sidecar parent IDs establish lineage; directory ancestry and summary models never supply historical facts.
Antigravity CLI JSONL uses the same framer and mapper lifecycle.
Native truncation fields produce diagnostics without synthesized tool identities.
The additive antigravity_markdown source format identifies one complete bounded artifact, retained as raw text and system evidence; prose, links and filesystem timestamps do not become conversation or workspace facts.

Morph's `morph_journal` source is a state directory with locator.id selecting a topic.
Scan uses bounded topics_projection.json; a larger projection fails the supplied limit instead of scanning the complete journal.
Open streams zero-padded segments in filename order and physical lines in order, preserving complete selected records.
Foreign explicitly attributed topics are outside the selector; unscoped records remain unknown without invented attribution.
The projection is retained as metadata evidence, and current workspace files, runtime endpoints, credentials and config are never read to reconstruct history.
Direct acquired Morph JSONL represents the recorded capture, with topic attribution, rather than a topic selector.

JSON snapshot acquisition belongs to shared/json-store.ts; Cline, fx and historical Hermes own file selection and mapping.
The helper reuses readJson and Ingestion, retains each complete file as one raw record, and reports buffered mode.
Scan reads the discovery JSON file and provider-selected metadata companions within headerBytes; oversized snapshots fail explicitly rather than scanning their embedded transcript without a bound.
Optional companions retain their actual paths and missing companions supply no facts. fx selects display.json for explicit title metadata, while checkpoint preferences remain session evidence rather than response models.
Companion native identities must agree even when the caller labels the result with another ID.
Manifest paths never authorize following arbitrary embedded filesystem paths.
A streaming JSON parser is an alternative for larger snapshots, but these adapters need complete native-object evidence and the existing bounded reader fits the documented limit; no parallel JSON parser is introduced.

fx owns a version dispatch for schema-4 metadata plus its adjacent conversation log and the v2 manager journal.
The legacy route still uses the snapshot factory; the current route composes bounded readJson/jsonLines with Ingestion and openFrom, without widening the generic factory or adding a second framer.
Metadata and every physical event row retain separate native evidence, timestamps and sequence associations.
Current reads preserve unknown/future/malformed frames, repeated IDs, interruption text and tool result previews/references, without fetching artifacts or reconstructing runtime state.
Missing logs fail; unsupported metadata versions fail; optional display metadata remains separate.
The snapshot/conversation handle conservatively reports buffered mode because the legacy route requires complete checkpoints.
V2 log.jsonl uses the existing jsonlProvider with incremental reads and bounded first-record discovery.
The manager index and blobs are not followed; lifecycle/snapshot/compaction rows stay system evidence.
Raw journal acquisition preserves uncommitted rows and does not certify CRC integrity or reconstruct committed state.
This changes only fx format support, not the public SPI, agent-session/v1 or dependencies.
The owning RESEARCH.md pins the upstream writer and real CLI capture; provider-imports regressions and tools/policy.ts enforce the acquisition and legacy-compatibility boundary.

Selected row-store acquisition belongs to shared/sqlite-store.ts; Hermes, Devin and OpenClaw own native tables, metadata, ordering and message mapping.
The helper validates required columns, requires locator.id, preserves the selected metadata row and buffers selected transcript rows.
It reuses SqliteReader's read-only WAL, source-change and row-limit checks.
Provider callbacks check cancellation during normalization; unknown embedded JSON remains associated with the complete original SQL row.
Hermes retains inactive/compacted rows in ID order.
Devin emits the native main chain in root-to-tip order followed by remaining nodes in database row order; node_id, parent_node_id and on_main_chain retain branch evidence.
Missing parents, cycles and repeated node IDs invalidate confident membership without discarding nodes.
The existing tool_scope diagnostic key follows native branch roots so an abandoned-branch result cannot satisfy a main-chain call with the same ID; it does not expose a call/result relationship API.
OpenClaw selects session_windows.session_id and orders transcript_events by seq; compressed payloads reuse zstdChunks and verify declared byte length.
Cold archives and live restoration are outside that source selector.

Shared chatMessageEvents extends the existing messageEvents mapping for persisted OpenAI/Pi-style messages, native reasoning, tool results and usage.
Provider adapters retain responsibility for field aliases, timestamps and provenance.
The alternative of importing another provider's mapper would couple format owners; duplicating block mapping would create competing projections.
All additions use agent-session/v1 with additive provider IDs, source-format strings, subpath exports and opaque provider metadata; existing snapshots stay compatible; the scan SPI migration is defined above.
The format union, provider fixture manifest, source-import policy and installed-subpath smoke test enforce these additions.

## Dependency and ingestion decisions

Shared pathMatcher uses [picomatch](https://github.com/micromatch/picomatch) 4.0.7 for fixed,
provider-owned directory layout globs.
Qwen, Claude Desktop and Cursor reuse this matcher;
Node path.relative owns root containment and native separators are normalized only for matching.
Hidden directories remain eligible, caller roots are literal paths rather than glob patterns,
and paths outside an asserted root are rejected.
Native source paths and public APIs stay unchanged.
Picomatch is pure JavaScript, MIT licensed, with no runtime dependencies or install scripts;
its types are development-only and tsdown keeps the runtime package external.
[Executable policy](../tools/policy.ts) reviews both dependencies.
Handwritten glob or separator logic duplicates general infrastructure.
Node path.matchesGlob is
experimental on the minimum Node 22.18 runtime; a filesystem glob walker would replace our existing
source failure, ordering and symlink contracts unnecessarily.
Pathe's cross-platform normalization
would reinterpret legal POSIX backslashes.
Env-paths allocates an application's own conventional
directories: its Config/Preferences layouts and default nodejs suffix do not describe native Agent stores,
and its captured home directory cannot preserve per-call homeDir isolation.
Providers therefore retain ownership of native system directory names and environment precedence;
Node homedir/path/fs already supply the required filesystem behavior.
Focused tests enforce hidden/literal roots, exact layouts, containment and POSIX backslashes.

Cursor's provider-owned [persisted store reader](../src/providers/cursor/persisted.ts) reuses SqliteReader,
Ingestion and the installed @bufbuild/protobuf wire reader.
Node crypto owns SHA-256 content-address validation;
Node realpath owns static symlink/ancestor checks for ACP stores and sidecars.
[Executable policy](../tools/policy.ts) permits those read-only platform APIs, with no new dependency.
Scanning validates bounded native metadata and the root blob, without parsing conversation turns.
Reading buffers the blob table, walks confirmed graph edges in recorded order, and retains every native row,
including unknown private variants and unreferenced history.
Repeated graph edges emit repeated events;
Ingestion.record returns its evidence handle and associate selects that existing handle rather than copying a row.
Synthetic SQL/graph fixtures and repeated-reference assertions enforce the evidence contract.
Missing referenced nodes, invalid content addresses and malformed known graph fields fail explicitly.
ACP schemaVersion 1 sidecars supply cwd; a UUID directory must match native agentId.
Symlink descendants are excluded by the walker and static ACP pathname checks also reject symlink roots/sidecars.
These checks are not descriptor-bound protection against adversarial path replacement; reads retain the existing
A mid-read database/journal change is delivered as a PartialParse diagnostic naming the changed file; the frozen open-time WAL overlay excludes appended frames from that check.
Scans and direct reader closes still fail explicitly; no atomic snapshot is claimed.
User stores are never copied or written.
Chat and ACP are additive cursor_sqlite locator.storage values; modern and legacy IDE locators retain their behavior.
Cursor acquisition does not dispatch Grok, Kimi or Antigravity evidence through its mapper.

Provider mapping belongs to the adapter and shared format helpers; a runtime library or live protocol client is an alternative acquisition layer outside this package's local read-only scope.
No OAR, ACP SDK or harness runtime dependency is installed.
All existing JSONL providers retain the shared bounded line framer and ingestion pipeline.
Per-stream parser factories add capture-local validation state and reset on every replay; they do not cache or merge transcript history.
The bounded OpenCode JSON-file reader is reused as shared/json-file.ts for metadata, rather than creating a parallel parser.
Its private byte reader owns limit, cancellation and descriptor closure for both readJson and internal readText; readText validates UTF-8 and preserves invalid bytes without parsing Markdown.
These companion and artifact hooks are internal extensions; third-party provider SPI requirements are unchanged.
A streaming JSON/Markdown framework is unnecessary for complete bounded artifact evidence; parsing prose into transcript events would add unsupported semantics.
For SQL comments, a maintained general parser such as node-sql-parser (pure JS, Apache-2.0, SQLite AST support) was considered.
An AST would not replace this reader's SQLite physical record/default-value decoding, and integrating another schema interpretation would add a second grammar owner.
Extending the existing narrow quote-aware lexer for comment whitespace and unquoted syntax meets the required persisted-DDL behavior without another parser framework or dependency.
Unsupported schema families continue to fail explicitly; this is not a general SQL execution parser.

`@bufbuild/protobuf@2.16.0` supplies Antigravity's standard BinaryReader through its public /wire entrypoint.
It is pure JavaScript, has no runtime transitive dependencies or install lifecycle scripts, and uses Apache-2.0 plus BSD-3-Clause licenses.
The package's codec supports Node 22 without a native core, WASM, protoc or sidecar.
Provider-specific field selection is a partial observed schema mapping, not another wire parser: the library validates tags/lengths and skips unknown fields, while Huihua retains the original binary SQL columns.
A generated schema decoder would be preferable if an authoritative schema were available; none was confirmed.
A handwritten varint codec duplicates general infrastructure; protobufjs adds a larger dependency graph; live ACP replay executes a runtime and changes acquisition semantics.
The dependency and licenses are explicitly allowed by tools/policy.ts and imported externally by tsdown.

fixtures/provider-cases.json adds synthetic source fixtures with TypeScript snapshots, using the existing oracle and golden-update harness.
It does not create pretend historical compatibility baselines: fixtures/cases.json and its static v1 goldens remain immutable.
New provider exports, shared layer directions, source preservation, format/selector rejection, framing, cancellation and the installed package are executable checks.
The independent artifacts in fixtures/compatibility have pinned provenance, licenses and hash checks; tests/provider-imports.test.ts checks native facts through public provider contracts.
Those tests exercise all nine added providers, including plain/checksummed DeepSeek v0–v4, without requiring a sibling checkout or network access.
This establishes the tested mappings, not parity with another application's rendering, migration, branch selection or runtime behavior.
Provider completeness still requires review and real authorized historical samples.

## Projections and review boundaries

eventsOf(session, ...types) selects one or more canonical event types and narrows the readonly result array to their union.
Calling it without an event type fails TypeError, including from JavaScript.
The result follows input order, independently of selector order; repeated selector types do not duplicate events.
Original event objects, repeated native IDs and evidence associations remain intact.

conversationOf selects user_message and assistant_message; toolCallsOf and toolResultsOf select calls and results separately.
fileChangesOf selects file_change, and subagentsOf selects subagent lifecycle events.
These convenience functions use eventsOf and do not require a registered provider or read private provider structures.
Empty results establish only the absence of matching normalized events, not format support or mapping completeness.
Further conditions use ordinary array filtering.
millisOf(timestamp) converts a native Timestamp to Unix epoch milliseconds; absent or unparseable input stays absent rather than guessing units.

Selection does not merge split message blocks, strip wrappers, deduplicate mirrored records, match calls to results or construct agent trees.
Relationship extraction belongs to the provider that understands the native format; future relationship queries must use public facts with evidence and preserve missing or ambiguous targets.
No relationship store or query framework is part of this API.
`sessionMetricsOf` and `createSessionMetrics` count explicit events, tool names, explicit assistant model strings and earliest/latest parseable timestamps without pairing calls or inferring active time; `UsageLedger` and `createUsageSummary` project provider-backed usage and optional caller-priced costs as described above.
ACP and Grok emit file_change only for explicit ACP diffs.
Checkpoints in other formats remain evidence rather than inferred historical diffs.

## Local usage report

### Usage startup and allocation decision

Owner of `huihua/registry` is the existing provider-independent `src/registry.ts`.
This additive package entrypoint exports the same `SessionRegistry` and `createSessionRegistry` as the root, without composing builtins.
Owner of selected-provider loading is the Usage CLI: explicit `--provider` values load only their existing public provider subpaths and compose the existing registry.
Without a provider filter the CLI uses the root's complete builtin registry.
The consumer's loader list mirrors published provider exports, contains no parsers or discovery roots, and is checked against that export inventory.
Alternatives were retaining eager root imports (a measured avoidable startup cost) or making the global registry lazy (a broader API/lifecycle change).
Root exports, provider SPI, native parsing, ordering, diagnostic behavior and serialized report fields remain compatible.
Installed-package checks verify entrypoint identity and types; subprocess module-graph checks reject unselected providers and compare reports with the complete registry.

The Usage builder owns allocation reduction: UTC uses its existing ISO-day rule without constructing an unused Intl formatter, reuses the current UTC day/group, and allocates embedded model lookup only for Cline records that need it.
Missing counters still use null, identity checks retain duplicates, and non-UTC dates retain Intl's timezone/DST behavior.
Alternatives were changing the parser or bypassing metadata/diagnostic work, which the profile does not justify and which would weaken evidence checks.
These changes introduce no dependency, provider mapping, public contract or report-schema change.
The benchmark can run a caller-supplied previous CLI against the identical temporary inputs; every complete Huihua JSON output must match before before/after timings are accepted.
The optional baseline layout preserves the consumer package.json, adjacent CLI/report/options sources and its own `../node_modules/huihua` installed package; consumer/core package, source and built-file hashes are recorded.

### Daily totals and model attribution decision

`src/observe/usage.ts` owns the public daily/model/session projection, its provider-specific token arithmetic and confidence labels; `src/cli/report.ts` wraps it with `huihua-usage/v2` schema, filters, semantics, labels and formatting.
The CLI consumes public evidence-free usage context when supported, otherwise native record and usage frames; the fallback keeps only the current record of the active session for same-record model attribution.
It never reads source bytes independently or decodes a second copy of a provider format.
The private builder's `end(ref)` releases record/model/branch scratch state after each completed source while keeping compact totals and identity diagnostics; a buffered JSON snapshot must not remain retained across completed sources.
The CLI, fixture helper and benchmark workers use this boundary, and `finish()` also releases remaining scratch state.
A lifecycle regression checks that ended record facts cannot attribute subsequent recordless usage; `tools/policy.ts` requires the CLI's release call.
No public Huihua contract or report field changes are needed for this lifecycle fix.
Buffered sources may also supply a same-record assistant model or OpenCode `message_metadata` fact through their existing public events.
Models absent from those facts use an explicit null/unknown bucket, never a session-wide last-model guess.
The selective fallback includes records for attribution and omits unselected message content conversion; Claude/Codex consumeUsage instead supplies provider-owned context without native records.

The report sums validated nonnegative safe-integer token counters into inclusive local-calendar daily rows, model breakdowns and session totals.
Null means a component is unavailable; numeric partial totals sum only known components and are labeled partial.
Claude's cache counters are additional to input/output; Codex cached input and reasoning output are subsets and are never added twice.
Kimi native inputOther/output/inputCacheRead/inputCacheCreation are four additive generation components for both turn and session usageScope, including compaction; step.end mirrors are not added.
Other provider-specific equations and unsupported shapes are listed in `usage-report.md`.
Repeated evidence is not deleted: repeated response identities and fork/replay uncertainty invalidate completeness while preserving the reported native-record sum.
Cumulative checkpoints without safe per-request allocation are excluded from additive totals with diagnostics.

Alternatives were retaining the observation-only report (does not meet the requested daily report), applying ccusage's deduplication heuristics globally (would assert unsupported provider semantics), and adding model/billing fields to canonical provider events (changes serialized session semantics and goldens).
Public record associations plus existing normalized facts meet this report's attribution needs without a new parser, dependency or core schema field.
The CLI's JSON intentionally uses daily/model v2; Huihua's provider SPI, `agent-session/v1`, public selection API and static compatibility goldens are unchanged. `tools/policy.ts` checks the report schema and public-only/no-source-I/O boundary; fixture-backed report and subprocess tests enforce arithmetic, attribution, partial/unavailable values and full-stream equivalence.

`tools/bench-usage.ts` is owned by Usage validation.
It generates temporary fixture-derived inputs, runs public-contract full/selected workers, the actual CLI and a caller-supplied ccusage binary, and verifies identical daily/model counters before retaining timings.
It records complete-output/first-byte time, sampled child peak RSS, versions, input/source hashes and repetitions.
The alternative of untracked JavaScript experiments cannot reproduce the final daily-report comparison.
The maintained harness is TypeScript, uses Node APIs and existing dependencies only, and is not run by ordinary `pnpm check`; its package command and public Huihua imports are checked by `tools/policy.ts`.
Its isolated HOME/config roots contain generated fixtures only; runtime source reading still belongs to Huihua.
No benchmark input or binary is added to the production package.

The built-in [`huihua usage` CLI](usage-report.md) ships in the main `huihua` package through its `bin` entries instead of a separate workspace package.
It destructures the public `sessions.scan()` result and rejects any discovery failures before opening sources or emitting a report; otherwise a damaged or denied store could silently disappear from totals.
The alternative is a new report-level scan-failure schema with explicit incomplete coverage, which is deferred; existing successful report serialization is unchanged.
The CLI owns this strict failure policy, and executable checks plus a mixed readable/corrupt-store subprocess regression enforce it.
It discovers through `sessions.scan()` and prefers optional `sessions.open(ref).consumeUsage()`, then consume/select/full-stream fallbacks, aggregating daily/model token totals and diagnostics without retaining event arrays or collecting a complete Session.
Provider-specific storage and mapping remain owned by `src/providers/<id>`; the public observe usage ledger owns consumer arithmetic over public facts with no second parser, source I/O or provider discovery.

The CLI owns report filters, schema, semantics labels, rendering, worker policy and failure policy; the public ledger owns provider-specific token arithmetic, model attribution and optional caller-priced estimates.
Native usage semantics remain provider-owned and evidence-backed in each `RESEARCH.md` and fixture.
The ledger sums supported native counters into daily/model/session token totals with explicit confidence and unknown buckets; it does not turn unsupported cumulative scopes into per-request work or costs into actual spend claims.
Repeated IDs, cumulative snapshots, replay and branches remain.
Undated usage does not inherit session timestamps.
The matrix and per-provider handling are specified in <usage-report.md>.

The report layer does not change provider SPI, `agent-session/v1`, native formats, runtime dependencies or serialized sessions; the additive registry export, selection keys and public ledger are specified above.
Owner is `src/observe/usage.ts` for public usage arithmetic, `src/cli` for CLI policy, labels, options and workers, and root `package.json` `bin` for distribution; alternatives were leaving the arithmetic private or adding billing semantics to the shared schema, both of which would weaken evidence ownership or duplicate provider rules.
Keeping a separate usage workspace package was rejected because installing `huihua` must expose the CLI directly. `tools/policy.ts` verifies the main-package bin entries, tsdown entries, lazy provider loader inventory, no eager root import, absence of a usage workspace package and public ledger reuse.
The web viewer remains the only private workspace package, so consumers continue to use the existing pinned pnpm graph.
`pnpm build` emits the library, declarations, CLI entry and worker; `pnpm check` builds before type-aware lint and strict typechecking, runs the CLI help smoke check against the built executable, and validates the installed tarball bin.

## Quality and release automation

[ci.yml](../.github/workflows/ci.yml) runs pnpm check on pushes, pull requests and a weekly schedule.
Its matrix checks the minimum Node 22.18.0 runtime on Linux and Node 24 on macOS; the weekly advisory job checks production dependencies.

[release.yml](../.github/workflows/release.yml) owns npm publishing from pushed v* tags in wibus-wee/huihua.
The tag must equal v followed by package.json.version before dependency installation or validation starts.
The workflow uses the pinned pnpm version, a frozen lockfile and the existing pnpm check pipeline, then packs the checked dist with pnpm without rebuilding.
The pack command retains pnpm's manifest cleanup and includes the MIT license; the installed-package check validates this same packing path.
Stable versions publish to latest; versions containing a prerelease suffix publish to next.
Update and commit package.json.version, then push its matching tag to release; an existing npm version cannot be overwritten.

The publishing job runs on a GitHub-hosted runner with contents: read and id-token: write.
Release actions are pinned to commits and release dependency caching is disabled.
An explicitly pinned npm CLI publishes the tarball with OIDC, using npm's documented trusted-publishing path rather than a stored NPM_TOKEN or another CLI's authentication behavior.
This changes release automation only; package exports and agent-session/v1 semantics are unchanged.
[npm's Trusted Publisher contract](https://docs.npmjs.com/trusted-publishers) owns authentication requirements and automatic provenance generation.

Configure the huihua package on npm with GitHub Actions, organization/user wibus-wee, repository huihua and workflow filename release.yml (filename only).
Leave Environment name blank because the publishing job has no GitHub environment.
If the form exposes allowed actions, enable direct npm publish.
The workflow must be pushed to GitHub before this binding can be used.
tools/policy.ts checks the workflow's trigger, repository, runner, permissions and empty environment binding alongside the existing architecture rules.
OIDC authentication and the actual upload can only be verified by a GitHub Actions release run.

Machine checks enforce import directions, sources/dependencies, type safety, fixture/golden
semantics and public package exports.
Review owns mapping completeness, fact-versus-inference,
private-schema compatibility, abstraction reuse and whether new API belongs in this data layer.

### Live producer compatibility infrastructure

[Producer compatibility](producer-compatibility.md) is owned by tools/producer-compat/claude.ts and its
separate workflow.
It executes an isolated external producer against a pinned loopback simulator,
then uses Huihua's public session entry points.
Runtime source, dependencies and agent-session/v1
are unchanged.
The alternative of generating native stores from an inferred schema was rejected
because it cannot detect producer writer drift. tools/policy.ts checks that this infrastructure stays
outside src and the runtime dependency graph.
The baseline is a reviewed observation of synthetic
native records, not a provider parsing rule or automatic golden update.

The test-only `tools/producer-compat/claude.ts` owns an independent disk inventory and assertions,
not a public acquisition path.
Node fs, TextDecoder and JSON.parse independently check native
row evidence; scenario-local semantic assertions verify the exercised Claude contract.
Reusing
Huihua's own framer/mapper would conceal common-mode omissions.
A generic second provider parser
was rejected.
This adds no dependency, runtime export, provider behavior or serialized schema.
Executable policy prevents importing production ingestion helpers into the oracle; mutation tests
verify that silent output loss fails even when the old shape summary is unchanged.
The Claude foreground Agent journey extends this same oracle to two actual child transcripts and
their exact sibling metadata files.
Native sidechain `agentId` supplies child identity, native `sessionId` supplies parent lineage, and
the parent's tool call/result independently corroborates the companion's spawn reference.
Companion bytes enter the same per-source evidence audit and a separate reviewed structural
baseline; no public primitive or production parser is added.
The manifest selects that baseline with the existing Claude CI lane.

The Kimi live lane uses the same simulator request/exchange helpers in
`tools/producer-compat/runtime.ts` and a small Kimi-specific writer oracle.
It tests the checkout through public session entry points and preserves independent
native evidence before asserting normalized replies.
The shared helper avoids duplicated protocol construction; no production layer imports it.
The alternative of treating unknown/raw preservation as a successful text-read verdict
is rejected: the live assertions require the supported assistant-message semantics.
Tools policy checks the Kimi oracle isolation and the workflow's non-optional failure status.

The Codex live lane is test-only and uses OpenAI Responses instead of Anthropic Messages.
Its source-row oracle owns no production parser and uses the existing native-field drift
collector and reviewed-baseline comparison.
Startup, acquisition, semantics and drift remain separate verdict stages.
The tools policy checks that the new lane remains isolated and cannot silently pass failures.

Daily compatibility reporting is CI-only orchestration in the tools layer.
`tools/producer-compat/report.ts` owns pure verdict/rendering/deduplication rules;
`tools/producer-compat/publish.ts` owns bounded GitHub issue communication.
The default-branch publisher consumes validated result JSON with no package installation
or artifact code execution, and write permissions never reach producer jobs.
Runtime dependencies, ingestion APIs and provider behavior are unchanged.
Workflow policy checks enforce failure visibility; the publisher validates result artifacts and preserves human-authored issue sections.

### Compatibility tooling layout

`tools/producer-compat/` owns this test-only integration suite.
Each provider scenario owns its
native oracle and CLI journey in one file; importing it does not launch a producer. `runtime.ts`
contains only shared simulator helpers, native shape comparison and drift assertions.
`baselines/` contains reviewed native baselines for every enabled producer. `report.ts` owns both job summaries
and the daily dashboard; `publish.ts` is the separate, permission-bounded GitHub writer.
This replaces flat per-helper modules and one-test-file-per-script, without changing the public
library or the serialized result format.
A single counterexample suite protects omissions and
wrong associations; actual CLI journeys provide the integration coverage.
Report layout is
reviewed from rendered Markdown rather than maintained through string-matching unit tests.
The daily dashboard presents attention items first, manifest-driven provider rows with pinned/latest columns,
visible coverage gaps and collapsible evidence.
No missing subcheck is inferred as passing.

The workflow owns a single provider-by-version-lane matrix job; package, pinned version,
binary and artifact identity are provider data rather than duplicated jobs.
A separate reporter depends on the entire matrix and remains the only writer.
Codex retains its narrow evidence allowlist and synthetic-job-only sandbox override.
The shared simulator lifecycle owns startup, readiness, logs and bounded shutdown;
provider config, model protocol, tool scenario and native assertions remain provider-owned.
It launches the pinned simulator's public API with automatic responses disabled on the producer
listener and retains the small existing loopback control interface.
Template synthesis uses a separate setup-only listener; it never supplies unplanned producer turns.
Each existing runner verifies its own ordered request plan and exhausted exchange queue.
The independent native oracles additionally require the produced user text, native model/usage
facts and source associations across the existing read surfaces.
This extends the current helpers and provider-specific assertions without a scenario framework,
production imports or new primitives.
This reuses the existing runtime module instead of adding a composite Action or plugin framework.

Native compatibility drift is typed test evidence in the existing runtime/report modules.
Every enabled lane compares independently observed native field paths and types, grouped by
native record kind, plus unknown/structured fallback growth and diagnostic counts.
SQLite observations include JSON decoded directly from native columns, so a changed payload
field cannot hide behind an unchanged TEXT column.
Binary columns are typed as bytes rather than expanded into position-dependent numeric keys.
Native observations precede Huihua normalization; unchanged raw preservation cannot establish
that a changed upstream field remains readable.
A native-shape assertion carries added/removed paths into progress and lane artifacts;
the trusted publisher validates these arrays before rendering or fingerprinting them.
This extends only CI artifacts, not agent-session/v1 or public runtime contracts.
Reviewed optional metadata preserves old/new producer compatibility without implying
that raw preservation resolves a potential canonical-semantic gap.

### All-provider acquisition and semantic-review evidence

The compatibility manifest now owns producer installation provenance, exact
required checks, supported journey, and explicit unavailable-provider reasons.
CI matrix and dashboard consume that inventory rather than duplicating provider
lists.
Its IDs must equal the public registry.
Shared live/recording runners use
isolated native producers; independent disk oracles use Node SQLite/JSON and zstd,
never production decoders.
Specialized Claude/Kimi/Codex assertions remain intact.

These test tools generate bounded primitive-review packets from native evidence,
current event contracts/mappings and canonical output (or explicit read failure).
They do not add an LLM dependency, auto-accept baselines, or claim semantic
completeness from raw preservation.
Provider-specific gaps stay visible.
Runtime
contracts, product parsers, production dependencies and package exports are unchanged.

The compatibility catalog also owns conservative change-scope routing.
Paths
map to provider scope labels in the manifest; scheduled/manual runs remain full.
Documentation, test/policy and consumer-only changes need no native producer installation.
Manifest comparison is owned by the same catalog: parsed provider-local entry changes
select their lanes, while global settings, inventory, availability and routing changes select all.
It reads both manifest blobs from the exact Git comparison (PR merge base included),
and malformed/unavailable evidence retains full coverage.
The alternative of treating every manifest edit as a shared runtime change was rejected:
it made a single-provider fix plus its tests and gap documentation run every producer.
No workflow permission, native assertion or public runtime contract changes.
Unclassified paths or unavailable comparison data select all runnable lanes.
Manual PR labels only expand scopes and are read with a read-only token.
A stable
aggregate check distinguishes justified empty selection from failure or
cancellation.
Scope routing does not change the product coverage model or make
an uncertified provider green.

### Reviewed Copilot usage and OAR activity additions

Copilot object-valued `session.usage_record.data.usage` uses the existing usage primitive;
its surrounding accounting metadata remains native evidence.
The usage consumer sums only
per-call records, excluding cumulative shutdown/checkpoint metrics.
OAR `turn_active` uses
system with its original payload and attribution, without inventing completion.
These narrow
provider mappings require no new public primitive, projection framework or schema version.
The independent live oracle checks both mappings, while captured old/new writer fixtures
cover replay, native preservation and rejection of future drift.

### Producer installation failure evidence

The existing compatibility catalog owns installation attempts as well as verified provenance.
Resolved version is published before installation; a failure writes producer-install progress and
an attempt artifact with Node version, while successful binary/version/hash verification still owns
install-manifest.json.
The report's existing producer-stage classification presents this as an
environment block, not a parser verdict.
Missing verification is never inferred as PASS.
This avoids a second installer/report pipeline; runtime dependencies and public semantics are unchanged.

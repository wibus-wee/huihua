# Devin CLI compatibility evidence

Reviewed upstream source and documentation on 2026-10-05.
Local Devin CLI `3000.17.20` (`5f23852263c1`) store observations were reviewed on 2026-12-30.

## Official facts

- [Source](https://docs.devin.ai/work-with-devin/devin-cli): The official CLI documentation describes local sessions and resume behavior.
  It does not define a stable public SQLite schema.

## Third-party compatibility experience

[Independent connector evidence](https://github.com/Dicklesworthstone/franken_agent_detection/blob/main/src/connectors/devin.rs) documents ~/.local/share/devin/cli/sessions.db, sessions.main_chain_id and message_nodes parent edges. created_at and last_activity_at are epoch seconds; chat_message retains OpenAI-style tool_calls and tool_call_id.
This is empirical private-store evidence, not an official contract.

## Observed local store facts (`3000.17.20`)

Across 29 sessions and 13,572 `message_nodes` rows in `~/.local/share/devin/cli/sessions.db` (schema history v21 `window_tools`):

- Every assistant row (7,067/7,067) carries `chat_message.metadata.metrics`, `metadata.request_id`, `metadata.generation_model`, `metadata.created_at` and `metadata.started_generation_at`; `chat_message.model` is absent.
- `metadata.metrics` holds `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `context_input_tokens`, `ttft_ms`, `tpot_ms`, `total_time_ms` and `tokens_per_sec`.
- On all 7,054 rows with non-null `input_tokens`, `context_input_tokens === input_tokens + (cache_read_tokens ?? 0) + (cache_creation_tokens ?? 0)`.
  Cache counters are therefore additional to `input_tokens`.
- The remaining 13 rows have `input_tokens: null`, `output_tokens: 0` and `context_input_tokens: null` (interrupted/aborted requests).
- `cache_creation_tokens` was `null` on all observed rows; `cache_read_tokens` was `null` on cold-cache rows.
- `message_nodes` clones assistant messages across the forest (typically a raw node with `metadata: null` plus a sibling with `num_tokens_preceding`, and additional copies carrying `extensions["compact/prior_node_ids"]` after compaction).
  All 3,238 duplicated `(session_id, message_id)` / `(session_id, request_id)` groups (3,786 extra rows) had identical metrics; zero groups conflicted and zero IDs crossed sessions.
- Eleven rows carried `metadata.query_label = "cache_keepalive"` with real `input_tokens` and `output_tokens: 1`.
- `sessions.metadata` still contained zero `total_credit_cost` / `total_acu_cost` placeholders.
- Sibling `transcripts/<session_id>.json` (`ATIF-v1.7`) files match `main_chain_id` sums exactly (`total_prompt_tokens == sum(context_input_tokens)`, `total_cached_tokens == sum(cache_read_tokens)`, `total_completion_tokens == sum(output_tokens)`), but omit compacted history, abandoned branches and subagent nodes.

## Huihua decisions

Discover the absolute XDG_DATA_HOME location or ~/.local/share/devin/cli/sessions.db.
Require locator.id for a database read.
Preserve the selected session row and every selected message node, including hidden sessions and abandoned branches.
Emit main-chain nodes in native parent order, followed by remaining nodes in database row order; expose node/parent and on_main_chain metadata instead of interleaving branches into a reconstructed current transcript.
Tool diagnostics use native branch scopes so results on abandoned branches cannot satisfy main-chain calls with reused IDs.
Cycles, missing parents and repeated node IDs are diagnosed; no native nodes are removed.
Keep JSON column strings and complete rows.
Emit explicit `chat_message.metadata.metrics` as canonical `usage` events with same-record `generation_model`, `request_id`, `message_id`, `query_label`, `on_main_chain`, `node_id` and `parent_node_id` metadata; prefer `chat_message.metadata.created_at` for usage timestamps so clones keep their generation date.
Do not remove or deduplicate native `message_nodes` rows or emitted `usage` events inside the provider.
In `UsageLedger`, sum Devin tokens with additional cache semantics (`input_tokens + output_tokens + cache_read_tokens + cache_creation_tokens`), preferring `context_input_tokens + output_tokens` when all present counters are valid and consistent.
Treat identical repeated `(session, message_id ?? request_id)` projections as forest clones and count them once in usage totals without marking them partial; retain conflicting clones, missing identities, null input counters and `context_input_tokens` mismatches as `partial` with diagnostics.
Count `cache_keepalive` requests since they consume real tokens; keep `query_label` metadata for downstream filtering.
Do not treat zero cost placeholders or context cursors as usage.
Do not mix `transcripts/*.json` with `sessions.db` in this change; fallback reading for pruned sessions is deferred.
Cloud sessions are outside local coverage.

Native commented DDL is accepted by the existing shared SQLite schema lexer; comment-like quoted identifiers/defaults remain literal.
Message-side sibling image arrays retain their explicit media facts alongside the unchanged complete SQL row.
Read-only source-change/WAL checks still reject active mutations; schema acceptance does not create atomic isolation or authorize copying/repairing a store.

Fixtures combine local synthetic examples and pinned independent compatibility inputs; they do not establish release-wide correctness.
[Fixture provenance](../../../fixtures/compatibility/README.md) distinguishes upstream validation from the facts asserted through Huihua's public API.
[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns acquisition, evidence and resource-limit contracts.

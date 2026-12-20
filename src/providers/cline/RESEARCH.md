# Cline CLI and Desktop compatibility evidence

Reviewed upstream source and documentation on 2026-10-05.

## Official facts

- [Source](https://github.com/cline/cline/blob/main/sdk/packages/core/docs/messages-contract-v1.md): The version-1 messages artifact contains sessionId, system_prompt and ordered native messages.
  Messages carry id, ts in epoch milliseconds, modelInfo, metrics and Anthropic content blocks; tool results are user-message blocks.
- [Source](https://github.com/cline/cline/blob/main/sdk/packages/core/src/session/stores/session-manifest-store.ts): The manifest and messages file live beside each other in the session directory.
  Manifest metadata identifies surface, workspace and title.

## Third-party compatibility experience

CLI and Desktop use the same durable messages contract.
Imported histories can retain a different source provider in provenance, which does not change the file owner or justify dispatching to another adapter.

## Huihua decisions

Discover the selected data directory's sessions/<id>/<id>.json.
Read the adjacent <id>.messages.json, ignoring exported messages_path and importedFrom paths.
Require version 1 and matching native identities across companions, even when the caller supplies a display ID.
Missing companions fail; malformed evidence remains unknown.
Each complete JSON file is one record and all embedded messages refer to it.
Preserve repeated IDs, reasoning, embedded tool results, per-message modelInfo/metrics and source surface.
Legacy VS Code api_conversation_history.json and runtime hooks are separate formats outside this adapter.

The official [CLI reference](https://github.com/cline/cline/blob/main/docs/cli/cli-reference.mdx) defines CLINE_DATA_DIR as the base data directory replacing ~/.cline/data.
Explicit roots win; otherwise a nonempty CLINE_DATA_DIR selects its sessions directory without falling back to another profile when missing or empty.
An explicit homeDir excludes process environment roots.

Fixtures combine local synthetic examples and pinned independent compatibility inputs; they do not establish release-wide correctness.
[Fixture provenance](../../../fixtures/compatibility/README.md) distinguishes upstream validation from the facts asserted through Huihua's public API.
[Architecture](../../../docs/architecture.md#provider-coverage-and-format-ownership) owns acquisition, evidence and resource-limit contracts.

## Cline 3.0.77 workspace trust

The [December 20 run](https://github.com/wibus-wee/huihua/actions/runs/50615889570)
showed Cline 3.0.77 refusing to start in the harness's fresh synthetic workspace:
`... is not a trusted folder. Run `cline` there in a terminal to trust it, or set CLINE_TRUST_WORKSPACE=1.`
The harness now passes `CLINE_TRUST_WORKSPACE=1` for that isolated directory only.
Trust is a CLI startup prerequisite, not session evidence; the inventory, native
baseline and reader assertions are unchanged, and the first-turn capture passes.

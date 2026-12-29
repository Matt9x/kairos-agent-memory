# Public Snapshot Provenance

This public snapshot is derived from the author's private Kairos project.

- Snapshot version: `V2 — M4 MCP Server, CLI, Trace Export & Publish-Ready Packaging` (continuation of V2 M1–M3 and the `V1.1 — Provenance Integrity Patch` public slice)
- Snapshot date: `2026-12-29`
- Included scope: the typed TypeScript provenance-aware memory core, lifecycle and provenance helpers, the scoped generic storage-port adapter, the zero-native-compile `node:sqlite` + FTS5 storage engine and pluggable retrieval layer, the three-level file/section/symbol provenance resolvers and Git workspace syncer, the stdio MCP server and developer CLI, JSONL trace export, the domain-neutral synthetic drift regression metrics, synthetic regression tests, the offline demo, and the public documentation needed to run and inspect them.
- Excluded scope: private application code, UI, mobile runtime, database services, provider configuration, sessions, operational records, real datasets, real conversations, and private development history.
- Data classification: all public tests and examples use synthetic or generated data; no real user, relationship, provider, or conversation data is included.
- Ownership and authorization: the project owner authorized publication of the selected code and tests, including AI-assisted development, and approved MIT licensing on `2026-09-15`.
- History: the original private Git history is not included; this is a standalone public snapshot.
- Third-party/source statement: the selected implementation and tests are derived from the author's project. The core, storage and code-provenance modules have no third-party runtime dependencies; the MCP layer depends on the official `@modelcontextprotocol/sdk` (with its transitive npm packages) for protocol compatibility. Development dependencies are limited to `typescript` and `@types/node`. Storage uses Node's built-in `node:sqlite` and built-in FTS5; no native compilation package is included. No downloaded dataset, provider response, or private source metadata is included.

This is a scoped publication statement, not an independent legal determination.

## Local research candidate 0.3.0-dev.0

The snapshot details above describe the public 0.2.0 baseline. The local candidate derives from public commit `d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28`. It adds review transactions, workspace checks, evaluation tooling, synthetic tests, documentation, and two manifests of public source locations and hashes. This entry does not authorize or record a new release.

The test suite runs offline on generated fixtures. Optional historical replay uses the exact user-provided local files described by the manifests. Only repository identifiers, public revision and path references, hashes, exclusions and aggregate measurements are part of that study's distributable materials. Upstream source text, package caches, authorization data, private conversations and raw agent traces are excluded. TypeScript's optional one-file analysis is development-only. The package runtime dependency list is unchanged.

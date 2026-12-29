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

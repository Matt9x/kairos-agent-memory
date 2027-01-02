# Kairos — Provenance-Aware Memory for Coding Agents

**Which memories still have evidence after the code changes?**

Kairos links each claim to files, Markdown sections or code symbols. A synchronized recall blocks a claim if one of its tracked sources has drifted. A claim can still be false when an untracked dependency changes. Review the evidence before relying on a behavior claim.

**Local development build 0.3.0-dev.0** · [中文路线图](ROADMAP.zh-CN.md) · [Protocol](SPEC.md) · [Recovery](docs/worktree-isolation.md)

### Independent handoff study

The [new-owner study](research/independent/README.zh-CN.md) distinguishes automatic editor delivery, a hard binding check, evidence reaching the client, explicit reuse, and success on a saved file. The [native CLI controls](research/independent/native-write/README.zh-CN.md) preserve an important counterexample. A synchronized query can still return a stale claim if its only source is the caller and an untracked helper changed.

For JS/TS, use the [direct review guide](docs/direct-review.md) to inspect the caller and explicitly choose a helper. Run `npm run demo:review` to exercise four review outcomes in generated temporary repositories. See the [first](research/new-probes/README.zh-CN.md) and [second](research/new-semantic/README.zh-CN.md) release cohorts for the cost of adding too many sources. No human selection or time-saving estimate is available. Review the [JS/TS extraction policy](docs/symbol-policy.md) before switching an existing store to this build.

The first two [editor cohorts](research/replication/README.zh-CN.md) each favored delivering verified evidence over starting empty, but neither met the roadmap criteria. Providing the current signature without a saved example was a strong control. The optional 0.2.4 build checks selection ownership and persisted workspace grants, and asks for current evidence when intent is omitted. Those two cohorts used 0.2.2 and 0.2.3. See the [0.2.4 checks](research/release-smoke/README.zh-CN.md) and [JS v7 upgrade replay](research/postfix/README.zh-CN.md) before evaluating a local installation.

The [0.2.4 intent study](research/intent/RESULTS.zh-CN.md) completed all 1,536 assignments across 16 additional owners. In 80 switched-role cases where explicit `auto` supplied a historical example, 53 edits saved the prior mapping and the guard rejected 27 correct changes. Use `repeat` only after the user confirms that each variable still has its former purpose. Otherwise omit the intent or request `adapt`. Two local model requests have unknown costs. The preregistered analysis stopped, and the [observed counts](research/intent/OBSERVED.zh-CN.md) do not establish human adoption or justify changing defaults.

A separate [word-order diagnostic](research/order-study/README.zh-CN.md) completed 384 assignments on six previously studied projects. The two migration cases received the updated signature in every protected session. Asking for keyword arguments did not fix the 12 existing wrong saves in that comparison. Five model timeouts elsewhere in the diagnostic prevent a complete cost comparison.

### Try cross-session Python call evidence

The opt-in [VS Code](integrations/vscode/README.md) and [PyCharm](integrations/jetbrains/README.md) previews recheck a selected call when the user returns to its task. If the explicit arguments no longer bind as recorded, the editor can show the current declaration without exposing the old example. Missing or ambiguous source yields no usable context. The local [host protocol](docs/host-python.md) needs Git, a supported Node runtime and Python 3.10+. The viewer works without a model. VS Code also offers an optional, individually approved local draft. CLI and MCP clients retain their normal retrieval policy.

See the [Chinese guide](docs/ide.zh-CN.md) and [two-session experiments](research/ide/README.zh-CN.md). The test drivers generate isolated projects and automate decisions there. Do not infer human uptake, runtime compatibility or a stable release from these tasks.

This checkout upgrades SQLite to schema 5, updates symbol normalization and adds opt-in bound review. Use a new database for the demo. Back up existing databases and verify ownership before [adopting a legacy scope](docs/worktree-isolation.md). Existing symbol references may require a [one-time review](docs/symbol-policy.md).

```text
MCP / CLI / TypeScript API
        │
        ▼
memory_remember ──► claim + historical source ref {sourceId, sourceVersion, sourceDigest}
        │                         │
        │                         ▼
code changes ──► GitWorkspaceSyncer updates ONLY current sources (never claim history)
        │                         │
        ▼                         ▼
memory_recall ──► FTS5 BM25 candidates ──► live Kairos gate ──► { hits, staleHints }
                                                                  │         │
                                                        eligible facts   blocked: re-read + refresh
```

When a dependency is missing from a source set, even a synchronized query can return the wrong statement. Reproduce both error directions with `npm run replay`. See [the eight-change exercise](docs/drift-replay.md) and [real Git and client replay](docs/client-replay.md).

## Run from this checkout

Use Git and Node.js **22.16+ on the 22.x line or 24+**, with SQLite FTS5 enabled. No native add-ons are required. The storage layer probes FTS5 in memory before opening a database. A missing module raises `SQLITE_FTS5_REQUIRED`.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run replay
```

For the following example, run the local CLI against a disposable Git checkout containing this `policy.js`. Replace `/path/to/demo` with its root. Never point the example at private data.

```js
export function quota() { return 3; }
export function maxRetries() { return quota(); }
```

```sh
node dist/cli/index.js init --repo /path/to/demo --require-review
node dist/cli/index.js reconcile suggest --repo /path/to/demo --source 'symbol:policy.js#maxRetries'
node dist/cli/index.js remember 'maxRetries returns 3' --repo /path/to/demo --claim-id retries --source 'symbol:policy.js#maxRetries' --source 'symbol:policy.js#quota'
```

Change `quota` to return 5. The synchronized recall should now give a hint without the old statement. Prepare a correction and explicitly inspect the current sources.

```sh
node dist/cli/index.js recall maxRetries --repo /path/to/demo
node dist/cli/index.js reconcile review retries --repo /path/to/demo --statement 'maxRetries returns 5' --json
```

After verifying the proposal, substitute the returned review ID for `REVIEW_ID`. Repeat the same proposed statement and source set. A changed observation requires a new review. Supply a reason when adding or dropping sources.

```sh
node dist/cli/index.js reconcile refresh retries --repo /path/to/demo --require-review --statement 'maxRetries returns 5' --review-id REVIEW_ID --command-id demo-review
node dist/cli/index.js recall maxRetries --repo /path/to/demo
node dist/cli/index.js inspect retries --repo /path/to/demo --history
```

The ID binds a proposal to observed evidence. It cannot establish that a person read the files or that the statement is true. Keep history, trace files, and the default `.kairos/` database local. History can contain old statement text and reasons.

For a JS/TS claim about one direct helper, the optional [review guide](docs/direct-review.md) · [中文说明](docs/direct-review.zh-CN.md) shows declaration and call lines. You choose which helper matters. The guide preserves existing bindings and leaves the review and confirmation to you.

## MCP setup

`init --require-review` prints JSON and TOML configurations for the **current local build**. They point to the current Node executable, the adjacent compiled server and the selected database, scope and granularity. Copy the relevant snippet into the client you use. Regenerate it after moving the build or upgrading Node. The CLI flag applies per invocation. The printed MCP configuration enables the policy for that server. Default `grounded` proposals still auto-confirm on matching sources. Use `--policy strict` to start new claims as candidates.

`--repo`, `--db`, `--scope`, `--policy`, `--trace-file`, `--granularity` override their corresponding `KAIROS_*` environment settings. A scope in a disk database is bound to one physical worktree. A different worktree needs a separate file or scope. See [worktree isolation](docs/worktree-isolation.md).

**MCP transport contract:** `kairos-mcp` speaks JSON-RPC 2.0 over stdio via the official `@modelcontextprotocol/sdk`. `stdout` carries **only** JSON-RPC frames; every log, warning and diagnostic goes to `stderr` (`console.log/info/debug/warn` are redirected to `stderr` at startup). Only the MCP layer depends on the SDK; the core, storage and code-provenance modules remain dependency-free.

---

## MCP tools

All tools return structured JSON (`structuredContent` + a text JSON block), separate eligible facts from stale warnings, and include `nextActions` so an Agent knows exactly what to do next.

| Tool | Arguments | What it does / returns |
| --- | --- | --- |
| `memory_remember` | `statement`, `sources` (1+ `file:` / `section:` / `symbol:` URIs), optional `policy: "grounded" \| "strict"` (default server policy), `claimId`, `validFrom`, `validUntil` | Resolves current source content, version and digest; upserts `sources`; proposes a claim. `grounded` confirms only if the source checks pass. `strict` always stores `candidate`. Returns `claimId`, `status`, `sources`, `eligible`, `blockers`, `nextActions`. |
| `memory_recall` | `query`, optional `limit` (1–50), `autoSync` (default `true`) | Optionally runs incremental Git sync first, then FTS5 BM25 retrieval through the **live** gate. Returns `{ hits, staleHints, syncSummary, observation, nextActions }`. Only `hits` are usable memory. `staleHints` are strictly `{ claimId, status, blockers }`; `nextActions` tell the Agent which file/symbol to re-read and to call `memory_reconcile`. |
| `memory_reconcile` | `mode`, optional `claimId`, `sources`, `statement`, `reviewId`, `reason`, `commandId`, `replacementClaimId`, `receiptId` | `preview` reads the stored projection. `apply` syncs and marks drifted claims for review. `suggest` takes one symbol URI. `review` binds an explicit proposal. `refresh` accepts its review ID. `archive`, `delete` and `supersede` retire a claim. |
| `memory_explain` | `claimId` | Stored-projection diagnosis with observation time and last sync: `{ claimId, status, eligible, blockers, nextActions }`. No statement, source text, version or digest values. |
| `memory_status` | none | Scope health overview: `confirmed`, `candidate`, `needs_review`, `drifted`, `superseded`, `archived` counts, latest sync timestamp/head and suggested actions. |

Use synchronized hits only. For stale evidence, propose a checked statement, call `review`, read each required source, then call `refresh` with the same proposal and its `reviewId`. Call `memory_recall` again. A missing or changed source can require retirement.

By default, `refresh` can update a statement without a `reviewId` when the source IDs stay the same and no `reason` is supplied. The result reports `reviewBound: false`. To require a matching review for every refresh, pass `--require-review` to each CLI invocation or MCP server, or use `requireReview: true` in the SDK. Adding or removing sources always requires a matching review, an explicit statement and a reason. The separate `supersede` operation synchronizes the workspace and checks the replacement claim's eligibility.

---

## CLI cheat sheet

| Command | Purpose |
| --- | --- |
| `kairos init` | Create `<repo>/.kairos/memory.db`; print `.gitignore` hint and copy-paste Claude Code / Cursor / Codex MCP config. |
| `kairos remember "<statement>" --source <uri> [--source <uri>...] [--policy grounded\|strict] [--claim-id <id>]` | Record a fact bound to exact source URIs. `grounded` (default) confirms via live gate; `strict` stores a candidate. |
| `kairos sync [--all]` | Incremental Git sync (`--all` scans all tracked files at the configured granularity); prints drift summary. |
| `kairos recall <query> [--limit N] [--no-sync] [--json]` | Terminal search with separate **Eligible Hits** and **Stale Hints** sections. Auto-syncs by default. |
| `kairos reconcile preview\|apply\|suggest\|review\|refresh\|archive\|delete\|supersede <claimId> [args] [--json]` | Preview drift, mark drifted claims `needs_review`, refresh + reconfirm one claim after re-reading its source (`--source`, `--statement`), archive/delete obsolete claims (`--receipt-id`), or supersede with a replacement claim id. |
| `kairos inspect <claimId> [--history] [--json]` | Local statement, refs, validity, persisted transitions and stored eligibility. History includes protected revisions only. |
| `kairos doctor [--strict] [--no-sync] [--json]` | List every unavailable active claim (`drifted` / `pending` / `blocked`) with blocker codes and sourceIds, never payloads. Clean exits 0; issues exit 0 unless `--strict` (non-zero for CI / git hooks). |
| `kairos --trace <events.jsonl> <command> ...` | Global option (alias `--trace-file`; env `KAIROS_TRACE` / `KAIROS_TRACE_FILE`): append every structured `TraceEvent` as one JSON object per line for latency/blocking research. |
| `--repo`, `--db`, `--scope`, `--policy`, `--granularity`, `--json` | Global overrides; `--granularity file\|section\|symbol` controls automatic discovery during sync (default `file`). |

---

## Why not just store memory?

Coding agents usually remember **what** was true, not **where it came from**. When code changes, a plain vector or text memory keeps returning the old answer. Hashing whole files is the opposite failure: any comment or unrelated edit invalidates every memory in the file, so agents learn to ignore memory entirely.

Kairos is built around three specific choices:

1. **Provenance-first.** Every claim persists immutable historical refs `{ sourceId, sourceVersion, sourceDigest }`. Current sources are compared independently. Loading, syncing, editing or reconciling never silently backfills or rewrites historical refs from current rows.
2. **Fail-closed.** A claim is retrievable only if it is `confirmed`, inside its validity window, not hidden by a deletion receipt, in the active scope, and every referenced source still matches its persisted version and digest. Derived indices (FTS5, external/vector retrievers) are disposable candidate sources and can never authorize recall.
3. **Symbol-level drift detection.** `file:`, `section:` and `symbol:` sources use deterministic digests. Modifying comments, blank lines, an unrelated function, or another Markdown section leaves the target digest unchanged. Modifying the target function's logic/signature (or deleting the file/symbol) changes or invalidates it and blocks dependent memories with precise blocker codes.

### How the three provenance levels work

| Level | URI | Deterministic digest covers | Ignores |
| --- | --- | --- | --- |
| L1 File | `file:<relpath>` | Whole file, newlines normalized to `\n`, then SHA-256. | Nothing inside the file (line endings only). |
| L2 Markdown section | `section:<relpath>#<heading-path>` (e.g. `section:docs/auth.md#auth/token-refresh`) | Only the target section body (ATX heading tree; `#` inside fenced code blocks is ignored; duplicate sibling headings get deterministic `-1`/`-2` suffixes). | Other sections, heading text changes elsewhere. |
| L3 Code symbol | `symbol:<relpath>#<SymbolPath>` (e.g. `symbol:src/auth.ts#AuthService.verifyToken`, `symbol:app/auth.py#verify_token`) | Extracted symbol body after stripping line/block comments and normalizing insignificant whitespace, then SHA-256. Supports TS/JS/MJS (functions, exported const/arrow functions, classes/methods, interfaces, type aliases, enums) and Python (`def`/`async def`/`class`, methods, decorators, indentation blocks, docstrings). | Comments, blank lines, unrelated symbols, formatting-only changes. |

String literals, template literals with nested `${}`, regex literals and comments containing braces do not confuse the JS/TS scanner. Multi-line Python `def`/`class` signatures are extracted, while following multi-line top-level statements are not swallowed into the previous symbol. `SymbolExtractorPort` abstracts the built-in extractor for a future tree-sitter backend; `listSymbols()` exposes discoverable symbol paths.

Empty files (for example `__init__.py` / `.gitkeep`) and Markdown headings with empty bodies (a parent heading immediately followed by a child heading) are never written as canonical `sources`: they have no content to ground a memory. `applySourceSync` rejects empty source content before writing, and every resolver / path check also defends against symlink escapes outside the repository root.

### Positioning relative to other memory projects

These systems solve different problems; this is a positioning comparison, not a benchmark claim.

| System | Primary focus | How Kairos differs |
| --- | --- | --- |
| **Mem0** | Memory layer for AI agents: extract, consolidate and semantically retrieve user/assistant memories. | Kairos is **provenance-first**: it targets durable codebase facts, binds each claim to exact code/doc sources, and fail-closes retrieval when the current source digest changes. It does not do LLM extraction/consolidation or managed hosting. |
| **Graphiti** | Temporal knowledge graph with bi-temporal edges and episodes for agent memory. | Kairos does not build a graph; it keeps claim-level historical source refs alongside current source rows and checks code symbol / Markdown section digests live. Stale memories are blocked, not merely timestamped. |
| **claude-mem** | Session continuity for coding assistants: capture observations/summaries and compress context. | Kairos stores explicit, confirmed, source-bound claims. A summary is never trusted merely because it exists: only `confirmed` claims passing the live symbol/file/section gate can be recalled. |
| **Kairos** | **Provenance-first + fail-closed + symbol-level drift detection** for coding agents, with an MCP server and CLI. | Local SQLite + FTS5, no native compilation, deterministic provenance, non-leaking `staleHints`, explicit reconcile/refresh workflow. |

---

## Core invariants

These are enforced by the pure kernel (`src/core/`) and reused unchanged by storage, retrieval, MCP and CLI:

1. **Historical refs are immutable facts.** Syncing or updating `sources` never rewrites any claim's persisted refs; claims reload their historical refs exactly.
2. **Explicit digest semantics.** `sourceDigest` must be a non-empty string or explicit `null`. Missing fields, empty/whitespace strings, duplicate/malformed IDs and malformed refs fail closed.
3. **Indexes are non-authoritative.** FTS5 `claims_fts` and external/vector retrievers only propose candidates. Hits must pass the live gate (scope, claim status, validity `[validFrom, validUntil)`, current source version/digest/invalidation).
4. **Diagnostics do not leak.** `staleHints` and `explain` output only `claimId`, `status` and `blockers: [{ code, sourceId? }]`. They never include claim text, source content, versions or digest values.
5. **Scope and deletion isolation.** Foreign scopes, `trashed`/`purged` or effectively hidden records behave consistently in retrieval, diagnostics and stale hints; their existence is never leaked.
6. **Pure core, zero runtime dependencies.** `src/core/` depends only on TypeScript types and standard JS/Node built-ins. `src/storage/` and `src/code-provenance/` use only Node built-ins (`node:sqlite`, `node:fs`, `git` CLI). Only the MCP layer imports `@modelcontextprotocol/sdk`.

See [`SPEC.md`](SPEC.md) for the complete protocol, command semantics, table schema and conformance scenarios.

### Claim lifecycle

`candidate` → `confirmed` → (`needs_review` after edit/drift) → `confirmed`; plus `superseded`, `archived`, `trashed`, `purged`. Commands: `confirm`, `edit`, `supersede`, `archive`, `delete`, `upsert_source`, `propose_claim` (`strict` | `grounded`) and `reconcile`. Each core write uses a verified command receipt. The bound workspace flow groups review steps and audit into one SQLite transaction.

### Architecture and milestones

- **M1 core:** pure TS kernel, lifecycle/provenance validation, dual-channel `{ hits, staleHints }`, generic `StoragePort` adapter, receipts, `onTrace` hooks, `ProtocolFlags`.
- **M2 storage & retrieval:** `SqliteMemoryStore` (versioned `schema_migrations`, canonical `scopes`/`sources`/`claims`/`commands`/`receipts` + derived `claims_fts`), bigram/unigram literal tokenizer for code identifiers and short Chinese words, BM25 ranking, candidate-local `evaluateCandidateClaims` (equivalent to the full kernel gate), `RetrieverPort` / `SqliteFtsRetriever` / `HybridRetriever` (RRF).
- **M3 code provenance:** `src/code-provenance/` resolvers, `GitWorkspaceSyncer` (HEAD/status/diff incremental sync, `git:<sha>` and `dirty:<sha>:<mtime>` versions, file/symbol invalidation, `git mv` handling), `createWorkspaceMemory`.
- **M4 agent surface:** `src/mcp/server.ts` (`kairos-mcp`), `src/cli/index.ts` (`kairos`), shared `WorkspaceMemoryService`, JSONL trace sink (`createJsonlTraceSink`), publish-ready package (`bin`, `exports`, `files`, `engines`, `prepublishOnly`) and Node 22/24 CI workflow.

### SQLite schema (current)

The `schema_migrations` table tracks v1 canonical tables and FTS5, v2 revision triggers, v3 transitions and workspace metadata, v4 bound reviews and replacement IDs, and v5 [legacy replacement recovery](docs/storage-recovery.md).

| Table | Purpose |
| --- | --- |
| `scopes (id PK, state)` | Explicit scope boundary. |
| `sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at, PK(scope_id,id))` | Current source state only. |
| `claims (row_id, scope_id, id, statement, status, source_version, source_digest, source_refs_json, validity, transitions_json, superseded_by, timestamps, UNIQUE(scope_id,id))` | Canonical claims with immutable historical refs. |
| `commands`, `receipts` | Idempotent command receipts and lifecycle deletion receipts. |
| `claims_fts` (FTS5) | Disposable derived candidate index; `rowid` mirrors `claims.row_id`. |
| `search_index_state` + triggers | Detect stale/poisoned derived FTS and rebuild before retrieval. |
| `workspace_meta` | Per-scope workspace binding and sync metadata. |
| `claim_reviews` | Local snapshots of reviewed revisions before and after a successful bound confirmation, plus reason and command ID. |

---

## Development and tests

```bash
npm ci --ignore-scripts --no-audit --no-fund
npx tsc --noEmit
npm run build
npm test
npm pack --dry-run
npm run demo -- --explain
```

GitHub Actions (`.github/workflows/ci.yml`) runs type checking, build, `npm test`, `npm run test:sqlite`, `npm run test:ide` and the package dry run on both Node 22 and 24 with Python 3.12.

Run `npm test` for the core and host suite. The IDE host tests use Python 3.10+ (override discovery with an absolute `KAIROS_TEST_PYTHON` path). The runner builds TypeScript, then discovers source test and smoke files, including rollback, real process interruption, worktree isolation, trace redaction, client replay, and storage port conformance. These use generated data. Desktop, headless platform and public input studies are separate opt-in runs.

Run `npm run test:ide` for the VS Code controller and Python inspection suites. The historical [order study](research/order-study/VERIFY.zh-CN.md) pins the earlier Python inspector by digest. Run its verifier in a separate checkout of `caf9ec7600e5aedb5f097dbcee2fa604fcf5c7b0`. The verifier reports `changed_driver` with the current inspector.

- [Git, CLI and MCP replay](docs/client-replay.md) and [retrieval diagnosis](docs/retrieval-replay.md).
- [Historical replay](docs/historical-replay.md), [task evaluator](docs/task-evaluation.md) and [internal pilot protocol](docs/agent-pilot.md).
- [SQLite recovery and storage conformance](docs/storage-recovery.md).

- `tests/memory-eligibility-matrix.test.ts` — 20,480 labelled eligibility combinations plus `staleHints` non-disclosure and `grounded` fail-closed policy.
- `tests/memory-retrieval.test.ts`, `tests/memory-persistence-adapter.test.ts`, `tests/metrics.test.ts`, `tests/offline-demo.test.ts` — kernel, receipts, drift metrics, offline checkpoint.
- `tests/sqlite-store.test.ts` — real disk write → close → reopen, historical refs/receipts/FTS5/reconcile survival, tokenizer and BM25 relevance.
- `tests/local-vs-full-equivalence.test.ts` — complex multi-scope dataset with drift, expiry, deletion receipts, malformed refs and a poisoned/stale FTS5 table; local store gate matches full-snapshot kernel `searchMemory` with zero dirty reads.
- `tests/hybrid-retriever.test.ts` — RRF ordering and 100% blocking of expired/cross-scope/drifted/hidden/candidate candidates from a deliberately polluted external retriever, plus `ProtocolFlags` retrieval/gate modes and adaptive backfill against candidate starvation.
- `tests/sqlite-scale.test.ts` — 50,000 claims / 500 sources on real disk; FTS5 + local gate p95 **< 30 ms** (local runs: ~8–15 ms p95 under full-suite load, ~1 ms median).
- `tests/code-provenance-resolvers.test.ts` — URI traversal defense, Markdown fence/duplicate-heading/section hashing, TS/JS/Python symbol extraction and digest stability.
- `tests/git-workspace-sync.test.ts` — real multi-commit Git repository across 6 scenarios: symbol anchor hit → unrelated function change still hits → comment-only change still hits → target logic change fails closed with `source-digest-mismatch` in `staleHints` → refreshed edit+confirm hits again → symbol removal invalidates (`source-invalidated`), plus `git mv`, deletion and section discovery.
- `tests/mcp-server.test.ts` — spawns real `dist/mcp/server.js`, speaks raw JSON-RPC over stdio through the full lifecycle (initialize → tools/list → remember → recall → unrelated/comment change still hits → logic change auto-blocked with non-leaking `staleHints` → preview/apply/refresh → explain/status), asserts **every stdout line is a valid JSON-RPC frame** and validates the `--trace-file` JSONL.
- `tests/cli.test.ts` — real subprocess coverage for `init`, `remember`, `sync`, `recall`, `reconcile` (refresh/archive/delete), `inspect`, `doctor`/`doctor --strict` exit codes, `--trace` JSONL format and import-safe `runCli`.
- `tests/sqlite-store.test.ts` also covers FTS5 candidate backfill behind blocked rows, multi-target deletion receipts in candidate-local loading, incremental source-sync reindexing, and preserving an already-dirty derived-index state across incremental writes.
- `tests/workspace-service-review.test.ts` covers empty-file / empty-Markdown-parent sync safety, supersede/archive/delete retirement, replacement statements from `refresh`, caller `commandId` retries (including post-delete idempotency), rollback re-confirmation after `reconcile apply`, and explicit-null digest preservation.

Additional focused scripts: `npm run test:store`, `test:equivalence`, `test:hybrid`, `test:scale`, `test:provenance`, `test:git-sync`, `test:mcp`, `test:cli`.

### Evidence and limits

- `npm pack --dry-run` contains only `dist/`, `README.md`, `SPEC.md`, `LICENSE` and `package.json`; no tests, fixtures, databases or trace files.
- The 50k-claim latency and 20,480-combination matrix are offline synthetic measurements; they do not establish production workload performance or real-world retrieval quality.
- Kairos verifies source identity/version/digest consistency, not the semantic truth of a claim. Refresh requires an Agent or human to re-read the source and explicitly call `memory_reconcile`.
- Durability checks cover reopen, deliberate writer-process termination at selected boundaries, and migration fixtures. Power loss and arbitrary multi-writer races are unverified. No remote Git sync, hosted service, LLM extraction or semantic search is bundled.
- The built-in symbol extractor is deterministic and dependency-free; it is not a full compiler/type checker. `SymbolExtractorPort` allows replacing it (for example with tree-sitter) without changing provenance semantics.

---

## Project structure

```text
src/core/                 pure TS kernel: types, lifecycle, provenance, memoryCore, persistenceAdapter, metrics
src/storage/              SqliteMemoryStore (node:sqlite + FTS5), RetrieverPort/HybridRetriever, tokenizer
src/code-provenance/      file/section/symbol resolvers, sourceUri, GitWorkspaceSyncer, workspaceMemory
src/workspace/            WorkspaceMemoryService (shared by MCP/CLI), JSONL trace sink
src/mcp/server.ts         kairos-mcp stdio server (5 MCP tools, stdout purity guard)
src/cli/index.ts          kairos CLI (init/remember/sync/recall/reconcile/inspect/doctor, --trace)
src/index.ts              unified library exports
examples/offline-memory.ts
tests/                    TS tests compiled with tsconfig.test.json
SPEC.md                   V2 protocol and local review extensions
PROVENANCE.md             source identity, extraction and data classification
```

## Provenance and license

The original V1.1 public snapshot was derived from the author's private Kairos project. V2 continues from that public research slice. The default suite uses synthetic data. Optional replay uses user-supplied, hash-pinned public source files as text only. See [PROVENANCE.md](PROVENANCE.md) for included/excluded scope and data classification.

[MIT](LICENSE). Runtime dependency: `@modelcontextprotocol/sdk` (MCP layer only, with its transitive packages); core/storage/code-provenance use Node built-ins only. No downloaded datasets or third-party source bundles are included.

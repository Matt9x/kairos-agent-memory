# Kairos — Provenance-Aware Memory for Coding Agents

**Stop AI coding agents from acting on stale memories when your code changes.**

Kairos is a provenance-first, fail-closed long-term memory layer for Claude Code, Cursor, Codex, Windsurf and any MCP client. Every remembered fact is bound to the exact **file**, **Markdown section**, or **code symbol** it came from. When that source changes, disappears, expires or is hidden, retrieval is blocked live — a derived search index can never authorize a stale memory.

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

- **Not whole-file hashing.** Changing an unrelated function or a comment inside `verifyToken` does **not** invalidate `symbol:src/auth.ts#verifyToken`.
- **Not optimistic retrieval.** Changed logic returns `hits: []` plus non-leaking `staleHints` naming the blocked claim and blocker codes.
- **Local, zero native compile.** Node 22.13+ built-in `node:sqlite` + FTS5. No `better-sqlite3`, no Docker, no cloud service.

---

## 30-second demo

Inside a Git repository with Node.js >= 22.13 (install the package globally, or replace `kairos` with `npx -y --package kairos-agent-memory kairos`):

```bash
kairos init
# initializes <repo>/.kairos/memory.db and prints MCP configs for Claude Code / Cursor / Codex

kairos remember "verifyToken accepts only tokens with the valid- prefix" \
  --source symbol:src/auth.ts#verifyToken
# Remembered claim-2fa1d1dc-... [confirmed] (policy grounded, eligible=true)

# 1) edit an UNRELATED function (or a comment) in src/auth.ts, then commit
kairos recall verifyToken
# Eligible Hits (1)
#   1. claim-2fa1d1dc-... — verifyToken accepts only tokens with the valid- prefix
# Stale Hints (0)

# 2) edit verifyToken's logic in src/auth.ts, then commit
kairos recall verifyToken
# Sync: head 0605bad, updated 1, removed 0, drifted 1
# Eligible Hits (0)
# Stale Hints (1) — NOT eligible; do not use as memory
#   1. claim-2fa1d1dc-... [confirmed]
#      blockers: source-version-mismatch (symbol:src/auth.ts#verifyToken), source-digest-mismatch (symbol:src/auth.ts#verifyToken)
#      next: Re-read the latest source (src/auth.ts) ... Do not rely on stale memory.
#      next: ... call memory_reconcile with mode="refresh" for this claim.

# 3) an agent re-reads verifyToken, verifies the statement is still true, then refreshes
kairos reconcile refresh claim-2fa1d1dc-...
# Reconciled claim-2fa1d1dc-...: status=confirmed eligible=true refreshed=true confirmed=true

kairos recall verifyToken
# Eligible Hits (1) ... sources: symbol:src/auth.ts#verifyToken@git:0605bad
# Stale Hints (0)
```

`kairos recall` runs an incremental Git sync first by default (`--no-sync` to skip it). A wrong guess never becomes an eligible hit: `hits` and `staleHints` are separate channels, and stale hints never expose claim text, versions or digest values.

---

## Install and MCP setup

**Requirements:** Node.js **>= 22.13** (tested on Node 22.23; Node 24 works), Git, a Git repository. Uses Node's built-in `node:sqlite` and FTS5; there is **no `node-gyp` / native compilation**.

```bash
npm install -g kairos-agent-memory      # provides `kairos` and `kairos-mcp`
# or run from a checkout:
npm ci --ignore-scripts --no-audit --no-fund && npm run build
```

Default database: `<repo>/.kairos/memory.db`. Add `.kairos/` to `.gitignore`; `kairos init` prints the reminder. Override with `--repo`, `--db`, `--scope`, `--policy`, `--trace-file`, `--granularity` (or `KAIROS_REPO`, `KAIROS_DB`, `KAIROS_SCOPE`, `KAIROS_POLICY`, `KAIROS_TRACE_FILE`, `KAIROS_GRANULARITY`).

### Claude Code

`.mcp.json` (or `claude mcp add kairos -- npx -y --package kairos-agent-memory kairos-mcp --repo /abs/path/to/repo`):

```json
{ "mcpServers": { "kairos": { "command": "npx", "args": ["-y", "--package", "kairos-agent-memory", "kairos-mcp", "--repo", "/abs/path/to/repo"] } } }
```

### Cursor

`.cursor/mcp.json`:

```json
{ "mcpServers": { "kairos": { "command": "npx", "args": ["-y", "--package", "kairos-agent-memory", "kairos-mcp", "--repo", "/abs/path/to/repo"] } } }
```

### Codex

`~/.codex/config.toml` (Codex uses TOML):

```toml
[mcp_servers.kairos]
command = "npx"
args = ["-y", "--package", "kairos-agent-memory", "kairos-mcp", "--repo", "/abs/path/to/repo"]
```

From a local checkout without installing, use `command = "node"` and `args = ["/abs/path/to/kairos-agent-memory/dist/mcp/server.js", "--repo", "/abs/path/to/repo"]`.

**MCP transport contract:** `kairos-mcp` speaks JSON-RPC 2.0 over stdio via the official `@modelcontextprotocol/sdk`. `stdout` carries **only** JSON-RPC frames; every log, warning and diagnostic goes to `stderr` (`console.log/info/debug/warn` are redirected to `stderr` at startup). Only the MCP layer depends on the SDK; the core, storage and code-provenance modules remain dependency-free.

---

## MCP tools

All tools return structured JSON (`structuredContent` + a text JSON block), separate eligible facts from stale warnings, and include `nextActions` so an Agent knows exactly what to do next.

| Tool | Arguments | What it does / returns |
| --- | --- | --- |
| `memory_remember` | `statement`, `sources` (1+ `file:` / `section:` / `symbol:` URIs), optional `policy: "grounded" \| "strict"` (default server policy), `claimId`, `validFrom`, `validUntil` | Resolves current source content, version and digest; upserts `sources`; proposes a claim. `grounded` confirms only if the live gate passes (otherwise fail-closed); `strict` always stores `candidate`. Returns `claimId`, `status`, `sources`, `eligible`, `blockers`, `nextActions`. |
| `memory_recall` | `query`, optional `limit` (1–50), `autoSync` (default `true`) | Optionally runs incremental Git sync first, then FTS5 BM25 retrieval through the **live** gate. Returns `{ hits, staleHints, syncSummary, nextActions }`. Only `hits` are usable memory. `staleHints` are strictly `{ claimId, status, blockers }`; `nextActions` tell the Agent which file/symbol to re-read and to call `memory_reconcile`. |
| `memory_reconcile` | `mode: "preview" \| "apply" \| "refresh" \| "archive" \| "delete" \| "supersede"`, `claimId`, optional `sources`, `statement` (refresh), `replacementClaimId` (supersede), `receiptId` (delete) | `preview`: list source-driven transitions plus a non-leaking `pending`/stale summary (read-only). `apply`: persist `reconcile` (`needs_review` + `invalidatedAt`). `refresh`: re-resolve sources, `edit` with fresh refs/digest and optional replacement `statement`, then `confirm` under the live gate. `archive` / `delete`: retire an obsolete claim so it stops appearing in `staleHints`/`doctor`; `supersede`: retire it in favor of a live-eligible `replacementClaimId`. |
| `memory_explain` | `claimId` | Non-leaking eligibility diagnosis: `{ claimId, status, eligible, blockers, nextActions }`. No statement, source text, version or digest values. |
| `memory_status` | none | Scope health overview: `confirmed`, `candidate`, `needs_review`, `drifted`, `superseded`, `archived` counts, latest sync timestamp/head and suggested actions. |

Typical Agent loop: `memory_recall` → use only `hits` → if `staleHints` appear, re-read the listed sources → call `memory_reconcile { mode: "refresh", claimId }` only if the statement is still true → `memory_recall` again. `memory_reconcile` never runs automatically on a stale claim; a human or Agent must confirm after reading the new source.

---

## CLI cheat sheet

| Command | Purpose |
| --- | --- |
| `kairos init` | Create `<repo>/.kairos/memory.db`; print `.gitignore` hint and copy-paste Claude Code / Cursor / Codex MCP config. |
| `kairos remember "<statement>" --source <uri> [--source <uri>...] [--policy grounded\|strict] [--claim-id <id>]` | Record a fact bound to exact source URIs. `grounded` (default) confirms via live gate; `strict` stores a candidate. |
| `kairos sync [--all]` | Incremental Git sync (`--all` scans all tracked files at the configured granularity); prints drift summary. |
| `kairos recall <query> [--limit N] [--no-sync] [--json]` | Terminal search with separate **Eligible Hits** and **Stale Hints** sections. Auto-syncs by default. |
| `kairos reconcile preview\|apply\|refresh\|archive\|delete\|supersede <claimId> [args] [--json]` | Preview drift, mark drifted claims `needs_review`, refresh + reconfirm one claim after re-reading its source (`--source`, `--statement`), archive/delete obsolete claims (`--receipt-id`), or supersede with a replacement claim id. |
| `kairos inspect <claimId> [--json]` | Full local view: status, statement, immutable historical refs, validity, persisted transition history, live eligibility and blockers. |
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

`candidate` → `confirmed` → (`needs_review` after edit/drift) → `confirmed`; plus `superseded`, `archived`, `trashed`, `purged`. Commands: `confirm`, `edit`, `supersede`, `archive`, `delete`, `upsert_source`, `propose_claim` (`strict` | `grounded`) and `reconcile`. Every write is an idempotent adapter command with receipt validation and post-write verification.

### Architecture and milestones

- **M1 core:** pure TS kernel, lifecycle/provenance validation, dual-channel `{ hits, staleHints }`, generic `StoragePort` adapter, receipts, `onTrace` hooks, `ProtocolFlags`.
- **M2 storage & retrieval:** `SqliteMemoryStore` (versioned `schema_migrations`, canonical `scopes`/`sources`/`claims`/`commands`/`receipts` + derived `claims_fts`), bigram/unigram literal tokenizer for code identifiers and short Chinese words, BM25 ranking, candidate-local `evaluateCandidateClaims` (equivalent to the full kernel gate), `RetrieverPort` / `SqliteFtsRetriever` / `HybridRetriever` (RRF).
- **M3 code provenance:** `src/code-provenance/` resolvers, `GitWorkspaceSyncer` (HEAD/status/diff incremental sync, `git:<sha>` and `dirty:<sha>:<mtime>` versions, file/symbol invalidation, `git mv` handling), `createWorkspaceMemory`.
- **M4 agent surface:** `src/mcp/server.ts` (`kairos-mcp`), `src/cli/index.ts` (`kairos`), shared `WorkspaceMemoryService`, JSONL trace sink (`createJsonlTraceSink`), publish-ready package (`bin`, `exports`, `files`, `engines`, `prepublishOnly`) and Node 22/24 CI workflow.

### SQLite schema (current)

Versioned via `schema_migrations` (v1 canonical tables + FTS5; v2 revision triggers; v3 transitions + workspace metadata):

| Table | Purpose |
| --- | --- |
| `scopes (id PK, state)` | Explicit scope boundary. |
| `sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at, PK(scope_id,id))` | Current source state only. |
| `claims (row_id, scope_id, id, statement, status, source_version, source_digest, source_refs_json, validity, transitions_json, timestamps, UNIQUE(scope_id,id))` | Canonical claims with immutable historical refs. |
| `commands`, `receipts` | Idempotent command receipts and lifecycle deletion receipts. |
| `claims_fts` (FTS5) | Disposable derived candidate index; `rowid` mirrors `claims.row_id`. |
| `search_index_state` + triggers | Detect stale/poisoned derived FTS and rebuild before retrieval. |
| `workspace_meta` | Per-scope operational metadata (latest sync timestamp/summary). |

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

GitHub Actions (`.github/workflows/ci.yml`) runs the same typecheck/build/test/pack checks on Node 22 and 24.

`npm test` builds the package, compiles the TS tests and runs **136 tests**:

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
- Durability is verified by disk reopen tests, not crash-recovery or multi-writer concurrency testing. No remote Git sync, hosted service, LLM extraction or semantic search is bundled.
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
SPEC.md                   V2 protocol specification (M1–M4)
PROVENANCE.md             source identity, extraction and data classification
```

## Provenance and license

The original V1.1 public snapshot was derived from the author's private Kairos project. V2 M1–M4 continue from that public research slice; all examples and tests use synthetic or generated data. See [PROVENANCE.md](PROVENANCE.md) for included/excluded scope and data classification.

[MIT](LICENSE). Runtime dependency: `@modelcontextprotocol/sdk` (MCP layer only, with its transitive packages); core/storage/code-provenance use Node built-ins only. No downloaded datasets or third-party source bundles are included.

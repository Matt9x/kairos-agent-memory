# Kairos Public Specification — V2 with local review extensions

## 1. Purpose

Kairos is a research prototype for **provenance-aware long-term memory eligibility** in long-running agents.

The central question is

> **When should a previously stored claim still be eligible for retrieval?**

Kairos treats stored memory as non-authoritative. A claim may remain present in storage while becoming ineligible because its supporting source changed, disappeared, expired, became hidden, or no longer matches the historical source reference recorded for that claim.

The M1–M4 baseline defines a typed TypeScript core, a storage-port adapter with receipts, SQLite with FTS5, Git workspace tracking, and CLI and MCP access. Section 19 describes the local candidate extensions. The public project excludes the private application, hosting, remote Git sync and model-backed judgment.

## 2. Core Principle

A stored claim MUST NOT become retrievable merely because it exists in memory or in an index.

Retrieval eligibility MUST be recomputed from:

1. the claim's explicit lifecycle state;
2. its persisted historical source references;
3. the current state of those sources;
4. scope and validity constraints.

A derived search index is therefore **non-authoritative**. It may accelerate candidate discovery, but it MUST NOT override live eligibility checks.

## 3. Terms and V2 Naming

### 3.1 Scope

All operations occur within one explicit active context scope identified by `scopeId`. Scopes are persisted in the canonical `scopes` table/collection; sources and claims in `sources` and `claims`.

Rows from another scope MUST NOT be silently projected into the active scope.

### 3.2 Source

A source is a current observation record within one explicit scope.

The public representation includes at least:

- `id`
- `scopeId`
- `content`
- `sourceVersion`
- `sourceDigest`
- `visibility` (for example `active`, `deleting`, `trashed`)
- optional validity markers `validFrom`, `validUntil`, `invalidatedAt`

`sourceDigest` is an opaque digest token supplied by the caller. The protocol accepts a non-empty string or explicit `null`; it does not require a particular hashing algorithm. An absent field (`undefined`), empty/whitespace string, or non-string/non-null value MUST fail closed.

`sourceDigest: null` is valid only when the field is explicitly present as `null`.

### 3.3 Historical source reference

A historical source reference records the source identity that a claim depended on at the time it was persisted:

```text
{
  sourceId,
  sourceVersion,
  sourceDigest
}
```

Historical refs are immutable facts about the past. They MUST NOT be reconstructed from the current source row, and operations such as source upsert or reconciliation MUST NOT rewrite them.

### 3.4 Claim

A claim is a memory statement with an explicit lifecycle state and one or more persisted historical source references.

Lifecycle states:

- `candidate`
- `confirmed`
- `needs_review`
- `superseded`
- `archived`
- deletion states `trashed` / `purged`

A claim also carries `scopeId`, `statement`, `sourceVersion`, `sourceDigest`, validity markers, `createdAt`, `updatedAt`, and optional transition history.

### 3.5 Current source state

Current source state is the source record available at query, write, or reconciliation time. It is compared against historical refs. It is never allowed to rewrite them implicitly.

## 4. Persistence Invariant

For every persisted claim, the storage projection MUST preserve the complete historical source refs required for later comparison.

In the public adapter this is represented through `source_refs_json`.

A conforming persisted ref MUST contain:

- non-empty `sourceId`;
- non-empty `sourceVersion`;
- present `sourceDigest` whose value is a non-empty string or explicit `null`.

The ref collection MUST be non-empty, MUST NOT be sparse, and MUST NOT contain duplicate `sourceId` values.

Missing, malformed or duplicate historical refs MUST fail closed. A loader MUST NOT repair missing provenance by looking up the current source and guessing what the old version or digest must have been.

Canonical projections reject duplicate source IDs, duplicate claim IDs and cross-scope rows before projection.

## 5. Source-Drift Invariant

Let a confirmed claim persist a historical reference:

```text
e1 @ v1 / d1
```

If the current source later becomes:

```text
e1 @ v2 / d2
```

then the claim's historical ref remains:

```text
e1 @ v1 / d1
```

and the current source is compared independently.

The mismatch MUST make the stale confirmed claim ineligible for retrieval.

Formally, for each historical ref `r` and current source `s`:

```text
validSource(r, s) :=
  same scope
  AND source exists and is active
  AND s.id == r.sourceId
  AND s.version == r.sourceVersion
  AND s.digest == r.sourceDigest
```

A claim is source-valid only if every required historical ref is valid against the corresponding current source.

## 6. Claim Eligibility

A claim is retrieval-eligible only when all applicable conditions hold:

```text
eligible(claim) :=
  correct active scope
  AND claim is visible / active
  AND claim lifecycle state is confirmed
  AND claim validity interval permits retrieval   // [validFrom, validUntil)
  AND claim has non-empty, well-formed historical source refs
  AND every historical ref matches a current valid source
```

Validity windows are half-open `[validFrom, validUntil)`. Timestamps MUST be canonical ISO UTC strings ending in `Z` with millisecond precision. An `invalidatedAt` marker of any non-null value blocks eligibility.

`confirmed` is potentially retrievable; it is not sufficient by itself.

`candidate`, `needs_review`, `superseded`, `archived`, `trashed` and `purged` are not normal retrieval states.

## 7. Lifecycle and Command Semantics

All write-path transitions are expressed as pure commands applied to an immutable snapshot, and through the persistence adapter as idempotent command receipts.

### 7.1 Command set

| Command | Payload | Semantics |
| --- | --- | --- |
| `confirm` | `claimId` | `candidate`/`needs_review` → `confirmed`, only if the live eligibility gate passes. |
| `edit` | `claimId`, `statement`, `sourceVersion`, optional explicit `sourceDigest`, optional refreshed `sources` | Moves an editable claim to `needs_review`; refreshed refs are validated against current sources. |
| `supersede` | `claimId`, `replacementClaimId` | Marks the claim `superseded`; replacement must itself be live-eligible. |
| `archive` | `claimId` | Marks the claim `archived`. |
| `delete` | `claimId`, `receiptId` | Routes through a deletion receipt and marks the claim `trashed` / hidden. |
| `upsert_source` | `source: { id, content, sourceVersion, sourceDigest, validFrom?, validUntil?, invalidatedAt? }` | Adds or updates a source in the current active scope. Never rewrites any claim's historical refs. |
| `propose_claim` | `claimId`, `statement`, `sourceVersion`, `sourceDigest`, `sources`, optional validity window, optional `confirmationPolicy` | Creates a new claim. `confirmationPolicy` defaults to `strict`. |
| `reconcile` | none (scope + time only) | Persists the effect of `reconcileMemorySources` as one idempotent command. |

All commands include `commandId`, `scopeId` and canonical `now`. Delete commands require `receiptId`.

### 7.2 Confirmation policies

`propose_claim` supports an explicit `confirmationPolicy: 'strict' | 'grounded'` (default `'strict'`):

- `strict`: the new claim is **always** persisted as `candidate`. It cannot enter retrieval until separately confirmed.
- `grounded`: the new claim may be persisted directly as `confirmed` **only if** all referenced sources and the claim itself pass the live eligibility gate (`claimBlockers`). If any blocker exists, the command MUST fail closed and throw; nothing is persisted.

`grounded` is not a bypass of the live gate, source refs, validity windows or scope isolation.

### 7.3 Confirmation, edit, supersession and archival

Confirmation is explicit. Kairos does not infer semantic truth from source text.

Editing a confirmed claim does not preserve confirmed status automatically. A confirmed claim that is edited moves into `needs_review` and must be explicitly refreshed / reconfirmed before becoming eligible again.

Superseded and archived claims remain part of state history but are excluded from normal retrieval.

### 7.4 Reconciliation

`reconcileMemorySources` / the persisted `reconcile` command rechecks current sources for visible claims in the active scope.

Affected `candidate`, `confirmed` and `needs_review` claims (the latter only when it has no `invalidatedAt` yet) move to `needs_review` and receive `invalidatedAt` (preserving an earlier invalidation timestamp if already present).

Reconciliation does not rewrite history to make old provenance agree with new source state.

### 7.5 Persistence receipts and idempotency

Every adapter command is recorded against a `commandId` and returns `{ command, status: 'persisted' | 'trashed' }`.

On retry with the same `commandId`:

- the stored receipt MUST match the normalized command exactly;
- the adapter MUST re-read the scoped projection and verify the command's effect is still present;
- no second native write may occur.

A writer that reports success without applying the requested canonical change MUST fail closed with a persistence error.

## 8. Retrieval Semantics

### 8.1 Candidate matching

The public snapshot uses literal lexical matching for normal retrieval. It does not claim semantic retrieval quality.

### 8.2 Dual-channel result

`searchMemory` returns:

```text
{ hits: MemorySearchHit[], staleHints: StaleClaimHint[] }
```

- `hits` contains **only** `confirmed` claims that pass the live eligibility gate, literal candidate matching and live text re-check. Semantics match V1.1.
- `staleHints` collects visible claims in the active scope that match the query candidates and are blocked by source drift or validity, and that are either:
  - currently `confirmed`, or
  - already marked `needs_review` with an `invalidatedAt` marker (source-drift reconciliation state).

### 8.3 Non-disclosure invariant for diagnostics and stale hints

Eligibility diagnostics and stale hints MUST NOT output claim statements, source contents, source versions or digest values.

Each stale hint has strictly the shape:

```text
{
  claimId,
  status,      // 'confirmed' | 'needs_review'
  blockers: Array<{ code, sourceId? }>
}
```

`blockers` may only contain `code` and, when already known from the claim's historical ref, `sourceId`.

Foreign-scope claims, hidden/deleting claims, `trashed`/`purged` claims and unconfirmed `candidate` claims MUST NOT enter `staleHints`. Missing, hidden, deleted and foreign records must be indistinguishable in diagnostics.

### 8.4 Non-authoritative indexes

An index is disposable derived state.

A stale index MUST NOT make stale memory retrievable if the current source state has changed.

The implementation rechecks current source content and eligibility before returning matches. Rebuilding from canonical state MUST NOT resurrect deleted or hidden claims.

## 9. Scope Isolation and Hidden Records

All public memory operations occur within one explicit active scope (`scopeId`).

- Rows from another scope MUST NOT be silently projected into the active scope.
- Duplicate source IDs or claim IDs in a canonical projection MUST fail closed rather than being silently overwritten by map construction.
- Records hidden by a valid deletion receipt (`deleting` / `trashed` targets) are filtered from reads, diagnostics, retrieval and stale hints consistently.
- A hidden scope returns `SCOPE_HIDDEN`.
- Malformed receipts (unknown table, duplicate targets, conflicting active receipts, retained purged targets) fail closed with `CANONICAL_PROJECTION_INVALID`.

## 10. Persistence Adapter Contract

The public persistence adapter assumes a caller-owned storage port (`MemoryStoragePort`):

- `readMemoryScope({ scopeId })` returns the raw scoped projection:
  `{ scope, sources, claims, receipts }` with snake_case row columns.
- `lookupMemoryCommand({ scopeId, commandId })` returns a stored command receipt if any.
- `persistMemoryCommand({ commandId, scopeId, command, desiredClaims, desiredSources })` atomically persists the complete desired rows for created/changed claims or sources and stores the receipt.
- `trash({ commandId, scopeId, command, receiptId, claimId })` creates a lifecycle deletion receipt and stores the command receipt.

The adapter:

- validates command shape before contacting the port (`COMMAND_INVALID`, `COMMAND_ID_REQUIRED`, `RECEIPT_ID_REQUIRED`);
- validates the scoped projection and historical refs (`CANONICAL_PROJECTION_INVALID`);
- applies the pure core command to the projection;
- writes only the changed canonical rows;
- validates the writer's receipt (`COMMAND_RECEIPT_INVALID`);
- re-reads and verifies the observed post-write state against the intended result (`COMMAND_NOT_APPLIED`), including every affected claim/source and preservation of unchanged rows;
- maintains disposable in-memory indexes.

The adapter does not provide a production database. The caller remains responsible for durable storage, transactions, correct source version/digest maintenance, receipt persistence, concurrency control, backup/crash recovery, and physical deletion semantics.

## 11. Fail-Closed Conditions

The public protocol rejects, rather than repairs or guesses through:

- missing historical refs;
- malformed or sparse historical refs;
- duplicate historical refs for one source ID;
- duplicate source IDs, duplicate claim IDs or duplicate scope IDs;
- malformed or absent digest values, including absent `sourceDigest` where an explicit digest is required;
- cross-scope projection leaks or cross-scope source updates;
- invalid lifecycle receipts or malformed command payloads;
- `grounded` proposals that fail the live eligibility gate;
- a writer reporting success without applying the requested state transition;
- retries whose stored receipt or current state does not match the command.

The design preference is explicit failure over silent state reinterpretation.

## 12. Trace Hooks and Reserved Ablation Types

`src/core/types.ts` defines:

- `TraceEvent` / `TraceSink`;
- `ProtocolFlags` with `gateMode` (`fail-closed`, `fail-closed-with-hints`, `off`), `retrievalMode` (`fts5`, `external`, `hybrid`), `confirmationPolicy`, and reserved `provenanceGranularity`.

Gate modes:

- `fail-closed-with-hints` (default): live gate for `hits`, plus non-leaking `staleHints`.
- `fail-closed`: live gate for `hits`, `staleHints` suppressed.
- `off`: benchmark ablation only; bypasses eligibility (never a supported production mode).

Retrieval modes:

- `fts5` (default for `SqliteMemoryStore`): local FTS5 BM25 candidates only.
- `external`: externally injected retriever candidates only.
- `hybrid` (default for `HybridRetriever` when external is configured): Reciprocal Rank Fusion of all configured retrievers.

The historical `ProtocolFlags.gateMode` values from M1 (`live`/`cached`/`disabled`) are superseded by the explicit fail-closed vocabulary above.

Optional `onTrace` hooks are supported by:

- `searchMemory(index, snapshot, { ..., onTrace? })`;
- `reconcileMemorySources(snapshot, { ..., onTrace? })`;
- `createMemoryPersistenceAdapter(port, { onTrace? })`.

When no sink is provided, no trace events are constructed. Trace events carry identifiers, statuses, blocker codes and counts only; they never carry claim statements or source contents.

## 13. Non-Goals

M4 does **not** implement or claim:

- remote Git synchronization, hosted/cloud memory or multi-writer concurrency;
- any native-addon SQLite binding (`better-sqlite3` / `sqlite3`); only Node's built-in `node:sqlite` + built-in FTS5 are used;
- semantic truth/entailment or automatic code-fact verification (refresh requires re-reading the source and an explicit Agent/user action);
- semantic entailment between source text and a confirmed claim;
- semantic negation understanding or automatic contradiction resolution;
- learned relevance ranking;
- trusted / signed attestations;
- real-provider integration, multimodal or embodied memory.

A confirmed claim means the caller explicitly confirmed it under the protocol; it does not mean Kairos proved the claim is semantically true.

## 14. Reference Conformance Scenarios

### Scenario A — confirmed and unchanged

```text
historical ref: e1@v1/d1
current source: e1@v1/d1
claim state: confirmed
```

Expected: source-valid and retrievable; no stale hint.

### Scenario B — source drift

```text
historical ref: e1@v1/d1
current source: e1@v2/d2
claim state: confirmed
```

Expected: not retrieval-eligible; `staleHints` reports `{ claimId, status: 'confirmed', blockers: [version/digest mismatch] }`; reconciliation moves the claim to `needs_review` with `invalidatedAt` and does not rebind provenance.

### Scenario C — malformed persistence

```text
source_refs_json missing, sparse, duplicated or missing sourceDigest
```

Expected: canonical projection fails closed.

### Scenario D — stale index

```text
index built when source = v1
afterward source becomes v2
```

Expected: index membership does not authorize return. Live eligibility rejects the stale claim.

### Scenario E — edited claim

```text
confirmed claim -> edited statement / source reference
```

Expected: explicit review / reconfirmation is required before retrieval eligibility returns.

### Scenario F — grounded proposal

```text
propose_claim(confirmationPolicy='grounded') against drifted/expired/hidden source
```

Expected: fails closed; nothing persisted. `strict` (default) persists only as `candidate`.

## 15. Research Interpretation

Kairos should be interpreted as a **protocol prototype**, not as a complete memory framework.

Its main implemented proposition is:

> **Historical provenance and current source state are separate facts, and retrieval eligibility depends on comparing them at query time, while diagnostics explain blocked memory without disclosing its payload.**

The current artifact demonstrates this proposition with deterministic offline tests and synthetic data. It does not establish novelty relative to every existing memory system, nor does it establish real-world retrieval quality.

## 16. M2 Local Storage Engine, Local Gate and Pluggable Retrieval

### 16.1 `SqliteMemoryStore` schema and pragmas

`src/storage/sqliteStore.ts` provides a zero-native-compile storage engine using a supported FTS5-enabled `node:sqlite` (`DatabaseSync`) and built-in FTS5. It supports disk paths and `:memory:`, and initializes:

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

Versioned schema migrations are recorded in `schema_migrations (version, name, applied_at)`:

- `version 1`: canonical tables
  - `scopes (id PK, state)`
  - `sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at, PK(scope_id, id), FK scope)`
  - `claims (row_id INTEGER PK AUTOINCREMENT, scope_id, id, statement, status, source_version, source_digest, source_refs_json, valid_from, valid_until, invalidated_at, created_at, updated_at, UNIQUE(scope_id, id), FK scope)`
  - `commands (scope_id, id, result, PK(scope_id, id))` — idempotent command receipts
  - `receipts (scope_id, id, status, targets_json, PK(scope_id, id))` — lifecycle deletion receipts
  - `claims_fts` — FTS5 virtual table `(scope_id UNINDEXED, claim_id UNINDEXED, tokens, tokenize='unicode61')`, rowid mirrors `claims.row_id`
- `version 2`: `search_index_state (scope_id, canonical_rev, indexed_rev)` plus triggers on `scopes`/`claims`/`sources` that advance `canonical_rev` on any canonical mutation. Queries detect `canonical_rev != indexed_rev` and rebuild the derived FTS rows for that scope before retrieval.
- `version 3` (M4): `claims.transitions_json` persists lifecycle transition records for `inspect`; `workspace_meta (scope_id, key, value, updated_at)` stores per-scope operational metadata such as the latest sync summary.

- `version 4` adds `claims.superseded_by` (nullable) and `claim_reviews`. The latter stores an ordered per-claim history of bound revisions with unique `(scope_id, command_id)` and `(scope_id, review_id)`, a reason, a timestamp and before/after snapshots.
- `version 5` restores missing replacement links for superseded claims using a unique persisted supersede command with matching scope, command ID, claim ID and update time. Both claims must exist and be visible in the same active scope. Existing links and review history are preserved. Exact retries still check that the replacement is eligible.

All adapter writes (`persistMemoryCommand`, `trash`) run in a single transaction with canonical table updates, FTS sync and `commands` receipt insertion. `rebuildSearchIndex(scopeId?)` discards and rebuilds FTS from canonical tables.

### 16.2 Tokenizer and BM25 ranking

To support English/code identifiers (`verifyToken`, `auth_middleware`, `src/auth.ts`) and short Chinese words (for example two-character `喝茶`/`散步`), the tokenizer normalizes text (NFKC, lower-case, whitespace removed) and projects code points into lowercase alphanumeric tokens:

- contiguous character bigrams, in order;
- unigrams for single-character queries.

A query chunk of length >= 2 is compiled into an FTS5 phrase over its consecutive bigrams; a single-character chunk uses a unigram token. Multiple chunks combine with `AND`. This exactly matches literal substring semantics (no per-language word segmentation); exact live eligibility is still rechecked by the gate. FTS5 results are ranked by `bm25(claims_fts)` (ascending rank = most relevant first) and converted to positive candidate scores; retrieval is no longer truncated by `claimId` lexicographic order.

`claims_fts` is a disposable derived candidate source. Deleting or poisoning it cannot authorize recall; the gate and candidate-local canonical projection remain authoritative.

### 16.3 Candidate-local loading and gate equivalence

`loadCandidateProjection(scopeId, claimIds)` batch-loads only:

- the candidate `claims` rows;
- the `sources` rows referenced by those claims (in the same scope);
- associated `receipts` targeting those claims/sources/scope;
- scope metadata.

`src/core/memoryCore.ts` exposes `evaluateCandidateClaims(projection, { scopeId, now, query, limit?, candidateIds?, onTrace? })`, reusing the exact `claimBlockers`/`sourceBlockers` and stale-hint logic of `searchMemory`. Local evaluation preserves scope isolation, deletion receipts, malformed-ref fail-closed behaviour, validity windows, drift blockers, non-leaking stale hints and `limit` semantics, and must produce the same hit/hint sets as the full-snapshot kernel (hit ordering may follow BM25/retriever rank rather than the full kernel's claimId sort).

### 16.4 Pluggable retrieval layer

`src/storage/retrieverPort.ts` defines:

```ts
interface RetrieverPort {
  retrieve(request: { scopeId: string; query: string; limit: number }):
    Promise<Array<{ claimId: string; score: number; method: string }>> | Array<{ claimId: string; score: number; method: string }>;
}
```

- `SqliteFtsRetriever`: delegates to `SqliteMemoryStore` FTS5 BM25 candidates.
- `HybridRetriever`: fuses multiple retrievers with Reciprocal Rank Fusion `score = sum(1 / (k + rank))` (default `k = 60`, 1-based ranks), then sends the fused candidate ids through `SqliteMemoryStore.gateCandidates` / `evaluateCandidateClaims`. External/vector candidates never bypass the live gate. `ProtocolFlags.retrievalMode` selects `fts5` / `external` / `hybrid`; `ProtocolFlags.gateMode` selects `fail-closed-with-hints` / `fail-closed` / `off`.

### 16.5 M2 Evidence

- Disk reopen restores historical refs, command receipts, deletion receipts, FTS5 retrieval and reconciled state.
- Complex local-vs-full equivalence fixture (multi-scope, multi-source, drift, expiry, receipts, malformed refs, stale/polluted FTS rows) matches full-snapshot `searchMemory` for hits and stale hints with zero dirty-read leaks.
- Hybrid RRF test blocks expired/cross-scope/drifted/candidate/hidden candidates from a deliberately polluted external vector retriever and reports accurate stale hints.
- 50,000-claim real disk SQLite benchmark asserts FTS5 + local gate p95 latency < 30 ms and logs actual metrics.

## 17. M3 Code/Document Provenance and Git Workspace Sync

### 17.1 Source URI levels

All code/document source ids are repository-relative POSIX paths with strict validation (no absolute paths, drive prefixes, backslashes, `.`/`..` segments, duplicate separators or fragments on file URIs; `..` cannot escape repo root):

- L1 `file:<relpath>` — whole file.
- L2 `section:<relpath>#<heading-slug>` — Markdown section; nested heading paths disambiguate same titles, e.g. `section:docs/auth.md#auth/token-refresh`. Duplicate siblings receive deterministic `-1`, `-2` suffixes.
- L3 `symbol:<relpath>#<SymbolPath>` — code symbol, e.g. `symbol:src/auth.ts#AuthService.verifyToken`, `symbol:app/auth.py#verify_token`.

### 17.2 Deterministic digests

- L1: sha256 of raw file content after CRLF/CR → LF newline normalization.
- L2: sha256 of only the target section body (ATX headings outside fenced code blocks; each section's body ends at the next ATX heading of any level, so sibling/child changes do not invalidate it).
- L3: sha256 of the extracted symbol slice after stripping comments and normalizing insignificant whitespace. JS/TS uses a deterministic lexical scanner aware of strings, template literals (including nested `${}`), regex literals, line/block comments and balanced braces; Python uses indentation-based blocks with docstring/triple-string and `#` comment handling. The v3 lexical policy distinguishes selected significant whitespace, TypeScript assertion/update boundaries and multiline literals. Python symbol ranges include complete preceding decorator statements. Only the normalized slice is compared. Changes outside the slice or beyond the lexical scanner can affect program semantics.

`SymbolExtractorPort` abstracts extraction so a future tree-sitter backend can replace the built-in extractor; `listSymbols(relpath, content)` exposes discoverable symbol paths. Empty/whitespace-only files and Markdown headings with empty bodies are not addressable sources: resolvers return `null`, discovery excludes them, and `applySourceSync` rejects empty source content before writing. `resolveRepoPath` verifies both lexical and real paths so symlinks cannot escape the repository root.

### 17.3 Git workspace sync invariants

`GitWorkspaceSyncer` incrementally reconciles current `sources` rows against a Git working tree using `git rev-parse HEAD`, `git status --porcelain -z`, `git diff --name-status -z -M` and the locally tracked sources plus claim historical refs:

- `sourceVersion` is `git:<shortSha>` for clean files or `dirty:<shortSha>:<mtimeMs>` for working-tree changes.
- Only changed/renamed/untracked files and already tracked/referenced files are scanned; `.git`, `.kairos`, `node_modules`, `dist`, `dist-test`, `build`, `coverage`, etc. are ignored.
- Unchanged target digest does **not** bump `sourceVersion` (preventing false invalidation on unrelated commits); changed digest updates content/version/digest; vanished files, headings, symbols or renamed-away paths get `invalidated_at` set so claims fail closed with `source-invalidated` (or `source-unavailable`).
- Sync never rewrites any claim's historical refs.
- Returns `SyncSummary` (`scannedFiles`, `updatedSources`, `removedSources`, `driftedClaimIds`, `durationMs`, plus diagnostics) and emits trace events.
- `createWorkspaceMemory` / `syncWorkspaceSources` compose `SqliteMemoryStore` + adapter + `GitWorkspaceSyncer` with `provenanceGranularity: 'file' | 'section' | 'symbol'`.

## 18. M4 MCP Server, CLI, Trace Export and Packaging

### 18.1 MCP stdio transport and purity

`src/mcp/server.ts` exposes a standard MCP server over stdio using the official `@modelcontextprotocol/sdk` low-level `Server` and `StdioServerTransport`:

- `stdout` carries **only** newline-delimited JSON-RPC 2.0 frames. Every diagnostic, warning and accidental `console.*` call is redirected to `stderr`; startup/tool failures are structured tool results or JSON-RPC errors, never plain stdout text.
- Runtime requires a build with SQLite FTS5, Node.js `^22.16.0 || >=24.0.0`. A probe opens an in-memory SQLite database first. Unavailable FTS5 raises `SQLITE_FTS5_REQUIRED` before opening a workspace file.
- Defaults: `--repo <cwd>`, database `<repo>/.kairos/memory.db`, scope `workspace`, policy `grounded`, discovery granularity `file`. Flags/env: `--repo`/`KAIROS_REPO`, `--db`/`KAIROS_DB`, `--scope`/`KAIROS_SCOPE`, `--policy`/`KAIROS_POLICY`, `--trace-file`/`KAIROS_TRACE_FILE` (alias `--trace`/`KAIROS_TRACE`), `--granularity`/`KAIROS_GRANULARITY`.
- `src/core/`, `src/storage/` and `src/code-provenance/` remain free of third-party runtime dependencies; the SDK is imported only by the MCP layer.
- Tools never treat derived candidates as authoritative; `memory_remember`/`memory_reconcile` write through the same persistence adapter and command receipts as the library.

### 18.2 MCP tool contract

All five tools return both a JSON text block and matching `structuredContent`:

| Tool | Inputs | Result / guidance |
| --- | --- | --- |
| `memory_remember` | `statement`, `sources[1+]`, optional `policy: 'grounded' \| 'strict'` (default server policy), `claimId`, `validFrom`, `validUntil` | Resolves current workspace sources, computes version/digest, upserts `sources`, proposes a claim. `grounded` confirms only if the live gate passes (fail-closed otherwise); `strict` stores `candidate`. Returns `claimId`, `status`, `sources`, `eligible`, `blockers`, `nextActions`. |
| `memory_recall` | `query`, optional `limit` (1–50), `autoSync` (default `true`) | Runs incremental `GitWorkspaceSyncer.sync()` when enabled, then FTS5 + candidate-local live gate. Returns `{ hits, staleHints, syncSummary, observation, nextActions }`. `staleHints` are non-leaking `{ claimId, status, blockers }`; `nextActions` instruct the Agent to re-read listed files/symbols and call `memory_reconcile mode="refresh"`. |
| `memory_reconcile` | `mode`, optional `claimId`, `sources`, `statement`, `reviewId`, `reason`, `commandId`, `replacementClaimId`, `receiptId` | `preview` reads the stored projection. `apply` syncs and marks drifted claims for review. `suggest` takes one symbol URI. `review` binds an explicit proposal. `refresh` accepts its review ID. `archive`, `delete` and `supersede` retire a claim. |
| `memory_explain` | `claimId` | Returns stored `status`, `eligible`, `blockers`, `observation`, `nextActions` for one claim. Never returns statement, source content, version or digest values in diagnostics. |
| `memory_status` | none | Returns scope counts (`confirmed`, `candidate`, `needs_review`, `drifted`, `superseded`, `archived`), latest sync timestamp and summary, and suggested next actions. |

### 18.3 CLI and trace export

`src/cli/index.ts` (bin `kairos`) shares `WorkspaceMemoryService` with the MCP server:

- `kairos init` — creates `<repo>/.kairos/memory.db`, reminds the user to add `.kairos/` to `.gitignore`, and prints copy-paste MCP config for Claude Code (`.mcp.json`), Cursor (`.cursor/mcp.json`) and Codex (`~/.codex/config.toml`).
- `kairos remember <statement> --source <uri> [--source <uri>...] [--policy grounded|strict]` — records a memory through the same path as `memory_remember`.
- `kairos sync [--all]` — incremental Git sync with drift summary.
- `kairos recall <query> [--limit N] [--no-sync]` — terminal search with separate `Eligible Hits` and `Stale Hints` sections; stale hints never print statements, versions or digest values.
- `kairos reconcile preview|apply|suggest|review|refresh|archive|delete|supersede [claimId]` — reconcile/retirement flow; `refresh` supports `--source` and `--statement` and performs read-source-then-refresh confirmation only on explicit invocation; `archive`/`delete` retire obsolete claims.
- `kairos doctor [--strict] [--no-sync]` — lists every currently unavailable active claim (`drifted`, `pending`, `blocked`) with non-leaking blocker codes and sourceIds. Clean exits 0; issues exit 0 unless `--strict`, which exits non-zero for CI/git hooks.
- `kairos inspect <claimId> [--history]` displays stored status, statement, historical source refs, validity, transitions and eligibility. `--history` adds local review records for visible claims.
- `reconcile` mode idempotency: `delete` with a caller `commandId` returns the persisted idempotent result even though the claim is hidden by its deletion receipt; `refresh` clears `invalidatedAt` through an edit even when sources were rolled back to the original ref; incremental FTS updates never advance `indexed_rev` when the derived index was already dirty before the write.
- `--trace-file` is an alias of `--trace`; `KAIROS_TRACE_FILE` takes precedence over `KAIROS_TRACE` for both CLI and MCP.
- Global `--trace <file.jsonl>` appends each `TraceEvent` as one JSON object per line with an added `timestamp`; events cover sync, command application, search, stale hints, reconcile, doctor and CLI/MCP tool calls. Trace write failures never break memory operations.

### 18.4 Packaging

The local package candidate identifies itself as `kairos-agent-memory@0.3.0-dev.0`.

- `bin`: `kairos -> ./dist/cli/index.js`, `kairos-mcp -> ./dist/mcp/server.js`; both source entrypoints begin with `#!/usr/bin/env node` and the build marks the emitted files executable.
- `files`: `dist`, `README.md`, `SPEC.md`, `LICENSE` (tests, fixtures, examples, trace files and workspace databases are never packed); `prepublishOnly` runs the build + test suite; `.github/workflows/ci.yml` runs typecheck/build/tests/pack on Node 22 and 24.
- `exports`: `.` (library), `./mcp` (server), `./cli` (CLI), `./package.json`; `types` points at `dist/index.d.ts`; `engines.node` is `^22.16.0 || >=24.0.0`.
- Runtime dependency: `@modelcontextprotocol/sdk` only (used by the MCP layer). Dev dependencies remain `typescript` and `@types/node`.

## 19. Review, evidence, and local operation in 0.3.0-dev.0

### 19.1 Observation boundary

`recall` and `doctor` sync first by default. Their explicit opt-outs, `preview`, `status`, `explain` and `inspect` read the stored projection. The `observation` object identifies the basis (`workspace_sync` or `stored_projection`), check time and last recorded workspace sync. A stored decision may be older than the files on disk. `apply` syncs before reconciliation. `supersede` rechecks the replacement after syncing. Unavailable or stale replacements leave the old claim in place.

The workspace service excludes its configured database, SQLite sidecars and active trace destination from ordinary evidence tracking. Avoid placing runtime files in tracked source directories. Keep traces local. They may contain file names, identifiers and timing metadata. Never treat a trace as authorization, a statement of semantic truth or proof that an agent used a claim.

### 19.2 Protected refresh

1. Call `memory_reconcile` with `mode: "review"`, an active `claimId`, the proposed `statement` and optionally the entire proposed `sources` array. Omission retains existing source IDs. An explicit array must be nonempty with unique URIs. This operation observes disk and the local projection without updating either. It returns `reviewId`, the required, added and removed source IDs, and review guidance. It does not return old claim or source text.
2. Inspect the current authorized files and any necessary dependencies. If a claim is obsolete, retire or replace it. For a verified proposal use `mode: "refresh"`, repeat the proposal, add the `reviewId`, and supply a nonempty `reason` when the evidence set changes. Supply a stable `commandId` to support exact retry. Review IDs identify observations. They are neither signatures nor proof of human approval.
3. The observation binds the workspace and database location, scope, current claim snapshot, preceding review, proposed statement and ordered references including versions and digests. Changed observations abort with `REVIEW_CHANGED` or `SOURCE_UNAVAILABLE`. An invalid command cannot silently switch from bound to unbound refresh. Re-read before starting another review.
4. Current-source tracking can commit independently to keep stale evidence blocked. An immediate SQLite transaction then rechecks the prior claim, preceding revision and source observations. It applies any required edit and confirmation under the existing command and eligibility checks. It verifies results, command receipts and the audit insert before commit. If the write fails, no new claim revision, partial edit, audit, command or associated FTS update from that transaction may survive. A no-op review also records a revision and advances the chain.
5. A matching retry of the latest bound command verifies the stored result, proposal, reason and sources. It returns `replayed: true` without a second write. A changed history requires a fresh review. `inspect --history` is a local, explicit request for sensitive snapshots. Deleted or hidden claims have no visible revision history. Lifecycle deletion is a visibility boundary. Database rows, backups and old command receipts can retain content. There is no physical erasure guarantee.

`--require-review` rejects an unbound refresh for the CLI invocation or MCP server. The equivalent constructor option is `requireReview: true`. This policy is independent of the initial confirmation policy. `grounded` can still confirm an initially incorrect statement. Use `--policy strict` for initial candidates. The backward-compatible same-source refresh path reports `reviewBound: false` and keeps its separate edit and confirm commands. It does not create a verified revision. Source additions or removals always require bound review in this workspace service.

SQLite atomicity does not lock the filesystem. Each source is observed separately. A writer changing a file after the final read, a swap between observations, incomplete dependency coverage and multiple independent writers remain outside the guarantee. Default synchronized recall is still necessary.

### 19.3 Suggestions, normalization and migration

`memory_reconcile` with `mode: "suggest"` takes a single symbol URI in `sources`. It returns `suggested`, `none` or `abstained` plus IDs and an optional reason. The built-in policy handles only simple same-file named JS/TS calls. A developer-only TypeScript compiler comparison is available in the source checkout. Neither provides a complete dependency graph or modifies eligibility. The lexical policy `kairos-lexical-v3` changes digests for ambiguous old slices. An upgrade can intentionally require review even when the source file did not change.

The workspace service binds each disk scope to the physical directory identity. Prepare and verify a backup of the complete database and associated workspace first. A nonempty unbound legacy scope requires `init --adopt-unbound-scope` in its verified original directory, or the corresponding constructor option. Different bound roots cannot adopt one another. Shut down old clients before migration. Do not downgrade a changed database in place. Restore the verified copy separately for rollback and account for intervening deletions. The marker protects against accidental reuse by participating clients. Lower-level APIs, direct SQL and old clients do not enforce it.

### 19.4 Release evidence

The exported `runStorageConformance` writes fixtures into two empty, active test scopes. Use only a disposable isolated backend. Run the supplied recovery, corruption, CLI, MCP, review and worktree tests in addition to conformance. Storage checks, syntactic call coverage, independent behavioral labels and agent outcomes answer different questions. No single local test or replay implies product readiness.

### 19.5 Optional IDE call host

The local preview reserves `kairos-ide-bindings-v1` for a private call registry. Normal workspace clients reject that scope. An opt-in editor starts the host with a trusted external interpreter and a separate local database. The host verifies physical workspace identity and reads one explicitly registered Python symbol again on each delivery. It does not add a general-purpose MCP tool, enable a background model or grant repository files authority over launch settings.

The historical receipt and the keyed plan are committed together. Eligible records may yield their previous example. An explicit binding change with a resolvable declaration returns only current call evidence. Source loss, ambiguity, corruption or retirement withholds the example. Reverting the source alone does not clear a recorded invalidation. A user may deliberately retire the record and register another one. A preview never updates the record. For precise input limits, syntax, warnings, side effects and examples, see [the local protocol](docs/host-python.md).

Subscriptions describe an instant in a particular editor. Consumers must withdraw stale displays and recheck before use. The VS Code preview verifies the active file identity, selection, saved-state and live binding around approval. There is no atomic lock across an external filesystem writer and a human editor. A valid binding is insufficient evidence of behavior or intent.

### 19.6 Directed review and evidence limits

The development-only JS/TS guide consumes an existing baseline review projection and one authorized file. It never opens the store, executes repository code or confirms a claim. A proposal requires explicit selection of a direct helper and agreement on the declaration boundaries. All current bindings remain in the proposal. Do not reuse the baseline review ID. Prepare a fresh review of the exact claim, statement and selected sources, supply a reason for changing the source set, then use the protected confirmation flow. The selection itself grants no authority. A held-out comparison where the helper is specified by the assertion measures conditional coverage only.

The default JS/TS callable boundary policy is now `kairos-js-callable-v8`. Its normalization policy is `kairos-lexical-v3`. Previously truncated, conflicting or ambiguous sources can require review after synchronization. Use matching database and repository snapshots for independent recovery tests. The historical M4, editor and release-cohort measurements remain bound to their specified revisions.

VS Code preview 0.2.4 additionally checks the owning function of a guarded selection. The guarded context API defaults to current-only when no intent is supplied. Explicit continuation requests still need a valid owner, a matching input set and an eligible prior. A role conflict blocks the guarded draft pending review. Workspace registration changes are serialized and a superseded local registration snapshot cannot authorize a fresh handoff. See [the controller's scope and recovery instructions](integrations/vscode/README.md). The two completed project studies measured earlier builds.

The three `lab_*` tools in the isolated research runner are a limited, read-only task handoff. The IDE validates the returned proposal before a scripted test edit. They are not added to the default MCP server. The two-client direct tests exercise the existing standard tools with separate temporary authorization and observe each client's actual returned results.

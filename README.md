# Kairos — Provenance-Aware Long-Term Memory for LLM Agents

## At a Glance

- **Problem:** Confirmed memory can become stale when its source changes or disappears.
- **Mechanism:** Claims persist historical source refs; current sources are compared independently for live eligibility.
- **Artifact:** A typed TypeScript memory core (`src/core/`), a zero-native-compile local SQLite storage engine using Node's built-in `node:sqlite` + FTS5 (`src/storage/`), a generic storage-port persistence adapter, a pluggable retrieval layer (FTS5 BM25 + RRF hybrid with external retrievers), a three-level code/document provenance engine + Git workspace syncer (`src/code-provenance/`), and an offline demo.
- **Try it** with `npm run demo -- --explain` to see why a confirmed memory stops matching and how non-leaking `staleHints` explain it.
- **Evidence** includes 123 offline tests (including 20,480 labelled eligibility combinations, disk reopen, local-vs-full gate equivalence, hybrid RRF blocking, and a 50,000-claim disk SQLite latency test with p95 < 30 ms; latest full-suite run p95 ~8 ms).

This is the **V2 M3** milestone: M1 core decoupling/write-path closure, M2 local SQLite storage/candidate-local gate/pluggable retrieval, and M3 fine-grained code/document provenance plus Git workspace incremental sync. The pure core has zero runtime dependencies and builds with TypeScript only; M2/M3 add no third-party runtime packages or native compilation. Remote Git synchronization and MCP servers remain out of scope.

## Overview

A long-running agent cannot safely treat every past observation as permanently valid memory. A statement may be uncertain when first recorded, contradicted later, or backed by a source that has changed or disappeared. Retrieval must consider those conditions as well as whether a phrase matches a query.

Kairos is a small research prototype for these rules. It maintains explicit claim states, checks source versions and digests, and returns only eligible memory records. All public examples and tests use synthetic or generated data.

## Research Question

**How should a long-running LLM agent maintain and retrieve memory when observations may become outdated, conflicting, or invalid?**

- **RQ1:** How should an agent distinguish confirmed memory from uncertain or invalidated observations?
- **RQ2:** How can provenance information affect whether a memory remains eligible for retrieval?
- **RQ3:** How should retrieval behave when a false recall may be more harmful than a missed recall?
- **RQ4:** How can persistent state support long-horizon agent behavior without treating all historical information as equally valid?

These questions motivate the implementation; the tests do not establish a new state-of-the-art method or answer them for real-world agents.

## Current Scope (V2 M1)

- Pure functions for claim confirmation, editing, supersession, archival, deletion, source upsert, claim proposal and reconciliation.
- Explicit `confirmationPolicy` for proposals: `strict` (default, always `candidate`) and `grounded` (direct `confirmed` only when the live eligibility gate passes, otherwise fail-closed).
- Provenance-aware memory eligibility within one explicit context scope (`scopeId`).
- Dual-channel retrieval `{ hits, staleHints }`: `hits` contains only live-eligible confirmed claims; `staleHints` explains blocked, query-matching previously confirmed or reconciled claims without disclosing payloads.
- Read-only explanations for individual decisions and previews of source reconciliation.
- Literal lexical retrieval, explicit manual source/evidence selection and index rebuild.
- A generic storage-port adapter that validates scoped projections, persisted historical source refs, command receipts and observed post-write state, including idempotent retry checks for every command.
- Reserved trace hooks (`onTrace?`) and `ProtocolFlags` types for future ablation experiments.
- `SqliteMemoryStore`: disk or `:memory:` SQLite store with WAL/FK/busy-timeout pragmas, versioned `schema_migrations`, canonical `scopes`/`sources`/`claims`/`commands`/`receipts` tables, a derived FTS5 `claims_fts` table, transactional writes and explicit `rebuildSearchIndex(scopeId)`.
- Candidate-local batch loading and pure `evaluateCandidateClaims`, mathematically equivalent to the full-snapshot kernel gate but loading only candidate claims, referenced sources, associated receipts and scope metadata.
- `RetrieverPort`, `SqliteFtsRetriever` (FTS5 BM25), and `HybridRetriever` (Reciprocal Rank Fusion over FTS5 + external/vector retrievers); all candidates pass the live gate. `ProtocolFlags` selects `retrievalMode` (`fts5`/`external`/`hybrid`) and `gateMode` (`fail-closed-with-hints` default, `fail-closed`, `off` for ablation only).
- Three-level source Ids and deterministic digests: `file:<relpath>`, `section:<relpath>#<heading-slug>` (nested heading paths, duplicate disambiguation, fenced-code aware), and `symbol:<relpath>#<SymbolPath>` (TS/JS/MJS and Python symbol extraction with comment stripping and whitespace normalization).
- `GitWorkspaceSyncer`: incremental sync using `git rev-parse HEAD`, `git status --porcelain`, `git diff`, tracked `sources` and claim refs; updates only current `sources` rows, invalidates vanished files/headings/symbols, never rewrites claim historical refs; emits `SyncSummary` and trace events.
- `createWorkspaceMemory` / `syncWorkspaceSources` compose `SqliteMemoryStore` + persistence adapter + `GitWorkspaceSyncer` with a `provenanceGranularity` policy (`file` / `section` / `symbol`).
- An offline JSON checkpoint example, a domain-neutral synthetic drift regression module, and synthetic tests.

The `scopeId` identifier defines a scope boundary. This milestone has no UI, provider integration, database service or application runtime.

## Architecture

```text
Source upsert + caller-supplied version/digest
  -> candidate claim with persisted historical source refs
  -> explicit confirm / edit / supersede / archive / delete
  -> source drift / validity check (live gate)
  -> lexical retrieval: hits + non-leaking staleHints
  -> explicit reconcile -> edit / confirm
  -> provenance-bearing records for downstream context

Caller-owned storage port (StoragePort) <-> memory persistence adapter
  SqliteMemoryStore (node:sqlite + FTS5)  or another StoragePort implementation
Persisted claim refs                     <-> current source rows for drift comparison

Pluggable retrieval candidates (FTS5 BM25 / external / hybrid RRF)
  -> candidate-local batch load (claims + referenced sources + receipts + scope)
  -> evaluateCandidateClaims (same claimBlockers/sourceBlockers as full kernel)
  -> { hits (BM25/RRF order), staleHints (non-leaking) }

JSON checkpoint demo                     <-> pure memory snapshot
```

Caller-owned storage owns transactions and receipt persistence. Confirmation remains an explicit caller/user/system action; Kairos does not infer confirmation from source text.

## Memory Lifecycle

| State | Meaning |
| --- | --- |
| `candidate` | Recorded claim awaiting confirmation; excluded from retrieval and `staleHints`. |
| `confirmed` | Potentially retrievable, subject to live scope, source and validity checks. |
| `needs_review` | Edited or reconciled claim requiring review; excluded from `hits` (reconciled instances with `invalidatedAt` may appear in `staleHints`). |
| `superseded` | Replaced claim; excluded from retrieval. |
| `archived` | Inactive claim; excluded from retrieval. |
| `trashed` / `purged` | Deletion states; excluded from retrieval, not proof of physical erasure. |

Write-path commands accepted by `applyMemoryCommand` and `createMemoryPersistenceAdapter`:

| Command | Purpose |
| --- | --- |
| `confirm` | Confirm a `candidate`/`needs_review` claim after the live gate passes. |
| `edit` | Edit a claim into `needs_review`, optionally with refreshed source refs. |
| `supersede` | Mark a claim `superseded` with a live-eligible replacement. |
| `archive` | Archive a claim. |
| `delete` | Trash a claim through a deletion receipt. |
| `upsert_source` | Add or update a source in the active scope without rewriting historical claim refs. |
| `propose_claim` | Create a new claim with `confirmationPolicy: 'strict' \| 'grounded'` (default `strict`). |
| `reconcile` | Persist source-driven review transitions and `invalidatedAt` markers under one idempotent receipt. |

## Provenance and Invalidation

Memory claims persist source refs as `{ sourceId, sourceVersion, sourceDigest }` records in `source_refs_json`. Reloading returns those historical refs exactly; the adapter never reconstructs them from current source rows. `upsert_source` updates current sources only and leaves every claim's historical refs untouched. The core then compares persisted refs with current sources independently: removed, changed, expired, invalidated or hidden sources make a previously confirmed claim ineligible, and `reconcile` / `reconcileMemorySources` moves affected claims to `needs_review` with `invalidatedAt`.

Every claim, source and historical ref needs an explicit digest: a non-empty string or explicit `null`. Missing (`undefined`), empty/whitespace strings and malformed values fail closed. Raw snapshots and storage projections reject duplicate claim/source IDs; historical refs must be a non-empty, non-sparse array with unique source IDs.

The adapter keeps a separate copy of the intended write when checking a writer's receipt and resulting state. On retries, verification is limited to the recorded command and current projection. The port owns transactions and rollback.

## Conservative Retrieval and Stale Hints

`searchMemory(index, snapshot, request)` returns:

```ts
{ hits: MemorySearchHit[], staleHints: StaleClaimHint[] }
```

- `hits`: strictly `confirmed` claims that pass the live eligibility gate and literal matching (same semantics as V1.1).
- `staleHints`: visible, in-scope claims that match query candidates and are blocked by source drift or validity, where the claim is currently `confirmed` or already marked `needs_review` with `invalidatedAt`.

Stale hints are non-leaking: each has strictly `{ claimId, status, blockers }`, where blockers contain only `{ code, sourceId? }`. They never include statements, source content, versions or digest values. Foreign, hidden, `trashed`/`purged` and unconfirmed `candidate` claims never enter `staleHints`.

Literal retrieval does not infer synonyms, aliases or corrected spelling. Unresolved contradictory confirmed claims can both be returned.

## Quick Start

Use **Node.js 22 or later** and npm. Run from the repository root.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npx tsc --noEmit
npm run build
npm test
npm run test:sqlite
npm run demo -- --explain
```

Additional focused scripts: `npm run test:store`, `npm run test:equivalence`, `npm run test:hybrid`, `npm run test:scale`, `npm run test:provenance`, `npm run test:git-sync`.

Only `typescript` and `@types/node` are dev dependencies; `dependencies` is empty. Built library output goes to `dist/` with declarations and source maps; test/example compilation goes to `dist-test/`. There is no native compilation (`better-sqlite3`/`sqlite3` are not used); the store uses Node 22+'s built-in `node:sqlite` and built-in FTS5.

## Offline Example

The synthetic walkthrough exercises the complete V2 M1 flow:

```text
upsert_source -> propose_claim -> confirm -> source drift
  -> searchMemory (hits=0 + staleHints) -> reconcile -> edit & confirm
```

Default output:

```text
source upserted: source-1@v1
candidate: 0 retrieval hits
confirmed: 1 retrieval hit
reloaded checkpoint: 1 retrieval hit
historical ref retained: source-1@v1
source changed: source-1@v2
stale confirmed claim: 0 retrieval hits
stale hint: claim-1 confirmed blocked by source-version-mismatch(source-1), source-digest-mismatch(source-1)
reconciled: needs_review, 0 retrieval hits
refreshed and confirmed: tea=0, water=1
```

`--explain` adds live eligibility and reconciliation preview lines. The example writes a temporary JSON checkpoint on the OS temp directory, reloads it, and removes it on exit. It is a synthetic walkthrough, not encrypted, transactional, concurrency-safe or crash-recovery storage.

## Inspect a retrieval decision

```ts
import {
  explainMemoryEligibility,
  previewMemoryReconciliation,
  reconcileMemorySources,
  searchMemory,
  buildMemoryIndex,
} from './src/core/memoryCore.js';

const scope = { scopeId: 'demo', now: '2026-09-15T00:00:00.000Z' };
const active = { scopeId: 'demo', visibility: 'active' as const, sourceVersion: 'v1' };
const snapshot = {
  scopes: [{ id: 'demo', state: 'active' }],
  sources: [{ ...active, id: 's1', content: 'Water', sourceDigest: 'd2' }],
  claims: [{
    ...active, id: 'c1', status: 'confirmed' as const, statement: 'Tea', sourceDigest: null,
    createdAt: scope.now, updatedAt: scope.now,
    sources: [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' }],
  }],
};

const decision = explainMemoryEligibility(snapshot, { ...scope, claimId: 'c1' });
console.log(decision.blockers); // [{ code: 'source-digest-mismatch', sourceId: 's1' }]
const result = searchMemory(buildMemoryIndex(snapshot), snapshot, { ...scope, query: 'tea' });
console.log(result.hits.length, result.staleHints.length); // 0 1
console.log(previewMemoryReconciliation(snapshot, scope).length); // 1
const reviewed = reconcileMemorySources(snapshot, scope);
console.log(previewMemoryReconciliation(reviewed, scope).length); // 0
```

`explainMemoryEligibility` returns `{ claimId, eligible, blockers }`. `previewMemoryReconciliation` returns one `{ claimId, from, to, blockers }` per pending source-driven change, in snapshot order. Both are read-only and never disclose payload fields.

## Tests

Run `npm test` for the full offline suite (123 tests) and `npm run test:sqlite` for the standalone legacy SQLite port smoke fixture (also included in `npm test`).

- `tests/memory-eligibility-matrix.test.ts`: 20,480 labelled combinations plus `staleHints` non-disclosure and `grounded` policy checks.
- `tests/sqlite-store.test.ts`: real temporary-directory disk write → close → reopen, verifying historical refs, command receipts, deletion receipts, FTS5 retrieval and reconciliation survival.
- `tests/local-vs-full-equivalence.test.ts`: multi-scope/multi-source dataset with drift, expiry, deletion receipts, malformed refs and stale/polluted FTS5 rows; asserts `SqliteMemoryStore` local gate results match full-snapshot kernel `searchMemory` with zero dirty reads.
- `tests/hybrid-retriever.test.ts`: deterministic RRF scoring/order, external vector retriever deliberately recalling expired/cross-scope/drifted/hidden/candidate claims (all blocked; accurate `staleHints`), and `fts5`/`external`/`hybrid` plus gate-mode switches.
- `tests/sqlite-scale.test.ts`: 50,000-claim real disk SQLite database; measures single FTS5 + local live gate latency p95 (asserts < 30 ms and logs actual metrics; latest full-suite run p95 ~8 ms, ~0.8 ms median).
- `tests/code-provenance-resolvers.test.ts`: URI canonicalization/path-escape defense, Markdown fenced-code/duplicate-heading/section-hash behavior, TS/JS/Python symbol extraction, and digest stability under comment/blank/unrelated-function changes vs logic/signature changes.
- `tests/git-workspace-sync.test.ts`: real temporary `git init` repository across 6 commit scenarios (symbol anchor hit → unrelated function change still hits → comment-only change still hits → target logic change fails closed with digest-mismatch hint → refreshed edit/confirm hits again → symbol removal invalidates with source-invalidated), plus `git mv` rename and file deletion/section discovery checks.

The synthetic drift regression in `src/core/metrics.ts` is domain-neutral: it keeps `measureRanking` (`recallAt10`, `precisionAt5`, `leakCount`, `highHarmCount`, `p95Ms`, `rebuildMs`) and exercises generic source drift, reconciliation and refresh without device-specific thresholds or personal-domain corpora.

## Project Structure

```text
src/core/types.ts               V2 strong types, commands, trace and protocol flags
src/core/lifecycle.ts           transitions, ISO UTC validation, validityIssue, canonicalTables
src/core/provenance.ts          ref/source validation and non-leaking sourceBlockers
src/core/memoryCore.ts          pure memory kernel, dual-channel search, trace hooks
src/core/persistenceAdapter.ts  generic StoragePort adapter, receipts and post-write verification
src/core/metrics.ts             measureRanking + domain-neutral synthetic drift regression
src/storage/sqliteStore.ts      SqliteMemoryStore: node:sqlite + FTS5 storage engine and local gate
src/storage/retrieverPort.ts    RetrieverPort, SqliteFtsRetriever, HybridRetriever (RRF)
src/storage/tokenizer.ts        FTS5 bigram-phrase/unigram projection for literal substrings
src/code-provenance/sourceUri.ts URI parsing/validation (file/section/symbol) and traversal defense
src/code-provenance/fileResolver.ts, markdownResolver.ts, symbolResolver.ts, resolver.ts
                                L1/L2/L3 resolvers, deterministic digests and symbol extraction
src/code-provenance/gitSync.ts   GitWorkspaceSyncer incremental Git workspace source sync
src/code-provenance/workspaceMemory.ts  createWorkspaceMemory / syncWorkspaceSources helper
src/index.ts                    unified exports
examples/offline-memory.ts      asserted synthetic checkpoint walkthrough
tests/                          TS tests compiled with tsconfig.test.json
SPEC.md                         V2 protocol specification (M1 + M2)
PROVENANCE.md                   source identity, extraction and data classification
```

## Current Limitations

- Research prototype; no production-readiness claim or real-user-data validation.
- M3 provides Git workspace source sync locally, but still does not include Git remote synchronization or an MCP server; durability is verified by offline reopen tests, not crash-recovery or multi-writer concurrency testing.
- FTS5 is a derived candidate source; local gate correctness and benchmark numbers are offline synthetic measurements, not production workload evidence.
- No real-provider evaluation, deployed LLM integration or long-duration agent run.
- The protocol verifies source identity/version/digest consistency, not semantic truth or entailment of a confirmed claim.
- No full lifecycle verification: physical erasure, backup recovery, concurrent updates, process-death recovery and scheduled expiry are not established.
- The storage-port contract depends on correct caller-owned provenance, invalidation, transactions and receipt persistence.
- Literal retrieval has no semantic negation handling, synonym understanding, automatic contradiction resolution or learned relevance ranking.
- Synthetic fixtures cannot establish real retrieval quality, target-device latency or generalization.
- Node.js 22+ is the intended runtime range; only the recorded environment was tested.

## Provenance

The original V1.1 public snapshot was derived from the author's private Kairos project. V2 M1, M2 and M3 continue from that public research slice. See [PROVENANCE.md](PROVENANCE.md) for included and excluded scope, synthetic-data classification, ownership authorization and source statement. Original private Git history and non-public operational material are not included.

## License

[MIT](LICENSE). No third-party package source, vendor bundle or downloaded dataset is included.

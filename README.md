# Kairos — Provenance-Aware Long-Term Memory for LLM Agents

## At a Glance

- **Problem:** Confirmed memory can become stale when its source changes or disappears.
- **Mechanism:** Claims persist historical source refs; current sources are compared independently for live eligibility.
- **Artifact:** A typed TypeScript memory core (`src/core/`), a generic storage-port persistence adapter, a domain-neutral synthetic drift regression module, and an offline demo.
- **Try it** with `npm run demo -- --explain` to see why a confirmed memory stops matching and how non-leaking `staleHints` explain it.
- **Evidence** includes 107 offline tests (including 20,480 labelled eligibility combinations) plus a separate 2-test in-memory SQLite smoke fixture.

This is the **V2 M1** milestone: core decoupling and write-path closure. The pure core has zero runtime dependencies and builds with TypeScript only. SQLite persistence engines, Git synchronization and MCP servers are intentionally out of scope for M1.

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
Persisted claim refs                     <-> current source rows for drift comparison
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

Only `typescript` and `@types/node` are dev dependencies; `dependencies` is empty. Built library output goes to `dist/` with declarations and source maps; test/example compilation goes to `dist-test/`.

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

Run `npm test` for the main 107-test offline suite (including the 20,480-combination eligibility matrix) and `npm run test:sqlite` for the 2-test optional in-memory SQLite fixture.

The eligibility matrix varies lifecycle state, visibility, scope, claim validity, source state, ref shape and source content against independently labelled expectations. It also verifies `staleHints` non-disclosure/exclusion rules and that `grounded` proposals never bypass the live gate. The SQLite fixture uses an isolated `:memory:` database with V2 tables `scopes`, `sources`, `claims`, runs read-only diagnostics with `PRAGMA query_only = ON`, and covers `upsert_source`, `propose_claim`, `reconcile`, deletion receipts and idempotent retries across adapter instances. It is a smoke fixture, not evidence about on-disk durability, crash recovery or concurrent writers.

The synthetic drift regression in `src/core/metrics.ts` is domain-neutral: it keeps `measureRanking` (`recallAt10`, `precisionAt5`, `leakCount`, `highHarmCount`, `p95Ms`, `rebuildMs`) and exercises generic source drift, reconciliation and refresh without device-specific thresholds or personal-domain corpora.

## Project Structure

```text
src/core/types.ts               V2 strong types, commands, trace and protocol flags
src/core/lifecycle.ts           transitions, ISO UTC validation, validityIssue, canonicalTables
src/core/provenance.ts          ref/source validation and non-leaking sourceBlockers
src/core/memoryCore.ts          pure memory kernel, dual-channel search, trace hooks
src/core/persistenceAdapter.ts  generic StoragePort adapter, receipts and post-write verification
src/core/metrics.ts             measureRanking + domain-neutral synthetic drift regression
src/index.ts                    unified exports
examples/offline-memory.ts      asserted synthetic checkpoint walkthrough
tests/                          TS tests compiled with tsconfig.test.json
SPEC.md                         V2 protocol specification
PROVENANCE.md                   source identity, extraction and data classification
```

## Current Limitations

- Research prototype; no production-readiness claim or real-user-data validation.
- M1 does not include a production persistence engine, SQLite persistence engine, Git sync or MCP server.
- No real-provider evaluation, deployed LLM integration or long-duration agent run.
- The protocol verifies source identity/version/digest consistency, not semantic truth or entailment of a confirmed claim.
- No full lifecycle verification: physical erasure, backup recovery, concurrent updates, process-death recovery and scheduled expiry are not established.
- The storage-port contract depends on correct caller-owned provenance, invalidation, transactions and receipt persistence.
- Literal retrieval has no semantic negation handling, synonym understanding, automatic contradiction resolution or learned relevance ranking.
- Synthetic fixtures cannot establish real retrieval quality, target-device latency or generalization.
- Node.js 22+ is the intended runtime range; only the recorded environment was tested.

## Provenance

The original V1.1 public snapshot was derived from the author's private Kairos project. V2 M1 continues from that public research slice. See [PROVENANCE.md](PROVENANCE.md) for included and excluded scope, synthetic-data classification, ownership authorization and source statement. Original private Git history and non-public operational material are not included.

## License

[MIT](LICENSE). No third-party package source, vendor bundle or downloaded dataset is included.

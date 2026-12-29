# Kairos Public Specification — V2 (M1 Core Decoupling & Write-Path Closure)

## 1. Purpose

Kairos is a research prototype for **provenance-aware long-term memory eligibility** in long-running agents.

Its central question is not whether an agent can store more information. It is:

> **When should a previously stored claim still be eligible for retrieval?**

Kairos treats stored memory as non-authoritative. A claim may remain present in storage while becoming ineligible because its supporting source changed, disappeared, expired, became hidden, or no longer matches the historical source reference recorded for that claim.

This document specifies the public **V2 M1** artifact: a typed TypeScript core with decoupled write-path commands, fail-closed diagnostics, non-leaking stale drift hints, and a generic storage-port adapter. It describes implemented invariants and boundaries; it is not a specification for the private Kairos product. SQLite persistence engines, Git synchronization and MCP servers are explicit non-goals for M1.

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
- `ProtocolFlags` with reserved fields `gateMode`, `confirmationPolicy`, `provenanceGranularity` (for future experiments; M1 always executes the live gate, supports both confirmation policies, and persists source refs).

Optional `onTrace` hooks are supported by:

- `searchMemory(index, snapshot, { ..., onTrace? })`;
- `reconcileMemorySources(snapshot, { ..., onTrace? })`;
- `createMemoryPersistenceAdapter(port, { onTrace? })`.

When no sink is provided, no trace events are constructed. Trace events carry identifiers, statuses, blocker codes and counts only; they never carry claim statements or source contents.

## 13. Non-Goals (M1)

M1 does **not** implement or claim:

- a SQLite persistence engine or migrations (only an optional in-memory SQLite smoke fixture);
- Git synchronization;
- an MCP server;
- a production runtime or durable storage;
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

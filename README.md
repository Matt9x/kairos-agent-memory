# Kairos — Provenance-Aware Long-Term Memory for LLM Agents

## At a Glance

- **Problem:** Confirmed memory can become stale when its source changes or disappears.
- **Mechanism:** Claims store historical source refs; current sources are compared independently for eligibility.
- **Artifact:** An offline JavaScript memory core, persistence-port projection, synthetic benchmark and demo.
- **Try it** with `npm run demo -- --explain` to see why a confirmed memory stops matching.
- **Evidence** includes 95 offline tests covering 20,480 synthetic combinations and a separate SQLite smoke test.

Experimental memory protocols: confirmation, provenance, invalidation,
conservative retrieval, and persistence contracts. Runs offline with Node.js;
no model, service, credentials, or third-party packages are required.

## Overview

A long-running agent cannot safely treat every past observation as permanently
valid memory. A statement may be uncertain when first recorded, contradicted
later, or backed by a source that has changed or disappeared. Retrieval must
consider those conditions as well as whether a phrase matches a query.

Kairos is a small research prototype for these rules. It maintains explicit claim
states, checks source versions and digests, and returns only eligible memory
records. A relationship-reflection scenario supplies the application testbed;
the public artifact is the memory core, not a relationship-advice product or a
complete autonomous agent. All public examples and tests use synthetic or
generated data.

## Research Question

**How should a long-running LLM agent maintain and retrieve memory when
observations may become outdated, conflicting, or invalid?**

- **RQ1:** How should an agent distinguish confirmed memory from uncertain or
  invalidated observations?
- **RQ2:** How can provenance information affect whether a memory remains
  eligible for retrieval?
- **RQ3:** How should retrieval behave when a false recall may be more harmful
  than a missed recall?
- **RQ4:** How can persistent state support long-horizon agent behavior without
  treating all historical information as equally valid?

These questions motivate the implementation; the tests do not establish a new
state-of-the-art method or answer them for real-world agents.

## Why This Matters

Stale observations, conflicting memories, invalid sources and false recall can
produce misleading context. Persistent state also preserves mistakes unless its
validity is reconsidered. Kairos makes confirmation, source eligibility and
invalidation explicit so that these behaviors can be inspected and tested.

## Current Scope

- Pure functions for claim confirmation, editing, supersession and archival.
- Provenance-aware memory eligibility within one explicit context scope.
- Read-only explanations for individual decisions and previews of source reconciliation.
- Literal lexical retrieval, explicit manual evidence selection and index rebuild.
- A storage-port adapter that validates scoped projections, persisted historical
  source refs, command receipts and observed post-write state, including
  idempotent retry checks.
- An offline JSON checkpoint example and synthetic regression tests.
- A small synthetic retrieval regression check; it is not a research benchmark
  or a deployed dense retriever.

The `relationshipId` identifier remains from the original testbed and defines a
scope boundary. This snapshot has no UI, provider integration, database service
or application runtime.

## Architecture

```text
Caller-supplied observation + version/digest
  -> candidate claim with persisted historical source refs
  -> explicit confirmation / edit / reconciliation
  -> claim state and independent current-source comparison
  -> lexical retrieval or manual evidence selection
  -> provenance-bearing records for downstream context

Caller-owned storage port <-> memory persistence adapter
Persisted claim refs      <-> current source rows for drift comparison
JSON checkpoint demo      <-> pure memory snapshot
```

The caller supplies observations. Confirmation remains an explicit
caller/user/system action; Kairos does not infer confirmation from source text.
LLM extraction and consuming these records in an agent context are not
implemented here. The two persistence lines represent separate
examples/contracts, not a shared production database.

## Memory Lifecycle

| State | Meaning in this snapshot |
| --- | --- |
| `candidate` | Recorded claim awaiting confirmation; excluded from memory retrieval. |
| `confirmed` | Potentially retrievable, subject to current scope, source and validity checks. |
| `needs_review` | Edited or reconciled claim requiring review; excluded from retrieval. |
| `superseded` | Replaced claim; excluded from retrieval. |
| `archived` | Inactive claim; excluded from retrieval. |
| `trashed` / `purged` | Deletion states; excluded from retrieval, not proof of physical erasure. |

`applyMemoryCommand` enforces allowed transitions. Editing a confirmed claim moves
it to review; an explicit refreshed edit and confirmation can make it eligible
again. `archiveUnconfirmed` archives candidates/review items aged at least 90 days
when called. There is no background expiry scheduler.

## Provenance and Invalidation

Memory claims persist source refs as `{sourceId, sourceVersion, sourceDigest}`
records in the public storage field `source_refs_json`. Reloading returns those
historical refs exactly; the persistence adapter does not reconstruct them from
current source rows. The pure core then compares each persisted ref with the
current source independently. Removed, changed, expired or hidden sources
can therefore make a previously confirmed
claim ineligible, and `reconcileMemorySources` explicitly moves affected claims
to review. There is no silent rebind from historical refs to current source state.

Every claim, source and historical ref needs an explicit digest. Use a non-empty
string or `null`. An absent field cannot stand in for `null`. The caller maintains
versions and digests and remains responsible for the meaning of confirmed claims.

Raw snapshots and storage projections reject duplicate claim or source IDs.
Historical refs must form a non-empty array with one entry per source ID.
Malformed refs block retrieval and confirmation. The adapter rejects malformed
persisted refs with `CANONICAL_PROJECTION_INVALID` and rejects duplicate or
incomplete refresh refs with `COMMAND_INVALID` before contacting the storage port.
It keeps a separate copy of the intended write when checking a writer's receipt
and the resulting state. On retries, verification is limited to the recorded
command and the current projection. The port owns transactions and rollback.

## Conservative Retrieval

Memory retrieval requires both eligibility and literal matching of every query
chunk. It does not infer synonyms, aliases or corrected spelling. Manual
selection is a separate explicit operation that also checks source eligibility.

The snapshot includes a synthetic retrieval regression check only; it does not
establish general retrieval quality or a deployed ranking method. Literal
substring matching is not semantic negation understanding, and unresolved
contradictory confirmed claims can both be returned.

## Quick Start

Use **Node.js 22 or later** and npm. Run these commands from the repository root.

```sh
npm ci --ignore-scripts --offline --no-audit --no-fund
npm run demo
npm run demo -- --explain
npm test
```

There are no dependencies to download. You can also run the demo directly with
`node examples/offline-memory.mjs`. Do not add personal data to the example.

## Offline Example

A synthetic observation initially says that tea is preferred. The example
confirms the claim, saves and reads a JSON checkpoint, changes the source to
water, rejects the old claim, saves/reads the invalidation, then explicitly
refreshes and confirms the new claim.

```text
candidate: 0 retrieval hits
confirmed: 1 retrieval hit
reloaded checkpoint: 1 retrieval hit
historical ref retained: source-1@v1
source changed: source-1@v2
stale confirmed claim: 0 retrieval hits
reconciled: needs_review, 0 retrieval hits
refreshed and confirmed: tea=0, water=1
```

Assertions check these outcomes. The example creates an operating-system
temporary directory and removes its checkpoint on exit. The JSON round trip is
real filesystem I/O; it is not encrypted, transactional, concurrency-safe or a
crash-recovery demonstration. The default storage adapter tests use JavaScript
fixtures. An optional test exercises a SQLite port entirely in memory.

## Inspect a retrieval decision

Run `npm run demo -- --explain` to see how the decision changes. When the
synthetic source changes from tea to water, the demo reports both discrepancies.

```text
stale confirmed claim: 0 retrieval hits
  claim-1 blocked by source-version-mismatch(source-1), source-digest-mismatch(source-1)
  preview claim-1 confirmed -> needs_review
reconciled: needs_review, 0 retrieval hits
  preview 0 changes
```

The same diagnostics work on an in-memory snapshot. This example isolates a
digest change while the version stays the same.

```js
import {
  explainMemoryEligibility, previewMemoryReconciliation, reconcileMemorySources,
} from './src/features/memory/memoryCore.mjs';

const scope = { relationshipId: 'demo', now: '2026-09-15T00:00:00.000Z' };
const active = { relationshipId: 'demo', visibility: 'active', sourceVersion: 'v1' };
const snapshot = {
  relationships: [{ id: 'demo', state: 'active' }],
  sources: [{ ...active, id: 's1', content: 'Water', sourceDigest: 'd2' }],
  claims: [{
    ...active, id: 'c1', status: 'confirmed', statement: 'Tea', sourceDigest: null,
    createdAt: scope.now, updatedAt: scope.now,
    sources: [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' }],
  }],
};

const decision = explainMemoryEligibility(snapshot, { ...scope, claimId: 'c1' });
console.log(decision.blockers); // [{ code: 'source-digest-mismatch', sourceId: 's1' }]
console.log(previewMemoryReconciliation(snapshot, scope).length); // 1
const reviewed = reconcileMemorySources(snapshot, scope);
console.log(previewMemoryReconciliation(reviewed, scope).length); // 0
```

`explainMemoryEligibility` returns `{ claimId, eligible, blockers }`. It checks the
current snapshot independently of query text and index contents. An eligible
claim still needs a literal match to appear in a search. Source blockers follow
historical ref order. They include the historical source ID when available and
omit statements, evidence text, versions and digest values.

| Blocker | Meaning |
| --- | --- |
| `claim-unavailable`, `source-unavailable` | Missing, hidden and out-of-scope records produce the same response. |
| `claim-not-confirmed` | The visible claim is outside the confirmed state. |
| `claim-malformed`, `source-malformed`, `source-refs-invalid` | Check required fields and the shape of the historical refs. |
| `claim-invalidated`, `source-invalidated` | An invalidation marker is present. |
| `claim-not-yet-valid`, `source-not-yet-valid`, `claim-expired`, `source-expired` | The current time is outside the interval. The start is inclusive and the end is exclusive. |
| `claim-invalid-window`, `source-invalid-window` | Use canonical UTC timestamps and an end later than the start. |
| `source-version-mismatch`, `source-digest-mismatch` | Review the changed observation before refreshing and reconfirming the claim. |

`previewMemoryReconciliation` returns one `{ claimId, from, to, blockers }` per
pending **source-driven change**, in snapshot order. A `needs_review` claim can
stay in that state while receiving its first invalidation marker. Repeating the
preview after reconciliation yields no changes until another claim is affected.
An expired claim with healthy sources stays out of search without triggering
source reconciliation.

Both inspection functions are read-only. The persistence adapter exposes the
same names as async methods taking only the request. Each call reads a fresh
scoped projection and respects deletion receipts. A hidden scope or malformed
projection still raises an error. To reconcile, call `reconcileMemorySources`
on the latest complete snapshot. It rechecks sources and returns a new snapshot.
The caller controls persistence.

## Tests

Local Windows verification on **2026-12-26** used Node.js **24.18.0** and
npm **12.0.2**. The full Node test suite also ran on **24.24.0**.

| Command | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| `npm run test:memory` | 24 | 0 | 0 |
| `npm run test:persistence` | 69 | 0 | 0 |
| `node --test tests/offline-demo.test.mjs` | 2 | 0 | 0 |
| `npm test` | 95 | 0 | 0 |

The V1.1 release gate recorded 77 passing tests on 2026-09-15. The expanded
suite checks diagnostics, preview accuracy, malformed refreshes and writers
that mutate their inputs. One test exercises 20,480 combinations of lifecycle
state, visibility, scope, validity and provenance against labelled expectations.
Run it independently with `node --test tests/memory-eligibility-matrix.test.mjs`.

### Optional SQLite check

Run `npm run test:sqlite` on a Node.js build with `node:sqlite` available.
This separate test passed on Node.js 24.18.0 and 24.24.0. It uses an isolated `:memory:`
database with synthetic rows and runs diagnostics with SQLite writes disabled.
It checks digest drift, explicit refresh, reconfirmation, deletion receipts and
idempotent retries across adapter instances. Two scopes reuse the same claim ID.
The database closes after the test. This fixture provides no evidence about
on-disk durability, crash recovery, concurrent writers or Android storage.
It runs separately so the main suite works without the SQLite module.

The synthetic retrieval check uses generated fixtures and handcrafted vectors
only for offline regression; it is not device, embedding, performance or paper
evidence. No TypeScript compiler or lint configuration is included in this
JavaScript-only snapshot; syntax is checked with Node.

## Project Structure

```text
src/data/                      required state rules and receipt table vocabulary
src/features/memory/           memory core, provenance checks and storage-port adapter
src/features/retrieval/        synthetic retrieval regression check
tests/                         retrieval, eligibility matrix, persistence, demo and SQLite checks
examples/offline-memory.mjs     asserted synthetic checkpoint walkthrough
PROVENANCE.md                  source identity, extraction and data classification
```

## Current Limitations

- Each live memory check validates snapshot IDs and builds lookup maps. This
  adds work proportional to the snapshot size even for one claim. Use the
  reconciliation preview for a whole scope instead of looping over individual
  explanations when assessing source changes.
- Research prototype; no production-readiness claim or real-user-data validation.
- No real-provider evaluation, deployed LLM integration or long-duration agent run.
- The protocol verifies source identity/version consistency, not semantic truth or entailment of a confirmed claim.
- No Android real-device persistence verification or native storage integration.
- No production persistence implementation, real user validation, robot validation or embodied-agent validation.
- No full lifecycle verification: physical erasure, backup recovery, concurrent
  updates, process-death recovery and scheduled expiry are not established.
- The storage-port contract depends on correct caller-owned provenance,
  invalidation, transactions and receipt persistence.
- Literal retrieval has no semantic negation handling, synonym understanding,
  automatic contradiction resolution or learned relevance ranking.
- Synthetic benchmarks and handcrafted vectors cannot establish real retrieval
  quality, target-device latency or generalization.
- No multimodal, robot, VLM, VLA or embodied-agent validation.
- Node.js 22+ is the intended runtime range; only the recorded environment was tested.

## Future Research

Not implemented or evaluated in this snapshot: adaptive retrieval under changing
relevance, memory revision in dynamic environments, conflict-aware memory
maintenance, multimodal memory, and memory for long-horizon embodied agents.

## Toward Embodied Agents

A future direction is to study how changing observations should alter memory
eligibility and retrieval priorities in embodied environments.

## Provenance

The original V1.1 public snapshot was derived from the author's private Kairos project.
See [PROVENANCE.md](PROVENANCE.md) for the included and excluded scope,
synthetic-data classification, ownership authorization and source statement.
Original private Git history and non-public operational material are not included.

## License

[MIT](LICENSE), with publication and licensing authorized by the project owner.
No third-party package source, vendor bundle or downloaded dataset is included.

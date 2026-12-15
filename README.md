# Kairos — Keep stale memories out of agent context

The guide now says **8080**, but your retriever still ranks **port 3000**
first. Kairos rechecks the evidence behind already-ranked notes before
they enter the prompt. [Where it fits](docs/positioning.md).

## Start with your goal

Use **Node.js 22+** from the checkout root. No package install.

- **Play in a browser:** `node examples/visual/build.mjs`.
  Open `dist/kairos.html`. **Change port to 8080** leaves only Vitest.
  [Replay other states](examples/visual/README.md).
- **Connect a Node app:** `node examples/external-caller.mjs`.
  At expiry, `atExpiry.context` contains only `tests`.
  [Adapt to your retriever](#put-kairos-after-your-retriever).
- **Check one result:** `node evaluation/review.mjs handoff`.
  Expect one frozen expiry result to match.
  [Choose another check](evaluation/REVIEW.md).

These routes use fixed synthetic inputs. [Try actual local file edits and
a reopen](examples/LOCAL-WORKFLOW.md). [中文上手](docs/quickstart.zh.md).

[Local snapshot: restore, play and reproduce](docs/FINAL-LOCAL-HANDOFF.md).

Already have the portable Lab files? [Open a missed-conflict example before
running any commands](evaluation/PORTABLE-EVIDENCE.md#open-first-no-install).

## Try it in 60 seconds

Run from the repo root with **Node.js 22+**. The synthetic demo needs
no install, network, model or API key.

```sh
node examples/quickstart.mjs
```

At **Source changed**, only **“Test with Vitest.”** reaches the agent.
The port note still says `confirmed`, but it cites v1 (3000) and the guide
is now at v2 (8080).

![Kairos withholds port 3000 after the guide switches to 8080. The independent Vitest instruction stays in the agent context.](examples/visual/source-changed.png)

### Pick one check

- [Build the offline demo](examples/visual/README.md): `node examples/visual/build.mjs`.
  Open `dist/kairos.html` and choose **Change port to 8080**. Only
  “Test with Vitest.” should remain in the agent context.
  To replay the image directly, append `#port/2` after `.html` in the address bar.
  The [second demo](#is-a-complete-checkpoint-fresh-enough) also has a [conflict replay](evaluation/CONFLICT-LOOKUP.md#replay-the-three-orders).
- [Replay real file changes](examples/file-replay.mjs): `node examples/file-replay.mjs`.
  The demo edits and removes generated files in a temporary directory.
  Count the returned IDs: **3 → 2 → 1 → 1**. Only `tests` survives the restore.
- [Reproduce the comparison](evaluation/REPORT.md): `node evaluation/source-drift.mjs`.
  On 14 synthetic cases, `cachedHits` returns **11/11** stale candidates.
  The `kairos` row returns **0/11** stale and rejects **0/17** valid candidates.

To check all three commands without a browser, run `node --test tests/quickstart.test.mjs`.
The check builds the page in a temporary folder. Try the button in your browser.

Already have a replay code? [Compare the trace](examples/visual/README.md#compare-traces-without-a-browser)
without building the page: `node examples/replay-code.mjs '#port/2'`.

To [verify the six frozen reports](evaluation/VERIFY.md), run
`node evaluation/verify.mjs`. It checks each result against a frozen reference
and keeps each experiment's counts separate.
For the [later reports and Lab](evaluation/REPRODUCE.md), run
`node evaluation/reproduce.mjs`. Expect all seven outputs to match.
The check rebuilds the Lab in a temporary folder without changing your `dist/`.
**Just reviewing one result?** [List or select a check](evaluation/REVIEW.md)
with `node evaluation/review.mjs --list`. Try
`node evaluation/review.mjs coherent-read --json` for the local two-file example.
**Only received the exported file?** [Check the portable artifact](evaluation/PORTABLE-EVIDENCE.md)
with the standalone Python checker. It distinguishes artifact bytes, the
expected source bundle, and rebuilding the result.

### Read the five steps

```text
Initial        | confirmed    | ref v1 / source v1 | Use port 3000. Test with Vitest.
Source changed | confirmed    | ref v1 / source v2 | Test with Vitest.
Reconciled     | needs_review | ref v1 / source v2 | Test with Vitest.
Refreshed      | needs_review | ref v2 / source v2 | Test with Vitest.
Reconfirmed    | confirmed    | ref v2 / source v2 | Use port 8080. Test with Vitest.
```

The [walkthrough](examples/project-memory.mjs) checks the same two candidate
IDs against current sources in each row. In row two, the port still cites v1,
so the check withholds it before reconciliation. In row four, even a refreshed
reference needs confirmation before the new port reaches the agent.

## Put Kairos after your retriever

If your retriever already ranks memory IDs, use `filterEligibleClaimIds`
between retrieval and prompt assembly. This example reads the **current**
statements from a validated snapshot rather than reusing cached snippets.

```js
import { filterEligibleClaimIds } from './src/features/memory/memoryCore.mjs';

export function recall(snapshot, rankedIds, { relationshipId, now }) {
  const allowed = filterEligibleClaimIds(snapshot, { relationshipId, now, ids: rankedIds });
  const current = new Map(snapshot.claims
    .filter(claim => claim.relationshipId === relationshipId)
    .map(claim => [claim.id, claim.statement]));
  return allowed.map(id => current.get(id));
}
```

- Supply the active scope (`relationshipId`), a canonical UTC timestamp
  (`new Date().toISOString()`) and unique claim and source IDs.
- Load current sources separately from the claim's historical references.
  Bump the source version on change. This fixture uses a `null` digest;
  see the [checkpoint example](examples/offline-memory.mjs) for SHA-256.
- Refresh the relevance ranking when content changes. Kairos checks whether
  each candidate is eligible, not whether it is relevant or true.

Why did a search for tea return water? Run `node evaluation/stale-index.mjs`
to [compare cached IDs, rebuilding and a final literal check](evaluation/STALE-INDEX.md).
Checking the returned text drops the water note. Only a refreshed index
finds the cafe that just added tea in this example.

### Hand off context to a local app

Run `node examples/external-caller.mjs`. The [launcher](examples/external-caller.mjs)
starts a plain Node app in a temporary folder named `Kairos 接入 …`. Its
[client](examples/context-client.mjs) reads one synthetic project, then reopens
the file and checks the original result IDs at delivery. No install, model,
network or actions. The app imports the [ranked adapter](examples/ranked-recall.mjs)
and [clock check](examples/handoff-clock.mjs) by file URL, without any evaluation
data. The launcher cleans up its temporary files after the run.

Read `atExpiry.context`: **Vitest** keeps its citation. The cached `port` ID
appears under `blocked` with `source_expired`, never as prompt text.
`uncheckedCacheIds` shows what a read-once caller would have reused.
Compare `noHits` with `expiredOnly`: both return `[]`, but only the latter has a
blocked ID. A missing clock or failed reread yields `unverified` and `context: null`.
This example expects one unchanged revision; restart retrieval if the file changes.

[Copy and reopen a local consumer](examples/LOCAL-WORKFLOW.md):
run `node examples/local-workflow.mjs`. The older ticket is withheld after
a real guide edit; a fresh read preserves the test guide. Copying the files
and checkpoint to a fresh process preserves the observed source version.

[Switch local project folders](examples/PROJECT-BOUNDARY.md): run
`node examples/project-boundary.mjs`. The same path and file bytes do not
make an A ticket valid in B; a known A workspace can be moved without
losing its source references.

[Check one declared section of a guide](examples/SOURCE-SCOPE.md):
when only the credits change, a predeclared colour section can still match
its own source ref. Whole-file checks remain the default. The optional
[Source Lab](examples/DEPENDENCY-COVERAGE.md#replay-three-recorded-changes)
replays three captured changes.

[Do two valid sources belong to the same publication?](examples/COHERENT-READ.md)
Run `node examples/coherent-read.mjs`. Two real local processes make
the reader capture one file before a publish and the other after it.
A fixed independent manifest keeps the mixed pair out of context.

### What if the retriever returns only the first hit?

After a deployment approval is revoked, the highest-ranked note is blocked.
An empty result at rank one can hide a useful test instruction at rank two.
Run `node examples/ranked-quickstart.mjs`:

```text
Want 1 | checked 0/2 | Retriever supplied no hits.
Want 1 | checked 1/1 | No eligible result within search budget.
Want 1 | checked 2/2 | Test with Vitest.
```

Ask your retriever for up to `candidateBudget` hits **in the active scope**.
Put each canonical ID in `metadata.claimId`. Pass that ranked array and a
single current, validated snapshot to the [adapter](examples/ranked-recall.mjs):

```js
import { recallRanked } from './examples/ranked-recall.mjs';

const result = recallRanked(snapshot, hits, {
  relationshipId, now: new Date().toISOString(), candidateBudget: 6, limit: 3,
});
const context = result.items.map(item => item.statement);
```

The adapter checks a bounded prefix, preserves first-hit order and caps the
output **after** filtering. It never uses cached snippets or fetches another
page. A bigger budget helps only if the retriever supplies more hits. Run
`node evaluation/ranked-window.mjs` for the [3 vs. 6 candidate trade-off](evaluation/RANKED-WINDOW.md)
on fixed synthetic rankings. Try **Search depth** in the
[offline page](examples/visual/README.md#search-depth--候选窗口) to change
the budget yourself and see which notes fall outside the window.

To isolate placement, run `node evaluation/paired-budget.mjs`. The
[28 paired synthetic rankings](evaluation/PAIRED-BUDGET.md) use the same
ten IDs. They show why a nonempty response may still contain no useful note.
Try [**Relevance**](examples/visual/README.md#relevance--相关性) to see a current
meeting-room note reach the agent in response to a question about testing.
The manual labels are shown separately and never filter the response.

#### Try your own order

Pipe an ID list into the same [synthetic window](evaluation/ranked-window-cases.mjs)
as **Search depth**:

```sh
echo '["qa-a","missing","tests","tests","report","coverage","room"]' | node examples/ranked-quickstart.mjs --stdin
```

Read `positions` left to right. The stale reference, missing ID and repeated
`tests` each cost a position. The first six positions yield **tests → report → coverage**
in `result.items`. Move `room` from last to first and run again: the meeting
note now displaces `coverage`. Kairos checks sources, not relevance.

Only the order is yours. The fixture fixes the notes, source versions,
scope, clock, six-position window and three-item cap. Supply one UTF-8 JSON
array of 0–16 IDs (`[a-z][a-z0-9-]{0,31}`), at most 1,024 bytes including
whitespace. A malformed entry anywhere rejects the whole input. Use synthetic
IDs only; no file paths, note text or approvals.

### What if a project file changes on disk?

Use `node examples/file-replay.mjs --json` to inspect the SHA-256 hashes,
historical references and returned statements behind this transcript.

```text
Saved order: port > style > tests
Event         | port | style   | tests | Returned IDs
Import        | v1   | v1      | v1    | port, style, tests
Edit port     | v2   | v1      | v1    | style, tests
Remove style  | v2   | missing | v1    | tests
Restore bytes | v3   | v3      | v1    | tests
```

The [replay](examples/file-replay.mjs) creates three synthetic files in a
private temporary directory and removes it afterward. It searches once for
`project` using the core's lexical index (ID order) and saves the confirmed
claims and ordered hits. For each row a new Node process reloads that same
selection, [reads the files](examples/project-files.mjs) and passes current
sources to the ranked adapter. No project path or personal files are needed.

**Why only tests on the last row?** The files have their original hashes
again. The host counted each observed edit, disappearance and return, so the
two v1 references no longer match v3. This conservative policy also blocks
a byte-for-byte restoration.

A name missing from a successful directory listing counts as a deletion here.
An unreadable directory or listed file instead fails the **entire** read.
Discard that attempt and retry from the last successful observations. The
parent holds the counters in memory for this single-writer example. Changes
undone between scans are invisible. This is not a durable file watcher.

For a [local index refresh versus full rebuild](examples/INDEX-REFRESH.md),
run `node examples/index-refresh.mjs`. The same three files reveal a second
source of changes: rebinding a note can require reindexing even when no file
has changed. A missing deletion notification triggers a full rebuild.

#### How does a restored note get back in?

Run `node examples/file-replay.mjs --recertify`. After the same file
changes, the command continues with the original hit order and the restored
files (port v3, style v3, tests v1):

```text
Scripted fixture only. Each cell shows the claim reference and status.
Step          | port            | style           | Returned IDs
Old refs      | v1 confirmed    | v1 confirmed    | tests
Rebind both   | v3 needs_review | v3 needs_review | tests
Confirm port  | v3 confirmed    | v3 needs_review | port, tests
Confirm style | v3 confirmed    | v3 confirmed    | port, style, tests
```

Both refreshed claims cite the current bytes but stay out until **separately**
confirmed. The test instruction stays visible and its history never changes.
Add `--json` to inspect `review.steps`: commands, claim versions and
transitions, source hashes, ranked IDs and returned statements. The steps
use one fixed clock; their array order records the sequence.

This opt-in script simulates confirmation of generated notes only. Each
decision rescans the files. A further source change before confirmation
rejects the stale request. No user approval or external action takes place.

### What if the writer forgot a source?

Run `node examples/required-sources.mjs` for a [synthetic two-note example](examples/required-sources.mjs).
The host knows independently that `deploy` requires **both** the guide and
the approval. The `tests` note depends only on its own test guide.

When approval is revoked, a complete note fails the live check. If the
writer recorded only the still-current guide, checking just that reference
returns both IDs. Checking the required set first leaves only **tests**.
Missing, repeated and extra IDs all fail. The order of the IDs is irrelevant.

With `--json`, compare each note’s `required`, `cited`, `coverage` and `live`
fields. An unknown rule withholds only the affected note; an exact match
still goes through Kairos. The host must supply a trusted rule for that scope,
note ID and version. This example neither infers dependencies nor authorizes
or executes any action.

### What if the source store goes backwards?

A fresh index can still point at an old approval. Run
`node examples/host-freshness.mjs` (or add `--json`). Both synthetic indexes
offer the same two IDs. At view 8 the approval is revoked, even though its
individual source version still says v1.

```text
Index | View | Floor | Memory read
  7   |   8  |   7   | Test with Vitest.
  8   |   7  |   8   | Withheld: below_floor
  8   |   8  |   8   | Test with Vitest.
  7   |   7  |   -   | Withheld: not_independent
  7   |   7  |   -   | Withheld: missing_checkpoint
```

The [host example](examples/host-freshness.mjs) starts one [reader](examples/source-floor.mjs)
with an independent minimum generation of 7. Its first successful read raises
the floor to 8. The next view is older, so the reader withholds **all** memory
for that call (`ranked: null`), including the test note. Once the view catches
up, the test note returns. In the last two rows a new reader has only a
co-restored counter or no checkpoint. Both decline to read.

The host must pair a validated snapshot with its generation in one coherent
read. Generations must increase on changes within the same scope, including
revocations. The index label never sets this floor. The reader remembers a
minimum in memory; after restart the host must supply an independently saved
checkpoint. The example trusts that origin. Meeting a known minimum does not
prove this is the latest view or detect a whole-store restore on its own.

**Check the protocol:** [source drift](SPEC.md#5-source-drift-invariant) ·
[claim eligibility](SPEC.md#6-claim-eligibility) ·
[storage contract](SPEC.md#10-persistence-adapter-contract).

**Inspect each decision:** run `node evaluation/source-drift.mjs --json` to
compare cached recall, a newer clock with frozen sources, and live source
validation. See the [synthetic evaluation report](evaluation/REPORT.md) for
labels, denominators and failure cases.
Run `node evaluation/reconciliation.mjs` to isolate the gap between live
source drift and a persisted status update. See the
[reconciliation benchmark](evaluation/RECONCILIATION.md) for that protocol
and its version-only probe. Run `node evaluation/neutral-edit.mjs` for
[three paired edits](evaluation/NEUTRAL-EDIT.md) that change the actual bytes.
Compare useful instructions lost after a formatting change with obsolete
instructions returned after a rule or approval changes.

## At a Glance

- **Status:** Offline JavaScript research prototype for long-term agent memory.
- **Scope:** Confirmation, provenance, invalidation, conservative retrieval and
  a caller-owned persistence port.
- **Evidence:** The [V1.1 release gate](#tests) recorded 77 passing tests on
  synthetic data. This is not a deployed agent or a semantic truth checker.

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
- Literal lexical retrieval, explicit manual evidence selection and index rebuild.
- A storage-port adapter that validates scoped projections, persisted historical
  source refs, command receipts and observed post-write state, including
  idempotent retry checks.
- An offline JSON checkpoint example and synthetic regression tests.
- A small synthetic retrieval regression check; it is not a research benchmark
  or a deployed dense retriever.

The `relationshipId` identifier remains from the original testbed and defines a
scope boundary. The optional browser demo is a local view of the synthetic
example. There is no provider integration, database service or agent runtime.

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

**What if a note expires in the queue?** Run [the handoff comparison](evaluation/handoff.mjs)
with `node evaluation/handoff.mjs` (or add `--json`). Only the handoff time changes.
At guide expiry the cached port is already stale. Across three synthetic instants
on one snapshot, rechecking the original IDs keeps **4/4** usable notes versus
**2/4** if one expired note cancels the batch. Both examine six extra positions
and return **0/2** expired notes; the unchecked cache returns **2/2**.
Missing or reversed clocks pause both checks and are excluded from scoring.

## Provenance and Invalidation

Memory claims persist source refs as `{sourceId, sourceVersion, sourceDigest}`
records in the public storage field `source_refs_json`. Reloading returns those
historical refs exactly; the persistence adapter does not reconstruct them from
current source rows. The pure core then compares each persisted ref with the current
source independently. Removed,
changed, expired or hidden sources can therefore make a previously confirmed
claim ineligible, and `reconcileMemorySources` explicitly moves affected claims
to review. There is no silent rebind from historical refs to current source state.

The adapter fails closed on missing or malformed historical refs, duplicate IDs
and invalid digest values. A digest is an opaque `non-empty string | null`; a
missing, empty, numeric, object or array value is invalid. Digests and version
updates remain caller-owned. This is not a tamper-proof history system, and it
does not verify semantic truth or entailment of a confirmed claim.

## Conservative Retrieval

Memory retrieval requires both eligibility and literal matching of every query
chunk. It does not infer synonyms, aliases or corrected spelling. Manual
selection is a separate explicit operation that also checks source eligibility.

**Chinese and mixed keywords / 中文关键词**: `读书会` matches
`周末安排读书会`, but `周末读书会` misses it. Typing `周末 读书会`
finds it and a club that meets on Wednesday. Run
`node evaluation/bilingual.mjs` for the [paired examples](evaluation/BILINGUAL.md),
including full-width Latin letters and case changes.

These synthetic checks cover literal retrieval, not real-world search quality
or a deployed ranking method. Literal matching does not interpret negation.
Contradictory confirmed claims can both be returned.

**Two valid notes, one colour slot.** Run `node examples/context-conflict.mjs`.
A [synthetic host](examples/context-conflict.mjs) compares declared values for the
same project, entity, environment and field **after** checking eligibility.
The brief says teal and the sketch says plum. Both citations stay visible for
human review. The independent badge colour stays in its own slot. The host
never parses prose, chooses a winner or changes settings.

Of the six possible orders of these three notes, only two show the conflict
in the first two positions. All six do when checking three. In `--json`,
`known-tail` names the unchecked ID; `open-feed` lacks a complete inventory.
Both mean `none_seen_in_window`, not `none_in_closed_sample`. A slot's
`needsConfirmation: null` means incomplete coverage without an observed conflict.

**One extra check:** run `node evaluation/conflict-lookup.mjs`.
[Compare the next rank with a same-field lookup](evaluation/CONFLICT-LOOKUP.md).
In `hidden`, the index finds the conflicting sketch. In `matching-peer`,
it finds another teal note first and misses the conflict that rank two
would have exposed. Index construction and full reads are counted separately.

**Try the three orders offline / 离线回放**: run
`node examples/recovery/build.mjs --lab` and open `dist/kairos-lab.html`.
Switch between **Conflicts** and **Recovery** with the arrow keys.
The [recorded examples](evaluation/CONFLICT-LOOKUP.md#replay-the-three-orders)
include one where both short reads miss the sketch.

[Separate identifier order from tied scores](evaluation/ORDER-SENSITIVITY.md).
Run `node evaluation/order-sensitivity.mjs` to see when a different label
or rank tie changes which valid disagreement one more read uncovers.

[Rank-first prototype](evaluation/RANKING-STABILITY.md) uses upstream rank
instead of the ID to pick a same-field peer. It preserves the same evidence
under pure ID renaming, but still misses a conflict if it checks the wrong
peer or the retriever never supplies it.

## Quick Start

Choose a first run: [English](#try-it-in-60-seconds) · [中文上手](docs/quickstart.zh.md).
To run the original checkpoint demo and the full suite with **Node.js 22+**,
use the optional npm aliases below. The V1.1 release environment was Node.js
**24.18.0** and npm **12.0.2** on Windows:

```sh
npm run demo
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
crash-recovery demonstration. The tests for the storage adapter use in-memory
ports and must not be interpreted as database or Android validation.

## Stop a checkpoint writer and reopen the file

```sh
node examples/checkpoint-restart.mjs
node examples/checkpoint-restart.mjs --json
```

The [restart demo](examples/checkpoint-restart.mjs) creates its own temporary
files. It stops **only its own writer** with `SIGKILL` at each named point,
waits for exit, then starts a fresh Node reader. The JSON includes process
IDs (which can vary), pending bytes and the recovered checkpoint hash.

| Writer stopped | Guide on disk | Port note | What reaches the agent |
| --- | --- | --- | --- |
| Half the pending bytes written | v1 | confirmed, ref v1 | Port 3000 and Vitest |
| Full pending file, before rename | v1 | confirmed, ref v1 | Port 3000 and Vitest |
| After rename | v2 | needs_review, ref v1 | Vitest only |

One writer stages the full projection next to `checkpoint.json`. The same-directory
rename is the commit point. The reader opens only the committed name, never
the pending file. The [fixture](examples/checkpoint-pair.mjs) accepts only
the exact bytes of the two expected projections, then reads them through
the existing persistence adapter. A control that combines v2 sources with
the v1 claim rows returns `unknown_checkpoint` even beside a complete
pending file. That rejection comes from the fixture, not a new protocol rule.

This checks local process interruption, not power loss, concurrent writers or
whole-store rollback. An intact v1 file still says v1. For independent evidence
that it is too old, see the [host freshness example](examples/host-freshness.mjs).
[Durability and transactions stay with the host](SPEC.md#10-persistence-adapter-contract).

### Is a complete checkpoint fresh enough?

**Try it offline (English / 中文):** run [the replay builder](examples/recovery/build.mjs)
with `node examples/recovery/build.mjs`. Open `dist/kairos-recovery.html` on its own.
Keep **Ready to swap** selected. Change the host minimum from **42** to **41**:
the same intact file now admits port 3000. Choose **No signal** to see why
an unknown minimum pauses the whole read.

The build runs both local synthetic experiments, interrupting only its own
temporary writers. The page replays the results by file digest, with no live
file access. Minimum 41 is an additional check using the same reader, not
one of the six process observations below. Add `--json` to inspect all nine cases.

Run `node examples/recovery-floor.mjs` to replace a local file and then
restore its earlier bytes. Each row opens the same path in a fresh process.
The [reader](examples/recovery-reader.mjs) recognises two fixed snapshots
by digest, labelled 41 and 42 for this fixture. Separately, the
[host](examples/recovery-floor.mjs) supplies **42** as a simulated minimum
over IPC. The restored file does not set that minimum.

| File | Host signal | Result |
| --- | --- | --- |
| 41 before replacement, or 41 after restore | Independent floor 42 | `below_floor`: withhold both notes |
| 42 committed | Independent floor 42 | `floor_met`: only the Vitest note passes the memory rules |
| 41 or 42 | Missing floor | `unknown`: withhold both notes |
| 41 restored | Simulated co-restored counter | `unknown`: decline the same-store counter |

Use `--json` to inspect digests, reasons and reader PIDs. A withheld read
has `items: null`, not an empty search result. Here the floor applies to
the whole view, so even the unchanged Vitest note needs that check.
Meeting a minimum does not establish the latest state: a weak minimum of 41
would still admit the old file. The host signal is hand-set for this example;
there is no external authority or general rollback protection.

## Tests

To run just the onboarding checks, use `node --test tests/quickstart.test.mjs`.
To include all suites, use `npm test`.

If a desktop timing check fails, look for `SYNTHETIC_TIMING` in the output.
Run `node evaluation/retrieval-timing.mjs --json` for a separate
[timing receipt](evaluation/TIMING.md), including measurements and strict limits.

Historical V1.1 release gate (**2026-09-15**), before the new quickstart tests:

| Command | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| `npm run test:memory` | 13 | 0 | 0 |
| `npm run test:persistence` | 63 | 0 | 0 |
| `node --test tests/offline-demo.test.mjs` | 1 | 0 | 0 |
| `npm test` | 77 | 0 | 0 |

The original 69 tests remain semantically, with eight new persistence regressions
for historical refs, source drift, reconciliation, duplicate IDs, digest
validation and malformed persisted refs; one test checks the repeated offline
example, bringing that release to 77. Coverage includes scope isolation,
state transitions, source changes,
stale indexes, invalid receipts and writers that report success without applying
the requested change. No tests are silently skipped to accommodate extraction.

The synthetic retrieval check uses generated fixtures and handcrafted vectors
only for offline regression; it is not device, embedding, performance or paper
evidence. No TypeScript compiler or lint configuration is included in this
JavaScript-only snapshot; syntax is checked with Node.

## Project Structure

```text
src/data/                      required state rules and receipt table vocabulary
src/features/memory/           memory core and storage-port adapter
src/features/retrieval/        synthetic retrieval regression check
tests/                         offline regressions and walkthrough checks
examples/quickstart.mjs         CLI: stale port vs. unchanged test instructions
examples/project-memory.mjs    integration helper and synthetic snapshots
examples/file-replay.mjs       CLI: replay ordered IDs after real file operations
examples/project-files.mjs      source hashes and observed versions for file replay
examples/ranked-recall.mjs     bounded adapter for external-style hits
examples/ranked-quickstart.mjs CLI: one output slot, different candidate budgets
examples/host-freshness.mjs    CLI: source view vs. independent generation floor
evaluation/                   synthetic fixtures, comparison runners and reports
examples/offline-memory.mjs     asserted synthetic checkpoint walkthrough
examples/checkpoint-restart.mjs stop writers around a local checkpoint rename
examples/visual/                single-file browser demo and offline builder
PROVENANCE.md                  source identity, extraction and data classification
```

## Current Limitations

- Research prototype; no production-readiness claim or real-user-data validation.
- No real-provider evaluation, deployed LLM integration or long-duration agent run.
- The protocol verifies source identity/version consistency, not semantic truth or entailment of a confirmed claim.
- No Android real-device persistence verification or native storage integration.
- No production persistence implementation, real user validation, robot validation or embodied-agent validation.
- No full lifecycle verification: physical erasure, backup recovery, concurrent
  updates, general process-death recovery and scheduled expiry are not established.
- The storage-port contract depends on correct caller-owned provenance,
  invalidation, transactions and receipt persistence.
- Literal retrieval has no semantic negation handling, synonym understanding,
  automatic contradiction resolution or learned relevance ranking.
- Synthetic benchmarks and handcrafted vectors cannot establish real retrieval
  quality, target-device latency or generalization.
- No multimodal, robot, VLM, VLA or embodied-agent validation.
- Node.js 22+ is the intended runtime range; platform coverage is limited.

## Future Research

Not implemented or evaluated in this snapshot: adaptive retrieval under changing
relevance, memory revision in dynamic environments, conflict-aware memory
maintenance, multimodal memory, and memory for long-horizon embodied agents.

## Toward Embodied Agents

A future direction is to study how changing observations should alter memory
eligibility and retrieval priorities in embodied environments.

## Provenance

The V1.1 public snapshot is derived from the author's private Kairos project.
See [PROVENANCE.md](PROVENANCE.md) for the included and excluded scope,
synthetic-data classification, ownership authorization and source statement.
Original private Git history and non-public operational material are not included.

## License

[MIT](LICENSE), with publication and licensing authorized by the project owner.
No third-party package source, vendor bundle or downloaded dataset is included.

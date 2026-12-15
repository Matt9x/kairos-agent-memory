# What a newer clock misses

A release guide used to say “deploy from stable.” An agent confirmed it, then
someone changed the guide to “deploy from main.” The old claim still matches
`release`. Is it safe to put it back into context?

Try the three read policies on the same synthetic inputs. Run from the
repository root with Node.js 22+; no install, credentials or network needed.

```sh
node evaluation/source-drift.mjs
node evaluation/source-drift.mjs --json
node --test tests/source-drift-eval.test.mjs
```

## Results

| Read policy | Stale returned ↓ | Valid rejected ↓ |
| --- | ---: | ---: |
| Replay the original hits (`cachedHits`) | 11/11 | 0/17 |
| Advance the clock, keep the old source rows (`frozenSources`) | 10/11 | 0/17 |
| Advance the clock and read current sources (`kairos`) | 0/11 | 0/17 |

**The clock catches the one expiration already recorded at indexing.** It
cannot see a revocation, revision or removal that arrived later. Kairos
checks all required references at query time, even on the original index.
The other two rows are deliberately limited controls, not third-party systems.

## Inspect one result

In `second-ref-edited`, the deployment claim depends on both the guide and
an approval. Only the approval changes. Both controls return `deploy` and
`tag`; Kairos drops `deploy` but retains the independent `tag` claim.
The claim itself is still confirmed. No reconciliation, edit or deletion
is required to exclude it from this read.

The [case table](source-drift-cases.mjs) defines the changes and expected
blocked IDs separately from the [runner](source-drift.mjs). The JSON output
contains those changes, the required source IDs, labels, and the IDs each
policy actually returned. The command exits nonzero on a live-policy
mismatch or a broken comparison invariant.

## Exactly what is counted

- **14 hand-labelled scenarios × 2 claims = 28 decisions per policy.**
  Each scenario starts independently from synthetic confirmed records.
  Both claim statements contain the query term `release`; one unrelated
  record does not. The runner checks both the original and rebuilt index
  for the same two literal candidates. The result limit is 10. It also
  checks that rebuilding does not change the live policy's answers.
- **Stale returned:** number of ineligible candidates returned out of 11
  labelled ineligible under [SPEC §§5–6](../SPEC.md). Changes cover version
  only, digest with unchanged version, both, removal, loss of visibility,
  expiration at the query instant, explicit revocation, scope transfer,
  loss of one of two references, and a case where neither claim is valid.
- **Valid rejected:** number of eligible candidates omitted out of 17
  labelled eligible. Controls include an unchanged guide, a guide valid for
  one more millisecond, an unrelated edit, two intact references and the
  unaffected sibling in mixed cases. Returning nothing scores 0/11 on the
  first metric but 17/17 on this one.

## Where this policy falls short

1. **An unchanged fact can be blocked.** In `version-only` the content
   stays identical. The historical reference is outdated by design, so the
   omission counts as a correct block. A policy based on semantic truth
   could count that differently.
2. **Conflicting current evidence survives.** The separate conflict probe
   retrieves both “deploy from stable” and “never deploy from stable.”
   Matching references do not select the true statement.
3. **A broken writer can conceal drift.** A second probe changes source
   text without updating its version or digest. The old statement still
   matches the query and is returned. Callers must maintain those fields.

The two boundary probes appear in the output but are **not** part of the 28
scored decisions. These are repeated synthetic controls, not independent
samples of real traffic. This is a protocol regression, not a measure of
general retrieval quality, model accuracy or long-running agent performance.

## Reproduction record

Reference run: Node.js 24.24.0 on Linux, core from `41f285b`; protocol
`synthetic-source-drift/v1`. The dates are fixed fixture values, not the
system clock. SHA-256 of the exact `--json` stdout (UTF-8, final LF included):

```text
3a3701a2d789856c99680c14b1f8685330c8c1c00daae7271cd0ef8132113bc1
```

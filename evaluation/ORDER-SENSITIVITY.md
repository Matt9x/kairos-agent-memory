# When a tie changes which conflict you see

From the repo root, with Node.js 22+:

```sh
node evaluation/order-sensitivity.mjs
node evaluation/order-sensitivity.mjs --json
node --test tests/order-sensitivity.test.mjs
```

The [original 12 comparisons](CONFLICT-LOOKUP.md) stay fixed. This checks
what changes under **two different interventions**. Both policies see the
same candidate pool and rank vector in each paired read. Their extra check
budget is identical; their index-construction work is not. The same real
eligibility and conflict check runs on every selected ID. No rule changes.

## 1. Rename IDs, leave the ranking alone

For each original case, remap the non-anchor IDs bijectively, sharing the
mapping across both arms. Preserve positions, scope, status, source
versions, copied text and independent inventory (including its absence).
After restoring the original names, the next-rank and all-rank evidence
match the old result exactly. The original case is the default.

- **matching-peer.** The next rank finds the sketch in 6/6 name assignments.
  Same-field ID order finds it in 3/6, including a case that differs from the
  default. The other three checks land on the teal insert.
- **both-miss.** The next rank sees only the badge in all six. Same-field
  ID order sees the sketch in 3/6, although its default choice misses it.
- **no-inventory.** No conflict was seen in either ID assignment; even
  the all-rank read reports an unknown remainder. In **agreement** the
  all-rank read checks the entire independent inventory and reports no
  conflict among eligible notes. The partial reads do not get that label.

## 2. Vary only a declared tie

The score bands are fixed synthetic inputs, not measurements from a search
engine. With a=9, b=4, badge=4, a2=1, only **b** and **badge** may exchange
places. At +1, changing their order flips the next-rank result. Same-field
always picks a2 by ID, and neither method inspects the whole sample.

To isolate the maths, fix **a** first, with five peers tied on the same
score. Two peers, d and f, have independently cited plum values; either
one conflicts with the teal anchor. The other three peers agree with a.
Each of the 120 permutations is compared at the same extra budget:

| Extra checks | Next rank (observed / formula) | Same field observed | Next only | Field only | Both | Neither |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| +1 | 48 / 48 of 120 | 0 of 120 | 48 | 0 | 0 | 72 |
| +2 | 84 / 84 of 120 | 0 of 120 | 84 | 0 | 0 | 36 |
| +3 | 108 / 108 of 120 | 120 of 120 | 0 | 12 | 108 | 0 |
| +4 | 120 / 120 of 120 | 120 of 120 | 0 | 0 | 120 | 0 |

The number of orders whose first **k** peers all agree is
**C(3,k) × k! × (5−k)!** (zero when k>3). This is a separate check on
the observed results, not a substitute for running the reader. The
same-field policy spends its first two checks on b and c, then sees d.
Even at +4, all 120 reads find a conflict but all leave one peer unchecked.
Only the separate +5 read of the complete inventory finishes the sample.

`--json` keeps every tested rank, default, min/max with witness indices,
paired outcome counts, and known-gap/unknown-remainder/closed coverage.
A tie in this table means both or neither **saw a conflict**, not equal
quality. These permutations are neither independent samples nor estimates
of production accuracy. There is no latency measurement, automatic
arbitration, real account, or user data.

[Fixed controls and numerical expectations](order-sensitivity-cases.json)

# Same notes, different ranks

With the same ten IDs in every list, checking **six** head-heavy candidates
kept **18/84** useful notes. Checking just **three** dispersed candidates
kept **27/84**. The difference comes from the supplied order. Kairos did not
rerank anything.

From the repository root, Node.js 22+, no install or network:

```sh
node evaluation/paired-budget.mjs
node evaluation/paired-budget.mjs --json
node --test tests/paired-budget.test.mjs
```

## Same prefix, different policy

Each pair keeps the order of both the stale and the eligible subsequences.
Only their interleaving changes. Within each placement, the raw and gated
reads see the **same three IDs** and may return up to three.

| Placement | Read | Targets kept | Empty | No target | Stale returned / exposed | Positions |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Head-heavy | Raw | 9/84 | 0/28 | 19/28 | 72/72 | 84 |
| Head-heavy | Gate | 9/84 | 16/28 | 19/28 | 0/72 | 84 |
| Dispersed | Raw | 27/84 | 0/28 | 5/28 | 48/48 | 84 |
| Dispersed | Gate | 27/84 | 0/28 | 5/28 | 0/48 | 84 |

The gate removes stale IDs but cannot add unseen targets. On the gated
read, dispersing stale IDs recovers more targets in 18 pairs, ties in ten,
and loses none. The raw control does no provenance checks; equal prefix
sizes are not equal compute.

**A nonempty response can still be useless.** Look up `headSlot: 4`,
`roomSlot: 1` in the JSON. The gated front window is empty. The dispersed
window sees `qa-d, room, qa-e` and keeps just `room`. Five dispersed outputs
at this budget contain only the unrelated room note.

## Wider prefix, different cost

Same orders and cap. Doubling candidate positions does not double the
number of output slots.

| Placement | Read | Targets kept | Empty | No target | Stale returned / exposed | Positions |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Head-heavy | Gate at 6 | 18/84 | 4/28 | 10/28 | 0/144 | 168 |
| Dispersed | Gate at 6 | 54/84 | 0/28 | 0/28 | 0/96 | 168 |

Widening helped 9 of 28 head-heavy ranks and 23 of 28 dispersed ranks.
All other pairs tied. For `headSlot: 1`, `roomSlot: 2`, the dispersed
output grows from `report` to `report, room`: one more note, no extra target.

## What is controlled?

- **Labels:** the query asks for current test instructions. The same ten IDs
  appear exactly once in each ranking. Six retired QA nodes still cite v1
  against v2 sources. The eligible notes are three targets (`tests`,
  `coverage`, `report`) and the unrelated `room`. The extra `neutral` probe
  from the shared [snapshot](ranked-window-snapshot.mjs) is never offered.
- **Placement:** a 1 denotes an eligible ID. The head-heavy arm puts a single
  1 in slot H of the first seven, followed by three 1s. The dispersed arm
  takes ten-bit masks with four 1s, no adjacent 1s and no run of three 0s.
  From 18 such masks the [generator](paired-budget-cases.mjs) uses seven
  without replacement. Each H from 1 to 7 gets one mask. In each block the
  room takes each of the four eligible positions once, in both arms.
- **Seed:** sort ascending by the hex SHA-256 of UTF-8
  `kairos-paired-budget/v1:TAG:VALUE`. Use tag `spread` for the masks, then
  `stale-H` and `target-H` for ID order, replacing H with the block number.
  Clock, scope, snapshot and cap are the same as in the
  [four prefix examples](RANKED-WINDOW.md). The [runner](paired-budget.mjs)
  reuses their real adapter and scorer. Read labels are not passed to the gate.
- **Units:** three eligible, relevant targets per rank × 28 ranks = 84 target
  opportunities per arm. Empty means no ID survived. No target includes empty
  and nonempty results with zero useful notes. Exposures count stale IDs in
  the supplied prefix. Positions measure candidate slots, not total work or time.

The direction of the opening comparison follows from the design. Any
admissible spread prefix of three has at least one eligible position. Each
such position holds a target in three of four room rotations. That guarantees
at least 7 × 3 = 21 targets, already above the 18 for head-heavy six. These
are deliberately constructed stress cases, not independent queries, a real
retriever evaluation, or an estimate of how often stale notes occur.

## Reproduction

Protocol `synthetic-paired-budget/v1`, Node.js 24.24.0 on Linux.
SHA-256, UTF-8 with final LF:

```text
734e1c32255b83b791d01cc7c0b077f99a2381a803f172455e83f86489002e6d  paired-budget-cases.mjs
d61b4ce7992fb9603a7d49a30e8a58e5c8de6cdae5b9ccd20f2f1bc5c23f76aa  --json stdout
```

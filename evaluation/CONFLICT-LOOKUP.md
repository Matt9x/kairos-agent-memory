# One extra check: follow the rank or follow the field?

Run from the repository root with Node.js 22+. No install or model needed.

```sh
node evaluation/conflict-lookup.mjs
node evaluation/conflict-lookup.mjs --json
node --test tests/conflict-lookup.test.mjs
```

The synthetic reader has one daytime theme colour. A brief (`a`) says
teal, a sketch (`b`) says plum, and a legend (`badge`) sets an independent
badge colour. The question supplies the project, entity, environment and
field. Each read starts with `a`. **Which other note should we check?**

- **Blind +1** follows the next rank.
- **Directed +1** asks the exact slot index for the first other ID in
  lexical ID order. The index stores no colour or text. If it is missing,
  from a different generation, or has no peer, the reader visibly falls
  back to the next rank. There is no retry if a nominated ID is ineligible.
- **All +N** checks the entire supplied ranking, including the first note.
  It spends two or three extra checks here. Only the independent fixture
  inventory plus checking all its IDs closes the sample.

## Read the counterexample

| Case | Ranking | Blind +1 | Directed +1 | All ranked |
| --- | --- | --- | --- | --- |
| hidden | a, badge, b | badge: unresolved | b: conflict | +2: conflict |
| matching-peer | a, b, badge, a2 | b: conflict | a2: unresolved | +3: conflict |
| both-miss | a, badge, b, a2 | badge: unresolved | a2: unresolved | +3: conflict |

The second and third rows add an independently cited teal note, `a2`.
It sorts before `b` in the same slot. The index finds a valid peer, yet
both notes agree and the disagreement remains outside that read. Two teal
citations are not a vote. Even the ranker misses the conflict in row three.
These are designed cases, not estimates of how often either method wins.

In the transcript, **R** means both values need human review, **?** means
no conflict was seen in the checked subset, and **-** means none was found
among eligible notes in the closed sample. Compare `agreement` with
`no-inventory`: the same three statements, but only the former can close.
See `coverage.unexamined` in JSON for known gaps (`null` for unknown).
No path selects a winner, applies settings, or interprets prose.

## Replay the three orders

Run `node examples/recovery/build.mjs --lab` at the repo root. Open
`dist/kairos-lab.html` by itself, choose a language, then try all three
orders in **Conflicts**. Use Tab to reach a group and the arrow keys to
change a selection. **Recovery** keeps the separate nine checkpoint reads.
The build interrupts only its own temporary demo writers; opening the
file replays synthetic results offline and never starts those processes.

Expand **Inspect this read**. Compare the selected JSON row with
`node evaluation/conflict-lookup.mjs --json` by case name. Its displayed
SHA-256 covers the full 12-case CLI output, including the final line feed.
The browser replays the original ID ordering rule, without choosing a new
peer or running a new experiment.

## What is paid for and what is trusted?

All arms pass their selected IDs once through the [same reader](../examples/context-conflict.mjs).
`extraChecks` counts candidate positions after the common anchor, even if a
source was revoked or its version changed. In `revoked` and `revision`, look
for `directed.filtered: ["b"]`; only the brief survives in that read.

Only the directed arm needs the index. The report lists the number of
metadata rows used to build it (usually three; four with `a2`, two for the
incomplete index, zero when missing), then key lookups and posting IDs read.
An old index still cost three rows to build. These are logical counts, not
equal total work, time, token savings or disk I/O. Eligibility and coverage
can traverse the in-memory snapshot; building the index also sorts postings.

The host supplies a coherent view and a fixed expected generation (42).
A mismatched **view** stops the experiment. A mismatched **index** cannot
provide a hint. Even a matching label does not prove index completeness:
`incomplete` omits `b` at generation 42. The trace includes current eligible
statements and versioned citations, never cached words from the index.

[Inputs](conflict-lookup-cases.json) · [Hand-written expected reads](../tests/fixtures/conflict-lookup.json) · [Reader tests](../tests/conflict-lookup.test.mjs)

# Try the same slot, in upstream order

The original lookup picks the first same-slot ID in lexical order. This
**experimental** adapter instead picks the first same-slot ID in the
**supplied ranking**. Neither strategy uses the colour to nominate an ID.
Both pass selected IDs through the same current evidence and version checks.
This comparison changes no default, production ranking, or retrieval rule.

From the repo root, with Node.js 22+:

```sh
node evaluation/ranking-stability.mjs
node evaluation/ranking-stability.mjs --json
node --test tests/ranking-stability.test.mjs
```

The reader uses one fixed ranking, current view and candidate pool per paired
read. The index only nominates IDs already in that supplied pool. If the
index is absent, against a different generation, or has no same-slot **ID
to nominate in that pool**, fall back to the next rank. Eligibility is
checked afterwards. An ID rejected at that stage still uses a check.
The prototype does not expand the supplied ranking or reuse cached text.

## What became stable?

The [previous study](ORDER-SENSITIVITY.md) is kept byte for byte. In its 32
shared renamings across 12 controls, **rank-first always chooses the same
underlying notes**, conditional on that unchanged upstream ranking.
The original ID policy does not: it can choose a different same-colour
peer after only a label changes. No claim about an actual ranker's own
tie-breaking follows.

| Preserved control | Next rank | ID order | Rank-first |
| --- | ---: | ---: | ---: |
| matching-peer, pure renamings | 6/6 | 3/6 | 6/6 |
| both-miss, pure renamings | 0/6 | 3/6 | 6/6 |
| Two allowed orders in a fixed score band | 1/2 | 0/2 | 2/2 |
| Five tied peers, +1 | 48/120 | 0/120 | 48/120 |
| Five tied peers, +2 | 84/120 | 0/120 | 84/120 |
| Five tied peers, +3 | 108/120 | 120/120 | 108/120 |
| Five tied peers, +4 | 120/120 | 120/120 | 120/120 |

These count **visible conflicts**. With five tied peers all in the same
slot, rank-first and simple next-rank give identical individual traces,
not just matching counts. At +3 the ID policy catches 12 that both ranking
methods miss. At +4 all see a conflict, and every short read still leaves a
candidate unchecked. Reordering genuinely tied peers can still change what
you see.

## What did not improve?

- **first-peer-agrees**: the higher-ranked teal peer spends the only extra
  check; the ID policy instead looks at a later plum peer and sees conflict.
- **first-peer-revoked**: rank-first nominates a revoked source. The real
  reader withholds it and does not retry by spending a second check.
- **only-unrelated-prefix**: all three choose the badge. Even reading every
  supplied rank still leaves a known unchecked sketch. The independent
  inventory names the gap; it does not add a candidate to the input.
- **only-unrelated-open**: the same supplied list with no independent
  inventory reports an unknown remainder.

`--json` retains the default and extrema, witness indices, paired
wins/losses/ties, decisions and coverage. Separate counters track candidate
checks, index-build metadata rows, and extra nomination work (key, posting
IDs loaded to form a set, rank positions examined and fallback scans).
These are logical units, not a claim of latency, I/O or compute equivalence.
All cases and permutations are synthetic, paired, not estimates of traffic.
A detected conflict still calls for a person; no write or winner selection.

[Fixed inputs and outcomes](ranking-stability-cases.json)

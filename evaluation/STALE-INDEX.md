# Why did a search for tea return water?

A cafe changed its menu. Its memory ID stayed the same. The updated statement
was reviewed and confirmed, so a host that saved only the old matching IDs
can now deliver **current water information for a tea query**.

From the repository root, with Node.js 22+ and no install or network:

```sh
node evaluation/stale-index.mjs
node evaluation/stale-index.mjs --json
node --test tests/stale-index-eval.test.mjs
```

## Three reads of the same current snapshot

| Host input | Candidate IDs | Positions checked | Extra text checks | Delivered | Off topic / delivered | New tea notes missed |
| --- | --- | ---: | ---: | --- | ---: | ---: |
| Cached IDs | D, A, C | 3/3 | 0 | A, C | 1/2 | 1/1 |
| Rebuilt index | D, B, C | 3/3 | 0 | B, C | 0/2 | 0/1 |
| Cached IDs + current text | D, A, C | 3/3 | 2 | C | 0/1 | 1/1 |

**A** switched from green tea to water. Dropping A fixes the off-topic
return, but it cannot find **B**, which switched from water to black tea.
Only rebuilding the ranking discovers B here. **C** switched from green tea
to mint tea; each read keeps its current text. **D** still lists jasmine tea
but its source was withdrawn. It ranks first so a two-item output cap
cannot conceal a failed source check. None of the reads returns D.

## Reproduce the boundary

1. The [fixture](stale-index-cases.mjs) contains four synthetic menus.
   Index their confirmed notes with `buildMemoryIndex`; keep the IDs
   matching the literal string `tea` in fixture order.
2. Revise A, B and C at the source. Reconcile, update each statement and
   reference, then explicitly confirm all three in the fixture. Withdraw
   D's source after that pass, leaving its claim status `confirmed`.
3. The [runner](stale-index.mjs) takes either the cached IDs or IDs from
   a newly built index. Only IDs cross into [recallRanked](../examples/ranked-recall.mjs).
   It checks the same current snapshot and returns up to two items.
4. The third read checks only the current text of items already returned.
   In `rows.rechecked`, compare `gate.items`, `textChecks` and `delivered`:
   the adapter filled both slots, the host kept just C. A text check cannot
   grant eligibility, undo source checks or refund positions. There is no refill.

This models a host that has discarded the original hit text and revision.
The built-in `searchMemory(oldIndex, current, request)` also checks indexed
revisions. In this case it returns nothing: even C changed. With a fresh
index, built-in search returns B and C. For an external index, refresh the
affected entries when their content changes; a final literal check is only
a fallback for a literal query.

The synthetic statements match their source text exactly. The fixed query
is one lowercase ASCII term. The labels do not evaluate semantic relevance
or guide retrieval. Counts cover candidate positions and explicit post-checks,
not index construction, scans, timing or end-to-end cost.

Reference run: `synthetic-stale-index/v1`, Node.js 24.24.0 on Linux.
SHA-256 of UTF-8, two-space JSON indentation, including the final LF:

```text
7a0f88ebc46004a2f6bfc34d21208da90c731304077b75a1a6575689b500f61b  input field (expanded fixture)
57995d0ee51314f35d79e9003d5f52ba7b319988a196da3c5be6978705b0b087  --json stdout
```

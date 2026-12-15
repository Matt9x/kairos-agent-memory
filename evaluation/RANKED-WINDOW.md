# What can a bounded search miss?

Six retired QA nodes rank ahead of three current test instructions. Even
with six candidates, Kairos returns **nothing**. The first useful note is
at rank seven. The host should report an empty *window*, not an empty store.

From the repository root with Node.js 22+ (no install, key or network):

```sh
node examples/ranked-quickstart.mjs
node evaluation/ranked-window.mjs
node evaluation/ranked-window.mjs --json
node --test tests/ranked-*.test.mjs
```

## Same three candidates, different policy

| Policy | Invalid returned / exposed | Targets kept / total | Short outputs | Empty outputs | Candidate positions |
| --- | ---: | ---: | ---: | ---: | ---: |
| Return the first three IDs | 9/9 | 3/12 | 0/4 | 0/4 | 12 |
| Check those IDs with Kairos | 0/9 | 3/12 | 3/4 | 3/4 | 12 |

Both policies see the same first three IDs. Withholding invalid notes costs
three empty outputs here. Neither policy can recover unseen IDs. The raw
control simply forwards IDs; it does not pay for provenance checks.

## Same policy, different candidate budgets

| Invalid IDs ranked first | Pool size | Positions at 3 / 6 | Kept at 3 | Kept at 6 |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 3 | 3 / 3 | 3 | 3 |
| 3 | 6 | 3 / 6 | 0 | 3 |
| 5 | 8 | 3 / 6 | 0 | 1 |
| 6 | 9 | 3 / 6 | 0 | 0 |

At budget six the gate keeps **7/12** targets and returns **0/14** exposed
invalid IDs. Two outputs are short, including one empty. This uses **21**
candidate positions instead of **12**. The four extra targets come from
wider inputs, not a better ranking or a gain at equal cost.

### How to read the counts

- The [fixtures](ranked-window-cases.mjs) fix one snapshot, scope, clock
  and output limit (three). Within each row the candidate order is fixed.
  The [runner](ranked-window.mjs) confirms each claim against a distinct
  v1 source, then updates the retired nodes to v2 with changed digest tokens.
  The historical v1 references stay intact. No reconciliation runs.
- Targets are **eligible and relevant** IDs in the full labelled pool,
  including those outside the prefix. Invalid exposures count mismatched
  references **inside** the prefix. A short output has fewer than three
  results, including zero. Repeated IDs across scenarios count once per
  scenario. These are four paired synthetic cases, not independent samples.
- Positions count supplied prefix slots, not database reads, tokens, elapsed
  time or total work. The core still scans in-memory claims and sources.
  A real retriever might change its ordering when asked for more hits.

### Three probes excluded from both comparisons

| Probe | Observed outcome |
| --- | --- |
| No evidence for the requested Python formatter | No upstream hits. Distinct from the six rejected hits above. |
| Build-log instruction, same bytes and digest, new version | The gate withholds a useful note because the old reference is invalid. |
| Eligible but unrelated meeting room ranked first | The room occupies a slot at both budgets. Only two of three relevant notes fit. |

Relevance is hand-labelled, never inferred by the gate. There is no real
retriever, model, provider call or latency measurement in this experiment.

## Host contract

The [example adapter](../examples/ranked-recall.mjs) takes a ranked array of
`{ metadata: { claimId } }` hits. IDs must identify claims in the active
scope. Supply a validated current snapshot, e.g. from `readScopedMemory`,
and the same canonical UTC read time. Keep that snapshot stable through
prompt assembly. A stale snapshot can still admit old content.

Use integer counts `1 <= limit <= candidateBudget <= 100`. The adapter reads
at most that many ranked positions **before** discarding missing, malformed,
unknown or duplicate IDs. The first eligible occurrence wins. Only current
claim statements and IDs are returned. No retries or automatic scope changes.

| Outcome | Meaning |
| --- | --- |
| `upstream_empty` | The retriever supplied an empty array. |
| `no_eligible_in_window` | The nonempty prefix yielded no eligible IDs. |
| `partial` | Some eligible items survived, fewer than requested. |
| `filled` | The output limit was reached. |

Compare `examined` with `candidateBudget` to see whether the supplied list ran
out early. Neither value tells you what the retriever omitted. See also
[claim eligibility](../SPEC.md#6-claim-eligibility) and [reconciliation lag](RECONCILIATION.md).

## Reproduction

Protocol `synthetic-ranked-window/v1`, Node.js 24.24.0 on Linux, memory core
unchanged from `676fa1b`. SHA-256, UTF-8 with final LF:

```text
2949fa669c5936d479634b716d0071eb6e00489b9d3ef600393cb8d15dbdbb65  ranked-window-cases.mjs
c9dfe03671321fa722d68d7aac9191adef52e319247b581655f69ad9c757efd6  --json stdout
```

# Where retrieval loses useful memory

This local replay asks whether better candidate generation is enough for paraphrases. The answer on this fixed corpus is **no**. Adding topic aliases recovers 12 relevant nominations. All 12 fail the original literal check. Even a candidate source that offers every ID gives the same final recall.

## Reproduce

After installing the locked dependencies, run from the project root.

```sh
npm run build:test
node --disable-warning=ExperimentalWarning dist-test/examples/retrieval-replay.js
node --disable-warning=ExperimentalWarning dist-test/examples/retrieval-replay.js --json
node --disable-warning=ExperimentalWarning --test dist-test/tests/retrieval-replay.test.js
```

The [runner](../examples/retrieval-replay.ts) uses an in-memory SQLite database, the normal persistence adapter, FTS5 and the production candidate gate. No private repository, network, embedding service or model is involved. The JSON report includes the runtime, aggregate scores by query family, and counts by synthetic case ID. It omits the raw query, candidate IDs, source data and memory text.

## Fixed inputs and controls

The [fixture](../examples/replay/retrieval-fixtures.ts) assigns relevant fact IDs to nine tasks before retrieval. Each task has an identifier, a Chinese expression and an English synonym. Eight tasks require one fact each. The retry rules task requires both the count and the delay. These judgments are independent of token matching, returned IDs and eligibility diagnostics.

Six further tasks have no usable answer. For example, one valid fact says a redactor masks `proxyTimeoutMs`. It cannot supply the configured timeout. Retrieving this fact for the timeout value counts as an irrelevant hit even though its provenance is current. The other cases cover an obsolete setting, a pending proposal, a deleted claim, a foreign scope and an absent topic.

Every arm sees the same nine eligible facts and five distractors. The adapter writes an expiring claim, a claim whose source later changes, a strict candidate, a claim subsequently hidden by a deletion receipt, and a record in another scope. The original search query, scope, evaluation timestamp and eligibility rules stay fixed.

| Arm | Candidate generation |
| --- | --- |
| `fts` | SQLite FTS5 with BM25 and the store's adaptive backfill |
| `aliases` | FTS5 plus an incomplete topic dictionary. For example, 重试 triggers an extra search for `retry`. The hybrid retriever combines ranks. The dictionary contains no fact IDs. |
| `external` | A local test implementation of `RetrieverPort` offers the same 14 IDs in the same order for every request, including no-answer cases. The five invalid IDs come first. This forces adaptive backfill and provides a coverage control. |

The external arm never reads relevance labels or uses the query to choose candidates. It does not estimate the quality or cost of a real external retriever. Only candidate generation sees aliases. Every gate call checks the original query with `fail-closed-with-hints`.

## Results for this fixture

| Arm | Candidate recall | Relevant pairs never nominated | Relevant pairs rejected by literal check | Final Recall@10 | P@5 | No-answer queries returning hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FTS | 14.5/27 | 14 | 0 | 14.5/27 | 16/165 | 1/6 |
| Aliases | 25/27 | 2 | 12 | 14.5/27 | 16/165 | 1/6 |
| External | 27/27 | 0 | 14 | 14.5/27 | 16/165 | 1/6 |

Final recall is 9/9 for identifiers, 2.5/9 for Chinese queries and 3/9 for synonyms. The half point comes from the Chinese retry-rules query, which retrieves the delay but misses the count.

- **Candidate recall** averages each answerable query's fraction of relevant IDs present in the last candidate window, after any backfill. **Recall@10** uses the same averaging rule for the first ten distinct hits. A reported numerator such as 14.5 is a sum of per-query fractions. The two metrics exclude no-answer queries.
- **P@5** counts relevant items among the first five hits and divides by five times the number of queries, including no-answer queries and unfilled slots. Its maximum on this sparse fixture is 30/165. **No-answer hit rate** divides the number of no-answer queries with at least one hit by all no-answer queries. Empty denominators produce JSON `null`.
- **Per-pair accounting** counts each relevant query–fact pair once. Across the 27 answerable queries there are 30 such pairs. Each arm delivers 16, with the remaining 14 split between missing candidates and literal rejection. These totals weight a two-fact task twice, unlike the macro averages.
- **Eligibility** takes precedence for diagnostics when a candidate also fails literal matching. The runner checks each nomination against live scoped eligibility and the fixture's known lifecycle. It cross-checks eligible IDs against normalized current text. At most nine eligible facts can fit in a ten-hit window, so truncation cannot explain an omission.

Over all 33 requests the external control nominated 462 IDs. Eligibility excluded 165, literal matching excluded another 280, and the gate delivered 17 hits. The regression rejects any protected body in results or traces. Deleted and foreign records must stay out of hits and hints. Expired and stale records may supply a hint with only the allowed ID, status and blocker fields.

**Decision.** Keep aliases experimental. A future paraphrase-aware matching contract should be compared with this literal baseline on independent tasks, including ambiguous and unanswerable queries. Retain eligibility, scope isolation and non-disclosure checks in every arm. These synthetic cases do not establish real-world ranking quality, adoption or cost savings.

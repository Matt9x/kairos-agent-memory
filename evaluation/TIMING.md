# Diagnosing a synthetic timing failure

The [benchmark](../src/features/retrieval/benchmark.mjs) uses generated data and
handcrafted vectors. Its desktop budget is a local regression check. It is not
a measurement of a phone, a service or a learned embedding model.

For a timing-only run from the repo root with Node.js 22+, keep stdout even on
failure. The command writes one JSON record to stdout **before** enforcing the
limits. The error goes to stderr; an exceeded limit causes a nonzero exit.

```sh
node evaluation/retrieval-timing.mjs --json > timing.json
```

For the normal retrieval tests, use
`node --test --test-concurrency=1 tests/memory-retrieval.test.mjs`.
Look for `SYNTHETIC_TIMING` and the full `SYNTHETIC_BENCHMARK` in the test log.
The same records are emitted during the full suite. A process interrupted before
the benchmark returns has no completed measurement to print.

- Each of the nine rows identifies a size (1k, 10k or 50k) and a mode
  (lexical, device-dense or union). `missed` names **every** missed budget;
  `withinBudget` covers timing only. Read the other test assertions separately.
- Search must be **below 300 ms** at p95; rebuild must be **below 30,000 ms**.
  Equality fails. A nonfinite measurement appears as `null` with a missed budget.
  The separate Android mode-selection logic is not this desktop regression.
- For each size and mode the benchmark runs 16 cases three times. The p95
  is sample 46 of 48 in ascending order, not the maximum or three-run mean.
  Counts follow the fixed loop; individual query times are not exported.
  Rebuild is a separate duration, not a percentile. Union adds the two rebuilds.
- Compare Node version, CPU, architecture and runner. `availableParallelism` is
  Node's estimate, not a quota. `testConcurrency` reports a configured file limit
  or `default` / `unknown` when not explicit or unavailable. A standalone run
  has no test-file limit. No field measures actual host contention.
- To exercise the failure path without timing any searches, run
  `node --test tests/retrieval-timing.test.mjs`. Its control processes supply
  explicitly labelled injected readings, including an over-budget number.
  Do not combine those with measured results.

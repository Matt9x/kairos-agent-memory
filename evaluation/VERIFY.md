# Reproduce the six synthetic reports

From the repository root, with Node.js 22+ and no install, network or key:

```sh
node evaluation/verify.mjs
node evaluation/verify.mjs --json
```

Look for **6/6 synthetic protocol outputs match 4472f50.** This counts
matching reports, not correct predictions. One report deliberately shows
that three still-useful instructions get withheld. That result should match
too. Each line uses its own policy, observations and denominators.

| Report | What to compare |
| --- | --- |
| [Source drift](REPORT.md) | Stale returns among blocked IDs, valid rejections among eligible IDs |
| [Reconciliation](RECONCILIATION.md) | Stale IDs returned before and after reconciling the same source changes |
| [Ranked window](RANKED-WINDOW.md) | Target coverage at two budgets and the actual positions checked |
| [Paired rankings](PAIRED-BUDGET.md) | Targets kept and empty responses at budget three, by placement |
| [Neutral edits](NEUTRAL-EDIT.md) | Before reconciliation: missed useful actions versus obsolete returns |
| [Stale index](STALE-INDEX.md) | Off-topic notes among delivered items, new matches missed among new matches |

## How matching works

The [read-only verifier](verify.mjs) runs each listed CLI with `--json`
in a separate Node process, one at a time. The [frozen manifest](evidence-baseline.json)
contains IDs, protocols and SHA-256 digests, not executable commands. The
verifier requires its exact ordered set of IDs, uses no shell, and limits
each run to 10 seconds and 1 MiB of buffered output per stream.

A match requires a successful process, parseable JSON, the named protocol
and the exact reference stdout bytes, including indentation and final LF.
Only matching rows get a summary. JSON mode includes the expected and actual
digests when output is available, with fractions as `{ count, total }`.
A single changed decision can fail the check even if totals are unchanged.

## When a check fails

- **Exit 0:** all six reports match. This checks deterministic synthetic
  outputs, not real traffic, app behavior, speed or the entire unit suite.
- **Exit 1:** at least one report failed. Later reports still run. Retry the
  indicated command directly, e.g. `node evaluation/source-drift.mjs --json`.
  A missing runner, failed process, invalid JSON, different protocol or
  `output-drift` have distinct statuses. Inspect the raw diff before treating
  a byte change as a behavior change. A timeout or output cap appears as
  `process-error` with its Node error code.
- **Exit 2:** bad arguments or a missing or invalid manifest. No protocol
  runs. Check the checkout and compare against the intended reference.

## Reviewing an intentional change

The current reference is commit `4472f505f9960dd6cff7163ec1f6e411f0d1399a`
on Node.js 24.24.0, Linux. The verifier does **not** use Git at runtime.
To investigate drift, save the individual CLI's stdout from that revision
and the proposed revision to separate files. Review changes in inputs,
decisions, denominators and formatting. If accepted, record a new protocol
version for changed semantics and review the report, manifest and tests
together. There is no automatic baseline rewrite. The manifest is a
regression reference, not a signature over a checkout.

Run `node --test tests/evidence-verification.test.mjs` to check the
verification path, including copied fixtures with a changed decision and
a missing runner. These negative controls leave the source checkout intact.

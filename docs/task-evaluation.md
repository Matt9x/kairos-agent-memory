# Paired coding-task evaluation

Use this offline report to compare outcomes already recorded for the same
task under four memory conditions. It does not run an agent, contact a
provider, execute repository code or judge a conversation. Its
`gate` is always `not-assessed`.

## Run a synthetic example

Save this fixture as `records.json` outside the repository.

```json
{
  "records": [
    {"kind":"synthetic","repo":"r1","task":"t1","seed":1,"arm":"none","client":"demo","model":"fixture","budget":"b1","delivered":false,"adopted":false,"misused":false,"passed":true,"toolCalls":3,"tokens":120,"latencyMs":25},
    {"kind":"synthetic","repo":"r1","task":"t1","seed":1,"arm":"version","client":"demo","model":"fixture","budget":"b1","delivered":true,"adopted":true,"misused":true,"passed":false,"toolCalls":2,"tokens":90,"latencyMs":20},
    {"kind":"synthetic","repo":"r1","task":"t1","seed":1,"arm":"m4","client":"demo","model":"fixture","budget":"b1","delivered":true,"adopted":null,"misused":null,"passed":true,"toolCalls":2,"tokens":100,"latencyMs":22},
    {"kind":"synthetic","repo":"r1","task":"t1","seed":1,"arm":"review","client":"demo","model":"fixture","budget":"b1","delivered":false,"adopted":false,"misused":false,"passed":true,"toolCalls":3,"tokens":110,"latencyMs":24}
  ]
}
```

From a checkout with development dependencies installed, run the following
commands with your local path substituted.

```sh
npm run build:test
node dist-test/examples/task-evaluation.js /path/to/records.json
node --test dist-test/tests/task-evaluation.test.js
```

The fixture gives one complete quartet. Compared with `version`, `review`
raises the observed pass indicator by 1 and lowers misuse by 1. The version
arm has no success, so cost per success and the relative saving against it
are both `null`. No confidence interval is available.

## Record contract

Use only the fields shown above. Keep prompts, code, model responses, raw
traces, private paths and personal data out of this file. Use opaque IDs.
The output retains client, model, budget and arm labels. It omits the
individual repo, task and seed IDs. A file is local input, not authorization
to publish its contents.

| Field | Meaning |
| --- | --- |
| `kind` | `synthetic` for generated controls, `internal-agent` for controlled internal runs, `external-agent` for observed external runs. Labels are caller assertions. |
| `repo`, `task`, `seed` | Identify the repository, frozen task and repetition. An integer and its decimal string designate the same seed. |
| `client`, `model` | Fixed client and model version IDs. Use a different ID when either changes. |
| `budget` | ID for one frozen protocol covering time, token limits, tools, access, revision pinning and cache treatment. Actual enforcement requires separate evidence. |
| `arm` | `none` reads current code without persistent memory, `version` displays a dated or versioned claim without filtering, `m4` uses the frozen baseline, `review` uses the candidate workflow. Optional extra arms may use names like `without-hints`. |
| `delivered` | The claim body reached the agent. A stale hint without that body does not count. |
| `adopted`, `misused` | Observable use of a delivered claim, and use of an erroneous old fact in an action. Retrieval alone proves neither. |
| `passed` | Outcome of an independent hidden check. Use `null` if no reliable result exists. |
| `tokens`, `toolCalls`, `latencyMs` | Total attempt cost, including failures, retries and any allocated writing or review work. Counts are nonnegative integers. Milliseconds may be fractional. |

Unknown flags or costs must be explicit JSON `null`. A false observation is
distinct from an unobserved outcome. No memory outcome can be true for
`none`. An observed lack of delivery rules out adoption and misuse, and an
observed lack of adoption rules out misuse. Invalid values, unexpected fields,
duplicate arms or mismatched budgets for a pair stop the run.

## Interpret the report

- Each `strata` entry covers one kind, client, model and budget. Pairs use
  repository, task and seed. Record each attempted arm, even failures. A
  missing arm is counted in `arms[arm].missing`. An entirely absent task
  cannot be recovered from outcomes, so compare the report with a separately
  frozen task manifest.
- Per-arm binary rates use `yes / known`. Null outcomes are counted in
  `unknown`. Conditional adoption uses only observed deliveries.
  Latency percentiles use nearest ranks among known times. Per-success cost
  divides **all** attempt costs by successes. Missing costs, missing runs,
  unknown pass outcomes or zero successes suppress that ratio.
- `reviewMinus[arm]` includes only complete four-arm sets. An extra control
  must also be present for its own comparison. Each metric drops only pairs
  with an unknown endpoint for that metric and counts exclusions. First take
  the mean of the paired differences in each repository, then weight each
  repository equally. A pass delta of 0.03 means three percentage points.
  Negative misuse, latency and cost deltas favor review.
- `tokenSavingPerSuccessFraction` is a separate pooled descriptive ratio.
  It equals (baseline cost per success − review cost per success) divided by
  the positive baseline cost per success. Incomplete comparisons return
  `null`. The interval on the per-attempt token difference does not apply to
  this ratio.

For non-synthetic observations, the tool reports a 95% percentile interval
only when **all** pairs contribute to the metric, at least 20 repositories
contribute, and repository means vary. It resamples the repository means
2,000 times with replacement using fixed-seed xorshift32 and nearest ranks.
Otherwise `ci95` is `null`. The minimum is a reporting convention. It does
not establish statistical power or independence. Overlapping repositories,
reused prompts, client effects, incomplete adoption labels and multiple
comparisons still require review. Predefine task selection, allocation,
decision thresholds and sample size before interpreting comparative results.

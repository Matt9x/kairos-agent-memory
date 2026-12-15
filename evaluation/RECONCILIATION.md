# Is confirmed status enough between updates?

The release guide still says to deploy from stable. Approval was just revoked.
The stored deployment note is still `confirmed`. What reaches the agent before
the next reconciliation pass?

Run from the repository root with Node.js 22+. No install, network or key:

```sh
node evaluation/reconciliation.mjs
node evaluation/reconciliation.mjs --json
node --test tests/reconciliation-eval.test.mjs
```

## Only the gap before reconciliation separates these policies

| Read relative to reconciliation | Gate | Stale returned ↓ | Valid rejected ↓ |
| --- | --- | ---: | ---: |
| Before | Confirmed status only | 4/4 | 0/6 |
| Before | Kairos live check | 0/4 | 0/6 |
| After | Confirmed status only | 0/4 | 0/6 |
| After | Kairos live check | 0/4 | 0/6 |

Both reads happen **after** the source event. The first uses the original
confirmed claims. For the second, both gates receive the result of the same
`reconcileMemorySources` call, which moves affected claims to `needs_review`.
The source rows, time, historical references and ranked IDs stay fixed. If
reconciliation always finishes before a read, these cases show no advantage
for the live check. No timing or frequency of such gaps is measured.

## Check one case

In `approval-revoked`, the deployment note requires **both** a guide and
approval. Only the approval's `invalidatedAt` changes. Neither its version
nor its digest changes. The independent test note relies on a test plan.

| Read | Deployment status | Status only | Kairos |
| --- | --- | --- | --- |
| Before | confirmed | deploy, test | test |
| After | needs_review | test | test |

The [fixtures](reconciliation-cases.mjs) also cover approval removal, a
revised guide without a successor claim, a revised test plan that leaves
the deployment note eligible, and an unchanged control. The [runner](reconciliation.mjs)
uses `filterEligibleClaimIds` on the same IDs as a local `status === 'confirmed'`
filter. This is an ablation of the read policy, not a third-party replication.

**Denominators per row:** five synthetic scenarios × two IDs. Four candidates
have invalid provenance under [SPEC §§5–6](../SPEC.md); six are eligible.
Count returned IDs from the first group and omitted IDs from the second.
The same ten decisions are paired across rows, not forty independent samples.

## Coverage cost: same text, new version

The separate `version-only` probe increments the guide version while keeping
its bytes, digest and approval unchanged. The deployment instruction has the
same meaning by construction, but its stored reference no longer matches.
Before reconciliation, the status filter keeps this one useful note and
Kairos drops it. Afterwards both drop it. The test note survives throughout.

This probe is excluded from the table. It measures one known-equivalent
instruction, not semantic accuracy. Integrations should choose what warrants
a version bump and review blocked claims before refreshing their references.

## Reproduction

This is a separate protocol from the [v1 clock comparison](REPORT.md).
Reference run: `synthetic-reconciliation-lag/v2`, Node.js 24.24.0 on Linux,
core at `737d115`. SHA-256, UTF-8 with final LF:

```text
69f5997f91e80416c56c66b9ceec713a35472d8e189f151e10d3a2fac66bb463  reconciliation-cases.mjs
edcb25ceda6b0ca6286bea5d2c97456fb13e209b628666621e1888ba4a454f12  --json stdout
```

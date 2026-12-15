# What does conservative invalidation cost?

A release desk adds a comment above “Release approved.” The permission in
this fictional policy stays the same, but the claim still cites the old
record. Change **approved** to **rejected** in the same layout and the
instruction really does need to stop. What does the agent get in each case?

Run from the repository root in Node.js 22+. No install, network or key:

```sh
node evaluation/neutral-edit.mjs
node evaluation/neutral-edit.mjs --json
node --test tests/neutral-edit-eval.test.mjs tests/reconciliation-eval.test.mjs
```

## Two different costs

| Read relative to reconciliation | Policy | Still-useful actions missed | Obsolete actions returned | Unaffected notes kept |
| --- | --- | ---: | ---: | ---: |
| Before | Confirmed status only | 0/3 | 3/3 | 6/6 |
| Before | Kairos live check | 3/3 | 0/3 | 6/6 |
| After | Confirmed status only | 3/3 | 0/3 | 6/6 |
| After | Kairos live check | 3/3 | 0/3 | 6/6 |

Both reads follow the edit. Before reconciliation, a status-only read
returns both notes regardless of the change. Kairos withholds the target
in **both** arms: the historical reference no longer matches. Reconciliation
moves the target to `needs_review`, so both policies withhold it afterwards.
Reading more candidates cannot recover the target here: both IDs were
already checked. To restore a still-useful instruction, review the new
source, update the references and confirm the claim separately. See the
[file replay](../examples/file-replay.mjs) with `--recertify`.

## What changed?

Each [pair](neutral-edit-cases.mjs) starts from the same two confirmed notes.
Only the named source changes from v1 to v2. Both variants change bytes
and have equal UTF-8 length within the pair. The second variant modifies
one more word than the first.

| Source → target | Still applies | Obsolete | v2 bytes each |
| --- | --- | --- | ---: |
| Guide → deploy | Indent and add a final newline | Same format, stable → canary | 22 |
| Approval → deploy | Add a release desk comment | Same comment, approved → rejected | 32 |
| Plan → test | Add a unit tests comment | Same comment, Vitest → pytest | 24 |

Here the guide and plan each prescribe one exclusive choice. Deployment
requires both the guide and an affirmative decision. The approval document
stays visible even when it records rejection. Whitespace and comment lines
carry no authority in this fixture. These are fixed **action labels**, never
inputs to the gate. All six target references are stale by contract, even
when the action would still be useful. No label authorizes a read or action.

The [runner](neutral-edit.mjs) reuses the [reconciliation experiment](RECONCILIATION.md):
same scope, clock, original sources, order (`deploy`, `test`), two candidate
positions and at most two outputs. It records SHA-256 for each new content
string. The v1 digest fields remain the original fixture identifiers.
Each row above reuses the same six edits. The other note is a control, not
a second target. These are constructed cases, not independent observations
of real edit frequencies. Keep the two risks separate.

## Reproduction

Reference run: `synthetic-neutral-edit/v1`, Node.js 24.24.0 on Linux.
SHA-256 of UTF-8, two-space JSON indentation, including the final LF:

```text
ebe105c7cc76f1dedf6ed8c6c3719dbfe9fcd23114e504e37007937ee8a9d41f  input field (expanded fixture)
2afb4ed7470947f7f915385901aa2ced55799e92e3d32e63abf70d35a36a2c0d  --json stdout
```

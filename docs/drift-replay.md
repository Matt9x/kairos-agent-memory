# Drift replay

How often does a coding agent receive an obsolete statement, and how often is it asked to recheck a statement that is still true? This offline regression exercises the real file and symbol resolvers and the in-memory kernel with a fixed set of JavaScript examples.

## Reproduce

Use the project's supported Node version. After installing the locked dependencies, run these commands from the repository root.

```sh
npm run build:test
node dist-test/examples/drift-replay.js
node dist-test/examples/drift-replay.js --json
node --test dist-test/tests/drift-replay.test.js
```

The default view shows the decision matrix. The JSON command writes one report to stdout with the schema, package and runtime versions, platform, decisions, blocker codes, counts and controls. It omits source paths, statements, source text, identifiers, digest values and source version tokens. No repository, model, credentials or network connection is required at runtime. Each run writes one generated file to a new temporary directory and removes it afterwards.

## What the 24 rows test

Every row starts from the same working assertion that the exported `maxRetries()` exists and returns 3. The original function calls `quota()`, which returns 3. Each arm binds the assertion to a different set of sources.

| Arm | Sources |
| --- | --- |
| `file` | The entire policy file |
| `symbol` | The `maxRetries` symbol |
| `multi` | Both `maxRetries` and `quota`, selected manually |

The [fixtures](../examples/replay/fixtures.ts) call the trusted functions directly to check behavior. They also render those functions as JavaScript for `resolveSource`. The oracle never reads the retrieval results, and no code from a workspace file is executed. A renamed export fails the original API assertion even if its new name would return 3. A separate `retryDelay()` assertion bound to its own symbol in every arm checks for collateral changes.

The [runner](../examples/drift-replay.ts) upserts changed sources while keeping historical references fixed. It marks a vanished anchor invalid. It queries the same identifier in every arm and compares the target claim across the original index, a rebuilt index and a fixed one-candidate evaluation. A hit must also pass eligibility. `hit` means the claim appears in `hits`, `review` means it appears in `staleHints`, and `miss` means neither. A hint does not settle the truth of the assertion.

| Change from the original | Assertion | File | Symbol | Multi |
| --- | --- | --- | --- | --- |
| Unchanged control, excluded from rates | True | hit | hit | hit |
| Only change the color | True | review | hit | hit |
| Rewrite the quota as 1 + 2 | True | review | hit | review |
| Change the target to return the quota plus one | False | review | review | review |
| Change only the quota to 5 | False | review | hit | review |
| Rename the target | False | review | review | review |
| Change the quota to 5, then add a legacy helper returning 3 | False | review | hit | review |
| Change the quota to 5, then restore the original revision | True | hit | hit | hit |
| Cap retries at 2 while preserving the delay | False | review | review | review |

The last two-step scenarios report the intermediate decision separately. Rollback here restores the exact original content and version token without persisting a reconciliation at the intermediate step. A new commit with identical text can have a different version token. A separate control verifies that a persisted `needs_review` remains blocked after the original revision returns.

## Reading the numbers

| Arm | Stale hits / flipped | Extra reviews / still true | Review prompts | References if every binding is rechecked |
| --- | --- | --- | --- | --- |
| File | 0/5 | 2/3 | 7 | 7 |
| Symbol | 2/5 | 0/3 | 3 | 3 |
| Multi | 0/5 | 1/3 | 6 | 12 |

The multi-source arm caught both indirect failures but still asked for a review after the equivalent rewrite. Counting all bound references per final review illustrates a possible cost. A file and a symbol differ in size, and an unresolved reference may not be readable. These counts do not measure actual reading time or tokens.

`coverage` counts rows with known truth and expected resolution over all rows. An unexpected resolution failure after seeding excludes the row from both rates. A missing baseline source fails the run. A deliberate rename remains scorable. A zero denominator yields JSON `null`. Check `silentMisses`, `stableRegressions`, coverage and the full matrix alongside the rates. The tests require 8/8 coverage per arm with zero silent misses and zero stable regressions.

## Controls and limits

- With valid sources, a false initial statement can pass `grounded`. The same `strict` proposal stays a candidate.
- A caller can run core `edit` and `confirm` with fresh references and an obsolete statement. This tests the core's semantic limits independently of any workspace review protocol.
- Cross-scope queries on current and drifted state return neither hits nor hints. Deletion suppresses the target before and after rebuilding the index. Hidden diagnostics expose only the unavailable reason.
- Correcting the locally changed retry rule preserves the neighboring delay claim.

These are hand-selected, correlated cases from one synthetic program. They are useful for regression detection only. They do not establish savings, statistical effectiveness, automatic dependency discovery, Git synchronization, SQLite durability, CLI/MCP parity or behavior in real coding tasks.

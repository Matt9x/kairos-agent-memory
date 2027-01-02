# Keep the second Git observation

**Decision — reject the clean-status shortcut.** A real write immediately after a successful empty status can delay discovery of an unbound source and leave a bound source with an incorrect version. The experiment changes no production files.

## What was tested

The baseline is commit `3f07a9701457c1ff7529f7b14b2f6cb7410f59a6`. [The candidate patch](skip-diff.patch) omits only the working-tree `diff HEAD` when HEAD and its abbreviation resolve and the raw porcelain report is empty. The comparison between commits, file reads, source digests and historical references are unchanged.

[The replay](replay.mjs) lets the real `git status --porcelain -z` finish, then writes a different value to a committed file before returning the captured empty output to the syncer. This fixes one interleaving without relying on sleeps. The **unbound** case has no prior source row or claim. The **bound** case starts with a confirmed file claim. A second sync observes the same modified file. See [the recorded observations](result.json).

| Write after status | Baseline | Candidate |
| --- | --- | --- |
| Unbound file | Discovered on the first sync as `dirty` | Missing on the first sync, discovered as `dirty` on the second |
| Bound file | New content stored as `dirty` on the first sync | New content stored as `git` on the first sync, still marked `git` on the second |

Both builds block the bound claim on the first sync. Its digest changed. On the second sync the stored digest already matches the modified content, so the version-preservation rule keeps the candidate's incorrect label. The workspace dirty flag follows the earlier status result in both builds. This interleaving demonstrates a regression in discovery and attribution. It does not establish that the baseline provides an atomic snapshot or that a stale claim was delivered.

The stable controls also use real Git processes. With no edits, the command count per sync drops from three to two. With an edit already present, both builds run three commands and discover it immediately. [Additional candidate checks](regressions.patch) cover an unborn HEAD, failed and truncated status, staged rename, repeated edits with identical size and mtime, ignored files, rejected runtime paths, historical references, stable neighboring symbols, cross-commit discovery and full scans. Those checks pass even for the rejected variant. The controlled interleaving is essential.

## Reproduce offline

Use a clone containing the pinned commit and the project's locked development dependencies, including TypeScript. Use Node.js with SQLite FTS5 and Git. Run from the project root.

```sh
node --disable-warning=ExperimentalWarning research/sync-review/replay.mjs --checks
node research/sync-review/summarize.mjs
node --disable-warning=ExperimentalWarning research/sync-review/replay.mjs --timings | node research/sync-review/summarize.mjs --stdin
```

The first command retrieves the exact inputs from local Git objects, checks source hashes, builds private copies under the ignored `tmp/` directory and runs the probes. The checks option also runs the two original Git tests on the baseline and the five tests including the additional checks on the candidate. Success means the rejection reproduced. The second command verifies the recorded timing design and prints medians. The last command repeats the timing exercise with fresh synthetic repositories and local MCP subprocesses. It takes several minutes. The runner removes its own temporary directory. It needs no network, user project, model or IDE.

## Cost of the rejected shortcut

[Recorded samples](timings.jsonl) come from synthetic single-file repositories on Windows with Node 24.18.0 and Git 2.55.0.windows.2. Both builds use the same [timing fixture patch](dirty-fixture.patch) on the pinned handoff script. The modified condition appends a comment without altering the target symbol. Each of four rounds exercises both states and both builds in counterbalanced order. Each state and build has four first calls and sixteen later calls across four fresh processes. Repository setup, a Git probe and the initial remember have already run before the first recall. MCP startup is measured separately. Each entry below is a median in milliseconds, shown as baseline → candidate.

| State | Phase | Workspace recall | MCP round trip |
| --- | --- | ---: | ---: |
| Clean | First | 533.00 → 416.15 | 674.46 → 355.54 |
| Clean | Later | 549.63 → 335.03 | 528.73 → 340.51 |
| Modified | First | 540.29 → 501.17 | 549.60 → 512.74 |
| Modified | Later | 496.49 → 516.37 | 523.58 → 481.29 |

An independent run of the packaged replay reproduced the discovery and version failures. Its [separate samples](repeat.jsonl) use the same four-round design. Run `node research/sync-review/summarize.mjs --repeat` to inspect them. Later clean workspace calls measured 495.82 → 331.89 ms and MCP round trips measured 472.15 → 347.01 ms. With a modified file the respective values were 491.02 → 497.84 ms and 480.11 → 459.23 ms.

Each recall already includes its synchronization cost. The two clients are separate measurements. The raw script's final `unboundStillHit` probes a change outside a bound symbol's slice and is separate from the file-discovery experiment above. Timings varied even when both builds ran identical Git commands. These figures support no production latency guarantee, savings estimate or real-workload claim.

A safer follow-up would measure Git process startup separately from repository traversal. A controlled trial of `git --no-optional-locks status` could check whether avoiding optional index writes saves time or instead forces repeated work on later calls. Retain the second independent check, unconditional source reads and both interleaving tests in that trial. No such change is included here.

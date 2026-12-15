# Reopen a local consumer without forgetting an observed edit

Run from the repository root with Node.js 22+:

```sh
node examples/local-workflow.mjs
node examples/local-workflow.mjs --json
```

**看一次真实文件改动如何影响交付。** The launcher creates two disposable
Chinese/English guides and a tiny external Node app, with no package
install, network, user files, or model. It starts a fresh process for each
step. Neither the launch command nor its read results execute instructions
mentioned in the notes.

| Read | What happens |
| --- | --- |
| Initial | Both originally confirmed notes pass. |
| Same-byte overwrite | The file timestamp changes; both notes still pass. |
| Real edit | `teal / 青色` → `cyan / 蓝色`. Same size and mtime, different SHA-256. The queued v1 read is withheld. A fresh read passes only the test guide. |
| Copy and reopen | Copy both sources and the observed checkpoint, not an open process. The new reader retains guide v2 and still passes only the v1 test guide. |
| Guide temporarily missing | Unknown, not an observed deletion. Hold the whole read without changing the checkpoint. |
| Exact file returns | Guide still v2. Only the unchanged test guide passes. |
| Incomplete checkpoint | A copy without observation history is withheld, not silently reinitialised. |

In `--json`, `oldTicket` is the original same-revision check using
[v26's caller](context-client.mjs). Its `snapshot_changed` has no context.
`freshRead` starts against current source bytes, using the same ranked IDs
and historical references. Check `observed`, `transfer`, and
`checkpoint` to follow digests, version numbers and copied bytes.
Nothing confirms the new guide automatically.

## Copy the pattern, not the test approvals

The [launcher](local-workflow.mjs) copies the [external consumer](local-workflow-client.mjs)
beside fixture files; it imports the current core, rank gate and v26 caller
by fixed file URLs. A minimal demo needs only these two example files,
`context-client.mjs`, `ranked-recall.mjs`, `handoff-clock.mjs`,
`src/features/memory/memoryCore.mjs`, and `src/data/localDataCore.mjs`.
The reader never derives file paths from claims, user text, or ranked IDs.

The [earlier file replay](file-replay.mjs) tests edits, removal and
recertification. This one checks a different seam: carry a verified
observation and the queued older references across a fresh external host.
Its checkpoint is a synthetic format with one controlled writer and a
fixed two-file scope. It does not verify concurrent updates, physical
deletion, machine recovery, or an imported user's historical approvals.
Only the fixture's own two notes are initially confirmed. For a real app,
supply your own trusted source inventory, authority and persistence policy.

To hand a decision to another process without carrying note text, see the
[local handoff receipt](HANDOFF-RECEIPT.md).

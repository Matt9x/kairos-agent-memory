# A matching file does not establish the active project

Run from the checkout with Node.js 22+. No install, model or network:

```sh
node examples/project-boundary.mjs
node examples/project-boundary.mjs --json
```

Two disposable worktrees start with exactly the same file `docs/使用 说明.md`,
version, SHA-256 and ranked ID. Fresh Node processes capture and hand off
each project's note with the real Kairos rules. These are physical local
files with synthetic contents. No actions in the notes are run.

| Compare | Result |
| --- | --- |
| `b-own-same` / `b-reject-a-same` | B reads its own teal note. The A ticket is withheld before B's live file read, despite identical guide bytes. |
| `b-own-different` / `b-reject-a-different` | B reads its own separately confirmed plum note after a real file change. The A ticket is still withheld. |
| `a-initial` / `a-reopen` / `a-moved` | A keeps the same citation across fresh processes and a real directory rename, with the same host-issued project ID. |
| `active-a-reads-b` / the three `missing` rows | Wrong source binding and missing bindings have separate reasons; no eligible context was established. |

**中文读法：** 路径和 SHA-256 都相同，A 的检索结果仍留在 A。B 可以用自己的
当前引用。A 实际搬迁但身份保持时，原引用可继续使用。项目未知时暂缓读取；
别把 `context: null` 当成查过以后没有可用条目的 `context: []`。

Use an explicitly bound project ID for the active task, preserve the ID
at retrieval, and resolve the current root's ID separately. This fixture
pins those values in the host launcher. The root is not identified by
path, filename, or content, and the example does not authenticate someone
else's workspace or choose an ID when a binding is missing. If the
active project changed, start a fresh read in that project. Then use
the ordinary source reference/expiry checks at delivery.

The original v26 caller already rejects the wrong core scope
(`legacyMismatch.reason: retrieval_failed`). The example adds host-level
diagnostics before any second read, not a change to Kairos' core search,
storage format or permission policy.

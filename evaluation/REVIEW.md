# Pick what to reproduce from a snapshot

Unbundle or clone the reviewed checkout, then run from its root with
**Node.js 22+**:

```sh
node evaluation/review.mjs --list
node evaluation/review.mjs smoke
node evaluation/review.mjs coherent-read --json
node evaluation/review.mjs all
```

**只核对你关心的实验，不必重建其它示例。** Use one named check or
one group. Default/`--list` shows choices without running anything.

| Choice | What runs |
| --- | --- |
| `smoke` | Two deterministic in-memory checks: source drift and handoff |
| `legacy` | Six original frozen reports |
| `later` | Seven later outputs, including the rebuilt bilingual Lab |
| `files` | Local consumer reopen, and two-source publication read |
| `all` | The 15 checks above, once each |
| One check ID | Only that entry; its normal imports still apply |

Every receipt identifies the commit and SHA-256 used as the reference.
`simulation` exercises real rules on synthetic inputs, not live traffic.
`local-files` uses actual disposable files or fresh Node processes:
the [copied consumer](../examples/LOCAL-WORKFLOW.md) reopens a real
temporary checkpoint; [coherent-read](../examples/COHERENT-READ.md)
captures two documents between a controlled real write and read.
`offline-replay` rebuilds the Lab HTML in memory from its synthetic
recordings and local fixtures; it does not open a browser or overwrite
`dist/`. Matching a report with expected withholding is still a match.

## A failing check is not permission to run something else

The failure prints one fixed **Rerun** command, e.g.
`node evaluation/handoff.mjs --json` to inspect the bytes. Then run
`node evaluation/review.mjs handoff --json` to check them against the
recorded digest. The raw command can exit 0 while printing a changed
result. For an independent check, save raw stdout to `report.json` and run
`python3 -c "from pathlib import Path; import hashlib; print(hashlib.sha256(Path('report.json').read_bytes()).hexdigest())"`.
Compare with `expected`; don't pretty-print or remove the final newline.
Python is optional. The manual Lab rerun writes an HTML preview into
`dist/`; the reviewer command is read-only against the checkout.

- **0**: selected bytes match (or list requested).
- **1**: a selected output differs, is missing, or cannot be checked.
- **2**: unrecognised arguments or selection; nothing runs.

No arbitrary paths, commands, new reference writes, network, or model
use. The [original six](VERIFY.md) and [later seven](REPRODUCE.md)
continue to have their own unchanged commands and manifests.

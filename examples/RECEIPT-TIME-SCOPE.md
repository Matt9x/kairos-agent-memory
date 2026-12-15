# A past handoff stays in the past

```sh
node examples/receipt-time-scope.mjs
node examples/receipt-time-scope.mjs --json
```

A saved [handoff receipt](HANDOFF-RECEIPT.md) records what happened then.
The reader in this fixture receives the same exact receipt in another
directory. Independently, the host can supply the project ID and a sampled
current source fingerprint, or a specific missing-file observation. Both
inputs are synthetic and grounded in real disposable files. The viewer
does not infer its current expectation from a receipt, its filename, or
an earlier positive result.

| Independent observation | What the cold reader can say |
| --- | --- |
| Same known project and observed source fingerprint | The compared inputs match **at that sample**, not a fresh handoff |
| Later edit to the test guide that previously passed | The receipt is historical; the compared sources now differ |
| Guide still physically absent | The recorded gap is observed at this sample, not a whole-source match |
| Guide returns and is actually read | The old missing-input reason is historical, not a new approval |
| Receipt copied alone, or sample missing, malformed or from another project | Current status unknown |

The later change edits a real temporary test guide after it was eligible.
A separate fresh read of that live state returns no old notes. The
record-only reader never performs that fresh check itself. Both the
matched and mismatched comparisons retain the older decision as
capture-only, with no current context or command executed.

**中文读法：** 摘要一致只说明独立采样的输入相同，旧回执仍然记录过去。文件恢复或
后来修改时，应重新读取当前项目；换目录只带旧回执、没有新的采样时，当前状态未知。

The equality check covers this fixture's sampled source versions and
bytes. It does not authenticate a sample, establish chronology after it,
check current permissions or other policies, or turn historic receipt
contents into actions. No user files, network, database or model.

When a host supplies source observations gathered separately, see
[matching fragments and one capture window](SAMPLE-COHERENCE.md).

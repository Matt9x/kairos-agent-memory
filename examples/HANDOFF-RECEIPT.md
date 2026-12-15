# Pass a past decision, not cached prose

```sh
node examples/handoff-receipt.mjs
node examples/handoff-receipt.mjs --json
```

This synthetic example calls the same [external reopen](LOCAL-WORKFLOW.md)
and [coherent publication](COHERENT-READ.md) code, then persists a compact
record in an independent temporary directory. The raw reports intentionally
show observed sources and per-note comparisons; those text fields are not
what the host delivered. A fresh consumer reads a fixed receipt file
under an independently supplied project ID. Old display history next to
it is never a substitute for the receipt.

| Read | What the record says | Advisory next step |
| --- | --- | --- |
| No candidates | Empty ranking; no delivered or withheld notes, under the same source revisions as the successful read | Start a new query in this project |
| Missing guide | Current guide unavailable; both notes held, no delivered body | Restore or verify the guide, then check sources and rerun this project's query |
| Mixed publication | Expected swatch revision differs from the actual read; no note from the pair delivered | Verify a coherent pair in this project, then query again |
| Independent test note stays | Test ID and its reference passed; old guide ref points at different bytes | Recheck the changed guide in this project before a new query |

After an actual restore, a new v34 read can again keep the independent
note. It still excludes the old guide and may produce an identical record
to the earlier successful read. Record equality does not establish time
order. No reader reuses a saved note body, auto-confirms a changed note,
executes a command or decides permission from a reason code.

**中文读法：** 没候选与缺文件暂停是两回事。冷启动只接收上次交付的编号、引用、
暂缓原因与缺的证据；恢复后回到同一项目重新核验，不从历史正文填充。错项目或带正文
的记录拒绝。

This is an optional example record, not a new protocol or an
authentication mechanism. Shape checks do not verify who made a file;
the host must independently know its project and perform a fresh read.
No user files, database, network, or model are used.

For a comparison with an independently sampled current input, see
[the receipt's time scope](RECEIPT-TIME-SCOPE.md).

For a complete local run with the same saved receipt and a separate fresh
lookup, see [the integrated handoff](INTEGRATED-HANDOFF.md).

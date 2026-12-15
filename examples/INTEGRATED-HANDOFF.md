# Run the local handoff, then restart the consumer

```sh
node examples/integrated-handoff.mjs --json
```

Use a clean checkout and Node.js 22+. This one local program asks a fixed
synthetic test question. The caller supplies existing ranked IDs and
declares the independent test note relevant; the demo is not evaluating a
retrieval model. The old guide is edited on disk. The existing local
workflow reopens it and delivers only the test note and its reference.
The caller saves a compact receipt separately, then starts a fresh
consumer with only that receipt and the information appropriate to the
next operation.

| Follow this case | Observable outcome |
| --- | --- |
| Normal after a guide edit | A real fresh read in A delivers only tests; the excluded guide body never appears in the handoff. |
| Other active project | B has a real coherent local publication. It refuses A's receipt by project binding anyway. |
| Two matched fragments | Fresh IPC sampling for A matches the old source hashes one at a time in two separate windows. The cold consumer leaves context absent instead of treating the fingerprint as a simultaneous match. |
| Guide restored | A real missing-file read withholds context. After the file returns, another cold reader with the old receipt only displays history. The fixture driver then explicitly requests a fresh read; only that read delivers tests. |

**中文：** 同一个本地调用把当前源读、仅记录决定的回执和冷启动串起来。错项目、
跨采样窗的匹配和只有旧回执都不会出正文。恢复后先看历史，再明确发起一次真正新读。

This composes the [local workflow](LOCAL-WORKFLOW.md), the
[coherent publication example](COHERENT-READ.md), the
[text-free receipt](HANDOFF-RECEIPT.md) and the
[capture-window check](SAMPLE-COHERENCE.md). The capture-window fixture
works on a disposable copy of A's registered source versions; B is a
different logical project and not a substitute for A. This is a controlled
single-writer lab, not a framework for trusting unknown callers, inferring
semantic relevance or accepting live work. No network, model, database,
package installation, action execution or authorization.

# Matching fragments aren't a matching source view

```sh
node examples/sample-coherence.mjs
node examples/sample-coherence.mjs --json
```

A [past receipt](RECEIPT-TIME-SCOPE.md) records the guide and test-source
fingerprint at its own capture. Here the current probe holds a controlled
local writer in an acknowledged capture window while reading the two
generated files. It records writer-side begin/end proof separately from
the observed bytes. This is a synthetic caller contract, not a filesystem
lock or a cross-machine clock.

| Real local probe | Fingerprint-only control | With the window witness |
| --- | --- | --- |
| Both sources match in one held window | Inputs match | Same, scoped to that window |
| Guide matched in window 1; test matched in window 2 | Concatenation looks like the old fingerprint | No supported simultaneous match |
| One held window with a different test source | Input differs | Same coherent sample, different from history |
| Expected bytes observed but no independent window evidence supplied | Inputs look equal | Current sample is unknown |

In the split case, the writer explicitly changes the guide first, then
restores the test file. The controlled sequence contains one guide-only
match, neither, then one test-only match. The two matching bytes were
never observed together in this sequence. Passing their concatenation
as one sample violates the assumption of the older time-scope example;
this does not change that earlier checker.

**中文读法：** 两条来源分别与旧回执对上，仍不表示它们曾在同一次受控读取里同时对上。
明确的读取窗口不重叠时，不拼装当前状态。同一窗口得到不同字节则是已知差异。匹配的窗口
也只证明本次采样，不是新交付。

The [publication experiment](COHERENT-READ.md) checks whether a pair belongs
to a pinned release. This example tests enough evidence to compare a
fingerprint in the first place. It makes no claim about other writers,
unauthenticated window labels, changes outside the sampled window,
current authorization, or global time. No note body or action is replayed.

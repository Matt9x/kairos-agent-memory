# Kairos 中文上手

指南更新，**旧引用失效**。会议室信息有效却**不切题**。记忆也可能在**交付时过期**。

用 **Node.js 22+** 在仓库根目录运行。合成示例离线可用，无需安装依赖或接入模型。

```sh
node examples/quickstart.mjs
```

第 2 行 `Source changed`：端口 3000 仍标为 `confirmed`，但引用 v1，指南已到 v2。只留下 `Test with Vitest.`。

```sh
node examples/visual/build.mjs
```

**[离线演示](../examples/visual/README.md)**：打开 `dist/kairos.html`，英文界面先点「中文」。点「将端口改为 8080」复现第 2 行。

再点「相关性」→「分散过期项」→「改为最多核验 6 条」。`room` 和 `report` 都通过核验，只有测试报告切题。人工标签不参与筛选。

重放：在 `.html` 后加 `#relevance/3`，或运行 `node examples/replay-code.mjs "#relevance/3"`。

**[仓外应用](../examples/context-client.mjs)**：交付前复核，不执行指令。

`node examples/external-caller.mjs`

看 `atExpiry`：一秒后 `port` 过期，`context` 只剩 `tests`。缺少时钟或重读失败时为 `null`，无候选或全过期时为 `[]`。

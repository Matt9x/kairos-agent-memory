# 仓库层面的错误差异

[冻结协议](PROTOCOL.md)按项目所有者重抽样，每个所有者贡献一个仓库、两个种子。冻结判定中的 `discordant` 统计候选和基线在同一种子上结果不同的次数。一个仓库可能在种子一少错一次，在种子二多错一次。该仓库贡献两个不同结果，错误总数差仍为零。如果所有仓库都这样抵消或持平，重抽得到的错误差区间会固定为零，不能据此确认安全性。

[补充检查](contrast_support.py)在正式任务结束并完成评分后使用。它单独复算已有汇总和判定，再按仓库检查差异，保留冻结结果。它不接触模型、编辑器、原始对话和第三方源码。应先用 [verify_evidence.py](verify_evidence.py) 核对分组、保存内容和收据。汇总一致无法单独验证现场记录。

在源码根目录运行，将 `GRADED` 换成含 `rows.jsonl`、`summary.json` 与 `decision.json` 的目录。输出路径须未被占用。

```powershell
python -I -B -S research/independent/test_contrast_support.py
python -I -B -S research/independent/contrast_support.py GRADED NEW.json
```

## 如何阅读

- `frozen` 原样保留冻结判定与限制。后面的交集只用于解释稳定性，不能撤销任何限制或修改默认策略。
- `panels` 依次列出 64 个仓库的无提醒、有提醒，以及按协议剔除第 69 项后的 63 个仓库的无提醒、有提醒。每组独立比较两款客户端各自的候选与无记忆、M4，保留每个指标的原始分子 `candidateCount`、`baselineCount` 和分母 `seedPairs`。每组每个客户端和基线有 128 或 126 个配对。
- `seedDiscordant` 是种子级不一致次数。对每个仓库，将两个种子的候选计数减去基线计数，得到 −2 到 +2 的净差。分布见 `netHistogram`。正差表示候选更多，成功指标偏好正差，错误指标偏好负差。零差拆为两种子均相同的 `identicalOwners` 与种子间抵消的 `cancelledOwners`。两者与 `nonzeroOwners` 相加等于仓库数。
- `saved` 查看错误写入和其中复刻过时语法的写入。`withProposalGuard` 还查看保护机制介入前的错误提案。任一必需对照的安全指标在全部仓库上净差为零时，会列入 `missingOwnerContrast`。存在非零仓库也不保证样本量充分。
- `agreement` 分别列出主试验跨 64/63 个仓库的共同规则、提醒组跨两种规模的共同规则、四组共同规则。`commonNumericalRules` 取冻结数值标准 A、B 的交集。`commonRulesWithContrast` 额外要求每项安全比较有非零仓库。空列表表示没有满足该组合条件的共同规则。提醒组和四组交集属于补充稳健性分析，不能替换无提醒主试验。`hintSensitivity` 另列方向相反的点估计、区间与未定义区间。

[合成反例](test_contrast_support.py)中有 21 个虚构仓库各在两个种子上反向出错，另 43 个仓库没有错误差异。种子级不一致共 42 次，仓库级非零差异为 0。单元测试减少重抽次数以缩短运行时间，正式命令沿用冻结的 10,000 轮。这些数字仅用于测试程序逻辑。

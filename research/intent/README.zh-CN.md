# 同名输入换向试验

**已完成 16 个新项目的 1,536 项分配。两次 OpenCode 请求的第二轮计量中断，正式统计已停止，维持 HOLD。** 先看[事实结论和案例](RESULTS.zh-CN.md)与[可复查项](OBSERVED.zh-CN.md)。这批不能生成正式汇总、区间或默认策略通过证明。

32 份需求、两款客户端，192 对前后完全重启的 VS Code 会话。每个项目都覆盖两种当前意图、六种上下文、两种提示、两个模型种子和两个客户端。模型面对的是局部 Python 适配器。只比较调用输入的实际去向，不测试上游程序的输出。

## 先看证据边界

- [选题与来源](INPUTS.zh-CN.md)记录原 160 个候选、740 个排除所有者、发布和许可检查、规则与入选流程。[采集前断点](checkpoint.json)是上一轮本地限时停止时的原始记录，[统计方案](STATISTICS.zh-CN.md)中的“未实跑”也仅指当时。保留原文和摘要便于复查。
- [独立语义重建](RECONSTRUCTION.zh-CN.md)保留歧义、两种静态条件和两组辅助范围。评审者为独立代理。没有真人选源、真实用户的意图选择、人工采纳率或人工计时。
- [正式方案](PROTOCOL.zh-CN.md)规定选区、注册、重启、证据交付、失败记账、同项目配对、脚本选择及补充检查。[原核对方法](VERIFY.zh-CN.md)只适用于计量完整的台账。用 [order.json](order.json) 查每一个配对编号的安排，两个种子下的先后顺序相反。
- 本批只检验原接口仍然兼容、语义角色可能改变的情况。自动保护组显式启用 `auto`，脚本意图组在两种任务中分别选 `repeat` 与 `adapt`。0.2.4 省略意图时走当前声明。应把脚本选对时的上限、真实控制器行为和实际用户收益分开。结果始终为 HOLD。

## 复查顺序

先在仓库根使用独立解释器检查输入、练习数据和分配。下面的命令不会启动编辑器、模型或网络。

```powershell
python -I -B -S research/intent/check_lock.py
python -I -B -S research/intent/verify_inputs.py
python -I -B -S research/intent/test_inputs.py
python -I -B -S research/intent/test_direction.py
python -I -B -S research/intent/test_intent_stats.py
python -I -B -S research/intent/test_verify_intent.py
python -I -B -S research/intent/test_paired.py
```

重新构建私有输入的步骤见[来源复核](INPUTS.zh-CN.md)。旧版候选和模板须先于新版锁定。依次使用 `acquire.py old`、`inventory.py old`、`acquire.py new`、`inventory.py match`。每一步均需与原摘要相符。核对过的归档和精简副本分别经 `intent_score.py --archives` 与 `--thin` 读取，防止仅凭一份工作副本得分。两次评分使用同一批原始尝试。只保留审核需要的文件、回执摘要和允许的单行调用，不随交付提供完整归档、会话原文或工作区。

本轮的候选、旧模板、双版本与题面先后保存在本地 Git 对象 `928a71b`、`4c6601e`、`551dd45`、`5380bd0`。这些记录用于核对顺序，不能独立证明时间。运行期间只监测计数和进程，所有失败尝试均按实际发生的状态保留。

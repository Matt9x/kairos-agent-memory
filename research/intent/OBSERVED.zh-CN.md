# 中断计量后的证据核对

**完整执行了 1,536 项，原定统计已停止。** 下列核对只检查已经发生的会话、记录和文件。它不改变原来的失败判决，不能给出升级许可。可先阅读[结果与两个实际案例](RESULTS.zh-CN.md)。

## 发生了什么

初次运行前，提交 `7078da2` 固定[封存清单](seal.json)和[五组控制](smoke.json)。开跑后始终使用同一套文件与程序。本地运行记录显示 2026-12-31 UTC 完成 192 对 VS Code 双会话。导出的会话表只保留相对时间和摘要，不能独立证明运行日期。独立保留的两个输入来源分别为发布归档和经不可变提交核对的精简副本。两次计分读取的是同一批原始尝试，没有重答。两次均在导出合同、会话、明细、文件、回执和缺量标记之后，由 [intent_stats.py](intent_stats.py) 拒绝生成正式统计。六份原始脱敏表逐字节相同。

[请求程序](../independent/provider.py)先将一次调用登记为已启动。仅当[本机模型接口](../independent/model_io.py)返回有效应答后才追加计量。本批 4,677 次请求中有 4,675 轮可核对，两次的第二轮只留下错误代码。HTTP 500 不能证明请求没有消耗，也不能证明特定根因。两条均已完成 `lab_begin`、收到当前签名，随后本机后端出错，客户端非正常退出，没有 `lab_finish`、写入或额外保护拒绝。首轮请求摘要相同，响应摘要不同，不能确定下一轮请求相同。

两条记录分别属于 `choice`、`current` 的 OpenCode、有提醒、换向、种子 97101。对应事实表各含 31 条完整和 1 条不完整计量，显示的组内成本为未知。无提醒部分的 768 条都有用量，但不能从完整方案中抽出来重新发放通过结论。原预定的 [统计](STATISTICS.zh-CN.md)、[配对分析](paired_tasks.py)、[敏感性重抽](sensitivity.py)、[路线图区间](roadmap_table.py)和[原查看器](viewer/README.zh-CN.md)都要求完整计量。

## 可复核内容

以下程序在观察到中断后另写，与[正式核对器](verify_intent.py)分开。使用前先对照[事后摘要](observed-pins.json)。它绑定已导出的六份文件和计算出的事实清单，在运行前的锁之外，不能作为独立时间证明。

1. [observations.py](observations.py)要求原统计仍报 `invalid_measurement`，不允许出现正式 `summary.json`。验证封存输入、工具和驱动版本、完整分配、3 张明细的键与顺序、192 张不同的会话收据、提案和文件摘要。完成计量的记录逐项执行原有回执检查。两条失败必须与指定行的首轮、无提案、未保存、客户端错误和成本缺口相符。与预留失败位置或绑定摘要不符会停止核验。客户端完成状态允许已识别的启动提示。每个 Codex 任务各有 2 条，OpenCode 无对应警告字段，不能据此比较两者的警告数量。
2. 每个任务的保存文件只允许选区内的受限调用发生变动。929 个通过通用检查的调用均能用保留内容核对最终工具摘要及参数对应，含 870 个落盘和 59 个被挡下的调用。其余非规范提案的原文未分发，不能由 65 次缺少最终工具调用的记录推断模型曾输出或从未输出某个动作。计数不能替代对未保留原文的审阅。
3. [check_observations.py](check_observations.py)用内存负例检查文件摘要、虚报成功、伪造第二轮、改写失败位置及将未知用量置零等情况。检查两个删仓范围仍保留全部故障。
4. [delivery_packets.py](delivery_packets.py)从封存的声明、变量和两个实际出现的警告集合重建 512 个受保护的交付摘要。每条必须且只能匹配一个已知形状。可选的 Node 单元检查读取本地候选源码与交付包逐字节比对，使用临时占位文件、模拟编辑器和预先检查过绑定的调用。它只检验角色约束，不能替代真实权限、操作或使用者测试。

## 复算入口

在源码根使用 Python 3.11 或以上的标准库执行。把 `GRADED` 换成交付包中 `evidence/intent` 的绝对路径或相对于源码根的路径。常规核对只读。后两条要求使用新文件名。

```powershell
python -I -B -S research/intent/observations.py GRADED
python -I -B -S research/intent/check_observations.py GRADED
python -I -B -S research/intent/delivery_packets.py GRADED
python -I -B -S research/intent/observed_table.py GRADED NEW.md
python -I -B -S research/intent/observed_view/render.py --input GRADED --out NEW.html
```

若需额外检查本地交付包中的校验器，使用本机 Node 22 或 24 和交付包内的 VSIX。程序不会安装扩展，也不连接网络或加载模型。

```powershell
python -I -B -S research/intent/delivery_packets.py GRADED --unit-package ../kairos-call-memory-0.2.4.vsix
```

在本批直接运行 `verify_intent.py` 或 `intent_stats.py` 应返回状态 2，前者包括使用 `--ledgers-only` 时也报缺失或不一致，后者报 `invalid_measurement`。这是应保留的停机条件。新核对器退出成功仅说明计数、文件和缺失项相符。

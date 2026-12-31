# 换向专项的脱敏结果核验

**本次实跑缺失两次用量，下面的正式入口应拒绝该批次。** 读取完整的[故障记录和独立事实核查](OBSERVED.zh-CN.md)。保留下方的原定入口，便于确认缺量未被忽略。

[核验程序](verify_intent.py)接受本专项的整批结果目录，包含 `rows.jsonl`、`submissions.jsonl`、`wire.jsonl`、`contracts.json`、`sessions.json` 和 `summary.json`。须配合本批锁定的研究源码和材料摘要。单独给样例、部分任务或单一意图不能形成验收结论。程序只在本机读取已有文件，不启动客户端、编辑器或模型，不运行上游代码或提交文本。

在源码根执行。第一条只核对虚构的内存数据。第二条仅在实验完成并生成结果后使用。GRADED 替换为该批完整目录。

```powershell
python -I -B -S research/intent/test_verify_intent.py
python -I -B -S research/intent/verify_intent.py GRADED
```

开跑前的封存清单除了程序、题面、回执驱动与输入摘要，还覆盖旧研究依赖、CLI 版本和可执行文件哈希、M4 与 VSIX 版本、模型权重、五组真实编辑器控制和运行次序。核验时会从预定规则重建 16 个所有者、192 对会话、1,536 项分配及完整文件名单。单靠自建的缩减清单无法通过。复算下列补充结果时请使用尚不存在的输出文件名。

```powershell
python -I -B -S research/intent/paired_tasks.py GRADED NEW-PAIRS.json
python -I -B -S research/intent/sensitivity.py GRADED NEW-SENSITIVITY.json
python -I -B -S research/intent/roadmap_table.py GRADED NEW-MARGINS.md
```

如只检查记录，可加 `--ledgers-only` 跳过统计复算。它仍要求整个 96N 分配和相同的封存文件。结果摘要及其统计限制见[原方案](STATISTICS.zh-CN.md)。

## 核验界限

- 两份目标合同共用同一项目和变量集合。旧调用在新声明中依然将输入送往原形参。`keep` 的目的地不变，`swap` 必须只交换两个角色。两种意图的消息、目标和评分分别核对，接口兼容性与业务意图分开。
- 每个配对编号只对应一个客户端、种子、提示、目标和处理。检查完整分配、受保护的实际入口、当前签名回退、VSIX 身份、重启记录、工具回执、逐轮用量和均摊耗时。额外提供的明确意图是实验脚本的选择，不代表真人判断。
- 从已保存的适配器和因附加保护被拒的合法表达式重新计算绑定、旧去向和角色冲突。区分与旧例语法相同、与旧例映射等价、明确复用三者。对已通过通用检查的提案，`finishCanonical` 表示工具参数摘要能否与修剪后的调用重新匹配。非规范记录如多余首尾空白不能还原原始字节，程序核对差异标志，绝不猜测或补写原文。
- 未通过通用检查的自由文本没有保留。其原提案是否符合目标与旧去向，离线只能检查已留痕的分类和逻辑一致性，不能据此声称对所有自由提案都独立逐字重算。源码摘录、未投递的私有上下文和真实进程身份同样不能仅从摘要复原。文件一致性检查不等同身份签名。
- 完整模式重算原统计器的逐臂分母、配对、交互和整仓重抽结果。即便相符，仍保留 HOLD，不改变默认策略。

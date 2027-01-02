# IDE 跨会话试验和复算

[实际使用指南](../../docs/ide.zh-CN.md) · [主试验](protocol.md) · [自动补证对照](effect-plan.md) · [行为验证](behavior/plan.md) · [最终安装包对照](iteration-plan.md)

**当前决定**　已登记的 Python 调用可选择由宿主自动交付。旧例失效且能定位唯一声明时，优先提供当前签名。对已有可靠固定读取的集成，保留原有读取方式。显式绑定失败不自动改记忆，不自动接受替换，不把这项窄任务的结果用于放开普通 CLI 和 MCP。M6 的独立多来源标注和 M7 的真人使用与双 MCP 客户端效用仍待核验。

在 VS Code 的 14 个迁移任务上，每题两模型、两种子，直接生成时只阻断通过 6/56，自动补证通过 39/56，固定读取通过 38/56。后两组输入逐一相同。另一次使用 8 个实际安装版本的迁移实验，行为检查通过数为只阻断 0/32，自动补证后直接生成 20/32，结构化映射 32/32。版本对照在已研究的 30 题上用新种子重复，VSIX 0.2.2 将 12/120 次唯一映射改成本机预览，审批步骤保留。此处试验不能累加为独立任务数。

## 实验边界

会话一在真实项目文件上选中旧调用，测试驱动在专用扩展测试模式下提供登记输入。进程退出后才在原路径切换两份文件。会话二使用本地安装的 VSIX，在独立的桌面应用进程和扩展宿主里打开编辑器。实验驱动监听交付事件，检查 CodeLens，调用同一套候选校验逻辑，模拟同意或拒绝并核对保存后的字节。每一对会话使用新配置，没有用户资料、云推理或持久模型对话。按需组关闭自动交付，仅在请求时读取，写入前的安全复查不返回给模型。

题目是根据公开项目两个版本撰写的下游调用适配任务，范围固定为一个表达式。选择有偏，重复使用先前考察过的仓库。旧例由实验明确提供，不包括人找例子、审代码、决定是否接受的耗时。未测真人采纳率、完整仓库缺陷解决率、Copilot 注入或两个 MCP 客户端的交互行为。PyCharm 单列为两次独立 JVM 的原生平台测试，不是第二组有统计效力的桌面对照。

## 对应版本

| 研究 | 源码定位 | VSIX | 输入与评分 |
|---|---|---|---|
| 24 题 × 5 条件 × 4 块 | `575be81`，产品和分配已在 `28bde73` 固定 | 0.1.0 | `order.json`，`study.py`，`collect.py`，`analyze.py` |
| 30 题 × 5 条件 × 4 块 | 设计 `2f38c6d`，产品 `ff724f9` | 0.2.0 | `effect-order.json`，`effects.py`，`collect_effects.py`，`effect_analysis.py` |
| 16 个本机安装版本 × 4 条件 × 4 块 | `67dc3ff` | 0.2.0 | `behavior/order.json`，`behavior/installed.py`，`behavior/score.py` |
| 前一次工程对照 | `460959b` | 0.2.0 与 0.2.1 | 使用该提交的 `iterate.py` 和 `collect_iteration.py`，种子 61201、61202 |
| 包含撤权修复的工程对照 | `4fb6152` | 0.2.0 与 0.2.2 | 使用当前 `iterate.py` 和 `collect_iteration.py`，种子 71201、71202 |
| PyCharm 双 JVM | `ff724f9` 的插件和本机模型桥 | 无 | 24 份公开题、10 个控制，`jb_trial.py`，`collect_jb.py` |

Git 历史包包含上述提交。复跑时在独立副本检出对应版本构建 VSIX，保留相应输出目录。源代码目录与预构建包并不互相替换。第一项在旧版本收据中可能包含可以保存但不能绑定的提议。0.2.0 开始在替换前后核对实时绑定。0.2.1 增加单个必填目标的免模型路径。0.2.2 处理等待模型清单时的撤权。不能用后来的门禁倒推早期通过率。

## 离线核对

解压完整交付包后，在含有 `SHA256SUMS.json` 的目录运行以下命令。需要 Python 3.10 以上，实测为 3.14.0。保持校验目录原样，临时文件放在别处。

```powershell
python -I -B -S tools/verify_delivery.py
```

该命令不启动编辑器、不执行项目或提交代码。它会校验内容清单、源码包、插件与共享运行时，重新解析每个已保存的适配器，复核静态判定、配对统计、补证区间、实际行为收据和版本对照。它能验证内部一致性，不能从压缩包独立证明宿主确实启动，也不能代替再次执行实际库。主试验的完整区间另外需要 NumPy，实测版本 2.4.6。从源码根目录，以下命令用 `EVIDENCE` 指代交付包中的 `evidence`，`OUT` 指代空的输出目录。

```powershell
python -I -B research/ide/analyze.py --input EVIDENCE/vscode/rows.jsonl --out OUT/main.json
python -I -B -S research/ide/effect_analysis.py --input EVIDENCE/effects/rows.jsonl --out OUT/effects.json
python -I -B -S research/ide/behavior/review.py --input EVIDENCE/behavior --order research/ide/behavior/order.json
python -I -B -S research/ide/viewer/render.py --input EVIDENCE/vscode --out OUT/main.html
python -I -B -S research/ide/delivery-viewer/render.py --input EVIDENCE/effects --out OUT/effects.html
```

## 重建输入与分组

`CACHE` 是[公开快照及许可文件的已验证缓存](../utility/README.zh-CN.md)。使用 [fixtures](fixtures/README.md) 约定的只读输入。生成材料含上游文本，不要发布。所有运行目录都应新建在仓库外。以下大写单词均为路径占位。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run build
npm.cmd run test:ide
python -I -B integrations/vscode/package.py --out PACK
python -I -B research/ide/cases.py verify --cache CACHE
python -I -B research/ide/cases.py build --cache CACHE --out TASKS
python -I -B research/ide/effects.py --freeze --cache CACHE --materials TASKS30
python -I -B research/ide/recheck.py build --cache CACHE --out OUT/contracts.json
```

## 运行原生宿主

仅在允许启动临时应用、生成试验副本和写入测试仓库的机器上使用。桌面运行器面向 Windows，要求本机安装 VS Code，`code.cmd` 与 `node.exe` 可从 PATH 定位。测试使用[官方扩展测试入口](https://code.visualstudio.com/api/working-with-extensions/testing-extension)，独立的应用配置目录、扩展目录和生成文件。正向测试仅给本次临时进程传信任开关。反向测试保留[工作区信任](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust)限制。切勿将测试目录参数指向真实项目、个人配置或可复用的工作区。不要加 Python 的 `-O` 选项。

```powershell
python -I -B research/ide/vscode_lab.py --materials TASKS --pack PACK --out SMOKE --installed --all
python -I -B research/ide/collect.py --smoke --run SMOKE --cache CACHE --out OUT/controls.json
python -I -B research/ide/vscode_lab.py --materials TASKS --pack PACK --out RESTRICTED --restricted
python -I -B research/ide/guards.py --pack PACK --out GUARDS
```

PyCharm 使用[原生平台测试包](../../integrations/jetbrains/README.md)，要求 PyCharm 2025.2.4 与已核验的 JUnit Console Standalone 1.11.4。测试驱动只将受控试验任务发给本机助手，安装包里没有试验桥、回写服务或模型调用。

## 可选的模型复现实验

`HOST` 是经过核实的本机服务清单。必须由实验者在可信的本机回环服务启用禁云并核对进程记录，字段为 `port`、`version`、`models`、`disabled`、`cloudOffMessage`。后两者对应禁云状态和启动日志，不能靠手改字段替代核查。使用 `OLLAMA_NO_CLOUD=1`、并发 1、4096 上下文、独立服务目录。模型清单散列见每次交付的 `sessions.json`。只支持已安装的指定模型，预热后实测要求至少 3.9 GB 显存驻留。不同 GPU 与调度可能导致同一请求生成不同文本。一次运行一个驱动，失败时保留现场，在同一设计下仅补齐不完整的会话对。不要从无效的模型回答中挑选重跑样例。

```powershell
python -B -u research/ide/study.py --host HOST --pack PACK010 --materials TASKS --run MAIN
python -I -B research/ide/collect.py --run MAIN --cache CACHE --out OUT/vscode
python -I -B -u research/ide/effects.py --host HOST --cache CACHE --materials TASKS30 --pack PACK020 --run EFFECTS
python -I -B research/ide/collect_effects.py --run EFFECTS --cache CACHE --contracts OUT/contracts.json --out OUT/effects
python -B -u research/ide/jb_trial.py --ide PYCHARM --junit JUNIT --host HOST --fixtures TASKS --work PLATFORM --bridge BRIDGE
python -I -B research/ide/collect_jb.py --run PLATFORM --bridge BRIDGE --cache CACHE --contracts OUT/contracts.json --vscode OUT/vscode/rows.jsonl --out OUT/pycharm
python -I -B -u research/ide/iterate.py --host HOST --cache CACHE --materials TASKS30 --before PACK020 --after PACK022 --run FINAL
python -I -B research/ide/collect_iteration.py --run FINAL --cache CACHE --contracts OUT/contracts.json --out OUT/final
```

行为试验需要本机安装清单中列出的 16 个精确版本。只读取安装模块的源码和发行版 RECORD 摘要用于准备项目。行为判卷仅调用检查器中明确列出的本机库函数，数据来自固定的内存样例，不执行提交或工作区中的任何代码。新的版本或输入应建立新研究，不可覆盖已冻结结果。

```powershell
python -I -B research/ide/behavior/installed.py --freeze --cache CACHE --materials T16
python -I -B research/ide/behavior/accept.py --cache CACHE --scratch TEMP1 --out OUT/controls16.json
python -I -B -u research/ide/behavior/installed.py --host HOST --cache CACHE --materials T16 --pack PACK020 --run LIVE16
python -I -B research/ide/behavior/score.py --run LIVE16 --cache CACHE --scratch TEMP2 --out OUT/behavior
```

实测区别和限制见交付目录的中文研究报告。发布资格、其他语言、行为等价和自然使用体验仍需独立证据。

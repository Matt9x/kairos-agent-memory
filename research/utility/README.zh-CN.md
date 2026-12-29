# Kairos M6–M7 真实任务效用实验

本目录是独立离线研究套件。生产客户端、默认策略和用户数据库不因这些脚本而变更。目标是分别检验旧例的适用性、模型能否写出正确调用、实际开发者任务能否解决，以及模型是否主动要求记忆。

## 入口与环境

- [冻结研究计划](protocol.md)、[补充试验](supplements.md)、[采样与排除](data/selection/README.md)、[语义边界](scope.zh-CN.md)。
- 公共 M4 基线为 [d0f44e0](https://github.com/Matt9x/kairos-agent-memory/commit/d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28)。本地候选为 `b77de64`，包 0.3.0-dev.0。实验目录位于候选之上。预置 npm 依赖有锁文件；脚本使用 Node 内置 SQLite 和 FTS5，建议 Node 24。实测版本见交付材料的 `evidence/environment.json`。
- 判卷和大多数材料复算只需 Python 3.14 标准库，统计脚本另用 NumPy 2.4.6。现场工具使用 Python MCP SDK 2.3.0 和 npm 锁定的 MCP SDK 1.32.3。命令均在源码根目录运行，不要用 Python 优化模式关闭断言。
- 下文 EVIDENCE、CACHE、OUT、BASE、HOST 分别代表交付物的 evidence 目录、上游文件本地缓存、独立的新工作目录、干净可信的 M4 构建目录，以及临时回环推理服务的描述文件。请替换为本机路径。不要把缓存、模型、原始工作区或服务配置提交到 Git。

## 不需要模型的核对

```sh
python -B research/utility/results_verify.py EVIDENCE
python -B research/utility/audit_main.py --data research/utility/data --main EVIDENCE/main --attempts EVIDENCE/main/attempts.jsonl --out OUT/independent.json
python -B research/utility/analysis.py EVIDENCE/main/scored.jsonl OUT/summary.json
python -B research/utility/render.py EVIDENCE/main/scored.jsonl OUT/dashboard.html
python -B research/utility/repairs/summarize.py EVIDENCE/repairs/submissions OUT/repairs.json
```

第一条分项核对本地模型回合，包括两轮开发校准、主试验、顺序敏感性、两组现场工具试验及跨任务验证，并检查 16 份独立维护补丁。不要把开发校准、主试验、重复题和补充试验合成一个成功率。第二条独立复算主试验分配、计量、原始计数和 10,000 次整库重采样结果。其余命令重建主汇总、离线页面和维护任务统计。输出使用新路径，避免覆盖既有结果。

## 样本与隐藏测试

[任务清单](data/tasks.json) 固定 42 个项目、84 个发布快照，包含源码和许可文件 SHA-256。上游原文不在交付包。默认仅检查本地缓存。需要联网准备缺失材料时，`inputs.py CACHE --download` 会按固定列表向 raw.githubusercontent.com 读取公开文件，不使用令牌，不覆盖不匹配的旧输入。离线环境可自行按清单在 `CACHE/<commit>/<path>` 放置确切字节。

```sh
python -B research/utility/inputs.py CACHE
python -B research/utility/test_pipeline.py
python -B research/utility/test_utility_oracle.py --cache CACHE
python -I -B research/utility/test_scope_audit.py --cache CACHE
python -I -B research/utility/scope_audit.py --cache CACHE --output OUT/scope.json
python -B research/utility/inspect_case.py CACHE b-fastapi-aliases b-fastapi-encode c05-stable
python -B research/utility/audit_bindings.py --data research/utility/data --main EVIDENCE/main --attempts EVIDENCE/main/attempts.jsonl --cache CACHE --out OUT/bindings.json
```

`binding.py` 只解析旧调用中实际使用的位置和关键字。记录每个输入落到哪个参数，检查是否漏掉必填参数。函数改名、解析歧义、无法表达的调用等一律要求复核。实验把这一窄断言投影为受控文件，在调用前根据当前磁盘内容重新生成，再交给正常的 SQLite/MCP 资格检查。不更新历史引用、不修改 M4 内核、不给任意旧声明自动放行。若缺少原子地刷新投影和检查来源的外部宿主，不能直接搬到常驻生产环境。

判卷标签使用独立编写的 `newCall`。模型只看到新请求、变量和该策略允许的证据。输出被限制为单条 `api(...)`，实际比较输入变量到参数的映射，接受等价位置或关键字语法。`utility_oracle.py` 用新建的惰性桩函数执行三组哨兵输入，并与 `inspect.Signature.bind` 交叉核对。不会导入第三方库、执行原函数体、默认值表达式、注解、装饰器或模型输出。实测含 352 条合法关键字排列、390 条变量互换、174 条未知关键字和 174 条缺参突变。未通过语法过滤的回答存空代码和原输出散列，按失败计分，`invalid_length` 也包括过滤后为空的情况。

## 从冻结响应重新判卷

```sh
python -B research/utility/rehydrate.py EVIDENCE OUT/gates
python -B research/utility/menus.py test CACHE OUT/gates OUT/test-menu.json
python -B research/utility/score.py test --cache CACHE --gates OUT/gates --menu OUT/test-menu.json --run EVIDENCE/main --output OUT/main
python -B research/utility/score.py sensitivity --cache CACHE --gates OUT/gates --menu OUT/test-menu.json --run EVIDENCE/sensitivity --output OUT/reversed
python -B research/utility/analysis.py OUT/reversed/scored.jsonl OUT/reversed/summary.json --sensitivity
python -B research/utility/live_score.py --cache CACHE --gates OUT/gates --run EVIDENCE/live --output OUT/live
python -B research/utility/followup_score.py --cache CACHE --gates OUT/gates --run EVIDENCE/live-followup --output OUT/live-followup
python -B research/utility/transfer.py --freeze --menu OUT/test-menu.json --out OUT/xfer-menu.json
python -B research/utility/transfer_score.py --cache CACHE --menu OUT/xfer-menu.json --run EVIDENCE/transfer --output OUT/new-task
python -B research/utility/mapping_score.py --cache CACHE --menu OUT/xfer-menu.json --run EVIDENCE/mapping --output OUT/mapping
```

`rehydrate.py` 只恢复保存的计量记录。下文的 prepare.py 才会真实启动服务器。开发校准的两次完整运行分别存入 `dev0` 和 `dev`，各 294 次。开发集第一次使用较早的驱动，重判时要用 `development` 菜单和 `--v1`。主分析读取完整清单后逐行对照冻结次序，输入不完整就停止。重复输入按题、模型和种子关联，区间以仓库为重采样单位。

## 可选的真实本地复跑

需要两个可信本地构建。分别在源码根目录和 M4 根目录按锁文件安装依赖并执行构建。工作副本应保持未改状态。不要使用第三方提供的未经核验的可执行文件。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run build:test
python -B research/utility/prepare.py --cache CACHE --baseline BASE --output OUT/new-gates --jobs 2
python -B research/utility/test_live.py CACHE BASE
python -B research/utility/test_followup.py CACHE OUT/new-gates
```

prepare 的每个任务、每个版本、每个 SDK 用独立的临时 Git 工作目录及 SQLite。把两版源码映射到同一个稳定文件名，以免目录迁移混入结构判断。每个版本先写旧例，再放当前输入并执行同步召回。两种 SDK 必须一致。M4 用真实单符号，候选用调用绑定投影。整文件和完整形参形状另作静态对照。两套测试中的脚本动作仅验证传输，不能用来证明模型主动使用工具。

本地推理脚本仅连接 127.0.0.1。复跑前在隔离服务启用 `OLLAMA_NO_CLOUD=1` 并核验启动记录，确保两份本地模型摘要与 `EVIDENCE/main/design.json` 一致。HOST 是只记录回环端口、服务版本、模型名与摘要的本地 JSON。字段为 `port`、`version`、`models`、`disabled`、`cloudOffMessage`，后两者须对应已经核实的禁云状态。不要将凭据或个人数据放入该文件。运行器要求 GPU 驻留至少 3.9 GB。它不会下载模型、启动外部服务或调用计费端点。不要同时运行多个推理驱动。其他硬件、运行时和调度顺序可能改变输出。

```sh
python -B research/utility/menus.py test CACHE OUT/new-gates OUT/new-menu.json
python -B research/utility/run_agent.py test HOST OUT/new-menu.json OUT/agent-run
python -B research/utility/order_sensitivity.py --host HOST --menu OUT/new-menu.json --run OUT/order-run
python -B research/utility/live.py --cache CACHE --baseline BASE --host HOST --run OUT/live-run
python -B research/utility/live_diagnostic.py --cache CACHE --host HOST --run OUT/tool-choice
python -B research/utility/transfer.py --freeze --menu OUT/new-menu.json --out OUT/new-requests.json
python -B research/utility/transfer.py --host HOST --menu OUT/new-requests.json --run OUT/transfer-run
python -B research/utility/mapping.py --host HOST --menu OUT/new-requests.json --run OUT/map-run
```

工具条件与 [补充计划](supplements.md) 一致。持续运行会写每个独立目录的 `attempts.jsonl`。在该目录创建名为 `pause` 的文件可在回合边界停止，移走该标记后以同样命令恢复。恢复前检查驱动与计划散列。显存、冷启动、缓存和 SDK 进程时序影响延迟。主试验采用预先实测、可重复交付的内容，成本表的 MCP 耗时为归因估算。现场试验实时执行动作，`elapsedMs` 含启动、写入、推理、工具和回收开销。不要把两者当成同一指标。

## 内部开发者任务

`repairs/tasks.json` 仅限评测组织者。使用本地 Git 历史中 d0f44e0 与 26565a4 两个版本。运行 `python -B research/utility/repairs/allocate.py NEW_RUN BASE` 建立 16 个隔离副本，在 NEW_RUN 安装该快照的锁定依赖。每个新上下文只分配一个目录及其 issue.json，最多 14 个工具调用、6 分钟，仅允许修改一份生产文件和进行本地类型检查，不提供答案、隐藏测试或后续历史。组织者检查变更范围和安全性后才可在隔离环境用 `grade.py NEW_RUN --reviewed s01 s02` 等命令运行隐藏测试与旧回归。每个参与者只计第一次提交。不要在用户工作目录直接运行未知补丁。交付中的修改是候选研究样本，不用来替换当前分支。

## 解释计量

- 补充的[输出格式控制](mapping-plan.md)要求模型为每个新变量选择当前声明里的一个参数，再用确定性渲染器组成调用。两组拥有同一套参数候选，增加的只有经旧绑定核对的历史示例。该试验不属于主试验，不以其结果替换原来的失败或修改阈值。

- 主试验中 `review` 指实验性旧调用参数投影；`m4` 指已安装的 M4 单符号门控。名字相同的四道 Kairos 维护题中没有 Python 投影，候选条件提供的是复核指引。两类结果分开。
- 无记忆的 `none` 可主动读当前签名，`current` 直接提供该签名。策略恰好交付相同内容时，按初始请求散列做配对诊断。向模型再次提供已经查询的声明会重发完整请求，故节约通常来自少一次推理。模型 token 直接取本地服务返回值。没有输入历史文本生成模型，旧例由策划者显式给出。选题、审校、存储读写和研究计算本身没有折算进 token。
- 简单逐回合通过率供探索；主比较先对每个仓库内的配对差取均值，再对仓库等权。成本比采用各组所有尝试的总 token 除以成功次数，再取候选相对参照的节约率；所有重采样都保留同仓库的所有条件。零成功或未观测费用不按零计算。
- 首轮请求、答案散列和枚举动作可供查验。原回答只保留安全表达式；不合规回答保留散列、动作和失败结果。可选 `recheck_rejections.py` 只适用于原运行的 189 个按真实轮次种子区分的请求与输出组合，按相同模型和种子重放，输出散列不匹配即记未知。任何事后复查都不改原成绩。脚本不复原被清除的文本。
- 本项目的验证依赖本地文件、Python 声明和实际应用绑定三个不同层次。参见[审查范围](scope.zh-CN.md)。`live` 是真实的 SDK 会话与本地模型工具选择，不能当成某款用户 IDE 的部署证据。现场工具诊断 `live-followup` 区分模型主动发起和宿主自动发起的召回。

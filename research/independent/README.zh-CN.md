# Kairos M6–M7 · 独立仓库交接试验

[冻结协议](PROTOCOL.md) · [原始项目排除和日期](SELECTION.md) · [配对筛选](SAMPLING.md) · [原生只读直连](direct/README.zh-CN.md) · [原生写入与召回](native-write/README.zh-CN.md) · [实际库行为检查](behavior/PLAN.md)

## 首期判定

冻结的 64 项独立任务完成 2,560 次分配，共 200 对真实编辑器进程。无提醒的 0.2.2 在 Codex CLI 上通过 89/128，在 OpenCode 上通过 90/128。无记忆分别为 16 和 28，M4 分别为 14 和 30，仅当前签名为 84 和 84。相对仅当前签名的合并描述中，成功多 11 次，实际错写也多 22 次。旧语法错误差的区间与每成功 token 的未定义重抽使两客户端无法同时满足预先规定的规则。**不扩大默认使用。**

模型从未发出明确复用动作。旧例可见时，手写的相同调用不能证明采纳。所有 27 次错误复刻过期语法的写入都发生在没有收到旧例的场合。另有 [32 个新所有者复验](../replication/README.zh-CN.md) 和 [历史动作重放](../guard-replay/README.zh-CN.md)。新包补充检查不替换这次结果。包括零分母、覆盖边界和各臂费用的完整数字见本地交付物中的《M7-首批64个项目》及 evidence/m7。

## 三条证据链

1. **两款客户端直接操作标准 MCP。** [Codex CLI](clients/Codex.zh-CN.md) 与 [OpenCode](clients/OpenCode.zh-CN.md) 使用单独的新配置和磁盘 SQLite，接入实际的 `dist/mcp/server.js`。只读组检查 `memory_status` 和 `memory_explain`。另经明确授权，在纯合成仓库中分别开放一个 `memory_remember` 或 `memory_recall`。直接写入组通过原生客户端执行，不用脚本 SDK 代写或代召回。此处的动作由固定协议响应指定，单独报告，不计作模型完成编码任务。
2. **真实编辑器跨会话任务。** 首期 VS Code 桌面打开旧版文件并选择调用，测试驱动模拟登记授权。旧版编辑器、扩展宿主和已启动的辅助进程退出之后，才在原路径写入新版、创建下一次 Git 提交。第二期安装指定 VSIX，在生产扩展模式下打开当前调用方。每题另起一个真实 CLI，接入同一类只读任务 MCP 服务。实际的本地模型生成工具动作和调用，客户端执行工具，编辑器严格检查并在试验副本上保存。测试程序提供点击、授权和保存，不测真人采纳率。
3. **可执行结果。** 以磁盘字节、不可编辑区域、当前参数绑定和三个输入哨兵评分，另用独立解析器重算。行为附加实验只读取保存文件中的实参名字和位置，将固定输入交给受限的本机库。禁用网络与用户配置，绝不运行提交文本或从生成项目导入代码。不能把局部适配器正确率推广到整库程序或真实用户的工作时间。

## 试验版本

| 角色 | 固定标识 | 说明 |
|---|---|---|
| 公共 M4 | `d0f44e0` | 原始符号级记忆，验证整棵编译后的 JS 树 |
| 编辑器构建 | `7c42fd3` | VSIX 0.2.2，SHA-256 `a14308aa64773e2916539a7cd749622e033488df1c330cc1e8d546c9d1c43d75` |
| 独立开发校准 | `5a6069f` | 此前 8 个项目，96 次。开发输入永不参与留出估计 |
| M7 主试验 | `019a9e8` | [封存清单](seal.json)、[顺序](order.json) 和评分要件。封存后的更改单列 |
| JS/TS 复核向导 | `f504d9f` | 指定一个直接目标才提出增补，既有绑定保留。未观察到真人选择 |
| 后续受保护预览 | `ef0f96a`、`b8ef40c` | 0.2.3 与 0.2.4 的分支版本，0.2.4 最终代码连同 v7 见 `90a0122` |
| 后续 JS/TS | `fd7e0dc`、`5d2681d` | v6 和 v7 的固定对照构建，见各版本回放 |
| JS/TS 边界 | `5b905eb`、`9557eb9`、`43b9889`、`3f07a97` | 分别对应 v2 到 v5，各版回归独立记录。并未将后续改动写回先前试验 |

开发材料为上一轮 IDE 清单按文件顺序的前 8 个非合成项目。原先的提议动作转交程序只核对工具名和顺序，首次探索跑完 4 对之后，第 5 对首次模型请求在本机服务返回错误，未取得响应或计量。保留现场，这次未完成的探索不用于正式估计。重新做开发校准时，加入空输入预热、回执实参哈希、整单元号和明确的故障条件。最终测量还在模型返回后先核对动作结构，分别记录已发出和已计量的模型请求数。真正的确认性证据只来自封存后的完整分配。

## 项目与任务

旧版清单从公开项目中预列的 108 个 Python 分发名出发。两次发布时间递增，标签对应的 commit 从 GitHub 归档记录取得。再次按不可变 commit 逐个提取目标模块和许可，核对固定摘要。旧版本模板在打开新模块前独立生成。题面撰写者知道新旧签名，按预定任务类型选择模板、重命名变量、编写英文用户请求。它们是有意设计的高难度任务。不能把它们称为随机抽样的用户历史，也不能保证模型预训练时没有见过这些公共项目。

- [输入清单](acquisition.json) 保留拒绝原因，[旧版本索引](old-inventory.json) 和 [入选清单](roster.json) 固定了项目、符号和路径。无题目替换。64 个项目各有一个独立 GitHub 所有者，与上一轮、[第一组 JS/TS](../new-probes/README.zh-CN.md) 和 [第二组 JS/TS](../new-semantic/README.zh-CN.md) 的入选所有者不重叠。
- [题面与期望角色](wording.json) 属于组织者材料。首期只需旧例和声明地址，接收期只传当前任务、变量和该组获准的证据。模型和 MCP 服务均不接收真实标签、旧版源码包、正确调用、用途分组或评分函数。
- 21 道迁移题中 17 道旧调用无法绑定，4 道仍可调用但显式目的地变化。后者包含第 69 项的形参改名和需求变化。该项预先单列，再对其余 63 个所有者重复主要判定。其余 24 道重复任务和 19 道需求变化任务保留兼容的旧例。
- 只有在没有待测材料接触模型前做出的设计才计作预定研究。看过结果后进行的代码修正和结果拆分另记。开发校准用来估计方差，不能用 64 个项目证明 3 个百分点量级的差异一定可分辨。

## 会话与权限

三项只读服务由 [活动任务服务器](active-server.mjs) 提供。每次客户端看到的第一个工具结果由提交时的当前条件决定，是否请求下一项取决于本地模型。

| 工具 | 实际作用 |
|---|---|
| `lab_begin` | 从本次活动文件快照取得任务和获准证据。无记忆不提供历史，日期组只补充原版本和日期，M4 提供合法命中或阻断状态，候选使用真实事件包，强对照固定提供签名 |
| `lab_read` | 重新核对两个项目文件并按需返回当前签名，或附上限长代码片段。每题至多成功一次 |
| `lab_finish` | 对提交给审核者的参数作回执，不写入文件。编辑器控制器另行核对实际参数、状态、当前绑定、选区和保存字节 |

M4 臂由控制器向未经改动的标准 M4 服务真实发出登记与同步召回。候选臂使用已安装 VSIX 的自动事件和 CodeLens。两个真实 CLI 在主试验中调用的是这三个任务工具，不将中间适配层伪装成两款产品自带的通用记忆功能。控制器不改写模型的参数目的地，语法和绑定保护后仍可能实际写入错误内容。错误提议、错误写入、重复旧语法、交付、明确复用和采纳未知分别计数。

模型端点只监听随机的本机回环端口。适配器转换两种客户端的请求协议与工具名，移除临时路径和回执外壳，保持实际任务内容和客户端说明，限制可用的工具。单轮预算 180 个生成 token、8192 上下文，每题至多五轮，含关闭轮。没有云推理、默认账户或外部记忆。每个任务重置会话、客户端配置和推理实例，使用同一版本的 Qwen3 4B Instruct 2507 Q8_0。只用了一个模型，不能称跨模型确认。没有内核级网络取证。

## 复算及复现

先将大写路径占位符换成本机相应的绝对路径。所有新输出使用未占用的独立目录。重跑预设实验需要 Windows、Git、Node.js 24、Python 3.14、固定版本的两个客户端、ripgrep、VS Code 1.150.0 和相同的 VSIX。CLI 适配器会核对运行文件的 SHA-256。不要提供个人配置、凭证、私有仓库或其他服务器启动命令。每次只使用合成或已核准公开项目，使用 `python -I -B` 并保持断言有效。

在源码根以本地锁文件安装开发依赖后，先检查以下入口。旧版库与数据库均在单独的隔离目录。

```powershell
npm.cmd run build
npm.cmd run build:test
python -I -B -S research/independent/test_provider.py
python -I -B -S research/independent/test_statistics_core.py
python -I -B -S research/independent/test_evidence.py
python -I -B -S research/independent/test_contrast_support.py
python -I -B -S research/independent/direct/verify_direct.py
python -I -B -S research/independent/native-write/verify_native.py
python -I -B -S research/independent/verify_evidence.py EVIDENCE
```

最后一条只需要 Python 标准库、完整源码和交付包内的留出结果目录。它逐项核对分组、已保存代码、不可编辑区域、参数映射、费用分母和已脱敏的交付收据，复算 10,000 轮完整仓库重抽及临界项敏感性。它不能单靠脱敏记录证明真实进程曾启动，也不能重复硬件计时、还原无效自由文本或重新取得原始日志。

在读取主试验结果之前，独立审查发现离线脚本引用了只在原始测量中保留的 currentResolved，合成用例误将它当成导出字段。已将复核器改为按初始投递标志及工具收据重建真实呈现的内容，增加与冻结导出字段的自动对照。未传递的签名是否解析成功仍需原始现场核验，不能由公开收据反推。原始计分程序、判定条件和时间表均未修改。另以[仓库层面错误差异](CONTRAST.zh-CN.md)排查同一仓库两个种子的错误互相抵消。补充检查只能标出证据不足。

可从已授权的旧版归档缓存恢复薄材料目录。若没有缓存，只有使用 `--online` 才会按冻结 commit 从公开地址读取源码及许可。恢复的原文只留在本机。不要把私有缓存、原始合成聊天或用户资料上传。

```powershell
python -I -B -S research/independent/restore.py PRIVATE --archives CACHE
python -I -B -S research/independent/schedule.py PRIVATE/materials
```

如需用同一模型复跑，先在独立机器上准备本机禁云服务。HOST 是核实过的本机清单，含 `port`、`version`、`models`、`disabled` 和 `cloudOffMessage`。后两项须对应亲自核验过的服务设置和启动记录。不得手改状态模拟确认。仅支持清单里的已安装本地权重，不能自动下载模型。服务限回环，无数据共享，并发为一。每次运行需允许隔离实验程序启动并关闭专用编辑器及 CLI，新建试验项目和磁盘库。脚本仅在生成的临时 VS Code 正向实例中传临时工作区信任参数，不改变正常配置。不要将参数指向真实工作区或已有目录。

```powershell
python -I -B -S -u research/independent/trial.py --host HOST --materials PRIVATE/materials --pack PACK --baseline M4/dist/mcp/server.js --run RUN
python -I -B -S research/independent/restore.py PRIVATE --grade-run RUN --out GRADED
python -I -B -S research/independent/statistics_core.py GRADED/rows.jsonl GRADED/summary.json
python -I -B -S research/independent/qualification.py GRADED GRADED/decision.json
python -I -B -S research/independent/verify_evidence.py GRADED
python -I -B -S research/independent/diagnostic.py GRADED DIAGNOSTICS.json
python -I -B -S research/independent/contrast_support.py GRADED SUPPORT.json
python -I -B -S research/independent/viewer/render.py --input GRADED --out NEW.html
```

PACK 由固定版本的 `integrations/vscode/package.py` 生成，必须同时有目录和安装文件。M4 使用 `d0f44e0` 的独立构建。主实验的对照由[程序清单](seal.json)限制，不能混入后来修改的实现。两款 CLI 的直接标准工具实验另见各自的说明。若有真实审批中断、模型动作失败或使用量不完整，保留全部已知成本和原有结果，不替换错误答案。只有真正尚未生成动作的基础设施单元可以在同等条件下重启。

本地行为复验需要与 [版本锁](behavior/versions.json) 一致的可信安装环境。只使用固定的内存测试值，明确排除带配置、真实终端或外部 I/O 的场景。详见[单列行为协议](behavior/PLAN.md)。

```powershell
python -I -B research/independent/behavior/runtime.py --input GRADED --scratch EMPTY --out BEHAVIOR
python -I -B -S research/independent/behavior/compare.py GRADED BEHAVIOR COMPARISON.json
```

第二条命令只需标准库。它核对同一份保存文件在静态与行为检查中的摘要、分组和参考结果，重算每个项目及客户端的分子分母。17 个可评分项目中 6 个目标模块字节相同、1 个只差换行、10 个仅属兼容性检查。另 1 个部分覆盖项目不纳入效用分母。为避免把每个种子当成独立项目，按同一所有者的两个种子一起比较。附加的描述性区间通过对仓库净差计数卷积，得到全部等概率重抽的精确分布，取 2.5% 和 97.5% 分位。单仓库不推算区间。这是主试验结果揭晓前新增的辅助分析，无法消除项目选择偏差，也不改变冻结主判定。

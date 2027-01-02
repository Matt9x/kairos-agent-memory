# 第二批 Python 项目材料

32 个仓库、32 个不同所有者，每个仓库一题。题面为本研究编写的英文适配任务，调用对象来自公开发布版本。所有者按公开仓库名前缀转小写去重。此口径无法证明作者、训练语料或使用场景相互独立。改进方向来自首期结果。负责材料的代理没有查阅首期现场或按模型、产品和客户端输出选题。

## 第二期判定

[封存协议](PROTOCOL.zh-CN.md) · [分配与阈值](DECISION.zh-CN.md) · [复算方法](REPRODUCE.zh-CN.md) · [交互查看器](viewer/README.zh-CN.md)

完成 1,536 次真实编辑器交接，按仓库配对，主试验保留无提醒的 768 次。0.2.3 在两个客户端合计通过 102/128，原预览和仅当前签名各通过 100/128，无记忆和 M4 各 27/128。三个主动方案均错写 8 次，集中在两个接口增加必需输入的项目。与两个主动参照相比，净增加的两次通过各来自同一所有者的两次重复。

0.2.3 的保护条件在 86 个已提交且有旧例可比较的调用上没有发现变量角色冲突，不能判断拦截收益。没有可独立验证拒登后补证的真实样本。总 token 增加、每成功 token 的区间缺失和错误率差上界为正均限制结论。两客户端无共同达标规则。**仅保留本地预览。**

0.2.4 后续修复不改变第二期记录。真实模型、已见项目环境短测、人工复核是独立问题。所有者、成本、实际写入与敏感性分析分别见本地交付文件《M7-复验结论》和 evidence/replication。

## 样本和边界

[采集前规则](SELECTION.md)与[候选及排除清单](source-plan.json)在本地提交 `7494ddb` 固定。排除集覆盖以往历史与开发清单、首期全部 108 个 Python 候选、两批 JS/TS 预列包的 111 与 303 条记录所涉的已知所有者和工具项目。两端都缺仓库地址的 13 个包另做了保守别名排除。输入清单及旧采集器等文件的 SHA-256 一并保存。

1. 124 个预列候选中，82 个取得合规旧版。先生成 9,719 个函数的旧调用模板，在本地提交 `f780d9f` 固定[逐项目清单摘要](old-inventory.json)与选择算法。锁定前只看过 PyPI 两个时间窗的日期和版本元数据，尚未下载新版归档。这两个提交只表示本地先后顺序。
2. [发布清单](acquisition.json)中 73 个项目两版均通过。51 个排除原因包括仓库归属无法核对 17、未找到精确标签 11、体积超限 10、许可类型未通过 8、缺少根许可 4、缺少旧发布 1。使用非撤回数字版本、2022-01-01 和 2026-01-01 两个不含当日的 UTC 截止点。旧窗为空时仅允许放宽至 2023-01-01。入选项目中只有编号 123 使用此规则。时间来自发布文件上传时间，未核实 Git 祖先关系。
3. 59 个项目有符合语法筛选的变更。每类每个符号保留排名最前的模板，每库每类最多八个符号。按已冻结哈希顺序筛选，29 次题意或安全排除逐项记在 [review.json](review.json)。同一所有者未入选的高风险项不妨碍其余合格项按原顺序进入筛选。筛查及措辞由 AI 完成，没有独立人工评审。
4. 提交级复取 64 份源模块和 64 份仓库根许可的字节，全部与标签归档一致。[逐项证明](commit-bytes.json)保留摘要。编号 102 和 115 两版根许可识别结果不同，分别保留两端记录。许可筛选沿用首期根通知文本规则，未做文件级再分发权审查。仓内仅含采集与复核方法、公开元数据、调用契约、题面和摘要。

| 分层 | 题数 | 旧调用在新版的静态结果 |
|---|---:|---|
| migration | 10 | 5 个参数去向改变，5 个无法绑定。其中 4 个改变输入集合，全部无法绑定 |
| repeat | 12 | 旧调用仍兼容，保留原输入角色和变量 |
| transfer | 10 | 旧调用仍兼容，增减一个可选输入，所有变量改名 |

[题目及优先次序](roster.json)、[英文需求](wording.json)、[旧发布日期](dates.json)和[材料摘要](material-index.json)对应同一批输入。筛选只检查显式参数去向。静态验证不证明第三方实现的运行结果、语义等价性或代理效用。遇到相同输入集合但去向变化的旧例，按去向变化单独计数。输入集合改变且旧例仍可调用的情况不得归为迁移。

## 只读检查

从仓库根目录用 Python 3.14.0 和标准库运行。第一条只需仓库内的脱敏文件。第二条复核已暂存任务的全部字节和两版静态绑定。第三条额外复核私有归档、旧模板、候选排序、排除理由及独立取件摘要。三条均不联网。

```powershell
python -I -B -S research/replication/verify_inputs.py
python -I -B -S research/replication/verify_inputs.py --tasks ../rep-data/tasks
python -I -B -S research/replication/verify_inputs.py --base ../rep-data
```

## 重建选中材料

输出必须是仓库外的全新私有目录。第一条仅用原有压缩包离线重建。第二条只在获准匿名取件时使用，直接按固定提交读取选中模块及根许可，适合发布标签后来变动的情况。两条各生成独立的 `tasks` 和 `licenses`，不会导入、安装或执行上游模块。

```powershell
python -I -B -S research/replication/restore_inputs.py --archives ../rep-data/archives --out ../rep-rebuilt
python -I -B -S research/replication/restore_inputs.py --online --out ../rep-by-commit
```

## 重放筛选

以下命令使用同一个新的仓库外目录。仅 `--download` 与 `--confirm-online` 请求匿名网络读取，目标限于 PyPI JSON、GitHub codeload 与 GitHub raw，拒绝代理与重定向。完整列表的在线重放会重新读取可变发布元数据。缺失、漂移或临时网络失败必须保留并查明，不能改换候选或覆盖锁定文件。旧模板摘要、完整双版清单或候选排序不匹配时停止。

```powershell
python -I -B -S research/replication/acquire.py old --base ../rep-replay --download
python -I -B -S research/replication/inventory.py old --cache ../rep-replay/archives --home ../rep-replay/inventory
python -I -B -S research/replication/acquire.py new --base ../rep-replay --download
python -I -B -S research/replication/inventory.py match --cache ../rep-replay/archives --home ../rep-replay/inventory --out ../rep-replay/shortlist.json
python -I -B -S research/replication/roster.py --shortlist ../rep-replay/shortlist.json --review research/replication/review.json --out ../rep-replay/roster.json
python -I -B -S research/replication/materials.py --cache ../rep-replay/archives --shortlist ../rep-replay/shortlist.json --confirm-online --out ../rep-replay/proofs
python -I -B -S research/replication/materials.py --cache ../rep-replay/archives --out ../rep-replay/tasks
python -I -B -S research/replication/verify_inputs.py --base ../rep-replay
```

在独立 Python 进程里使用本目录的 `acquire`、`inventory`、`materials`，避免和首期同名模块共享导入缓存。`materials.catalog()`、`make(row)`、`confirmation(row, archives)` 与 `task_for(row, original=False)` 沿用首期接口。只把获准的当期文件和题面交给执行者，保留参考答案、历史清单、隐藏契约和评分逻辑的隔离。

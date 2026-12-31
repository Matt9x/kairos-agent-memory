# 复验与对账

[第 1 批的说明](../independent/README.zh-CN.md) · [本批数据选取](README.zh-CN.md) · [冻结方案](PROTOCOL.zh-CN.md) · [判定](DECISION.zh-CN.md)

## 不启动模型核对交付数据

从解压后的完整源码根执行。FIRST、SECOND 分别对应本地交付的 `evidence/m7` 和 `evidence/replication`。NEW、NEW-DETAIL、NEW-PAGE 均用新的文件名，不能覆盖原始结果。原验证机使用 Windows、Python 3.14，启用断言。下列统计无需第三方项目源码。

```powershell
python -I -B -S research/independent/verify_evidence.py FIRST
python -I -B -S research/replication/verify_inputs.py
python -I -B -S research/replication/verify_rep.py SECOND
python -I -B -S research/replication/sensitivity.py --graded SECOND --out NEW
python -I -B -S research/replication/delivery_breakdown.py FIRST SECOND NEW-DETAIL
python -I -B -S research/replication/viewer/render.py --input SECOND --out NEW-PAGE
```

原始执行的证据包括起止顺序、各编辑器进程、每个模型请求、编辑器外不可变区、原生调用和回包内容的一致性。只交付白名单投影。脱敏复核能重算完整分配、已保存参数关系、保护拒绝和各项区间，不能重建未保留的错误自由文本、证明真实进程身份、重新测量绝对时间或确认真人意图。统计决策保存在各自目录内，不合并两批数据。

## 重新取得试验材料

有已核验私有缓存时，可按 [数据说明](README.zh-CN.md) 用 `restore_inputs.py --out PRIVATE --archives CACHE` 拆出薄材料。源模块和根许可须与固定 commit 对应。其他机器需独立满足实际的数据使用条件。只在受控本地新目录准备，不执行上游项目或生成的调用。

本批固定的项目代码见本地对象 `54ff71f`，执行工作树为 `5c0678c`。先安装锁定开发依赖并构建。M4 为 `d0f44e0` 独立检出中的原始构建，0.2.2 使用 `7c42fd3` 构建，0.2.3 使用 `f770f10` 对应构建。每个扩展用相应版本下的 `python -I -B -S integrations/vscode/package.py --out PACK` 生成。保留解开的 extension 子目录和 VSIX，脚本核对两者一致。不能直接换成交付时的 0.2.4 后声称重现原试验。

## 有条件的现场复跑

需要与第一批相同的本机禁云权重、VS Code、原生沙箱客户端及工具版本，并获准操作单独的测试配置、临时 Git 项目、试验数据库和本机回环。不能指向已有工作区、个人账号或正在使用的数据库。HOST 和各大写路径替换为本机真实位置。HOST 须来自经过核验的本地禁云服务，不能伪造其状态。运行期间保持整个分配不可变。不要改输出以绕过某个登记失败或超时。

```powershell
python -I -B -S research/replication/rep_schedule.py PRIVATE/tasks
python -I -B -S research/replication/replication.py --materials PRIVATE/tasks --pack PACK022 --guarded PACK023 --baseline M4/dist/mcp/server.js --check
python -I -B -S -u research/replication/replication.py --host HOST --materials PRIVATE/tasks --pack PACK022 --guarded PACK023 --baseline M4/dist/mcp/server.js --run RUN
python -I -B -S research/replication/restore_grade.py --base PRIVATE --run RUN --out NEW-GRADED
python -I -B -S research/replication/statistics_rep.py NEW-GRADED NEW-GRADED/summary.json
python -I -B -S research/replication/verify_rep.py NEW-GRADED
```

本机也用 `score_rep.py --cache CACHE --run RUN --out SECOND-GRADE` 从原始归档直接评分。五个共同文件逐字节一致。只有独立的辅助分析程序可以读已完成的脱敏结果。分配、标签、交付和判定不因后验分析改变。

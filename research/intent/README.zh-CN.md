# 换向压力测试的采集前断点

**已停在公开采集之前，实际可用项目 0/16。** 为在本轮剩余的一小时内完成核验和交付，停止扩取。11:10 核对私有材料目录为空，无在跑采集、模型或客户端。此次没有发出网络请求，没有读取或执行上游内容，未启动正式实验。此目录不能作为 0.2.4 的实测或发布证据。

| 环节 | 实际状态 |
|---|---|
| 候选与规则 | [预列](source-plan.json) 160 个不同所有者及分发名，排除 740 个所有者。[规则](SELECTION.zh-CN.md)及 26 项依赖摘要已核对 |
| 来源与许可 | 仓库归属核验 0，旧归档 0，新归档 0，许可检查 0，提交字节复核 0 |
| 材料 | 旧模板清单 0，真实配对 0，英文题面 0，盲核 0 |
| 程序 | 有采集和静态匹配脚本草案，尚未对真实输入运行。没有本批材料模块、最终名单、切换题或运行计划 |

在仓库根目录运行 `python -I -B -S research/intent/check_lock.py` 可离线核对[断点清单](checkpoint.json)、前两批排除关系及脚本摘要。此检查不验证远端仓库身份、发布日期、许可或题意。实际合格率未知，不能把尚未检查的项目计为失败。

## 后续复现路线

1. 先核对离线锁和私有缓存位置。从旧版开始。下列取件命令本轮均未执行。

   ```powershell
   python -I -B -S research/intent/acquire.py old --base ../intent-data --download
   python -I -B -S research/intent/acquire.py old --base ../intent-data
   python -I -B -S research/intent/inventory.py old --cache ../intent-data/archives --home ../intent-data/inventory
   ```

2. 核对旧归档与逐项目模板摘要。将私有目录的 `inventory/old.json` 原样保存为本目录新的 `old-inventory.json`，先完成本地锁定。旧模板未封存前不得读取新版模块。
3. 旧版模板锁定后才运行以下命令。核对结果后把私有目录的 `acquisition.json` 原样保存为本目录新的同名文件，保留所有拒绝记录。

   ```powershell
   python -I -B -S research/intent/acquire.py new --base ../intent-data --download
   python -I -B -S research/intent/acquire.py new --base ../intent-data
   ```

4. 运行 `python -I -B -S research/intent/inventory.py match --cache ../intent-data/archives --home ../intent-data/inventory --out ../intent-data/shortlist.json`，依冻结规则逐项检查类型相容、非对称性与安全性。不得由于数量不足改换名单或降低资格。
5. 后续尚须完成当前批次的 `materials.py`、选题理由、题面对照、不可变提交复取、许可复核、独立盲核和材料锁定。原始字节、归档及运行材料仅留私有目录。是否启动实测单独决定。

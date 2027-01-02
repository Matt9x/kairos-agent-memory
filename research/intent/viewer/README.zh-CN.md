# 保持与换向配对查看器

**本次实跑未产生完整计量，不能用这套程序显示正式结果。** 原定查看器只做过合成核验。实测记录使用[中断计量事实页](../observed_view/README.zh-CN.md)。

在源码根运行，要求 Python 3.10 或更高版本。先完成[封存与核验](../PROTOCOL.zh-CN.md)，再把已计分的六份文件放在同一目录。输出必须是全新文件。

~~~powershell
python -I -B -S research/intent/viewer/render.py --input DIR --out NEW.html
~~~

读取以下内容。生成器不访问项目清单、源码归档、模型或 IDE。

- `contracts.json` 和 `sessions.json` 提供两种目标的绑定合同和会话分配。
- `rows.jsonl`、`submissions.jsonl` 和 `wire.jsonl` 用于核对保存内容、拒绝提案、交付和计量。
- `summary.json` 是 [intent_stats.py](../intent_stats.py) 生成的原始统计输出。生成器按同一组统计函数重算分母、72 项配对比较及 12 项交互。缺失、错序或不一致均停止输出。

浏览器直接打开 HTML 即可。页面不请求外部资源。页首并列两款客户端无提醒条件下的成功率差，下面的选择同步改变配对差异、六组结果及逐题复核。每客户端每个意图每组 32 次，合并展示为 64 次，独立所有者始终为 16 个。交互按换向时的差减去保持时的差。另见[统计口径](../STATISTICS.zh-CN.md)。

**解释边界**　自动组显式传入 `auto`。脚本选择组按目标多给一位意图信息，代表理想配合下的机制上限，没有真人参与。拒绝合计按正确性和拒绝方分别拆分，控制器的 `NO_EVIDENCE` 没有进入扩展校验。未保存计失败，错写率与误拒率的分母均为全部分配。专项始终为 HOLD。

**数据边界**　文件包含仓库名、静态解析过的单行调用及统计结果。仅核实六份文件的内部一致性。来源真伪、封存完整性与外部行为仍由独立核验覆盖。页面不分发参考表、上游内容、任意模型文本、配置路径或完整回执。

## 合成回归

第一条只需标准库。第二条需要已安装 Playwright 和 Edge，以无头离线临时配置复核移动端、筛选与配对。二者均用虚构的 1,536 条记录和临时文件，不读取正式试验。

~~~powershell
python -I -B -S research/intent/viewer/test_synthetic.py
python -I -B research/intent/viewer/test_synthetic.py --browser
~~~

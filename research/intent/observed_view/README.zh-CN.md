# 换向试验的离线事实页

**1,536 项分配执行完毕，HOLD。** 两条 OpenCode 分配的第二轮用量未知，正式主统计已经中止。此目录只显示保留的观察记录与计数，不估算缺失值，不生成正式统计汇总，不恢复推断，不改变默认策略或授权。没有真人选择或验收。

在源码根以 Python 3.10 或以上运行。输出必须是新文件。

~~~powershell
python -I -B -S research/intent/observed_view/render.py --input DIR --out NEW.html
~~~

也可调用 `render(folder) -> bytes`。生成器仅用标准库，读取同一目录内的 `contracts.json`、`sessions.json`、`rows.jsonl`、`wire.jsonl`、`submissions.jsonl`、`incomplete.json`。原查看器和正式统计器均不参与。文件指纹和限定的内部一致性检查不代替独立来源核查。

页面针对本次 16 个独立项目、192 对会话和 1,536 条分配。每个客户端、提醒条件、意图、组别对应 32 条。客户端未正常结束与任务未通过分别报告。两条缺计量记录保留在未保存中，两格均不显示组内用量合计或单耗。逐条页保留第一轮观测及第二轮未知标记。保存或被角色保护拒绝的单行调用只作静态语法、哈希和绑定核对，不执行表达式。

生成后可断网打开 HTML。页面含公开仓库名和受限单行表达式，按原有数据边界保存。第一条测试只用本地虚构数据。第二条需已安装 Playwright 和 Edge，使用临时离线无头配置检查合成页和指定事实页。

~~~powershell
python -I -B -S research/intent/observed_view/test_page.py
python -I -B research/intent/observed_view/test_page.py --browser --input DIR
~~~

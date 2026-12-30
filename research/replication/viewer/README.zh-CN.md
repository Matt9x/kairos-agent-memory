# 第二批独立项目的离线复核页

在源码根目录执行。渲染使用 Python 标准库和本仓库的配对统计函数。将 `GRADED` 换成评分目录，`NEW.html` 必须是未占用的文件名。

```powershell
python -I -B -S research/replication/viewer/render.py --input GRADED --out NEW.html
```

页面可直接双击打开，不联网、不请求模型、不运行提案。主试验判定固定使用无提醒下的四项必要比较。切换客户端、提示和参照后，配对差异、六组对照、拒绝明细和逐题复核联动。逐题区域中的任务类型和结果筛选只改变显示的案例。

- 使用 `rows.jsonl`、`submissions.jsonl`、`wire.jsonl` 和 `summary.json`。按会话对和任务 ID 关联记录，检查输入矩阵、token、保存字节及通过通用检查的提案摘要。再复算 10,000 轮配对区间、删一结果与判定。
- 只把公开仓库名、实验条件、白名单状态及数字、文件摘要和经过语法检查的单行调用放入页面。附加保护拒绝的调用带有拒绝说明。通用检查未接纳的自由文本、上游源码、完整适配器、提示及服务器回包不会嵌入页面。
- 本页复算不能替代冻结入选清单与现场执行审计。配对结果不同不证明两个条件下的模型提出了同一个调用。判读标准见 [DECISION.zh-CN.md](../DECISION.zh-CN.md)。

以下测试只创建临时合成记录，不能接收正式试验路径。第二条可选，需要已安装 Playwright 与 Edge，在临时配置中断网查看合成页。

```powershell
python -I -B -S research/replication/viewer/test_synthetic.py
python -I -B research/replication/viewer/test_synthetic.py --browser
```

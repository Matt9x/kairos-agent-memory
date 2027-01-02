# Codex 本机 MCP 接线验证

2026-12-30 在 Windows、CPython 3.14 和本机 Codex CLI 0.177.3 上，真实客户端发现并调用了三个只读 stdio MCP 工具。测试用的本机 Responses 端点按固定顺序返回工具请求，首个工具生成随机回执，最后一个工具核对经客户端回传的回执。**这里的服务和响应均为合成数据。未运行 Kairos 或真实模型，不能用于评估采纳、任务成功率和模型收益。**

## 复跑

将 `codex_client.py`、共享的 `windows_job.py` 和 `probe.py` 放在同一目录。使用 Python 3.11 以上版本执行 `python -I -B probe.py --checks`。仅运行正向接线检查时略去 `--checks`。启动器核对 PATH 中原生 `codex.exe` 的 SHA-256。升级 CLI 后，需重新核查配置、模型请求和权限。

每个检查在脚本目录创建单独的临时目录，结束后回收本次数据。外层 Windows 限制环境可能无法建立内层非特权沙箱，本机观察到 MCP 初始化报 `os error 5`。表中数据来自获准的独立本地测试，保留了 Codex 内层只读沙箱。

## 实测结果

首次成功调用共 1,986 ms。端点收到了四次无 Authorization 和 Cookie 的流式 `POST /v1/responses`，统计只计算请求体和响应体。每轮请求都带有此前累计的工具结果。详情见[脱敏汇总](codex-smoke.jsonl)。

| 轮次 | 请求字节 | SSE 字节 | 端点新收到的结果 | 端点返回 |
|---|---:|---:|---|---|
| 1 | 24,665 | 609 | 无 | 调用 `lab_begin` |
| 2 | 25,019 | 607 | 随机回执 | 调用 `lab_read` |
| 3 | 25,358 | 685 | 合成内容标记 | 将回执传给 `lab_finish` |
| 4 | 25,739 | 571 | 回执匹配 | 文本并停止 |

另有 15 项非法输入或未授权工具在启动或返回 SSE 前被拒绝。去掉 `readOnlyHint` 后，客户端退出码为 0，但工具未成功，汇总为 `completed=false`。第二个请求收到 HTTP 400 后客户端退出 1，未重试。让第二个工具挂起时，7 秒超时返回 124，并按首个工具回传的进程号确认 MCP 子进程已退出。全部检查的生成仓库均保持空目录。另一次使用只拒绝、从不转发的回环代理运行，观察到 0 次代理连接。未做内核级流量或文件跟踪，不能据此排除不遵循代理设置的程序行为。

## 接口与使用范围

`run(home, repo, url, model, server, prompt, timeout=120)` 接受全新目录、专用合成工作区、`http://127.0.0.1:<port>/v1`、模型名、以本机绝对可执行路径开头的 stdio 参数列表和提示词。只使用已审核的本地服务，端点不得重定向或向外转发。MCP 工具应仅在内存中处理请求或只读访问公开测试材料，并如实标注只读。模型端点负责限制总轮数和预算。

按[非交互模式说明](https://developers.openai.com/codex/noninteractive/)和[配置参考](https://developers.openai.com/codex/config-reference/)使用临时会话、严格配置、非特权只读沙箱和禁用自动重试的本机提供程序。环境变量由白名单构造，用户目录、缓存和临时文件均指向新目录。关闭 shell、联网搜索、多代理、插件、记忆、更新检查与遥测。使用 [MCP 工具配置](https://developers.openai.com/codex/mcp/)限制允许的工具并要求服务启动成功。无交互审批时，有写入风险的工具会被拒绝。

客户端仍公布三个资源助手和 `message_user` 命名空间。端点只应使用 `mcp__kairos` 命名空间下的 `lab_begin`、`lab_read`、`lab_finish`。通过 `sse_response(response_id, item)` 生成响应字节并设置 `Content-Type: text/event-stream`。只允许上述函数调用和普通助手消息。工具请求中 `name` 是不带前缀的原始工具名，`namespace` 为 `mcp__kairos`，`arguments` 是 JSON 字符串。下一轮按 `call_id` 关联 `function_call_output`。本次每个 `output` 都有两个 `input_text` 片段，第一段为附加信息，第二段为工具返回的文本。真实端点需核验内容结构，只向模型传递实验允许的字段。

`completed` 只表示客户端正常完成且未报告异常工具，`calls` 只列出客户端标为成功的工具。每个响应固定一个项目时，`steps` 按成功工具数与正常结束标记估算。有失败时以端点记录核算请求次数。CLI 将跳过宿主技能发现的开发功能提醒、未识别测试模型元数据的回退提醒记为错误事件，启动器单独计入 `warnings`。测试目录没有生成 JSONL 历史或 `auth.json`，但仍有本机 SQLite 文件、日志和配置。真实实验应只保留经筛选的汇总，不对外提供这些目录、原始请求或会话。

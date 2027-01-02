# OpenCode 本机 MCP 接线验证

2026-12-30 在 Windows 和 CPython 3.14 上，已安装的 OpenCode 1.3.14 成功发现并调用本地 stdio MCP 工具，第二次调用带回了第一次调用生成的随机回执。**这里使用合成模型响应和合成工具，未运行 Kairos 或真实模型，不能据此判断跨会话收益。**

## 复跑

在本目录执行 `python -I -B smoke.py --checks`。需要本机已有 `opencode.exe`、`rg.exe` 和 Python 3.11 以上版本。已测 Windows 二进制的 SHA-256 固定在 `opencode_client.py`。换版本前要重新核对配置字段、网络行为和权限。脚本在本目录下新建临时测试目录，结束后清掉本次产生的临时内容。运行摘要见 [opencode-smoke.jsonl](opencode-smoke.jsonl)。

## 观察结果

本次完整检查中，首个成功会话用时 2,388 ms。客户端实际发出三次 `POST /v1/chat/completions`，均为 `stream=true`、`stream_options.include_usage=true`、`temperature=0` 和 `max_tokens=2048`，无 Authorization 标头。固定 SSE 响应中的 usage 仅用于协议测试。

| 轮次 | 请求体字节 | SSE 响应体字节 | 新增可见的工具结果 | 模拟端回复 |
|---|---:|---:|---|---|
| 1 | 1,323 | 586 | 无 | 调用 `kairos_lab_begin` |
| 2 | 1,539 | 620 | 24 字符的随机回执 | 传回回执并调用 `kairos_lab_finish` |
| 3 | 1,772 | 472 | 8 字符的确认 | 文本并停止 |

服务端观测到 `initialize`、`notifications/initialized`、`tools/list` 和两次 `tools/call`，两次调用后均有取消通知。所有模型请求都只展示 `kairos_lab_begin`、`kairos_lab_finish`、`kairos_lab_read`。三者中仅 `lab_read` 未在这组检查里执行。服务端另列出一个未授权工具，模拟模型强行请求该工具时，服务端的 `tools/call` 次数为零。

额外实测包括 8 个输入拒绝用例、HTTP 400 后无重试、卡住的工具在 7 秒后随进程树退出。超时用例复核了 MCP 子进程已结束。拒绝代理另跑一次，观察到 0 次代理连接。所有测试均未生成 `node_modules` 或改动空工作区。临时会话库位于新建配置目录内，MCP 子进程未继承测试标记和所检查的凭据变量。

## 接入其他实验

将 `opencode_client.py` 和 `windows_job.py` 放在同一目录。使用 `python -I` 时，入口显式把该目录加入 `sys.path`。调用 `run(home, repo, url, model, server, prompt, timeout=120)`。

- `home` 必须尚不存在。调用方负责回收真实实验的临时配置和会话库，避免将其打包或记录到公开报告。
- `repo` 是本次专用的合成工作区，禁止放置环境文件。OpenCode 会把工作目录等运行信息写入系统提示，本地端点应只保留必要汇总。
- `url` 必须是 `http://127.0.0.1:<port>/v1`。端点必须由实验方控制，不提供跳转或外部转发，限制请求路径和轮数。该版 [agent.steps 的处理逻辑](https://github.com/anomalyco/opencode/blob/v1.3.14/packages/opencode/src/session/prompt.ts#L1340-L1422) 只向会话追加提示。轮数由本地端点硬性限制，另由 [Windows 进程封装](windows_job.py) 负责超时。
- `server` 是预先审核的本机 stdio 启动向量，第一项为绝对可执行文件路径。模块不会对受信任服务器的内部逻辑提供沙箱。只传实验数据，勿传凭据。
- 结果的 `completed` 表示客户端干净地收到 `stop`。`calls` 记录客户端标为完成的工具名并移除 `kairos_` 前缀。判断实际执行、内容送达、采纳、判题与成本仍须交叉核对 MCP 服务端、模型端点和独立评分记录。

## 隔离依据和限制

启动器只显式构造必要环境变量，将 HOME、USERPROFILE、XDG、临时目录和测试配置重定向到本次目录。按 [1.3.14 标志定义](https://github.com/anomalyco/opencode/blob/v1.3.14/packages/opencode/src/flag/flag.ts) 关闭项目配置、外部技能、默认插件、自动更新、模型抓取等。只启用 [内置兼容提供程序](https://github.com/anomalyco/opencode/blob/v1.3.14/packages/opencode/src/provider/provider.ts#L119-L133)，关闭分享和 OpenTelemetry。该版会尝试 [写入依赖清单并安装](https://github.com/anomalyco/opencode/blob/v1.3.14/packages/opencode/src/config/config.ts#L134-L165)，所以仅在新建配置目录内预留同名的 `package.json` 目录，让清单写入在调用安装器前失败。

检查覆盖上述环境、实际代理观察、协议和工作区结果。未进行内核级文件或网络跟踪，无法排除忽略代理变量的程序自行联网。该适配器仅用于已审核的本机实验。

# 在编辑器里接续一条 Python 调用

这两个本地预览只处理你明确登记的调用。开启后，回到调用方时，Kairos 会从当前磁盘上的声明重新判断例子是否仍能绑定。首行标记、分支名和相同文件名都不能替代用户授权。它不会改动通用 CLI 或 MCP 的召回策略。

## 什么时候需要参数保护

VS Code 0.2.3 引入了 **Kairos: Remember a Guarded Python Call**。普通登记仍走原有流程。只在希望复核局部变量送往哪个形参时选择新命令。受保护登记等待明确的输入集合，再通过 **Kairos: Preview a Local Python Call** 或已授权的本地伙伴扩展取得上下文。已验证的旧例只在延续原调用关系时出现。如果你改了任务含义，选择 **Use current declaration only**，即使变量名没变也是如此。

例如旧调用是 `api(x, y)`，对应 `first=x, second=y`。`api(second=y, first=x)` 只是改变书写顺序。`api(y, x)` 能绑定却换了角色，保护流程会暂停，由你核对真实意图。若旧 API 刚新增必需输入，旧例已无资格，当前签名无法单独证明每个变量应放在哪一项。请对照文档和业务测试。

若旧例因声明歧义等原因无法登记，只有另行允许检查该文件的指定声明才保留当前取证入口。它不保存旧例，不能从已退役的记录自动取得这个授权。开关和退役方式与普通记录相同。详见[接口与边界](../integrations/vscode/README.md)。

0.2.4 会核实选区是否属于同一个简单调用方函数。省略意图时，新保护 API 只请求当前声明。显式 `auto` 和 `repeat` 仍须经过来源、任务头与变量核对。另一实例撤回或改变同一存储中的授权后，应重新加载工作区。0.2.2 和 0.2.3 的实测仅对应各自版本，旧包只作为复核材料。

## 用两个文件体验一次失效

新建一个只含非敏感样例的可信本地文件夹，保存以下两个文件。

**policy.py**

```python
def quota(items, *, limit):
    return items[:limit]
```

**adapter.py**

```python
# kairos: quota
def adapt(api, values, take):
    return api(values, limit=take)
```

1. 在下文任一编辑器中启用本地预览。选中完整的 `api(values, limit=take)` 并登记，名称用 `quota`，声明地址用 `symbol:policy.py#quota`。标记用于示例命名，VS Code 不靠它自动登记。
2. 退出并重新打开同一项目，回到 `adapter.py`。原例通过显式绑定检查后才会出现。
3. 将 `policy.py` 中的两个 `limit` 都改成 `capacity`，保存并回到调用方。此时应当只显示当前签名 `api(items, *, capacity)`，旧例不会重新发送。原文件里自己写过的旧代码仍留在原处，插件并不替你删除或改写它。
4. 核对现有行为和新参数的含义，再决定是否改成 `api(values, capacity=take)`。需要重新登记时，先主动退役旧条目。仅撤销源码改动不会自动解除已记录的失效。
5. 如果移除或重复定义 `quota`，应看到不可用提示。当前声明无法唯一确定时，没有任何可复用例子。不要拿上次的提示继续操作。

## VS Code

本轮交付的可选预览包名为 `kairos-call-memory-0.2.4.vsix`。开发构建默认保持下面的短文件名。

在扩展视图选择 **Install from VSIX…**，安装交付目录的 `kairos-call-memory.vsix`。从源码构建可在仓库根运行以下命令。最后一个输出路径必须尚不存在。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run build
python -I -B integrations/vscode/package.py --out ../local-vsix
```

- 打开单个本地文件夹，在命令面板运行 **Kairos: Enable in This Workspace**。选择项目目录以外可信的 Node.js 22.16+（22.x）或 24+ 和 Python 3.10+ 解释器。Node 需要 SQLite 和 FTS5。多根、远程和未信任工作区不可启用。不要为了测试降低日常工作区的信任要求。
- 保存两个文件，在调用方选中一条完整的简单调用，执行 **Kairos: Remember Selected Python Call**。每个已保存的 Python 调用文件对应一条登记。参数只能是互不重复的变量名。可使用与目标同名的简单调用、类构造调用或已经正确绑定的 `api` 别名。解释器只做本地语法分析。
- 首行 CodeLens 和状态栏会展示结果，点击或运行 **Kairos: Review Active Evidence** 可重新读取。文件未保存时先暂停。调用文件被替换、重命名或原子保存后，可能需按键名退役并重新登记。用户级 `kairos.automaticDelivery` 设为 `false` 可只在主动查询时取证。
- **Kairos: Preview a Local Python Call** 可选。选中原调用或 `return ...` 中的三个点，填写本次需求和逗号分隔的局部变量。优先试 `map`，把变量映射到当前参数名。若只有一个输入变量，且当前声明没有变长参数、恰有一个必填目标，`map` 会直接在本机生成独一可行的映射供你预览。此时无需选择模型，也不会调用模型。选择 `call` 时，由模型直接写受限表达式。占位符替换会使用 `api` 这个名字，调用方要确实提供该变量。需要模型时先核实输入并点 **Draft once**。无论草稿怎样产生，都要核实输出并点 **Replace**。写入只进入未保存的缓冲区，选区或证据变化会拒绝写入。
- 使用模型时需要已运行的可信本机 Ollama，启用 `OLLAMA_NO_CLOUD=1`，默认端口 11434，可在用户设置改 `kairos.ollamaPort`。仅支持已核验清单摘要的 `qwen2.5-coder:7b` 或 `qwen3:4b-instruct-2507-q8_0`。插件不下载模型。源码缓冲区只交给本机语法检查器，获准的请求会把任务、变量、符号和本次允许的例子或签名发往所选回环服务。请自行确认本地服务的身份和日志策略。**只使用证据提示完全不需要模型。**
- 用 **Kairos: Retire This File's Example** 退役条目，用 **Kairos: Disable in This Workspace** 停止当前工作区的提示和辅助进程。注册资料和独立数据库保存在 VS Code 的工作区存储中。退役和停用不会物理抹除历史。停用、退役或编辑器报告上下文变化会取消未完成的草稿，已发到回环服务的内容无法撤回。可信工作区中的其他扩展可以订阅当前证据，不能存放密钥或私有业务样例。

## PyCharm

本地包面向 **PyCharm 2025.2，构建系列 252**。选择 **Install Plugin from Disk**，安装 `kairos-call-evidence.zip`。将完整的 `runtime` 文件夹放在受信任、被检查项目以外的目录。需要同时保留 `dist`、`host-assets` 和 `package.json`。新建一个项目外的私有数据库目录，并在 IDE 的个人配置目录创建 `kairos-host.json`，将示例全部改为自己的绝对路径。

```json
{
  "enabled": true,
  "worktrees": ["D:/projects/sample"],
  "node": "C:/Program Files/nodejs/node.exe",
  "python": "D:/tools/python/python.exe",
  "host": "D:/tools/kairos/runtime/dist/host/bin.js",
  "storeDirectory": "D:/local-data/kairos",
  "intent": "adapt"
}
```

打开明确列出的可信项目。通过 **Tools → Kairos Call Evidence** 登记、复核和退役。插件在编辑器顶部展示当前证据。它使用整个已授权项目中的键，优先取首行标记，其次看完整选区或光标下的调用名。不同文件同名时请使用不同的标记，避免把一个例子当成另一个调用方的说明。工作区中有未保存文件时会保守暂停。关闭 `enabled` 并重新打开项目可停用。安装包只提供本地提示。研究中的模型接力、审批和保存桥接都在测试进程中。

## 结果的边界

这里核对的是显式实参仍指向哪些形参。参数含义、默认表达式引用的外部值、装饰器行为、返回值、业务副作用和弃用迁移仍要另查。只有省略的默认表达式变化或可识别的弃用线索时，界面可能提示额外复核。形状合法的错误映射仍可能得到候选。外部程序修改文件与编辑器写入之间不存在全局原子锁。

更多说明在完整源代码里。宿主协议见 `docs/host-python.md`，两种编辑器的配置见 `integrations/vscode/README.md` 和 `integrations/jetbrains/README.md`，实验与复算见 `research/ide/README.zh-CN.md`。若使用完整交付包，可先解压 `Source.zip` 查看这些文件。

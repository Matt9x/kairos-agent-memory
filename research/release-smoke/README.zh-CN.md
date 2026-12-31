# 0.2.4 本地桌面预检

单次运行只生成合成材料，进行一对真实 VS Code 会话。18 个控制各用一份独立文件。第一期选取并登记旧调用。应用、扩展宿主和本地辅助进程退出后，在同一物理工作区原位换版，安装指定的本地 VSIX。第二期只使用生产 API。全程没有模型请求、上游项目或真人评分。

## 最终集成核验

本地源码版本 `90a0122` 和独立重建的 0.2.4 SHA-256 均指向 `151580f80cc487e6296571f971203f560c4063c5698a22c0bb44a562db1f1b5e` 对应的包。真实 VS Code 的 18 项合成控制全部符合预期。16 次发布、12 次保存。3 次由 ROLE_CONFLICT 拦下，2 次无证据由控制器阻止，1 次通用调用无法绑定。其中包含有意换位被显式 auto 拦下和无意换位被 adapt 放行的限制。合成控制符合预期并不表示所有写入都符合任务意图。

另用[相同历史动作](../guard-replay/AUTO024.zh-CN.md)在 7 对真实编辑器会话中重放 76 个不同调用，显式选择 auto。7 个原有误写被拒绝，13 个误写仍可通过，56 个原有正确调用都保留。按第一次试验的实际频次恢复后，可拒绝的是 62 个误写中的 28 个。不能当作新的模型答案或未见项目结果。

## 模型和两款真实客户端的版本短测

[真实客户端程序](clients.py)复用第二期的六个已见项目和未经改写的任务（4、5、13、25、49、101）。单种子 98011、无提醒，Codex 先省略意图再显式传 auto，OpenCode 顺序反转。4 对真实启动、24 次请求均收到任务。每组通过 4/6、错写 2/6，合计 16/24 和 8/24，消耗 184,422 个模型 token。两个项目新增必需参数后，角色错配仍然存在。省略意图的 12 次均仅有当前签名。显式 auto 的 12 次中 8 次可见旧例，4 次仅有当前证据。

短测用于确认此包和两个客户端连通并核对交付内容。选题受已经观察到的坏例影响，只做集成检查，无独立效应量、无真人评审。INPUT 指向第二期核验过的 tasks 目录，CACHE 为对应项目归档，PACK 为本版安装包及展开目录，HOST 条件见[现场约束](../replication/REPRODUCE.zh-CN.md)，RUN 和 RESULT 均为新路径。

```sh
python -I -B -S research/release-smoke/clients.py --freeze --run RUN --materials INPUT --guarded PACK
python -I -B -S research/release-smoke/clients.py --execute --run RUN --materials INPUT --guarded PACK --host HOST
python -I -B -S research/release-smoke/clients.py --grade --run RUN --materials INPUT --guarded PACK --cache CACHE --out RESULT
```

## 操作

在工程根运行，先做离线检查。PACK 是含 kairos-call-memory.vsix 和已展开 extension 文件夹的路径，OUT 必须是新的独立工作目录，SHA256 是预先核实的集成包完整摘要。不要复用其他构建的摘要。

    node --check research/release-smoke/guarded.cjs
    python -I -B -S research/release-smoke/test_preflight.py
    python -I -B -S research/release-smoke/preflight_desktop.py PACK OUT SHA256 --check-only

前两项只检查驱动和合成数据，第三项核对固定的共用脚本、包版本、摘要及展开文件字节。均不启动 VS Code。实际预检需 Windows、可用的本机 VS Code、Node 和 Python。

    python -I -B -S research/release-smoke/preflight_desktop.py PACK OUT SHA256

实际命令在 OUT 里建立临时编辑器配置、夹具工作区和两期本地 Git 提交。已有目录不覆盖。保留失败时的日志，复跑用另一个新目录。仅 checks.json 是脱敏候选。判定时同时核对命令退出码、包摘要、进程退出、发布次数和所有 checksFailed 数组。不要打包 pair 或 materials。

## 控制与解释

- 真实省略第三参用双参数调用，核对只发当前声明。显式 auto 和 repeat 在延续成立时只发旧例，允许等价的关键词调序，阻止映射换位。
- 同一换位表达式在“应保持”和“有意换位”两个合成目标下分别提交。auto 无法辨认同名输入的意图变化，刻意换位会被转复核。adapt 抑制旧例，因此能接受有意换位，也仍可能接受无意换位。两个局限都作为明确控制保留。
- 角色名改变、头顺序改变、第二个带返回注解的函数改名和换序时不暴露旧例。声明变化只给已核实的新证据。语法简单但无法绑定的调用不能记作角色冲突。
- 同一拒登情形分别授权和不授权读取当前声明。无授权及新版出现歧义时，仍调用真实上下文 API 核对没有交付，再由控制器以 NO_EVIDENCE 停止。该情形没有调用角色校验 API。
- 共用 replication/rep_desktop.py 和独立研究的桌面支持程序经摘要校验后加载。只在本进程的私有模块实例中选择本目录的扩展宿主入口、已核验的新包和夹具参数，原实验脚本及证据保持只读。合成目标与预期只用于对照，未传给扩展。

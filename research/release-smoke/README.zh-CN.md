# 0.2.4 本地桌面预检

单次运行只生成合成材料，进行一对真实 VS Code 会话。18 个控制各用一份独立文件。第一期选取并登记旧调用。应用、扩展宿主和本地辅助进程退出后，在同一物理工作区原位换版，安装指定的本地 VSIX。第二期只使用生产 API。全程没有模型请求、上游项目或真人评分。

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

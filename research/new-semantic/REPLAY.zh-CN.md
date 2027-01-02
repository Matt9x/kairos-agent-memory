# 复核与重放

先读 [预注册协议](PROTOCOL.zh-CN.md) 和 [候选清单](design.json)。使用 Git 中完整的 Kairos 工程，保留已有第一组和 Python 独立样本的排除清单。旧版 Git 对象 7c42fd3c2212ae55397fdfb1916e30d24aeed652 须已在本机，脚本禁止 Git 按需联网下载。定向向导用 f504d9f3d236de46496ef1ad46fd729d2218583d 中两个示例源文件的确切版本。其余运行文件取自固定旧版。本次封存环境为 Windows、CPython 3.14、Node.js 24.18.0、已安装的 TypeScript 5.9.3。

## 离线核算

在本目录执行以下命令，无需重下包。第一条检查清单和所有者去重，第二条从逐条记录重算所有分层分子分母和主分析 10,000 轮所有者重抽区间。第三条用原统计程序重算并核对封存摘要。Python 独立核算不依赖 Kairos 的判断函数，也不重新判读源码。

    python -I -B -S stage.py verify
    python -I -B -S audit.py
    node statistics.mjs

## 重新取得公开源码并复跑

保留 evidence 下的封存文件。stage.py 的 old 与 next 操作仅读取已锁定的官方 npm 包，分别校验归档和文本摘要。已冻结排除项不补选。只应在允许访问官方 registry 的环境下运行这两步，禁止使用账号和安装上游依赖。metadata 是首次登记命令，已有登记时拒绝重抓。

    python -I -B -S stage.py inspect
    python -I -B -S stage.py old
    node engine.mjs PATH_TO_F504D9F
    node tests.mjs
    node --max-old-space-size=4096 evaluate.mjs freeze
    python -I -B -S stage.py next
    node evaluate.mjs seal
    node --max-old-space-size=4096 evaluate.mjs score
    node statistics.mjs
    python -I -B -S audit.py

将 PATH_TO_F504D9F 替换成固定提交 f504d9f 的本地工作树根。新向导还会检查参数默认值，不能代替此处原版。导入前核验向导 TypeScript 的 LF 规范化摘要及两份 JS 的字节摘要。脚本将项目自有源码编译到单独的 cache/runtime，并在那里复用第一组的运行接口。旧版与新版样本分别位于 cache/old 和 cache/next，均作数据处理，绝不加入 require 或 import 搜索目录。整个 cache 目录均不随结果分发。不要把该目录的源码、依赖副本或许可证正文加入 Git。

### 文件对应

| 文件 | 用途 |
|---|---|
| evidence/releases.json | 303 个位置、所有者排除清单、版本和发布时间、gitHead、SRI 与初筛原因 |
| evidence/engine.json | 固定版本和实际运行模块的摘要 |
| evidence/holdout/old.json、next.json | 文件路径、归档与文本摘要、许可标志、缺失和拒绝原因 |
| evidence/holdout/blind.json | 旧断言编号、位置、名称去标识后的词面事实摘要、解释器固定输入和预期输出摘要 |
| evidence/holdout/plans.json | 每臂旧版锚点摘要、建议数、选中情况、筛选计数 |
| evidence/holdout/seal.json | 评分前冻结的脚本、来源和输入摘要 |
| evidence/holdout/observations.json | 每条断言的复查标签、调用边状态及六臂实际资格 |
| evidence/summary.json | 分层计数、覆盖率、条件区间、邻项、敏感性和限制 |

词面断言由源文本定位，标识通过散列脱敏。复跑时必须按原路径重新遍历核对。使用文件或正文散列只能验证输入一致性，不可据此推定真假。清单中的名称和 owner 属于公开发布元数据。许可标志为程序筛查，未独立作法律判断。

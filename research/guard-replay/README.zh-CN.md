# 首批历史动作 · 0.2.3 生产接口复核

目的仅是检查固定提案在可选保护下会被接受、转复核还是因无证据而停止。依照 [回放方案](PLAN.zh-CN.md)，先锁原分配、实际保存内容和动作指纹。生产决定全部封存后才使用原评分。两阶段之间不生成提案、不改写调用、不访问原始客户端目录。

## 输入与数量

使用首批 candidate 的全部任务位置，按原始重启对编号和任务标识关联。保存文件与占位模板不同时，取唯一被替换的表达式。以任务标识和完整保存文件摘要去重，按历史出现次数保留权重。程序从固定分配和提交推导分母。只有输出对象真正不同，才形成独立回放动作。

在已核验的输入上，离线封存得到 512 个位置，其中有 416 次已保存、96 次未保存。76 个不同动作来自 59 个项目，其中 44 个项目各有 1 个动作、13 个各有 2 个、2 个各有 3 个。默认分成 7 组，每组 10–11 项。组内项目不重复。未保存的位置保留在完整分配中，不能凭空补作一个提案。

## 命令

在工程根运行，Python 3.11 以上。完整运行依赖同目录层级已有的 replication、independent 和 ide 脚本、Windows 本机 VS Code、已安装的 Node 和 Python，以及原始脱敏目录、已核验的试验材料和锁定的 VSIX 目录。包目录内须同时含 kairos-call-memory.vsix 及对应的 extension 子目录。

用 PowerShell 将四个路径替换成本机实际位置。工作目录的父目录应存在，目录本身必须全新，不能位于输入目录或工程内。真实阶段会在该新目录建立隔离的测试工作区、本地夹具 Git 历史和编辑器配置。不会启动模型。请在已获授权的本机夹具环境执行。

    $script = 'research/guard-replay/replay.py'
    $p = @('--full','D:/lab/full','--materials','D:/lab/tasks','--pack','D:/lab/guarded-vsix','--work','D:/lab/new-run')
    python -I -B -S research/guard-replay/test_replay.py
    python -I -B -S $script freeze @p
    python -I -B -S $script run @p --last 1
    python -I -B -S $script run @p
    python -I -B -S $script score @p
    python -I -B -S $script verify --public D:/lab/new-run/public

首组检查可省略。后续 run 会重新核验已有完整收据并跳过相应会话，保留未完整结束的组并报错。不要覆盖旧工作目录。仅 freeze 可设置 --batch-size，默认 12。更换批量、包、脚本或原数据须另行保留新实验版本。未完成全部组时 score 拒绝读入原评分。

## 如何核对结果

- actions.json 与 lock.json 锁定动作和程序摘要。它们不含正确目的地、历史分数、题类、源码或调用原文。
- 每批一个脱敏收据，记录实际安装生产包、重启验证、宿主及后台进程退出、发布次数、动作摘要和拒绝原因。原控制器确认同一受保护上下文对象与 CodeLens。decisions.json 对全批收据做摘要封存。
- labels.json 在评分阶段关联原保存结果、历史可见证据和同映射判断。只有实际出现受保护旧例时才比较新旧映射。summary.json 以原任务位置和不同动作各给一张表。按历史次数加权不增加独立样本。
- transition 中 authorized_current 表示拒登后获得独立来源授权并实际取到当前签名。其他 current 是正常的当前声明投递。changed 表示旧例已经被来源校验拦住。NO_EVIDENCE 来自控制器，无正常的调用验证结果。ROLE_CONFLICT 只能来自生产接口。roleDisagreements 非零时须检查真实决定与静态角色复核的差异。
- 同一写法、仅空白或关键字顺序变化、映射相同但位置与关键字表达方式变化、映射真的变化分别记录。旧评分只用于量化这些动作中原来有多少成功、错误和未执行。激活证据发生变化时不能推断模型会继续给出相同调用。

仅 public 目录为脱敏复核候选。绝不分发 private、identity.json、临时运行目录、原材料或客户端记录。verify 校验发布记录之间的摘要与分母一致性，不代替对实际运行的见证。保留私有收据的本机可重复调用 score 进行字节复核。

合成测试覆盖输入篡改、去重、角色等价、授权隔离、未完成批次、实际文件核对和分母还原。测试只构造临时的合成收据，不启动 VS Code，也不能证明生产接口真的拒绝了任何动作。

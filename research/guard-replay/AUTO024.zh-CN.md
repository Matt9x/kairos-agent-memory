# 0.2.4 显式 auto · 历史调用追加回归

[适配器](upgrade024.py) 只在新目录生成独立驱动。原 0.2.3 控制器、分配和结果保持不变。0.2.4 省略意图时优先使用当前声明，此回归显式调用 `api.guardedContext(id,entry.variables,'auto')`，专门核验既有可选策略。只有原控制器可独立授权的四类登记拒绝才允许继续模拟同意。其余情况停止。原有包校验、进程退出、发布、调用、拒绝后文件内容和评分核对均保留。

- 最终 VSIX 的 SHA-256 为 `151580f80cc487e6296571f971203f560c4063c5698a22c0bb44a562db1f1b5e`。解包后的 `extension` 目录必须与安装包逐文件一致。
- 既有 `actions.json` 的 SHA-256 为 `d3ad611fbc2b289e32b7bf93e941671606d8565d8be5eb99386b96183b010673`。保留 512 个历史位置、416 次已保存、96 次未保存和 76 个不同动作的 7 个批次。脚本对重新推导的完整分配做字节级校验。
- 追加回归的标识是 `guarded-history/1-explicit-auto-024`。不生成模型答复、不执行旧调用或上游代码、不评估默认模式和人工采纳。历史次数加权和不同调用分别解释，不能视作新留出项目。

## 独立复跑

在源码根执行，将路径换成本机真实位置。需要校验过的首批脱敏评分目录、同批授权夹具与上述 VSIX。临时目录必须全新，父目录已存在，且位于源码与安装包之外。真实运行沿用原隔离 VS Code 与本地测试 Git 授权范围。

```powershell
$stage = 'research/guard-replay/upgrade024.py'
$scratch = 'D:/lab/auto024'
$pack = 'D:/lab/release024'
$script = "$scratch/driver/research/guard-replay/replay.py"
$arguments = @('--full','D:/lab/full','--materials','D:/lab/tasks','--pack',$pack,'--work',"$scratch/run")

python -I -B -S $stage --source-root . --scratch $scratch --pack $pack
if ($LASTEXITCODE) { throw 'stage failed' }
python -I -B -S "$scratch/driver/research/guard-replay/test_replay.py"
if ($LASTEXITCODE) { throw 'synthetic controls failed' }
foreach ($step in @('freeze','run','score')) {
    python -I -B -S $script $step @arguments
    if ($LASTEXITCODE) { throw "replay failed at $step" }
}
python -I -B -S $script verify --public "$scratch/run/public"
```

只有 `run` 启动临时桌面会话。全部生产决定封存后才进行 `score`。保留未完成批次，不把中断当作未命中或改换动作重试。适配器和合成测试成功本身不证明真实回放成功。只导出 `run/public` 中经审核的脱敏材料，私有目录和完整驱动副本留在本机。

## 只有脱敏结果时

在另一全新目录重新构建同样的驱动，对已交付的公开文件核对原始分配、方法锁、决定封存、评分关联和汇总一致性。无需 VSIX、模型或编辑器。此步骤不能独立证明现场进程确实执行过。

```powershell
$verifyRoot = 'D:/lab/check024'
python -I -B -S research/guard-replay/upgrade024.py --source-root . --scratch $verifyRoot --public-only
if ($LASTEXITCODE) { throw 'stage failed' }
python -I -B -S "$verifyRoot/driver/research/guard-replay/replay.py" verify --public D:/lab/exported-public
```

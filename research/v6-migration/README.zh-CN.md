# 同名声明改变绑定时的磁盘与复核对照

**v5 的旧声明可能在同名变量或字段接管后继续命中。** 例如 `var quota = () => 3; var spare, quota = () => 5;`，第一条声明没变，但再次调用时得到 5。另一个例子是在类方法后增加同名裸字段。旧提取器曾把第二个变量的初始化错误归给第一个变量，也可能把后一成员算进前一字段。受保护的复核只核对已识别的来源，错误范围会影响这项保护。

v6 先检查多声明与解构的绑定位置，再判断是否有明确的调用主体。对已知作用域内的同名接管撤回来源。它还区分独立字段、私有名称及后续方法。无需变更数据库格式。实现和用例见 `fd7e0dc`，集成分支的产品文件见 `e6160ca`。本次 v5 和 v6 的 28 个编译后 JS 文件中只有符号提取模块变化。

## 合成反例

每组复用相同的临时 SQLite 并关闭后重开，变更前记下复核编号。程序只执行脚本内固定的自编 JS。12 组原断言均由真变假。复核复用原来的文本、工作区和来源集合。稳定邻项在每轮验证。

| 初写与复核版本 | 同步后仍命中 | 原复核编号仍能确认 | 稳定邻项命中 |
|---|---:|---:|---:|
| [v5 → v5](kairos-js-callable-v5.json) | 10/12 | 10/12 | 12/12 |
| [v6 → v6](kairos-js-callable-v6.json) | 0/12 | 0/12 | 12/12 |
| [v5 → v6](upgrade.json) | 0/12 | 0/12 | 12/12 |

升级组 12 次都在来源检查时报 `SOURCE_UNAVAILABLE`，均未留下确认记录。这些是特意构造的失败例，不能说明真实项目的发生率或证明所有同名问题都已解决。已经写进其他记忆的错误说法、未绑定的依赖也不会自动变真。

[生成语法检查](matrices.json)共 3,046 项，56 项解析不通过，保留 2,990 项。TypeScript 5.9.3 仅作语法位置参考。560 个字段冲突中 v5 错留 175 个，560 个无关字段中 v5 错撤 448 个，935 个变量接管中 v5 错留 830 个，935 个只改其他名称的对照均保留。v6 在这四组均为零。未执行这些生成语法片段，不能推断其全部有效或可运行。

## 对原有材料的影响

[旧题复跑](../new-v4audit/runs/fd7e0dca7d2e/result.json)使用未增强参数分析的原向导，只替换解析器。两批历史 4,003 条记录中 3,644 条可配对，六臂的 21,864 个资格判断逐条一致。向导参数默认值的补充变化[另行复算](../guide-defaults/v6.json)。两者都不扩大首次留出的分母。

两批共 3,435 个文件位置中，v5 的 19,900 个标识保留 19,875 个，撤回 25 个，另外增加 16 个，没有保留同标识却改变范围或摘要的例子。[逐项位置](positions.json)使用 TypeScript 重新定位到语法节点，17 个旧字段超出结尾，8 个旧方法漏掉私有标记，16 个新增构造函数的名称及起止位置均匹配。历史检查器按显式名称查找，无法给没有显式名称节点的构造函数分类，故追加位置复核。该检查仅覆盖这 41 个变化。

## 独立复算

保留固定源码和本机缓存，分别构建 `5458a40`（v5 产品）和 `fd7e0dc`（v6 产品），运行 `npm run build` 和 `npm run build:test`。也可使用带相同产品模块的集成构建。以下在集成根目录运行，V5、V6 是这两个目录，OUT 指向自行指定的空临时目录。各命令只用于可信本地构建，磁盘复验会生成测试数据库。

```sh
node --disable-warning=ExperimentalWarning research/v6-migration/disk.mjs V5/dist OUT/before.json
node --disable-warning=ExperimentalWarning research/v6-migration/disk.mjs V6/dist OUT/after.json
node --disable-warning=ExperimentalWarning research/v6-migration/disk.mjs V6/dist OUT/upgrade.json V5/dist
node research/v6-migration/matrices.mjs V5/dist V6/dist
node research/new-v4audit/verify.mjs fd7e0dca7d2ede97da3f604ff69155987ba77c48
node research/v6-migration/positions.mjs V5 V6 CACHE_A CACHE_B
```

缓存恢复见 A、B 的说明。升级时先备份并验证闭库副本与对应源码，在隔离目录同步，再检查原有声明。换回旧版本可能重新允许这些案例，不应在活库上来回切换。更多边界见[符号策略](../../docs/symbol-policy.md)。

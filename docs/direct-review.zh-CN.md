# 复核一条 JS/TS 直接调用关系

[English](direct-review.md)

假设记忆写的是“`maxRetries` 直接调用 `quota`”。这个函数还调用了 `color`。调整配色时，你大概不希望重新核对这条记忆。向导会标出两处调用，由你判断哪条关系影响这句话。

## 先用临时项目体验四种决定

在已安装锁定开发依赖的源码目录执行 `npm run demo:review`。脚本生成四个临时 Git 仓库，保留原声明、重写原声明、创建替代声明和归档分别走一次真实磁盘流程。先验证来源未被自动扩展、旧复核编号不能批准增补和重复命令可安全重试，再在重启后验证目标和稳定邻项。改写分支还会在确认前再次改动来源。输出只包含固定状态、数量和本机用时。所有选择均为自编测试输入，不计入真人评审或留出收益。现有项目和数据库不会作为该演示的输入。

## 先看调用位置

使用已安装开发依赖的项目检出，先执行一次 `npm run build` 和 `npm run build:test`。TypeScript 仍只用于开发。向导本身不打开数据库、不修改文件、不跟随导入，也不运行目标代码。前面的 Kairos CLI 准备复核时会正常打开对应数据库。

用临时 Git 仓库的路径替换 `/path/to/demo`。在仓库中准备一份六行的 `policy.ts`。

```ts
export function quota() { return 3; }
export function color() { return 'red'; }
export function maxRetries() {
  color();
  return quota();
}
```

只在演示时写入下面这条记忆。已有声明可以跳过这步，后续始终使用同一声明 ID、工作区、数据库和作用域。

```sh
node dist/cli/index.js remember 'maxRetries calls quota directly' --claim-id retries --repo /path/to/demo --source 'symbol:policy.ts#maxRetries'
```

先明确自己要检查的说法。第一轮复核省略 `--source`，沿用原来的绑定。把返回的 JSON 直接交给向导。

```sh
node dist/cli/index.js reconcile review retries --require-review --repo /path/to/demo --statement 'maxRetries calls quota directly' --json |
  node dist-test/examples/review-guide.js --repo /path/to/demo --caller 'symbol:policy.ts#maxRetries'
```

向导会标出第 3 行的调用者。第 4 行调用了第 2 行的 `color`，第 5 行调用了第 1 行的 `quota`。即使只找到一个候选，未明确选择时也不会生成增补方案。如果记忆仅涉及调用者本身的声明，可在这里结束。

## 明确选择后重新复核

重跑上面的管道，在**第二条命令**后加上 `--helper quota --json`。此时 `proposal.required` 包含 `symbol:policy.ts#maxRetries` 和 `symbol:policy.ts#quota`。向导保留全部原绑定，每次最多增补一个，已绑定的来源不会重复添加。

如果同意这组来源，用完整清单和拟议声明**重新发起复核**。

```sh
node dist/cli/index.js reconcile review retries --require-review --repo /path/to/demo --statement 'maxRetries calls quota directly' --source 'symbol:policy.ts#maxRetries' --source 'symbol:policy.ts#quota' --json
```

逐项重读代码，核对本轮的 `required`、`added` 和 `removed`。确认声明成立后，才按[受保护的刷新流程](../README.md#run-from-this-checkout)操作。带上 `--require-review` 和**本轮**的 `--review-id`，重复相同的声明和完整来源，并用 `--reason` 说明增补理由。证据变化后要重审。已经失效的声明可考虑归档或替代。

## 适用范围

向导只检查输入快照的格式，无法认证它来自哪个工作区，也无法保证它仍是最新版本。它不会转发复核 ID。基线已有增删或来源失效时，需要重新取得基线或手工复核。遇到 `proposal: null` 时不要自动补证。

向导只分析同文件顶层命名函数之间的直接调用。当前版本也检查参数和解构默认值，例如 `limit(n = quota())`。传入了 `n` 时这条默认表达式可能不会执行。历史研究中固定的向导和全量建议对照只检查函数体。它使用 TypeScript 判断名称绑定，同时核对两个声明是否与 Kairos 实际定位的范围吻合。嵌套函数和类、别名、可选调用、绑定冲突和未解析导入均可能被跳过。其他调用无法解析时，已确认的直接调用仍可显示。静态调用关系无法证明分支一定执行或声明一定为真。

离线实验可用 `createDirectReviewAdvisor()(callerId, oldText, helperName)` 明确指定问题中的目标，最多返回一个候选。这个结果只能衡量预先知道目标时的覆盖情况，无法衡量人的选择质量或实际采纳率。

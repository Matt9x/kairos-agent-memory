# Review one JS/TS helper

[中文说明](direct-review.zh-CN.md)

Suppose a claim says that `maxRetries` calls `quota` directly. The same function also calls `color`. A change to the color palette should not send this particular claim back for review. The guide shows both calls and lets you choose which one matters.

## Try four decisions in disposable repositories

Run `npm run demo:review` after installing the locked development dependencies. The script uses four generated Git fixtures and real disk-backed stores. It checks keeping, rewriting, replacing and retiring a claim, including duplicate submissions, invalidated review tickets, neighbor isolation and reopening the store. It reports scoped timings and outcomes. Scripted choices carry no human-review or held-out task credit. Your existing projects and databases are outside the demonstration.

## Inspect the calls

Use this development checkout with dependencies installed. Run `npm run build` and `npm run build:test` once. TypeScript is a development dependency. The guide never opens a database, edits files, follows imports or runs repository code. The normal Kairos CLI still opens its configured store to prepare a review.

Use a disposable Git workspace in place of `/path/to/demo`. Give it a `policy.ts` file with these six lines.

```ts
export function quota() { return 3; }
export function color() { return 'red'; }
export function maxRetries() {
  color();
  return quota();
}
```

Record the example once. For an existing claim, skip this step and use its own ID, workspace, database and scope consistently throughout the review.

```sh
node dist/cli/index.js remember 'maxRetries calls quota directly' --claim-id retries --repo /path/to/demo --source 'symbol:policy.ts#maxRetries'
```

Restate the claim you want to check. Omit `--source` in this first review so it uses the existing bindings. Pipe its JSON directly to the guide.

```sh
node dist/cli/index.js reconcile review retries --require-review --repo /path/to/demo --statement 'maxRetries calls quota directly' --json |
  node dist-test/examples/review-guide.js --repo /path/to/demo --caller 'symbol:policy.ts#maxRetries'
```

The caller starts at line 3. Line 4 calls `color` on line 2, and line 5 calls `quota` on line 1. Without a choice there is no proposal, even when just one helper appears. If a declaration alone supports the claim, stop here.

## Choose a helper, then review the change

To inspect the relationship with `quota`, repeat the pipeline with `--helper quota --json` appended to the **second** command. The guide offers `proposal.required` containing both `symbol:policy.ts#maxRetries` and `symbol:policy.ts#quota`. It preserves all pre-existing sources, adds at most one and removes none. An already bound helper is listed once.

If you agree with the proposed set, issue a **fresh review**. Include every required source and your proposed statement.

```sh
node dist/cli/index.js reconcile review retries --require-review --repo /path/to/demo --statement 'maxRetries calls quota directly' --source 'symbol:policy.ts#maxRetries' --source 'symbol:policy.ts#quota' --json
```

Read the code and compare the returned `required`, `added` and `removed` lists with your intent. Only after checking the claim, use the [protected refresh procedure](../README.md#run-from-this-checkout) with `--require-review`, this new `--review-id`, the same statement and all sources, and your own `--reason` for changing the set. If the evidence changes, start again. If the claim is obsolete, consider archiving or replacing it instead.

## Limits

The guide trusts only the shape of the supplied baseline. It cannot authenticate that snapshot, its workspace or its freshness. It does not reuse a review ID. A missing source or a baseline with additions or removals requires a new baseline or manual review. Check the file yourself if `proposal` is null.

The guide now checks parameter and destructuring defaults as well as the body. A default such as `limit(n = quota())` need not run when the caller supplies `n`. The pinned study guide and the historical all-helper comparator only scan the body.

The analysis is partial. It checks direct identifier calls between named top-level functions in one file, using the TypeScript checker and matching both declaration ranges to Kairos anchors. It skips nested functions and classes, aliases, optional calls, ambiguous bindings and unresolved imports. Another unresolved call may coexist with a resolved choice. A static call says nothing about whether a branch runs or a claim is true.

For a local experiment, `createDirectReviewAdvisor()(callerId, oldText, helperName)` takes the question's explicit helper and returns at most one candidate. This measures conditional coverage with a known target. It does not measure human selection quality or adoption.

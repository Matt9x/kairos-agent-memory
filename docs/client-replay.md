# Git, SQLite and client replay

This integration regression runs the same synthetic [retry policy](drift-replay.md) through the TypeScript workspace service, a fresh CLI process per command, and the official MCP SDK talking to a local server over stdio. It needs Git 2.28 or later, the project's supported Node version and the locked dependencies.

```sh
npm run build
npm run build:test
node --disable-warning=ExperimentalWarning dist-test/examples/client-replay.js --json
node --disable-warning=ExperimentalWarning --test dist-test/tests/client-replay.test.js dist-test/tests/mcp-server.test.js
```

Omit `--json` for a table. Add `--smoke` to run just the original and indirect change. The JSON command emits one report to stdout. It excludes source contents, statements, identities, paths, commit hashes, source tokens and raw transport logs.

## What runs

1. Create a temporary Git repository with one original commit. Each client separately stores the same three grounded claims in a dedicated SQLite database using its normal remember operation. The explicit sources are the whole file, the target symbol, and the target with its dependency.
2. For each change, start a branch from the original commit, write the generated JavaScript, and commit it. The oracle calls the trusted fixture functions directly. Each client starts from an independent `VACUUM INTO` snapshot of its original database. All database files are outside the Git worktree.
3. Recall `maxRetries` with sync disabled, then recall with default synchronization. Each call retrieves all three candidates in one batch. Check that sync observed the expected Git head, the worktree was clean, every candidate appeared exactly once, and blocked results exposed only the intended hint fields and blocker codes.
4. Close the client, reopen its SQLite file and compare a direct search against the synchronized result. Remove the temporary workspace and databases on exit.

The full run checks 4 versions × 3 entry points × 3 bindings, or 36 decisions per sync mode. The 12 reopened searches each check all three bindings. The smoke run halves those counts. A matrix mismatch causes a nonzero exit.

| Committed change | Assertion | File | Symbol | Multi |
| --- | --- | --- | --- | --- |
| Original | True | hit | hit | hit |
| Change unrelated color | True | review | hit | hit |
| Rewrite quota as 1 + 2 | True | review | hit | review |
| Change quota to 5 | False | review | hit | review |

Each row above shows **default sync**. The final single-symbol hit is an obsolete statement. A successful replay reproduces this limitation. With **no sync**, every case returns the three original hits because the database still contains the original observations. Use `--no-sync` or `autoSync: false` only if the caller can account for observation freshness.

## Timing boundaries

The report records individual measurements in milliseconds. No fixture setup, branch creation or database snapshot time is counted as recall time.

| Field | Measured operation |
| --- | --- |
| `setup[].rememberThreeMs` | Three sequential remember calls on the original version, including CLI process startup on each invocation |
| `timingMs.start` | Workspace construction or SDK server launch, initialization and tool listing. CLI reports `null` because each command starts a process. |
| `timingMs.noSync` | Caller-observed recall without Git sync, including applicable transport, CLI startup and JSON handling |
| `timingMs.recall` | Caller-observed default recall after the no-sync probe, including applicable transport and CLI startup |
| `timingMs.sync` | Synchronizer's own duration for Git observation, source resolution and synchronization, **already included** in `recall` |
| `timingMs.reopenedSearch` | A separate direct `store.searchMemory` call after reopening SQLite. Store construction and the preceding default recall are excluded. |

These timings use a single small, clean repository and a fixed call order. They provide a diagnostic trace. They cannot establish workload percentiles, production latency, natural drift rates or benefits for an agent.

## Reuse the SDK client

The [client helper](../examples/clients/mcp.ts) is an example for local evaluation. Import its compiled module from the repository root. Pass a workspace and a database you have permission to use. Opening a server can create or migrate a database, and default recall may write new source observations.

```js
import { startMcpClient } from './dist-test/examples/clients/mcp.js';

const client = await startMcpClient({ repoRoot, dbPath, scopeId });
try {
  const result = await client.call('memory_recall', { query: 'maxRetries' });
  console.log({ hits: result.hits.length, hints: result.staleHints.length });
} finally {
  await client.close();
}
```

The client checks the server identity and version, keeps advertised names in `client.tools`, and compares the JSON text with `structuredContent` on every tool call. It returns the tool payload and throws on a tool error with the machine-readable `error.code`. Calls have a 30-second timeout. Only aggregate results should be shared.

The existing [raw JSON-RPC test](../tests/mcp-server.test.ts) independently checks framing, stdout purity, drift, reconciliation and traces with a different fixture. Both clients are scripted. These checks provide local protocol and persistence evidence only. They do not exercise a hosted coding product, a model's adoption of a result, or a human review.

## Measuring review latency separately

Use a trusted control checkout built from local commit `3cd07ce` (the bound protocol before batching) and a built candidate. Run `node --disable-warning=ExperimentalWarning scripts/measure-review.mjs /path/to/trusted/control`. This command imports executable JavaScript from the specified control. Use a locally verified build only. It never reads a production workspace.

Eight paired trials alternate execution order. In each trial an isolated Git repository has a two-symbol claim. Changing the helper must block the old result after sync. A successful review must allow the revised fact, checked by an independent second synchronized recall. The program records the first synchronized recall separately from proposal observation plus bound confirmation. It excludes setup, the original write, manual verification time, model time and the final validation query. It reports raw trial times and medians. Do not extrapolate this small local comparison to large repositories or a production SLA.

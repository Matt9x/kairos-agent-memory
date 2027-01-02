# Internal configuration-task pilot

This is a small feasibility check for a crossed design with real internal coding agents, controlled handoff packets and synthetic repositories. No user conversations, product client accounts or provider credentials are needed for fixture preparation or scoring.

## Protocol

1. Build this checkout and its tests. Separately build a trusted, clean public M4 checkout at `d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28`. The preparer checks its tracked Git state and server version. Build the server yourself from the verified checkout. Compiled files are ignored by Git.
2. Run `node scripts/agent-pilot.mjs prepare /new/private/output /trusted/m4/checkout`. Use a fresh output path outside both checkouts. Each fixture has two real Git commits. Both local servers run over the official MCP SDK and stdio. Only the fixture generator communicates with them. No agent is launched by this script.
3. Give each of four independent workers one disjoint subdirectory, in a fresh context. Workers may read the four assigned `request.json` and `policy.js` pairs, create only `service.json` for each task, and use at most eight tool calls for the whole packet. They may batch reads or writes. They must honor current code, avoid external context and leave all fixtures unchanged. Do not send the manifest, other packets or scorer. The directory limit is an instruction, not an OS sandbox.
4. After all responses, run `node scripts/agent-pilot.mjs score /new/private/output`. The scorer checks the current policy files, exact output keys, and numeric values against predeclared expectations. It reads JSON only. Missing or malformed responses fail. It writes `records.json`, `observations.json` and `report.json` once. The first file is accepted by `npm run evaluate:tasks -- /path/to/records.json`. Keep the packet contents private.

Each worker receives each condition once. Each task appears under each condition. The simple cyclic allocation balances these counts. It cannot remove learning effects within a packet or guarantee that the condition is unrecognizable. Every task is visible to the worker with current code available. The handoff is prepared before delivery, so this design cannot establish whether agents voluntarily invoke MCP.

| Arm | Information delivered |
| --- | --- |
| none | Current policy file and task only |
| version | Old statement with the original revision, regardless of drift |
| m4 | Synchronized M4 result using one symbol, reduced to a statement and old revision or a request for review |
| review | Synchronized candidate using explicitly accepted same-file dependencies when available, with the same display rules |

`review` names the candidate arm. The pilot measures the effect of the selected source set at delivery. It does not isolate review-transaction correctness, the compiler prototype, model memory use, or a change in the runtime gate. Use the independent test suite for transactional guarantees.

## Observed first run

Four fresh internal agents completed all 16 outputs from the candidate at `3cd07ce` with the SDK comparison harness. All four arms passed 4/4. None of the final documents contained an obsolete numeric value. On the indirect change M4 still delivered a wrong statement, while the candidate requested review. For an equivalent refactor the candidate required an extra review. All workers could inspect current source and all succeeded, including the group with no handoff. This ceiling makes success-rate differences uninformative.

The experiment has one packet allocation, four narrow tasks, one client delivery method and no customer projects. Traces sufficient to attribute adoption or actual token and time cost were unavailable. The evaluator records those quantities as unknown. It only records absence of memory use when no statement was delivered. Do not infer model uptake from a correct answer or estimate savings from handoff length.

To reproduce the mechanical comparison, rerun the preparer on the current revision and compare the anonymous delivery and hint indicators. Verify actual agent outcomes with new workers. Copying answers, plugging in a scripted solver or treating pre-delivery as live adoption would invalidate that comparison.

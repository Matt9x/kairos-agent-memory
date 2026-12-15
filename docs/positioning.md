# Where Kairos fits

**Already have ranked memory IDs?** Kairos checks their required
references at handoff, using the current source view supplied by your
application. It keeps, withholds or flags missing evidence before those
notes enter context. Keep the storage and retrieval that fit your app.

## Three things worth copying

1. **Show the first loop and its result.** The
   [Mem0 OSS Node quickstart](https://docs.mem0.ai/open-source/node-quickstart)
   adds a sample memory, searches it with a user filter, and shows the
   returned object. For Kairos, show a runnable handoff and exactly
   which note reaches the agent.
2. **Make the source and the change inspectable.** The
   [Graphiti README](https://github.com/getzep/graphiti/blob/main/README.md#what-is-a-context-graph)
   describes validity windows for graph facts; its
   [episode guide](https://help.getzep.com/v2/graphiti/core-concepts/adding-episodes)
   shows how ingested material remains traceable. For Kairos, show the
   specific reference or declared dependency that changed, beside the
   result it affected.
3. **State the infrastructure boundary up front.** The
   [Mem0 OSS overview](https://docs.mem0.ai/open-source/overview)
   separates its library and self-hosted server routes. The
   [Graphiti quickstart](https://help.getzep.com/v2/graphiti/getting-started/quick-start)
   lists a supported graph backend and provider setup. Kairos separates
   the [zero-install offline preview](../examples/DEPENDENCY-COVERAGE.md#replay-three-recorded-changes)
   from the integration step: your host supplies the scoped IDs, active
   source view and any independently declared dependency inventory.

These are observations of public author documentation consulted
2026-12-15. We didn't install either project, run their examples,
or connect them to Kairos. This compares starting points and evidence
design, not feature coverage, quality, speed, or mutual exclusivity.

## See the handoff check on actual fixtures

| Run from the checkout root | What to look for |
| --- | --- |
| `node examples/external-caller.mjs` | [Fixed clock](../README.md#hand-off-context-to-a-local-app): at expiry, the synthetic test note remains and the port note is blocked with `source_expired`. |
| `node examples/dependency-coverage.mjs` | [Real temporary-file edit](../examples/DEPENDENCY-COVERAGE.md): changing a second-hop dependency leaves 4 of 4 notes in the direct-only control, 2 of 4 with a complete declared closure, and 1 of 4 with whole-file checks. The author supplies the dependency graph; prose is not interpreted. |
| `node examples/receipt-time-scope.mjs` | [Cold receipt review](../examples/RECEIPT-TIME-SCOPE.md): the same old receipt can match a separately observed input, differ after a real source change, or leave current state unknown. No row issues a new delivery decision. |

This is a small boundary, not an end-to-end memory service: a result may
be relevant yet have a stale reference, and a matching reference is not
a model judgment of truth or permission to act.

**中文：** 上游检索先找相关记忆，Kairos 在交付时按宿主提供的当前证据核对引用；
证据过期、不完整或不在当前项目时，暂缓采用相应记忆。

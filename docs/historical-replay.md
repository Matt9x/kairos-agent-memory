# Historical replay on public source text

## Frozen protocol · 2026-12-29 UTC

This is a deliberately small, purposive structural benchmark. The project list, tag pairs, paths, units and scoring rules below were written before opening the upstream source or running candidate selection. It is not a probability sample, a held-out estimate of coding-task utility, or a measure of runtime semantics.

| Repository | Old tag | New tag | Fixed paths |
| --- | --- | --- | --- |
| [vitejs/vite](https://github.com/vitejs/vite) | `v4.5.0` | `v5.4.11` | `packages/vite/src/node/utils.ts`, `packages/vite/src/shared/utils.ts` |
| [microsoft/vscode](https://github.com/microsoft/vscode) | `1.70.0` | `1.95.3` | `src/vs/base/common/strings.ts`, `src/vs/base/common/arrays.ts` |
| [vuejs/core](https://github.com/vuejs/core) | `v3.2.47` | `v3.5.13` | `packages/compiler-core/src/utils.ts`, `packages/shared/src/general.ts` |
| [preactjs/preact](https://github.com/preactjs/preact) | `10.5.15` | `10.25.4` | `src/component.js`, `src/diff/index.js` |

These are historical JS and TS codebases with public release tags and utility or runtime modules. Use only versions whose MIT license and source are readable. Pin both commit IDs and byte hashes of every available source. Report exclusions, including absent paths, fetch failures and syntax diagnostics. No post-hoc project or file substitution. Do not install the upstream projects, run upstream code, load their configuration or redistribute their sources.

### Labels and units

1. Parse each exact input with the TypeScript compiler already pinned for Kairos development, using only `createSourceFile` syntax trees. Use all uniquely named top-level function declarations with bodies in the old file. Exclude overload sets and declarations without implementations. Report old exclusions and ambiguous new declarations separately. New-only names are outside the cohort.
2. A claim asserts that the source still contains a top-level function declaration with that name, the same number of declared parameters and the same export/default modifiers. Test the syntax only. Removing that declaration breaks the claim, even if an equivalent variable or re-export now exists. A new overload set or missing body is unknown. No inference about argument types, actual exports, executable semantics, or caller expectations.
3. Label direct syntactic dependencies on the **old** version with the independent parser. Count distinct nonrecursive calls whose callee is a bare identifier matching another unique top-level function body in the same file. Skip nested function bodies. A syntactic edge does not prove runtime binding, so report agreement and omissions only. Suggestions use the old source exclusively. Do not infer missing calls from a later change or allow a suggestion to confirm a claim.
4. Resolve the old and new files and symbol anchors with Kairos. Compare whole-file, one-symbol and one-symbol plus accepted suggestions under the same historical input. A missing old anchor is unbound and excluded from paired comparisons. A disappeared declaration blocks a bound symbol. Unresolved current anchors for still-present declarations are reported separately as unknown and excluded from paired rates. A changed digest triggers a review. Report paired false claims allowed through, paired true claims sent to review, and all denominators. A zero denominator is N/A. Do not treat parser failure as correct rejection.
5. Separate candidate generation, source digest comparisons and the actual coding task. This replay is a controlled test of the provenance trigger on a fixed visible candidate, not retrieval ranking, live Git synchronization, model adoption or production latency. Record all negative results. No thresholds are fitted on these sources.

The report should preserve per-file counts for every fixed pair. It must not include upstream source text, identifiers extracted from that text, local filesystem paths or conversations.

## Reproduce the development cohort

[Manifest](../examples/historical-replay.manifest.json) SHA-256 `8fddacffd7d0c4ea6c69a5ace6a98f5b859b82e1b6465d75db0ca6d9b0cea363`. There are 22 pinned inputs, including eight MIT license files. Resolve a file at `https://raw.githubusercontent.com/<repo>/<commit>/<path>` and save the original bytes at `cache/historical/<commit>/<path>`. Keep the license with each revision. Skip entries marked `excluded`. The earlier revisions of Vite's shared utilities and Vue's shared general file returned 404, so these two pairs were not scored.

Only the following optional data-preparation snippet contacts the network. Use an empty destination and the checked-in manifest. Run it from the repository root in a local Node ES module, or fetch the same bytes from the GitHub contents API. The replay command itself stays offline. Never add `cache/` to a commit or package.

```js
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const samples = JSON.parse(readFileSync('examples/historical-replay.manifest.json', 'utf8'));
for (const { repo, versions } of samples) {
  for (const { commit, inputs } of versions) {
    for (const { path, sha256, excluded } of inputs) {
      if (excluded) continue;
      const url = 'https://raw.githubusercontent.com/' + repo + '/' + commit + '/' + path;
      const response = await fetch(url, { redirect: 'error' });
      if (!response.ok) throw new Error('Unavailable input ' + response.status);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Hash mismatch');
      const dst = resolve('cache/historical', commit, path);
      mkdirSync(dirname(dst), { recursive: true });
      writeFileSync(dst, bytes, { flag: 'wx' });
    }
  }
}
```

```sh
npm run build:test
node --test dist-test/tests/historical-replay.test.js
node dist-test/examples/historical-replay.js cache/historical
```

The five offline tests need only local synthetic fixtures. The historical CLI checks every input hash before using each repository. It calls the production resolver, suggestion function, proposal and source commands, and eligibility check. It prints counts, identifiers of public file pairs, and the compiler and normalization versions. It does not import any module from the data directory.

## First development run

Windows, Node 24.18.0, TypeScript 5.9.3, `kairos-lexical-v2`, built-in conservative suggestions at Kairos base `26565a4`. Each name counts once per file. No sample was dropped for a syntax diagnostic.

| Source module | Old cohort | Unbound | Header changed | Header stable | Stable sent to review by symbol | Direct call edges |
|---|---:|---:|---:|---:|---:|---:|
| Vite node utilities | 76 | 0 | 10 | 66 | 14 | 30 |
| VS Code strings | 60 | 0 | 3 | 57 | 4 | 21 |
| VS Code arrays | 42 | 1 | 8 | 33 | 7 | 10 |
| Vue compiler utilities | 22 | 0 | 4 | 18 | 17 | 8 |
| Preact component | 6 | 0 | 1 | 5 | 3 | 2 |
| Preact diff | 6 | 0 | 3 | 3 | 2 | 2 |
| **Total** | **212** | **1** | **29** | **182** | **47** | **73** |

Six more old names were excluded as overload sets or declarations without implementations. Among the remaining 212 names, 211 could be paired. Neither ambiguity nor parser failure excluded any current anchor in the paired set. Every arm blocked all 29 changed headers. File binding flagged all 182 stable headers. Symbol binding flagged 47 of 182, avoiding 135 review requests for this narrow class of claim. These are large release gaps selected on utility modules. A change to a function body can legitimately require review of a behavior claim even when its declaration is stable.

**Negative result.** The conservative helper abstained on all 212 functions. There were 163 unsupported expressions, 45 unsupported symbols and 4 ambiguous bindings. It covered 0 of 73 reference edges. Precision is undefined with no suggestions. Accepting all available suggestions therefore reproduced single-symbol binding exactly. This sample should be treated as development data for any follow-up tuning. It cannot establish that more edges reduce stale behavior or that the resulting review cost is worth paying.

## Independent holdout freeze · 2026-12-29 UTC

These four repository families are disjoint from the development cohort. They were chosen for utility functions in runtime, graphics, CSS and date code before downloading source, with no candidate or parser results inspected. Apply the same protocol and exclusions. Look for the repository's MIT notice only in the root LICENSE, LICENSE.md or LICENSE.txt. Do not select replacement files or alternative tags based on later outcomes. Record missing or unusable files.

| Repository | Old tag | New tag | Fixed paths |
| --- | --- | --- | --- |
| [sveltejs/svelte](https://github.com/sveltejs/svelte) | `v3.24.1` | `v3.59.2` | `src/runtime/internal/dom.ts`, `src/runtime/internal/utils.ts`, `src/runtime/internal/style_manager.ts` |
| [mrdoob/three.js](https://github.com/mrdoob/three.js) | `r140` | `r170` | `src/math/MathUtils.js`, `src/utils.js`, `src/renderers/webgl/WebGLUtils.js` |
| [tailwindlabs/tailwindcss](https://github.com/tailwindlabs/tailwindcss) | `v3.3.0` | `v3.4.17` | `src/util/dataTypes.js`, `src/util/pluginUtils.js`, `src/lib/setupContextUtils.js` |
| [moment/moment](https://github.com/moment/moment) | `2.24.0` | `2.30.1` | `src/lib/units/week-calendar-utils.js`, `src/lib/units/month.js`, `src/lib/create/from-string.js` |

Before running the holdout, pin the candidate algorithm and the comparator. The development cohort must not be pooled with the holdout for an evaluation claim. Use the same report schema and report the two cohorts separately. If the comparison motivates a further change, this holdout has been inspected and cannot serve as fresh validation for it.

[Holdout manifest](../examples/historical-replay.holdout.json) SHA-256 `57b9877344ce8c4d015cd7bcd84b7a1a8ff29c18776a225b330612a6adbc1a62`. The 32 pinned inputs cover all twelve file pairs and eight upstream license files. Svelte's root notice moved from LICENSE to LICENSE.md. Svelte and Moment both use notices without a license heading, so the MIT identifier in each of the four pinned package manifests was also checked. The preparation step verified input identity and license metadata only. It did not parse any holdout module or run the suggestion algorithm.

To prepare a local copy, use the data-preparation snippet above with `examples/historical-replay.holdout.json` in place of the development manifest. After the candidate has been frozen, run the following from the repository root.

```sh
node dist-test/examples/historical-replay.js cache/historical holdout
```

For a separate local comparison, import `runHistoricalReplay` from the built example and call `runHistoricalReplay(root, { cohort: 'holdout', suggest: candidate })`. The callback receives the old symbol URI and old file text only. Use a local, reviewed implementation and record its exact build and configuration. The injected arm accepts every returned suggestion solely for this offline comparison. No suggestion is promoted to confirmed memory in a workspace.

## Frozen candidate comparison

The optional TypeScript advisor was frozen at local commit `81ea8b9` before looking at the disjoint holdout results. Its source SHA-256 is `9866a4a9399b646de68807c3d8d58599869590ddba71e60fe3307d7364953c69`. Run `npm run build:test`, then use this command with the verified cache.

```sh
node --input-type=module -e "import {runHistoricalReplay as run} from './dist-test/examples/historical-replay.js'; import {createCompilerAdvisor} from './dist-test/examples/compiler-suggestions.js'; for (const cohort of ['development','holdout']) for (const suggest of [undefined,createCompilerAdvisor()]) console.log(JSON.stringify(run('cache/historical',{cohort,suggest})))"
```

| Evidence | Development | Disjoint holdout |
|---|---:|---:|
| Paired structural claims | 211/212 | 171/171 |
| Built-in suggestions covering reference edges | 0/73 | 0/74 |
| Compiler suggestions covering reference edges | 71/73 | 74/74 |
| Compiler proposals present in the syntactic reference | 71/71 | 74/74 |
| Changed structural claims still delivered, all arms | 0/29 | 0/7 |
| Extra reviews on unchanged structure, file | 182/182 | 164/164 |
| Extra reviews on unchanged structure, single symbol | 47/182 | 38/164 |
| Extra reviews when all compiler suggestions are accepted | 56/182 | 48/164 |

The compiler helper creates a one-file TypeScript program with no library access, module resolution or emit. It proposes directly called top-level function declarations identified by the binder. It ignores nested callbacks and rejects ambiguous declarations and selected reassignments. The reference uses the same compiler's syntax tree with a simpler name-based rule. Shared parser errors and missing dynamic dependencies remain possible. Neither measure represents runtime call coverage.

**Decision.** Keep compiler advice separate and optional. For a structural assertion about a declaration, extra dependencies can only add unnecessary review in this sample. When a claim describes behavior, inspect its actual premises before accepting any helper. No threshold for semantic improvement has been met on these data. Use `npm run suggest:compiler -- /authorized/repo 'symbol:policy.ts#maxRetries'` for a read-only, one-file suggestion. TypeScript remains a development dependency.

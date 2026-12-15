# Kairos: restore and check the local snapshot

Kairos checks current evidence **after** an app has ranked memory IDs.
It can keep an independent note available while a stale reference is withheld.
It does not supply the retriever or approve the app's next action.

## Open first, or recover the source

- **Open the preview:** open **Kairos-Source-Lab.html** from the local ZIP in
  a browser. Try **Sources → 2. A linked section**. The decisions
  are replays of recorded edits in disposable Markdown, not requests to a server.
- **Restore source:** extract the ZIP first. With Git and Node.js 22+, run:

  ~~~sh
  sha256sum -c SHA256SUMS
  git clone --branch kairos-final-local Kairos-Final-Source.bundle kairos
  cd kairos
  git rev-parse HEAD
  ~~~

  Compare the full commit with the independently supplied expected revision.
  The ZIP manifest associates files with that commit; hashes check bytes,
  not publisher identity. Python 3 is optional for the separate portable
  reviewer tests. The checkout has no package dependency to install.

## Pick a check

Run these from the recovered checkout root.

| Run | Expect | Evidence |
| --- | --- | --- |
| `node --test --test-concurrency=1 tests/*.test.mjs` | The existing assertions, including the strict synthetic 50k retrieval budgets (search p95 **<300 ms**, rebuild **<30,000 ms**). Keep the first actual timing and failures. | Actual test process with synthetic inputs; timings depend on the host. |
| `python3 -I -B tests/portable_review_test.py` | Five independent standard-library checks for wrong/missing/content-only evidence cases. | Temporary local files. |
| `node evaluation/review.mjs all --json` | **15/15** frozen output checks: six earlier comparisons, seven later checks including the older Lab, and two local-file workflows. | Individual counts and evidence types remain separate. |
| `node examples/recovery/build.mjs --source-lab` | `dist/kairos-source-lab.html`; match its SHA-256 to the preview in the ZIP. | Offline browser replay, generated from the existing evidence. |
| `node examples/recovery/export-source-lab.mjs` | A new `dist/kairos-source-lab-kit/`; its manifest names this Git HEAD and separately pins three older artifact revisions. Refuses to overwrite an existing export. | Actual export from clean source; the 15-item review deliberately pins the earlier two-chapter Lab. |
| `node examples/integrated-handoff.mjs --json` | The four cases below. | Real local reads, writes and cold processes over synthetic files. |

All Node entry points work off the restored source alone. The demo records
stdout and uses disposable local files; no account, model or service is needed.
To repeat the negative check, use a separate disposable clone, change only one
digit of the `handoff` expected digest in
`evaluation/reproduction-baseline.json`, and run
`node evaluation/review.mjs handoff --json`. Expect a nonzero exit and
`digest-mismatch` while the measured digest stays the same.

## Four handoffs, one rule

| Case | This run's outcome |
| --- | --- |
| Fresh read after a guide edit | Only the independent test note reaches context; the excluded guide text stays out. |
| Wrong project | The other project can be coherent and still rejects this receipt. |
| Individually matching samples from disjoint windows | Matching digests alone do not establish that the sources matched together; withhold context. |
| File restored with only the old receipt | View the history only. The fixture explicitly requests a fresh read before the test note returns. |

For the input and machine-readable outputs, see
[the integrated handoff](../examples/INTEGRATED-HANDOFF.md) and
[the reviewer](../evaluation/REVIEW.md).

## Keep this boundary

The commands above reproduce a local prototype and a bounded set of
synthetic cases. The Lab displays previously captured states. They do not
measure production throughput, enterprise storage/concurrency, live LLM
behavior, authorization effectiveness or performance across hardware.
For a subsequent evaluation, first choose one real, consented Node
retriever and freeze its source/version and task inputs. Measure
missed eligible notes and delivered stale notes at an equal verification
budget before broadening the integration. No such evaluation is bundled here.

**中文速查：** 用 ZIP 中的 HTML 先看三个“来源依据”回放；用单个源 bundle 克隆并
核对 commit，再选复现命令。15 项是分开的固定输出核对，不是 15 次线上试验。四案
确实读写了隔离的本地合成文件；没有访问真实项目，也没有把旧回执当今天的授权。

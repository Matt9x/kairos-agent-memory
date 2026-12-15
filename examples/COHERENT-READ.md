# Two individually valid notes can describe different releases

From the repo root, with Node.js 22+:

```sh
node examples/coherent-read.mjs
node examples/coherent-read.mjs --json
node --test tests/coherent-read.test.mjs
```

**同一次发布，两份来源。** In this disposable bilingual sample, one
file names a palette and a second file names its badge colour. Each note
has its own versioned citation. The application wants the pair that was
published together, not any two individually admissible notes.

A reader snapshots the actual guide, then signals the writer over local
IPC. A separate writer completes the announced operation, acknowledges it,
and only then may the reader open the swatch. This gives the same precise
interleaving to both comparisons, without arbitrary waits.

| Scenario | Per-note comparison | Whole-pair validation |
| --- | --- | --- |
| Release 41 or 42 stays stable | Both notes reflect that release | Assemble it |
| Just the second file changes | Guide 41 and swatch 42 are individually eligible | Withhold: the swatch disagrees with the fixed manifest |
| A new pair and manifest publish between reads | Both captured notes are eligible on their own | Withhold: the manifest changed during the read |
| Files remain the same but the manifest advances | Both previously valid notes still pass individually | Withhold: observed manifest changed |
| No manifest, no separate pin, or an unregistered edited manifest | Current notes may pass individually | Withhold as unknown |
| One file is a draft or unavailable | Only the independent note remains eligible | Hold the whole pair |

The **per-note** column runs the unchanged rank/eligibility code with
same-source versioned references, using the two captured byte streams.
The whole-pair check additionally requires the same registered manifest at
the beginning and end, both associated content hashes, and matching
eligible note receipts. The host passes pins independently of the project
files in this fixed experiment. A self-reported version or rehashing an
unknown manifest does not establish trust.

The [fixed controls](coherent-read-cases.json) specify each synthetic
publication, manifest digest and expected outcome. The JSON transcript
includes actual reads and IPC steps, not a simulated timing chart.
No files outside the demo's own temporary directories are written.

For a different boundary, see [single-checkpoint recovery](../README.md#is-a-complete-checkpoint-fresh-enough)
and [external consumer reopen](LOCAL-WORKFLOW.md). Matching the sampled
bytes to one trusted publication says which pair was read. It neither
makes writes atomic nor proves the files remained unchanged after the read.
No commands are executed from notes, no network or live service is used,
and no database transaction or authorization is inferred.

# Agent memory: source changes, search depth and relevance

From the repository root, use Node.js 22+ to build a portable page:

```sh
node examples/visual/build.mjs
```

Open **`dist/kairos.html`** directly in a modern browser with JavaScript enabled.
You can move just that file. No server, install or network access is needed.
The page uses your browser language (English or Chinese); switching languages
keeps your place and leaves the sample statements unchanged.

## Replay a step offline

Read the **Replay code** at the bottom of the page. Append it after
`.html` in your browser’s address bar, for example `kairos.html#port/2`.
Share just the code with someone who has the same build, not your local
file path. Each code selects a public synthetic example:

| Code | What to look for |
| --- | --- |
| `#port/2` | The README image: only “Test with Vitest.” gets through. |
| `#approval/4` | Approval v2 exists. The saved note still cites v1. |
| `#rank/5/6` | Five retired notes first. One current instruction gets through. |
| `#relevance/3` | The meeting room and test report both appear. Only the report is relevant. |

The 25 codes cover service port (steps 1–5), deployment (1–6), search depth
(0, 3, 5 or 6 retired notes first; budget 3 or 6), no candidates
(`#empty/3` or `#empty/6`) and relevance (1–4 in the order below).
The page looks up an exact code and reruns the fixture. It accepts no note
text or approval from the URL. Unknown codes open the first service-port step.

The footer tracks the current step. The address bar keeps your chosen
**starting** code: reload to replay from there. Opening a new code clears
the other scenarios. No clipboard, browser storage, server or account is used.

### Compare traces without a browser

Run this from the repo root. Quote the code so the shell keeps the `#`.

```sh
node examples/replay-code.mjs '#relevance/3'
```

The [CLI](../replay-code.mjs) reruns that step in memory. In `trace.result.items`,
`room` comes before `report`. In `trace.manual.returned`, only `report` is
relevant. The command accepts one exact code, not a URL or a file. An unknown
code exits with status 1 and no JSON rather than replaying the default step.

Compare `traceSHA256` with the [25 browser captures](../../tests/fixtures/visual-traces.json)
or run `node --test tests/replay-code.test.mjs` to check all of them. Each hash
covers only the UTF-8 bytes of `JSON.stringify(trace)` in the original property
order, without indentation or a trailing newline. The reference came from the
offline page's `#trace` element in Chromium before this CLI was added: parse
its text as JSON, then hash the compact form. The recorded HTML hash identifies
the build. A match checks replay consistency across entry points; both use the
same memory rules.

## Service port

1. **Change port to 8080.** The stored claim still cites v1 and says
   `confirmed`. Only “Test with Vitest.” reaches the agent context.
2. **Reconcile sources.** The claim moves to `needs_review` and keeps its
   original reference.
3. **Refresh from v2.** Verify the new text and reference. The claim is
   still withheld.
4. **Confirm port 8080.** Both notes now reach the context. Open **Inspect the
   trace** to see earlier steps and the current JSON. **Reset** starts over.

## Deployment

Select **Deployment**. The note “Deploy build 42.” cites **both** `guide@v1`
and `approval@v1`. The test instructions have their own source.

1. **Revoke approval.** Only the approval gets an `invalidatedAt` timestamp.
   Both versions are still v1 and the note is still `confirmed`. Kairos
   immediately returns just “Test with Vitest.”
2. **Reconcile sources.** The note moves to `needs_review` with both old refs.
3. **Load approval v2.** The fixture supplies a new approval. The claim
   still cites v1. No stale reference is silently rebound.
4. **Refresh references.** The note now cites `guide@v1` and `approval@v2`.
   Both references match, but the note is still under review.
5. **Confirm memory.** The note reappears. This is a memory decision only;
   no real approval is issued and no deployment runs.

Switching between scenarios preserves each run. **Reset** restarts just the
selected scenario. Tab through the controls; use
Enter or Space for buttons and arrow keys for the candidate order.

### Boundary: replaying an old source snapshot

Reading checks what the caller supplies **now**. Before reconciliation, if
the caller mistakenly presents the old active approval v1 as current again,
the deployment note reappears. With a new v2 it stays blocked. Once the
caller retains the reconciled claim state, replaying just the old sources
still leaves the note under review. This is an in-memory check, not
protection against rolling back both claims and sources.

## Search depth / 候选窗口

1. Leave **3 retired nodes first** selected. The first three notes all point
   to retired test machines. The agent gets no context. The notes below
   the dashed line have not been checked.
2. Choose **6**. With the same order, the agent now gets the three current
   instructions: run Vitest, check coverage and save the report. This read
   checks six positions, twice as many as the first.
3. Keep the budget at six and put **5** retired nodes first, then **6**.
   One instruction gets through, then none. Three unexamined notes still
   exist in the latter list. **No candidates** shows a different empty
   result: the retriever supplied zero IDs and Kairos checked zero.
4. Open **Inspect the trace** to see the supplied order, the references
   and current source records in the selected window, and the adapter result.

The [window](rank.mjs) runs the [ranked adapter](../ranked-recall.mjs) on
the same synthetic snapshot and ranks as `node evaluation/ranked-window.mjs --json`.
See the [comparison](../../evaluation/RANKED-WINDOW.md) for the denominators.
The full order is shown for teaching. No provider, semantic ranking or
latency is measured. Counts refer to candidate positions, not the cost of
loading or scanning the snapshot.

## Relevance / 相关性

Which notes help with testing? Select **Relevance** and use the main button
to change one thing per step. All four reads use the same ten IDs, source
snapshot and three-note output cap.

| Retired notes | Checked | Agent receives (in order) | Manual assessment |
| --- | ---: | --- | --- |
| Clustered early | 3 | Nothing | Nothing to label |
| Spread out | 3 | `room` | Current, but off topic |
| Spread out | 6 | `room`, `report` | Only the report helps with testing |
| Clustered early | 6 | `room` | Current, but off topic |

The meeting-room note stays in the response even when the report arrives.
Kairos checks the cited sources. The fixed human labels describe relevance
to this question **after** the read. Inspect `result.items` for the actual
response and `manual.returned` for its separate annotations.

To reproduce the [paired synthetic fixture](../../evaluation/PAIRED-BUDGET.md),
run `node evaluation/paired-budget.mjs --json` and find the row with
`headSlot: 4` and `roomSlot: 1` (H4/R1). Compare `front` and `spread` at
`gate3` and `gate6`. A six-position read costs twice the checks, even when
the result still has no relevant note.

## How it works

The [session](playback.mjs) resumes one of two
[fixture generators](../project-memory.mjs) once per action. The service-port
generator also powers the [CLI walkthrough](../quickstart.mjs).
The [memory core](../../src/features/memory/memoryCore.mjs) filters the same
two synthetic candidate IDs in the port and deployment scenarios. The page displays
the resulting statements; it never calls an LLM. The fixture supplies source
versions and lists each required reference explicitly. The core checks the
provided references; it cannot discover a missing dependency the writer
never recorded or judge whether a statement is true.

[build.mjs](build.mjs) embeds the stylesheet and local modules in one HTML file.
It rewrites module paths to data URLs and labels each source for browser
debugging. The file includes the project license. Regenerate it after editing
the example or the core. The generated `dist/` directory is ignored by Git.

Run `node --test tests/visual-*.test.mjs` for the offline build, replay and
module checks. To check the interface manually, follow the steps above at phone and
desktop widths with the browser offline. Expect no horizontal scrolling or
lost keyboard focus. Context counts should be **2 → 1 → 1 → 1 → 2** for
Service port and **2 → 1 → 1 → 1 → 1 → 2** for Deployment.

## Recreate the README screenshot

Build the page as above. In English, select **Service port** and click
**Change port to 8080** once. Stop at **Source changed**, before reconciliation.
Under **Inspect the trace**, check that `rankedIds` contains `port` and `tests`,
but `eligible` contains only `tests`. Compare the second line of
`node examples/quickstart.mjs`: it should show `confirmed`, `ref v1 / source v2`
and just “Test with Vitest.”

The [screenshot](source-changed.png) captures the `.board` element directly.
To recreate it, set a 900 × 760 viewport at device pixel ratio 2 and use
**Capture node screenshot** in Chromium DevTools. The original used Chromium
158.0.8127.0 on Linux, English (US), reduced motion and no network. Fonts
and viewport rounding may change pixels; compare the trace first.

Opening `#port/2` directly and clicking through from the start produced the
same PNG, byte for byte. SHA-256 for the replay-enabled build and recapture:

```text
99e542b2974e4cc374d34ec0d1336aee02cf63bca8aa9245851275af25da674f  dist/kairos.html
0edce5470fc2b70629ce2a26caa9be8f7d5ce32f47a3d711146d82831eca6b3f  examples/visual/source-changed.png
```

# A source section can depend on another section

```sh
node examples/dependency-coverage.mjs
node examples/dependency-coverage.mjs --json
```

The example uses the [same restricted bilingual format](SOURCE-SCOPE.md)
as the flat-anchor check, but the author declares a separate dependency
file. The synthetic author lists `card → layout, tone` and
`layout, tone → contrast`. All leaves have an explicit empty list.
A card memory therefore has four distinct historical refs, even though
there are two paths to `contrast`.

Three comparisons share the same observed local files, fixed rank order
and clock. The direct-only control knowingly checks the cited anchor,
ignoring the author graph. The optional closure checks every reachable
declared anchor and compares the remembered rooted edges. The whole-file
arm retains the existing strict source granularity.

| Actual change | Direct-only control | Declared closure | Whole-file |
| --- | --- | --- | --- |
| Only credits | Keeps all four notes | Keeps all four | Only independent note |
| Second-hop contrast | Keeps the unchanged card and layout notes | Withholds both; caption and independent remain | Only independent note |
| Card text | Withholds card | Withholds card | Only independent note |
| Manifest lost, incomplete, or cyclic | Does not test dependency coverage | Withholds scopes whose closure is unknown | Checks document bytes only |

Unresolved closure does not become a few matching refs and does not fall
back to another arm. Missing anchor content differs from an undeclared
leaf in the author file. Changing edges even with the same reachable
node set pauses that note; later revalidation would require separately
establishing the new scope. No implicit reconfirmation or action occurs.

**中文读法：** 卡片同时依赖布局与色调，两者又共享对比度段。仅对比度变更时，卡片
本身字节不变，只查直接锚点会保留旧卡片。按作者清单核对所有可达段会暂缓卡片，但保留
无关的说明。两个分支对同一段的历史引用只算一次。

Everything is generated locally. Reusing the declared graph requires a
host that actually has complete, trusted declarations. The example
does not read links or meaning from prose, authenticate an author, prove
the whole file from an anchor, or measure latency. The JSON shows what
buffers were read and which exact declarations and anchors were seen.

## Replay three recorded changes

Run `node examples/recovery/build.mjs --source-lab` from the repository root,
then open `dist/kairos-source-lab.html` in a browser. **Sources / 来源** shows
the real captured before/after fixture excerpt and the three exact read
results. The credits case also shows the separate round 41 fixture without
combining the counts. Open the evidence to copy the historical commands
and see the full report digests. **Conflicts** and **Recovery** remain
available in the same Lab.

The browser only replays fixed synthetic observations; it doesn't read your
workspace, recompute a policy, or approve an action. The original builder
with no flag or `--lab` still writes its original offline page.

## Export an offline preview kit

From a clean Git checkout with Node.js 22+, run:

```sh
node examples/recovery/export-source-lab.mjs
```

The kit in `dist/kairos-source-lab-kit/` bundles the optional Sources Lab,
a minimal external caller's report, and the unchanged 15-item review.
The Lab item **inside that review** refers to the older two-chapter Lab;
the new preview has its own frozen revision and digest. In the kit,
`manifest.json` lists both the actual export checkout and each artifact's
separate reference, with raw bytes and original commands.

Send the kit contents without your repository. No installed dependencies
or network are used. The kit doesn't replace the older portable archive
and refuses to overwrite an existing kit or label unmatched artifact bytes
as a reference. The digest list checks content against a separately trusted
reference, not publication, authorship, or a signature.

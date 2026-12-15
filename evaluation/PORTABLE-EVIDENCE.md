# Kairos portable Lab: see a missed conflict, then verify one result

## Open first (no install)

Open `Kairos-Lab.html` from the extracted folder. In **Conflicts**, choose
**3. Badge moves up**. **Next rank** and **Same field** both check just
one more note and leave the purple sketch `b` unread. **All ranks** finds
the teal/purple conflict. “No conflict seen yet” describes what was read,
not the whole sample. This is a replay of fixed synthetic data.

## 中文：先看一个漏判

解压后直接打开 `Kairos-Lab.html`。英文界面先切换「中文」，进入「冲突对照」，
选「3. 徽章提前」。「顺读下一条」和「查相同字段」各多查 1 条，都漏掉紫色
草图 `b`。「读完全部」才看见青、紫冲突。已查范围内未见冲突，不代表全样本
没有冲突。这里回放的是固定合成记录。

## Check the file you got (optional, Python only)

**想核对收到的文件？先查内容，再选是否核对源码包。** From the extracted
folder, with Python 3.8+ but no Git or Node needed:

```sh
python3 -B portable_verify.py lab-v30 --json
python3 -B portable_verify.py lab-v30 --source --json
```

The first command compares the Lab file to the recorded bytes
(`content-match`). The second also compares the exact recorded source
bundle (`content-and-source-match`). Neither reruns the demo or proves who
made the file or whether it is current. A match is only as trustworthy as
the reference you got separately.

## Reproduce the comparison (source checkout, separate step)

Only if you have **Git and Node.js 22+**, use the included Lab bundle to
rerun its synthetic conflict lookup. **要重跑结果，再进入本地源码目录。**

```sh
git clone ./kairos-conflict-replay-v30.bundle kairos-v30
cd kairos-v30
node evaluation/conflict-lookup.mjs --json
```

Find the row with `input.name` = `both-miss`: `blind` and `directed` both
report `none_seen_in_window` at +1, and `allRanked` reports
`confirm_conflict` at +3. One experiment emits 12 rows; the Lab replays
three of them. No dependency install, model, or network is used.

## Other archived checks and outputs

The Python tool uses only the standard library. It reads selected fixed
names **beside the script**, not from your shell's working directory. It
doesn't execute the files or commands it describes. List the archived
choices, their Git revisions, historical build/run commands, and digests:

```sh
python3 -B portable_verify.py --list --json
```

| Check | Received artifact | Reference source bundle |
| --- | --- | --- |
| `recovery-v23` | `Kairos-Recovery.html` | `kairos-recovery-explainer-v23.bundle` |
| `lab-v30` | `Kairos-Lab.html` | `kairos-conflict-replay-v30.bundle` |
| `review-v36` | `Kairos-Review-36.json` | `kairos-verify-selection-v36.bundle` |

The listing is a portable catalog: per artifact it identifies the
reference Git revision, historical command and its output, plus size and
SHA-256 of both the artifact and the **exact original bundle**. A newly
packed bundle at the same commit need not be byte-identical.

- **content-match**: the artifact matches recorded bytes; no source
  bundle was checked. The same Recovery bytes were produced by both
  reviewed revisions 23 and 30, so this cannot identify which generated
  your copy.
- **content-and-source-match**: both artifacts and source bundle bytes
  match the **same** recorded reference. The tool does not extract the
  source or execute a build.
- **not-verified**: a requested part is missing or differs. If bytes
  match a different known record, the tool names it. Renaming a Recovery
  page to `Kairos-Lab.html`, or passing the correct Lab with the Recovery
  bundle renamed to its expected name, still fails.

Exit codes: **0** matching or listing, **1** an incomplete or mismatched
check, **2** invalid arguments. Only named, regular files under the size
limit are read. An unsigned catalog cannot authenticate a producer,
signature or release. Get the expected references separately from a
source you trust; matching bytes do not establish authorship or freshness.

For a fresh **build/run** with the source, use the given historical
command or the separate [Node.js reviewer](REVIEW.md). The older
[seven-output verifier](REPRODUCE.md) stays unchanged. For verification
tool tests in the source checkout run `python3 -B tests/portable_review_test.py`.

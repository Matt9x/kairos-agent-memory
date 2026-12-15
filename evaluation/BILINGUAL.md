# What changes when a query gains a space? / 中文关键词怎么搜？

**Keep a phrase intact when adjacency matters.** Use separate keywords
when terms may appear apart. In these examples the second choice recovers
two missed notes, but also returns an unrelated note twice.

**中文可直接连写。** `读书会` 能命中 `周末安排读书会`，`周末读书会` 却会漏掉它。
输入 `周末 读书会` 可以找回这条记忆，也会返回一条周末整理讲义、周三参加读书会的日程。

空格要求两段都出现，位置和顺序不限。建议让用户自己选择是否拆词。

From the repo root, with Node.js 22+:

```sh
node evaluation/bilingual.mjs
node evaluation/bilingual.mjs --json
node --test tests/bilingual-eval.test.mjs
```

## Three paired reads

| Intended topic | Original query → live IDs | Insert one space → live IDs |
| --- | --- | --- |
| Weekend book club | `周末读书会` → none | `周末 读书会` → **calendar**, club |
| Meeting about AI | `AI会议` → minutes | `AI 会议` → **calendar**, minutes |
| Unit tests in Vitest | `Vitest单元测试` → none | `Vitest 单元测试` → tests |

**calendar** has valid evidence but is off topic in both rows: the club
meets on Wednesday and the meeting concerns finance. AI refers to handouts.
The same note is relevant to `读书会` without a weekend restriction.

| Reads | Missed / labelled targets | Off topic / live results | Blocked / matched before withdrawal |
| --- | ---: | ---: | ---: |
| All 9 original queries | 2/10 | 0/8 | 9/9 |
| 3 paired originals, already included above | 2/3 | 0/1 | 3/3 |
| Same 3 with explicit spaces | 0/3 | 2/5 | 3/3 |

One original query has two relevant notes. Count query–note pairs, not
independent samples. Compare only the last two rows for the spacing effect.
No withdrawn note was returned in any row. A missed keyword alone never
counts as a successful block.

## What the host can do

The [core](../src/features/memory/memoryCore.mjs) applies NFKC and English
lowercasing, then matches every whitespace-delimited chunk literally
against the note and its source text. In this fixture `AI会议`, `ai会议`
and `ＡＩ会议` return the same ID. So do `QA report`, `qa REPORT` and
`ＱＡ　ｒｅｐｏｒｔ`. No automatic segmentation or translation is involved.

If the user explicitly gives **separate keywords**, pass one query such
as `query: ['Vitest', '单元测试'].join(' ')` to `searchMemory` with the
current snapshot and scope. This replaces the query for that read.
It does not run a second search, merge results, confirm notes or update
source references.

## Reproduce the control

The [fixed synthetic labels](bilingual-cases.json) were chosen before
running the [comparison](bilingual.mjs). Each of six notes cites one
source with the same text. All start confirmed. Each query uses the same
index, scope, time, six-note pool and output limit of six. The control
keeps every source active; the second sets only `source-old.invalidatedAt`.
Every query matches the note `old` while its source is active.
These are two controlled reads per query, not a timing comparison.

The English and Chinese examples test literal matching only. The existing
[six-report verifier](VERIFY.md) stays frozen; this small panel runs separately.
SHA-256 of the input file and unmodified `--json` output (final LF included):

```text
db34de39d363af93ade1c743ce54e4022db11836f38b4408f67a0905f3fe2587  bilingual-cases.json
825079c4599bdaf0a560b1d31c1a6569f48d7e8b0c5fc4eaa49cba32cdb8ffe8  bilingual.mjs --json
```

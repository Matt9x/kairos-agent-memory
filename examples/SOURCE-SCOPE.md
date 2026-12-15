# Scope a source reference to declared sections, not a whole guide

```sh
node examples/source-scope.mjs
node examples/source-scope.mjs --json
```

The same two temporary files feed both policies. Only the fixture's
synthetic candidate IDs are ranked. The default comparison cites the
whole guide. The optional comparison starts with separately scoped,
confirmed source refs for named sections and a host-supplied list of
**every** required section for each claim version. A note about the
palette alone cites `palette`; a note combining palette and contrast
cites both. Nothing generates these dependencies from prose or updates
the old refs on read.

| Real fixture observation | Whole-file read | Declared sections |
| --- | --- | --- |
| Change only the credits | All guide notes held | All three guide notes stay eligible |
| Change the contrast but not the palette | All guide notes held | Palette stays eligible, combined note held |
| Duplicate an identical palette block or remove it | All guide notes held | Palette-dependent claims unknown; contrast still eligible |
| No section declaration or missing historical ref | Whole-file refs still match unchanged bytes | Combined note withheld even though the file matches |
| Guide format out of scope or guide missing | Guide notes held | Guide notes held; the independent file stays usable |

**中文读法：** 全文件摘要变了，严格策略暂停引用该文件的记忆。明确只依赖某个
锚点的记忆，可以另查该段实际字节。两个依赖中有一个变化、锚点缺失或重复、依赖
没有申报时，暂缓相应记忆。另一个已核验的独立来源仍可使用。

This is a small fixture format, not a Markdown parser. It accepts the
fixed title plus blank-line-separated `## anchor:lowercase-id` blocks,
exactly one `EN: ` and one `ZH: ` line each. It hashes the exact body
bytes with LF line endings; duplicates are ambiguous even when identical.
The optional route works only for a host that can declare its complete
scope up front. It never upgrades old whole-file refs, infers semantic
equivalence, confirms an action, or treats a portion as proof of the
entire document. Cases compare independently to the saved baseline;
there is no claim about detecting changes between observations, restores,
concurrent writers, global freshness or trust in a document publisher.

The JSON records actual read attempts and how many files returned bytes.
Both policies share those captured buffers. The anchor route adds a
guided parse and separate section hashes; this is work accounting, not
a latency benchmark. No user files, network or model required.

If a declared section itself depends on another section, see the
[explicit dependency comparison](DEPENDENCY-COVERAGE.md).

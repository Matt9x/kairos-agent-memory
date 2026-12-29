# Built-in symbol normalization

`BUILTIN_SYMBOL_NORMALIZATION_VERSION` is `kairos-lexical-v2`. It identifies
the default lexical policy independently of the package and database versions.
The original policy in `d0f44e0` is called v1 here. File and Markdown anchors
and custom `SymbolExtractorPort` implementations keep their own policies.

## What changes

- For JS and TS the scanner preserves significant token boundaries around
  `return`, `throw`, `yield`, labeled `break` and `continue`, selected `async`
  forms and update operators. A line break inside a block comment can affect a
  return value. Ordinary comment edits and blank lines outside these boundaries
  remain insignificant. Contiguous `++` and `--` pairs keep their grouping.
- For Python the scanner uses eight-column tab stops for code indentation.
  Blank lines, tabs, trailing spaces, escapes and `#` characters inside
  multiline strings are data. The boundary scanner and the normalizer share
  the same string state. Direct extraction uses offsets in the original text,
  including CRLF.

For example, the v1 text for both of these functions was identical.
The first returns 1 and the second returns `undefined`.

```js
function quota() { return 1; }
```

```js
function quota() { return
  1; }
```

The digest remains SHA-256 of the exact UTF-8 normalized content.
For slices with the selected restricted JS gaps or repeated signs, or with
multiline Python strings or more than two distinct Python statement indentation
levels, v2 reserves **one leading LF**. The v1 token join and line filter could
never start a symbol with LF. Keeping that byte for both variants prevents an
old split return from silently matching a new inline return, and vice versa.
It adds no search terms. Do not trim normalized text before hashing or storage.
Other lexical fixes such as tab expansion can also change a digest.

## Upgrade and rollback

1. Keep a recoverable pre-upgrade database and matching workspace snapshot.
   Try v2 in a separate copy with a single writer. Do not alternate policy
   versions against a shared database.
2. Run a normal workspace sync before relying on any stored eligibility.
   A read with sync disabled only sees the previous database projection.
   Audit changed sources and stale claims. Sync updates current sources and
   leaves historical claim references intact.
3. Re-read affected code, including dependencies the claim relies on.
   Explicitly confirm, revise or retire each claim. Do not batch-refresh old
   statements solely to obtain current digests.
4. If rollback is needed, restore the matched pre-upgrade snapshot and
   re-evaluate intervening changes. A v1 reader cannot enforce v2 distinctions.
   Restoring an older snapshot also omits later writes, including retirements.

Expect a one-time review cost even for unchanged code such as `return 1`.
In an offline comparison of the 23 TypeScript files under `src/` at
`d0f44e0`, the two policies gave different canonical text for 214 of 403
extracted symbols (157 functions, 52 methods, five classes). The other
189 retained the same text. These are symbol counts in one source tree.
The number of affected claims depends on the anchors each user chose.

## Scope and checks

The scanner does not implement a full parser. It cannot establish behavioral
equivalence, resolve dynamic dependencies, validate syntax or recover missing
v1 evidence. Complex template expressions, JSX, Python f-strings and mixed
indentation can need explicit review. Use a coarser file anchor when a
critical claim depends on code outside the selected symbol.

```sh
npm run build:test
node --test dist-test/tests/symbol-normalization.test.js dist-test/tests/code-provenance-resolvers.test.js dist-test/tests/git-workspace-sync.test.js
```

## Optional same-file suggestions

`suggestSourceDependencies(sourceId, content)` inspects caller-supplied file text
in memory. Supply the original, authorized JS or TS file at the version under
review. Do not pass the normalized contents of a single symbol. The function
does no filesystem access or code execution.

With `function quota(){ return 3; }` and
`function maxRetries(){ return quota(); }` in `src/retry.ts`, asking about
`symbol:src/retry.ts#maxRetries` suggests `symbol:src/retry.ts#quota`.
The caller must still review the helper and decide whether to include it
alongside the original source. Nothing is automatically recorded or confirmed.

| Status | Meaning |
| --- | --- |
| `suggested` | Additional source IDs in direct call order, without duplicates. |
| `none` | A supported expression contains no direct calls. |
| `abstained` | The input or a binding is outside this grammar. No partial list is returned. |

The prototype handles a top-level named function with one return expression,
simple parameters, numeric or boolean values, null, arithmetic, and calls to
other named functions in the same file. It abstains on unsupported expressions
such as indirect calls, properties, callbacks, and unresolved names. A
conservative whole-file name check can abstain on unrelated uses. It cannot
prove binding identity, trace indirect dependencies, or establish that a
claim is true. Even a suggested callee may depend on an untracked global.

An offline pass over 186 extracted function descriptors in the 23 TypeScript
files under `src/` at `d0f44e0` yielded a single suggestion,
`normalizeRepoRelpath` calling `assertSafeRawPath`. The other 185 inputs
were rejected by the shape checks. This measures coverage on one codebase,
not recall against a labeled set of relevant dependencies. Keep the feature
optional and use explicit multi-source review for unsupported code.

```sh
npm run build:test
node --test dist-test/tests/source-suggestions.test.js
```

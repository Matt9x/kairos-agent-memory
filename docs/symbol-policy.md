# Built-in symbol normalization

`BUILTIN_SYMBOL_NORMALIZATION_VERSION` is `kairos-lexical-v3`. It identifies
the default lexical policy independently of the package and database versions.
The original policy in `d0f44e0` is called v1 here. File and Markdown anchors
and custom `SymbolExtractorPort` implementations keep their own policies.

## JS / TS callable boundaries

`BUILTIN_JS_CALLABLE_BOUNDARY_VERSION` is `kairos-js-callable-v8`. This
separately versions which bytes enter the JS / TS normalizer. The rule at
`7c42fd3` had no exported boundary identifier.

### v8 · Keep control statements visible after a declaration

With a line break instead of a semicolon, `const active = true` could absorb
a following `if (active) { var quota = other; }`. The reader now visits
the control statement separately. A conflicting `var` withdraws the
earlier callable. A local `let` or `const` leaves that anchor intact.
This also covers a bare block on the next line after a simple assignment
such as `const active = true`.
Member access such as `obj.` followed on the next line by `if()` remains
part of the initializer.

### v7 · End an initializer after a completed postfix expression

A line ending in `count++` can finish a declaration without a semicolon.
The next field or variable can replace a method recorded by an old claim.
The extractor checks contiguous signs, the preceding target and its line,
including TypeScript non-null assertions. Prefix updates and separate
binary signs can still take their operand on a new line. This remains a
conservative lexer, with no guarantee for arbitrary runtime assignment.

See the [disk upgrade](../research/postfix/README.zh-CN.md). A previously
accepted review can have relied on an incorrect range. Sync a separate,
matched copy before use, inspect withdrawn sources and perform a new
review. Do not trust an unsynchronized old projection.

### v6 · Track additional bindings and semicolon-free fields

A later initialized variable can replace an earlier callable even when
the first declarator has no initializer. The reader checks each binding,
including ordinary destructuring and recognizable block-scoped uses of
`var`. A same-name field can also hide a method even without an initializer.
The reader separates bare fields and private names from following members.
Uncertain or conflicting declarations may be withheld. This lexical rule
cannot model arbitrary control flow, runtime assignments, escapes,
computed names, imported effects or all TypeScript syntax.

The [disk checks](../research/v6-migration/README.zh-CN.md) reproduce
stale results and approvals on the previous reader. Synchronize a separate
copy of existing databases with the new reader before trusting earlier
claims. Recheck the relevant code and the entire source set. A successful
historical review cannot guarantee that the old extractor selected the
right source. Keep a matched backup and avoid switching a live database
between reader versions.

### v5 · Preserve separate declarations beside type parameter defaults

In the short-lived v4 candidate, the comma in a generic initializer such as
`const pick = <T, U = string>(a:T, b?:U) => a;` could suppress both the
initializer and a separate declaration named `U`. The v5 reader skips the
balanced generic head of a directly initialized function or arrow when
checking for additional declarators. Comparisons with a genuine variable
separator are still subject to the duplicate check. Reappearance of the
same source digest can reactivate a missing source on ordinary sync. A
still-confirmed claim can then be eligible again. A claim marked
`needs_review` by `reconcile apply` stays blocked across reappearance
and reopening until it is explicitly reviewed and refreshed. Use the
protected review flow to bind the new observation before approval.

### v4 · Decline partial and conflicting initializers

When a class field initializer continues after an operator, the first line
can be an incomplete expression. For example, changing the second line of
`limit = () => typeof` followed by `value` can change the result. The
scanner now abstains on doubtful edges at an operand boundary, including a
contextual declaration keyword used as an operand. A matched method or
function also loses its anchor on a conflicting initialized variable,
ordinary field or second declaration. Multiple initialized declarators are
not attributed to a single name. This conservative rule does not resolve
dynamic assignment, arbitrary computed property names or aliasing.

Keep an independent copy of the v3 database and matching sources before
upgrade. Run synchronized recall after rebuilding. Missing sources block
delivery; historical references do not change. Review the surrounding
file or class and select unambiguous new anchors before preparing a new
review. Never send an old review ID for that new proposal. Do not downgrade
an in-use database or assume rolling back source code is approval.
Verify rollback separately with the matching snapshots. The fixed v2 to v3
diagnostic script checks its two historical readers, even in newer builds.

Run `node --test dist-test/tests/js-ambiguous-callables.test.js` after
`npm run build:test` to check the current policy on generated examples.

### v3 · Refuse uncertain accessor and variable anchors

Two examples reproduce the previously observed mistakes.

```js
class Draft { get rank() { return 1; } }
const walk = () => 1
paint();
```

The accessor was formerly stored as `Draft.get`. A getter or setter uses
a separate property name. The scanner now withholds that keyword URI,
including a possible name collision in the same class. It does not create
an implicit `Draft.rank` source. An ordinary method such as `get()`,
`set(x)`, a generic method or an arrow field remains usable when the name
is unambiguous.

The variable anchor for `walk` included the next call. The reader now
declines a suspicious top-level continuation with a new term after an
operand, including a separate prefix update. It skips uncertain splits
such as a line break between `as` and `const` or between `typeof` and a
function expression. Ordinary chained calls, bracket access, operators,
balanced argument groups and function bodies can still span lines. This
guard is conservative and does not implement automatic semicolon insertion.
Some valid variables may need a file source. Do not rely on this heuristic
to validate arbitrary JavaScript or TypeScript.

The following is a **previously inspected input regression** against the
v2 reader at `a482d7654a23967a38da74db1f3447101cb8e663`. The three resolver
Git blobs are identical at `5b905eb9baba67490e1890f080deed2c50ea70cc`.
All retained descriptors match v2 exactly. There are no new descriptors
in these inputs. The middle row is a subset of the first.

| Input group | Files | v2 anchors | Unchanged in v3 | Accessor name withheld | Variable span withheld |
| --- | ---: | ---: | ---: | ---: | ---: |
| Screened old files for the 37 original owners | 2,894 | 12,409 | 12,270 | 84 | 55 |
| Old files with an enrolled assertion | 133 | 2,879 | 2,857 | 22 | 0 |
| Verified follow-up files at the enrolled paths | 98 | 2,187 | 2,183 | 4 | 0 |

For each withheld accessor the v2 name disagreed with the property name
in the TypeScript syntax tree. Each affected variable extended beyond the
end of its declaration. In a separate comparison of the 28 TypeScript
files under `src/` at `a482d76`, all 497 descriptors stayed identical.
These are descriptor counts. The original replay scores remain frozen.

After a normal sync an unavailable source blocks dependent claims.
Re-read the evidence, choose a reviewed file or a valid unambiguous
symbol, and perform an explicit review before using a replacement.
Changing the source set requires a new review and an explanation.
A disk SQLite drill seeded two affected claims and one stable neighbor
through the v2 service. The v3 service retained only the neighbor after
sync and after changing the source to an ordinary method and explicit
semicolon. Both old review IDs and both attempts without a review ID were
rejected in protected mode. Explicit review restored both revised claims
across reopen. Returning the source to its old form blocked both again.
The legacy reader on a separate upgraded copy also blocked both revised
claims. The closed pre-upgrade backup remained byte-identical.

The optional final command requires a local Git repository containing the
v2 blobs, a trusted test build and the previously authorized private cache.
It compiles only the three pinned Kairos blobs, checks their emitted bytes
and parses the external inputs without loading them as modules. No data is
downloaded. The two data arguments are the directory containing `old/` and
`next/` and the first release study's `evidence/holdout/` directory.

```sh
npm run build:test
node --test dist-test/tests/js-uncertain-declarations.test.js
node scripts/check-js-declaration-guards.mjs /private/cache /study/evidence/holdout
```

### v2 · Match the complete implementation

Here is an original reproduction of a formerly truncated anchor.

```ts
export function select(input = {}): {} {
  const memo = {};
  return { score: 1 };
}
```

When skipping the object-shaped return type, the old top-level scanner
advanced twice past the next opening brace. It could stop at the initializer
in the second line, so editing the score did not alter its digest. The
new scanner skips balanced generic constraints and parameter groups, then
distinguishes object types from implementation bodies in functions and
methods. It also skips type arguments and mixin arguments on class headers.
A subsequent standalone block is outside a completed function. An unmatched
group, signature without a body or repeated named callable can leave a URI
unresolved. Choose a reviewed file source when a declaration or overload
cannot be identified unambiguously. This remains a lexical approximation.

An offline comparison used the same 28 TypeScript source files from
`7c42fd3c2212ae55397fdfb1916e30d24aeed652` for both readers. Of 495 legacy
anchors, 489 retained their spans, three changed and three overloaded names
became unavailable. Three additional declarations became visible. Against
TypeScript 5.9.3, 197 unique named top-level functions had bodies. The old
reader missed three and truncated three. The revised reader matched all 197
on these inputs. This check covers this project only.

### Upgrade and rollback drill

Back up the closed database and matching tree. Run one reader at a time in
an isolated copy. Sync before relying on a hit, even if the Git revision
is unchanged. A changed slice changes its SHA-256. An unavailable anchor
invalidates the current source. Neither operation updates historical claim
references. Read the complete implementation before a reviewed refresh.
For a protected workflow set `requireReview: true`. Use the new review ID
and the exact reviewed statement and sources. Recheck any intervening edit.

A local drill used two real service builds, a synthetic file and isolated
disk SQLite copies. After changing the score from 1 to 2, the legacy reader
still returned one hit. The corrected reader returned zero on sync. It
rejected both the legacy review ID and a refresh with no ID. After explicit
review and confirmation of score 2, reopening returned one hit, preserving
the prior evidence in review history. Rolling the source back to 1 blocked
the revised claim. A legacy reader on a separate copy of the upgraded store
also blocked that revised claim. Restore the matched old database, source
tree and reader together for rollback. The restored copy returned the
original score 1 claim only. Later reviews and retirements are absent from
an older backup and require reconciliation. An older reader can still miss
future edits beyond the truncated prefix.

### Separate diagnosis of one excluded old input

The historical release evaluation is frozen. After scoring it, we checked
only the old declaration shared by the excluded primary unit
`e7632b067f0ec582374f4e4d` and its caller control
`a5bdf00947da40460db575c9`. The input is the byte-verified
`chrono-node` 2.5.0 distribution, slot 25. The compiler span is lines
168–178. This diagnosis changes no denominator, claim label or acceptance
decision. It provides no new holdout evidence.

| Reader | Lines | End offset minus compiler end, UTF-16 units | Normalized SHA-256 |
| --- | --- | ---: | --- |
| `7c42fd3` | 168–169 | −372 | `8c95dc592c0355fcbfd734764001bb08d390d175a73895eb64a6939329c00181` |
| `kairos-js-callable-v2` | 168–178 | 0 | `7dd56a549990925c139c86d031dbb9bb6fb10ea231fa23dc200f223ef8b6206a` |

Run the synthetic regression in the source checkout. The last optional
command additionally needs a private authorized copy of the old package
slot, including its notice. It checks both input hashes before parsing.
It never imports the upstream module. To reproduce the first row separately,
use a clean `7c42fd3` checkout, compile its own test build, and place the
same diagnostic script under its `scripts/` directory.

```sh
npm run build:test
node --test dist-test/tests/js-callable-boundaries.test.js
node scripts/check-js-callable-boundary.mjs /private/cache/old/25
```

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

Lexical v3 preserves line breaks within TypeScript non-null assertions
followed by an update. In `x!++` followed by a newline and `y`, the update
targets `x`. Moving the newline just before `++` updates `y` instead.
The same distinction applies to `--` and to line breaks in comments.
Both forms had identical v2 text. Affected slices now start with two LFs
to force fresh review on either side of the old ambiguity. Unaffected
JS / TS slices retain their previous normalized bytes.

## Python decorator boundaries

Python anchors now start at the first decorator in the preceding group
at the declaration's indentation. Continuation lines, comments and blank
lines within that group no longer detach a decorator. A change to a multiline
decorator argument can therefore require review of an existing symbol.
The IDE host applies this check in symbol mode. Binding mode still checks
the destinations of explicit arguments.

## Upgrade and rollback

1. Keep a recoverable pre-upgrade database and matching workspace snapshot.
   Try the new reader in a separate copy with a single writer. Do not alternate policy
   versions against a shared database.
2. Run a normal workspace sync before relying on any stored eligibility.
   A read with sync disabled only sees the previous database projection.
   Audit changed sources and stale claims. Sync updates current sources and
   leaves historical claim references intact.
3. Re-read affected code, including dependencies the claim relies on.
   Explicitly confirm, revise or retire each claim. Do not batch-refresh old
   statements solely to obtain current digests.
4. If rollback is needed, restore the matched pre-upgrade snapshot and
   re-evaluate intervening changes. Older readers can miss these distinctions.
   Restoring an older snapshot also omits later writes, including retirements.

Upgrading from v1 can require a one-time review even for unchanged code such as `return 1`.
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

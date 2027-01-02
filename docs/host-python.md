# Python call evidence for the local host

The host can check a previously recorded **call shape** against the current declaration without giving the parser application authority. It sends an approved source snapshot by value. The inspector opens no project file, imports no application module, evaluates no examples, and runs no decorators or default expressions. It uses the Python standard library.

Run on Python 3.10 or newer, with a parser that supports the syntax of the target project. Use an absolute path to the trusted interpreter. For example, the following commands each read a single UTF-8 JSON object from standard input and return a single line of JSON.

```sh
python -I -B -S -X utf8 host-assets/inspect_call.py
```

To capture a plan, use an input such as

```json
{"text":"def batch(values, limit=2): return values[:limit]","symbol":"batch","example":"api(items, limit=count)"}
```

Save the returned plan and fingerprints alongside the verified claim in a trusted local store. A subsequent read can use only the plan and current text.

```json
{"text":"def batch(values, *, cap=3): return values[:cap]","symbol":"batch","plan":{"positional":1,"keywords":["limit"]}}
```

Here `projection` becomes JSON null, and the replacement evidence is the fresh declaration `api(values, *, cap=...)`. The caller must withhold the previous example. The inspector never translates a stale keyword, approves a replacement, or changes a claim. For a signature-only read, omit both `example` and `plan`.

For a resident child process, append `--stdio` to the command. Each UTF-8 JSON line is a separate request. Each response is flushed before the next request. EOF ends the process. Parsing, symbol selection, defaults and binding are recomputed for every request. The one-shot mode reads the whole input through EOF. Do not log inputs or forward the internal plan or hashes as user-facing evidence.

## Protocol

| Field | Meaning |
|---|---|
| `text` | Current source text supplied by the host. The host owns path checks, workspace trust, buffer state and freshness. |
| `symbol` | One direct module function or `Class.method`. An instance or class method uses a bound receiver, so its first `self` or `cls` parameter is hidden. Static methods retain all parameters. |
| `example` | A single call to `api`, the direct symbol name, or the class name for `__init__`. Each actual argument is a distinct local variable. Attribute expressions, unpacking, constants, comments and nested expressions are rejected. |
| `plan` | Mutually exclusive with `example`. Only `positional` (nonnegative integer) and `keywords` (unique parameter names) are accepted. No local variable names, values or code are stored here. |
| `signature` | Current bound declaration with an `api` placeholder. The display retains ordering, `/`, `*`, optionality and variadic names. Default values and annotations are omitted. |
| `projection` | An opaque `py-call-v1-` fingerprint of the symbol, receiver kind, async mode, targets of explicit positional inputs, any variadic positional slots, and sorted keyword names. It is null if no call was specified or that call cannot be bound conservatively. |
| `defaultsId` | SHA-256 of the syntax trees of omitted defaults, including their parameter names, in canonical name order. Compare only with the same call plan and compatible parser version. If the plan fails, the fingerprint covers all defaults and should not be used to diagnose an individual change. |
| `flags` | Static cues among `async`, `decorated`, `deprecated`, `deprecation-guarded`, and `variadic-keywords`. No warning text or old/default value is returned. |

A successful observation has `ok: true` plus `signature`, `projection`, `defaultsId` and `flags`. It includes `plan` only if a plan or example was provided. Rejection returns only `ok: false` and a fixed `code`: `INVALID_REQUEST`, `INVALID_SYMBOL`, `INVALID_SOURCE`, `INVALID_EXAMPLE`, `INVALID_PLAN`, `LIMIT_EXCEEDED`, `SYMBOL_NOT_FOUND`, `AMBIGUOUS_SYMBOL` or `UNSUPPORTED_SYMBOL`. Use the JSON status even when the worker exits normally. Missing responses, timeout, process exit and malformed outputs require abstention.

Maximum sizes are 8 MiB per JSON request (including the line delimiter in resident mode), 2 MiB for decoded source encoded as UTF-8, 2,048 bytes for the ASCII example, 256 formal or actual slots, 128 ASCII characters per identifier, and 4,096 characters for the displayed signature. A plan cannot exceed the example's keyword budget. Hosts should also enforce their own input limits and child timeout.

## What the result can establish

A matching non-null projection means that a fixed example still maps to the same explicitly supplied destinations under the supported syntax. This can survive a changed implementation or the addition of an unrelated optional parameter. A newly required omitted input, a missing keyword or a positional-only restriction can invalidate the plan. A renamed positional parameter can trigger review even when the call would still run. An unknown keyword cannot be justified by `**kwargs` alone.

The parser rejects ambiguous direct declarations, overloads, properties and unsupported receivers. It checks same-scope exception aliases, pattern captures and assignment expressions in declaration headers. Names local to nested function bodies or comprehension iteration targets do not replace the outer declaration. It cannot resolve runtime imports, aliases, rebinding via metaprogramming, an arbitrary decorator, or code generated at runtime. A successful AST parse is not a complete compiler, type checker or runtime test. The bound symbol must belong to the authorized file. Neither a fingerprint nor an example establishes path, access, user identity or approval. The host must still check the current scope, version, visibility and deletion status and prevent stale asynchronous responses from being displayed.

The omitted-default fingerprint can detect a changed literal or expression. An unchanged expression can still resolve to a different object. A direct warning call or deprecation decorator supplies a cue. A guarded warning might not run on this invocation. A changed return expression can leave both fingerprints intact. Keep those observations separate from behavioral compatibility and recommendations to use an interface. See [the static scope audit](../research/utility/scope.zh-CN.md).

## Reproduce

```sh
python -I -B -S tests/host/test_call_evidence.py
python -I -B -S tests/host/test_call_evidence.py --cache CACHE
```

The first command uses synthetic input only. The optional second command checks the SHA-256-pinned [public cohort](../research/utility/data/tasks.json) and its license inputs before parsing each upstream text. CACHE is a prepopulated local folder in the [utility study format](../research/utility/README.zh-CN.md). No network access is performed. This replay compares the old and new declaration using the exact old plan, and independently checks that the fixture's new reference can be bound. Across 87 tasks it blocks 23 known migrations, retains 63 compatible examples and conservatively asks for one more check on a renamed positional slot. These are replay checks on previously selected declarations. They do not measure IDE adoption or task utility.

## Local host protocol v1

Build with `npm run build`. Start the persistent child using absolute paths to a trusted installation, a single worktree, a dedicated SQLite database outside the project, and an installed Python interpreter. Close standard input to stop. Keep filesystem writes to a single cooperating host for each database.

```text
node /opt/kairos/dist/host/bin.js --repo /work/example --db /local/ide/example.db --python /usr/bin/python3
```

The host reads one JSON object per line with an `id`, a method and an optional `params` object. A successful response has the same ID, `ok: true` and a result. A rejected request returns a short error code. A missing or ineligible example is an ordinary decision, so check the status even after a successful request. Example requests for a hypothetical saved `policy.py` follow.

```jsonl
{"id":1,"method":"status"}
{"id":2,"method":"remember","params":{"key":"batch","sourceId":"symbol:policy.py#batch","example":"api(items, limit=count)"}}
{"id":3,"method":"deliver","params":{"key":"batch","intent":"repeat"}}
{"id":4,"method":"deliver","params":{"key":"batch","intent":"adapt"}}
{"id":5,"method":"current","params":{"sourceId":"symbol:policy.py#batch"}}
{"id":6,"method":"checkCall","params":{"sourceId":"symbol:policy.py#batch","example":"api(items, cap=count)"}}
{"id":7,"method":"retire","params":{"key":"batch"}}
```

- `remember` requires a new or explicitly retired key. Default binding mode checks the saved explicit input destinations. Optional `mode: "symbol"` also checks the normalized symbol. The write covers the claim, its source and the plan under one SQLite transaction.
- `deliver` may record invalidation when the registered evidence has drifted. Only `eligible` permits an example. With `repeat`, the host can omit the current signature for a matching example. With `adapt` it adds the current declaration. Changes in omitted defaults and direct deprecation cues also trigger supplementation. A `changed` reply contains a fresh declaration only. Treat `unavailable`, `retired`, `not_found`, an error or an interrupted connection as an absence of usable evidence. Never fall back to a cached success.
- `guardCurrent` takes the same source ID as `current` and adds the digest of the observed source as `revision`. The optional VS Code guard compares this revision, the local selection, file identity and evidence before allowing a proposal. It does not look up a claim through this method or infer intent from variable names. An invalidated prior never supplies the reference map for a new edit.
- `current` describes the current declaration independently of a saved example. `checkCall` checks a candidate and returns a `binds` boolean without registering it. Both rely on current disk bytes. Re-read the editor state and verify authorization after any asynchronous call.
- `retire` ends delivery for that record. It does not securely erase prior database contents. Do not store sensitive examples.

Run `npm run test:host` to exercise fresh processes, fault injection, same-size source edits, scope isolation, checks before writing a candidate and explicit retirement.

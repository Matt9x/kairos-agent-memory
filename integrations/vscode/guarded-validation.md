# Guarded handoff 0.2.3 · local package checks

This record covers the optional extension API and developer commands. The tests use a synthetic VS Code surface with the packaged CommonJS entry point, a real local stdio host, SQLite, and isolated Python AST checks. They do not launch an IDE or a model. They do not establish user adoption or task utility.

The base checkout was 637881ff7041447e86032259b122f1fdcb87ffce. The frozen Python inspector and its packaged copy both had SHA-256 `be1c99ec241283e8425b1c1e8641ebdbe31d130dc473862fe8f74b41736ac2b1`.

| Local run | Outcome |
|---|---|
| Original 0.2.2, run 04 | All six new tests failed. The old context could expose a prior before receiving task variables, and the opt-in APIs did not exist. |
| First implementation, run 05 | Three passed. The test UI lacked CodeLens, and the ordinary registration assertion raced the existing focus notification. |
| Same package, run 06 | Six passed after adding the missing UI type and waiting for the ordinary notification. |
| Expanded suite, run 07 | Seven passed, four failed. Stale lenses, explicit intent, and the developer commands required work. |
| Commands, runs 08–09 | Nine passed. Two command tests failed because the fixture omitted the editor file name. Both passed on the same package after correcting the fixture. |
| Scope checks, run 10 | One passed and three failed. The tests identified a mismatched seed selection, a moved selection after refusal, and an earlier context surviving an invalid task. |
| Scope fixes and final package, runs 11–12 | All 15 passed on each package. |
| Existing tests, runs 13–17 | 13 assistant tests, 7 selection tests and 12 call-evidence tests passed. The host suite passed 20 and skipped one unavailable hard-link check. The scoped hard-link rerun also skipped in the sandbox, then passed separately with an isolated temporary fixture. |

The final package and a second build produced the same SHA-256 `3692aaed7418adefb3458297790cc2054d3e5ef2ab24f4dda410a1115f222408`. Intermediate packages and logs stay local under the ignored reports directory. The package writer checks its member list and payload bytes.

## Recheck from the project root

Use the existing local dependencies, Node 22.16+ or 24+, and Python 3.10+. The guarded suite packages into a new temporary directory unless KAIROS_GUARDED_PACKAGE specifies the directory containing an already staged extension.

~~~sh
npm run build
node --test integrations/vscode/guarded.test.cjs
npm run test:ide
npm run test:host
python -I -B -S integrations/vscode/package.py --out reports/guarded-rebuild
~~~

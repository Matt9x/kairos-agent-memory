# 0.2.4 local checks for selection ownership and workspace grants

These checks used the extension code on top of 6fa736786c5cd24e6cf1a1275f95966dcb01f3f9. They cover the guarded registration and controller APIs with a synthetic VS Code UI, the packaged local host, SQLite, and the isolated Python inspector. No desktop application or model was launched. Rebuild and recheck after integration with other runtime changes.

## Reproduction and reruns

| Local run | Result |
|---|---|
| 03 | The unchanged 0.2.3 package reproduced SHA-256 3692aaed7418adefb3458297790cc2054d3e5ef2ab24f4dda410a1115f222408. |
| 04 | On that package, 12 of 15 new cases failed. An unrelated marker could authorize an annotated call site. Two controllers sharing storage retained stale authority after retirement, disable, or re-enrollment, and a stale writer could act on a replacement. |
| 05 | Three additional cases failed on 0.2.3, covering a residual lock, the missing owner proof in a legacy registration, and simultaneous registration. |
| 06–07 | The first revision passed 33 packaged cases plus four new checks of revocation during awaits, a corrupt registry, a changed lease, and ordinary or pending authorization. |
| 08–09 | Eight interpreter-boundary tests and thirteen existing assistant tests passed. Assistant transport was simulated. |
| 10 | The root-switch check reached the underlying host and failed there. The extension now rejects the mismatch before starting that host. |
| 11 | Before the default changed, an omitted intent still yielded an eligible prior. The replacement check requires current evidence on omission. |
| 12–13 | The candidate passed all 39 packaged cases. Two builds were byte-identical with SHA-256 62746377568bb16dd77ac6972503967b3f1fcf81ceba79f2069aaa32b4523d78. This digest identifies only these local test builds. |

The shared-storage checks instantiate two controllers with separate UI objects, one fixture directory and one real database. They exercise cooperating writers and deliberately constructed interruption states. They do not emulate a power failure or guarantee atomicity across arbitrary external programs.

## Recheck

After building the project, run the following from its root. The package test uses a new temporary directory unless KAIROS_GUARDED_PACKAGE identifies the directory containing a staged extension.

~~~sh
node --test integrations/vscode/guarded.test.cjs
node --test integrations/vscode/assistant.test.cjs
python -I -B -S integrations/vscode/test_selection.py
~~~

Local failure and rerun logs were retained under integrations/vscode/reports/owner-024 outside the package. No previous study or registration was migrated. A controlled test supplied a legacy-shaped registration and verified its bytes remained unchanged.

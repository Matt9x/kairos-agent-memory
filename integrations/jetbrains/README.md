# Kairos Call Evidence for PyCharm

Local, opt-in preview for **PyCharm 2025.2 (build 252)**. An editor header shows a registered Python call example and current declaration when its explicit argument binding still checks out. When the binding changes, the old example is withheld and the header shows the current signature. If the current declaration is missing or ambiguous, it shows an unavailable message with no example.

This integration has no model, HTTP client or automatic edit action. It shows evidence to the developer. The optional evaluation bridge is test-only and never included in the installable plugin ZIP.

## Build

Use an installed PyCharm 252 distribution with its bundled JBR 21 compiler, a supported Node runtime with SQLite FTS5, Python 3.10+ and Git. From the source checkout, build the local host and the plugin.

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run build
python -B integrations/jetbrains/build.py --ide "D:\Apps\PyCharm 2025.2.4" --out tmp/kairos-call-evidence.zip
```

Use a new output filename. The build script does not download dependencies. The plugin ZIP contains the Kairos Java classes and plugin descriptor only. Keep the complete trusted host checkout, including `dist` and `host-assets`, outside the worktrees to be analyzed. Do not set the host path to code from the project being inspected.

## Enable for a worktree

1. In the PyCharm plugin settings, choose **Install Plugin from Disk** and select the plugin ZIP. Restart when prompted. The plugin starts with **no opted-in roots**.
2. Make a private database directory outside your worktrees. In the [IDE configuration directory](https://www.jetbrains.com/help/pycharm/directories-used-by-the-ide-to-store-settings-caches-plugins-and-logs.html) create a local file named `kairos-host.json`. Substitute actual absolute paths to trusted tools, the built Kairos host and the exact worktree roots. Do not put this file in a project or share it.
3. Open a trusted project explicitly listed in `worktrees`. Open a Python file or use **Tools → Kairos Call Evidence → Check Current Call**. An optional first line such as `# kairos: quota` takes precedence. Without a marker, select a complete simple call such as `quota(items, limit=amount)` in either direction to use `quota` as its key. Otherwise place the caret on a simple call identifier or the method name in `object.method(...)`. Keys are ASCII identifiers, up to 96 characters, and never grant file access or command execution by themselves.

```json
{
  "enabled": true,
  "worktrees": ["D:/projects/sample"],
  "node": "C:/Program Files/nodejs/node.exe",
  "python": "D:/tools/python/python.exe",
  "host": "D:/tools/kairos/dist/host/bin.js",
  "storeDirectory": "D:/local-data/kairos",
  "intent": "adapt"
}
```

The configuration is a user-controlled launcher for code. The host script, Node and Python must be regular files resolving outside the worktree. Neither a workspace file nor a saved claim can choose them. Directory ownership, executable authenticity and the integrity of the installed IDE remain the user's responsibility.

## Use an example

In a saved `policy.py` place a simple declaration such as `def quota(items, limit):` with a valid function body. In a different saved file use the following example.

```python
# kairos: quota
def adapt(api, items, amount):
    return api(items, limit=amount)
```

Select the call expression `api(items, limit=amount)` and use **Remember Selected Call**. The marker in this example chooses the key `quota`. Supply the precise evidence location `symbol:policy.py#quota` at the prompt. This is an explicit local write. The host accepts variable-only examples and validates the current declaration. An existing key cannot be overwritten silently. If you change the selection or edit the document while the dialog is open, start again with the intended selection.

Now change the keyword in the declaration from `limit` to `capacity`, save and return to the adapter. The header should show `api(items, capacity)` while withholding the old example. Re-read the source before editing. Use **Retire Current Example** to retire an obsolete entry. Register a replacement only after checking it against the current declaration.

- `adapt` supplies the checked example and current signature together. `repeat` lets the host omit the signature for a matching example where no additional review is called for.
- Any unsaved file in the worktree conservatively hides delivery. Save first. The listener debounces events, checks the active editor again on reply and leaves existing IDE search headers alone. Use **Check Current Call** after a conflicting header closes or an external edit has not yet reached the IDE's virtual filesystem.
- A checked example attests only to the declared binding. Review changed defaults and potential deprecation warnings. No promise of preserved return behavior, concurrency safety, identity authentication or continued recommendation is made.
- To disable, set `enabled` to false or remove the profile file, then close the project. Each physical worktree uses a separate database in the configured directory. Disabling, hiding and retiring are distinct from securely erasing the database or its backups.

## Reproduce the platform checks on Windows

The test runner uses the installed PyCharm **IntelliJ Platform test framework**. It isolates configuration, plugins, test preferences and logs inside a newly created run directory. The two application processes in a pair reopen the same physical test projects and database. The plugin is loaded through its packaged descriptor. The driver does not install it in the normal IDE profile, invoke the desktop first-run wizard, accept a license, use a logged-in product, or access the developer's existing projects.

The test-only `junit-platform-console-standalone-1.11.4.jar` is available from [Maven Central](https://repo.maven.apache.org/maven2/org/junit/platform/junit-platform-console-standalone/1.11.4/). Supply a trusted local copy with SHA-256 `b016ef6b1c3454d6d7c2c88ce081dabf289699686af6622d6e4e2e1b54b4a2fc`. Follow [JetBrains' plugin testing guidance](https://plugins.jetbrains.com/docs/intellij/testing-plugins.html) for the distinction between platform and GUI tests. Run the two synthetic suites separately.

```powershell
$opts = @("--ide","D:\Apps\PyCharm 2025.2.4","--junit","D:\test-libs\junit-platform-console-standalone-1.11.4.jar","--host","dist/host/bin.js")
python -B integrations/jetbrains/test_platform.py @opts --work tmp/jb-guards
python -B integrations/jetbrains/test_exchange.py @opts --work tmp/jb-exchange
```

The built-in scenario exercises a real `ApplicationImpl`, `ProjectImpl`, local VFS file and selected `EditorImpl`. The first application selects a synthetic call and invokes the registered remember action. The second receives evidence automatically on open, with no explicit delivery command. Additional checks use unsaved source and adapter edits, re-delivery after save, rapid caret changes, a missing target after rename and explicit retirement. The synthetic checks also exercise leftward and rightward call selections without markers, clear and restore an exact selection, and change the selection or document inside the confirmation dialog. The isolated exchange smoke test checks one valid document save plus abstention, malformed output, wrong response identity and a source edit while awaiting a response. These are scripted controls, not measured model performance.

The frozen public cases are optional. Prepare the files with the parent study's versioned fixture builder. Use a new run directory on every invocation.

```powershell
python -B integrations/jetbrains/test_platform.py @opts --work tmp/jb-study --fixtures PATH_TO_TASKS --manifest research/ide/cases.json
```

`summary.json` is a redacted delivery report with status, example visibility, signature availability and elapsed milliseconds per case. Each time starts before opening the adapter and ends when a header is observed. It includes the scheduled debounce and first local child startup. Delivery time excludes time spent by the external worker. The statuses alone cannot establish task success. Keep `observed*.json`, `input*.json`, all projects, logs and databases private. A fresh developer must verify applicable licenses before sharing upstream content.

### Optional test-only worker exchange

An operator may supply `--bridge-dir` pointing to a separately created, initially empty private local folder. Set up the external worker explicitly. Only public task cases with valid evidence use this channel. The JAR installed in the IDE has no exchange logic. The driver reads a real header in JVM 2, writes `KEY.request.json` via an atomic rename and accepts one matching `KEY.response.json` within 180 seconds. The request contains `key`, `task`, `status`, `sourceId`, `signature` and, for a checked hit only, `example`. Responses are either `{"key":"KEY","code":"api(items, capacity=amount)"}` or `{"key":"KEY","abstain":true}`. Use UTF-8 without a BOM and publish by atomic rename in that directory.

Only a syntactically restricted one-line call with variable arguments may replace the unique `return ...` placeholder inside a disposable adapter. The driver rechecks the displayed header, original adapter and policy, uses a write command and the IDE save API, then verifies disk bytes. It never runs a submission. Score changed files against independent hidden checks. Treat timeout, rejection, source conflict, save failure, abstention, and successful save as distinct outcomes.

### Evidence boundary

These checks run headless on the actual PyCharm distribution, with enabled test-project trust behavior. They do not prove a human saw the panel, the full interactive UI accepts the package on other builds, or another installed assistant adopts the result. The application tests use an isolated template profile and a test-specific in-memory Java Preferences provider. Neither is shipped in the plugin.

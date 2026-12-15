# Can a local index refresh less than a full rebuild?

Run from the repository root with Node.js 22+ and no install or network:

```sh
node examples/index-refresh.mjs
node examples/index-refresh.mjs --json
node --test tests/index-refresh.test.mjs tests/file-replay.test.mjs
```

The [example](index-refresh.mjs) writes three generated files to a private
temporary directory and removes it afterwards. It changes the port to 8080,
deletes the formatting guide, then restores it with Biome instead of
Prettier. The unaffected test note remains available.

| Step | Files read | Notes indexed / full build | Hits for `project` |
| --- | ---: | ---: | --- |
| Import | 3 | 3 / 3 | port, style, tests |
| Edit port | 3 | 1 / 3 | style, tests |
| Remove style | 2 | 1 / 3 | tests |
| Restore style | 3 | 1 / 3 | tests |
| Rebind both | 3 | 2 / 3 | tests |
| Confirm port | 3 | 0 / 3 | port, tests |
| Confirm style | 3 | 0 / 3 | port, style, tests |

The seven reads indexed **8 claim documents versus 21**, including the
initial build. The [scanner](project-files.mjs) still read and hashed all
20 present file instances, once per step for both arms together. These are
counts of documents passed through the core index builder, not a speedup.
Both arms also scan the claims and use the same live source checks.

Each step compares the actual index maps and the full `searchMemory` results
for five queries: `project`, `port 3000`, `port 8080`, `prettier`, and `biome`.
The JSON shows each arm's parsed IDs, returned IDs, file hashes, versions,
claim states and scripted commands. A removed source leaves a historical
claim, so its index entry is recomputed; the live check blocks it.

## When to fall back

- Compare the host's reported changes with **complete successful observations**
  of all three names, including absent files. In `droppedEvent` the deletion
  hint is missing. The host rebuilds all three notes from the same complete
  snapshot. That extra control is outside the table.
- If a listed file cannot be read, there is no trustworthy current snapshot.
  The replay fails rather than treating this as a deletion or serving cached
  results. Rebuilding cannot repair unknown source data.
- Even complete **file** notifications miss edits to **claims**. After the
  restore, both claims are rebound without file changes. Keeping the
  pre-rebind index (`fileHintsOnly`) would still return just `tests` after
  both confirmations. Refresh the changed claim statements, versions,
  digests or source links too.
- Indexing a refreshed statement does not confirm it. Only the explicit
  fixture confirmations make `port 8080` and `biome` available. No further
  indexing is needed for those status-only transitions.

This in-memory cache assumes valid snapshots, unique IDs, one writer, a
fixed scope and a known list of filenames. It compares complete observations;
it is not a durable watcher. Changes reversed between scans are invisible.
Do not use a partial listing or an unverified external event stream as a
complete source view.

Reference: `synthetic-file-index/v1`, Node.js 24.24.0 on Linux. SHA-256 of
UTF-8 `--json` output including the final LF:

```text
ed68cb376fc49932198a9a56d4aa5398194ddf69f7bb23de2a89447fec328006
```

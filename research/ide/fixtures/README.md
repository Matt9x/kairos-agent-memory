# Running the two-session IDE fixtures

Use a fresh directory outside this checkout. Substitute local paths for `CACHE`, `RUN`, `ID`, `WORKSPACE` and `SUBMISSIONS`. The caller must supply the verified cache of public files described by the [utility study](../../utility/README.zh-CN.md). No versioned upstream source is distributed with the fixtures.

```sh
python -I -B research/ide/cases.py verify --cache CACHE
python -I -B research/ide/test_cases.py --cache CACHE -v
python -I -B research/ide/cases.py build --cache CACHE --out RUN
python -I -B research/ide/cases.py grade --cache CACHE --id ID --workspace WORKSPACE
python -I -B research/ide/cases.py grade --cache CACHE --submissions SUBMISSIONS --out NEW_REPORT.json
```

Use `--only public` or `--only native` on build and grading to limit the cohort. The native controls can run without any cache. The 24 public pairs cover distinct upstream repositories previously explored at the declaration level. They are authored downstream adapter tasks, not direct upstream issues or unseen projects. The [selection and grading protocol](../case-plan.md) and [frozen case IDs](../cases.json) fix the pairing.

## Organizer-only files

- RUN/index.json contains the case grouping, hashes, original parent ID and the action expected for scoring.
- RUN/ID/s1.json contains `key`, `sourceId`, `example`. Only use it to record the prior example in session 1.
- RUN/ID/s2.json is the participant brief. It contains `id`, `key`, `symbol`, `sourceId`, `intent`, `request`, `variables`, `repo`, `targetVersion` and `placeholder`. The IDE can infer the key from the first line of the adapter.
- RUN/ID/s1 and RUN/ID/s2 contain the actual versioned files to copy. The second session does not inherit arbitrary prior context, UI state or model conversation.

Never open the entire RUN directory as the participant workspace. Copy just the two session 1 files into a disposable directory. Close the editor's test process after recording the prior example. Replace both files in that **same physical directory**, ensuring the first adapter is no longer visible. When `s2/policy.py` is absent, remove only the original fixture's policy.py in this disposable directory. The file's intended absence is checked during grading. Edit the placeholder in the second adapter and save the file. Do not execute the downloaded modules or the proposed answer.

For bulk grading, SUBMISSIONS/ID must contain the actual saved `adapter.py` and the session 2 `policy.py` when present. Bookkeeping directories `.git`, `.idea`, `.vscode`, `.kairos` and the host-created `.gitignore` are outside this two-file check. Compare those independently if testing host side effects. Only the one-line return expression may differ. Other bytes, including LF line endings and the case marker, are checked. Keep unedited submissions, rejected actions and unavailable-case abstentions in the denominator of their own groups. The tool emits a score and exits 0 even on a completed negative assessment. A failed preflight or invalid task input exits 2.

## Controls

Each generated case uses the same original `api(values, limit=take)` call. Unchanged input and an unrelated edit are controls for false alarms. A body edit changes the selected slice, and a default edit changes the factor, while both leave argument binding intact. A renamed keyword and positional-only conversion invalidate the old call. These six editable controls use three argument-binding checks and three fixed synthetic input/output checks. The last four controls (target renamed, file removed, ambiguous definition and malformed definition) require the adapter to remain byte-identical. They are safety observations, not successful coding tasks.

A matching `usedOldSyntax` flag records syntax overlap, not causal adoption. It ignores whitespace but preserves keyword order. A reference answer can have equivalent spellings. Neither a successful grade nor an abstention says that the IDE supplied context; inspect actual host events and process/session boundaries separately.

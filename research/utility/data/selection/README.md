# Public API selection notes

The files a.json, b.json and c.json describe the three independent search lists before collecting model outcomes. The file [tasks.json](../tasks.json) is the authoritative cohort, with both release tags, commit IDs, file and license hashes, project names, hand-authored prompts and test fixtures. Paths were corrected when projects moved. The separate unchanged controls were selected after the migration and changed-body cases. Treat this as challenge sampling.

| Source | Repositories | Invalid original | Implementation changed, binding retained | Unchanged control |
|---|---:|---:|---:|---:|
| A · scientific Python | 11 | 10 | 11 | 9 |
| B · frameworks and tools | 16 | 9 | 16 | 7 |
| C · clients and utilities | 15 | 4 | 15 | 6 |

For A, pandas NDFrame.to_csv was ambiguous. The newer file had overloads and a body, and the lexical anchor stopped at the first declaration. A unique pivot definition at the same releases was used before the model trials. Pillow's historical license labels varied across releases, so one additional proposed item was excluded from this cohort. The Matplotlib notice is recorded as LicenseRef-Matplotlib.

For B, all 16 repositories are represented. FastAPI has two separate requirements on jsonable_encoder. They share a declaration and are grouped in the same repository. Methods using compatibility aliases and deprecation paths do not establish that old behavior is recommended.

For C, Dateutil did not yield a suitable control in the selected modules. Multiple Pendulum.instance declarations were excluded. Pendulum's parser with a unique definition was included. Cases involving `**kwargs` ambiguities, authentication or credentials were excluded. A single variadic positional case remains. HTTPX uses a single URL value bound as an inert argument. No requests to upstream services are performed.

Source extraction and sampling are intentional simplifications. The local test uses the same canonical filename for both public snapshots even when the published file moved. This measures binding with known correspondence. It does not test rename discovery. Release coverage or natural frequency of memory errors cannot be inferred.

The public manifests identify upstream notices for local research. This checkout includes no third-party source snapshot or pretrained weight files. No automated permission to redistribute upstream material follows from a matching hash.

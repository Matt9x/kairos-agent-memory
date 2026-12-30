// node run.mjs [directory-containing-old-and-next] [local-kairos-repository]
// No network, npm, remote Git or execution of any package under test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { here } from './locked.mjs';
import { inspect } from './boundaries.mjs';
import { classify } from './classification.mjs';
import { residual } from './residual.mjs';
import { decideAll } from './decisions.mjs';

const [cache, repo, extra] = process.argv.slice(2);
assert.equal(extra, undefined, 'Expected only the release cache root and the local Kairos repository');
await inspect(cache, repo);
await classify(cache, repo);
await residual(cache, repo);
await decideAll(cache, repo);
execFileSync(process.platform === 'win32' ? 'python' : 'python3',
  ['-I', '-B', '-S', resolve(here, 'summarize.py')], { windowsHide: true, cwd: here, stdio: 'inherit' });

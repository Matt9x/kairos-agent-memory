// Discover source tests, never stale emitted JS or the process-failure fixtures.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const tests = readdirSync(new URL('../tests/', import.meta.url), { withFileTypes: true })
  .filter(entry => entry.isFile() && /\.(?:test|smoke)\.ts$/.test(entry.name))
  .map(entry => 'dist-test/tests/' + entry.name.replace(/\.ts$/, '.js'))
  .sort();
if (!tests.length) throw new Error('No TypeScript tests found');
const child = spawnSync(process.execPath, [
  '--disable-warning=ExperimentalWarning', '--test', '--test-concurrency=4', ...tests,
], { cwd: root, stdio: 'inherit', windowsHide: true });
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;

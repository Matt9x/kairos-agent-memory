import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { walkthrough } from './project-memory.mjs';

if (process.argv.length !== 2) {
  console.error('Usage: node examples/external-caller.mjs');
  process.exitCode = 1;
} else {
  const dir = mkdtempSync(join(tmpdir(), 'Kairos 接入 '));
  try {
    const snapshot = walkthrough().next().value[1];
    snapshot.sources.find(s => s.id === 'service-guide').validUntil = '2026-09-15T00:00:01.000Z';
    const save = (name, text) => writeFileSync(join(dir, name), text, { flag: 'wx', mode: 0o600 });
    save('示例 项目.json', JSON.stringify(snapshot) + '\n');
    copyFileSync(new URL('./context-client.mjs', import.meta.url), join(dir, 'client.mjs'));

    // Native ESM imports from this checkout, independent of the working
    // directory. Only these fixed file URLs cross into the temporary app.
    const url = path => JSON.stringify(new URL(path, import.meta.url).href);
    save('app.mjs', [
      'import { recallRanked } from ' + url('./ranked-recall.mjs') + ';',
      'import { clockOrder } from ' + url('./handoff-clock.mjs') + ';',
      "import { run } from './client.mjs';",
      'console.log(JSON.stringify(run({ recallRanked, clockOrder }), null, 2));',
    ].join('\n'));
    const output = execFileSync(process.execPath, ['app.mjs'], { cwd: dir, timeout: 10000 });
    process.stdout.write(output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

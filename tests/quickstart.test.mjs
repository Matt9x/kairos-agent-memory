import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMemoryCommand } from '../src/features/memory/memoryCore.mjs';
import { rankedIds, recall, scope, walkthrough } from '../examples/project-memory.mjs';

test('a changed source blocks only its own claim before reconciliation', () => {
  const [[, initial], [, changed], [, review], [, refreshed], [, confirmed]] = walkthrough();
  const before = ['Use port 3000.', 'Test with Vitest.'];
  const unaffected = ['Test with Vitest.'];
  assert.deepEqual(recall(initial, rankedIds, scope), before);
  assert.equal(changed.claims[0].status, 'confirmed');
  assert.equal(changed.claims[0].sources[0].sourceVersion, 'v1');
  assert.equal(changed.sources[0].sourceVersion, 'v2');
  assert.deepEqual(recall(changed, rankedIds, scope), unaffected);

  assert.equal(review.claims[0].status, 'needs_review');
  assert.deepEqual(review.claims[0].sources, initial.claims[0].sources);
  assert.deepEqual(recall(review, rankedIds, scope), unaffected);
  assert.throws(() => applyMemoryCommand(review, {
    ...scope, claimId: 'port', kind: 'confirm',
  }), /refresh evidence/i);

  assert.equal(refreshed.claims[0].status, 'needs_review');
  assert.equal(refreshed.claims[0].sources[0].sourceVersion, 'v2');
  assert.deepEqual(recall(refreshed, rankedIds, scope), unaffected);
  assert.deepEqual(recall(confirmed, rankedIds, scope), ['Use port 8080.', ...unaffected]);
});

test('the integration helper preserves caller order and filters unknown, duplicate and stale IDs', () => {
  const [[, initial], [, changed]] = walkthrough();
  const ids = ['tests', 'missing', 'port', 'tests'];
  assert.deepEqual(recall(initial, ids, scope), ['Test with Vitest.', 'Use port 3000.']);
  assert.deepEqual(recall(changed, ids, scope), ['Test with Vitest.']);
  assert.throws(() => recall(initial, ids, { ...scope, relationshipId: 'unknown' }), /scope/);
});

const root = new URL('../', import.meta.url);
const readme = readFileSync(new URL('README.md', root), 'utf8');
const intro = readme.split('\n### Read the five steps')[0];
const run = (script, cwd = root) => execFileSync(process.execPath, [script], {
  cwd, encoding: 'utf8',
}).trimEnd();

test('the README matches the working CLI and the integration helper', () => {
  assert.match(intro, /^node examples\/quickstart\.mjs$/m);
  assert.ok(intro.includes('`node --test tests/quickstart.test.mjs`'));
  const output = run('examples/quickstart.mjs');
  assert.equal(output.split('\n').length, 5);
  assert.ok(readme.includes(output), 'Refresh the quickstart transcript after changing the CLI');
  assert.ok(readme.includes(recall.toString()), 'Refresh the integration snippet after changing recall()');
});

test('the README shows the captured result after the runnable command, with a text alternative', () => {
  const firstRun = intro.split('### Pick one check')[0];
  const image = 'examples/visual/source-changed.png';
  const [markup, alt, path] = firstRun.match(/!\[([^\]]+)\]\(([^)]+)\)/) ?? [];
  assert.equal(path, image);
  assert.ok(firstRun.indexOf(markup) > firstRun.indexOf('node examples/quickstart.mjs'));
  const caption = firstRun.split('```').at(-1).split(markup)[0];
  for (const detail of ['3000', '8080', 'Vitest']) {
    assert.ok(alt.includes(detail) && caption.includes(detail), 'Missing result detail: ' + detail);
  }
  const png = readFileSync(new URL(image, root));
  const digest = createHash('sha256').update(png).digest('hex');
  const capture = readFileSync(new URL('examples/visual/README.md', root), 'utf8');
  assert.ok(capture.includes(digest + '  ' + image), 'Check the new screenshot against the trace and record its hash');
});

// Keep diagnostics runnable from a clean checkout. Only execute these fixed
// repository paths, never commands parsed from Markdown.
function route(script, link) {
  const command = '`node ' + script + '`';
  const entry = intro.split('\n- ').find(row => row.includes(command));
  assert.ok(entry, 'First-run guide is missing ' + command);
  assert.ok(entry.includes('](' + link + ')') && existsSync(new URL(link, root)),
    'First-run guide needs a working link to ' + link);
  return entry;
}

test('the README demo builds the named offline file without touching the checkout', t => {
  const script = 'examples/visual/build.mjs';
  const guide = route(script, 'examples/visual/README.md');
  const dir = mkdtempSync(join(tmpdir(), 'kairos-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['examples', 'src', 'evaluation', 'LICENSE']) {
    cpSync(new URL(name, root), join(dir, name), { recursive: true });
  }
  const file = 'dist/kairos.html';
  assert.ok(guide.includes(file), 'First-run guide must name ' + file);
  const action = 'Change port to 8080';
  assert.ok(guide.includes(action) && readFileSync(new URL('examples/visual/view.mjs', root), 'utf8').includes(action),
    'First-run guide must name the correct first action');
  const printed = run(script, dir);
  assert.equal(realpathSync(printed), realpathSync(join(dir, file)));
  assert.match(readFileSync(printed, 'utf8'), /<script type="module" src="data:text\/javascript;base64,/);
});

test('the README file-replay counts follow the displayed IDs, including restoration', () => {
  const script = 'examples/file-replay.mjs';
  const guide = route(script, script);
  const rows = run(script).split('\n').slice(2);
  const counts = rows.map(row => row.split('|').at(-1).trim().split(', ').filter(Boolean).length);
  assert.equal(counts.length, 4);
  assert.ok(guide.includes(counts.join(' → ')), 'Refresh the first-run file counts');
  assert.match(rows.at(-1), /^Restore bytes\s*\|.*\| tests$/);
});

test('the README comparison reports both stale returns and valid rejections from the public CLI', () => {
  const script = 'evaluation/source-drift.mjs';
  const guide = route(script, 'evaluation/REPORT.md');
  const lines = run(script).split('\n');
  const row = name => lines.find(line => line.startsWith(name + ' ')).split(/\s+/);
  const [, baseline] = row('cachedHits');
  const [, stale, rejected] = row('kairos');
  const [, cases] = lines[0].match(/(\d+) scenarios/);
  assert.ok(guide.includes(cases + ' synthetic cases'), 'Refresh the first-run scenario count');
  assert.deepEqual(guide.match(/\b\d+\/\d+\b/g), [baseline, stale, rejected],
    'The first-run guide must show cached stale returns, then Kairos stale returns and valid rejections');
});

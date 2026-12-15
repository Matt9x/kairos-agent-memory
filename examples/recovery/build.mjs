import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { digest, next, previous } from '../checkpoint-pair.mjs';
import { runDemo as restart } from '../checkpoint-restart.mjs';
import { scope } from '../project-memory.mjs';
import { runDemo as reopen } from '../recovery-floor.mjs';
import { assess } from '../recovery-reader.mjs';

// Join the process experiments by the exact bytes recovered, not by a UI
// label or timestamp. Drop variable PIDs; keep the synthetic result itself.
export async function capture() {
  const { trials } = await restart();
  const reopens = await reopen();
  const frames = [];
  for (const { stop, signal, pendingBytes, recovered } of trials) {
    const bytes = [previous, next].find(value => digest(value) === recovered.sha256);
    assert.ok(bytes, 'Unknown recovery bytes');
    const reads = [];
    for (const minimum of [41, 42, null]) {
      const floor = minimum === null ? null : {
        relationshipId: scope.relationshipId, origin: 'independent', generation: minimum,
      };
      const result = await assess(bytes, floor);
      assert.equal(result.minimum, minimum);
      assert.equal(result.sha256, recovered.sha256);
      // Floor 41 is an additional weak-minimum contrast, not one of the
      // cross-process rows. For all other choices require agreement.
      if (minimum !== 41) {
        const matches = reopens.filter(row => row.sha256 === result.sha256 && row.minimum === minimum
          && row.authority === (floor ? 'independent' : 'missing'));
        assert.ok(matches.length > 0, 'No matching cross-process observation');
        for (const { readerPid, step, authority, ...actual } of matches) assert.deepEqual(actual, result);
      }
      reads.push({ ...result, evidence: minimum === 41 ? 'assess' : 'recovery-floor' });
    }
    frames.push({ stop, signal, pendingBytes, recovered, reads });
  }
  return { pendingSize: next.length, frames };
}

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value).digest('base64');

const encode = data => JSON.stringify(data).replaceAll('<', '\\u003c');

// Optional second panel: freeze three actual rows, not new browser decisions.
// The digest covers the full public --json report, including its final LF.
export async function captureLookup() {
  const { evaluate } = await import('../../evaluation/conflict-lookup.mjs');
  const report = evaluate();
  const sha256 = createHash('sha256').update(JSON.stringify(report, null, 2) + '\n').digest('hex');
  assert.equal(sha256, '3fde3bcd1539458e4fbe420ebf785868e05885fbf6487be5b94f57dc61d71823',
    'Recheck the conflict replay against its source before changing this reference');
  const rows = ['hidden', 'matching-peer', 'both-miss'].map(name => report.rows.find(r => r.input.name === name));
  return { protocol: report.protocol, question: report.question, sha256, rows };
}

export function loadSourceReplay() {
  const stored = read('source-evidence.json');
  assert.equal(createHash('sha256').update(stored).digest('hex'),
    'd9c2e6fdfee15cd9424c01dc860d1ceb55ff21024653a6598d26c345ed05189c');
  return JSON.parse(stored);
}

export function page(data, lookup, sourceReplay = null) {
  assert.ok(!sourceReplay || lookup, 'The source chapter needs the Lab navigation');
  const css = read('style.css') + (lookup ? read('compare.css') : '') + (sourceReplay ? read('source.css') : '');
  let script = 'const replay = ' + encode(data) + ';\n' + read('view.js');
  if (lookup) script += '\nconst lookup = ' + encode(lookup) + ';\n' + read('compare.js');
  if (sourceReplay) script += '\nconst sourceReplay = ' + encode(sourceReplay) + ';\n' + read('source.js');
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; "
    + "style-src 'sha256-" + hash(css) + "'; script-src 'sha256-" + hash(script) + "'";
  return read('index.html')
    .replace('<!-- styles -->', () => '<meta http-equiv="Content-Security-Policy" content="' + policy
      + '">\n  <style>' + css + '</style>')
    .replace('<!-- app -->', () => (lookup ? read('compare.html') : '') + (sourceReplay ? read('source.html') : '') + '<script>' + script + '</script>')
    + '<!-- Kairos synthetic recovery replay\n' + read('../../LICENSE') + '-->\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--json') {
    console.log(JSON.stringify(await capture(), null, 2));
  } else if (!args.length || (args.length === 1 && ['--lab', '--source-lab'].includes(args[0]))) {
    const sourceReplay = args[0] === '--source-lab' ? loadSourceReplay() : null;
    const lab = args[0] === '--lab' || sourceReplay;
    const html = page(await capture(), lab ? await captureLookup() : null, sourceReplay);
    const name = sourceReplay ? 'kairos-source-lab.html' : lab ? 'kairos-lab.html' : 'kairos-recovery.html';
    const file = new URL('../../dist/' + name, import.meta.url);
    mkdirSync(new URL('.', file), { recursive: true });
    writeFileSync(file, html);
    console.log(fileURLToPath(file));
  } else {
    console.error('Usage: node examples/recovery/build.mjs [--json | --lab | --source-lab]');
    process.exitCode = 1;
  }
}

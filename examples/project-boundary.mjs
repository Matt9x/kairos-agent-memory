import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { path } from './project-boundary-client.mjs';

const stableA = 'example-project-a';
const stableB = 'example-project-b';
const teal = 'Preview theme: teal.\n预览用青色。\n';
const plum = 'Preview theme: plum.\n预览用紫色。\n';
const url = path => JSON.stringify(new URL(path, import.meta.url).href);
const app = [
  "import { readFileSync } from 'node:fs';",
  'import { applyMemoryCommand } from ' + url('../src/features/memory/memoryCore.mjs') + ';',
  'import { recallRanked } from ' + url('./ranked-recall.mjs') + ';',
  'import { clockOrder } from ' + url('./handoff-clock.mjs') + ';',
  'import { deliver } from ' + url('./context-client.mjs') + ';',
  "import { capture,handoff,legacyScopeCheck } from './client.mjs';",
  "const command={ capture, handoff, legacyScopeCheck }[process.argv[2]];",
  "console.log(JSON.stringify(command({applyMemoryCommand,recallRanked,clockOrder,deliver}, JSON.parse(readFileSync(0,'utf8')))));",
].join('\n');

export function runProjectBoundary({ onProcess = () => {} } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'Kairos 项目 切换 '));
  try {
    const fixedName = 'app.mjs';
    function newHost(name, content) {
      const cwd = join(temp, name);
      mkdirSync(join(cwd, 'docs'), { recursive: true, mode: 0o700 });
      writeFileSync(join(cwd, fixedName), app, { flag: 'wx' });
      copyFileSync(new URL('./project-boundary-client.mjs', import.meta.url), join(cwd, 'client.mjs'));
      writeFileSync(join(cwd, path), content, { flag: 'wx' });
      return { name, cwd };
    }
    function child(host, op, event, input) {
      // Only fixed internal operations, known paths and generated data.
      const p = spawnSync(process.execPath, [join(host.cwd, fixedName), op], {
        cwd: host.cwd, encoding: 'utf8', input: JSON.stringify(input) + '\n', timeout: 6000,
        killSignal: 'SIGKILL', maxBuffer: 128 * 1024, windowsHide: true,
      });
      if (p.error) throw p.error;
      assert.equal(p.status, 0, p.stderr);
      onProcess({ event, host: host.name, op, pid: p.pid, exit: p.status });
      return JSON.parse(p.stdout);
    }
    const a = newHost('A 原工作区', teal);
    const b = newHost('B 另一个工作区', teal);
    const frozenA = child(a, 'capture', 'capture-a', { projectId: stableA, revision: 'v1' });
    const frozenB = child(b, 'capture', 'capture-b-same', { projectId: stableB, revision: 'v1' });
    const take = (id, host, activeProjectId, currentProjectId, ticket, revision = 'v1') => ({
      id, host: host.name, activeProjectId, currentProjectId, ticketProjectId: ticket.projectId ?? null,
      ...child(host, 'handoff', id, { activeProjectId, currentProjectId, ticket, revision }),
    });
    const rows = [
      take('a-initial', a, stableA, stableA, frozenA),
      take('b-own-same', b, stableB, stableB, frozenB),
      take('b-reject-a-same', b, stableB, stableB, frozenA),
      take('active-a-reads-b', b, stableA, stableB, frozenA),
      take('active-missing', b, null, stableB, frozenB),
      take('ticket-origin-missing', b, stableB, stableB, { ranked: frozenB.ranked, snapshot: frozenB.snapshot }),
      take('current-binding-missing', b, stableB, null, frozenB),
      take('a-reopen', a, stableA, stableA, frozenA),
    ];
    const moved = { name: 'A 搬迁后', cwd: join(temp, 'A 搬迁后') };
    renameSync(a.cwd, moved.cwd);
    rows.push(take('a-moved', moved, stableA, stableA, frozenA));

    // B's second, independently and explicitly confirmed synthetic note.
    // The handoff itself does not create or re-confirm any claim.
    writeFileSync(join(b.cwd, path), plum);
    const changedB = child(b, 'capture', 'capture-b-different', { projectId: stableB, revision: 'v2' });
    rows.push(take('b-own-different', b, stableB, stableB, changedB, 'v2'));
    rows.push(take('b-reject-a-different', b, stableB, stableB, frozenA, 'v2'));

    // Old code already knows the snapshot's own relationshipId; no new
    // core capability. The wrapper adds an early, explicit host decision.
    const legacyMismatch = child(b, 'legacyScopeCheck', 'legacy-wrong-scope', {
      activeProjectId: stableB, ticket: frozenA,
    });
    function describe(ticket) {
      const [s] = ticket.snapshot.sources;
      return { projectId: ticket.projectId, ranked: ticket.ranked, relativeSource: s.id,
        revision: s.sourceVersion, bytes: Buffer.byteLength(s.content), digest: s.sourceDigest };
    }
    return { fixture: 'synthetic-project-boundary/v1',
      observed: { a: describe(frozenA), bSame: describe(frozenB), bDifferent: describe(changedB) }, rows, legacyMismatch };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length || (args.length === 1 && args[0] === '--json')) {
    const report = runProjectBoundary();
    if (args.length) console.log(JSON.stringify(report, null, 2));
    else {
      console.log('Temporary bilingual fixtures | Project identity is provided by the host.');
      console.log('A and B start with the same relative filename, digest, revision and ranked ID.');
      for (const r of report.rows) console.log([r.id, r.reason ?? r.projectId, r.context?.length ?? 'withheld', r.liveSourceReads].join(' | '));
      console.log('Old scoped handoff rejects the wrong scope: ' + report.legacyMismatch.reason + '.');
      console.log('Use --json for source hashes, original refs and explicit outcomes.');
    }
  } else {
    console.error('Usage: node examples/project-boundary.mjs [--json]');
    process.exitCode = 1;
  }
}

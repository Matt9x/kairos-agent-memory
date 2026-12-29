// Disposable child only. Simulates loss of the whole process at a precise review boundary.
import { readFileSync, writeSync } from 'node:fs';
import { WorkspaceMemoryService, type ReconcileInput } from '../../src/workspace/memoryService.js';

const [flag, repoRoot, boundary] = process.argv.slice(2);
if (flag !== '--synthetic-bound-review' || !repoRoot || !['before-commit', 'after-commit'].includes(boundary)) {
  throw new Error('Use only from the synthetic bound-review test.');
}
function interrupt(): never {
  writeSync(1, boundary);
  process.kill(process.pid, 'SIGKILL');
  throw new Error('Expected interruption');
}
const command: ReconcileInput = JSON.parse(readFileSync(0, 'utf8'));
const service = new WorkspaceMemoryService({ repoRoot, scopeId: 'base', requireReview: true });
if (boundary === 'before-commit') {
  service.store.db.function('stop_review', interrupt);
  service.store.db.exec(`CREATE TEMP TRIGGER before_commit AFTER INSERT ON main.claim_reviews
    BEGIN SELECT stop_review(); END`);
}
const result = await service.reconcile(command);
if (result.reviewBound && boundary === 'after-commit') interrupt();
throw new Error('Failed to interrupt the synthetic review transaction');

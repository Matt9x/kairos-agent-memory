// Only the recovery harness launches this child. Stop the actual writer without
// closing its connection, once inside SQLite or just after the native commit.
import { readFileSync, writeSync } from 'node:fs';
import { createMemoryPersistenceAdapter } from '../../src/core/persistenceAdapter.js';
import type { MemoryCommand, MemoryStoragePort } from '../../src/core/types.js';
import { SqliteMemoryStore } from '../../src/storage/sqliteStore.js';

const [flag, path, boundary] = process.argv.slice(2);
if (flag !== '--synthetic-writer' || !path || !['before-commit', 'after-commit'].includes(boundary)) {
  throw new Error('This is a child process fixture for storage-recovery.test');
}
const command: MemoryCommand = JSON.parse(readFileSync(0, 'utf8'));
const store = new SqliteMemoryStore(path);
function interrupt(): never {
  writeSync(1, boundary);
  process.kill(process.pid, 'SIGKILL');
  throw new Error('Writer interruption failed');
}
if (boundary === 'before-commit') {
  store.db.function('interrupt_writer', interrupt);
  store.db.exec(`
    CREATE TEMP TRIGGER stop_before_commit AFTER INSERT ON main.commands
    BEGIN SELECT interrupt_writer(); END;
  `);
}
const port: MemoryStoragePort = {
  readMemoryScope: request => store.readMemoryScope(request),
  lookupMemoryCommand: request => store.lookupMemoryCommand(request),
  persistMemoryCommand(request) {
    const result = store.persistMemoryCommand(request);
    if (boundary === 'after-commit') interrupt();
    return result;
  },
  trash(request) {
    const result = store.trash(request);
    if (boundary === 'after-commit') interrupt();
    return result;
  },
};
await createMemoryPersistenceAdapter(port).execute(command);
throw new Error('Expected the writer to be interrupted at the selected boundary');

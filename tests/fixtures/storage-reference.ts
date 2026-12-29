// Independent, single-writer JSON reference for the conformance suite. Every
// call reloads disk state. No production locking, crash or migration guarantees.
import { readFile, rename, writeFile } from 'node:fs/promises';
import type {
  MemoryCommandReceipt,
  MemoryStoragePort,
  RawClaimRow,
  RawScopeProjection,
  RawSourceRow,
} from '../../src/core/types.js';

interface Entry {
  raw: RawScopeProjection;
  commands: MemoryCommandReceipt[];
}

function upsert<T extends { id: string }>(rows: T[], row: T): void {
  const index = rows.findIndex(current => current.id === row.id);
  if (index < 0) rows.push(row);
  else rows[index] = row;
}

export async function jsonReferencePort(path: string, scopes: readonly string[]): Promise<MemoryStoragePort> {
  const empty: Entry[] = scopes.map(id => ({
    raw: { scope: { id, state: 'active' }, sources: [], claims: [], receipts: [] },
    commands: [],
  }));
  await writeFile(path, JSON.stringify(empty), { flag: 'wx' });

  async function read(scopeId: string) {
    const entries: Entry[] = JSON.parse(await readFile(path, 'utf8'));
    const entry = entries.find(item => item.raw.scope?.id === scopeId);
    if (!entry) throw new Error('Unknown synthetic scope');
    return { entries, entry };
  }
  async function write(receipt: MemoryCommandReceipt, apply: (raw: RawScopeProjection) => void) {
    const { entries, entry } = await read(receipt.command.scopeId);
    const previous = entry.commands.find(row => row.command.commandId === receipt.command.commandId);
    if (previous) return previous;
    apply(entry.raw);
    entry.commands.push(receipt);
    await writeFile(path + '.next', JSON.stringify(entries), { flag: 'wx' });
    await rename(path + '.next', path);
    return receipt;
  }
  return {
    async readMemoryScope({ scopeId }) {
      return (await read(scopeId)).entry.raw;
    },
    async lookupMemoryCommand({ scopeId, commandId }) {
      return (await read(scopeId)).entry.commands.find(row => row.command.commandId === commandId);
    },
    persistMemoryCommand({ command, scopeId, desiredClaims, desiredSources }) {
      return write({ command, status: 'persisted' }, raw => {
        for (const item of desiredSources) {
          const row: RawSourceRow = {
            id: item.id, scope_id: scopeId, content: item.content,
            source_version: item.sourceVersion, source_digest: item.sourceDigest,
            valid_from: item.validFrom, valid_until: item.validUntil, invalidated_at: item.invalidatedAt,
          };
          upsert(raw.sources, row);
        }
        for (const item of desiredClaims) {
          if (raw.receipts.some(receipt => receipt.targets.some(target =>
            target.table === 'claims' && target.id === item.id))) throw new Error('Reserved id');
          const row: RawClaimRow = {
            id: item.id, scope_id: scopeId, statement: item.statement, status: item.status,
            source_version: item.sourceVersion, source_digest: item.sourceDigest,
            source_refs_json: JSON.stringify(item.sources), transitions_json: JSON.stringify(item.transitions ?? []),
            valid_from: item.validFrom, valid_until: item.validUntil, invalidated_at: item.invalidatedAt,
            created_at: item.createdAt, updated_at: item.updatedAt,
          };
          upsert(raw.claims, row);
        }
      });
    },
    trash({ command, scopeId, claimId, receiptId }) {
      return write({ command, status: 'trashed' }, raw => {
        raw.receipts.push({
          id: receiptId, scopeId, status: 'trashed', targets: [{ table: 'claims', id: claimId }],
        });
      });
    },
  };
}

import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';

export const path = 'docs/使用 说明.md';
const sourceURL = new URL('./docs/' + encodeURIComponent('使用 说明.md'), import.meta.url);
const retrievedAt = '2026-09-15T00:00:00.000Z';
const deliveredAt = '2026-09-15T00:00:01.000Z';
const claimId = 'guide';
const hasProject = id => typeof id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(id);
const encode = snapshot => Buffer.from(JSON.stringify(snapshot) + '\n');

function observeSource(projectId, revision) {
  if (!hasProject(projectId) || !['v1', 'v2'].includes(revision)) throw new Error('Incomplete synthetic source binding');
  const stat = lstatSync(sourceURL);
  if (!stat.isFile() || stat.size > 4096) throw new Error('Expected a bounded regular fixture file');
  const bytes = readFileSync(sourceURL);
  if (bytes.length !== stat.size) throw new Error('Fixture file changed during read');
  return {
    id: path, relationshipId: projectId, content: bytes.toString('utf8'), sourceVersion: revision,
    sourceDigest: createHash('sha256').update(bytes).digest('hex'), visibility: 'active',
  };
}

export function capture(api, { projectId, revision }) {
  const source = observeSource(projectId, revision);
  const seed = {
    relationships: [{ id: projectId, state: 'active' }], sources: [source],
    claims: [{
      id: claimId, relationshipId: projectId, statement: source.content.trim(),
      sourceVersion: 'claim-' + revision, status: 'candidate', visibility: 'active',
      createdAt: retrievedAt, updatedAt: retrievedAt, sources: [{
        sourceId: source.id, sourceVersion: source.sourceVersion, sourceDigest: source.sourceDigest,
      }],
    }],
  };
  // The launcher explicitly captures/approves only its generated fixtures.
  // A normal handoff never reconfirms a claim or rewrites its source refs.
  const snapshot = api.applyMemoryCommand(seed, { kind: 'confirm', claimId, relationshipId: projectId, now: retrievedAt });
  return { projectId, ranked: [claimId], snapshot };
}

export function handoff(api, { activeProjectId, currentProjectId, revision, ticket }) {
  const judgment = reason => ({ projectId: null, outcome: 'unverified', reason,
    context: null, blocked: null, liveSourceReads: 0 });
  // These are distinct, host-supplied bindings: the active task, the cached
  // result's origin, and the root supplying the current source view.
  // Never infer one from another, the visible path, or matching file bytes.
  if (!hasProject(activeProjectId)) return judgment('active_project_unknown');
  if (!hasProject(ticket?.projectId)) return judgment('ticket_project_unknown');
  if (ticket.projectId !== activeProjectId) return judgment('ticket_project_mismatch');
  if (!hasProject(currentProjectId)) return judgment('current_project_unknown');
  if (currentProjectId !== activeProjectId) return judgment('current_project_mismatch');

  const relationshipId = activeProjectId;
  let liveSourceReads = 0;
  const result = api.deliver(api, encode(ticket.snapshot), () => {
    liveSourceReads++;
    const source = observeSource(currentProjectId, revision);
    return encode({ ...ticket.snapshot, sources: [source] });
  }, { relationshipId, ranked: ticket.ranked, retrievedAt, deliveredAt });
  return { projectId: result.outcome === 'unverified' ? null : relationshipId,
    ...result, liveSourceReads };
}

export function legacyScopeCheck(api, { activeProjectId, ticket }) {
  let liveSourceReads = 0;
  const result = api.deliver(api, encode(ticket.snapshot), () => {
    liveSourceReads++;
    throw new Error('The original scoped retrieval should fail before any source read.');
  }, { relationshipId: activeProjectId, ranked: ticket.ranked, retrievedAt, deliveredAt });
  return { ...result, liveSourceReads };
}

import { assertIsoUtcTimestamp, claimStateIssues, transitionClaim } from '../../data/localDataCore.mjs';
import { refCopy, sourceBlockers, sourceIssue, text, validDigest, validRefs } from './provenance.mjs';

const normalize = (value) => value.normalize('NFKC').toLocaleLowerCase('en-US').trim();

// Claim-only maintenance does not need evidence. A missing source projection
// must never look like a complete but empty set of current sources.
function memoryScope(snapshot, { relationshipId, now }, projection = 'all') {
  assertIsoUtcTimestamp(now);
  const matches = snapshot.relationships.filter((r) => r.id === relationshipId);
  if (!text(relationshipId) || matches.length !== 1 || matches[0].state !== 'active') throw new Error('Invalid relationship scope');
  const context = { relationshipId, now };
  if (projection !== 'claims') context.sources = indexById(snapshot.sources, 'source');
  if (projection !== 'sources') context.claims = indexById(snapshot.claims, 'claim');
  return context;
}

function indexById(rows, kind, project = (row) => row) {
  if (!Array.isArray(rows)) throw new Error(`Invalid ${kind} projection`);
  const index = new Map();
  for (const row of rows) {
    if (!text(row?.id)) throw new Error(`Invalid ${kind} ID`);
    if (index.has(row.id)) throw new Error(`Duplicate ${kind} ID`);
    index.set(row.id, project(row));
  }
  return index;
}

function claimBlockers(claim, context) {
  if (claim?.relationshipId !== context.relationshipId || claim.visibility !== 'active' || ['trashed', 'purged'].includes(claim.status)) {
    return [{ code: 'claim-unavailable' }];
  }
  const blockers = claimStateIssues(claim, context.now).map((code) => ({ code }));
  if (!text(claim.statement) || !text(claim.sourceVersion) || !Object.hasOwn(claim, 'sourceDigest') || !validDigest(claim.sourceDigest)) {
    blockers.push({ code: 'claim-malformed' });
  }
  return blockers.concat(sourceBlockers(claim.sources, context));
}

/** Inspect the live eligibility gate without looking up any query or cached text. */
export function explainMemoryEligibility(snapshot, { relationshipId, claimId, now }) {
  if (!text(claimId)) throw new Error('Invalid claim ID');
  const context = memoryScope(snapshot, { relationshipId, now });
  const blockers = claimBlockers(context.claims.get(claimId), context);
  return { claimId, eligible: blockers.length === 0, blockers };
}

function move(claim, next, now) {
  const status = transitionClaim(claim.status, next);
  return { ...claim, status, updatedAt: now, transitions: [...(claim.transitions ?? []), { from: claim.status, to: status, at: now }] };
}

/** Pure command result. Persist the complete result atomically through the canonical writer. */
export function applyMemoryCommand(snapshot, command) {
  const { relationshipId, claimId, now, kind } = command;
  const context = memoryScope(snapshot, command);
  const claim = context.claims.get(claimId);
  if (claim?.relationshipId !== relationshipId || claim.visibility !== 'active') throw new Error('Invalid claim scope');
  let updated;
  if (kind === 'confirm') {
    updated = move(claim, 'confirmed', now);
    if (claimBlockers(updated, context).length) throw new Error('Invalid source or validity; refresh evidence before confirmation');
  } else if (kind === 'edit') {
    if (!text(command.statement) || !text(command.sourceVersion) || command.sourceVersion === claim.sourceVersion
      || (Object.hasOwn(command, 'sourceDigest') && !validDigest(command.sourceDigest))
      || !['candidate', 'confirmed', 'needs_review'].includes(claim.status)) throw new Error('Invalid claim edit');
    updated = claim.status === 'needs_review' ? { ...claim } : move(claim, 'needs_review', now);
    updated = { ...updated, statement: command.statement.trim(), sourceVersion: command.sourceVersion, sourceDigest: command.sourceDigest ?? null, updatedAt: now };
    if (command.sources !== undefined) {
      if (sourceBlockers(command.sources, context).length) throw new Error('Invalid refreshed source');
      updated = { ...updated, sources: command.sources.map(refCopy), invalidatedAt: null };
    }
  } else if (kind === 'supersede') {
    const replacement = context.claims.get(command.replacementClaimId);
    if (replacement === claim || claimBlockers(replacement, context).length) throw new Error('Invalid replacement scope or source');
    updated = { ...move(claim, 'superseded', now), supersededBy: replacement.id };
  } else if (kind === 'delete' || kind === 'archive') {
    updated = move(claim, kind === 'delete' ? 'trashed' : 'archived', now);
  } else throw new Error('Invalid memory command');
  return { ...snapshot, claims: snapshot.claims.map((c) => c === claim ? updated : c) };
}

export function archiveUnconfirmed(snapshot, { relationshipId, now }) {
  memoryScope(snapshot, { relationshipId, now }, 'claims');
  const cutoff = Date.parse(now) - 90 * 86400000;
  return { ...snapshot, claims: snapshot.claims.map((c) => {
    if (c.relationshipId !== relationshipId || c.visibility !== 'active' || !['candidate', 'needs_review'].includes(c.status)) return c;
    assertIsoUtcTimestamp(c.createdAt);
    if (Date.parse(c.createdAt) > cutoff) return c;
    return move(c.status === 'candidate' ? move(c, 'needs_review', now) : c, 'archived', now);
  }) };
}

export function pendingClaims(snapshot, { relationshipId, now }) {
  memoryScope(snapshot, { relationshipId, now }, 'claims');
  return snapshot.claims.filter((c) => c.relationshipId === relationshipId && c.visibility === 'active' && ['candidate', 'needs_review'].includes(c.status)).map((c) => {
    if (!validRefs(c.sources)) throw new Error('Invalid historical source refs');
    return { ...c, sources: c.sources.map(refCopy) };
  });
}

function reconciliationChange(claim, context) {
  if (claim.relationshipId !== context.relationshipId || claim.visibility !== 'active') return null;
  if (!['candidate', 'confirmed', 'needs_review'].includes(claim.status)) return null;
  if (claim.status === 'needs_review' && claim.invalidatedAt != null) return null;
  const blockers = sourceBlockers(claim.sources, context);
  if (!blockers.length) return null;
  return { claimId: claim.id, from: claim.status, to: 'needs_review', blockers };
}

/** Source-driven changes only. No application of a cached preview is supported. */
export function previewMemoryReconciliation(snapshot, request) {
  const context = memoryScope(snapshot, request);
  const changes = [];
  for (const claim of snapshot.claims) {
    const change = reconciliationChange(claim, context);
    if (change) changes.push(change);
  }
  return changes;
}

export function reconcileMemorySources(snapshot, request) {
  const context = memoryScope(snapshot, request);
  return { ...snapshot, claims: snapshot.claims.map((claim) => {
    const change = reconciliationChange(claim, context);
    if (!change) return claim;
    const updated = change.from === change.to ? claim : move(claim, change.to, context.now);
    return { ...updated, invalidatedAt: claim.invalidatedAt ?? context.now };
  }) };
}

export function selectEvidence(snapshot, { relationshipId, now, selection }) {
  const context = memoryScope(snapshot, { relationshipId, now }, 'sources');
  if (!Array.isArray(selection)) throw new Error('Invalid selected source');
  const selected = new Map();
  for (const ref of selection) {
    if (sourceBlockers([ref], context).length) throw new Error('Invalid selected source');
    selected.set(ref.sourceId, ref);
  }
  return [...selected.values()].map((ref) => ({
    ...refCopy(ref), relationshipId, content: context.sources.get(ref.sourceId).content, method: 'manual',
    eligibilityReasons: ['active-relationship', 'active-source', 'source-version-matches', 'user-selected'],
  }));
}

export function searchEvidence(snapshot, { relationshipId, now, query, limit = 10 }) {
  const { sources } = memoryScope(snapshot, { relationshipId, now }, 'sources');
  if (typeof query !== 'string' || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid search request');
  const chunks = normalize(query).split(/\s+/u).filter(Boolean);
  if (!chunks.length) return [];
  const matches = [];
  for (const source of sources.values()) {
    if (sourceIssue(source, relationshipId, now)) continue;
    const content = normalize(source.content);
    if (!chunks.every((chunk) => content.includes(chunk))) continue;
    matches.push({
      sourceId: source.id, sourceVersion: source.sourceVersion, sourceDigest: source.sourceDigest,
      relationshipId, content: source.content, kind: 'evidence', method: 'lexical',
      eligibilityReasons: ['active-relationship', 'active-source', 'literal-match'],
    });
    if (matches.length === limit) break;
  }
  return matches;
}

function searchableText(claim, sources) {
  const parts = [claim.statement];
  for (const ref of claim.sources) {
    const source = sources.get(ref.sourceId);
    if (source && source.relationshipId === claim.relationshipId && source.visibility === 'active' && text(source.content)) parts.push(source.content);
  }
  return normalize(parts.join('\n'));
}

/** Disposable derived index. Never persist as canonical memory or authorize from cached eligibility. */
export function buildMemoryIndex(snapshot) {
  const sources = indexById(snapshot.sources, 'source');
  return indexById(snapshot.claims, 'claim', (claim) => ({
    statement: claim.statement, sourceVersion: claim.sourceVersion, sourceDigest: claim.sourceDigest,
    text: text(claim.statement) && validRefs(claim.sources) ? searchableText(claim, sources) : '',
  }));
}

/** All query chunks must occur literally; no synonyms, typo correction, inferred aliases or answers. */
export function searchMemory(index, snapshot, { relationshipId, now, query, limit = 10 }) {
  const context = memoryScope(snapshot, { relationshipId, now });
  if (typeof query !== 'string' || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid search request');
  const chunks = normalize(query).split(/\s+/u).filter(Boolean);
  if (!chunks.length) return [];
  const matches = [];
  // ponytail: linear scan up to the measured 50k fixture; add postings only after target-device profiling.
  for (const claim of snapshot.claims) {
    const cached = index.get(claim.id);
    if (!cached || cached.statement !== claim.statement || cached.sourceVersion !== claim.sourceVersion
      || cached.sourceDigest !== claim.sourceDigest || !chunks.every((chunk) => cached.text.includes(chunk))) continue;
    if (claimBlockers(claim, context).length) continue;
    // Re-read source text too: even a malformed writer that kept a version cannot return stale text.
    const currentText = searchableText(claim, context.sources);
    if (!chunks.every((chunk) => currentText.includes(chunk))) continue;
    matches.push(claim);
  }
  return matches.sort((a, b) => a.id.localeCompare(b.id, 'en')).slice(0, limit).map((claim) => ({
    claimId: claim.id, statement: claim.statement, relationshipId, sourceVersion: claim.sourceVersion,
    sourceDigest: claim.sourceDigest, sources: claim.sources.map(refCopy), method: 'lexical',
    eligibilityReasons: ['active-relationship', 'confirmed', 'active-validity', 'source-version-matches', 'literal-match'],
  }));
}

/** Dense experiments must apply exactly the same live eligibility gate. No shipping dense backend. */
export function filterEligibleClaimIds(snapshot, { relationshipId, now, ids }) {
  const context = memoryScope(snapshot, { relationshipId, now });
  return [...new Set(ids)].filter((id) => !claimBlockers(context.claims.get(id), context).length);
}

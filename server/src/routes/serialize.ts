import { allowedActions, can, effectiveLevel, type PolicyUser } from '../authz/policy.js';
import type { DocumentDoc } from '../models/Document.js';
import type { NameMap } from '../services/names.js';

/**
 * Shapes a document for a specific user. Every response includes allowedActions.
 * A trashed doc seen by a plain grantee is reduced to the trash stub (ARCHITECTURE §5).
 */
export function docToJson(doc: DocumentDoc, user: PolicyUser, names: NameMap = new Map()) {
  const name = (id: unknown) => (id ? names.get(String(id)) : undefined);
  const base = {
    _id: doc._id.toString(),
    filename: doc.filename,
    type: doc.type,
    state: doc.state,
    deletedAt: doc.deletedAt ?? undefined,
    deletedBy: doc.deletedBy ? doc.deletedBy.toString() : undefined,
    deletedByName: name(doc.deletedBy),
    allowedActions: allowedActions(user, doc),
  };

  if (!can(user, 'view', doc)) {
    return { ...base, stub: true as const };
  }

  const level = effectiveLevel(user, doc);
  return {
    ...base,
    stub: false as const,
    ownerId: doc.ownerId.toString(),
    ownerName: name(doc.ownerId),
    size: doc.current?.size ?? 0,
    currentVersion: doc.current?.number ?? 0,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    purgeAt: doc.purgeAt ?? undefined,
    // Only people who manage the document see who it is shared with.
    grants:
      level === 'admin' || level === 'owner'
        ? doc.grants.map((g) => ({
            principalType: g.principalType,
            principalId: g.principalId.toString(),
            principalName: name(g.principalId),
            level: g.level,
          }))
        : undefined,
  };
}

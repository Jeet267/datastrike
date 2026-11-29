/**
 * THE authorization module (CLAUDE.md, ARCHITECTURE §3).
 * Every access decision in the app goes through these functions.
 * Pure: no DB calls, no I/O. Callers pass a freshly loaded user and document.
 */
import type { Types } from 'mongoose';
import type { Role } from '../models/User.js';
import type { AccessLevel, DocState } from '../models/Document.js';

// ---------- Vocabulary ----------

export const DOC_ACTIONS = [
  'view',
  'download',
  'listVersions',
  'downloadVersion',
  'uploadVersion',
  'share',
  'unshare',
  'delete',
  'restore',
  'purge',
  'createLink',
  'listLinks',
  'revokeLink',
  'seeTrashStub',
] as const;
export type DocAction = (typeof DOC_ACTIONS)[number];

export const GLOBAL_ACTIONS = ['createDocument', 'manageUsers', 'manageGroups'] as const;
export type GlobalAction = (typeof GLOBAL_ACTIONS)[number];

/** Effective level after the role cap. 'admin' is only ever produced for the admin role. */
export type Level = 'admin' | 'owner' | 'edit' | 'view' | 'none';

export interface PolicyUser {
  _id: Types.ObjectId;
  role: Role;
  groupIds: readonly Types.ObjectId[];
}

export interface PolicyGrant {
  principalId: Types.ObjectId;
  level: AccessLevel;
}

export interface PolicyDoc {
  ownerId: Types.ObjectId;
  state: DocState;
  grants: readonly PolicyGrant[];
}

// ---------- Effective level ----------

const sameId = (a: Types.ObjectId, b: Types.ObjectId) => String(a) === String(b);

/** owner | max(direct grant, group grants) | none — BEFORE the role cap. */
export function rawLevel(user: PolicyUser, doc: PolicyDoc): Exclude<Level, 'admin'> {
  if (sameId(doc.ownerId, user._id)) return 'owner';
  const principals = new Set([String(user._id), ...user.groupIds.map(String)]);
  let best: 'edit' | 'view' | 'none' = 'none';
  for (const g of doc.grants) {
    if (!principals.has(String(g.principalId))) continue;
    if (g.level === 'edit') return 'edit'; // can't do better than edit via grants
    best = 'view';
  }
  return best;
}

/** Raw level, then CAPPED by role. A grant can never exceed what the role allows. */
export function effectiveLevel(user: PolicyUser, doc: PolicyDoc): Level {
  if (user.role === 'admin') return 'admin';
  const raw = rawLevel(user, doc);
  if (user.role === 'viewer') return raw === 'none' ? 'none' : 'view';
  return raw; // editor: unchanged
}

// ---------- Action table (ARCHITECTURE §3 / §5) ----------

type Rules = Record<DocAction, ReadonlySet<Level>>;

const READERS = new Set<Level>(['admin', 'owner', 'edit', 'view']);
const WRITERS = new Set<Level>(['admin', 'owner', 'edit']);
const MANAGERS = new Set<Level>(['admin', 'owner']);
const NOBODY = new Set<Level>();

const ACTIVE_RULES: Rules = {
  view: READERS,
  download: READERS,
  listVersions: READERS,
  downloadVersion: READERS,
  uploadVersion: WRITERS,
  share: MANAGERS,
  unshare: MANAGERS,
  delete: MANAGERS,
  createLink: MANAGERS,
  listLinks: MANAGERS,
  revokeLink: MANAGERS,
  restore: NOBODY,
  purge: NOBODY,
  seeTrashStub: NOBODY,
};

const TRASHED_RULES: Rules = {
  view: MANAGERS,
  download: MANAGERS,
  listVersions: MANAGERS,
  downloadVersion: MANAGERS,
  restore: MANAGERS,
  purge: MANAGERS,
  listLinks: MANAGERS,
  seeTrashStub: READERS, // grantees see only the stub (name, deleted by, when)
  uploadVersion: NOBODY,
  share: NOBODY,
  unshare: NOBODY,
  delete: NOBODY,
  createLink: NOBODY,
  revokeLink: NOBODY,
};

function rulesFor(state: DocState): Rules | null {
  if (state === 'active') return ACTIVE_RULES;
  if (state === 'trashed') return TRASHED_RULES;
  return null; // 'uploading' / 'purging': invisible to everyone, admins included
}

export function can(user: PolicyUser, action: DocAction, doc: PolicyDoc): boolean {
  const rules = rulesFor(doc.state);
  if (!rules) return false;
  const level = effectiveLevel(user, doc);
  if (level === 'none') return false;
  return rules[action].has(level);
}

export function allowedActions(user: PolicyUser, doc: PolicyDoc): DocAction[] {
  return DOC_ACTIONS.filter((a) => can(user, a, doc));
}

/** Document appears in this user's list (full row or trash stub). */
export function isListed(user: PolicyUser, doc: PolicyDoc): boolean {
  return can(user, 'view', doc) || can(user, 'seeTrashStub', doc);
}

/**
 * Status for a refused document request.
 * 404 by default (§3: invisible in every way). Exception, per Hard case 8:
 * an owner/admin whose action is valid in the document's OTHER state gets 409
 * (e.g. "restore first"), since they can already see the document.
 */
export function denialStatus(user: PolicyUser, action: DocAction, doc: PolicyDoc): 404 | 409 {
  const level = effectiveLevel(user, doc);
  if (level !== 'admin' && level !== 'owner') return 404;
  if (doc.state === 'trashed' && ACTIVE_RULES[action].has(level)) return 409;
  if (doc.state === 'active' && TRASHED_RULES[action].has(level)) return 409;
  return 404;
}

// ---------- Global (non-document) actions ----------

export function canGlobal(user: Pick<PolicyUser, 'role'>, action: GlobalAction): boolean {
  switch (action) {
    case 'createDocument':
      return user.role === 'admin' || user.role === 'editor';
    case 'manageUsers':
    case 'manageGroups':
      return user.role === 'admin';
  }
}

// ---------- Sharing limits ----------

/** Highest level this user may grant on this doc: admin -> edit, editor-owner -> view. */
export function maxShareLevel(user: PolicyUser, doc: PolicyDoc): AccessLevel | null {
  if (!can(user, 'share', doc)) return null;
  return effectiveLevel(user, doc) === 'admin' ? 'edit' : 'view';
}

export type GrantTarget = { principalType: 'user'; role: Role } | { principalType: 'group' };

export type GrantCheck = { ok: true } | { ok: false; reason: string };

/**
 * Validates a grant the actor is allowed to attempt (caller has already passed can('share')).
 * Group grants may be 'edit': viewers inside the group are capped at evaluation time.
 */
export function checkGrant(
  actor: PolicyUser,
  doc: PolicyDoc,
  level: AccessLevel,
  target: GrantTarget,
): GrantCheck {
  const max = maxShareLevel(actor, doc);
  if (!max) return { ok: false, reason: 'You cannot share this document' };
  if (level === 'edit' && max === 'view') {
    return { ok: false, reason: 'Editors can only give view access' };
  }
  if (level === 'edit' && target.principalType === 'user' && target.role === 'viewer') {
    return { ok: false, reason: 'Viewers can only be given view access' };
  }
  return { ok: true };
}

// ---------- Query filter (lists, search, counts) ----------

export const LISTABLE_STATES: readonly DocState[] = ['active', 'trashed'];

/**
 * Mongo filter for "documents this user may see in a list": exactly the docs for which
 * isListed() is true. Callers may AND extra conditions (type, filename) onto it, never OR.
 */
export function visibleDocsFilter(user: PolicyUser): Record<string, unknown> {
  const states = { state: { $in: [...LISTABLE_STATES] } };
  if (user.role === 'admin') return states;
  return {
    ...states,
    $or: [{ ownerId: user._id }, { 'grants.principalId': { $in: [user._id, ...user.groupIds] } }],
  };
}

/**
 * Main document list (GET /api/docs): visible docs, MINUS trashed docs whose content this user
 * may see — those live in the Trash view instead (ARCHITECTURE Assumptions).
 * Net effect: active docs + trash stubs for plain grantees.
 */
export function mainListFilter(user: PolicyUser): Record<string, unknown> {
  if (user.role === 'admin') return { state: 'active' };
  if (user.role === 'viewer') return visibleDocsFilter(user); // a viewer never sees trashed content
  return {
    $and: [
      visibleDocsFilter(user),
      { $or: [{ state: 'active' }, { state: 'trashed', ownerId: { $ne: user._id } }] },
    ],
  };
}

/** Trash view (GET /api/trash): trashed docs whose content this user may see (owner/admin). null = none. */
export function trashListFilter(user: PolicyUser): Record<string, unknown> | null {
  if (user.role === 'admin') return { state: 'trashed' };
  if (user.role === 'editor') return { state: 'trashed', ownerId: user._id };
  return null;
}

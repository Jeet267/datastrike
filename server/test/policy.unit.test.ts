import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import {
  DOC_ACTIONS,
  allowedActions,
  can,
  canGlobal,
  checkGrant,
  denialStatus,
  effectiveLevel,
  isListed,
  maxShareLevel,
  type DocAction,
  type PolicyDoc,
  type PolicyUser,
} from '../src/authz/policy.js';
import type { Role } from '../src/models/User.js';
import type { DocState } from '../src/models/Document.js';

const id = () => new Types.ObjectId();

// ---------------------------------------------------------------------------
// Expected table, written by hand from ARCHITECTURE §3/§5 — deliberately NOT
// derived from policy.ts. Letters = capped levels that may do the action:
// A=admin, O=owner(editor), E=edit, V=view. Empty = nobody.
// ---------------------------------------------------------------------------
const EXPECTED: Record<'active' | 'trashed', Record<DocAction, string>> = {
  active: {
    view: 'AOEV',
    download: 'AOEV',
    listVersions: 'AOEV',
    downloadVersion: 'AOEV',
    uploadVersion: 'AOE',
    share: 'AO',
    unshare: 'AO',
    delete: 'AO',
    createLink: 'AO',
    listLinks: 'AO',
    revokeLink: 'AO',
    restore: '',
    purge: '',
    seeTrashStub: '',
  },
  trashed: {
    view: 'AO',
    download: 'AO',
    listVersions: 'AO',
    downloadVersion: 'AO',
    uploadVersion: '',
    share: '',
    unshare: '',
    delete: '',
    createLink: '',
    listLinks: 'AO',
    revokeLink: '',
    restore: 'AO',
    purge: 'AO',
    seeTrashStub: 'AOEV',
  },
};

type Relation =
  | 'owner'
  | 'otherEditor'
  | 'directView'
  | 'directEdit'
  | 'groupView'
  | 'groupEdit'
  | 'viewPlusGroupEdit'
  | 'none';

const RELATIONS: Relation[] = [
  'owner',
  'otherEditor',
  'directView',
  'directEdit',
  'groupView',
  'groupEdit',
  'viewPlusGroupEdit',
  'none',
];

/** Raw level each relation should yield (before role cap). */
const RAW: Record<Relation, 'O' | 'E' | 'V' | ''> = {
  owner: 'O',
  otherEditor: '', // doc owned by another editor, shared with someone else, not with us
  directView: 'V',
  directEdit: 'E',
  groupView: 'V',
  groupEdit: 'E',
  viewPlusGroupEdit: 'E', // max(view, edit)
  none: '',
};

function expectedLetter(role: Role, rel: Relation): 'A' | 'O' | 'E' | 'V' | '' {
  if (role === 'admin') return 'A';
  const raw = RAW[rel];
  if (role === 'viewer') return raw === '' ? '' : 'V';
  return raw;
}

function fixture(role: Role, rel: Relation, state: DocState): { user: PolicyUser; doc: PolicyDoc } {
  const user: PolicyUser = { _id: id(), role, groupIds: [id(), id()] };
  const myGroup = user.groupIds[1]!;
  const stranger = id();
  const strangerGroup = id();
  const grants: PolicyDoc['grants'] = {
    owner: [{ principalId: stranger, level: 'edit' as const }],
    otherEditor: [
      { principalId: stranger, level: 'edit' as const },
      { principalId: strangerGroup, level: 'edit' as const },
    ],
    directView: [{ principalId: user._id, level: 'view' as const }],
    directEdit: [{ principalId: user._id, level: 'edit' as const }],
    groupView: [{ principalId: myGroup, level: 'view' as const }],
    groupEdit: [{ principalId: myGroup, level: 'edit' as const }],
    viewPlusGroupEdit: [
      { principalId: user._id, level: 'view' as const },
      { principalId: myGroup, level: 'edit' as const },
    ],
    none: [],
  }[rel];
  const doc: PolicyDoc = { ownerId: rel === 'owner' ? user._id : stranger, state, grants };
  return { user, doc };
}

const ROLES: Role[] = ['admin', 'editor', 'viewer'];
const STATES = ['active', 'trashed'] as const;

describe('policy matrix: role x relation x state x action', () => {
  const cases = ROLES.flatMap((role) =>
    RELATIONS.flatMap((rel) =>
      STATES.flatMap((state) => DOC_ACTIONS.map((action) => ({ role, rel, state, action }))),
    ),
  );

  it(`covers ${ROLES.length} x ${RELATIONS.length} x ${STATES.length} x ${DOC_ACTIONS.length} = ${cases.length} cases`, () => {
    expect(cases.length).toBe(3 * 8 * 2 * 14);
  });

  it.each(cases)('$role / $rel / $state / $action', ({ role, rel, state, action }) => {
    const { user, doc } = fixture(role, rel, state);
    const letter = expectedLetter(role, rel);
    const expected = letter !== '' && EXPECTED[state][action].includes(letter);
    expect(can(user, action, doc)).toBe(expected);
  });

  it.each(ROLES.flatMap((role) => RELATIONS.map((rel) => ({ role, rel }))))(
    'allowedActions matches can() for $role / $rel',
    ({ role, rel }) => {
      for (const state of STATES) {
        const { user, doc } = fixture(role, rel, state);
        expect(allowedActions(user, doc)).toEqual(DOC_ACTIONS.filter((a) => can(user, a, doc)));
      }
    },
  );
});

describe('policy: specific cases', () => {
  it('viewer with a direct edit grant gets view only', () => {
    const { user, doc } = fixture('viewer', 'directEdit', 'active');
    expect(effectiveLevel(user, doc)).toBe('view');
    expect(can(user, 'view', doc)).toBe(true);
    expect(can(user, 'download', doc)).toBe(true);
    expect(can(user, 'uploadVersion', doc)).toBe(false);
    expect(can(user, 'share', doc)).toBe(false);
  });

  it('viewer with an edit grant via group gets view only', () => {
    const { user, doc } = fixture('viewer', 'groupEdit', 'active');
    expect(effectiveLevel(user, doc)).toBe('view');
    expect(can(user, 'uploadVersion', doc)).toBe(false);
  });

  it('editor-owner demoted to viewer keeps ownerId but gets view only', () => {
    const { user, doc } = fixture('editor', 'owner', 'active');
    expect(can(user, 'delete', doc)).toBe(true);
    const demoted: PolicyUser = { ...user, role: 'viewer' };
    expect(effectiveLevel(demoted, doc)).toBe('view');
    expect(allowedActions(demoted, doc)).toEqual(['view', 'download', 'listVersions', 'downloadVersion']);
  });

  it('admin can do every action on any active or trashed doc, with no grant', () => {
    const { user, doc } = fixture('admin', 'none', 'active');
    for (const a of DOC_ACTIONS) expect(can(user, a, doc)).toBe(EXPECTED.active[a].includes('A'));
    const trashed = { ...doc, state: 'trashed' as const };
    for (const a of DOC_ACTIONS) expect(can(user, a, trashed)).toBe(EXPECTED.trashed[a].includes('A'));
  });

  it('trashed doc + grantee (view or edit) -> only seeTrashStub', () => {
    for (const rel of ['directView', 'directEdit', 'groupView', 'groupEdit'] as const) {
      for (const role of ['editor', 'viewer'] as const) {
        const { user, doc } = fixture(role, rel, 'trashed');
        expect(allowedActions(user, doc)).toEqual(['seeTrashStub']);
      }
    }
  });

  it("'uploading' and 'purging' docs are invisible to everyone, admins included", () => {
    for (const state of ['uploading', 'purging'] as const) {
      for (const role of ROLES) {
        const { user, doc } = fixture(role, 'owner', state);
        expect(allowedActions(user, doc)).toEqual([]);
        expect(isListed(user, doc)).toBe(false);
      }
    }
  });

  it('removing the user from a group removes the group grant immediately', () => {
    const { user, doc } = fixture('editor', 'groupEdit', 'active');
    expect(can(user, 'uploadVersion', doc)).toBe(true);
    const removed: PolicyUser = { ...user, groupIds: [user.groupIds[0]!] };
    expect(can(removed, 'view', doc)).toBe(false);
  });
});

describe('policy: denialStatus (404 vs 409)', () => {
  it('grantee/stranger refused -> 404 (invisible)', () => {
    expect(denialStatus(fixture('viewer', 'directView', 'active').user, 'delete', fixture('viewer', 'directView', 'active').doc)).toBe(404);
    const s = fixture('editor', 'none', 'active');
    expect(denialStatus(s.user, 'view', s.doc)).toBe(404);
    const g = fixture('editor', 'directEdit', 'trashed');
    expect(denialStatus(g.user, 'uploadVersion', g.doc)).toBe(404);
  });

  it('owner/admin on wrong state -> 409 (Hard case 8)', () => {
    for (const role of ['editor', 'admin'] as const) {
      const t = fixture(role, 'owner', 'trashed');
      expect(denialStatus(t.user, 'uploadVersion', t.doc)).toBe(409);
      expect(denialStatus(t.user, 'revokeLink', t.doc)).toBe(409);
      const a = fixture(role, 'owner', 'active');
      expect(denialStatus(a.user, 'restore', a.doc)).toBe(409);
    }
  });

  it('viewer-owner (capped) is not treated as owner -> 404', () => {
    const { user, doc } = fixture('viewer', 'owner', 'active');
    expect(denialStatus(user, 'delete', doc)).toBe(404);
  });
});

describe('policy: sharing limits', () => {
  it('admin may grant edit, editor-owner view only, others nothing', () => {
    const a = fixture('admin', 'none', 'active');
    expect(maxShareLevel(a.user, a.doc)).toBe('edit');
    const o = fixture('editor', 'owner', 'active');
    expect(maxShareLevel(o.user, o.doc)).toBe('view');
    const e = fixture('editor', 'directEdit', 'active');
    expect(maxShareLevel(e.user, e.doc)).toBeNull();
  });

  it('editor-owner cannot grant edit (Hard case 3)', () => {
    const o = fixture('editor', 'owner', 'active');
    expect(checkGrant(o.user, o.doc, 'edit', { principalType: 'user', role: 'editor' }).ok).toBe(false);
    expect(checkGrant(o.user, o.doc, 'view', { principalType: 'user', role: 'editor' }).ok).toBe(true);
  });

  it('direct edit to a viewer is rejected; edit to a group is allowed (Hard case 2)', () => {
    const a = fixture('admin', 'none', 'active');
    expect(checkGrant(a.user, a.doc, 'edit', { principalType: 'user', role: 'viewer' })).toEqual({
      ok: false,
      reason: 'Viewers can only be given view access',
    });
    expect(checkGrant(a.user, a.doc, 'edit', { principalType: 'group' }).ok).toBe(true);
  });
});

describe('policy: global actions', () => {
  it.each([
    ['admin', true, true, true],
    ['editor', true, false, false],
    ['viewer', false, false, false],
  ] as const)('%s: createDocument=%s manageUsers=%s manageGroups=%s', (role, create, users, groups) => {
    expect(canGlobal({ role }, 'createDocument')).toBe(create);
    expect(canGlobal({ role }, 'manageUsers')).toBe(users);
    expect(canGlobal({ role }, 'manageGroups')).toBe(groups);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import request from 'supertest';
import { DocumentModel, Group, User, type DocState } from '../src/models/index.js';
import { isListed, visibleDocsFilter, type PolicyUser } from '../src/authz/policy.js';
import { DEMO_PASSWORD, seedUsers } from '../src/seed.js';
import { startTestEnv, type TestEnv } from './helpers.js';

let env: TestEnv;
const users: Record<string, PolicyUser> = {};
const docIds: Record<string, Types.ObjectId> = {};

async function makeDoc(
  key: string,
  ownerId: Types.ObjectId,
  state: DocState,
  grants: { principalType: 'user' | 'group'; principalId: Types.ObjectId; level: 'view' | 'edit' }[] = [],
  type: 'pdf' | 'csv' | 'txt' = 'txt',
) {
  const d = await DocumentModel.create({
    filename: `${key.toUpperCase()}.${type}`,
    ownerId,
    type,
    state,
    grants: grants.map((g) => ({ ...g, grantedBy: ownerId })),
    deletedAt: state === 'trashed' ? new Date() : null,
  });
  docIds[key] = d._id;
}

async function reloadUser(username: string): Promise<PolicyUser> {
  const u = await User.findOne({ username }).lean();
  if (!u) throw new Error(username);
  return { _id: u._id, role: u.role, groupIds: u.groupIds };
}

beforeAll(async () => {
  env = await startTestEnv();
  await seedUsers();
  for (const name of ['alice', 'bob', 'charlie', 'david']) users[name] = await reloadUser(name);
  const { alice, bob, charlie, david } = users as Required<typeof users> & Record<string, PolicyUser>;

  const team = await Group.create({ name: 'team', createdBy: alice!._id });
  await User.updateMany({ username: { $in: ['charlie', 'david'] } }, { $addToSet: { groupIds: team._id } });
  users.charlie = await reloadUser('charlie');
  users.david = await reloadUser('david');

  await makeDoc('bobPrivate', bob!._id, 'active');
  await makeDoc('bobToDavidView', bob!._id, 'active', [{ principalType: 'user', principalId: david!._id, level: 'view' }]);
  await makeDoc('bobToTeamEdit', bob!._id, 'active', [{ principalType: 'group', principalId: team._id, level: 'edit' }], 'csv');
  await makeDoc('charliePrivate', charlie!._id, 'active', [], 'pdf');
  await makeDoc('bobTrashedToDavid', bob!._id, 'trashed', [{ principalType: 'user', principalId: david!._id, level: 'view' }]);
  await makeDoc('charlieTrashedToTeam', charlie!._id, 'trashed', [{ principalType: 'group', principalId: team._id, level: 'view' }]);
  await makeDoc('bobUploading', bob!._id, 'uploading');
  await makeDoc('bobPurging', bob!._id, 'purging', [{ principalType: 'user', principalId: david!._id, level: 'view' }]);
  await makeDoc('aliceOwn', alice!._id, 'active');
});
afterAll(async () => env.stop());

describe('Document model', () => {
  it('saving a Document sets filenameLower (pre-validate hook)', async () => {
    const d = await DocumentModel.create({
      filename: 'Quarterly REPORT.PDF',
      ownerId: users.bob!._id,
      type: 'pdf',
    });
    expect(d.filenameLower).toBe('quarterly report.pdf');
    expect(d.state).toBe('active');
    await DocumentModel.deleteOne({ _id: d._id });
  });
});

describe('visibleDocsFilter matches can() for list and count', () => {
  it.each(['alice', 'bob', 'charlie', 'david'])('%s', async (name) => {
    const user = users[name]!;
    const all = await DocumentModel.find().lean();
    const expected = all.filter((d) => isListed(user, d)).map((d) => String(d._id)).sort();

    const listed = (await DocumentModel.find(visibleDocsFilter(user)).select({ _id: 1 }).lean())
      .map((d) => String(d._id))
      .sort();
    const count = await DocumentModel.countDocuments(visibleDocsFilter(user));

    expect(listed).toEqual(expected);
    expect(count).toBe(expected.length);
  });

  it('spot-checks the expected visibility per user', async () => {
    const names = async (u: PolicyUser) => {
      const rows = await DocumentModel.find(visibleDocsFilter(u)).select({ _id: 1 }).lean();
      const byId = new Map(Object.entries(docIds).map(([k, v]) => [String(v), k]));
      return rows.map((r) => byId.get(String(r._id))).sort();
    };
    expect(await names(users.david!)).toEqual(
      ['bobToDavidView', 'bobToTeamEdit', 'bobTrashedToDavid', 'charlieTrashedToTeam'].sort(),
    );
    expect(await names(users.charlie!)).toEqual(
      ['bobToTeamEdit', 'charliePrivate', 'charlieTrashedToTeam'].sort(),
    );
    // Never visible to anyone: 'uploading' / 'purging'.
    expect(await names(users.alice!)).not.toContain('bobUploading');
    expect(await names(users.alice!)).not.toContain('bobPurging');
  });

  it('ANDing a type filter never widens the result', async () => {
    const user = users.david!;
    const filter = { $and: [visibleDocsFilter(user), { type: 'csv' }] };
    const rows = await DocumentModel.find(filter).lean();
    expect(rows.map((r) => r.filename)).toEqual(['BOBTOTEAMEDIT.csv']);
  });
});

describe('GET /api/docs/:id through docRoute + loadDocOr404', () => {
  async function login(username: string) {
    const agent = request.agent(env.app);
    await agent.post('/api/login').send({ username, password: DEMO_PASSWORD }).expect(200);
    return agent;
  }

  it('invalid id, random id and someone else’s doc return the identical 404 body', async () => {
    const charlie = await login('charlie');
    const a = await charlie.get('/api/docs/not-an-id');
    const b = await charlie.get(`/api/docs/${new Types.ObjectId()}`);
    const c = await charlie.get(`/api/docs/${docIds.bobPrivate}`);
    const d = await charlie.get('/api/docs/aaaaaaaaaaaa'); // 12 chars: valid for mongoose, not for us
    for (const r of [a, b, c, d]) expect(r.status).toBe(404);
    expect(new Set([a, b, c, d].map((r) => JSON.stringify(r.body))).size).toBe(1);
  });

  it('unauthenticated -> 401', async () => {
    await request(env.app).get(`/api/docs/${docIds.bobPrivate}`).expect(401);
  });

  it('owner gets the doc with allowedActions', async () => {
    const bob = await login('bob');
    const res = await bob.get(`/api/docs/${docIds.bobToTeamEdit}`).expect(200);
    expect(res.body.doc.allowedActions).toContain('delete');
    expect(res.body.doc.grants).toHaveLength(1);
  });

  it('group-edit grantee gets the doc without the grants list', async () => {
    const charlie = await login('charlie');
    const res = await charlie.get(`/api/docs/${docIds.bobToTeamEdit}`).expect(200);
    expect(res.body.doc.allowedActions).toEqual(['view', 'download', 'listVersions', 'downloadVersion', 'uploadVersion']);
    expect(res.body.doc.grants).toBeUndefined();
  });

  it('viewer in the edit group is capped to view', async () => {
    const david = await login('david');
    const res = await david.get(`/api/docs/${docIds.bobToTeamEdit}`).expect(200);
    expect(res.body.doc.allowedActions).not.toContain('uploadVersion');
  });

  it('trashed doc: grantee gets 404 on direct request, owner gets it', async () => {
    const david = await login('david');
    await david.get(`/api/docs/${docIds.bobTrashedToDavid}`).expect(404);
    const bob = await login('bob');
    const res = await bob.get(`/api/docs/${docIds.bobTrashedToDavid}`).expect(200);
    expect(res.body.doc.allowedActions).toEqual(
      expect.arrayContaining(['view', 'restore', 'purge', 'seeTrashStub']),
    );
  });

  it('role change is felt on the very next request', async () => {
    const charlie = await login('charlie');
    await charlie.get(`/api/docs/${docIds.charliePrivate}`).expect(200);
    await User.updateOne({ username: 'charlie' }, { $set: { role: 'viewer' } });
    const res = await charlie.get(`/api/docs/${docIds.charliePrivate}`).expect(200);
    expect(res.body.doc.allowedActions).toEqual(['view', 'download', 'listVersions', 'downloadVersion']);
    await User.updateOne({ username: 'charlie' }, { $set: { role: 'editor' } });
  });

  it('group removal is felt on the very next request', async () => {
    const charlie = await login('charlie');
    await charlie.get(`/api/docs/${docIds.bobToTeamEdit}`).expect(200);
    const team = await Group.findOne({ name: 'team' }).lean();
    await User.updateOne({ username: 'charlie' }, { $pull: { groupIds: team!._id } });
    await charlie.get(`/api/docs/${docIds.bobToTeamEdit}`).expect(404);
    await User.updateOne({ username: 'charlie' }, { $addToSet: { groupIds: team!._id } });
  });
});

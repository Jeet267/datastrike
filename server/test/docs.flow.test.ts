import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Types } from 'mongoose';
import { DocumentModel, ShareLink, User, Version } from '../src/models/index.js';
import { DEMO_PASSWORD, seedUsers } from '../src/seed.js';
import { runJanitor } from '../src/jobs/janitor.js';
import { storagePaths } from '../src/storage/paths.js';
import { startTestEnv, type TestEnv } from './helpers.js';

type Agent = ReturnType<typeof request.agent>;

let env: TestEnv;
const as: Record<'alice' | 'bob' | 'charlie' | 'david', Agent> = {} as never;
const ids: Record<string, string> = {};

const DAY = 24 * 60 * 60 * 1000;

async function login(username: string): Promise<Agent> {
  const agent = request.agent(env.app);
  await agent.post('/api/login').send({ username, password: DEMO_PASSWORD }).expect(200);
  return agent;
}

function upload(agent: Agent, filename: string, content: string | Buffer, url = '/api/docs') {
  return agent.post(url).attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content), filename);
}

async function newDoc(agent: Agent, name = 'notes.txt', content = 'hello'): Promise<string> {
  const res = await upload(agent, name, content).expect(201);
  return res.body.doc._id as string;
}

async function setRole(username: string, role: 'admin' | 'editor' | 'viewer') {
  const id = ids[username]!;
  await as.alice.patch(`/api/users/${id}/role`).send({ role }).expect(200);
}

async function filesUnder(dir: string): Promise<string[]> {
  return (await fs.readdir(dir).catch(() => [])).sort();
}

beforeAll(async () => {
  env = await startTestEnv();
  await seedUsers();
  for (const u of await User.find().lean()) ids[u.username] = String(u._id);
  as.alice = await login('alice');
  as.bob = await login('bob');
  as.charlie = await login('charlie');
  as.david = await login('david');
});
afterAll(async () => env.stop());

describe('upload validation', () => {
  it('accepts a valid TXT, CSV and PDF and returns allowedActions', async () => {
    const txt = await upload(as.bob, 'a.txt', 'plain text').expect(201);
    expect(txt.body.doc).toMatchObject({ filename: 'a.txt', type: 'txt', size: 10, ownerName: 'Bob' });
    expect(txt.body.doc.allowedActions).toContain('delete');
    await upload(as.bob, 'b.csv', 'a,b\n1,2\n').expect(201);
    await upload(as.bob, 'c.pdf', '%PDF-1.7\n...').expect(201);
  });

  it('rejects a bad type with a clear 400', async () => {
    const exe = await upload(as.bob, 'run.exe', 'MZ...').expect(400);
    expect(exe.body.error).toBe('Only PDF, CSV and TXT files are allowed.');
    const fakePdf = await upload(as.bob, 'fake.pdf', 'not really a pdf').expect(400);
    expect(fakePdf.body.error).toMatch(/not a valid PDF/);
    const binaryTxt = await upload(as.bob, 'bin.txt', Buffer.from([0x68, 0x00, 0x69])).expect(400);
    expect(binaryTxt.body.error).toMatch(/not a valid TXT/);
    const latin1 = await upload(as.bob, 'l.csv', Buffer.from([0x63, 0xe9, 0x0a])).expect(400);
    expect(latin1.body.error).toMatch(/UTF-8/);
  });

  it('rejects a 6 MB file with 413', async () => {
    const res = await upload(as.bob, 'big.txt', Buffer.alloc(6 * 1024 * 1024, 'a'));
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/5 MB/);
  });

  it('viewer upload -> 403', async () => {
    await upload(as.david, 'v.txt', 'x').expect(403);
  });

  it('leaves nothing in tmp after successes and failures', async () => {
    expect(await filesUnder(storagePaths(env.storageDir).tmp)).toEqual([]);
  });
});

describe('versions', () => {
  it('two concurrent version uploads get distinct numbers, both files exist, no orphans', async () => {
    const docId = await newDoc(as.bob, 'race.txt', 'v1');
    const [r1, r2] = await Promise.all([
      upload(as.bob, 'race.txt', 'second upload', `/api/docs/${docId}/versions`),
      upload(as.bob, 'race.txt', 'third upload!!', `/api/docs/${docId}/versions`),
    ]);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect([r1.body.version.number, r2.body.version.number].sort()).toEqual([2, 3]);

    const list = await as.bob.get(`/api/docs/${docId}/versions`).expect(200);
    expect(list.body.items.map((v: { number: number }) => v.number)).toEqual([3, 2, 1]);
    expect(list.body.items[0]).toMatchObject({ uploadedByName: 'Bob', current: true });

    const doc = await DocumentModel.findById(docId).lean();
    expect(doc!.current!.number).toBe(3);

    // Every version row points at a real file, and every file has a row.
    const rows = await Version.find({ docId }).lean();
    const onDisk = await filesUnder(path.join(storagePaths(env.storageDir).objects, docId));
    expect(onDisk).toEqual(rows.map((r) => String(r._id)).sort());
    expect(await filesUnder(storagePaths(env.storageDir).tmp)).toEqual([]);

    // Each version downloads its own bytes.
    const v2 = rows.find((r) => r.number === 2)!;
    const expected2 = v2.size === 'second upload'.length ? 'second upload' : 'third upload!!';
    const dl = await as.bob.get(`/api/docs/${docId}/versions/2/download`).expect(200);
    expect(dl.text).toBe(expected2);
    expect(dl.headers['content-disposition']).toMatch(/^attachment;/);
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
  });

  it('a new version must match the document type', async () => {
    const docId = await newDoc(as.bob, 't.txt');
    const res = await upload(as.bob, 'x.pdf', '%PDF-1.4', `/api/docs/${docId}/versions`).expect(400);
    expect(res.body.error).toMatch(/must be a TXT/);
  });
});

describe('authorization over HTTP', () => {
  it('Charlie guessing Bob’s id gets the same 404 everywhere', async () => {
    const bobDoc = await newDoc(as.bob, 'secret.txt', 'top secret');
    const attempts = [
      as.charlie.get(`/api/docs/${bobDoc}`),
      as.charlie.get(`/api/docs/${bobDoc}/download`),
      as.charlie.get(`/api/docs/${bobDoc}/versions`),
      as.charlie.get(`/api/docs/${bobDoc}/versions/1/download`),
      upload(as.charlie, 'secret.txt', 'overwrite', `/api/docs/${bobDoc}/versions`),
      as.charlie.post(`/api/docs/${bobDoc}/grants`).send({ principalType: 'user', principalId: ids.charlie, level: 'view' }),
      as.charlie.delete(`/api/docs/${bobDoc}`),
      as.charlie.post(`/api/docs/${bobDoc}/links`).send({ ttl: '1h' }),
      as.charlie.get(`/api/docs/${new Types.ObjectId()}`),
    ];
    const results = await Promise.all(attempts);
    for (const r of results) {
      expect(r.status).toBe(404);
      expect(r.body).toEqual({ error: 'Document not found' });
    }
    const list = await as.charlie.get('/api/docs?q=secret').expect(200);
    expect(list.body.items).toEqual([]);
    expect(list.body.total).toBe(0);
  });

  it('role change is felt on the next request with the same cookie', async () => {
    const docId = await newDoc(as.bob, 'mine.txt');
    await setRole('bob', 'viewer');
    try {
      await upload(as.bob, 'n.txt', 'x').expect(403);
      await as.bob.delete(`/api/docs/${docId}`).expect(404);
      const got = await as.bob.get(`/api/docs/${docId}`).expect(200);
      expect(got.body.doc.allowedActions).toEqual(['view', 'download', 'listVersions', 'downloadVersion']);
    } finally {
      await setRole('bob', 'editor');
    }
    await as.bob.get(`/api/docs/${docId}`).expect(200);
  });

  it('group removal -> 404 straight away', async () => {
    const g = await as.alice.post('/api/groups').send({ name: 'finance' }).expect(201);
    const groupId = g.body.group._id as string;
    await as.alice.post(`/api/groups/${groupId}/members`).send({ userId: ids.charlie }).expect(204);

    const docId = await newDoc(as.bob, 'budget.csv', 'q,amount\n1,2\n');
    await as.bob.post(`/api/docs/${docId}/grants`).send({ principalType: 'group', principalId: groupId, level: 'view' }).expect(201);
    await as.charlie.get(`/api/docs/${docId}`).expect(200);

    await as.alice.delete(`/api/groups/${groupId}/members/${ids.charlie}`).expect(204);
    await as.charlie.get(`/api/docs/${docId}`).expect(404);
    const list = await as.charlie.get('/api/docs?q=budget').expect(200);
    expect(list.body.total).toBe(0);
  });

  it('sharing caps: editor cannot grant edit; nobody can give a viewer direct edit', async () => {
    const docId = await newDoc(as.bob, 'cap.txt');
    const e = await as.bob.post(`/api/docs/${docId}/grants`).send({ principalType: 'user', principalId: ids.charlie, level: 'edit' }).expect(400);
    expect(e.body.error).toBe('Editors can only give view access');
    const v = await as.alice.post(`/api/docs/${docId}/grants`).send({ principalType: 'user', principalId: ids.david, level: 'edit' }).expect(400);
    expect(v.body.error).toBe('Viewers can only be given view access');
  });

  it('admin-only routes return 403 to editors', async () => {
    await as.bob.get('/api/groups').expect(403);
    await as.bob.patch(`/api/users/${ids.charlie}/role`).send({ role: 'admin' }).expect(403);
  });
});

describe('trash and restore', () => {
  it('grantee sees the stub but download is 404; restore keeps grants and versions', async () => {
    const docId = await newDoc(as.bob, 'plan.txt', 'v1');
    await upload(as.bob, 'plan.txt', 'v2', `/api/docs/${docId}/versions`).expect(201);
    await as.bob.post(`/api/docs/${docId}/grants`).send({ principalType: 'user', principalId: ids.david, level: 'view' }).expect(201);
    await as.david.get(`/api/docs/${docId}/download`).expect(200);
    const before = await DocumentModel.findById(docId).lean();

    await as.bob.delete(`/api/docs/${docId}`).expect(200);

    const list = await as.david.get('/api/docs?q=plan').expect(200);
    expect(list.body.items).toHaveLength(1);
    const stub = list.body.items[0];
    expect(stub).toMatchObject({ _id: docId, filename: 'plan.txt', state: 'trashed', stub: true, deletedByName: 'Bob' });
    expect(stub.deletedAt).toBeTruthy();
    expect(stub.size).toBeUndefined();
    expect(stub.allowedActions).toEqual(['seeTrashStub']);

    await as.david.get(`/api/docs/${docId}/download`).expect(404);
    await as.david.get(`/api/docs/${docId}/versions`).expect(404);

    // Owner: not in the main list, but in Trash with full access.
    expect((await as.bob.get('/api/docs?q=plan')).body.total).toBe(0);
    const trash = await as.bob.get('/api/trash').expect(200);
    expect(trash.body.items.map((d: { _id: string }) => d._id)).toContain(docId);
    await as.bob.get(`/api/docs/${docId}/download`).expect(200);
    const upload409 = await upload(as.bob, 'plan.txt', 'v3', `/api/docs/${docId}/versions`).expect(409);
    expect(upload409.body.error).toMatch(/Restore it first/);

    await as.bob.post(`/api/docs/${docId}/restore`).expect(200);
    const after = await DocumentModel.findById(docId).lean();
    expect(after!.grants.map((g) => [String(g.principalId), g.level])).toEqual(
      before!.grants.map((g) => [String(g.principalId), g.level]),
    );
    expect(after!.current!.number).toBe(2);
    expect(await Version.countDocuments({ docId })).toBe(2);
    const dl = await as.david.get(`/api/docs/${docId}/download`).expect(200);
    expect(dl.text).toBe('v2');
  });

  it('restore and purge cannot both win', async () => {
    const docId = await newDoc(as.bob, 'race2.txt');
    await as.bob.delete(`/api/docs/${docId}`).expect(200);
    const [restore, purge] = await Promise.all([
      as.bob.post(`/api/docs/${docId}/restore`),
      as.bob.delete(`/api/docs/${docId}/purge`),
    ]);
    const statuses = [restore.status, purge.status].sort();
    expect(statuses.filter((s) => s === 200 || s === 204)).toHaveLength(1);
  });

  it('janitor purges after 7 days and the files are gone', async () => {
    const docId = await newDoc(as.bob, 'old.txt', 'bye');
    await as.bob.post(`/api/docs/${docId}/links`).send({ ttl: '24h' }).expect(201);
    await as.bob.delete(`/api/docs/${docId}`).expect(200);
    const dir = path.join(storagePaths(env.storageDir).objects, docId);
    expect(await filesUnder(dir)).toHaveLength(1);

    const sixDays = await runJanitor({ storageDir: env.storageDir, now: () => new Date(Date.now() + 6 * DAY) });
    expect(sixDays.purged).toBe(0);
    expect(await DocumentModel.exists({ _id: docId })).toBeTruthy();

    const later = await runJanitor({ storageDir: env.storageDir, now: () => new Date(Date.now() + 7 * DAY + 60_000) });
    expect(later.purged).toBeGreaterThanOrEqual(1);
    expect(await DocumentModel.exists({ _id: docId })).toBeNull();
    expect(await Version.countDocuments({ docId })).toBe(0);
    expect(await ShareLink.countDocuments({ docId })).toBe(0);
    await expect(fs.access(dir)).rejects.toThrow();
  });

  it('janitor resumes a doc stuck in purging and sweeps old orphan files only', async () => {
    const stuckId = await newDoc(as.bob, 'stuck.txt');
    await DocumentModel.updateOne({ _id: stuckId }, { $set: { state: 'purging' } });

    const keptId = await newDoc(as.bob, 'kept.txt');
    const orphanDir = path.join(storagePaths(env.storageDir).objects, String(new Types.ObjectId()));
    await fs.mkdir(orphanDir, { recursive: true });
    await fs.writeFile(path.join(orphanDir, String(new Types.ObjectId())), 'orphan');

    const fresh = await runJanitor({ storageDir: env.storageDir });
    expect(fresh.resumed).toBe(1);
    expect(fresh.orphansRemoved).toBe(0); // younger than 1 hour: could be an upload in flight
    expect(await DocumentModel.exists({ _id: stuckId })).toBeNull();

    const twoHoursLater = await runJanitor({ storageDir: env.storageDir, now: () => new Date(Date.now() + 2 * 60 * 60 * 1000) });
    expect(twoHoursLater.orphansRemoved).toBe(1);
    await expect(fs.access(orphanDir)).rejects.toThrow();
    await as.bob.get(`/api/docs/${keptId}/download`).expect(200); // referenced files untouched
  });
});

describe('temporary links', () => {
  async function createLink(agent: Agent, docId: string) {
    const res = await agent.post(`/api/docs/${docId}/links`).send({ ttl: '15m' }).expect(201);
    expect(res.body.url).toMatch(/^\/s\/[A-Za-z0-9_-]{43}$/);
    return { token: (res.body.url as string).slice(3), linkId: res.body._id as string };
  }
  const anon = () => request(env.app);

  it('OK -> 410 after expiry -> 410 after revoke -> 410 after the creator is demoted', async () => {
    const docId = await newDoc(as.bob, 'shared.txt', 'link content');

    // OK
    const a = await createLink(as.bob, docId);
    const meta = await anon().get(`/api/public/links/${a.token}`).expect(200);
    expect(meta.body).toMatchObject({ filename: 'shared.txt', type: 'txt', size: 12 });
    expect(meta.body.expiresInSeconds).toBeGreaterThan(14 * 60);
    const content = await anon().get(`/api/public/links/${a.token}/content`).expect(200);
    expect(content.text).toBe('link content');
    expect(content.headers['content-disposition']).toMatch(/^inline;/);
    expect(content.headers['cache-control']).toMatch(/no-store/);
    expect(content.headers['x-content-type-options']).toBe('nosniff');
    // Only the hash is stored.
    expect(await ShareLink.exists({ tokenHash: a.token })).toBeNull();
    const listed = await as.bob.get(`/api/docs/${docId}/links`).expect(200);
    expect(listed.body.items.map((l: { _id: string }) => l._id)).toContain(a.linkId);

    // Expired
    await ShareLink.updateOne({ _id: a.linkId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const gone = await anon().get(`/api/public/links/${a.token}`).expect(410);
    expect(gone.body.error).toBe('This link has expired or is no longer available.');
    await anon().get(`/api/public/links/${a.token}/content`).expect(410);
    expect((await as.bob.get(`/api/docs/${docId}/links`)).body.items.map((l: { _id: string }) => l._id)).not.toContain(a.linkId);

    // Revoked
    const b = await createLink(as.bob, docId);
    await anon().get(`/api/public/links/${b.token}`).expect(200);
    await as.bob.delete(`/api/docs/${docId}/links/${b.linkId}`).expect(204);
    await anon().get(`/api/public/links/${b.token}/content`).expect(410);

    // Creator demoted
    const c = await createLink(as.bob, docId);
    await anon().get(`/api/public/links/${c.token}`).expect(200);
    await setRole('bob', 'viewer');
    try {
      await anon().get(`/api/public/links/${c.token}`).expect(410);
    } finally {
      await setRole('bob', 'editor');
    }

    // Trashed doc -> 410 as well; unknown and malformed tokens -> same 410.
    const d = await createLink(as.bob, docId);
    await as.bob.delete(`/api/docs/${docId}`).expect(200);
    await anon().get(`/api/public/links/${d.token}`).expect(410);
    await anon().get(`/api/public/links/${'x'.repeat(43)}`).expect(410);
    await anon().get('/api/public/links/short').expect(410);
  });

  it('a token cannot reach other docs', async () => {
    const mine = await newDoc(as.bob, 'linked.txt', 'AAA');
    const other = await newDoc(as.bob, 'other.txt', 'BBB');
    const { token } = await createLink(as.bob, mine);

    const content = await anon().get(`/api/public/links/${token}/content?docId=${other}`).expect(200);
    expect(content.text).toBe('AAA');
    await anon().get(`/api/public/links/${token}/versions`).expect(404);
    // The client normalises this to /api/public/links/docs/<other>: no such route.
    await anon().get(`/api/public/links/${token}/content/../../docs/${other}`).expect(404);
    await anon().get(`/api/docs/${other}`).expect(401);
    await anon().get('/api/docs').expect(401);
    await anon().post(`/api/public/links/${token}`).expect(404);
    expect(content.headers['set-cookie']).toBeUndefined(); // no session is ever created
  });
});

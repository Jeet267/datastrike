import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { User } from '../src/models/User.js';
import { DEMO_PASSWORD, seedUsers } from '../src/seed.js';
import { startTestEnv, type TestEnv } from './helpers.js';

let env: TestEnv;

beforeAll(async () => {
  env = await startTestEnv();
  await seedUsers();
});
afterAll(async () => env.stop());

describe('auth', () => {
  it('seed is idempotent', async () => {
    await seedUsers();
    expect(await User.countDocuments()).toBe(4);
  });

  it('GET /api/me without a session is 401', async () => {
    await request(env.app).get('/api/me').expect(401);
  });

  it('rejects a wrong password and an unknown user with the same 401', async () => {
    const a = await request(env.app).post('/api/login').send({ username: 'bob', password: 'nope' });
    const b = await request(env.app).post('/api/login').send({ username: 'nobody', password: 'nope' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body).toEqual(b.body);
  });

  it('rejects a malformed body with 400', async () => {
    await request(env.app).post('/api/login').send({ username: 'bob' }).expect(400);
    await request(env.app).post('/api/login').send({ username: ['bob'], password: {} }).expect(400);
  });

  it('logs in, returns the user from /api/me, and logs out', async () => {
    const agent = request.agent(env.app);
    const login = await agent.post('/api/login').send({ username: 'Bob', password: DEMO_PASSWORD }).expect(200);
    expect(login.body).toMatchObject({ username: 'bob', role: 'editor' });
    expect(login.body.passwordHash).toBeUndefined();

    const me = await agent.get('/api/me').expect(200);
    expect(Object.keys(me.body).sort()).toEqual(['_id', 'displayName', 'role', 'username']);
    expect(me.body.username).toBe('bob');

    await agent.post('/api/logout').expect(204);
    await agent.get('/api/me').expect(401);
  });

  it('reloads the role on every request (role change felt without re-login)', async () => {
    const agent = request.agent(env.app);
    await agent.post('/api/login').send({ username: 'charlie', password: DEMO_PASSWORD }).expect(200);
    expect((await agent.get('/api/me')).body.role).toBe('editor');

    await User.updateOne({ username: 'charlie' }, { $set: { role: 'viewer' } });
    expect((await agent.get('/api/me')).body.role).toBe('viewer');

    await User.updateOne({ username: 'charlie' }, { $set: { role: 'editor' } });
  });

  it('a session for a deleted user is 401', async () => {
    const agent = request.agent(env.app);
    await agent.post('/api/login').send({ username: 'david', password: DEMO_PASSWORD }).expect(200);
    await User.deleteOne({ username: 'david' });
    await agent.get('/api/me').expect(401);
    await seedUsers();
  });
});

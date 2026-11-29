import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import express, { Router } from 'express';
import { createApp } from '../src/app.js';
import { AUTHZ_MARK } from '../src/middleware/loadDocOr404.js';
import { REQUIRE_ACTION_MARK } from '../src/middleware/requireAction.js';

/**
 * Route inventory: walks the real Express app and fails if any route can be
 * reached without the right middleware. Grows automatically as routes are added.
 */

interface RouteInfo {
  method: string;
  path: string;
  handlers: { name: string; authzAction?: string; requireAction?: string }[];
}

type Layer = {
  route?: { path: string; methods: Record<string, boolean>; stack: { handle: unknown }[] };
  name?: string;
  handle: { stack?: Layer[] } & Record<symbol, unknown>;
};

function collectRoutes(app: express.Express): RouteInfo[] {
  const out: RouteInfo[] = [];
  const walk = (stack: Layer[]) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          out.push({
            method: method.toUpperCase(),
            path: layer.route.path,
            handlers: layer.route.stack.map((s) => {
              const h = s.handle as { name: string } & Record<symbol, unknown>;
              return {
                name: h.name,
                authzAction: h[AUTHZ_MARK] as string | undefined,
                requireAction: h[REQUIRE_ACTION_MARK] as string | undefined,
              };
            }),
          });
        }
      } else if (layer.name === 'router' && layer.handle.stack) {
        walk(layer.handle.stack);
      }
    }
  };
  // Express 4: app._router.stack
  walk((app as unknown as { _router: { stack: Layer[] } })._router.stack);
  return out;
}

/** Routes that are reachable without a signed-in user. Keep this list short. */
const PUBLIC_ROUTES = new Set(['POST /login', 'POST /logout']);
const isPublicLinkRoute = (path: string) => path.startsWith('/public/');

function violations(routes: RouteInfo[]): string[] {
  const problems: string[] = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    const names = r.handlers.map((h) => h.name);

    if (/^\/docs\/:id(\/|$)/.test(r.path)) {
      const authzIdx = r.handlers.findIndex((h) => h.authzAction);
      const userIdx = names.indexOf('loadUser');
      if (userIdx === -1) problems.push(`${key}: missing loadUser`);
      if (authzIdx === -1) problems.push(`${key}: missing loadDocOr404`);
      else if (userIdx > authzIdx) problems.push(`${key}: loadDocOr404 runs before loadUser`);
      if (authzIdx !== -1 && authzIdx === r.handlers.length - 1) problems.push(`${key}: no handler after authz`);
      continue;
    }

    if (isPublicLinkRoute(r.path)) {
      if (!names.includes('loadLinkOr410')) problems.push(`${key}: missing loadLinkOr410`);
      if (r.method !== 'GET') problems.push(`${key}: public routes must be GET only`);
      continue;
    }
    if (PUBLIC_ROUTES.has(key)) continue;
    if (!names.includes('loadUser')) problems.push(`${key}: missing loadUser`);
  }
  return problems;
}

describe('route inventory', () => {
  // multer creates <storageDir>/tmp when the router is built, so use a real temp dir.
  const app = createApp({ sessionSecret: 'x', storageDir: fs.mkdtempSync(path.join(os.tmpdir(), 'inv-')) });
  const routes = collectRoutes(app);

  it('finds every route in the agreed API contract', () => {
    const keys = routes.map((r) => `${r.method} ${r.path}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        'POST /login',
        'POST /logout',
        'GET /me',
        'GET /docs',
        'POST /docs',
        'GET /docs/:id',
        'GET /docs/:id/download',
        'GET /docs/:id/versions',
        'GET /docs/:id/versions/:n/download',
        'POST /docs/:id/versions',
        'POST /docs/:id/grants',
        'DELETE /docs/:id/grants/:principalId',
        'DELETE /docs/:id',
        'POST /docs/:id/restore',
        'DELETE /docs/:id/purge',
        'GET /trash',
        'POST /docs/:id/links',
        'GET /docs/:id/links',
        'DELETE /docs/:id/links/:linkId',
        'GET /public/links/:token',
        'GET /public/links/:token/content',
        'GET /users',
        'PATCH /users/:id/role',
        'GET /groups',
        'POST /groups',
        'DELETE /groups/:id',
        'POST /groups/:id/members',
        'DELETE /groups/:id/members/:userId',
      ]),
    );
  });

  it('every /docs/:id route runs loadUser then loadDocOr404(action) before its handler; every other non-public route runs loadUser', () => {
    expect(violations(routes)).toEqual([]);
  });

  it('lists the authz action of every /docs/:id route (snapshot of the contract)', () => {
    const docRoutes = routes
      .filter((r) => r.path.startsWith('/docs/:id'))
      .map((r) => `${r.method} ${r.path} -> ${r.handlers.find((h) => h.authzAction)?.authzAction}`);
    expect(docRoutes.sort()).toEqual(
      [
        'GET /docs/:id -> view',
        'GET /docs/:id/download -> download',
        'GET /docs/:id/versions -> listVersions',
        'GET /docs/:id/versions/:n/download -> downloadVersion',
        'POST /docs/:id/versions -> uploadVersion',
        'POST /docs/:id/grants -> share',
        'DELETE /docs/:id/grants/:principalId -> unshare',
        'DELETE /docs/:id -> delete',
        'POST /docs/:id/restore -> restore',
        'DELETE /docs/:id/purge -> purge',
        'POST /docs/:id/links -> createLink',
        'GET /docs/:id/links -> listLinks',
        'DELETE /docs/:id/links/:linkId -> revokeLink',
      ].sort(),
    );
  });

  it('admin routes are guarded by requireAction', () => {
    const adminRoutes = routes.filter((r) => /^\/(groups|users\/:id\/role)/.test(r.path));
    expect(adminRoutes.length).toBe(6);
    for (const r of adminRoutes) {
      const actions = r.handlers.map((h) => h.requireAction).filter(Boolean);
      expect(actions, `${r.method} ${r.path}`).toEqual([r.path.startsWith('/groups') ? 'manageGroups' : 'manageUsers']);
    }
  });

  it('self-test: the checker catches a route registered without docRoute', () => {
    const bad = express();
    const r = Router();
    r.get('/docs/:id/sneaky', (_req, res) => res.end());
    r.get('/users', (_req, res) => res.end());
    bad.use('/api', r);
    expect(violations(collectRoutes(bad))).toEqual([
      'GET /docs/:id/sneaky: missing loadUser',
      'GET /docs/:id/sneaky: missing loadDocOr404',
      'GET /users: missing loadUser',
    ]);
  });
});

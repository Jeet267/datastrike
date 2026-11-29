import type { Router } from 'express';
import type { DocAction } from '../authz/policy.js';
import { loadUser } from '../middleware/loadUser.js';
import { loadDocOr404 } from '../middleware/loadDocOr404.js';
import { asyncHandler, type AsyncHandler } from './asyncHandler.js';

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
type DocPath = `/docs/:id${'' | `/${string}`}`;

/**
 * The ONLY way to register a /docs/:id route. Always inserts
 * loadUser -> loadDocOr404(action) before the handlers, so a route cannot skip authz.
 * `action` is required and typed: no default, no way to opt out.
 * Extra handlers (e.g. multer) run AFTER authorization.
 */
export function docRoute(
  router: Router,
  method: Method,
  path: DocPath,
  action: DocAction,
  ...handlers: [AsyncHandler, ...AsyncHandler[]]
): void {
  router[method](path, loadUser, loadDocOr404(action), ...handlers.map(asyncHandler));
}

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { canGlobal, type GlobalAction } from '../authz/policy.js';
import { currentUser } from './loadUser.js';

/** Marker the route-inventory test looks for (function names get mangled by bundlers). */
export const REQUIRE_ACTION_MARK = Symbol.for('datastride.requireAction');

/** For non-document routes (users, groups, document creation). Mount after loadUser. */
export function requireAction(action: GlobalAction): RequestHandler {
  const mw = (req: Request, res: Response, next: NextFunction) => {
    if (!canGlobal(currentUser(req), action)) {
      res.status(403).json({ error: 'You do not have permission to do this' });
      return;
    }
    next();
  };
  Object.defineProperty(mw, 'name', { value: 'requireAction' });
  return Object.assign(mw, { [REQUIRE_ACTION_MARK]: action });
}

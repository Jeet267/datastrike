import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { DocumentModel } from '../models/Document.js';
import { can, denialStatus, type DocAction } from '../authz/policy.js';
import { currentUser } from './loadUser.js';

/** One body for invalid id, missing doc and not allowed: ids can't be probed by error type. */
export const NOT_FOUND_BODY = Object.freeze({ error: 'Document not found' });

const CONFLICT_BODY = {
  trashed: { error: 'This document is in the trash. Restore it first.' },
  active: { error: 'This document is not in the trash.' },
} as const;

/** Marker the route-inventory test looks for. */
export const AUTHZ_MARK = Symbol.for('datastride.loadDocOr404');

const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

/**
 * Loads :id and authorizes `action` through policy.can(). On success sets req.doc.
 * Requires loadUser to have run first (docRoute guarantees the order).
 */
export function loadDocOr404(action: DocAction): RequestHandler {
  const mw = async function loadDocOr404(req: Request, res: Response, next: NextFunction) {
    try {
      const user = currentUser(req);
      const id = req.params.id;
      if (!id || !OBJECT_ID_RE.test(id)) {
        res.status(404).json(NOT_FOUND_BODY);
        return;
      }

      const doc = await DocumentModel.findById(id).lean();
      if (!doc) {
        res.status(404).json(NOT_FOUND_BODY);
        return;
      }

      if (!can(user, action, doc)) {
        const status = denialStatus(user, action, doc);
        if (status === 409 && (doc.state === 'trashed' || doc.state === 'active')) {
          res.status(409).json(CONFLICT_BODY[doc.state]);
        } else {
          res.status(404).json(NOT_FOUND_BODY);
        }
        return;
      }

      req.doc = doc;
      next();
    } catch (err) {
      next(err);
    }
  };
  Object.assign(mw, { [AUTHZ_MARK]: action });
  return mw;
}

/** For handlers behind loadDocOr404. Throws if the middleware was skipped. */
export function currentDoc(req: Request) {
  if (!req.doc) throw new Error('loadDocOr404 middleware did not run');
  return req.doc;
}

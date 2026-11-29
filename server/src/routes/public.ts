import { Router } from 'express';
import { Version } from '../models/index.js';
import { currentLink, LINK_GONE_BODY, loadLinkOr410 } from '../middleware/loadLinkOr410.js';
import { asyncHandler } from './asyncHandler.js';
import { sendStoredFile } from '../storage/send.js';

/**
 * Public, session-less routes. GET only, scoped to the ONE document the token names:
 * no listing, no versions, no other documents, nothing writable.
 */
export function createPublicRouter(opts: { storageDir: string }) {
  const router = Router();

  router.get(
    '/public/links/:token',
    loadLinkOr410,
    asyncHandler(async (_req, res) => {
      const { doc, expiresAt } = currentLink(res);
      res.json({
        filename: doc.filename,
        type: doc.type,
        size: doc.current?.size ?? 0,
        // Server-computed, so the viewer's countdown is immune to client clock skew.
        expiresInSeconds: Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
      });
    }),
  );

  router.get(
    '/public/links/:token/content',
    loadLinkOr410,
    asyncHandler(async (_req, res) => {
      const { doc } = currentLink(res);
      const v = doc.current
        ? await Version.findOne({ _id: doc.current.versionId, docId: doc._id, status: 'committed' }).lean()
        : null;
      if (!v) {
        res.status(410).json(LINK_GONE_BODY);
        return;
      }
      await sendStoredFile(res, {
        storageDir: opts.storageDir,
        storageKey: v.storageKey,
        type: doc.type,
        filename: doc.filename,
        disposition: 'inline',
      });
    }),
  );

  return router;
}

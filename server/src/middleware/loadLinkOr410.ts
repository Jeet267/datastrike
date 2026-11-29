import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DocumentModel, ShareLink, User } from '../models/index.js';
import { can } from '../authz/policy.js';

/** One message for expired, revoked, unknown, trashed or orphaned links: they are indistinguishable. */
export const LINK_GONE_BODY = Object.freeze({ error: 'This link has expired or is no longer available.' });

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

export interface LinkContext {
  doc: NonNullable<Awaited<ReturnType<typeof loadDoc>>>;
  expiresAt: Date;
}

function loadDoc(id: unknown) {
  return DocumentModel.findById(id).lean();
}

/**
 * Session-less authorization for public link routes. Re-checked on EVERY request:
 * not revoked, not expired, doc active, and the creator can STILL createLink on the doc
 * (re-evaluated through policy.ts, so demoting the creator kills their links).
 */
export async function loadLinkOr410(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const gone = () => void res.status(410).json(LINK_GONE_BODY);

    const token = req.params.token ?? '';
    if (!TOKEN_RE.test(token)) return gone();

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const link = await ShareLink.findOne({ tokenHash }).lean();
    if (!link || link.revokedAt || link.expiresAt.getTime() <= Date.now()) return gone();

    const doc = await loadDoc(link.docId);
    if (!doc || doc.state !== 'active') return gone();

    const creator = await User.findById(link.createdBy).select({ role: 1, groupIds: 1 }).lean();
    if (!creator || !can({ _id: creator._id, role: creator.role, groupIds: creator.groupIds }, 'createLink', doc)) {
      return gone();
    }

    const ctx: LinkContext = { doc, expiresAt: link.expiresAt };
    res.locals.link = ctx;
    next();
  } catch (err) {
    next(err);
  }
}

export function currentLink(res: Response): LinkContext {
  const ctx = res.locals.link as LinkContext | undefined;
  if (!ctx) throw new Error('loadLinkOr410 middleware did not run');
  return ctx;
}

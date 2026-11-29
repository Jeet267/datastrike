import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { Types } from 'mongoose';
import {
  DOC_TYPES,
  DocumentModel,
  Group,
  ShareLink,
  User,
  Version,
  type DocType,
  type DocumentDoc,
} from '../models/index.js';
import {
  can,
  checkGrant,
  denialStatus,
  mainListFilter,
  trashListFilter,
  type GrantTarget,
  type PolicyUser,
} from '../authz/policy.js';
import { currentUser, loadUser } from '../middleware/loadUser.js';
import { currentDoc } from '../middleware/loadDocOr404.js';
import { requireAction } from '../middleware/requireAction.js';
import { docRoute } from './docRoute.js';
import { asyncHandler, escapeRegex, OBJECT_ID_RE } from './asyncHandler.js';
import { docToJson } from './serialize.js';
import { docNameIds, resolveNames } from '../services/names.js';
import { addVersion, claimPurge, createDocument, finishPurge, StateConflictError } from '../services/documents.js';
import { discardTmp, receiveFile, UploadError, validateUpload } from '../storage/upload.js';
import { sendStoredFile } from '../storage/send.js';

export const TRASH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const LINK_TTLS = { '15m': 15 * 60_000, '1h': 60 * 60_000, '24h': 24 * 60 * 60_000 } as const;

function loadFresh(id: Types.ObjectId) {
  return DocumentModel.findById(id).lean();
}

async function docResponse(doc: DocumentDoc, user: PolicyUser) {
  return docToJson(doc, user, await resolveNames(docNameIds(doc)));
}

function sendUploadError(res: Response, err: unknown): boolean {
  if (err instanceof UploadError) {
    res.status(err.status).json({ error: err.message });
    return true;
  }
  if (err instanceof StateConflictError) {
    res.status(409).json({ error: err.message });
    return true;
  }
  return false;
}

/** Re-check against a freshly loaded user after a (possibly slow) upload, before committing. */
async function reloadPolicyUser(id: Types.ObjectId): Promise<PolicyUser | null> {
  const u = await User.findById(id).select({ role: 1, groupIds: 1 }).lean();
  return u ? { _id: u._id, role: u.role, groupIds: u.groupIds } : null;
}

export function createDocsRouter(opts: { storageDir: string }) {
  const { storageDir } = opts;
  const router = Router();

  // ---------- List & search ----------
  router.get(
    '/docs',
    loadUser,
    asyncHandler(async (req, res) => {
      const user = currentUser(req);
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
      const type = typeof req.query.type === 'string' ? req.query.type : '';
      if (type && !DOC_TYPES.includes(type as DocType)) {
        res.status(400).json({ error: 'Type must be pdf, csv or txt.' });
        return;
      }
      // Only ever AND extra conditions onto the policy filter.
      const conditions: Record<string, unknown>[] = [mainListFilter(user)];
      if (q) conditions.push({ filenameLower: { $regex: escapeRegex(q.toLowerCase()) } });
      if (type) conditions.push({ type });
      const filter = { $and: conditions };

      const [docs, total] = await Promise.all([
        DocumentModel.find(filter).sort({ updatedAt: -1 }).limit(200).lean(),
        DocumentModel.countDocuments(filter),
      ]);
      const names = await resolveNames(docs.flatMap(docNameIds));
      res.json({ items: docs.map((d) => docToJson(d, user, names)), total });
    }),
  );

  router.get(
    '/trash',
    loadUser,
    asyncHandler(async (req, res) => {
      const user = currentUser(req);
      const filter = trashListFilter(user);
      const docs = filter ? await DocumentModel.find(filter).sort({ deletedAt: -1 }).limit(200).lean() : [];
      const names = await resolveNames(docs.flatMap(docNameIds));
      res.json({ items: docs.map((d) => docToJson(d, user, names)), total: docs.length });
    }),
  );

  // ---------- Create ----------
  router.post(
    '/docs',
    loadUser,
    requireAction('createDocument'),
    receiveFile(storageDir),
    asyncHandler(async (req, res) => {
      const user = currentUser(req);
      try {
        const file = await validateUpload(req.file!);
        const fresh = await reloadPolicyUser(user._id);
        if (!fresh || fresh.role === 'viewer') {
          res.status(403).json({ error: 'You do not have permission to do this' });
          return;
        }
        const doc = await createDocument(storageDir, user._id, file);
        res.status(201).json({ doc: await docResponse(doc, fresh) });
      } catch (err) {
        if (!sendUploadError(res, err)) throw err;
      } finally {
        await discardTmp(req);
      }
    }),
  );

  // ---------- Read ----------
  docRoute(router, 'get', '/docs/:id', 'view', async (req, res) => {
    res.json({ doc: await docResponse(currentDoc(req), currentUser(req)) });
  });

  docRoute(router, 'get', '/docs/:id/download', 'download', async (req, res) => {
    const doc = currentDoc(req);
    const v = doc.current
      ? await Version.findOne({ _id: doc.current.versionId, docId: doc._id, status: 'committed' }).lean()
      : null;
    if (!v) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    await sendStoredFile(res, {
      storageDir,
      storageKey: v.storageKey,
      type: doc.type,
      filename: doc.filename,
      disposition: 'attachment',
    });
  });

  docRoute(router, 'get', '/docs/:id/versions', 'listVersions', async (req, res) => {
    const doc = currentDoc(req);
    const versions = await Version.find({ docId: doc._id, status: 'committed' }).sort({ number: -1 }).lean();
    const names = await resolveNames(versions.map((v) => v.uploadedBy));
    res.json({
      items: versions.map((v) => ({
        number: v.number,
        size: v.size,
        uploadedBy: String(v.uploadedBy),
        uploadedByName: names.get(String(v.uploadedBy)),
        createdAt: v.createdAt,
        current: doc.current?.number === v.number,
      })),
    });
  });

  docRoute(router, 'get', '/docs/:id/versions/:n/download', 'downloadVersion', async (req, res) => {
    const doc = currentDoc(req);
    const n = /^\d{1,9}$/.test(req.params.n ?? '') ? Number(req.params.n) : NaN;
    const v = Number.isFinite(n)
      ? await Version.findOne({ docId: doc._id, number: n, status: 'committed' }).lean()
      : null;
    if (!v) {
      res.status(404).json({ error: 'Version not found' });
      return;
    }
    await sendStoredFile(res, {
      storageDir,
      storageKey: v.storageKey,
      type: doc.type,
      filename: doc.filename,
      disposition: 'attachment',
    });
  });

  // ---------- New version ----------
  docRoute(router, 'post', '/docs/:id/versions', 'uploadVersion', receiveFile(storageDir), async (req, res) => {
    const doc = currentDoc(req);
    const user = currentUser(req);
    try {
      const file = await validateUpload(req.file!);
      if (file.type !== doc.type) {
        res.status(400).json({ error: `A new version must be a ${doc.type.toUpperCase()} file, like the original.` });
        return;
      }
      // Authorization may have changed while the file was uploading: re-check before committing.
      const [freshUser, freshDoc] = await Promise.all([reloadPolicyUser(user._id), loadFresh(doc._id)]);
      if (!freshUser || !freshDoc || !can(freshUser, 'uploadVersion', freshDoc)) {
        const status = freshUser && freshDoc ? denialStatus(freshUser, 'uploadVersion', freshDoc) : 404;
        res.status(status).json({ error: status === 409 ? 'This document is in the trash. Restore it first.' : 'Document not found' });
        return;
      }
      const { number } = await addVersion(storageDir, doc._id, user._id, file);
      const updated = await loadFresh(doc._id);
      res.status(201).json({ version: { number }, doc: updated ? await docResponse(updated, freshUser) : undefined });
    } catch (err) {
      if (!sendUploadError(res, err)) throw err;
    } finally {
      await discardTmp(req);
    }
  });

  // ---------- Sharing ----------
  docRoute(router, 'post', '/docs/:id/grants', 'share', async (req, res) => {
    const doc = currentDoc(req);
    const user = currentUser(req);
    const { principalType, principalId, level } = (req.body ?? {}) as Record<string, unknown>;
    if (
      (principalType !== 'user' && principalType !== 'group') ||
      typeof principalId !== 'string' ||
      !OBJECT_ID_RE.test(principalId) ||
      (level !== 'view' && level !== 'edit')
    ) {
      res.status(400).json({ error: 'principalType (user|group), principalId and level (view|edit) are required.' });
      return;
    }
    const pid = new Types.ObjectId(principalId);

    let target: GrantTarget;
    if (principalType === 'user') {
      const u = await User.findById(pid).select({ role: 1 }).lean();
      if (!u) {
        res.status(400).json({ error: 'That user does not exist.' });
        return;
      }
      if (String(u._id) === String(doc.ownerId)) {
        res.status(400).json({ error: 'The owner already has full access.' });
        return;
      }
      target = { principalType: 'user', role: u.role };
    } else {
      if (!(await Group.exists({ _id: pid }))) {
        res.status(400).json({ error: 'That group does not exist.' });
        return;
      }
      target = { principalType: 'group' };
    }

    const check = checkGrant(user, doc, level, target);
    if (!check.ok) {
      res.status(400).json({ error: check.reason });
      return;
    }

    // Upsert atomically: update the existing grant in place, otherwise push a new one.
    const grantFields = { level, grantedBy: user._id, grantedAt: new Date() };
    const updated = await DocumentModel.updateOne(
      { _id: doc._id, state: 'active', 'grants.principalId': pid },
      { $set: { 'grants.$.level': level, 'grants.$.grantedBy': user._id, 'grants.$.grantedAt': grantFields.grantedAt } },
    );
    if (updated.matchedCount === 0) {
      const pushed = await DocumentModel.updateOne(
        { _id: doc._id, state: 'active', 'grants.principalId': { $ne: pid } },
        { $push: { grants: { principalType, principalId: pid, ...grantFields } } },
      );
      if (pushed.matchedCount === 0) {
        res.status(409).json({ error: 'The document changed. Please try again.' });
        return;
      }
    }
    const fresh = await loadFresh(doc._id);
    res.status(201).json({ doc: fresh ? await docResponse(fresh, user) : undefined });
  });

  docRoute(router, 'delete', '/docs/:id/grants/:principalId', 'unshare', async (req, res) => {
    const doc = currentDoc(req);
    const pidRaw = req.params.principalId ?? '';
    if (!OBJECT_ID_RE.test(pidRaw)) {
      res.status(404).json({ error: 'Grant not found' });
      return;
    }
    const result = await DocumentModel.updateOne(
      { _id: doc._id, state: 'active', 'grants.principalId': new Types.ObjectId(pidRaw) },
      { $pull: { grants: { principalId: new Types.ObjectId(pidRaw) } } },
    );
    if (result.modifiedCount === 0) {
      res.status(404).json({ error: 'Grant not found' });
      return;
    }
    const fresh = await loadFresh(doc._id);
    res.json({ doc: fresh ? await docResponse(fresh, currentUser(req)) : undefined });
  });

  // ---------- Trash lifecycle (conditional state transitions) ----------
  docRoute(router, 'delete', '/docs/:id', 'delete', async (req, res) => {
    const doc = currentDoc(req);
    const user = currentUser(req);
    const now = new Date();
    const updated = await DocumentModel.findOneAndUpdate(
      { _id: doc._id, state: 'active' },
      { $set: { state: 'trashed', deletedAt: now, deletedBy: user._id, purgeAt: new Date(now.getTime() + TRASH_RETENTION_MS) } },
      { new: true },
    ).lean();
    if (!updated) {
      res.status(409).json({ error: 'This document is not active any more.' });
      return;
    }
    res.json({ doc: await docResponse(updated, user) });
  });

  docRoute(router, 'post', '/docs/:id/restore', 'restore', async (req, res) => {
    const doc = currentDoc(req);
    const updated = await DocumentModel.findOneAndUpdate(
      { _id: doc._id, state: 'trashed' },
      { $set: { state: 'active', deletedAt: null, deletedBy: null, purgeAt: null } },
      { new: true },
    ).lean();
    if (!updated) {
      res.status(409).json({ error: 'This document is not in the trash any more.' });
      return;
    }
    res.json({ doc: await docResponse(updated, currentUser(req)) });
  });

  docRoute(router, 'delete', '/docs/:id/purge', 'purge', async (req, res) => {
    const doc = currentDoc(req);
    if (!(await claimPurge(doc._id))) {
      res.status(409).json({ error: 'This document is not in the trash any more.' });
      return;
    }
    await finishPurge(storageDir, doc._id);
    res.status(204).end();
  });

  // ---------- Temporary links ----------
  docRoute(router, 'post', '/docs/:id/links', 'createLink', async (req, res) => {
    const doc = currentDoc(req);
    const ttl = (req.body ?? {}).ttl as unknown;
    if (typeof ttl !== 'string' || !(ttl in LINK_TTLS)) {
      res.status(400).json({ error: "ttl must be '15m', '1h' or '24h'." });
      return;
    }
    const token = crypto.randomBytes(32).toString('base64url'); // 256 bits
    const expiresAt = new Date(Date.now() + LINK_TTLS[ttl as keyof typeof LINK_TTLS]);
    const link = await ShareLink.create({
      docId: doc._id,
      tokenHash: hashToken(token),
      createdBy: currentUser(req)._id,
      expiresAt,
    });
    // The raw token is returned exactly once and never stored.
    res.status(201).json({ _id: String(link._id), url: `/s/${token}`, expiresAt });
  });

  docRoute(router, 'get', '/docs/:id/links', 'listLinks', async (req, res) => {
    const doc = currentDoc(req);
    const links = await ShareLink.find({ docId: doc._id, revokedAt: null, expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1 })
      .lean();
    const names = await resolveNames(links.map((l) => l.createdBy));
    res.json({
      items: links.map((l) => ({
        _id: String(l._id),
        createdAt: l.createdAt,
        expiresAt: l.expiresAt,
        createdBy: String(l.createdBy),
        createdByName: names.get(String(l.createdBy)),
      })),
    });
  });

  docRoute(router, 'delete', '/docs/:id/links/:linkId', 'revokeLink', async (req, res) => {
    const doc = currentDoc(req);
    const linkId = req.params.linkId ?? '';
    const result = OBJECT_ID_RE.test(linkId)
      ? await ShareLink.updateOne({ _id: linkId, docId: doc._id, revokedAt: null }, { $set: { revokedAt: new Date() } })
      : { matchedCount: 0 };
    if (result.matchedCount === 0) {
      res.status(404).json({ error: 'Link not found' });
      return;
    }
    res.status(204).end();
  });

  return router;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

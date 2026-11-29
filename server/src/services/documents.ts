import fs from 'node:fs/promises';
import path from 'node:path';
import { Types } from 'mongoose';
import { DocumentModel, ShareLink, Version } from '../models/index.js';
import { absolutePath, docDir, storageKeyFor, unlinkQuiet } from '../storage/paths.js';
import type { ValidatedFile } from '../storage/upload.js';

export class StateConflictError extends Error {}

/** rename tmp -> objects/<docId>/<versionId>. Same filesystem, so the rename is atomic. */
async function moveIntoStorage(storageDir: string, tmpPath: string, docId: string, versionId: string) {
  const storageKey = storageKeyFor(docId, versionId);
  const abs = absolutePath(storageDir, storageKey);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.rename(tmpPath, abs);
  return { storageKey, abs };
}

/**
 * New document. Pipeline (CLAUDE.md): temp -> validate (caller) -> number -> rename -> insert rows.
 * A brand-new doc starts at version 1, so no $inc is needed. The doc row is inserted LAST,
 * after the file and the version row exist, so a half-made doc is never visible.
 * On failure the moved file and any inserted row are removed; a crash is covered by the orphan sweep.
 */
export async function createDocument(storageDir: string, userId: Types.ObjectId, f: ValidatedFile) {
  const docId = new Types.ObjectId();
  const versionId = new Types.ObjectId();
  const { storageKey, abs } = await moveIntoStorage(storageDir, f.tmpPath, String(docId), String(versionId));
  const now = new Date();
  try {
    await Version.create({
      _id: versionId,
      docId,
      number: 1,
      storageKey,
      size: f.size,
      sha256: f.sha256,
      uploadedBy: userId,
      status: 'committed',
    });
    try {
      const doc = await DocumentModel.create({
        _id: docId,
        filename: f.filename,
        ownerId: userId,
        type: f.type,
        state: 'active',
        versionSeq: 1,
        current: { versionId, number: 1, size: f.size, uploadedBy: userId, uploadedAt: now },
      });
      return doc.toObject();
    } catch (err) {
      await Version.deleteOne({ _id: versionId });
      throw err;
    }
  } catch (err) {
    await unlinkQuiet(abs);
    throw err;
  }
}

/**
 * New version of an existing doc. $inc gives every concurrent upload a distinct number;
 * `current` only moves forward (highest number wins, whatever order uploads finish in).
 */
export async function addVersion(storageDir: string, docId: Types.ObjectId, userId: Types.ObjectId, f: ValidatedFile) {
  const counter = await DocumentModel.findOneAndUpdate(
    { _id: docId, state: 'active' },
    { $inc: { versionSeq: 1 } },
    { new: true, projection: { versionSeq: 1 }, timestamps: false },
  ).lean();
  if (!counter) throw new StateConflictError('This document is no longer active.');
  const number = counter.versionSeq;

  const versionId = new Types.ObjectId();
  const { storageKey, abs } = await moveIntoStorage(storageDir, f.tmpPath, String(docId), String(versionId));
  const now = new Date();
  try {
    await Version.create({
      _id: versionId,
      docId,
      number,
      storageKey,
      size: f.size,
      sha256: f.sha256,
      uploadedBy: userId,
      status: 'committed',
    });
  } catch (err) {
    await unlinkQuiet(abs);
    throw err;
  }

  await DocumentModel.updateOne(
    { _id: docId, $or: [{ current: null }, { 'current.number': { $lt: number } }] },
    { $set: { current: { versionId, number, size: f.size, uploadedBy: userId, uploadedAt: now } } },
  );
  return { versionId, number };
}

/** Conditional transition trashed -> purging. Returns false if someone else won (e.g. a restore). */
export async function claimPurge(docId: Types.ObjectId): Promise<boolean> {
  const res = await DocumentModel.updateOne({ _id: docId, state: 'trashed' }, { $set: { state: 'purging' } });
  return res.modifiedCount === 1;
}

/**
 * Finish a claimed purge. Files FIRST, then rows, so a crash never leaves unreferenced files;
 * every step is idempotent, so the janitor can safely resume a doc stuck in 'purging'.
 */
export async function finishPurge(storageDir: string, docId: Types.ObjectId): Promise<void> {
  await fs.rm(docDir(storageDir, String(docId)), { recursive: true, force: true });
  await Version.deleteMany({ docId });
  await ShareLink.deleteMany({ docId });
  await DocumentModel.deleteOne({ _id: docId, state: 'purging' });
}

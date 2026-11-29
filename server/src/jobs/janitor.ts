import fs from 'node:fs/promises';
import path from 'node:path';
import { DocumentModel, Version } from '../models/index.js';
import { claimPurge, finishPurge } from '../services/documents.js';
import { storagePaths } from '../storage/paths.js';

export const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000;

export interface JanitorOptions {
  storageDir: string;
  /** Injectable clock so tests can jump 7 days ahead. */
  now?: () => Date;
}

export interface JanitorReport {
  purged: number;
  resumed: number;
  orphansRemoved: number;
}

/**
 * Idempotent housekeeping; safe to run concurrently with requests and with itself.
 *  1. resume docs stuck in 'purging' (a crash mid-purge)
 *  2. purge trash whose purgeAt has passed (claim trashed -> purging first, so a restore can't race it)
 *  3. delete files under objects/ older than 1h that no version row references
 */
export async function runJanitor({ storageDir, now = () => new Date() }: JanitorOptions): Promise<JanitorReport> {
  const report: JanitorReport = { purged: 0, resumed: 0, orphansRemoved: 0 };

  const stuck = await DocumentModel.find({ state: 'purging' }).select({ _id: 1 }).lean();
  for (const d of stuck) {
    await finishPurge(storageDir, d._id);
    report.resumed++;
  }

  const expired = await DocumentModel.find({ state: 'trashed', purgeAt: { $lte: now() } }).select({ _id: 1 }).lean();
  for (const d of expired) {
    if (await claimPurge(d._id)) {
      await finishPurge(storageDir, d._id);
      report.purged++;
    }
  }

  report.orphansRemoved = await sweepOrphans(storageDir, now());
  return report;
}

async function sweepOrphans(storageDir: string, now: Date): Promise<number> {
  const objects = storagePaths(storageDir).objects;
  let removed = 0;
  const docDirs = await fs.readdir(objects, { withFileTypes: true }).catch(() => []);
  for (const dir of docDirs) {
    if (!dir.isDirectory()) continue;
    const dirPath = path.join(objects, dir.name);
    const files = await fs.readdir(dirPath, { withFileTypes: true }).catch(() => []);
    for (const f of files) {
      if (!f.isFile()) continue;
      const abs = path.join(dirPath, f.name);
      const stat = await fs.stat(abs).catch(() => null);
      // The age gate protects uploads in flight (file renamed, row not inserted yet).
      if (!stat || now.getTime() - stat.mtimeMs < ORPHAN_MIN_AGE_MS) continue;
      const storageKey = `objects/${dir.name}/${f.name}`;
      if (!(await Version.exists({ storageKey }))) {
        await fs.rm(abs, { force: true });
        removed++;
      }
    }
    // Remove empty doc dirs, but only old ones: a brand-new upload may have just created it.
    const dirStat = await fs.stat(dirPath).catch(() => null);
    if (dirStat && now.getTime() - dirStat.mtimeMs >= ORPHAN_MIN_AGE_MS) {
      await fs.rmdir(dirPath).catch(() => undefined); // only succeeds when empty
    }
  }
  return removed;
}

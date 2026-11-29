import fs from 'node:fs/promises';
import path from 'node:path';

/** Layout under STORAGE_DIR: tmp/ for in-flight uploads, objects/<docId>/<versionId> for committed files. */
export function storagePaths(storageDir: string) {
  return {
    root: storageDir,
    tmp: path.join(storageDir, 'tmp'),
    objects: path.join(storageDir, 'objects'),
  };
}

export async function ensureStorageDirs(storageDir: string): Promise<void> {
  const p = storagePaths(storageDir);
  await fs.mkdir(p.tmp, { recursive: true });
  await fs.mkdir(p.objects, { recursive: true });
}

/** Relative key stored in versions.storageKey. Built only from server-generated ids. */
export function storageKeyFor(docId: string, versionId: string): string {
  return `objects/${docId}/${versionId}`;
}

/** Absolute path for a storage key; refuses anything that escapes STORAGE_DIR. */
export function absolutePath(storageDir: string, storageKey: string): string {
  const abs = path.resolve(storageDir, storageKey);
  if (!abs.startsWith(path.resolve(storageDir) + path.sep)) throw new Error('Invalid storage key');
  return abs;
}

export function docDir(storageDir: string, docId: string): string {
  return path.join(storagePaths(storageDir).objects, docId);
}

export async function unlinkQuiet(p: string | undefined): Promise<void> {
  if (!p) return;
  await fs.rm(p, { force: true }).catch(() => undefined);
}

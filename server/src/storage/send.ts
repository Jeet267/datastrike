import fs from 'node:fs';
import type { Response } from 'express';
import type { DocType } from '../models/Document.js';
import { absolutePath } from './paths.js';

const CONTENT_TYPES: Record<DocType, string> = {
  pdf: 'application/pdf',
  csv: 'text/csv; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

function contentDisposition(kind: 'attachment' | 'inline', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** Streams a stored version. The server sets its own Content-Type; never trusts the upload's. */
export async function sendStoredFile(
  res: Response,
  opts: { storageDir: string; storageKey: string; type: DocType; filename: string; disposition: 'attachment' | 'inline' },
): Promise<void> {
  const abs = absolutePath(opts.storageDir, opts.storageKey);
  let size: number;
  try {
    size = (await fs.promises.stat(abs)).size;
  } catch {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  res.setHeader('Content-Type', CONTENT_TYPES[opts.type]);
  res.setHeader('Content-Length', String(size));
  res.setHeader('Content-Disposition', contentDisposition(opts.disposition, opts.filename));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');

  await new Promise<void>((resolve) => {
    const stream = fs.createReadStream(abs);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: 'Could not read the file' });
      else res.destroy();
      resolve();
    });
    stream.on('end', resolve);
    stream.pipe(res);
  });
}

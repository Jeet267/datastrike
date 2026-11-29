import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import type { DocType } from '../models/Document.js';
import { storagePaths, unlinkQuiet } from './paths.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export class UploadError extends Error {
  constructor(
    public readonly status: 400 | 413,
    message: string,
  ) {
    super(message);
  }
}

const TOO_LARGE = 'File is too large. The maximum size is 5 MB.';
const BAD_TYPE = 'Only PDF, CSV and TXT files are allowed.';

/**
 * multer single-file middleware writing to STORAGE_DIR/tmp/<random> with a hard 5 MB limit.
 * Converts multer errors into clear JSON 400/413 responses. multer removes partial files on error.
 */
export function receiveFile(storageDir: string) {
  // defParamCharset (multer >= 2) decodes non-ASCII filenames as UTF-8; @types/multer 1.x lacks it.
  const options: multer.Options & { defParamCharset: string } = {
    storage: multer.diskStorage({
      destination: storagePaths(storageDir).tmp,
      filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
    }),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 },
    defParamCharset: 'utf8',
  };
  const upload = multer(options).single('file');

  return function receiveFile(req: Request, res: Response, next: NextFunction) {
    // Cheap early reject when the client announces a body far above the limit.
    const announced = Number(req.headers['content-length'] ?? 0);
    if (announced > MAX_UPLOAD_BYTES + 64 * 1024) return reject(req, res, 413, TOO_LARGE);

    upload(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') return reject(req, res, 413, TOO_LARGE);
        return reject(req, res, 400, 'Upload exactly one file in the form field "file".');
      }
      if (err) return next(err);
      if (!req.file) return reject(req, res, 400, 'Choose a file to upload (form field "file").');
      next();
    });
  };
}

const DRAIN_CAP_BYTES = 20 * 1024 * 1024;

/**
 * Respond only after the rest of the request body has been read (drained, not stored).
 * Answering mid-upload makes the client hit EPIPE/ECONNRESET and it never sees the 413.
 * Bodies beyond DRAIN_CAP_BYTES are cut off: respond, then close the connection.
 */
function reject(req: Request, res: Response, status: number, error: string) {
  const send = () => {
    if (!res.headersSent) res.status(status).json({ error });
  };
  if (req.readableEnded) return send();

  let drained = 0;
  req.on('data', (chunk: Buffer) => {
    drained += chunk.length;
    if (drained > DRAIN_CAP_BYTES && !res.headersSent) {
      res.setHeader('Connection', 'close');
      send();
      res.on('finish', () => req.destroy());
    }
  });
  req.once('end', send);
  req.once('error', send);
  req.resume();
}

export interface ValidatedFile {
  tmpPath: string;
  filename: string;
  type: DocType;
  size: number;
  sha256: string;
}

const EXT_TYPES: Record<string, DocType> = { '.pdf': 'pdf', '.csv': 'csv', '.txt': 'txt' };

/** Display name only: strip any path parts and control characters. Never used on disk. */
export function cleanFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
}

/**
 * Validates by CONTENT, not just extension (CLAUDE.md):
 *  - .pdf must start with "%PDF-"
 *  - .txt/.csv must be valid UTF-8 with no NUL bytes
 * The stored type comes from this check, never from the client's MIME type.
 */
export async function validateUpload(file: Express.Multer.File): Promise<ValidatedFile> {
  const filename = cleanFilename(file.originalname);
  const type = EXT_TYPES[path.extname(filename).toLowerCase()];
  if (!filename || !type) throw new UploadError(400, BAD_TYPE);

  const buf = await fs.readFile(file.path); // <= 5 MB, enforced by multer
  if (buf.length > MAX_UPLOAD_BYTES) throw new UploadError(413, TOO_LARGE);
  if (buf.length === 0) throw new UploadError(400, 'The file is empty.');

  if (type === 'pdf') {
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new UploadError(400, 'This file is not a valid PDF.');
    }
  } else {
    if (buf.includes(0)) throw new UploadError(400, `This file is not a valid ${type.toUpperCase()} text file.`);
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      throw new UploadError(400, `This file is not valid UTF-8 text. Save it as UTF-8 ${type.toUpperCase()}.`);
    }
  }

  return {
    tmpPath: file.path,
    filename,
    type,
    size: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

export async function discardTmp(req: Request): Promise<void> {
  await unlinkQuiet(req.file?.path);
}

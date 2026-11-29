import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type AsyncHandler = (req: Request, res: Response, next: NextFunction) => unknown;

/** Express 4 doesn't catch rejected promises; forward them to the error handler. */
export function asyncHandler(h: AsyncHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(h(req, res, next)).catch(next);
  };
}

export const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

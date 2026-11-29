import type { Types } from 'mongoose';
import type { Role } from './models/User.js';
import type { DocumentDoc } from './models/Document.js';

/** Fresh per request: reloaded from MongoDB by loadUser, never cached in the session. */
export interface AuthUser {
  _id: Types.ObjectId;
  username: string;
  displayName: string;
  role: Role;
  groupIds: Types.ObjectId[];
}

declare module 'express-session' {
  interface SessionData {
    /** The ONLY thing the session holds (CLAUDE.md). */
    userId?: string;
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** Set only by loadDocOr404, after authorization passed. */
      doc?: DocumentDoc;
    }
  }
}

import type { NextFunction, Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { User } from '../models/User.js';
import type { AuthUser } from '../types.js';

/**
 * Reloads the user (role + groupIds) from MongoDB on EVERY request.
 * Role and group changes therefore apply on the user's very next action (brief 5.3, 5.4).
 */
export async function loadUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.session.userId;
    if (!userId || !isValidObjectId(userId)) {
      res.status(401).json({ error: 'Not signed in' });
      return;
    }

    const user = await User.findById(userId)
      .select({ username: 1, displayName: 1, role: 1, groupIds: 1 })
      .lean();

    if (!user) {
      // User no longer exists: kill the stale session.
      req.session.destroy(() => res.status(401).json({ error: 'Not signed in' }));
      return;
    }

    const authUser: AuthUser = {
      _id: user._id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      groupIds: user.groupIds ?? [],
    };
    req.user = authUser;
    next();
  } catch (err) {
    next(err);
  }
}

/** For handlers mounted after loadUser. Throws if the middleware was forgotten. */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new Error('loadUser middleware did not run');
  return req.user;
}

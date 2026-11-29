import { Router, type Request } from 'express';
import bcrypt from 'bcrypt';
import { User } from '../models/User.js';
import { currentUser, loadUser } from '../middleware/loadUser.js';
import type { AuthUser } from '../types.js';

// Compared against when the username doesn't exist, so response time doesn't reveal valid usernames.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

/** API contract: {_id, username, displayName, role}. */
export function publicUser(u: AuthUser) {
  return {
    _id: u._id.toString(),
    username: u.username,
    displayName: u.displayName,
    role: u.role,
  };
}

function regenerate(req: Request): Promise<void> {
  return new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
}

export const authRouter = Router();

authRouter.post('/login', async (req, res, next) => {
  try {
    const { username, password } = (req.body ?? {}) as { username?: unknown; password?: unknown };
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    const user = await User.findOne({ username: username.trim().toLowerCase() }).lean();
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }

    // New session id on login (prevents session fixation). Store ONLY the userId.
    await regenerate(req);
    req.session.userId = user._id.toString();

    res.json(
      publicUser({
        _id: user._id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        groupIds: user.groupIds ?? [],
      }),
    );
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('sid');
    res.status(204).end();
  });
});

authRouter.get('/me', loadUser, (req, res) => {
  res.json(publicUser(currentUser(req)));
});

import { Router } from 'express';
import { Types } from 'mongoose';
import { Group, ROLES, User, type Role } from '../models/index.js';
import { currentUser, loadUser } from '../middleware/loadUser.js';
import { requireAction } from '../middleware/requireAction.js';
import { asyncHandler, OBJECT_ID_RE } from './asyncHandler.js';

const userJson = (
  u: { _id: Types.ObjectId; username: string; displayName: string; role: Role; groupIds?: Types.ObjectId[] },
  includeGroups: boolean,
) => ({
  _id: String(u._id),
  username: u.username,
  displayName: u.displayName,
  role: u.role,
  groupIds: includeGroups ? (u.groupIds ?? []).map(String) : undefined,
});

export function createAdminRouter() {
  const router = Router();
  const admin = requireAction('manageUsers');
  const groupsAdmin = requireAction('manageGroups');

  // Any signed-in user: needed to pick people in the share dialog.
  router.get(
    '/users',
    loadUser,
    asyncHandler(async (req, res) => {
      const isAdmin = currentUser(req).role === 'admin';
      const users = await User.find().select({ username: 1, displayName: 1, role: 1, groupIds: 1 }).sort({ username: 1 }).lean();
      res.json({ items: users.map((u) => userJson(u, isAdmin)) });
    }),
  );

  router.patch(
    '/users/:id/role',
    loadUser,
    admin,
    asyncHandler(async (req, res) => {
      const id = req.params.id ?? '';
      const role = (req.body ?? {}).role as unknown;
      if (!ROLES.includes(role as Role)) {
        res.status(400).json({ error: 'Role must be admin, editor or viewer.' });
        return;
      }
      const target = OBJECT_ID_RE.test(id) ? await User.findById(id).lean() : null;
      if (!target) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      // Last-admin guard: there must always be someone who can manage the system.
      if (target.role === 'admin' && role !== 'admin' && (await User.countDocuments({ role: 'admin' })) <= 1) {
        res.status(409).json({ error: 'You cannot remove the last admin.' });
        return;
      }
      const updated = await User.findByIdAndUpdate(id, { $set: { role } }, { new: true }).lean();
      // Takes effect on the target's very next request: loadUser re-reads the role every time.
      res.json({ user: updated ? userJson(updated, true) : undefined });
    }),
  );

  // ---------- Groups (admin only) ----------
  router.get(
    '/groups',
    loadUser,
    groupsAdmin,
    asyncHandler(async (_req, res) => {
      const groups = await Group.find().sort({ name: 1 }).lean();
      const members = await User.find({ groupIds: { $in: groups.map((g) => g._id) } }).select({ groupIds: 1 }).lean();
      res.json({
        items: groups.map((g) => ({
          _id: String(g._id),
          name: g.name,
          memberIds: members.filter((m) => m.groupIds.some((x) => String(x) === String(g._id))).map((m) => String(m._id)),
        })),
      });
    }),
  );

  router.post(
    '/groups',
    loadUser,
    groupsAdmin,
    asyncHandler(async (req, res) => {
      const name = (req.body ?? {}).name as unknown;
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 64) {
        res.status(400).json({ error: 'Group name is required (max 64 characters).' });
        return;
      }
      try {
        const g = await Group.create({ name: name.trim(), createdBy: currentUser(req)._id });
        res.status(201).json({ group: { _id: String(g._id), name: g.name, memberIds: [] } });
      } catch (err) {
        if ((err as { code?: number }).code === 11000) {
          res.status(409).json({ error: 'A group with this name already exists.' });
          return;
        }
        throw err;
      }
    }),
  );

  router.delete(
    '/groups/:id',
    loadUser,
    groupsAdmin,
    asyncHandler(async (req, res) => {
      const id = req.params.id ?? '';
      if (!OBJECT_ID_RE.test(id) || !(await Group.exists({ _id: id }))) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }
      // Members lose the group's access at once; grants pointing at it now match nobody (Hard case 10).
      await User.updateMany({ groupIds: id }, { $pull: { groupIds: new Types.ObjectId(id) } });
      await Group.deleteOne({ _id: id });
      res.status(204).end();
    }),
  );

  router.post(
    '/groups/:id/members',
    loadUser,
    groupsAdmin,
    asyncHandler(async (req, res) => {
      const id = req.params.id ?? '';
      const userId = (req.body ?? {}).userId as unknown;
      if (!OBJECT_ID_RE.test(id) || !(await Group.exists({ _id: id }))) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }
      if (typeof userId !== 'string' || !OBJECT_ID_RE.test(userId)) {
        res.status(400).json({ error: 'userId is required.' });
        return;
      }
      const result = await User.updateOne({ _id: userId }, { $addToSet: { groupIds: new Types.ObjectId(id) } });
      if (result.matchedCount === 0) {
        res.status(400).json({ error: 'That user does not exist.' });
        return;
      }
      res.status(204).end();
    }),
  );

  router.delete(
    '/groups/:id/members/:userId',
    loadUser,
    groupsAdmin,
    asyncHandler(async (req, res) => {
      const id = req.params.id ?? '';
      const userId = req.params.userId ?? '';
      if (!OBJECT_ID_RE.test(id) || !OBJECT_ID_RE.test(userId)) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      // Single source of truth: removing the id here removes the group's access on the next request.
      await User.updateOne({ _id: userId }, { $pull: { groupIds: new Types.ObjectId(id) } });
      res.status(204).end();
    }),
  );

  return router;
}

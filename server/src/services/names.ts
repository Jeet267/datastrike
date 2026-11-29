import type { Types } from 'mongoose';
import { Group, User } from '../models/index.js';

export type NameMap = Map<string, string>;

/** One lookup for every user/group id a response needs to display by name. */
export async function resolveNames(ids: (Types.ObjectId | null | undefined)[]): Promise<NameMap> {
  const unique = [...new Set(ids.filter((x): x is Types.ObjectId => Boolean(x)).map(String))];
  const map: NameMap = new Map();
  if (unique.length === 0) return map;
  const [users, groups] = await Promise.all([
    User.find({ _id: { $in: unique } }).select({ displayName: 1 }).lean(),
    Group.find({ _id: { $in: unique } }).select({ name: 1 }).lean(),
  ]);
  for (const u of users) map.set(String(u._id), u.displayName);
  for (const g of groups) map.set(String(g._id), g.name);
  return map;
}

export function docNameIds(doc: {
  ownerId: Types.ObjectId;
  deletedBy?: Types.ObjectId | null;
  grants: { principalId: Types.ObjectId }[];
}) {
  return [doc.ownerId, doc.deletedBy, ...doc.grants.map((g) => g.principalId)];
}

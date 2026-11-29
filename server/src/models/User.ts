import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

export const ROLES = ['admin', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

const userSchema = new Schema(
  {
    username: { type: String, required: true, unique: true, lowercase: true, trim: true },
    displayName: { type: String, required: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ROLES, required: true },
    // Single source of truth for group membership (ARCHITECTURE §2.1, §6).
    groupIds: { type: [Schema.Types.ObjectId], ref: 'Group', default: [] },
  },
  { timestamps: true },
);

// "Members of group" lookups (multikey).
userSchema.index({ groupIds: 1 });

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };
export const User = model('User', userSchema);

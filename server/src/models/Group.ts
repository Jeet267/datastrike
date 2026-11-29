import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

const groupSchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  // Membership lives on users.groupIds, not here.
  { timestamps: { createdAt: true, updatedAt: false } },
);

export type GroupDoc = InferSchemaType<typeof groupSchema> & { _id: Types.ObjectId };
export const Group = model('Group', groupSchema);

import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

const versionSchema = new Schema(
  {
    docId: { type: Schema.Types.ObjectId, ref: 'Document', required: true },
    number: { type: Number, required: true },
    // Server-generated path relative to STORAGE_DIR; never derived from the user's filename.
    storageKey: { type: String, required: true },
    size: { type: Number, required: true },
    sha256: { type: String, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // MVP inserts rows only after the file rename succeeds, so rows are always 'committed'.
    // 'pending' is part of the designed-only recovery path (ARCHITECTURE §7).
    status: { type: String, enum: ['pending', 'committed'], required: true, default: 'committed' },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

versionSchema.index({ docId: 1, number: 1 }, { unique: true });
versionSchema.index(
  { status: 1, createdAt: 1 },
  { partialFilterExpression: { status: 'pending' } },
);

export type VersionDoc = InferSchemaType<typeof versionSchema> & { _id: Types.ObjectId };
export const Version = model('Version', versionSchema);

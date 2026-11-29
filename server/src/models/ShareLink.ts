import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

const SEVEN_DAYS_S = 7 * 24 * 60 * 60;

const shareLinkSchema = new Schema(
  {
    docId: { type: Schema.Types.ObjectId, ref: 'Document', required: true },
    // sha256(token). The raw token is returned once at creation and never stored.
    tokenHash: { type: String, required: true, unique: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

shareLinkSchema.index({ docId: 1, expiresAt: -1 });
// Housekeeping only: rows disappear 7 days after expiry. Validity is always checked in code.
shareLinkSchema.index({ expiresAt: 1 }, { expireAfterSeconds: SEVEN_DAYS_S });

export type ShareLinkDoc = InferSchemaType<typeof shareLinkSchema> & { _id: Types.ObjectId };
export const ShareLink = model('ShareLink', shareLinkSchema);

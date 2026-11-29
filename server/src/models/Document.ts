import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

export const DOC_TYPES = ['pdf', 'csv', 'txt'] as const;
export type DocType = (typeof DOC_TYPES)[number];

// 'uploading' is designed-only (ARCHITECTURE "Implementation scope"); 'purging' is the purge lock value.
export const DOC_STATES = ['uploading', 'active', 'trashed', 'purging'] as const;
export type DocState = (typeof DOC_STATES)[number];

export const ACCESS_LEVELS = ['view', 'edit'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

const grantSchema = new Schema(
  {
    principalType: { type: String, enum: ['user', 'group'], required: true },
    principalId: { type: Schema.Types.ObjectId, required: true },
    level: { type: String, enum: ACCESS_LEVELS, required: true },
    grantedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    grantedAt: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false },
);

const currentVersionSchema = new Schema(
  {
    versionId: { type: Schema.Types.ObjectId, ref: 'Version', required: true },
    number: { type: Number, required: true },
    size: { type: Number, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    uploadedAt: { type: Date, required: true },
  },
  { _id: false },
);

const documentSchema = new Schema(
  {
    filename: { type: String, required: true },
    filenameLower: { type: String, required: true },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: DOC_TYPES, required: true },
    state: { type: String, enum: DOC_STATES, required: true, default: 'active' },
    // Atomic version counter: always $inc, never versions.length + 1.
    versionSeq: { type: Number, required: true, default: 0 },
    current: { type: currentVersionSchema, required: false },
    // Embedded ACL (ARCHITECTURE §2.2). Never touched by soft delete.
    grants: { type: [grantSchema], default: [] },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    purgeAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Synchronous hook (no `next`), so it works the same on Mongoose 8 and 9.
documentSchema.pre('validate', function setFilenameLower() {
  if (this.filename) this.filenameLower = this.filename.toLowerCase();
});

// §2.3 indexes
documentSchema.index({ ownerId: 1, state: 1, updatedAt: -1 }); // "mine" branch
documentSchema.index({ 'grants.principalId': 1, state: 1, updatedAt: -1 }); // shared / via group (multikey)
documentSchema.index({ state: 1, updatedAt: -1 }); // admin list
documentSchema.index(
  { state: 1, purgeAt: 1 },
  { partialFilterExpression: { state: 'trashed' } }, // janitor
);

export type DocumentDoc = InferSchemaType<typeof documentSchema> & { _id: Types.ObjectId };
export const DocumentModel = model('Document', documentSchema);

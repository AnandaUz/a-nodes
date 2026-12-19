import mongoose, { Schema } from "mongoose";

export interface INodeRevision {
  nodeId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  v: number;
  t: string;
  createdAt: Date;
}

const NODE_REVISION_TTL_SECONDS = 60 * 24 * 60 * 60; // 60 дней

const NodeRevisionSchema = new Schema<INodeRevision>(
  {
    nodeId: { type: Schema.Types.ObjectId, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, required: true, index: true },
    v: { type: Number, required: true },
    t: { type: String, required: true },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { versionKey: false },
);

NodeRevisionSchema.index({ nodeId: 1, createdAt: -1 });
NodeRevisionSchema.index({ createdAt: 1 }, { expireAfterSeconds: NODE_REVISION_TTL_SECONDS });

export const NodeRevision: mongoose.Model<INodeRevision> =
  (mongoose.models.NodeRevision as mongoose.Model<INodeRevision>) ||
  mongoose.model<INodeRevision>("NodeRevision", NodeRevisionSchema);

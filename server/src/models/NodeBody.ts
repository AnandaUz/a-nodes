import mongoose, { Model, Document } from "mongoose";

export interface INodeBodyDocument extends Document {
  _id: mongoose.Types.ObjectId;
  nodeId: mongoose.Types.ObjectId;
  UI?: mongoose.Types.ObjectId;
  fullText: string;
  hash: string;
  byteLength: number;
  updatedAt: Date;
}

const nodeBodySchema = new mongoose.Schema<INodeBodyDocument>(
  {
    nodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Nodes",
      required: true,
      unique: true,
    },
    UI: {
      type: mongoose.Schema.Types.ObjectId,
      index: true,
    },
    fullText: {
      type: String,
      required: true,
    },
    hash: {
      type: String,
      required: true,
    },
    byteLength: {
      type: Number,
      required: true,
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    versionKey: false,
  },
);

nodeBodySchema.index({ UI: 1, updatedAt: -1 });

export const NodeBody: Model<INodeBodyDocument> =
  mongoose.models["NodeBodies"] ||
  mongoose.model<INodeBodyDocument>("NodeBodies", nodeBodySchema, "NodeBodies");

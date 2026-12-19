import mongoose, { Model, Document } from "mongoose";
import type {
  AttachmentProvider,
  AttachmentStatus,
} from "../../../shared/types/IAttachment.js";

export interface IAttachmentDocument extends Document {
  _id: mongoose.Types.ObjectId;
  UI: mongoose.Types.ObjectId;
  nodeId?: mongoose.Types.ObjectId | null;
  objectKey: string;
  bucket: string;
  provider: AttachmentProvider;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
  status: AttachmentStatus;
  createdAt: Date;
  updatedAt: Date;
}

const attachmentSchema = new mongoose.Schema<IAttachmentDocument>(
  {
    UI: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    nodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Nodes",
      default: null,
    },
    objectKey: {
      type: String,
      required: true,
      unique: true,
    },
    bucket: {
      type: String,
      required: true,
    },
    provider: {
      type: String,
      enum: ["gcs", "s3"],
      required: true,
    },
    fileName: {
      type: String,
      required: true,
    },
    mimeType: {
      type: String,
      required: true,
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 1,
    },
    sha256: {
      type: String,
    },
    status: {
      type: String,
      enum: ["pending", "ready", "deleted"],
      default: "pending",
      required: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

attachmentSchema.index({ UI: 1, status: 1, createdAt: -1 });
attachmentSchema.index({ nodeId: 1, status: 1 });

export const Attachment: Model<IAttachmentDocument> =
  mongoose.models["Attachments"] ||
  mongoose.model<IAttachmentDocument>(
    "Attachments",
    attachmentSchema,
    "Attachments",
  );

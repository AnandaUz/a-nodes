import mongoose, { Schema } from "mongoose";

export interface IDeskChange {
  deskId: string;
  nodeId: mongoose.Types.ObjectId;
  op: "move_out" | "delete";
  at: Date;
  seq?: number;
}

const DeskChangeSchema = new Schema<IDeskChange>(
  {
    deskId: { type: String, required: true, index: true },
    nodeId: { type: Schema.Types.ObjectId, required: true },
    op: { type: String, enum: ["move_out", "delete"], required: true },
    at: { type: Date, required: true, index: true },
    seq: { type: Number },
  },
  { versionKey: false },
);

DeskChangeSchema.index({ deskId: 1, at: 1 });
DeskChangeSchema.index({ deskId: 1, seq: 1 });
DeskChangeSchema.index({ at: 1 }, { expireAfterSeconds: 14 * 24 * 60 * 60 });

export const DeskChange: mongoose.Model<IDeskChange> =
  (mongoose.models.DeskChange as mongoose.Model<IDeskChange>) ||
  mongoose.model<IDeskChange>("DeskChange", DeskChangeSchema);

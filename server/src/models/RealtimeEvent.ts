import mongoose, { Schema, Document } from "mongoose";

export interface IRealtimeEvent extends Document {
  channel: string;
  event: Record<string, unknown>;
  excludeClientId?: string | null;
  originInstanceId: string;
  createdAt: Date;
}

const RealtimeEventSchema = new Schema<IRealtimeEvent>(
  {
    channel: { type: String, required: true, index: true },
    event: { type: Schema.Types.Mixed, required: true },
    excludeClientId: { type: String, default: null },
    originInstanceId: { type: String, required: true },
    createdAt: { type: Date, default: Date.now },
  },
  { versionKey: false },
);

RealtimeEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 300 });

export const RealtimeEvent =
  mongoose.models.RealtimeEvent ||
  mongoose.model<IRealtimeEvent>("RealtimeEvent", RealtimeEventSchema);

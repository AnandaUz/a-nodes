import mongoose, { Model, Document } from "mongoose";
import type { INodeDB } from "../../../shared/types/INodeDB.js";

export interface INodeDocument
  extends Omit<INodeDB, "_id" | "UI" | "pI" | "c" | "out">, Document {
  _id: mongoose.Types.ObjectId;
  UI: mongoose.Types.ObjectId;
  pI?: mongoose.Types.ObjectId | null;
  c?: mongoose.Types.ObjectId | null;
  lastOpId?: string;
  maxLID?: number;
  deskSeq?: number;
  seq?: number;
}

const exDataSchema = new mongoose.Schema(
  {
    ownerNodesIds: {
      type: [mongoose.Schema.Types.ObjectId],
      default: undefined,
    },
    bgColor: { type: String },
    tColor: { type: String },
    repeatMode: { type: String },
    repeatDay: { type: Date },
    url: { type: String },
    h: { type: String },
    hh: { type: Number },
    shape: { type: String },
    attachments: {
      type: [
        new mongoose.Schema(
          {
            attachmentId: { type: String, required: true },
            objectKey: { type: String, required: true },
            fileName: { type: String, required: true },
            mimeType: { type: String, required: true },
            sizeBytes: { type: Number, required: true },
            sha256: { type: String },
            provider: { type: String },
            bucket: { type: String },
            createdAt: { type: String },
          },
          { _id: false },
        ),
      ],
      default: undefined,
    },
  },
  { _id: false },
);

const linkSchema = new mongoose.Schema(
  {
    t: { type: Number, required: true },
    tId: { type: String },
    c: { type: String },
    w: { type: Number },
    a: { type: Number },
    d: { type: Number },
  },
  { _id: false },
);

const nodeSchema = new mongoose.Schema<INodeDocument>({
  s: { type: Number }, // разные переменные
  v: { type: Number, default: 1 }, // ревизия узла
  UI: {
    type: mongoose.Schema.Types.ObjectId,
  },
  pI: {
    type: mongoose.Schema.Types.ObjectId,
  },
  x: { type: Number },
  y: { type: Number },
  T: { type: Number },
  inTrash: { type: Boolean },
  lU: { type: Date },
  t: { type: String },
  hasBody: { type: Boolean },
  L: { type: Number },
  exData: {
    type: exDataSchema,
    default: undefined, // не записывать если пустой
  },
  A: { type: Number }, //переменные для клонов LNode_TEClone,
  P: { type: Number }, //настройки LNode_Page (selectedOutLID + outLimit)
  c: { type: mongoose.Schema.Types.ObjectId, ref: "Nodes" }, // ID оригинальной ноды для клона (sourceNodeId / clone of)
  f: { type: [Number], default: undefined }, //родители фреймов
  D: { type: Number }, //переменные для repeatMode и разных дат,
  K: { type: [linkSchema], default: undefined }, //исходящие связи ноды
  deadline: { type: String }, //календарная дата дедлайна YYYY-MM-DD
  dayCount: { type: Number }, //длительность задачи в днях
  planY: { type: Number }, //координата Y на !стрПлан
  planReroute: { type: Boolean }, //reroute-нода, созданная на !стрПлан
  i: { type: Boolean },
  o: { type: Boolean },
  lastOpId: { type: String },
  maxLID: { type: Number },
  deskSeq: { type: Number },
  seq: { type: Number },
});

// Ключевые индексы для выборок уровня и дельта-синхронизации
nodeSchema.index({ pI: 1, inTrash: 1, lU: -1 });
nodeSchema.index({ UI: 1, inTrash: 1, lU: -1 });
nodeSchema.index({ pI: 1, lU: 1 });
nodeSchema.index({ pI: 1, seq: 1 });
nodeSchema.index({ pI: 1, UI: 1, lU: 1 });
nodeSchema.index({ pI: 1, i: 1 });
nodeSchema.index({ pI: 1, o: 1 });
nodeSchema.index({ T: 1, pI: 1 });
nodeSchema.index({ "exData.url": 1 }, { sparse: true });
nodeSchema.index({ UI: 1 }, { sparse: true });
nodeSchema.index({ T: 1, UI: 1 });
nodeSchema.index({ c: 1 }, { sparse: true });

export const Node: Model<INodeDocument> =
  mongoose.models["Nodes"] ||
  mongoose.model<INodeDocument>("Nodes", nodeSchema);

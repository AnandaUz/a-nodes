import mongoose, { Model, Document } from "mongoose";
import type { INodeDB } from "../../../shared/types/INodeDB.js";

export interface INodeDocument
  extends Omit<INodeDB, "_id" | "UI" | "pI" | "c">, Document {
  _id: mongoose.Types.ObjectId;
  UI: mongoose.Types.ObjectId;
  pI?: mongoose.Types.ObjectId | null;
  c?: mongoose.Types.ObjectId | null;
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
  },
  { _id: false },
);

const outNodeItemSchema = new mongoose.Schema(
  {
    _id: { type: String },
    lID: { type: Number },
    parentLID: { type: Number },
    t: { type: String },
    tab: { type: Number },
    index: { type: Number },
    c: { type: String },
    s: { type: Number },
    D: { type: Number },
    ancestors: { type: [String], default: undefined },
    outNodeTitle: { type: String, default: undefined },
  },
  { _id: false },
);

const outFrameSchema = new mongoose.Schema(
  {
    _id: { type: String },
    lID: { type: Number },
    t: { type: String },
    ancestors: { type: [String], default: undefined },
    items: { type: [outNodeItemSchema], default: [] },
  },
  { _id: false },
);

const nodeSchema = new mongoose.Schema<INodeDocument>({
  s: { type: Number }, // разные переменные
  //   _id: {
  //     type: mongoose.Schema.Types.ObjectId,
  //     required: true,s
  //   },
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
  ok: { type: Boolean },
  L: { type: Number },
  exData: {
    type: exDataSchema,
    default: undefined, // не записывать если пустой
  },
  A: { type: Number }, //переменные для клонов LNode_TEClone,
  P: { type: Number }, //настройки LNode_Page (selectedOutLID + outLimit)
  out: { type: [outFrameSchema], default: undefined }, //слепок OUT-фреймов страницы
  c: { type: mongoose.Schema.Types.ObjectId, ref: "Nodes" }, // ID оригинальной ноды для клона (sourceNodeId / clone of)
  f: { type: [Number], default: undefined }, //родители фреймов
  D: { type: Number }, //переменные для repeatMode и разных дат,
  i: { type: Boolean },
  o: { type: Boolean },
});

// Ключевые индексы для выборок уровня и дельта-синхронизации
nodeSchema.index({ pI: 1, inTrash: 1 });
nodeSchema.index({ pI: 1, lU: 1 });
nodeSchema.index({ pI: 1, i: 1 });
nodeSchema.index({ pI: 1, o: 1 });
nodeSchema.index({ T: 1, pI: 1 });
nodeSchema.index({ "exData.url": 1 }, { sparse: true });
nodeSchema.index({ UI: 1 }, { sparse: true });
nodeSchema.index({ T: 1, UI: 1 });
nodeSchema.index({ _id: 1, T: 1, UI: 1 });
nodeSchema.index({ c: 1 }, { sparse: true });

export const Node: Model<INodeDocument> =
  mongoose.models["Nodes"] ||
  mongoose.model<INodeDocument>("Nodes", nodeSchema);

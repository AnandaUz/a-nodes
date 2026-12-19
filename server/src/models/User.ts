import { Schema, model, Document } from "mongoose";
import { IUser } from "../../../shared/types/IUser";

export interface IRefreshSession {
  hash: string;
  expiresAt: Date;
  previousHash?: string;
  previousHashExpiresAt?: Date;
  userAgent?: string;
  createdAt: Date;
}

export interface IUserDocument extends IUser, Document {
  refreshTokenHashes?: string[];
  refreshSessions?: IRefreshSession[];
  tokensRevokedBefore?: Date;
  maxLID?: number;
  deskSeq?: number;
  storageUsedBytes?: number;
  storageQuotaBytes?: number;
}

const userSchema = new Schema<IUserDocument>({
  googleId: {
    type: String,
    required: true,
    unique: true, // База не даст создать двух юзеров с одинаковым ID
    trim: true, // Удалит лишние пробелы по краям
  },
  email: {
    type: String,
  },
  picture: {
    type: String,
  },
  isRegistered: {
    type: Boolean,
    default: false,
  },
  token: {
    type: String,
    select: false,
  },
  refreshTokenHash: {
    type: String,
    select: false,
  },
  refreshTokenHashes: {
    type: [String],
    select: false,
    default: [],
  },
  refreshSessions: {
    type: [
      {
        hash: { type: String, required: true },
        expiresAt: { type: Date, required: true },
        previousHash: { type: String },
        previousHashExpiresAt: { type: Date },
        userAgent: { type: String },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    select: false,
    default: [],
  },
  tokensRevokedBefore: {
    type: Date,
    select: false,
  },
  createdAt: {
    type: Date,
    default: Date.now, // Проставит дату создания автоматически
  },
  name: {
    type: String,
    required: true,
  },
  lastActiveAt: {
    type: Date,
    default: Date.now,
  },
  pageViewsCount: {
    type: Number,
    default: 1,
  },
  settings: {
    homeId: {
      type: String,
    },
  },
  maxLID: {
    type: Number,
  },
  deskSeq: {
    type: Number,
  },
  storageUsedBytes: {
    type: Number,
    default: 0,
  },
  storageQuotaBytes: {
    type: Number,
  },
});

// 3. Создаем модель: это "пульт управления" коллекцией пользователей.
export const User = model<IUserDocument>("users", userSchema);

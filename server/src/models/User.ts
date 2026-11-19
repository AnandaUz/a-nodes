import { Schema, model, Document } from "mongoose";
import { IUser } from "../../../shared/types/IUser";

export interface IUserDocument extends IUser, Document {
  refreshTokenHashes?: string[];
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
});

// 3. Создаем модель: это "пульт управления" коллекцией пользователей.
export const User = model<IUserDocument>("users", userSchema);

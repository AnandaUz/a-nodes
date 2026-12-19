import dns from "dns";
import mongoose from "mongoose";
import "../config";
import { Node } from "../models/Node";

dns.setServers(["8.8.8.8", "1.1.1.1"]);

const DB_URL =
  process.env.MONGODB_URI_CLOUD ||
  process.env.MONGODB_URI ||
  "mongodb://127.0.0.1:27017";
const DB_NAME = process.env.MONGODB_BASE_NAME || "a-nodes";

async function run() {
  if (!process.env.CONFIRM_MIGRATION) {
    throw new Error(
      "Одноразовый скрипт миграции. Для запуска задайте CONFIRM_MIGRATION=1",
    );
  }
  console.log(`Подключение к MongoDB: ${DB_NAME}...`);
  await mongoose.connect(DB_URL, { dbName: DB_NAME });

  console.log("Сброс настроек стилей связей (c, w, a, d) в коллекции nodes...");
  const res = await Node.collection.updateMany(
    {
      $or: [
        { "K.c": { $exists: true } },
        { "K.w": { $exists: true } },
        { "K.a": { $exists: true } },
        { "K.d": { $exists: true } },
      ],
    },
    {
      $unset: {
        "K.$[].c": "",
        "K.$[].w": "",
        "K.$[].a": "",
        "K.$[].d": "",
      },
    },
  );

  console.log(
    `Готово: найдено ${res.matchedCount}, обновлено ${res.modifiedCount} документов.`,
  );

  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Ошибка при сбросе настроек связей:", err);
  process.exit(1);
});

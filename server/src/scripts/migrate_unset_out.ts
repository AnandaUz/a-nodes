import dns from "dns";
import mongoose from "mongoose";
import "../config";
import { cleanupLegacyOutField } from "./migrations";

dns.setServers(["8.8.8.8", "1.1.1.1"]);

const DB_URL =
  process.env.MONGODB_URI_CLOUD ||
  process.env.MONGODB_URI ||
  "mongodb://127.0.0.1:27017";
const DB_NAME = process.env.MONGODB_BASE_NAME || "a-nodes";

async function run() {
  if (!process.env.CONFIRM_MIGRATION) {
    throw new Error("Одноразовый скрипт миграции. Для запуска задайте CONFIRM_MIGRATION=1");
  }
  console.log(`Подключение к MongoDB: ${DB_NAME}...`);
  await mongoose.connect(DB_URL, { dbName: DB_NAME });

  console.log("Запуск очистки устаревшего поля out в коллекции nodes...");
  const result = await cleanupLegacyOutField();
  console.log(`Очистка завершена: удалено поле out у ${result.cleanedCount} документов.`);

  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Ошибка при очистке поля out:", err);
  process.exit(1);
});

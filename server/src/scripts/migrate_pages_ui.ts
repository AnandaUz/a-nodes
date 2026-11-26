import dns from "dns";
import mongoose from "mongoose";
import "../config";
import { migratePagesUI } from "./migrations";

dns.setServers(["8.8.8.8", "1.1.1.1"]);

const DB_URL = process.env.MONGODB_URI_CLOUD || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
const DB_NAME = process.env.MONGODB_BASE_NAME || "a-nodes";

async function run() {
  if (!process.env.CONFIRM_MIGRATION) {
    throw new Error("Одноразовый скрипт миграции. Для запуска задайте CONFIRM_MIGRATION=1");
  }
  console.log(`Подключение к MongoDB: ${DB_NAME}...`);
  await mongoose.connect(DB_URL, { dbName: DB_NAME });

  console.log("Запуск миграции владения страниц (UI)...");
  const result = await migratePagesUI();
  console.log(`Миграция завершена успешно:`);
  console.log(`- Обновлено страниц (T=4): ${result.updatedPagesCount}`);
  console.log(`- Очищено дочерних нод (T!=4): ${result.cleanedNodesCount}`);

  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Ошибка при миграции UI:", err);
  process.exit(1);
});

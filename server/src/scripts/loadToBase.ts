import dns from "dns";
import mongoose from "mongoose";
import "../config";

dns.setServers(["8.8.8.8", "1.1.1.1"]); // добавь это в самое начало скрипта, до подключения к Mongo

const LOCAL_DB =
  process.env.MONGODB_URI_LOCAL || "mongodb://localhost:27017/a-nodes";
const ATLAS_DB = process.env.MONGODB_URI_CLOUD;
const DB_NAME = process.env.MONGODB_BASE_NAME || "a-nodes";

async function migrate() {
  if (!process.env.CONFIRM_MIGRATION) {
    throw new Error("Одноразовый скрипт миграции. Для запуска задайте CONFIRM_MIGRATION=1");
  }
  if (!ATLAS_DB) {
    throw new Error("MONGODB_URI_CLOUD не задан в переменных окружения (.env)");
  }
  const localConn = await mongoose
    .createConnection(LOCAL_DB, { dbName: DB_NAME })
    .asPromise();
  const atlasConn = await mongoose
    .createConnection(ATLAS_DB, { dbName: DB_NAME })
    .asPromise();

  console.log("Подключено к обеим базам");
  if (!localConn.db) return;
  if (!atlasConn.db) return;

  // получаем список всех коллекций локальной базы
  const collections = await localConn.db.listCollections().toArray();
  console.log(`Найдено коллекций: ${collections.length}`);

  for (const { name } of collections) {
    const localCol = localConn.db.collection(name);
    const atlasCol = atlasConn.db.collection(name);

    const docs = await localCol.find({}).toArray();
    console.log(`[${name}] документов: ${docs.length}`);

    if (docs.length === 0) continue;

    // батчами по 1000, чтобы не перегрузить
    const batchSize = 1000;
    for (let i = 0; i < docs.length; i += batchSize) {
      const batch = docs.slice(i, i + batchSize);
      try {
        await atlasCol.insertMany(batch, { ordered: false });
      } catch (err) {
        console.log(
          `[${name}] часть дублей пропущена:`,
          // err.writeErrors?.length ?? 0,
        );
      }
      console.log(
        `[${name}] загружено ${Math.min(i + batchSize, docs.length)}/${docs.length}`,
      );
    }
  }

  await localConn.close();
  await atlasConn.close();
  console.log("Готово!");
}

migrate().catch(console.error);

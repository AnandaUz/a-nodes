import "./server/src/config";
import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import { connectDB } from "./server/src/db";
import { getBackupDir } from "./server/src/services/backup.service";

// Режим по умолчанию — local (в отличие от сервера). Облако только с явным подтверждением.
const mode = (process.env.DB_MODE || "local").toLowerCase();
const uri = mode === "local" ? process.env.MONGODB_URI_LOCAL : process.env.MONGODB_URI_CLOUD;
if (!uri) throw new Error(`Mongo URI для режима "${mode}" не найден в .env`);
process.env.MONGODB_URI = uri;

const drop = process.argv.includes("--drop");

if (mode === "cloud" && !process.env.FORCE_RESTORE) {
  throw new Error("Восстановление в cloud требует FORCE_RESTORE=1");
}
if (drop && mode === "cloud" && !process.env.FORCE_DROP) {
  throw new Error("--drop на cloud требует FORCE_DROP=1");
}

async function main() {
  const dir = getBackupDir();
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".json")) : [];
  if (files.length === 0) throw new Error(`Нет *.json бэкапов в ${dir}`);

  console.log(`[restore] ${dir} -> ${mode}${drop ? " (с очисткой коллекций)" : ""}`);
  await connectDB();
  const db = mongoose.connection.db;
  if (!db) throw new Error("Нет подключения к БД");
  const { EJSON } = mongoose.mongo.BSON;

  for (const file of files) {
    const name = path.basename(file, ".json");
    const docs = EJSON.parse(fs.readFileSync(path.join(dir, file), "utf-8")) as Record<string, unknown>[];
    const col = db.collection(name);
    if (drop) await col.deleteMany({});
    if (docs.length) {
      await col.bulkWrite(
        docs.map((d) => ({ replaceOne: { filter: { _id: d._id as never }, replacement: d, upsert: true } })),
      );
    }
    console.log(`[restore] ${name}: ${docs.length}`);
  }
  await mongoose.disconnect();
  console.log("[restore] Готово");
}

main().catch((err) => {
  console.error("[restore] Ошибка:", err);
  process.exit(1);
});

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

export async function syncNodeIndexesReport(options?: {
  dryRun?: boolean;
}): Promise<{
  before: string[];
  after: string[];
  dropped: string[];
  created: string[];
}> {
  const beforeDocs = await Node.collection.indexes();
  const before = beforeDocs
    .map((idx) => idx.name)
    .filter((name): name is string => typeof name === "string");

  if (options?.dryRun) {
    const diff = await Node.diffIndexes();
    return {
      before,
      after: before,
      dropped: diff.toDrop,
      created: diff.toCreate.map((d) => JSON.stringify(d)),
    };
  }

  const dropped = await Node.syncIndexes();
  const afterDocs = await Node.collection.indexes();
  const after = afterDocs
    .map((idx) => idx.name)
    .filter((name): name is string => typeof name === "string");

  const beforeSet = new Set(before);
  const created = after.filter((name) => !beforeSet.has(name));

  return { before, after, dropped, created };
}

async function run() {
  const dryRun = process.argv.includes("--dry-run");
  console.log(`Подключение к MongoDB: ${DB_NAME}...`);
  await mongoose.connect(DB_URL, { dbName: DB_NAME });

  console.log(
    dryRun
      ? "Проверка расхождений индексов коллекции Nodes (dry-run)..."
      : "Синхронизация индексов коллекции Nodes (Node.syncIndexes)...",
  );

  const report = await syncNodeIndexesReport({ dryRun });
  console.log(`Индексов до: ${report.before.length}`);
  console.log(`Удалено: ${report.dropped.length > 0 ? report.dropped.join(", ") : "нет"}`);
  console.log(`Создано: ${report.created.length > 0 ? report.created.join(", ") : "нет"}`);
  console.log(`Индексов после: ${report.after.length}`);

  await mongoose.disconnect();
}

if (
  typeof process !== "undefined" &&
  process.argv[1] &&
  process.argv[1].endsWith("syncNodeIndexes.ts")
) {
  run().catch((err) => {
    console.error("Ошибка синхронизации индексов Nodes:", err);
    process.exit(1);
  });
}

import dns from "dns";
import mongoose from "mongoose";
import "../config";

dns.setServers(["8.8.8.8", "1.1.1.1"]);

const DB_URL = process.env.MONGODB_URI_CLOUD;
const DB_NAME = process.env.MONGODB_BASE_NAME || "a-nodes";

async function cleanup() {
  if (!process.env.CONFIRM_CLEAN_TRASH) {
    throw new Error("Очистка корзины в облачной БД требует флага подтверждения CONFIRM_CLEAN_TRASH=1");
  }
  if (!DB_URL) {
    throw new Error("MONGODB_URI_CLOUD не задан в переменных окружения (.env)");
  }
  const conn = await mongoose
    .createConnection(DB_URL, { dbName: DB_NAME })
    .asPromise();

  if (!conn.db) return;
  const Node = conn.db.collection("nodes");

  //   return;

  const filter = {
    inTrash: true,
    D: { $exists: false },
    "exData.repeatMode": { $exists: false },
    "exData.repeatDay": { $exists: false },
  };

  const count = await Node.countDocuments(filter);
  console.log(`Будет удалено: ${count}`);

  const result = await Node.deleteMany(filter);
  console.log(`Удалено нод: ${result.deletedCount}`);

  await conn.close();
}

cleanup().catch(console.error);

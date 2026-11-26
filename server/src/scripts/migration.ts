import mongoose from "mongoose";

if (!process.env.CONFIRM_MIGRATION) {
  throw new Error("Одноразовый скрипт миграции. Для запуска задайте CONFIRM_MIGRATION=1");
}

// ─── Конфиги (не коммитить!) ──────────────────────────────────
const OLD_DB = "mongodb://localhost:27017/harmonizer";
const NEW_DB = "mongodb://localhost:27017/a-nodes";

const OLD_PAGE_ID = "6a21815a36d0c6734d0afd16";
const NEW_PAGE_ID = "6a217eec3f6bb77979b18240";
// const USER_ID = "user_id_сюда";
// ──────────────────────────────────────────────────────────────

const oldSchema = new mongoose.Schema(
  {
    title: { type: String },
    x: Number,
    y: Number,
    parentId: mongoose.Schema.Types.ObjectId,
    type: Number,
    inTrash: Boolean,
    pageId: mongoose.Schema.Types.ObjectId,
    dateChange: Date,
    className: String,
    data: mongoose.Schema.Types.Mixed,
    sub: Number,
    points: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
    connections: { type: mongoose.Schema.Types.Mixed, default: undefined },
  },
  { strict: false },
);

const newSchema = new mongoose.Schema(
  {
    userId: mongoose.Schema.Types.ObjectId,
    pageId: mongoose.Schema.Types.ObjectId,
    x: Number,
    y: Number,
    type: Number,
    inTrash: Boolean,
    lastUpdate: Date,
    title: String,
    ok: Boolean,
    exData: {
      ownerNodesIds: {
        type: [mongoose.Schema.Types.ObjectId],
        default: undefined,
      },
      color: String,
    },
  },
  { strict: false },
);

async function migrate() {
  // подключаемся к двум базам
  const oldConn = await mongoose.createConnection(OLD_DB).asPromise();
  const newConn = await mongoose.createConnection(NEW_DB).asPromise();

  const OldNode = oldConn.model("Node", oldSchema, "notes_nodes"); // название коллекции
  const NewNode = newConn.model("Node", newSchema, "nodes");

  // берём ноды старой страницы
  const oldNodes = await OldNode.find({
    pageId: new mongoose.Types.ObjectId(OLD_PAGE_ID),
  });
  console.log(`Найдено нод: ${oldNodes.length}`);

  if (!oldNodes.length) {
    console.log("Ноды не найдены, проверь OLD_PAGE_ID и название коллекции");
    process.exit(0);
  }

  // маппим в новый формат
  const newNodes = oldNodes.map((n) => ({
    //     userId: new mongoose.Types.ObjectId(USER_ID),
    pageId: new mongoose.Types.ObjectId(NEW_PAGE_ID),
    x: n.x,
    y: n.y,
    type: n.type,
    //     inTrash: n.inTrash,
    lastUpdate: new Date(),
    title: n.title,
  }));

  await NewNode.insertMany(newNodes);
  console.log(`Скопировано нод: ${newNodes.length}`);

  await oldConn.close();
  await newConn.close();
  console.log("Готово");
}

migrate().catch(console.error);

import { readFileSync, readdirSync } from "fs";
import { execFileSync } from "child_process";

const BACKUP_ROOT = "D:/_sites/bd_backUp";

const env: Record<string, string> = {};
for (const line of readFileSync(`${__dirname}/.env`, "utf-8").split(/\r?\n/)) {
  const cleanLine = line.replace(/#.*$/, "").trim();
  const m = cleanLine.match(/^\s*([\w]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "").trim();
}

const mode = (process.env.DB_MODE || env.DB_MODE || "local").toLowerCase();
const uri = mode === "local" ? env.MONGODB_URI_LOCAL : env.MONGODB_URI_CLOUD;
const dbName = env.MONGODB_BASE_NAME;
if (!uri) throw new Error(`Mongo URI for mode "${mode}" not found in .env`);

// последний бэкап (имена mydb-YYYYMMDD-HHmm сортируются лексикографически)
const last = readdirSync(BACKUP_ROOT)
  .filter((n) => n.startsWith("mydb-"))
  .sort()
  .pop();
if (!last) throw new Error(`No backups in ${BACKUP_ROOT}`);
const dir = `${BACKUP_ROOT}/${last}`;

// npm run restore:db -- --drop  => предварительно очистит коллекции
const drop = process.argv.includes("--drop");

if (drop && mode === "cloud" && !process.env.FORCE_DROP) {
  throw new Error("Удаление продакшн-коллекций (--drop на cloud) требует явного подтверждения переменной FORCE_DROP=1");
}

console.log(`Restoring ${dir} -> ${dbName || "all dbs"}${drop ? " (with drop)" : ""}`);

const args = [`--uri=${uri}`];
if (dbName) args.push(`--nsInclude=${dbName}.*`);
if (drop) args.push("--drop");
args.push(dir);
execFileSync("mongorestore", args, { stdio: "inherit" });

console.log("\n!!! Restore finished\n");

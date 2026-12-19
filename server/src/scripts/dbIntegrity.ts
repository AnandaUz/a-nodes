import "../config";
import mongoose from "mongoose";
import { connectDB } from "../db";
import { runDbMaintenanceCycle } from "../services/dbIntegrity.service";

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  await connectDB();

  try {
    const result = await runDbMaintenanceCycle({ dryRun });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await mongoose.connection.close();
  }
}

main().catch((err) => {
  console.error("[script:dbIntegrity] Фатальная ошибка:", err);
  process.exit(1);
});

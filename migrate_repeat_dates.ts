import "./server/src/config";
import { connectDB } from "./server/src/db";
import { Node } from "./server/src/models/Node";
import mongoose from "mongoose";

const START_DATE_UTC_MS = Date.UTC(2020, 0, 1);
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const OLD_START_DATE_UTC_MS = Date.UTC(2026, 9, 13); // 13 октября 2026

const isApply = process.argv.includes("--apply");

async function main() {
  console.log(`[migration] Подключение к БД (режим: ${isApply ? "ПРИМЕНЕНИЕ" : "DRY-RUN"})...`);
  await connectDB();

  const now = new Date();
  const nodes = await Node.find({ D: { $gt: 0 } }).lean();
  console.log(`[migration] Найдено нод с полем D > 0: ${nodes.length}`);

  let updatedCount = 0;

  for (const node of nodes) {
    const rawD = node.D ?? 0;
    const mode = rawD & 7;
    const days = (rawD >>> 3) & 8191;

    if (days === 0) continue;

    // Распаковываем дату
    const utcDate = new Date(START_DATE_UTC_MS + (days - 1) * MS_PER_DAY);
    const isOldEpoch = utcDate.getUTCFullYear() < 2026;

    let realDate: Date;
    if (isOldEpoch) {
      realDate = new Date(OLD_START_DATE_UTC_MS + days * MS_PER_DAY);
    } else {
      realDate = utcDate;
    }

    const isExpired = realDate.getTime() < now.getTime();

    let newD: number | null = null;
    if (isExpired) {
      // Дата прошла: для повторяющихся нод оставляем только mode, для разовых сбрасываем
      newD = mode > 0 ? mode : null;
    } else {
      // Дата в будущем: упаковываем от новой эпохи (01.01.2020)
      const targetUtcMs = Date.UTC(
        realDate.getUTCFullYear(),
        realDate.getUTCMonth(),
        realDate.getUTCDate(),
      );
      const newDays = Math.floor((targetUtcMs - START_DATE_UTC_MS) / MS_PER_DAY) + 1;
      newD = (mode | (newDays << 3)) >>> 0;
    }

    if (newD !== rawD) {
      updatedCount++;
      const dateStr = realDate.toISOString().slice(0, 10);
      console.log(
        `[migration] Нода ${node._id} ("${node.t ?? ""}"): D=${rawD} (mode=${mode}, date=${dateStr}, ${isOldEpoch ? "старая эпоха" : "новая"}, ${isExpired ? "просрочена" : "актуальна"}) -> новый D=${newD}`,
      );

      if (isApply) {
        if (newD === null) {
          await Node.updateOne({ _id: node._id }, { $unset: { D: 1 } });
        } else {
          await Node.updateOne({ _id: node._id }, { $set: { D: newD } });
        }
      }
    }
  }

  console.log(`[migration] Итого затронуто нод: ${updatedCount} из ${nodes.length}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("[migration] Ошибка:", err);
  process.exit(1);
});

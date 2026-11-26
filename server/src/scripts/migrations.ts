import { Node } from "../models/Node";

/**
 * Миграция владения страниц: гарантирует наличие UI у всех T===4 страниц,
 * наследуя его от родителя (или root), и удаляет UI у всех дочерних нод (T !== 4).
 */
export async function migratePagesUI(): Promise<{ updatedPagesCount: number; cleanedNodesCount: number }> {
  // 1. Очистить UI у обычных нод (T !== 4), у которых есть pI
  const cleanRes = await Node.updateMany(
    { pI: { $ne: null }, T: { $ne: 4 }, UI: { $exists: true, $ne: null } },
    { $unset: { UI: "" } },
  );

  // 2. Найти все страницы T === 4 без UI
  const missingUiPages = await Node.find({
    T: 4,
    $or: [{ UI: { $exists: false } }, { UI: null }],
  })
    .select("_id pI")
    .lean();

  let updatedPagesCount = 0;
  for (const page of missingUiPages) {
    let curr: { _id: unknown; pI?: unknown } | null = page;
    let foundUserId: unknown = null;
    const visited = new Set<string>();

    while (curr && curr.pI) {
      const pidStr = String(curr.pI);
      if (visited.has(pidStr)) break;
      visited.add(pidStr);

      const parent = await Node.findOne({ _id: curr.pI }).select("UI pI").lean<{ _id: unknown; UI?: unknown; pI?: unknown } | null>();
      if (!parent) break;
      if (parent.UI) {
        foundUserId = parent.UI;
        break;
      }
      curr = parent;
    }

    if (foundUserId) {
      await Node.updateOne({ _id: page._id }, { $set: { UI: foundUserId } });
      updatedPagesCount++;
    }
  }

  return {
    updatedPagesCount,
    cleanedNodesCount: cleanRes.modifiedCount ?? 0,
  };
}

/**
 * Одноразовая очистка устаревшего поля `out` в существующих документах Node.
 */
export async function cleanupLegacyOutField(): Promise<{ cleanedCount: number }> {
  const res = await Node.collection.updateMany(
    { out: { $exists: true } },
    { $unset: { out: "" } },
  );
  return { cleanedCount: res.modifiedCount ?? 0 };
}

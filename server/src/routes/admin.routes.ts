import { Router, Request, Response } from "express";
import { authenticate, requireAdmin } from "../middleware/auth.middleware";
import { apiLimiter } from "../middleware/rateLimiters";
import {
  purgeExpiredTrash,
  runDbMaintenanceCycle,
  runGraphIntegrityAudit,
} from "../services/dbIntegrity.service";

const router = Router();

router.use(apiLimiter);
router.use(authenticate);
router.use(requireAdmin);

function parseDryRun(req: Request): boolean {
  return req.query.dryRun === "true" || req.body?.dryRun === true;
}

/**
 * Ручной запуск аудита целостности графа (и опционально очистки корзины).
 */
router.post("/db-integrity", async (req: Request, res: Response) => {
  try {
    const dryRun = parseDryRun(req);
    const includeTrashCleanup =
      req.query.includeTrashCleanup === "true" ||
      req.body?.includeTrashCleanup === true;

    if (includeTrashCleanup) {
      const retentionDays =
        typeof req.body?.retentionDays === "number"
          ? req.body.retentionDays
          : undefined;
      const result = await runDbMaintenanceCycle({ dryRun, retentionDays });
      return res.status(200).json({ ok: true, ...result });
    }

    const integrity = await runGraphIntegrityAudit({ dryRun });
    return res.status(200).json({ ok: true, integrity });
  } catch (err) {
    console.error("[admin/db-integrity] Ошибка аудита целостности:", err);
    return res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : "Ошибка при выполнении аудита целостности БД",
    });
  }
});

/**
 * Ручной запуск автоочистки устаревшей корзины.
 */
router.post("/trash-cleanup", async (req: Request, res: Response) => {
  try {
    const dryRun = parseDryRun(req);
    const retentionDays =
      typeof req.body?.retentionDays === "number"
        ? req.body.retentionDays
        : undefined;
    const trash = await purgeExpiredTrash({ dryRun, retentionDays });
    return res.status(200).json({ ok: true, trash });
  } catch (err) {
    console.error("[admin/trash-cleanup] Ошибка очистки корзины:", err);
    return res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : "Ошибка при очистке устаревшей корзины",
    });
  }
});

export default router;

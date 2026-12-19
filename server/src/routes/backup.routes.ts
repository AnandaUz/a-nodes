import crypto from "crypto";
import { Router, Request, Response } from "express";
import { authenticate, requireAdmin } from "../middleware/auth.middleware";
import { apiLimiter } from "../middleware/rateLimiters";
import {
  restoreDesk,
  restoreUser,
  runCloudBackup,
  type CloudBackupMode,
} from "../services/backup.service";

const router = Router();

function extractSecret(req: Request): string {
  const headerSecret = req.headers["x-cron-secret"];
  if (typeof headerSecret === "string" && headerSecret.trim()) {
    return headerSecret.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  return "";
}

function isValidCronSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Cron-триггер для Cloud Run / внешнего планировщика (ежедневный full + часовой incremental).
 */
router.post("/run", async (req: Request, res: Response) => {
  const expectedSecret = (
    process.env.BACKUP_CRON_SECRET ?? process.env.CRON_SECRET
  )?.trim();
  if (!expectedSecret) {
    return res
      .status(503)
      .json({ error: "BACKUP_CRON_SECRET / CRON_SECRET не настроен на сервере" });
  }

  const providedSecret = extractSecret(req);
  if (!providedSecret || !isValidCronSecret(providedSecret, expectedSecret)) {
    return res.status(401).json({ error: "Неверный секрет планировщика" });
  }

  try {
    const rawMode =
      typeof req.query.mode === "string"
        ? req.query.mode
        : typeof req.body?.mode === "string"
          ? req.body.mode
          : "auto";
    const mode: CloudBackupMode =
      rawMode === "full" || rawMode === "incremental" ? rawMode : "auto";
    const force = req.query.force === "true" || req.body?.force === true;

    const result = await runCloudBackup({ mode, force });
    return res.status(200).json(result);
  } catch (err) {
    console.error("[backup/run] Ошибка облачного бэкапа:", err);
    return res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : "Ошибка при выполнении облачного бэкапа",
    });
  }
});

/**
 * Точечное восстановление одной доски из облачного бэкапа (только для администратора).
 */
router.post(
  "/restore/desk",
  apiLimiter,
  authenticate,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const sourceDeskId =
        typeof req.body?.sourceDeskId === "string"
          ? req.body.sourceDeskId.trim()
          : "";
      if (!sourceDeskId) {
        return res.status(400).json({ error: "Не указан sourceDeskId" });
      }

      const result = await restoreDesk({
        sourceDeskId,
        targetDeskId:
          typeof req.body?.targetDeskId === "string"
            ? req.body.targetDeskId.trim()
            : undefined,
        userId:
          typeof req.body?.userId === "string"
            ? req.body.userId.trim()
            : undefined,
        targetUserId:
          typeof req.body?.targetUserId === "string"
            ? req.body.targetUserId.trim()
            : undefined,
        snapshotPrefix:
          typeof req.body?.snapshotPrefix === "string"
            ? req.body.snapshotPrefix.trim()
            : undefined,
        includeDeleted: req.body?.includeDeleted === true,
        createNewIds:
          typeof req.body?.createNewIds === "boolean"
            ? req.body.createNewIds
            : undefined,
        dryRun: req.body?.dryRun === true,
      });

      return res.status(200).json(result);
    } catch (err) {
      console.error("[backup/restore/desk] Ошибка восстановления доски:", err);
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : "Ошибка при восстановлении доски",
      });
    }
  },
);

/**
 * Точечное восстановление всех досок пользователя из облачного бэкапа (только для администратора).
 */
router.post(
  "/restore/user",
  apiLimiter,
  authenticate,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const userId =
        typeof req.body?.userId === "string" ? req.body.userId.trim() : "";
      if (!userId) {
        return res.status(400).json({ error: "Не указан userId" });
      }

      const result = await restoreUser({
        userId,
        targetUserId:
          typeof req.body?.targetUserId === "string"
            ? req.body.targetUserId.trim()
            : undefined,
        snapshotPrefix:
          typeof req.body?.snapshotPrefix === "string"
            ? req.body.snapshotPrefix.trim()
            : undefined,
        includeDeleted: req.body?.includeDeleted === true,
        dryRun: req.body?.dryRun === true,
      });

      return res.status(200).json(result);
    } catch (err) {
      console.error(
        "[backup/restore/user] Ошибка восстановления пользователя:",
        err,
      );
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : "Ошибка при восстановлении данных пользователя",
      });
    }
  },
);

export default router;

import crypto from "crypto";
import { Router, Request, Response } from "express";
import { sendDailyDelayedDigest } from "../services/telegramDigest.service";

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

router.post("/daily", async (req: Request, res: Response) => {
  const expectedSecret = process.env.CRON_SECRET?.trim();
  if (!expectedSecret) {
    return res
      .status(503)
      .json({ error: "CRON_SECRET не настроен на сервере" });
  }

  const providedSecret = extractSecret(req);
  if (!providedSecret || !isValidCronSecret(providedSecret, expectedSecret)) {
    return res.status(401).json({ error: "Неверный секрет планировщика" });
  }

  try {
    const dryRun = req.query.dryRun === "true";
    const result = await sendDailyDelayedDigest({ dryRun });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    console.error("[digest/daily] Ошибка отправки дайджеста:", err);
    return res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : "Ошибка при формировании или отправке дайджеста",
    });
  }
});

export default router;

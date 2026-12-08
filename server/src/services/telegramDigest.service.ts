import mongoose from "mongoose";
import { Node } from "../models/Node";
import { getUserOwnedPageIds, isValidObjectId } from "./nodeAccess.service";
import {
  daysFromStartDay,
  extractRepeatFromD,
} from "../../../shared/types/INodeDB";

export interface DelayedDigestItem {
  id: string;
  text: string;
  pageId: string | null;
  pageTitle: string | null;
}

export interface DailyDigestResult {
  sent: boolean;
  count: number;
  dateLabel: string;
  message: string;
}

const MAX_TELEGRAM_MESSAGE_LENGTH = 4000;

/** Возвращает год, месяц (1-12), день и строку YYYY-MM-DD в заданном часовом поясе. */
export function getYMDInTimeZone(
  timeZone: string,
  now: Date = new Date(),
): { year: number; month: number; day: number; label: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const map = new Map(parts.map((p) => [p.type, p.value]));
  const year = Number(map.get("year"));
  const month = Number(map.get("month"));
  const day = Number(map.get("day"));
  const label = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, label };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function normalizeNodeText(raw: string | null | undefined): string {
  const cleaned = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "(без текста)";
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

/** Находит отложенные ноды пользователя, дата показа которых наступила сегодня. */
export async function findTodayOpenedDelayedNodes(
  userId: string,
  timeZone: string,
  now: Date = new Date(),
): Promise<{ dateLabel: string; items: DelayedDigestItem[] }> {
  const { year, month, day, label } = getYMDInTimeZone(timeZone, now);
  const targetDays = daysFromStartDay.getDaysForYMD(year, month, day);
  if (targetDays === undefined) {
    return { dateLabel: label, items: [] };
  }

  if (!isValidObjectId(userId)) {
    throw new Error("Некорректный ADMIN_USER_ID для выборки дайджеста");
  }

  const userObjectId = new mongoose.Types.ObjectId(userId);
  const ownedPages = await getUserOwnedPageIds(userId);
  const ownedPageObjectIds = Array.from(ownedPages)
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const ownerFilter =
    ownedPageObjectIds.length > 0
      ? { $or: [{ UI: userObjectId }, { pI: { $in: ownedPageObjectIds } }] }
      : { UI: userObjectId };

  const candidates = await Node.find({
    ...ownerFilter,
    D: { $gt: 0 },
    inTrash: { $ne: true },
  })
    .select("_id t pI D")
    .lean();

  const matched = candidates.filter((doc) => {
    const { days } = extractRepeatFromD(doc.D);
    return days === targetDays;
  });

  if (matched.length === 0) {
    return { dateLabel: label, items: [] };
  }

  const pageIdsToLoad = Array.from(
    new Set(
      matched
        .map((doc) => (doc.pI ? String(doc.pI) : null))
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const pageTitles = new Map<string, string>();
  if (pageIdsToLoad.length > 0) {
    const pageDocs = await Node.find({
      _id: { $in: pageIdsToLoad.map((id) => new mongoose.Types.ObjectId(id)) },
    })
      .select("_id t")
      .lean();
    for (const p of pageDocs) {
      pageTitles.set(String(p._id), normalizeNodeText(p.t));
    }
  }

  const items: DelayedDigestItem[] = matched.map((doc) => {
    const pageId = doc.pI ? String(doc.pI) : null;
    return {
      id: String(doc._id),
      text: normalizeNodeText(doc.t),
      pageId,
      pageTitle: pageId ? (pageTitles.get(pageId) ?? null) : null,
    };
  });

  return { dateLabel: label, items };
}

/** Форматирует текст утреннего сообщения для Telegram (HTML). */
export function formatDailyDigestMessage(
  items: DelayedDigestItem[],
  dateLabel: string,
): string {
  if (items.length === 0) {
    return `☀️ <b>Отложенные задачи на ${escapeHtml(dateLabel)}</b>\n\nНа сегодня задач нет.`;
  }

  const header = `☀️ <b>Отложенные задачи на ${escapeHtml(dateLabel)}</b> (${items.length})\n\n`;
  const lines: string[] = [];
  let currentLength = header.length;
  let omittedCount = 0;

  for (const item of items) {
    const pageSuffix = item.pageTitle
      ? ` <i>(${escapeHtml(item.pageTitle)})</i>`
      : "";
    const line = `• ${escapeHtml(item.text)}${pageSuffix}`;
    const additionLength = line.length + 1;

    if (currentLength + additionLength + 40 > MAX_TELEGRAM_MESSAGE_LENGTH) {
      omittedCount = items.length - lines.length;
      break;
    }

    lines.push(line);
    currentLength += additionLength;
  }

  if (omittedCount > 0) {
    lines.push(`\n…и ещё ${omittedCount}`);
  }

  return header + lines.join("\n");
}

/** Отправляет HTML-сообщение через Telegram Bot API. */
export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
): Promise<void> {
  const response = await fetch(
    `https://api.telegram.org/bot${botToken}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    },
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Telegram API error (${response.status}): ${body || response.statusText}`,
    );
  }
}

/** Собирает сегодняшние отложенные задачи и отправляет дайджест в Telegram. */
export async function sendDailyDelayedDigest(options?: {
  now?: Date;
  dryRun?: boolean;
}): Promise<DailyDigestResult> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  const userId = process.env.ADMIN_USER_ID?.trim();
  const timeZone = process.env.DIGEST_TIMEZONE?.trim() || "Asia/Tashkent";

  if (!userId) {
    throw new Error("Не задан ADMIN_USER_ID");
  }
  if (!options?.dryRun && (!botToken || !chatId)) {
    throw new Error("Не заданы TELEGRAM_BOT_TOKEN или TELEGRAM_CHAT_ID");
  }

  const { dateLabel, items } = await findTodayOpenedDelayedNodes(
    userId,
    timeZone,
    options?.now,
  );
  const message = formatDailyDigestMessage(items, dateLabel);

  if (options?.dryRun) {
    return { sent: false, count: items.length, dateLabel, message };
  }

  await sendTelegramMessage(botToken!, chatId!, message);
  return { sent: true, count: items.length, dateLabel, message };
}

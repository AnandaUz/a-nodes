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

interface DigestNodeDoc {
  _id: unknown;
  t?: string | null | undefined;
  pI?: unknown;
  D?: number | null | undefined;
  c?: unknown;
}

const MAX_CLONE_CHAIN_DEPTH = 10;

/**
 * Группирует сработавшие ноды по корневому источнику клона (цепочка поля `c`)
 * и оставляет ровно одного представителя от каждого семейства клонов.
 */
async function dedupeCloneRelatives(
  matched: DigestNodeDoc[],
): Promise<DigestNodeDoc[]> {
  const nodeById = new Map<string, DigestNodeDoc>();
  for (const doc of matched) {
    nodeById.set(String(doc._id), doc);
  }

  const fetchedIds = new Set<string>(nodeById.keys());
  for (let depth = 0; depth < MAX_CLONE_CHAIN_DEPTH; depth++) {
    const missingIds = Array.from(
      new Set(
        Array.from(nodeById.values())
          .map((doc) => (doc.c ? String(doc.c) : null))
          .filter(
            (id): id is string =>
              Boolean(id) && !fetchedIds.has(id!) && isValidObjectId(id!),
          ),
      ),
    );
    if (missingIds.length === 0) break;

    for (const id of missingIds) {
      fetchedIds.add(id);
    }

    const parentDocs = await Node.find({
      _id: { $in: missingIds.map((id) => new mongoose.Types.ObjectId(id)) },
    })
      .select("_id t pI c")
      .lean();

    if (parentDocs.length === 0) break;
    for (const parent of parentDocs) {
      nodeById.set(String(parent._id), parent);
    }
  }

  const resolveRootId = (startId: string): string => {
    const visited = new Set<string>();
    let currentId = startId;
    for (let step = 0; step < MAX_CLONE_CHAIN_DEPTH; step++) {
      if (visited.has(currentId)) break;
      visited.add(currentId);
      const doc = nodeById.get(currentId);
      const parentId = doc?.c ? String(doc.c) : null;
      if (!parentId || parentId === currentId) break;
      currentId = parentId;
      if (!nodeById.has(currentId)) break;
    }
    return currentId;
  };

  const groups = new Map<string, DigestNodeDoc[]>();
  for (const doc of matched) {
    const rootId = resolveRootId(String(doc._id));
    const list = groups.get(rootId);
    if (list) {
      list.push(doc);
    } else {
      groups.set(rootId, [doc]);
    }
  }

  const result: DigestNodeDoc[] = [];
  for (const [rootId, group] of groups) {
    const original = group.find((d) => String(d._id) === rootId);
    const withText = group.find((d) => Boolean((d.t ?? "").trim()));
    const chosen = original ?? withText ?? group[0];
    if (!chosen) continue;

    const rootDoc = nodeById.get(rootId);
    const chosenText = (chosen.t ?? "").trim();
    if (!chosenText && rootDoc?.t && rootDoc.t.trim()) {
      result.push({ ...chosen, t: rootDoc.t });
    } else {
      result.push(chosen);
    }
  }

  return result;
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
    .select("_id t pI D c")
    .lean();

  const matched = candidates.filter((doc) => {
    const { days } = extractRepeatFromD(doc.D);
    return days === targetDays;
  });

  if (matched.length === 0) {
    return { dateLabel: label, items: [] };
  }

  const dedupedMatched = await dedupeCloneRelatives(matched);

  const pageIdsToLoad = Array.from(
    new Set(
      dedupedMatched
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

  const items: DelayedDigestItem[] = dedupedMatched.map((doc) => {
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

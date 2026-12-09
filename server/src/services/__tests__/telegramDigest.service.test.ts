import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import mongoose from "mongoose";
import {
  getYMDInTimeZone,
  formatDailyDigestMessage,
  findTodayOpenedDelayedNodes,
  sendDailyDelayedDigest,
} from "../telegramDigest.service";
import {
  daysFromStartDay,
  extractRepeatFromD,
} from "../../../../shared/types/INodeDB";
import { Node } from "../../models/Node";
import * as nodeAccess from "../nodeAccess.service";

function packD(mode: number, days: number): number {
  return (((days & 0x1fff) << 3) | (mode & 0x7)) >>> 0;
}

describe("telegramDigest.service", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.ADMIN_USER_ID;
    delete process.env.DIGEST_TIMEZONE;
  });

  it("вычисляет дату в часовом поясе Asia/Tashkent на границе суток UTC", () => {
    // 2026-12-07T20:30:00Z -> в Ташкенте (+05:00) уже 2026-12-08 01:30
    const utcLate = new Date("2026-12-07T20:30:00.000Z");
    const ymd = getYMDInTimeZone("Asia/Tashkent", utcLate);
    expect(ymd).toEqual({
      year: 2026,
      month: 12,
      day: 8,
      label: "2026-12-08",
    });
  });

  it("корректно распаковывает mode и days из поля D", () => {
    const days = daysFromStartDay.getDaysForYMD(2026, 12, 8)!;
    const packed = packD(2, days);
    expect(extractRepeatFromD(packed)).toEqual({ mode: 2, days });
  });

  it("форматирует сообщение когда задач на сегодня нет", () => {
    const msg = formatDailyDigestMessage([], "2026-12-08");
    expect(msg).toContain("2026-12-08");
    expect(msg).toContain("На сегодня задач нет.");
  });

  it("форматирует список задач и экранирует HTML-символы", () => {
    const msg = formatDailyDigestMessage(
      [
        {
          id: "n1",
          text: "Проверить <script> & отчет",
          pageId: "p1",
          pageTitle: "Работа",
        },
      ],
      "2026-12-08",
    );
    expect(msg).toContain("Проверить &lt;script&gt; &amp; отчет");
    expect(msg).toContain("<i>(Работа)</i>");
  });

  it("выбирает только ноды, дата которых наступила сегодня по Ташкенту", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId();
    const todayDays = daysFromStartDay.getDaysForYMD(2026, 12, 8)!;

    vi.spyOn(nodeAccess, "getUserOwnedPageIds").mockResolvedValue(
      new Set([pageId.toString()]),
    );

    const findMock = vi.spyOn(Node, "find");
    findMock
      .mockReturnValueOnce({
        select: () => ({
          lean: async () => [
            {
              _id: new mongoose.Types.ObjectId(),
              t: "Сегодняшняя задача",
              pI: pageId,
              D: packD(0, todayDays),
            },
            {
              _id: new mongoose.Types.ObjectId(),
              t: "Вчерашняя задача",
              pI: pageId,
              D: packD(0, todayDays - 1),
            },
            {
              _id: new mongoose.Types.ObjectId(),
              t: "Завтрашняя задача",
              pI: pageId,
              D: packD(0, todayDays + 1),
            },
          ],
        }),
      } as unknown as ReturnType<typeof Node.find>)
      .mockReturnValueOnce({
        select: () => ({
          lean: async () => [{ _id: pageId, t: "Входящие" }],
        }),
      } as unknown as ReturnType<typeof Node.find>);

    const now = new Date("2026-12-08T03:00:00.000Z"); // 08:00 Tashkent
    const result = await findTodayOpenedDelayedNodes(
      userId,
      "Asia/Tashkent",
      now,
    );

    expect(result.dateLabel).toBe("2026-12-08");
    expect(result.items).toHaveLength(1);
    expect(result.items[0].text).toBe("Сегодняшняя задача");
    expect(result.items[0].pageTitle).toBe("Входящие");
  });

  it("отправляет сообщение в Telegram через Bot API", async () => {
    process.env.ADMIN_USER_ID = new mongoose.Types.ObjectId().toString();
    process.env.TELEGRAM_BOT_TOKEN = "123:test-token";
    process.env.TELEGRAM_CHAT_ID = "117952884";
    process.env.DIGEST_TIMEZONE = "Asia/Tashkent";

    vi.spyOn(nodeAccess, "getUserOwnedPageIds").mockResolvedValue(new Set());
    vi.spyOn(Node, "find").mockReturnValueOnce({
      select: () => ({
        lean: async () => [],
      }),
    } as unknown as ReturnType<typeof Node.find>);

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () => '{"ok":true}',
      } as Response);

    const res = await sendDailyDelayedDigest({
      now: new Date("2026-12-08T03:00:00.000Z"),
    });

    expect(res.sent).toBe(true);
    expect(res.count).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.telegram.org/bot123:test-token/sendMessage",
    );
  });

  it("дедуплицирует оригинал, клоны и клоны клонов в одно сообщение", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const page1Id = new mongoose.Types.ObjectId();
    const page2Id = new mongoose.Types.ObjectId();
    const origId = new mongoose.Types.ObjectId();
    const clone1Id = new mongoose.Types.ObjectId();
    const cloneOfCloneId = new mongoose.Types.ObjectId();
    const otherTaskId = new mongoose.Types.ObjectId();
    const todayDays = daysFromStartDay.getDaysForYMD(2026, 12, 8)!;

    vi.spyOn(nodeAccess, "getUserOwnedPageIds").mockResolvedValue(
      new Set([page1Id.toString(), page2Id.toString()]),
    );

    const findMock = vi.spyOn(Node, "find");
    findMock
      .mockReturnValueOnce({
        select: () => ({
          lean: async () => [
            {
              _id: clone1Id,
              t: "Общая задача",
              pI: page2Id,
              D: packD(0, todayDays),
              c: origId,
            },
            {
              _id: origId,
              t: "Общая задача",
              pI: page1Id,
              D: packD(0, todayDays),
              c: null,
            },
            {
              _id: cloneOfCloneId,
              t: "Общая задача",
              pI: page2Id,
              D: packD(0, todayDays),
              c: clone1Id,
            },
            {
              _id: otherTaskId,
              t: "Отдельная задача",
              pI: page1Id,
              D: packD(0, todayDays),
              c: null,
            },
          ],
        }),
      } as unknown as ReturnType<typeof Node.find>)
      .mockReturnValueOnce({
        select: () => ({
          lean: async () => [{ _id: page1Id, t: "Главная" }],
        }),
      } as unknown as ReturnType<typeof Node.find>);

    const now = new Date("2026-12-08T03:00:00.000Z");
    const result = await findTodayOpenedDelayedNodes(
      userId,
      "Asia/Tashkent",
      now,
    );

    expect(result.items).toHaveLength(2);
    expect(result.items.map((i) => i.id)).toEqual([
      origId.toString(),
      otherTaskId.toString(),
    ]);
    expect(result.items[0].text).toBe("Общая задача");
    expect(result.items[0].pageTitle).toBe("Главная");
  });

  it("оставляет одно сообщение от нескольких клонов, если оригинала нет в выборке, и берет его текст", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId();
    const origId = new mongoose.Types.ObjectId();
    const clone1Id = new mongoose.Types.ObjectId();
    const clone2Id = new mongoose.Types.ObjectId();
    const cloneOfCloneId = new mongoose.Types.ObjectId();
    const todayDays = daysFromStartDay.getDaysForYMD(2026, 12, 8)!;

    vi.spyOn(nodeAccess, "getUserOwnedPageIds").mockResolvedValue(
      new Set([pageId.toString()]),
    );

    const findMock = vi.spyOn(Node, "find");
    findMock
      .mockReturnValueOnce({
        select: () => ({
          lean: async () => [
            {
              _id: clone1Id,
              t: "",
              pI: pageId,
              D: packD(0, todayDays),
              c: origId,
            },
            {
              _id: clone2Id,
              t: "",
              pI: pageId,
              D: packD(0, todayDays),
              c: origId,
            },
            {
              _id: cloneOfCloneId,
              t: "",
              pI: pageId,
              D: packD(0, todayDays),
              c: clone1Id,
            },
          ],
        }),
      } as unknown as ReturnType<typeof Node.find>)
      // Дозапрос отсутствующего оригинала по цепочке `c`
      .mockReturnValueOnce({
        select: () => ({
          lean: async () => [
            {
              _id: origId,
              t: "Текст из оригинала",
              pI: pageId,
              c: null,
            },
          ],
        }),
      } as unknown as ReturnType<typeof Node.find>)
      // Загрузка заголовка страницы
      .mockReturnValueOnce({
        select: () => ({
          lean: async () => [{ _id: pageId, t: "Входящие" }],
        }),
      } as unknown as ReturnType<typeof Node.find>);

    const now = new Date("2026-12-08T03:00:00.000Z");
    const result = await findTodayOpenedDelayedNodes(
      userId,
      "Asia/Tashkent",
      now,
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe(clone1Id.toString());
    expect(result.items[0].text).toBe("Текст из оригинала");
    expect(result.items[0].pageTitle).toBe("Входящие");
  });
});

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
});

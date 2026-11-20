import { describe, it, expect, afterEach } from "vitest";
import { daysFromStartDay } from "../types/INodeDB";

const ORIGINAL_TZ = process.env.TZ;

afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

const ZONES = ["UTC", "Asia/Tashkent", "America/New_York", "Pacific/Kiritimati", "Pacific/Pago_Pago"];

const DATES: Array<[string, number, number, number]> = [
  ["обычная дата", 2026, 10, 19],
  ["переход на летнее время (США)", 2026, 2, 8],
  ["переход на зимнее время (США)", 2026, 10, 1],
  ["конец года", 2026, 11, 31],
  ["29 февраля", 2028, 1, 29],
];

describe("daysFromStartDay в разных таймзонах (5.4)", () => {
  for (const tz of ZONES) {
    for (const [name, y, m, d] of DATES) {
      it(`${tz}: ${name} — round-trip без сдвига дня`, () => {
        process.env.TZ = tz;
        const days = daysFromStartDay.getDays(new Date(Date.UTC(y, m, d)));
        expect(days).toBeGreaterThan(0);
        const back = daysFromStartDay.getDate(days);
        expect(back?.getUTCFullYear()).toBe(y);
        expect(back?.getUTCMonth()).toBe(m);
        expect(back?.getUTCDate()).toBe(d);
      });
    }
  }

  it("соседние дни дают соседние значения при любой таймзоне", () => {
    for (const tz of ZONES) {
      process.env.TZ = tz;
      const a = daysFromStartDay.getDays(new Date(Date.UTC(2026, 2, 8)))!;
      const b = daysFromStartDay.getDays(new Date(Date.UTC(2026, 2, 9)))!;
      expect(b - a).toBe(1);
    }
  });
});

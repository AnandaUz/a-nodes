import { describe, expect, it } from "vitest";
import {
  formatDeadlineShort,
  getDeadlineStatus,
  parseDeadlineISO,
  toLocalDateISO,
} from "../deadlineUtils";

describe("deadlineUtils — расчёт статуса и форматирование дедлайна", () => {
  it("парсит корректную дату YYYY-MM-DD и отклоняет невалидные значения", () => {
    expect(parseDeadlineISO("2026-05-02")).toEqual({
      year: 2026,
      month: 5,
      day: 2,
    });
    expect(parseDeadlineISO(" 2026-12-31 ")).toEqual({
      year: 2026,
      month: 12,
      day: 31,
    });
    expect(parseDeadlineISO("2026-02-30")).toBeNull();
    expect(parseDeadlineISO("2026-13-01")).toBeNull();
    expect(parseDeadlineISO("02.05.2026")).toBeNull();
    expect(parseDeadlineISO(null)).toBeNull();
    expect(parseDeadlineISO(undefined)).toBeNull();
  });

  it("форматирует дедлайн в ДД.ММ", () => {
    expect(formatDeadlineShort("2026-05-02")).toBe("02.05");
    expect(formatDeadlineShort("2026-11-29")).toBe("29.11");
    expect(formatDeadlineShort("invalid")).toBe("");
    expect(formatDeadlineShort(null)).toBe("");
  });

  it("возвращает корректный статус относительно локального «сегодня»", () => {
    const today = new Date(2026, 4, 10, 23, 55, 0); // 2026-05-10 23:55 локальное время

    expect(getDeadlineStatus("2026-05-09", today)).toBe("overdue");
    expect(getDeadlineStatus("2026-05-01", today)).toBe("overdue");
    expect(getDeadlineStatus("2026-05-10", today)).toBe("today");
    expect(getDeadlineStatus("2026-05-11", today)).toBe("soon");
    expect(getDeadlineStatus("2026-05-12", today)).toBe("soon");
    expect(getDeadlineStatus("2026-05-13", today)).toBe("later");
    expect(getDeadlineStatus("2026-06-01", today)).toBe("later");
    expect(getDeadlineStatus(null, today)).toBeNull();
  });

  it("корректно переводит локальную Date в YYYY-MM-DD", () => {
    expect(toLocalDateISO(new Date(2026, 0, 5))).toBe("2026-01-05");
    expect(toLocalDateISO(new Date(2026, 11, 25))).toBe("2026-12-25");
  });
});

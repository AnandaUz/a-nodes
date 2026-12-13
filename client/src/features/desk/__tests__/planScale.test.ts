import { describe, expect, it } from "vitest";
import { GRID } from "../../core/CONST";
import {
  PLAN_DAY_WIDTH,
  createDefaultPlanViewport,
  dateToPlanX,
  dayIndexToDateISO,
  dayIndexToShortLabel,
  getTodayPlanX,
  getVisiblePlanDayRange,
  isTodayDayIndex,
  isWeekendDayIndex,
  localDateToDayIndex,
  planXToDate,
  snapPlanXToDate,
} from "../planScale";

describe("planScale — базовые расчёты координат !стрПлан", () => {
  it("вычисляет X для опорной даты и соседних дней с шагом PLAN_DAY_WIDTH", () => {
    expect(dateToPlanX("2026-01-01")).toBe(0);
    expect(dateToPlanX("2026-01-02")).toBe(PLAN_DAY_WIDTH);
    expect(dateToPlanX("2025-12-31")).toBe(-PLAN_DAY_WIDTH);
  });

  it("возвращает null для невалидной или пустой даты", () => {
    expect(dateToPlanX(null)).toBeNull();
    expect(dateToPlanX(undefined)).toBeNull();
    expect(dateToPlanX("invalid")).toBeNull();
  });

  it("центрирует начальную камеру !стрПлан на колонке «сегодня»", () => {
    const today = new Date(2026, 0, 1); // 2026-01-01 -> todayX = 0
    const state = createDefaultPlanViewport(1200, 800, today);

    expect(getTodayPlanX(today)).toBe(0);
    expect(state).toEqual({
      x: Math.round(1200 / 2 - PLAN_DAY_WIDTH / 2),
      y: 400,
      scale: 1,
    });
  });

  it("учитывает смещение «сегодня» при центрировании камеры", () => {
    const today = new Date(2026, 0, 11); // +10 дней от эпохи
    const todayX = getTodayPlanX(today);
    const state = createDefaultPlanViewport(1000, 600, today);

    expect(todayX).toBe(10 * PLAN_DAY_WIDTH);
    expect(state.x + (todayX + PLAN_DAY_WIDTH / 2) * state.scale).toBe(500);
    expect(state.y).toBe(300);
    expect(state.scale).toBe(1);
  });

  it("использует GRID.x как ширину одного дня по умолчанию", () => {
    expect(PLAN_DAY_WIDTH).toBe(GRID.x);
  });

  it("преобразует координату X в дату колонки и форматирует ДД.ММ", () => {
    expect(planXToDate(0)).toBe("2026-01-01");
    expect(planXToDate(PLAN_DAY_WIDTH - 1)).toBe("2026-01-01");
    expect(planXToDate(PLAN_DAY_WIDTH)).toBe("2026-01-02");
    expect(planXToDate(-1)).toBe("2025-12-31");
    expect(dayIndexToDateISO(10)).toBe("2026-01-11");
    expect(dayIndexToShortLabel(10)).toBe("11.01");
  });

  it("выполняет прилипание (snap) координаты X к ближайшему дню", () => {
    const half = PLAN_DAY_WIDTH / 2;

    expect(snapPlanXToDate(half - 1)).toEqual({
      dayIndex: 0,
      date: "2026-01-01",
      x: 0,
    });

    expect(snapPlanXToDate(half + 1)).toEqual({
      dayIndex: 1,
      date: "2026-01-02",
      x: PLAN_DAY_WIDTH,
    });

    expect(snapPlanXToDate(-half - 1)).toEqual({
      dayIndex: -1,
      date: "2025-12-31",
      x: -PLAN_DAY_WIDTH,
    });
  });

  it("корректно определяет сегодня и выходные дни (сб/вс)", () => {
    // 2026-01-01 — четверг (индекс 0)
    expect(isWeekendDayIndex(0)).toBe(false);
    expect(isWeekendDayIndex(1)).toBe(false); // пт 02.01
    expect(isWeekendDayIndex(2)).toBe(true); // сб 03.01
    expect(isWeekendDayIndex(3)).toBe(true); // вс 04.01
    expect(isWeekendDayIndex(4)).toBe(false); // пн 05.01

    const today = new Date(2026, 2, 15, 14, 30); // 15 марта 2026
    const todayIndex = localDateToDayIndex(today);
    expect(isTodayDayIndex(todayIndex, today)).toBe(true);
    expect(isTodayDayIndex(todayIndex + 1, today)).toBe(false);
    expect(getTodayPlanX(today)).toBe(todayIndex * PLAN_DAY_WIDTH);
  });

  it("вычисляет видимый диапазон дней по состоянию вьюпорта", () => {
    const range = getVisiblePlanDayRange(
      { x: 0, y: 0, scale: 1 },
      PLAN_DAY_WIDTH * 3,
      1,
    );
    expect(range).toEqual({
      startDayIndex: -1,
      endDayIndex: 4,
    });

    const zoomed = getVisiblePlanDayRange(
      { x: -PLAN_DAY_WIDTH, y: 100, scale: 0.5 },
      PLAN_DAY_WIDTH * 2,
      0,
    );
    expect(zoomed).toEqual({
      startDayIndex: 2,
      endDayIndex: 6,
    });
  });
});

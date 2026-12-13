import { describe, expect, it } from "vitest";
import {
  PLAN_DAY_WIDTH,
  createDefaultPlanViewport,
  dateToPlanX,
  getTodayPlanX,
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
});

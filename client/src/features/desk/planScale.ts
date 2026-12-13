import { GRID } from "../core/CONST";
import { parseDeadlineISO } from "../nodes/deadlineUtils";
import type { ViewportState } from "./viewportTransform";

/** Ширина одной дневной колонки на !стрПлан (по умолчанию равна GRID.x). */
export const PLAN_DAY_WIDTH = GRID.x;

const MS_PER_DAY = 86_400_000;
/** Опорная дата для расчёта горизонтальной координаты X на !стрПлан. */
export const PLAN_EPOCH_UTC_MS = Date.UTC(2026, 0, 1);

/** Переводит локальную календарную дату в индекс дня относительно эпохи !стрПлан. */
export function localDateToDayIndex(date: Date): number {
  const utcMs = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((utcMs - PLAN_EPOCH_UTC_MS) / MS_PER_DAY);
}

/** Переводит ISO-дату (YYYY-MM-DD) в координату X левого края дня на !стрПлан. */
export function dateToPlanX(deadline: string | null | undefined): number | null {
  const parsed = parseDeadlineISO(deadline);
  if (!parsed) return null;
  const utcMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day);
  const dayIndex = Math.round((utcMs - PLAN_EPOCH_UTC_MS) / MS_PER_DAY);
  return dayIndex * PLAN_DAY_WIDTH;
}

/** Возвращает координату X левого края колонки «сегодня» на !стрПлан. */
export function getTodayPlanX(today: Date = new Date()): number {
  return localDateToDayIndex(today) * PLAN_DAY_WIDTH;
}

/** Вычисляет начальную камеру !стрПлан с центрированием на колонке «сегодня». */
export function createDefaultPlanViewport(
  viewportWidth: number,
  viewportHeight: number,
  today: Date = new Date(),
): ViewportState {
  const todayCenterX = getTodayPlanX(today) + PLAN_DAY_WIDTH / 2;
  return {
    x: Math.round(viewportWidth / 2 - todayCenterX),
    y: Math.round(viewportHeight / 2),
    scale: 1,
  };
}

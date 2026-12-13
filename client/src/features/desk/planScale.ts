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

/** Переводит индекс дня в ISO-дату (YYYY-MM-DD). */
export function dayIndexToDateISO(dayIndex: number): string {
  const safeIndex = Math.round(dayIndex);
  const utcDate = new Date(PLAN_EPOCH_UTC_MS + safeIndex * MS_PER_DAY);
  const year = utcDate.getUTCFullYear();
  const month = String(utcDate.getUTCMonth() + 1).padStart(2, "0");
  const day = String(utcDate.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Форматирует индекс дня для подписи шкалы на !стрПлан (ДД.ММ). */
export function dayIndexToShortLabel(dayIndex: number): string {
  const safeIndex = Math.round(dayIndex);
  const utcDate = new Date(PLAN_EPOCH_UTC_MS + safeIndex * MS_PER_DAY);
  const dd = String(utcDate.getUTCDate()).padStart(2, "0");
  const mm = String(utcDate.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}.${mm}`;
}

/** Возвращает индекс дня для произвольной координаты X (колонка клика). */
export function planXToDayIndex(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.floor(x / PLAN_DAY_WIDTH);
}

/** Переводит координату X в ISO-дату (YYYY-MM-DD) колонки, в которой находится X. */
export function planXToDate(x: number): string {
  return dayIndexToDateISO(planXToDayIndex(x));
}

/** Прилипание координаты X к ближайшему дню (левый край ноды -> начало ближайшего дня). */
export function snapPlanXToDate(x: number): {
  dayIndex: number;
  date: string;
  x: number;
} {
  const safeX = Number.isFinite(x) ? x : 0;
  const dayIndex = Math.round(safeX / PLAN_DAY_WIDTH);
  return {
    dayIndex,
    date: dayIndexToDateISO(dayIndex),
    x: dayIndex * PLAN_DAY_WIDTH,
  };
}

/** Проверяет, является ли день по индексу выходным (суббота или воскресенье). */
export function isWeekendDayIndex(dayIndex: number): boolean {
  const safeIndex = Math.round(dayIndex);
  const dow = new Date(PLAN_EPOCH_UTC_MS + safeIndex * MS_PER_DAY).getUTCDay();
  return dow === 0 || dow === 6;
}

/** Проверяет, соответствует ли индекс дня локальной дате «сегодня». */
export function isTodayDayIndex(
  dayIndex: number,
  today: Date = new Date(),
): boolean {
  return Math.round(dayIndex) === localDateToDayIndex(today);
}

/** Вычисляет видимый диапазон индексов дней по состоянию вьюпорта. */
export function getVisiblePlanDayRange(
  viewport: ViewportState,
  viewportWidth: number,
  bufferDays = 1,
): { startDayIndex: number; endDayIndex: number } {
  const safeScale =
    Number.isFinite(viewport.scale) && viewport.scale > 0
      ? viewport.scale
      : 1;
  const safeWidth =
    Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1200;
  const safeBuffer = Math.max(0, Math.floor(bufferDays));

  const minWorldX = -viewport.x / safeScale;
  const maxWorldX = (safeWidth - viewport.x) / safeScale;

  const startDayIndex = Math.floor(minWorldX / PLAN_DAY_WIDTH) - safeBuffer;
  const endDayIndex = Math.floor(maxWorldX / PLAN_DAY_WIDTH) + safeBuffer;

  return { startDayIndex, endDayIndex };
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

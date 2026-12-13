import {
  PLAN_DAY_WIDTH,
  dayIndexToShortLabel,
  getVisiblePlanDayRange,
  isTodayDayIndex,
  isWeekendDayIndex,
} from "./planScale";
import type { ViewportState } from "./viewportTransform";

const MIN_LABEL_WIDTH_PX = 38;

interface DaySlot {
  colEl: HTMLDivElement;
  labelEl: HTMLDivElement;
}

/**
 * Рендерит фон шкалы дней !стрПлан:
 * - вертикальные колонки дней в координатах полотна (масштабируются вместе с камерой);
 * - выделение колонки «сегодня» и тонирование выходных (сб/вс);
 * - sticky-подписи ДД.ММ у нижнего края вьюпорта.
 */
export class PlanGridLayer {
  private gridEl: HTMLElement;
  private labelsEl: HTMLElement;
  private sceneEl: HTMLElement;
  private activeSlots = new Map<number, DaySlot>();
  private pool: DaySlot[] = [];
  private isVisible = false;
  private lastState: ViewportState | null = null;
  private resizeHandler = () => {
    if (this.isVisible && this.lastState) {
      this.update(this.lastState, true);
    }
  };

  constructor(gridEl: HTMLElement, labelsEl: HTMLElement, sceneEl: HTMLElement) {
    this.gridEl = gridEl;
    this.labelsEl = labelsEl;
    this.sceneEl = sceneEl;
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.resizeHandler);
    }
  }

  private acquireSlot(): DaySlot {
    const reused = this.pool.pop();
    if (reused) {
      this.gridEl.appendChild(reused.colEl);
      this.labelsEl.appendChild(reused.labelEl);
      return reused;
    }
    const colEl = document.createElement("div");
    colEl.className = "desk-plan-day";
    const labelEl = document.createElement("div");
    labelEl.className = "desk-plan-day-label";
    this.gridEl.appendChild(colEl);
    this.labelsEl.appendChild(labelEl);
    return { colEl, labelEl };
  }

  private releaseSlot(slot: DaySlot): void {
    slot.colEl.remove();
    slot.labelEl.remove();
    this.pool.push(slot);
  }

  update(state: ViewportState, planMode: boolean): void {
    this.lastState = state;
    if (!planMode) {
      if (this.isVisible) {
        this.isVisible = false;
        this.gridEl.style.display = "none";
        this.labelsEl.style.display = "none";
      }
      return;
    }

    if (!this.isVisible) {
      this.isVisible = true;
      this.gridEl.style.display = "block";
      this.labelsEl.style.display = "block";
    }

    const rect = this.sceneEl.getBoundingClientRect();
    const viewW =
      rect.width > 0
        ? rect.width
        : typeof window !== "undefined"
          ? window.innerWidth
          : 1200;
    const viewH =
      rect.height > 0
        ? rect.height
        : typeof window !== "undefined"
          ? window.innerHeight
          : 800;
    const scale = Number.isFinite(state.scale) && state.scale > 0 ? state.scale : 1;

    // Вертикальные границы в мировых координатах с запасом, чтобы колонки покрывали весь экран
    const worldTop = Math.floor(-state.y / scale - 200 / scale);
    const worldHeight = Math.ceil((viewH + 400) / scale);
    this.gridEl.style.top = `${worldTop}px`;
    this.gridEl.style.height = `${worldHeight}px`;

    const { startDayIndex, endDayIndex } = getVisiblePlanDayRange(state, viewW, 1);

    // Освобождаем вышедшие за пределы видимости колонки
    for (const [dayIndex, slot] of this.activeSlots.entries()) {
      if (dayIndex < startDayIndex || dayIndex > endDayIndex) {
        this.releaseSlot(slot);
        this.activeSlots.delete(dayIndex);
      }
    }

    const screenColWidth = PLAN_DAY_WIDTH * scale;
    const labelStep =
      screenColWidth >= MIN_LABEL_WIDTH_PX
        ? 1
        : Math.max(1, Math.ceil(MIN_LABEL_WIDTH_PX / Math.max(screenColWidth, 1)));
    const today = new Date();

    for (let dayIndex = startDayIndex; dayIndex <= endDayIndex; dayIndex++) {
      let slot = this.activeSlots.get(dayIndex);
      if (!slot) {
        slot = this.acquireSlot();
        this.activeSlots.set(dayIndex, slot);
      }

      const isToday = isTodayDayIndex(dayIndex, today);
      const isWeekend = isWeekendDayIndex(dayIndex);

      slot.colEl.style.left = `${dayIndex * PLAN_DAY_WIDTH}px`;
      slot.colEl.style.width = `${PLAN_DAY_WIDTH}px`;
      slot.colEl.classList.toggle("is-today", isToday);
      slot.colEl.classList.toggle("is-weekend", isWeekend);

      const showLabel =
        isToday || ((dayIndex % labelStep) + labelStep) % labelStep === 0;
      const screenLeft = dayIndex * PLAN_DAY_WIDTH * scale + state.x;

      slot.labelEl.style.transform = `translateX(${screenLeft}px)`;
      slot.labelEl.style.width = `${Math.max(screenColWidth, MIN_LABEL_WIDTH_PX)}px`;
      slot.labelEl.classList.toggle("is-today", isToday);
      slot.labelEl.classList.toggle("is-weekend", isWeekend);
      slot.labelEl.style.display = showLabel ? "" : "none";

      if (showLabel) {
        const text = dayIndexToShortLabel(dayIndex);
        if (slot.labelEl.textContent !== text) {
          slot.labelEl.textContent = text;
        }
      }
    }
  }

  destroy(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", this.resizeHandler);
    }
    for (const slot of this.activeSlots.values()) {
      slot.colEl.remove();
      slot.labelEl.remove();
    }
    this.activeSlots.clear();
    for (const slot of this.pool) {
      slot.colEl.remove();
      slot.labelEl.remove();
    }
    this.pool = [];
  }
}

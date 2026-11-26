import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { syncStatus } from "@/features/core/syncStatus";
import "@/components/loading/loading";
import type { CLoading } from "@/components/loading/loading";

describe("Мини-индикатор синхронизации <c-loading mini>", () => {
  let loader: CLoading;
  let origGetContext: typeof HTMLCanvasElement.prototype.getContext;

  beforeEach(() => {
    vi.useFakeTimers();
    syncStatus.reset();

    origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      scale: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    })) as any;

    loader = document.createElement("c-loading") as CLoading;
    loader.setAttribute("mini", "");
    document.body.appendChild(loader);
  });

  afterEach(() => {
    loader.remove();
    syncStatus.reset();
    HTMLCanvasElement.prototype.getContext = origGetContext;
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("при переходе в saving появляется через 180 мс задержки", () => {
    expect(loader.classList.contains("show")).toBe(false);

    syncStatus.setStatus({ state: "saving", pendingCount: 1 });
    expect(loader.classList.contains("show")).toBe(false);

    vi.advanceTimersByTime(179);
    expect(loader.classList.contains("show")).toBe(false);

    vi.advanceTimersByTime(1);
    expect(loader.classList.contains("show")).toBe(true);
  });

  it("при завершении сохранения в synced сразу прячется без отображения галочек", () => {
    syncStatus.setStatus({ state: "saving", pendingCount: 1 });
    vi.advanceTimersByTime(180);
    expect(loader.classList.contains("show")).toBe(true);

    // Переводим в synced
    syncStatus.setStatus({ state: "synced", pendingCount: 0 });

    // Сразу прячется (класс show снят)
    expect(loader.classList.contains("show")).toBe(false);
    expect(loader.querySelector(".sync-success-icon")).toBeNull();
  });

  it("при сбросе лоадера или событии loader:reset отменяет таймер и скрывается", () => {
    syncStatus.setStatus({ state: "saving", pendingCount: 1 });
    expect(loader.classList.contains("show")).toBe(false);

    window.dispatchEvent(new CustomEvent("loader:reset"));
    vi.advanceTimersByTime(200);

    expect(loader.classList.contains("show")).toBe(false);
  });
});

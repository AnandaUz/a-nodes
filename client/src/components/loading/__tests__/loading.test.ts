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

  it("при успешном сохранении (synced) не исчезает мгновенно, а показывает индикатор успеха (success) в течение 1000 мс", () => {
    // Взводим состояние saving и дожидаемся появления
    syncStatus.setStatus({ state: "saving", pendingCount: 1 });
    vi.advanceTimersByTime(180);
    expect(loader.classList.contains("show")).toBe(true);

    // Переводим в synced
    syncStatus.setStatus({ state: "synced", pendingCount: 0 });

    // Индикатор ДОЛЖЕН оставаться видимым и получить класс success и иконку успеха
    expect(loader.classList.contains("show")).toBe(true);
    expect(loader.classList.contains("success")).toBe(true);
    expect(loader.dataset.syncState).toBe("synced");

    // Спустя 500 мс всё ещё держится состояние успеха
    vi.advanceTimersByTime(500);
    expect(loader.classList.contains("show")).toBe(true);
    expect(loader.classList.contains("success")).toBe(true);

    // Спустя суммарно 1000 мс состояние успеха завершается и вызывается плавное скрытие
    vi.advanceTimersByTime(500);
    expect(loader.classList.contains("success")).toBe(false);
    expect(loader.classList.contains("show")).toBe(false);
  });

  it("если во время показа успеха приходят новые изменения, лоадер сразу возвращается в режим сохранения", () => {
    syncStatus.setStatus({ state: "saving", pendingCount: 1 });
    vi.advanceTimersByTime(180);
    expect(loader.classList.contains("show")).toBe(true);

    // Завершили первое сохранение -> перешли в успех
    syncStatus.setStatus({ state: "synced", pendingCount: 0 });
    expect(loader.classList.contains("success")).toBe(true);

    // Через 300 мс пришли новые изменения
    vi.advanceTimersByTime(300);
    syncStatus.setStatus({ state: "saving", pendingCount: 2 });

    // Класс success должен немедленно сняться, лоадер остаётся видимым в режиме saving
    expect(loader.classList.contains("success")).toBe(false);
    expect(loader.classList.contains("show")).toBe(true);
    expect(loader.dataset.syncState).toBe("saving");
  });
});

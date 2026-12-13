import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Viewport } from "../desk.viewport";
import {
  applyViewportTransform,
  calculateHeadingScale,
  HEADING_ZOOM_THRESHOLD,
  LOD_COMPACT_THRESHOLD,
} from "../viewportTransform";

describe("Viewport - панорамирование и зумирование", () => {
  let el: HTMLElement;
  let scene: HTMLElement;
  let viewport: Viewport;

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    el = document.createElement("div");
    scene = document.createElement("div");
    document.body.appendChild(scene);
    scene.appendChild(el);

    scene.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 1000,
        height: 1000,
        right: 1000,
        bottom: 1000,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;

    viewport = new Viewport(el, scene);
  });

  afterEach(() => {
    viewport.destroy();
    scene.remove();
    vi.useRealTimers();
  });

  it("не должен сбрасывать смещение после зумирования колесиком при зажатой средней кнопке мыши", () => {
    // 1. Зажимаем колесико (middle button = 1) в позиции (200, 200)
    scene.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 1,
        clientX: 200,
        clientY: 200,
        pointerType: "mouse",
        bubbles: true,
      }),
    );

    // Начальное состояние: { x: 0, y: 0, scale: 1 }
    expect(viewport.getState()).toEqual({ x: 0, y: 0, scale: 1 });

    // 2. Не отпуская среднюю кнопку, зумируем колесиком
    const wheelEvent = new WheelEvent("wheel", {
      deltaY: -100, // zoom in (factor = 1.3)
      bubbles: true,
    });
    Object.defineProperty(wheelEvent, "clientX", { value: 200 });
    Object.defineProperty(wheelEvent, "clientY", { value: 200 });
    scene.dispatchEvent(wheelEvent);

    // После зумирования в точке (200, 200):
    // newScale = 1.3
    // newX = 200 - (200 - 0) * 1.3 = -60
    // newY = 200 - (200 - 0) * 1.3 = -60
    const stateAfterZoom = viewport.getState();
    expect(stateAfterZoom.scale).toBeCloseTo(1.3, 2);
    expect(stateAfterZoom.x).toBeCloseTo(-60, 5);
    expect(stateAfterZoom.y).toBeCloseTo(-60, 5);

    // 3. Не отпуская скролл, двигаем мышь на 5px вправо (clientX = 205, clientY = 200)
    scene.dispatchEvent(
      new PointerEvent("pointermove", {
        clientX: 205,
        clientY: 200,
        pointerType: "mouse",
        bubbles: true,
      }),
    );

    // Отрабатывает кадр анимации панорамирования
    vi.advanceTimersByTime(20);

    // Ожидаем, что смещение будет сдвинуто на +5px от состояния после зума: (-60 + 5 = -55)
    // При баге panOrigin оставался равным 0, и x скакал в (0 + 5 = 5)!
    const stateAfterMove = viewport.getState();
    expect(stateAfterMove.x).toBeCloseTo(-55, 5);
    expect(stateAfterMove.y).toBeCloseTo(-60, 5);
  });

  it("должен сохранять плавность при перемещении мыши до и после зумирования", () => {
    // 1. Зажимаем колесико в (100, 100)
    scene.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 1,
        clientX: 100,
        clientY: 100,
        pointerType: "mouse",
        bubbles: true,
      }),
    );

    // 2. Сдвигаем мышь на (120, 110) до зума
    scene.dispatchEvent(
      new PointerEvent("pointermove", {
        clientX: 120,
        clientY: 110,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    vi.advanceTimersByTime(20);

    // До зума смещение: dx = 20, dy = 10
    expect(viewport.getState()).toEqual({ x: 20, y: 10, scale: 1 });

    // 3. Зумируем колесиком в текущей точке курсора (120, 110)
    const wheelEvent = new WheelEvent("wheel", {
      deltaY: -100, // factor = 1.3
      bubbles: true,
    });
    Object.defineProperty(wheelEvent, "clientX", { value: 120 });
    Object.defineProperty(wheelEvent, "clientY", { value: 110 });
    scene.dispatchEvent(wheelEvent);

    // newScale = 1.3
    // newX = 120 - (120 - 20) * 1.3 = 120 - 130 = -10
    // newY = 110 - (110 - 10) * 1.3 = 110 - 130 = -20
    const stateAfterZoom = viewport.getState();
    expect(stateAfterZoom.scale).toBeCloseTo(1.3, 2);
    expect(stateAfterZoom.x).toBeCloseTo(-10, 5);
    expect(stateAfterZoom.y).toBeCloseTo(-20, 5);

    // 4. Двигаем мышь еще на 10px (clientX = 130, clientY = 115)
    scene.dispatchEvent(
      new PointerEvent("pointermove", {
        clientX: 130,
        clientY: 115,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    vi.advanceTimersByTime(20);

    // Должен сместиться на +10px по X и +5px по Y относительно состояния после зума
    const finalState = viewport.getState();
    expect(finalState.x).toBeCloseTo(0, 5);
    expect(finalState.y).toBeCloseTo(-15, 5);
  });

  it("должен корректно отрабатывать горизонтальную прокрутку колесиком при зажатом скролле", () => {
    // 1. Зажимаем колесико в (100, 100)
    scene.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 1,
        clientX: 100,
        clientY: 100,
        pointerType: "mouse",
        bubbles: true,
      }),
    );

    // 2. Горизонтальный скролл (deltaX = 50, deltaY = 0)
    const wheelEvent = new WheelEvent("wheel", {
      deltaX: 50,
      deltaY: 0,
      bubbles: true,
    });
    Object.defineProperty(wheelEvent, "clientX", { value: 100 });
    Object.defineProperty(wheelEvent, "clientY", { value: 100 });
    scene.dispatchEvent(wheelEvent);

    expect(viewport.getState().x).toBe(-50);

    // 3. Двигаем мышь вправо на 10px (clientX = 110)
    scene.dispatchEvent(
      new PointerEvent("pointermove", {
        clientX: 110,
        clientY: 100,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    vi.advanceTimersByTime(20);

    // Должно быть -50 + 10 = -40, а не 0 + 10 = 10
    expect(viewport.getState().x).toBe(-40);
  });

  it("должен рассчитывать масштаб заголовков и выставлять CSS-переменную --h-scale при зуме ниже порога", () => {
    // Выше порога масштаб компенсации равен 1
    expect(calculateHeadingScale(1)).toBe(1);
    expect(calculateHeadingScale(HEADING_ZOOM_THRESHOLD)).toBe(1);

    // Ниже порога визуальный размер сжимается медленнее
    const scale = 0.28;
    const expectedHeadingScale = calculateHeadingScale(scale);
    expect(expectedHeadingScale).toBeGreaterThan(1);

    // Установка состояния зума вьюпорта и проверка CSS-переменной
    applyViewportTransform(el, scene, { x: 0, y: 0, scale: 0.28 }, 24);
    expect(el.style.getPropertyValue("--h-scale")).toBe(
      expectedHeadingScale.toFixed(4),
    );

    // При возврате к обычному зуму переменная удаляется
    applyViewportTransform(el, scene, { x: 0, y: 0, scale: 1 }, 24);
    expect(el.style.getPropertyValue("--h-scale")).toBe("");
  });

  it("должен переключать класс lod-compact при зуме ниже LOD_COMPACT_THRESHOLD", () => {
    // Выше порога класс отсутствует
    applyViewportTransform(el, scene, { x: 0, y: 0, scale: 1 }, 24);
    expect(el.classList.contains("lod-compact")).toBe(false);

    applyViewportTransform(
      el,
      scene,
      { x: 0, y: 0, scale: LOD_COMPACT_THRESHOLD },
      24,
    );
    expect(el.classList.contains("lod-compact")).toBe(false);

    // Ниже порога класс добавляется
    applyViewportTransform(
      el,
      scene,
      { x: 0, y: 0, scale: LOD_COMPACT_THRESHOLD - 0.05 },
      24,
    );
    expect(el.classList.contains("lod-compact")).toBe(true);

    // При увеличении масштаба класс убирается
    applyViewportTransform(el, scene, { x: 0, y: 0, scale: 0.5 }, 24);
    expect(el.classList.contains("lod-compact")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { GRID } from "../../core/CONST";
import {
  buildLinkSvgPath,
  computeBezierBetweenAnchors,
  computeBezierToPoint,
  computeLinkPathBetweenRects,
  doesPolylineIntersectBezier,
  findClosestAnchorPair,
  findClosestAnchorToPoint,
  getRectAnchorPoints,
  hitTestRectToBezier,
  type IRect,
} from "../linkGeometry";

describe("геометрия связей (linkGeometry)", () => {
  it("возвращает ровно 4 точки привязки: верх/низ с отступом слева на GRID.x, лево/право по середине", () => {
    const rect: IRect = { x: 100, y: 200, width: 80, height: 40 };
    const points = getRectAnchorPoints(rect);

    expect(points).toHaveLength(4);
    expect(points.map((p) => p.side)).toEqual([
      "top",
      "right",
      "bottom",
      "left",
    ]);

    const top = points.find((p) => p.side === "top")!;
    expect(top).toMatchObject({ x: 100 + GRID.x, y: 200, nx: 0, ny: -1 });

    const right = points.find((p) => p.side === "right")!;
    expect(right).toMatchObject({ x: 180, y: 220, nx: 1, ny: 0 });

    const bottom = points.find((p) => p.side === "bottom")!;
    expect(bottom).toMatchObject({ x: 100 + GRID.x, y: 240, nx: 0, ny: 1 });

    const left = points.find((p) => p.side === "left")!;
    expect(left).toMatchObject({ x: 100, y: 220, nx: -1, ny: 0 });

    // Для узкой ноды (width <= GRID.x, например reroute) верх/низ центрируются
    const narrow: IRect = { x: 100, y: 200, width: 16, height: 16 };
    const narrowPoints = getRectAnchorPoints(narrow);
    expect(narrowPoints.find((p) => p.side === "top")).toMatchObject({
      x: 108,
      y: 200,
    });
    expect(narrowPoints.find((p) => p.side === "bottom")).toMatchObject({
      x: 108,
      y: 216,
    });
  });

  it("выбирает пару точек выхода/входа по кратчайшему расстоянию (горизонталь, вертикаль, диагональ)", () => {
    const a: IRect = { x: 0, y: 0, width: 100, height: 40 };

    // Горизонтально справа
    const rightB: IRect = { x: 200, y: 0, width: 100, height: 40 };
    const horiz = findClosestAnchorPair(a, rightB);
    expect(horiz.from.side).toBe("right");
    expect(horiz.to.side).toBe("left");

    // Вертикально снизу
    const bottomB: IRect = { x: 0, y: 120, width: 100, height: 40 };
    const vert = findClosestAnchorPair(a, bottomB);
    expect(vert.from.side).toBe("bottom");
    expect(vert.to.side).toBe("top");

    // По диагонали снизу-справа
    const diagB: IRect = { x: 200, y: 150, width: 100, height: 40 };
    const diag = findClosestAnchorPair(a, diagB);
    expect(diag.from.side).toBe("right");
    expect(diag.to.side).toBe("left");
  });

  it("выбирает ближайшую точку привязки от источника к курсору", () => {
    const src: IRect = { x: 100, y: 100, width: 100, height: 50 };
    expect(findClosestAnchorToPoint(src, { x: 150, y: 20 }).side).toBe("top");
    expect(findClosestAnchorToPoint(src, { x: 260, y: 125 }).side).toBe("right");
    expect(findClosestAnchorToPoint(src, { x: 10, y: 10 }).side).toBe("left");
  });

  it("строит кубическую кривую Безье и шеврон-стрелки для a=0/1 и d=0/1/2", () => {
    const a: IRect = { x: 0, y: 0, width: 100, height: 40 };
    const b: IRect = { x: 200, y: 0, width: 100, height: 40 };
    const { from, to } = findClosestAnchorPair(a, b);
    const curve = computeBezierBetweenAnchors(from, to);

    expect(curve.p1).toEqual({ x: 100, y: 20 });
    expect(curve.p2).toEqual({ x: 200, y: 20 });
    expect(curve.c1.x).toBeGreaterThan(curve.p1.x);
    expect(curve.c2.x).toBeLessThan(curve.p2.x);

    const noArrow = buildLinkSvgPath(curve, { arrow: 0, direction: 0 });
    expect(noArrow.startsWith("M 100 20 C ")).toBe(true);
    expect(noArrow.includes(" L ")).toBe(false);

    const endArrow = buildLinkSvgPath(curve, { arrow: 1, direction: 0 });
    expect(endArrow.match(/ L /g)).toHaveLength(2); // один шеврон = 2 сегмента L

    const startArrow = buildLinkSvgPath(curve, { arrow: 1, direction: 1 });
    expect(startArrow.match(/ L /g)).toHaveLength(2);

    const bothArrows = buildLinkSvgPath(curve, { arrow: 1, direction: 2 });
    expect(bothArrows.match(/ L /g)).toHaveLength(4); // два шеврона = 4 сегмента L
  });

  it("добавляет кружки при свёрнутом списке и корректно строит путь к точке", () => {
    const fromRect: IRect = { x: 0, y: 0, width: 100, height: 40 };
    const toRect: IRect = { x: 200, y: 80, width: 100, height: 40 };

    const res = computeLinkPathBetweenRects(fromRect, toRect, {
      arrow: 1,
      direction: 0,
      dotAtStart: true,
      dotAtEnd: false,
    });
    expect(res.d).toContain(" a ");

    const anchor = findClosestAnchorToPoint(fromRect, { x: 250, y: 20 });
    const toPtCurve = computeBezierToPoint(anchor, { x: 250, y: 20 });
    expect(toPtCurve.p2).toEqual({ x: 250, y: 20 });
  });

  it("определяет попадание рамки ноды на кривую Безье (hitTestRectToBezier)", () => {
    const a: IRect = { x: 0, y: 0, width: 100, height: 40 };
    const b: IRect = { x: 300, y: 0, width: 100, height: 40 };
    const { curve } = computeLinkPathBetweenRects(a, b, {
      arrow: 1,
      direction: 0,
    });

    // Рамка прямо на линии (y=20)
    const onLine: IRect = { x: 180, y: 5, width: 40, height: 30 };
    const hitRes = hitTestRectToBezier(onLine, curve, 6);
    expect(hitRes.hit).toBe(true);
    expect(hitRes.distSqToRect).toBe(0);

    // Рамка рядом в пределах допуска 6px (от y=25 до y=55, линия на y=20 -> расстояние 5px)
    const nearLine: IRect = { x: 180, y: 25, width: 40, height: 30 };
    const nearRes = hitTestRectToBezier(nearLine, curve, 6);
    expect(nearRes.hit).toBe(true);
    expect(nearRes.distSqToRect).toBeGreaterThan(0);
    expect(nearRes.distSqToRect).toBeLessThanOrEqual(36);

    // Рамка далеко от линии
    const farLine: IRect = { x: 180, y: 80, width: 40, height: 30 };
    expect(hitTestRectToBezier(farLine, curve, 6).hit).toBe(false);
  });

  it("определяет пересечение полилинии ножа с кривой Безье (doesPolylineIntersectBezier)", () => {
    const a: IRect = { x: 0, y: 0, width: 100, height: 40 };
    const b: IRect = { x: 300, y: 100, width: 100, height: 40 };
    const { curve } = computeLinkPathBetweenRects(a, b, {
      arrow: 1,
      direction: 0,
    });

    // Вертикальный разрез посередине между A и B
    expect(
      doesPolylineIntersectBezier(
        [
          { x: 200, y: -20 },
          { x: 200, y: 150 },
        ],
        curve,
      ),
    ).toBe(true);

    // Ломаная линия ножа, пересекающая кривую на втором сегменте
    expect(
      doesPolylineIntersectBezier(
        [
          { x: 150, y: -50 },
          { x: 200, y: -10 },
          { x: 200, y: 150 },
        ],
        curve,
      ),
    ).toBe(true);

    // Отрезок выше кривой (не пересекает)
    expect(
      doesPolylineIntersectBezier(
        [
          { x: 150, y: -50 },
          { x: 250, y: -50 },
        ],
        curve,
      ),
    ).toBe(false);
  });
});

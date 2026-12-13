export interface IPoint {
  x: number;
  y: number;
}

export interface IRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AnchorSide =
  | "top"
  | "right"
  | "bottom"
  | "left"
  | "top-left"
  | "top-right"
  | "bottom-right"
  | "bottom-left";

export interface IAnchorPoint extends IPoint {
  side: AnchorSide;
  /** Единичный вектор внешней нормали в точке привязки */
  nx: number;
  ny: number;
}

export interface IBezierCurve {
  p1: IPoint;
  c1: IPoint;
  c2: IPoint;
  p2: IPoint;
}

export interface ILinkSvgPathOptions {
  arrow: 0 | 1;
  direction: 0 | 1 | 2;
  strokeWidth?: number;
  /** Рисовать маленький кружок на начале кривой (свёрнутый источник) */
  dotAtStart?: boolean;
  /** Рисовать маленький кружок на конце кривой (свёрнутая цель) */
  dotAtEnd?: boolean;
  dotRadius?: number;
}

const INV_SQRT2 = Math.SQRT1_2;
const DEFAULT_ARROW_ANGLE = Math.PI / 6; // 30°
const DEFAULT_DOT_RADIUS = 3.5;

/**
 * Возвращает 8 точек привязки прямоугольника:
 * 4 середины граней и 4 угла, каждая с внешней нормалью.
 */
export function getRectAnchorPoints(rect: IRect): IAnchorPoint[] {
  const { x, y, width, height } = rect;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const right = x + width;
  const bottom = y + height;

  return [
    { side: "top", x: cx, y, nx: 0, ny: -1 },
    { side: "right", x: right, y: cy, nx: 1, ny: 0 },
    { side: "bottom", x: cx, y: bottom, nx: 0, ny: 1 },
    { side: "left", x, y: cy, nx: -1, ny: 0 },
    { side: "top-left", x, y, nx: -INV_SQRT2, ny: -INV_SQRT2 },
    { side: "top-right", x: right, y, nx: INV_SQRT2, ny: -INV_SQRT2 },
    { side: "bottom-right", x: right, y: bottom, nx: INV_SQRT2, ny: INV_SQRT2 },
    { side: "bottom-left", x, y: bottom, nx: -INV_SQRT2, ny: INV_SQRT2 },
  ];
}

function distSq(a: IPoint, b: IPoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/**
 * Выбирает пару точек привязки (выход на `fromRect`, вход на `toRect`)
 * с кратчайшим расстоянием между ними.
 */
export function findClosestAnchorPair(
  fromRect: IRect,
  toRect: IRect,
): { from: IAnchorPoint; to: IAnchorPoint } {
  const fromPoints = getRectAnchorPoints(fromRect);
  const toPoints = getRectAnchorPoints(toRect);

  let bestFrom = fromPoints[0]!;
  let bestTo = toPoints[0]!;
  let bestD2 = Infinity;

  for (const fp of fromPoints) {
    for (const tp of toPoints) {
      const d2 = distSq(fp, tp);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestFrom = fp;
        bestTo = tp;
      }
    }
  }

  return { from: bestFrom, to: bestTo };
}

/**
 * Выбирает ближайшую точку привязки на прямоугольнике источника к заданной точке (например, курсору).
 */
export function findClosestAnchorToPoint(
  fromRect: IRect,
  targetPoint: IPoint,
): IAnchorPoint {
  const fromPoints = getRectAnchorPoints(fromRect);
  let best = fromPoints[0]!;
  let bestD2 = Infinity;

  for (const fp of fromPoints) {
    const d2 = distSq(fp, targetPoint);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = fp;
    }
  }

  return best;
}

function computeControlOffset(p1: IPoint, p2: IPoint): number {
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  if (dist < 1e-3) return 0;
  return Math.min(Math.max(dist * 0.4, 24), 160);
}

/**
 * Вычисляет кубическую кривую Безье между двумя точками привязки.
 */
export function computeBezierBetweenAnchors(
  from: IAnchorPoint,
  to: IAnchorPoint,
): IBezierCurve {
  const offset = computeControlOffset(from, to);
  return {
    p1: { x: from.x, y: from.y },
    c1: { x: from.x + from.nx * offset, y: from.y + from.ny * offset },
    c2: { x: to.x + to.nx * offset, y: to.y + to.ny * offset },
    p2: { x: to.x, y: to.y },
  };
}

/**
 * Вычисляет кубическую кривую Безье от точки привязки источника к свободной точке (курсору).
 */
export function computeBezierToPoint(
  from: IAnchorPoint,
  targetPoint: IPoint,
): IBezierCurve {
  const dist = Math.hypot(targetPoint.x - from.x, targetPoint.y - from.y);
  if (dist < 1e-3) {
    return {
      p1: { x: from.x, y: from.y },
      c1: { x: from.x, y: from.y },
      c2: { x: targetPoint.x, y: targetPoint.y },
      p2: { x: targetPoint.x, y: targetPoint.y },
    };
  }
  const offset = computeControlOffset(from, targetPoint);
  const c1 = {
    x: from.x + from.nx * offset,
    y: from.y + from.ny * offset,
  };
  const dx = c1.x - targetPoint.x;
  const dy = c1.y - targetPoint.y;
  const len = Math.hypot(dx, dy) || 1;
  const c2Offset = Math.min(offset * 0.5, len * 0.5);
  const c2 = {
    x: targetPoint.x + (dx / len) * c2Offset,
    y: targetPoint.y + (dy / len) * c2Offset,
  };
  return {
    p1: { x: from.x, y: from.y },
    c1,
    c2,
    p2: { x: targetPoint.x, y: targetPoint.y },
  };
}

function normalizeDirection(from: IPoint, to: IPoint): IPoint | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return { x: dx / len, y: dy / len };
}

function buildChevronPath(
  tip: IPoint,
  incomingDir: IPoint,
  armLen: number,
  angle = DEFAULT_ARROW_ANGLE,
): string {
  const backX = -incomingDir.x;
  const backY = -incomingDir.y;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  const lx = tip.x + (backX * cos - backY * sin) * armLen;
  const ly = tip.y + (backX * sin + backY * cos) * armLen;
  const rx = tip.x + (backX * cos + backY * sin) * armLen;
  const ry = tip.y + (-backX * sin + backY * cos) * armLen;

  return `M ${fmt(lx)} ${fmt(ly)} L ${fmt(tip.x)} ${fmt(tip.y)} L ${fmt(rx)} ${fmt(ry)}`;
}

function buildCircleSubpath(center: IPoint, r: number): string {
  const x0 = center.x - r;
  return `M ${fmt(x0)} ${fmt(center.y)} a ${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(r * 2)} 0 a ${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(-r * 2)} 0`;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/**
 * Собирает единую SVG-строку `d` для кривой Безье, шеврон-стрелок (`arrow`, `direction`)
 * и опциональных кружков на концах свёрнутых списков.
 */
export function buildLinkSvgPath(
  curve: IBezierCurve,
  options: ILinkSvgPathOptions,
): string {
  const { p1, c1, c2, p2 } = curve;
  const parts: string[] = [
    `M ${fmt(p1.x)} ${fmt(p1.y)} C ${fmt(c1.x)} ${fmt(c1.y)}, ${fmt(c2.x)} ${fmt(c2.y)}, ${fmt(p2.x)} ${fmt(p2.y)}`,
  ];

  const strokeWidth = options.strokeWidth ?? 2;
  const armLen = Math.max(8, strokeWidth * 3.5);

  if (options.arrow === 1) {
    if (options.direction === 0 || options.direction === 2) {
      const endDir =
        normalizeDirection(c2, p2) ??
        normalizeDirection(c1, p2) ??
        normalizeDirection(p1, p2);
      if (endDir) {
        parts.push(buildChevronPath(p2, endDir, armLen));
      }
    }
    if (options.direction === 1 || options.direction === 2) {
      const startDir =
        normalizeDirection(c1, p1) ??
        normalizeDirection(c2, p1) ??
        normalizeDirection(p2, p1);
      if (startDir) {
        parts.push(buildChevronPath(p1, startDir, armLen));
      }
    }
  }

  const dotRadius = options.dotRadius ?? DEFAULT_DOT_RADIUS;
  if (options.dotAtStart) {
    parts.push(buildCircleSubpath(p1, dotRadius));
  }
  if (options.dotAtEnd) {
    parts.push(buildCircleSubpath(p2, dotRadius));
  }

  return parts.join(" ");
}

/**
 * Вычисляет геометрию и `d`-строку связи между двумя прямоугольниками.
 */
export function computeLinkPathBetweenRects(
  fromRect: IRect,
  toRect: IRect,
  options: ILinkSvgPathOptions,
): { curve: IBezierCurve; d: string; from: IAnchorPoint; to: IAnchorPoint } {
  const { from, to } = findClosestAnchorPair(fromRect, toRect);
  const curve = computeBezierBetweenAnchors(from, to);
  const d = buildLinkSvgPath(curve, options);
  return { curve, d, from, to };
}

/**
 * Аппроксимирует кубическую кривую Безье массивом точек (полилинией).
 */
export function sampleBezierCurve(
  curve: IBezierCurve,
  steps = 24,
): IPoint[] {
  const count = Math.max(1, steps);
  const points: IPoint[] = [];
  const { p1, c1, c2, p2 } = curve;

  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const u = 1 - t;
    const uu = u * u;
    const tt = t * t;
    const uuu = uu * u;
    const ttt = tt * t;
    const uut3 = 3 * uu * t;
    const utt3 = 3 * u * tt;

    points.push({
      x: uuu * p1.x + uut3 * c1.x + utt3 * c2.x + ttt * p2.x,
      y: uuu * p1.y + uut3 * c1.y + utt3 * c2.y + ttt * p2.y,
    });
  }

  return points;
}

function getBezierBounds(curve: IBezierCurve): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  return {
    minX: Math.min(curve.p1.x, curve.c1.x, curve.c2.x, curve.p2.x),
    minY: Math.min(curve.p1.y, curve.c1.y, curve.c2.y, curve.p2.y),
    maxX: Math.max(curve.p1.x, curve.c1.x, curve.c2.x, curve.p2.x),
    maxY: Math.max(curve.p1.y, curve.c1.y, curve.c2.y, curve.p2.y),
  };
}

function cross(o: IPoint, a: IPoint, b: IPoint): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function onSegment(p: IPoint, q: IPoint, r: IPoint): boolean {
  return (
    q.x <= Math.max(p.x, r.x) + 1e-9 &&
    q.x >= Math.min(p.x, r.x) - 1e-9 &&
    q.y <= Math.max(p.y, r.y) + 1e-9 &&
    q.y >= Math.min(p.y, r.y) - 1e-9
  );
}

/**
 * Проверяет пересечение двух отрезков `[a1, a2]` и `[b1, b2]`.
 */
export function segmentsIntersect(
  a1: IPoint,
  a2: IPoint,
  b1: IPoint,
  b2: IPoint,
): boolean {
  if (
    Math.max(a1.x, a2.x) < Math.min(b1.x, b2.x) - 1e-9 ||
    Math.min(a1.x, a2.x) > Math.max(b1.x, b2.x) + 1e-9 ||
    Math.max(a1.y, a2.y) < Math.min(b1.y, b2.y) - 1e-9 ||
    Math.min(a1.y, a2.y) > Math.max(b1.y, b2.y) + 1e-9
  ) {
    return false;
  }

  const d1 = cross(b1, b2, a1);
  const d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1);
  const d4 = cross(a1, a2, b2);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }

  if (Math.abs(d1) < 1e-9 && onSegment(b1, a1, b2)) return true;
  if (Math.abs(d2) < 1e-9 && onSegment(b1, a2, b2)) return true;
  if (Math.abs(d3) < 1e-9 && onSegment(a1, b1, a2)) return true;
  if (Math.abs(d4) < 1e-9 && onSegment(a1, b2, a2)) return true;

  return false;
}

/**
 * Проверяет пересечение полилинии (например, ножа) с аппроксимацией кривой Безье.
 */
export function doesPolylineIntersectBezier(
  polyline: readonly IPoint[],
  curve: IBezierCurve,
  steps = 24,
): boolean {
  if (polyline.length < 2) return false;

  let pMinX = Infinity;
  let pMinY = Infinity;
  let pMaxX = -Infinity;
  let pMaxY = -Infinity;
  for (const pt of polyline) {
    if (pt.x < pMinX) pMinX = pt.x;
    if (pt.y < pMinY) pMinY = pt.y;
    if (pt.x > pMaxX) pMaxX = pt.x;
    if (pt.y > pMaxY) pMaxY = pt.y;
  }

  const cb = getBezierBounds(curve);
  if (pMaxX < cb.minX || pMinX > cb.maxX || pMaxY < cb.minY || pMinY > cb.maxY) {
    return false;
  }

  const curvePts = sampleBezierCurve(curve, steps);
  for (let i = 0; i < polyline.length - 1; i++) {
    const a1 = polyline[i]!;
    const a2 = polyline[i + 1]!;
    for (let j = 0; j < curvePts.length - 1; j++) {
      if (segmentsIntersect(a1, a2, curvePts[j]!, curvePts[j + 1]!)) {
        return true;
      }
    }
  }

  return false;
}

function distanceSqPointToSegment(p: IPoint, a: IPoint, b: IPoint): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = p.x - a.x;
  const wy = p.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-9) return distSq(p, a);
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  const projX = a.x + t * vx;
  const projY = a.y + t * vy;
  const dx = p.x - projX;
  const dy = p.y - projY;
  return dx * dx + dy * dy;
}

function distanceSqPointToRect(p: IPoint, rect: IRect): number {
  const dx = Math.max(rect.x - p.x, 0, p.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - p.y, 0, p.y - (rect.y + rect.height));
  return dx * dx + dy * dy;
}

function segmentIntersectsRect(a: IPoint, b: IPoint, rect: IRect): boolean {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;

  if (
    (a.x >= rect.x && a.x <= right && a.y >= rect.y && a.y <= bottom) ||
    (b.x >= rect.x && b.x <= right && b.y >= rect.y && b.y <= bottom)
  ) {
    return true;
  }

  const tl: IPoint = { x: rect.x, y: rect.y };
  const tr: IPoint = { x: right, y: rect.y };
  const br: IPoint = { x: right, y: bottom };
  const bl: IPoint = { x: rect.x, y: bottom };

  return (
    segmentsIntersect(a, b, tl, tr) ||
    segmentsIntersect(a, b, tr, br) ||
    segmentsIntersect(a, b, br, bl) ||
    segmentsIntersect(a, b, bl, tl)
  );
}

export interface IBezierRectHitResult {
  hit: boolean;
  distSqToRect: number;
  distSqToCenter: number;
}

/**
 * Проверяет попадание прямоугольника ноды на кривую Безье с заданным допуском.
 */
export function hitTestRectToBezier(
  rect: IRect,
  curve: IBezierCurve,
  tolerance = 6,
  steps = 24,
): IBezierRectHitResult {
  const cb = getBezierBounds(curve);
  if (
    cb.maxX < rect.x - tolerance ||
    cb.minX > rect.x + rect.width + tolerance ||
    cb.maxY < rect.y - tolerance ||
    cb.minY > rect.y + rect.height + tolerance
  ) {
    return { hit: false, distSqToRect: Infinity, distSqToCenter: Infinity };
  }

  const pts = sampleBezierCurve(curve, steps);
  const center: IPoint = {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
  const corners: IPoint[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
  ];

  let minRectDistSq = Infinity;
  let minCenterDistSq = Infinity;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;

    const cDist = distanceSqPointToSegment(center, a, b);
    if (cDist < minCenterDistSq) {
      minCenterDistSq = cDist;
    }

    if (minRectDistSq > 0) {
      if (segmentIntersectsRect(a, b, rect)) {
        minRectDistSq = 0;
      } else {
        const dEndA = distanceSqPointToRect(a, rect);
        const dEndB = distanceSqPointToRect(b, rect);
        if (dEndA < minRectDistSq) minRectDistSq = dEndA;
        if (dEndB < minRectDistSq) minRectDistSq = dEndB;
        for (const corner of corners) {
          const dCorner = distanceSqPointToSegment(corner, a, b);
          if (dCorner < minRectDistSq) minRectDistSq = dCorner;
        }
      }
    }
  }

  return {
    hit: minRectDistSq <= tolerance * tolerance,
    distSqToRect: minRectDistSq,
    distSqToCenter: minCenterDistSq,
  };
}

import { core } from "../core/core";

export interface ViewportState {
  x: number;
  y: number;
  scale: number;
}

export const HEADING_ZOOM_THRESHOLD = 0.56;
export const LOD_COMPACT_THRESHOLD = 0.35;

export function calculateHeadingScale(
  scale: number,
  threshold: number = HEADING_ZOOM_THRESHOLD,
  slowdownFactor: number = 5,
): number {
  if (scale >= threshold || scale <= 0) {
    return 1;
  }
  const visualScale = threshold - (threshold - scale) / slowdownFactor;
  return visualScale / scale;
}

export function applyViewportTransform(
  el: HTMLElement,
  _scene: HTMLElement,
  state: ViewportState,
  _gridSize: number,
): void {
  const { x, y, scale } = state;
  core.mode.scale = scale;
  el.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  const headingScale = calculateHeadingScale(scale);
  if (headingScale > 1) {
    el.style.setProperty("--h-scale", headingScale.toFixed(4));
  } else {
    el.style.removeProperty("--h-scale");
  }

  const isLodCompact = scale < LOD_COMPACT_THRESHOLD;
  if (el.classList.contains("lod-compact") !== isLodCompact) {
    el.classList.toggle("lod-compact", isLodCompact);
  }
}

export function screenToWorld(
  state: ViewportState,
  screenX: number,
  screenY: number,
): { x: number; y: number } {
  const { x, y, scale } = state;
  return {
    x: (screenX - x) / scale,
    y: (screenY - y) / scale,
  };
}

export function calculateZoom(
  state: ViewportState,
  factor: number,
  originX: number,
  originY: number,
  minScale: number,
  maxScale: number,
): ViewportState {
  const newScale = Math.min(maxScale, Math.max(minScale, state.scale * factor));

  const x = Math.round(
    originX - (originX - state.x) * (newScale / state.scale),
  );
  const y = Math.round(
    originY - (originY - state.y) * (newScale / state.scale),
  );

  return { x, y, scale: newScale };
}

export function calculatePinchZoom(
  state: ViewportState,
  dist: number,
  pinchStartDist: number,
  pinchStartScale: number,
  center: { x: number; y: number },
  sceneRect: DOMRect,
  minScale: number,
  maxScale: number,
): ViewportState {
  if (
    !pinchStartDist ||
    pinchStartDist <= 0 ||
    !Number.isFinite(pinchStartDist) ||
    !dist ||
    dist <= 0 ||
    !Number.isFinite(dist)
  ) {
    return state;
  }
  const newScale = Math.min(
    maxScale,
    Math.max(minScale, pinchStartScale * (dist / pinchStartDist)),
  );
  if (
    !Number.isFinite(newScale) ||
    newScale <= 0 ||
    !Number.isFinite(state.scale) ||
    state.scale <= 0
  ) {
    return state;
  }
  const ox = center.x - sceneRect.left;
  const oy = center.y - sceneRect.top;

  const x = Math.round(ox - (ox - state.x) * (newScale / state.scale));
  const y = Math.round(oy - (oy - state.y) * (newScale / state.scale));

  return { x, y, scale: newScale };
}

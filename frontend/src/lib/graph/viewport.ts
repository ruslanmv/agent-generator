// Pan and zoom arithmetic for the canvas. A view maps world coordinates (node positions) to
// screen coordinates inside the canvas element: screen = world × k + (x, y).

import type { Bounds } from './layout';
import type { Point } from './types';

export interface View {
  x: number;
  y: number;
  k: number;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;
export const ZOOM_STEP = 1.2;

export const clampZoom = (k: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

export function toWorld(view: View, p: Point): Point {
  return { x: (p.x - view.x) / view.k, y: (p.y - view.y) / view.k };
}

/** Zoom by `factor`, keeping the screen point `at` fixed. */
export function zoomAt(view: View, factor: number, at: Point): View {
  const k = clampZoom(view.k * factor);
  if (k === view.k) return view;
  const ratio = k / view.k;
  return { k, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio };
}

/** The view that shows all of `bounds` inside a `width` × `height` canvas. */
export function fitView(bounds: Bounds | null, width: number, height: number, padding = 40, maxZoom = 1.25): View {
  if (!bounds || width <= 0 || height <= 0) return { x: padding, y: padding, k: 1 };
  const w = Math.max(1, bounds.maxX - bounds.minX);
  const h = Math.max(1, bounds.maxY - bounds.minY);
  const k = clampZoom(Math.min((width - padding * 2) / w, (height - padding * 2) / h, maxZoom));
  return {
    k,
    x: Math.round((width - w * k) / 2 - bounds.minX * k),
    y: Math.round((height - h * k) / 2 - bounds.minY * k),
  };
}

/** Zoom below which node text is too small to read; the opening view never goes lower. */
export const READABLE_ZOOM = 0.7;

/**
 * The opening view: the whole graph when it fits at a readable size, otherwise the
 * readable size anchored at the graph's top-left (where the pipeline starts). Each axis
 * that fits is centred.
 */
export function openingView(bounds: Bounds | null, width: number, height: number, padding = 40): View {
  const fitted = fitView(bounds, width, height, padding);
  if (!bounds || fitted.k >= READABLE_ZOOM) return fitted;
  const k = READABLE_ZOOM;
  const w = (bounds.maxX - bounds.minX) * k;
  const h = (bounds.maxY - bounds.minY) * k;
  const along = (size: number, span: number, min: number) =>
    Math.round(span + padding * 2 <= size ? (size - span) / 2 - min * k : padding - min * k);
  return { k, x: along(width, w, bounds.minX), y: along(height, h, bounds.minY) };
}

/** Pan so that a world rectangle is fully visible, moving as little as possible. */
export function revealRect(view: View, rect: Bounds, width: number, height: number, margin = 24): View {
  let { x, y } = view;
  const left = rect.minX * view.k + x;
  const right = rect.maxX * view.k + x;
  const top = rect.minY * view.k + y;
  const bottom = rect.maxY * view.k + y;
  if (left < margin) x += margin - left;
  else if (right > width - margin) x -= Math.min(right - (width - margin), left - margin);
  if (top < margin) y += margin - top;
  else if (bottom > height - margin) y -= Math.min(bottom - (height - margin), top - margin);
  return x === view.x && y === view.y ? view : { ...view, x, y };
}

import type { Bounds } from './geometry/pointcloud';
import type { Rect } from './render/renderer';

export interface Placement {
  /** Pivot (the flower head's centre) as a fraction of the stage width / height. */
  x: number;
  y: number;
  /** Head diameter as a fraction of the stage's smaller side. */
  size: number;
}

export interface Camera {
  /** How far the camera looks down onto the flower, in radians. */
  elevation: number;
  /** Camera distance from the pivot in model units; smaller means stronger perspective. */
  distance: number;
}

export interface Layout {
  pivot: [number, number];
  unitPx: number;
  /** Stage area that can contain the flower at any rotation, clipped to the stage. */
  box: Rect;
}

/**
 * Places the flower on a stage (CSS px) and computes a screen box that contains it
 * at every rotation angle.
 *
 * Spinning about the vertical axis keeps every particle inside the cylinder
 * radius ≤ R, y ∈ [yMin, yMax]. That cylinder fits in the box [−R, R] × [yMin, yMax] × [−R, R]
 * at every yaw, so projecting the eight corners of that box through the camera's pitch and
 * perspective bounds the flower on screen. Only this box is drawn and composited each frame.
 */
export function layoutScene(stage: { w: number; h: number }, bounds: Bounds, placement: Placement, camera: Camera): Layout {
  const unitPx = (Math.min(stage.w, stage.h) * placement.size) / 2;   // head radius ≈ 1 model unit
  const pivot: [number, number] = [placement.x * stage.w, placement.y * stage.h];
  const c = Math.cos(camera.elevation), s = Math.sin(camera.elevation);
  const R = bounds.radius;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const x of [-R, R]) for (const y of [bounds.yMin, bounds.yMax]) for (const z of [-R, R]) {
    const py = c * y - s * z;
    const pz = s * y + c * z;
    const persp = camera.distance / Math.max(0.2, camera.distance - pz);
    const sx = pivot[0] + x * persp * unitPx;
    const sy = pivot[1] - py * persp * unitPx;
    x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
  }
  const pad = 2;
  x0 = Math.max(0, Math.floor(x0 - pad)); y0 = Math.max(0, Math.floor(y0 - pad));
  x1 = Math.min(stage.w, Math.ceil(x1 + pad)); y1 = Math.min(stage.h, Math.ceil(y1 + pad));
  return { pivot, unitPx, box: { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) } };
}

import type { Rect } from './renderer';

/**
 * A soft, low-resolution "where is text" field used to fade particles behind text.
 *
 * Rectangles (text lines, in stage CSS px) are rasterised into a coarse grid
 * (one cell ≈ `cell` px), blurred so the edges fall off gently, and the visible
 * field eases toward that target over time. When text appears, scrolls or
 * disappears, the flower dims and returns gradually instead of switching on and off.
 *
 * Cost: a few thousand cells; rasterising and blurring only when the rects change,
 * easing only while a transition is in progress.
 */
export class MaskField {
  cols = 1;
  rows = 1;
  /** Current field as 0..255, uploaded to the GPU. */
  data = new Uint8Array(1);
  version = 0;
  private target = new Float32Array(1);
  private current = new Float32Array(1);
  private settled = true;
  private stageW = 1;
  private stageH = 1;

  constructor(readonly cell = 8, readonly blurCells = 2) {}

  resize(stageW: number, stageH: number): void {
    const cols = Math.max(1, Math.ceil(stageW / this.cell));
    const rows = Math.max(1, Math.ceil(stageH / this.cell));
    this.stageW = stageW; this.stageH = stageH;
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols; this.rows = rows;
    this.target = new Float32Array(cols * rows);
    this.current = new Float32Array(cols * rows);
    this.data = new Uint8Array(cols * rows);
    this.settled = false;
    this.version++;
  }

  /** Sets the text rectangles (stage CSS px). Pass `immediate` to skip easing (e.g. first frame). */
  setRects(rects: readonly Rect[], immediate = false): void {
    const { cols, rows, cell } = this;
    const t = this.target;
    t.fill(0);
    for (const r of rects) {
      const x0 = Math.max(0, r.x / cell), x1 = Math.min(cols, (r.x + r.w) / cell);
      const y0 = Math.max(0, r.y / cell), y1 = Math.min(rows, (r.y + r.h) / cell);
      for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
        const cy = Math.min(y + 1, y1) - Math.max(y, y0);
        for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
          const cx = Math.min(x + 1, x1) - Math.max(x, x0);
          const i = y * cols + x;
          t[i] = Math.min(1, t[i] + cx * cy);
        }
      }
    }
    // two separable box-blur passes ≈ a soft Gaussian falloff
    for (let pass = 0; pass < 2; pass++) { boxBlur(t, cols, rows, this.blurCells, true); boxBlur(t, cols, rows, this.blurCells, false); }
    for (let i = 0; i < t.length; i++) t[i] = Math.min(1, t[i] * 1.6);   // keep full strength over solid text blocks
    if (immediate) this.current.set(t);
    this.settled = false;
    this.publish();
  }

  /** Eases the visible field toward the target. Returns true if it changed. */
  step(dtSec: number, timeConstant = 0.25): boolean {
    if (this.settled) return false;
    const k = 1 - Math.exp(-dtSec / timeConstant);
    const c = this.current, t = this.target;
    let moving = false;
    for (let i = 0; i < c.length; i++) {
      const d = t[i] - c[i];
      if (Math.abs(d) > 0.002) { c[i] += d * k; moving = true; } else c[i] = t[i];
    }
    this.settled = !moving;
    this.publish();
    return true;
  }

  get stage() { return { w: this.stageW, h: this.stageH }; }

  private publish(): void {
    const c = this.current, out = this.data;
    for (let i = 0; i < c.length; i++) out[i] = Math.round(c[i] * 255);
    this.version++;
  }
}

function boxBlur(a: Float32Array, cols: number, rows: number, r: number, horizontal: boolean): void {
  if (r <= 0) return;
  const n = horizontal ? cols : rows, lines = horizontal ? rows : cols;
  const line = new Float32Array(n);
  for (let l = 0; l < lines; l++) {
    for (let i = 0; i < n; i++) line[i] = a[horizontal ? l * cols + i : i * cols + l];
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += line[Math.min(n - 1, Math.max(0, i))];
    for (let i = 0; i < n; i++) {
      a[horizontal ? l * cols + i : i * cols + l] = sum / (2 * r + 1);
      sum += line[Math.min(n - 1, i + r + 1)] - line[Math.max(0, i - r)];
    }
  }
}

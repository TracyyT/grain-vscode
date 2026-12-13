import type { Rng } from '../math/random';

/**
 * A parametric surface P(u, v) → (x, y, z).
 *
 * Sampling u and v uniformly would bunch particles wherever the parameterisation
 * is compressed. Instead each candidate is kept with probability proportional to
 * the local surface area element
 *
 *     dA = |∂P/∂u × ∂P/∂v| du dv
 *
 * (times an optional artistic density weight), which spreads grain evenly over
 * the real surface. The same cross product gives the surface normal for lighting.
 */
export interface ParametricSurface {
  u: readonly [number, number];
  v: readonly [number, number];
  /** Writes P(u, v) into out[0..2]. */
  point(u: number, v: number, out: Float64Array): void;
  /**
   * Optional: identifies smooth patches. Finite differences never cross a patch
   * boundary (e.g. the seam between two petals), so normals stay correct there.
   */
  patch?(u: number, v: number): number;
  /**
   * Optional, for speed: writes P(u, v) into p and its exact partial derivatives ∂P/∂u and ∂P/∂v
   * into pu and pv, in one evaluation. Used instead of finite differences of `point`.
   */
  frame?(u: number, v: number, p: Float64Array, pu: Float64Array, pv: Float64Array): void;
}

export interface SurfaceSample {
  /** Position, unit normal and parameters of an accepted sample. */
  p: Float64Array;
  n: Float64Array;
  u: number;
  v: number;
}

const H = 1e-4;

// Scratch buffers (sampling is synchronous and never re-entered).
const A = new Float64Array(3), B = new Float64Array(3), C = new Float64Array(3), D = new Float64Array(3);

/**
 * Area element and unit normal at (u, v). Returns the area element |Pu × Pv|.
 * If `p` is given and the surface has `frame`, the point P(u, v) is written there too.
 */
export function areaElement(s: ParametricSurface, u: number, v: number, n: Float64Array, p?: Float64Array): number {
  if (s.frame) {
    s.frame(u, v, p ?? C, A, B);
    return normalOf(A[0], A[1], A[2], B[0], B[1], B[2], n);
  }
  const [u0, u1] = s.u, [v0, v1] = s.v;
  let ua = Math.max(u0, u - H), ub = Math.min(u1, u + H);
  let va = Math.max(v0, v - H), vb = Math.min(v1, v + H);
  if (s.patch) {
    const id = s.patch(u, v);
    if (s.patch(ua, v) !== id) ua = u;
    if (s.patch(ub, v) !== id) ub = u;
    if (s.patch(u, va) !== id) va = v;
    if (s.patch(u, vb) !== id) vb = v;
  }
  s.point(ua, v, A); s.point(ub, v, B);
  s.point(u, va, C); s.point(u, vb, D);
  const du = ub - ua || 1, dv = vb - va || 1;
  const px = (B[0] - A[0]) / du, py = (B[1] - A[1]) / du, pz = (B[2] - A[2]) / du;
  const qx = (D[0] - C[0]) / dv, qy = (D[1] - C[1]) / dv, qz = (D[2] - C[2]) / dv;
  return normalOf(px, py, pz, qx, qy, qz, n);
}

/** Unit normal Pu × Pv / |Pu × Pv| into n; returns |Pu × Pv|. */
function normalOf(px: number, py: number, pz: number, qx: number, qy: number, qz: number, n: Float64Array): number {
  const nx = py * qz - pz * qy, ny = pz * qx - px * qz, nz = px * qy - py * qx;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (len < 1e-12) { n[0] = 0; n[1] = 1; n[2] = 0; return 0; }
  n[0] = nx / len; n[1] = ny / len; n[2] = nz / len;
  return len;
}

/**
 * Area-weighted rejection sampling.
 *
 * Large surfaces first measure the weight on a coarse grid over (u, v) and draw candidates
 * cell by cell in proportion to each cell's largest weight, so most candidates are kept
 * (the rose head needs ~1.5 tries per particle instead of ~9). Small surfaces use one bound
 * for the whole surface, from a random pilot sample.
 *
 * @param density optional artistic weight ≥ 0 (e.g. more grain along petal rims)
 * @param emit receives each accepted sample; the buffers are reused between calls
 */
export function sampleSurface(
  s: ParametricSurface,
  count: number,
  rng: Rng,
  emit: (sample: SurfaceSample) => void,
  density?: (u: number, v: number) => number,
): number {
  const n = new Float64Array(3);
  const p = new Float64Array(3);
  const sample: SurfaceSample = { p, n, u: 0, v: 0 };
  const weight = (u: number, v: number) => areaElement(s, u, v, n, p) * (density ? density(u, v) : 1);
  const bound = count >= GRID_MIN_COUNT ? gridBound(s, count, weight) : pilotBound(s, count, rng, weight);

  let accepted = 0;
  for (let tries = 0; accepted < count && tries < count * 200; tries++) {
    const [u, v, wMax] = bound(rng);
    const w = weight(u, v);
    if (rng() * wMax >= w) continue;
    if (!s.frame) s.point(u, v, p);   // with `frame`, weight() already wrote the point into p
    sample.u = u; sample.v = v;
    emit(sample);
    accepted++;
  }
  return accepted;
}

/** Draws a candidate (u, v) and returns it with the weight bound used to accept or reject it. */
type Bound = (rng: Rng) => [number, number, number];

const GRID_MIN_COUNT = 10000;

/**
 * One bound for the whole surface: the 99.5th percentile of a random pilot sample. Rare spikes
 * above it (e.g. at seams) are accepted with probability 1. The pilot is as large as the sample
 * itself, between 600 and 20000 points.
 */
function pilotBound(s: ParametricSurface, count: number, rng: Rng, weight: (u: number, v: number) => number): Bound {
  const [u0, u1] = s.u, [v0, v1] = s.v;
  const pilot = new Float64Array(Math.max(600, Math.min(20000, count)));
  for (let i = 0; i < pilot.length; i++) pilot[i] = weight(u0 + rng() * (u1 - u0), v0 + rng() * (v1 - v0));
  pilot.sort();
  const wMax = pilot[Math.floor(pilot.length * 0.995)] || 1;
  const out: [number, number, number] = [0, 0, wMax];
  return (r) => { out[0] = u0 + r() * (u1 - u0); out[1] = v0 + r() * (v1 - v0); return out; };
}

/**
 * A bound per grid cell: the largest weight at the cell's corners, edge midpoints and centre,
 * with a margin for peaks between them. Cells are chosen in proportion to their bound, which
 * keeps the result area-weighted while wasting few candidates.
 */
function gridBound(s: ParametricSurface, count: number, weight: (u: number, v: number) => number): Bound {
  const [u0, u1] = s.u, [v0, v1] = s.v;
  const cells = Math.round(count / 20);
  const nu = 16, nv = Math.max(1, Math.round(cells / nu));
  // weights on a lattice at half-cell spacing, shared by neighbouring cells
  const lu = 2 * nu + 1, lv = 2 * nv + 1;
  const lattice = new Float64Array(lu * lv);
  for (let j = 0; j < lv; j++) {
    for (let i = 0; i < lu; i++) lattice[j * lu + i] = weight(u0 + ((u1 - u0) * i) / (lu - 1), v0 + ((v1 - v0) * j) / (lv - 1));
  }
  const bound = new Float64Array(nu * nv);
  let sum = 0;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      let m = 0;
      for (let b = 0; b < 3; b++) for (let a = 0; a < 3; a++) m = Math.max(m, lattice[(2 * j + b) * lu + 2 * i + a]);
      bound[j * nu + i] = m;
      sum += m;
    }
  }
  // margin for peaks between lattice points, and a floor so no cell is ever left out
  const floor = (0.02 * sum) / bound.length;
  const cumulative = new Float64Array(bound.length);
  let total = 0;
  for (let c = 0; c < bound.length; c++) {
    bound[c] = bound[c] * 1.3 + floor;
    total += bound[c];
    cumulative[c] = total;
  }
  const du = (u1 - u0) / nu, dv = (v1 - v0) / nv;
  const out: [number, number, number] = [0, 0, 0];
  return (r) => {
    const x = r() * total;
    let lo = 0, hi = cumulative.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cumulative[mid] > x) hi = mid; else lo = mid + 1; }
    const i = lo % nu, j = (lo - i) / nu;
    out[0] = u0 + (i + r()) * du; out[1] = v0 + (j + r()) * dv; out[2] = bound[lo];
    return out;
  };
}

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
}

export interface SurfaceSample {
  /** Position, unit normal and parameters of an accepted sample. */
  p: Float64Array;
  n: Float64Array;
  u: number;
  v: number;
}

const H = 1e-4;

/** Area element and unit normal at (u, v). Returns the area element |Pu × Pv|. */
export function areaElement(s: ParametricSurface, u: number, v: number, n: Float64Array, tmp: Float64Array): number {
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
  const a = tmp.subarray(0, 3), b = tmp.subarray(3, 6), c = tmp.subarray(6, 9), d = tmp.subarray(9, 12);
  s.point(ua, v, a); s.point(ub, v, b);
  s.point(u, va, c); s.point(u, vb, d);
  const du = ub - ua || 1, dv = vb - va || 1;
  const px = (b[0] - a[0]) / du, py = (b[1] - a[1]) / du, pz = (b[2] - a[2]) / du;
  const qx = (d[0] - c[0]) / dv, qy = (d[1] - c[1]) / dv, qz = (d[2] - c[2]) / dv;
  const nx = py * qz - pz * qy, ny = pz * qx - px * qz, nz = px * qy - py * qx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) { n[0] = 0; n[1] = 1; n[2] = 0; return 0; }
  n[0] = nx / len; n[1] = ny / len; n[2] = nz / len;
  return len;
}

/**
 * Area-weighted rejection sampling.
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
  const tmp = new Float64Array(12);
  const n = new Float64Array(3);
  const p = new Float64Array(3);
  const sample: SurfaceSample = { p, n, u: 0, v: 0 };
  const [u0, u1] = s.u, [v0, v1] = s.v;
  const weight = (u: number, v: number) => areaElement(s, u, v, n, tmp) * (density ? density(u, v) : 1);

  // Pilot estimate of the largest weight. The 99.5th percentile ignores rare spikes
  // (e.g. at seams); samples above it are accepted with probability 1.
  const pilot = new Float64Array(Math.max(2000, Math.min(20000, count)));
  for (let i = 0; i < pilot.length; i++) pilot[i] = weight(u0 + rng() * (u1 - u0), v0 + rng() * (v1 - v0));
  pilot.sort();
  const wMax = pilot[Math.floor(pilot.length * 0.995)] || 1;

  let accepted = 0;
  for (let tries = 0; accepted < count && tries < count * 200; tries++) {
    const u = u0 + rng() * (u1 - u0), v = v0 + rng() * (v1 - v0);
    const w = weight(u, v);
    if (rng() * wMax >= w) continue;
    s.point(u, v, p);
    sample.u = u; sample.v = v;
    emit(sample);
    accepted++;
  }
  return accepted;
}

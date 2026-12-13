import type { ParametricSurface } from './surface';

type V3 = [number, number, number];

/**
 * A tube around a curve, as a parametric surface: u ∈ [0,1] along the curve, v ∈ [0, 2π) around it.
 * Used for stems, flower stalks, stamens and (with a varying radius) buds and anthers.
 *
 * The curve is sampled once into a table, and a rotation-minimising frame (n1, n2) is carried
 * along it by parallel transport, so the tube never twists, whatever the curve does:
 *
 *   P(u, v) = C(u) + r(u, v) · (cos v · n1(u) + sin v · n2(u))
 */
export function tubeSurface(path: (u: number, out: V3) => void, radius: (u: number, v: number) => number, segments = 48): ParametricSurface {
  const n = segments;
  const c = new Float64Array((n + 1) * 3), f1 = new Float64Array((n + 1) * 3), f2 = new Float64Array((n + 1) * 3);
  const p: V3 = [0, 0, 0];
  for (let i = 0; i <= n; i++) { path(i / n, p); c.set(p, i * 3); }
  const tangent = (i: number): V3 => {
    const a = Math.max(0, i - 1), b = Math.min(n, i + 1);
    return norm([c[b * 3] - c[a * 3], c[b * 3 + 1] - c[a * 3 + 1], c[b * 3 + 2] - c[a * 3 + 2]]);
  };
  // first frame: any vector perpendicular to the start tangent
  let t = tangent(0);
  let a = norm(cross(t, Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  for (let i = 0; i <= n; i++) {
    const ti = tangent(i);
    // parallel transport: remove the new tangent's component, keep the frame's turn minimal
    const d = dot(a, ti);
    a = norm([a[0] - d * ti[0], a[1] - d * ti[1], a[2] - d * ti[2]]);
    const b = cross(ti, a);
    f1.set(a, i * 3); f2.set(b, i * 3);
    t = ti;
  }
  return {
    u: [0, 1],
    v: [0, 2 * Math.PI],
    point(u, v, out) {
      const x = Math.min(n - 1e-9, Math.max(0, u * n)), i = Math.floor(x), w = x - i;
      const r = radius(u, v), cv = Math.cos(v) * r, sv = Math.sin(v) * r;
      for (let k = 0; k < 3; k++) {
        const j = i * 3 + k, j1 = j + 3;
        out[k] = c[j] + (c[j1] - c[j]) * w
          + cv * (f1[j] + (f1[j1] - f1[j]) * w)
          + sv * (f2[j] + (f2[j1] - f2[j]) * w);
      }
    },
  };
}

/** A cubic Bézier curve through p0 → p3 with control points p1, p2. */
export function bezier(p0: V3, p1: V3, p2: V3, p3: V3): (u: number, out: V3) => void {
  return (u, out) => {
    const s = 1 - u, a = s * s * s, b = 3 * s * s * u, c = 3 * s * u * u, d = u * u * u;
    for (let k = 0; k < 3; k++) out[k] = a * p0[k] + b * p1[k] + c * p2[k] + d * p3[k];
  };
}

/** A straight segment from `from` along `dir` (unit) for `length`. */
export function segment(from: V3, dir: V3, length: number): (u: number, out: V3) => void {
  return (u, out) => { for (let k = 0; k < 3; k++) out[k] = from[k] + dir[k] * length * u; };
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

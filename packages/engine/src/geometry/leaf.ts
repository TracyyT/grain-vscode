import type { ParametricSurface } from './surface';

type V3 = [number, number, number];

export interface LeafOptions {
  /** Attachment point. */
  base: V3;
  /** Initial growth direction (normalised internally). */
  direction: V3;
  length: number;
  /** Half-width at the widest point. */
  width: number;
  /** How far the leaf bends toward the ground along its length (0 = straight). */
  droop: number;
  /** V-shaped fold along the midrib, as a fraction of the half-width. */
  fold: number;
  /** Edge serration amplitude (0..1, subtle at ~0.3). */
  serration: number;
  /** Fraction of the length that is a bare stalk (petiole). */
  stalk?: number;
}

const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * A leaf (or sepal) as a parametric surface: u ∈ [0,1] runs from base to tip,
 * v ∈ [-1,1] across the blade.
 *
 *   midrib   C(u) = base + L·(u·D + droop·u²·G)      G = straight down
 *   outline  w(u) = W · sin(π u)^0.75 · (1 − 0.3u) · (1 + serration teeth)
 *   blade    P(u,v) = C(u) + S·v·w(u) + N·fold·|v|·w(u)
 *
 * S is the side direction (D × G) and N the blade normal (S × D).
 */
export function leafSurface(o: LeafOptions): ParametricSurface {
  const D = norm(o.direction);
  const G: V3 = [0, -1, 0];
  let S = cross(D, G);
  if (Math.hypot(...S) < 1e-6) S = [1, 0, 0];
  S = norm(S);
  const N = norm(cross(S, D));
  const stalk = o.stalk ?? 0;
  return {
    u: [0, 1],
    v: [-1, 1],
    point(u, v, out) {
      const L = o.length;
      const cx = o.base[0] + L * (u * D[0] + o.droop * u * u * G[0]);
      const cy = o.base[1] + L * (u * D[1] + o.droop * u * u * G[1]);
      const cz = o.base[2] + L * (u * D[2] + o.droop * u * u * G[2]);
      const b = u <= stalk ? 0 : (u - stalk) / (1 - stalk);           // blade coordinate
      const teeth = 1 + o.serration * 0.08 * Math.abs(Math.sin(b * Math.PI * 9));
      const w = b <= 0 ? 0.08 * o.width : o.width * Math.pow(Math.sin(Math.PI * b), 0.75) * (1 - 0.3 * b) * teeth + 0.004;
      const side = v * w, lift = o.fold * Math.abs(v) * w;
      out[0] = cx + S[0] * side + N[0] * lift;
      out[1] = cy + S[1] * side + N[1] * lift;
      out[2] = cz + S[2] * side + N[2] * lift;
    },
  };
}

import type { Bounds, PointCloud } from '../geometry/pointcloud';
import { HEAD_LIFT, THETA_MAX, rosePoint } from '../shapes/rose';

export interface BloomOptions {
  /** Animate the bloom. Off: the rose stays at its static bloom (exactly the generated shape). */
  enabled: boolean;
  /** Seconds for one full cycle: bud → open → hold → bud. */
  cycleSeconds: number;
  /** How open the flower is at its most closed, 0 (tight bud) … 1 (fully open). */
  min: number;
  /** How open the flower is at its most open; 1 = the full static rose. */
  max: number;
  /** Seconds the flower rests at full bloom in each cycle. */
  holdSeconds: number;
}

export const BLOOM_DEFAULTS: BloomOptions = { enabled: false, cycleSeconds: 60, min: 0.12, max: 1, holdSeconds: 8 };

/**
 * Shape of the closed bud. The GPU deforms the rose with these numbers (see the particle
 * shader) and the CPU mirror below uses the same ones, so sprinkles start on the petals.
 *
 * Each petal has its own openness o ∈ [0,1], from the flower's bloom level and how far
 * out the petal is (outer petals open first, inner ones follow):
 *
 *   rank  = (θmax − θ) / (θmax − θ0)                     0 = innermost petal, 1 = outermost
 *   o     = smoothstep((level − STAGGER·(1 − rank)) / (1 − STAGGER))
 *   c     = 1 − o                                         how closed the petal is
 *   lean  = (1 − c·(1 − LEAN)) · (1 − c·CLOSE·x^TIP)       petal tilt (× Nylander's φ): full at the base,
 *                                                         tips drawn in to the axis for a thin, pointed bud
 *   taper = 1 − c·TAPER·smoothstep(TAPER_FROM, 1, h)       radius drawn in toward the top (h = height on
 *                                                         the petal), so the bud ends in a thin point
 *   scale = 1 − c·(1 − mix(SCALE_INNER, SCALE_OUTER, rank)) closed petals are smaller, inner ones most
 *
 * Closed petals overlap tightly, so their grain is drawn lighter (WEIGHT at c = 1) and the bud
 * keeps the same soft, grainy look as the open flower.
 *
 * A particle keeps its surface coordinates (x, θ) for the whole cycle and only the surface
 * moves under it, so petals unfold continuously and nothing is ever regenerated.
 */
export const BUD = { LEAN: 0.62, CLOSE: 0.8, TIP: 2, TAPER: 0.45, TAPER_FROM: 0.4, SCALE_INNER: 0.55, SCALE_OUTER: 0.95, STAGGER: 0.42, WEIGHT: 0.6 } as const;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth01 = (v: number) => { const t = clamp01(v); return t * t * (3 - 2 * t); };

/** Openness of the petal at θ for a flower at bloom `level` (outer petals lead). */
export function petalOpenness(level: number, theta: number, theta0: number): number {
  const rank = clamp01((THETA_MAX - theta) / (THETA_MAX - theta0));
  return smooth01((level - BUD.STAGGER * (1 - rank)) / (1 - BUD.STAGGER));
}

/** CPU mirror of the shader's deformed head surface: the point (x, θ) at bloom `level`, written to out[0..2]. */
export function bloomHeadPoint(x: number, theta: number, level: number, theta0: number, out: Float64Array | Float32Array | number[]): void {
  const rank = clamp01((THETA_MAX - theta) / (THETA_MAX - theta0));
  const c = 1 - petalOpenness(level, theta, theta0);
  const lean = (1 - c * (1 - BUD.LEAN)) * (1 - c * BUD.CLOSE * Math.pow(x, BUD.TIP));
  const scale = 1 - c * (1 - (BUD.SCALE_INNER + (BUD.SCALE_OUTER - BUD.SCALE_INNER) * rank));
  rosePoint(x, theta, out, 0, lean);
  const taper = 1 - c * BUD.TAPER * smooth01((out[1] - BUD.TAPER_FROM) / (1 - BUD.TAPER_FROM));
  out[0] *= taper; out[2] *= taper;
  out[0] *= scale; out[1] = out[1] * scale + HEAD_LIFT; out[2] *= scale;
}

/** Bounds covering every bloom level (the bud is checked against the generated, open rose). */
export function bloomBounds(cloud: PointCloud): Bounds {
  const b = { ...cloud.bounds };
  const s = cloud.surface, t0 = cloud.theta0;
  if (!s || t0 === undefined) return b;
  const p = [0, 0, 0];
  for (const level of [0, 0.25, 0.5, 0.75]) {
    for (let i = 0; i < cloud.count; i += 7) {
      if (s[i * 3] < 0) continue;
      bloomHeadPoint(s[i * 3], s[i * 3 + 1], level, t0, p);
      b.radius = Math.max(b.radius, Math.hypot(p[0], p[2]));
      b.yMin = Math.min(b.yMin, p[1]);
      b.yMax = Math.max(b.yMax, p[1]);
    }
  }
  return b;
}

/**
 * Bloom level for a point in the cycle, `phase` ∈ [0,1): opens from the bud with a sine ease,
 * rests at full bloom, then folds back the same way. Velocity is zero at both turning points,
 * so the cycle repeats seamlessly.
 */
export function bloomLevel(phase: number, o: BloomOptions): number {
  const cycle = cycleLength(o);
  const hold = Math.min(Math.max(0, o.holdSeconds), cycle - 4);
  const move = (cycle - hold) / 2;
  const t = (phase - Math.floor(phase)) * cycle;
  const p = t < move ? ease(t / move) : t < move + hold ? 1 : 1 - ease((t - move - hold) / move);
  const lo = clamp01(Math.min(o.min, o.max)), hi = clamp01(Math.max(o.min, o.max));
  return lo + (hi - lo) * p;
}

const ease = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(t));
const cycleLength = (o: BloomOptions) => Math.max(8, o.cycleSeconds);

/** The running bloom cycle. Starts at the bud; `level` is 1 (fully the static rose) when blooming is off. */
export class BloomCycle {
  /** Position in the cycle, 0..1 (kept when the duration changes, so the flower never jumps). */
  phase = 0;

  constructor(public options: BloomOptions) {}

  step(dt: number): void {
    if (!this.options.enabled) return;
    this.phase = (this.phase + Math.min(dt, 0.25) / cycleLength(this.options)) % 1;
  }

  get active(): boolean { return this.options.enabled; }

  get level(): number { return this.options.enabled ? bloomLevel(this.phase, this.options) : 1; }
}

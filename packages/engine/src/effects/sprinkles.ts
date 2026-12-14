import { STRIDE, Material, type Bounds, type PointCloud } from '../geometry/pointcloud';
import { mulberry32, type Rng } from '../math/random';
import { bloomHeadPoint } from '../animation/bloom';
import { GROW } from '../animation/grow';

export interface SprinkleOptions {
  enabled: boolean;
  /** Multiplier on how many sprinkles fall (1 = default, about 45 per second). */
  amount: number;
  /** Seconds a sprinkle stays visible, on average. */
  lifetime: number;
  /** Final falling speed in model units per second (the flower head is ~2 units wide). */
  fallSpeed: number;
  /** Sprinkle size as a multiple of the flower's particle size. */
  size: number;
}

export const SPRINKLE_DEFAULTS: SprinkleOptions = { enabled: false, amount: 1, lifetime: 6, fallSpeed: 0.32, size: 4.5 };

/**
 * Drawing bounds when sprinkles are on: room around the flower for sprinkles to drift
 * outward and fall below the head before they fade (layout uses these bounds).
 */
export function sprinkleBounds(b: Bounds): Bounds {
  return { radius: b.radius * 1.35 + 0.16, yMin: b.yMin, yMax: b.yMax + TOP_ROOM };
}

/** Room above the flower for sprinkles that flick upward before they fall. */
const TOP_ROOM = 0.22;
/** Share of sprinkles that flick up and outward before falling; the rest slip straight off the rim. */
const FLICK_SHARE = 0.32;
/** Share of sprinkles that glint brighter than the rest (drawn with up to twice the weight). */
const BRIGHT_SHARE = 0.25;

const BASE_RATE = 45;           // sprinkles per second at amount = 1
const FADE_IN = 0.35;           // seconds

/**
 * Fine glints that slip off the petal rims and drift down, fading as they fall.
 *
 * Sprinkles are born at rim particles of the rotating flower, then live in the
 * viewer's space: they fall straight down instead of circling with the flower.
 * Each one eases from rest to a slow terminal speed, sways gently, and fades in,
 * then out over its life; it also fades before reaching the edge of the drawing
 * area, so none is ever cut off. Output uses the point-cloud layout, so the
 * renderer draws sprinkles with the same shader as the flower.
 */
export class Sprinkles {
  /** Particles in point-cloud layout; positions are in yaw-rotated (viewer) space. */
  readonly data: Float32Array;
  count = 0;
  private readonly sources: Uint32Array;
  private readonly cap: number;
  // per-sprinkle simulation state
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly phase: Float32Array;
  private readonly bright: Float32Array;
  private readonly easeT: Float32Array;   // seconds to settle into the slow fall
  private readonly dragT: Float32Array;   // seconds for the outward drift to die away
  private alive = 0;
  private carry = 0;
  private readonly rng: Rng;
  private readonly at = [0, 0, 0];

  constructor(private readonly cloud: PointCloud, private options: SprinkleOptions, seed = 11, capacity = 1500) {
    this.cap = capacity;
    this.data = new Float32Array(capacity * STRIDE);
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.age = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.phase = new Float32Array(capacity);
    this.bright = new Float32Array(capacity);
    this.easeT = new Float32Array(capacity);
    this.dragT = new Float32Array(capacity);
    this.rng = mulberry32(seed);
    // birthplaces: rims of the outer petals (tone is 0 at a petal's base, 1 at its edge), so
    // sprinkles fall through open space instead of inside the bloom. A growing plant also sheds
    // them from its leaf edges, so a few fall while it grows, before the flowers have opened.
    const d = cloud.data, idx: number[] = [];
    const growing = !!cloud.grow;
    const minR = cloud.bounds.radius * (growing ? 0.25 : 0.6);
    for (let i = 0; i < cloud.count; i++) {
      const o = i * STRIDE;
      const from = d[o + 7] === Material.Petal || (growing && d[o + 7] !== Material.Ornament && d[o + 7] !== Material.Seed);   // a growing plant: its foliage too
      if (from && d[o + 6] > 0.9 && Math.hypot(d[o], d[o + 2]) > minR) idx.push(i);
    }
    this.sources = Uint32Array.from(idx);
  }

  setOptions(options: SprinkleOptions): void { this.options = options; }

  /**
   * Advances the simulation by `dt` seconds while the flower is turned by `yaw`.
   * `bloom` (0 = bud … 1 = open), when the flower is blooming: sprinkles start on the moving
   * petals, and fewer fall while the flower is closed.
   * `grow` (the growth clock), while a plant is growing: sprinkles fall only from petals already grown.
   */
  step(dt: number, yaw: number, bloom?: number, grow?: number): void {
    const o = this.options;
    if (!o.enabled || !this.sources.length) { this.alive = 0; this.count = 0; return; }
    dt = Math.min(dt, 0.25);
    const { radius, yMin, yMax } = sprinkleBounds(this.cloud.bounds);
    const rng = this.rng;

    // spawn
    const emission = bloom === undefined ? 1 : 0.4 + 0.65 * Math.min(1, Math.max(0, bloom));   // 0.4× in the bud … 1.05× open
    this.carry += dt * BASE_RATE * Math.max(0, o.amount) * emission;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    while (this.carry >= 1) {
      this.carry -= 1;
      if (this.alive >= this.cap) { this.carry = 0; break; }
      // while growing, a few tries to find a birthplace that has already grown
      const g = this.cloud.grow;
      let i = this.sources[Math.floor(rng() * this.sources.length)];
      for (let tries = 0; grow !== undefined && g && g[i * 4] + GROW.FADE > grow && tries < 6; tries++) i = this.sources[Math.floor(rng() * this.sources.length)];
      if (grow !== undefined && g && g[i * 4] + GROW.FADE > grow) continue;
      const src = i * STRIDE, surf = this.cloud.surface;
      let x = this.cloud.data[src], y = this.cloud.data[src + 1], z = this.cloud.data[src + 2];
      if (bloom !== undefined && surf && this.cloud.theta0 !== undefined && surf[i * 3] >= 0) {
        bloomHeadPoint(surf[i * 3], surf[i * 3 + 1], bloom, this.cloud.theta0, this.at);
        [x, y, z] = this.at;
      }
      const k = this.alive++;
      // yaw rotation (same convention as rotationYawPitch with zero pitch)
      const wx = cy * x + sy * z, wz = -sy * x + cy * z;
      this.pos[k * 3] = wx; this.pos[k * 3 + 1] = y; this.pos[k * 3 + 2] = wz;
      // most slip off the rim with a small outward nudge; some flick up and outward first,
      // rise for about a second, then arc over and drift outward as they fall
      const r = Math.hypot(wx, wz) || 1;
      const flick = rng() < FLICK_SHARE;
      const out = flick ? 0.16 + 0.12 * rng() : 0.06 + 0.08 * rng();
      this.vel[k * 3] = (wx / r) * out; this.vel[k * 3 + 2] = (wz / r) * out;
      this.vel[k * 3 + 1] = flick ? 0.26 + 0.14 * rng() : 0.02 * rng();
      this.easeT[k] = flick ? 1.5 : 0.9;
      this.dragT[k] = flick ? 2.8 : 1.8;
      this.age[k] = 0;
      this.life[k] = o.lifetime * (0.6 + 0.8 * rng());
      this.phase[k] = rng() * Math.PI * 2;
      // most are soft; about one in four glints noticeably brighter
      this.bright[k] = rng() < BRIGHT_SHARE ? 1.5 + 0.5 * rng() : 0.6 + 0.4 * rng();
    }

    // integrate: ease toward a slow terminal fall, drag the outward drift, sway a little
    let n = 0;
    for (let k = 0; k < this.alive; k++) {
      const a = (this.age[k] += dt);
      const life = this.life[k];
      const p = k * 3;
      const drag = Math.exp(-dt / this.dragT[k]);
      this.vel[p] *= drag; this.vel[p + 2] *= drag;
      this.vel[p + 1] += (-o.fallSpeed - this.vel[p + 1]) * (1 - Math.exp(-dt / this.easeT[k]));
      const sway = 0.05 * Math.cos(a * 1.7 + this.phase[k]);
      this.pos[p] += (this.vel[p] + sway) * dt;
      this.pos[p + 1] += this.vel[p + 1] * dt;
      this.pos[p + 2] += this.vel[p + 2] * dt;
      const px = this.pos[p], py = this.pos[p + 1], pz = this.pos[p + 2];
      // fade in quickly, fade out over the second half of life, and fade before the drawing bounds
      const t = a / life;
      const lifeFade = Math.min(1, a / FADE_IN) * (t < 0.45 ? 1 : 1 - smooth((t - 0.45) / 0.55));
      const edgeFade = clamp01((radius - Math.hypot(px, pz)) / 0.12) * clamp01((py - yMin) / 0.25) * clamp01((yMax - py) / 0.1);
      const alpha = lifeFade * edgeFade * this.bright[k];
      if (t >= 1 || alpha <= 0.001 && a > FADE_IN) continue;   // dead: dropped by compaction
      // compact survivors to the front of the state arrays
      if (n !== k) this.move(k, n);
      const d = n * STRIDE;
      this.data[d] = px; this.data[d + 1] = py; this.data[d + 2] = pz;
      this.data[d + 3] = 0; this.data[d + 4] = 0.45; this.data[d + 5] = 0.9;   // faces the light: evenly lit
      this.data[d + 6] = 1;                    // rim tone
      this.data[d + 7] = Material.Petal;
      this.data[d + 8] = alpha;                // weight
      n++;
    }
    this.alive = n;
    this.count = n;
  }

  private move(from: number, to: number): void {
    for (let i = 0; i < 3; i++) { this.pos[to * 3 + i] = this.pos[from * 3 + i]; this.vel[to * 3 + i] = this.vel[from * 3 + i]; }
    this.age[to] = this.age[from]; this.life[to] = this.life[from];
    this.phase[to] = this.phase[from]; this.bright[to] = this.bright[from];
    this.easeT[to] = this.easeT[from]; this.dragT[to] = this.dragT[from];
  }
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };

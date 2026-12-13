import { mulberry32, gaussian, type Rng } from '../math/random';
import { PointCloudBuilder, Material, type PointCloud } from '../geometry/pointcloud';
import { sampleSurface, areaElement, type ParametricSurface } from '../geometry/surface';
import { leafSurface } from '../geometry/leaf';
import { tubeSurface, bezier, segment } from '../geometry/tube';
import { ROSE_DEFAULTS, type RoseOptions } from './rose';

type V3 = [number, number, number];

const PI = Math.PI, TAU = 2 * PI;
const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/** A fixed pseudo-random value in [0, 1) for an integer pair and seed. */
const hash = (i: number, j: number, seed: number) => { const h = Math.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453; return h - Math.floor(h); };

/**
 * An oriental lily (after Lilium 'Stargazer'): three open flowers and two buds on a tall stem
 * with spiralling, lance-shaped leaves. Uses the same options as the rose; rose-only ones
 * (thorns, leaf stalk) are ignored, and `bloom` sets how far the petals curl back.
 *
 * Each flower has six tepals (three outer, three slightly wider inner ones). A tepal's midline is
 * an arc that leaves the flower's centre at angle β0 from its axis and turns steadily outward to β1,
 * so the throat is a shallow trumpet and the tip curls back:
 *
 *   β(u) = β0 + (β1 − β0)·u                                 u ∈ [0,1] from base to tip
 *   C(u) = base + L/k·((cos β0 − cos β)·e_r + (sin β − sin β0)·A)       k = β1 − β0
 *   w(u) = W·(0.12·(1 − u) + sin(π·u^0.65))                 half-width: narrow claw, widest at a third, pointed tip
 *   P(u, v) = C(u) + v·w·S + (cup·v² − groove·e^(−(v/0.2)²) + ruffle)·w·N
 *
 * A is the flower's axis, e_r the tepal's outward direction, S the direction across it and
 * N the normal on its inner (upper) face. Grain is denser along the margins, in the many small
 * spots of the throat, and (with veins) along fine lengthwise veins.
 */

interface Frame { A: V3; e1: V3; e2: V3 }

function frameAround(axis: V3): Frame {
  const A = norm(axis);
  const e1 = norm(cross(A, Math.abs(A[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  return { A, e1, e2: cross(A, e1) };
}

interface TepalShape { length: number; width: number; beta0: number; beta1: number; cup: number; ruffle: number }

/** Share of each tepal's grain that goes into its spots. */
const SPOT_SHARE = 0.16;
/**
 * The lily is modelled at a convenient size, then scaled so its cluster of flowers is about as
 * wide as the rose's head (placement's size refers to that width) and the plant about as tall.
 */
const SCALE = 1.25;
/** Size of each open flower (tepals and stamens) relative to the stem and leaves. */
const BLOOM_SIZE = 1.1;
/** How far a stem particle rises into place while growing (model units). */
const RISE = 0.3;
const WIDEST = 0.65;   // w(u) is widest where u^0.65 = ½, a third of the way out

type Tepal = ParametricSurface & { width(u: number): number; length: number };

function tepalSurface(center: V3, f: Frame, azimuth: number, t: TepalShape, phase: number): Tepal {
  const ca = Math.cos(azimuth), sa = Math.sin(azimuth);
  const er: V3 = [f.e1[0] * ca + f.e2[0] * sa, f.e1[1] * ca + f.e2[1] * sa, f.e1[2] * ca + f.e2[2] * sa];
  const S: V3 = cross(f.A, er);
  const A = f.A;
  const base = add(center, er, 0.025);
  const k = t.beta1 - t.beta0, L = t.length, W = t.width;
  const cb0 = Math.cos(t.beta0), sb0 = Math.sin(t.beta0);
  const width = (u: number) => W * (0.12 * (1 - u) + Math.sin(PI * Math.pow(u, WIDEST)));
  /**
   * P(u, v) and, when pu and pv are given, its exact partial derivatives. With lift = w·g(u, v):
   *   ∂P/∂u = L·(sin β·e_r + cos β·A) + v·w′·S + (w′·g + w·∂g/∂u)·N + w·g·k·(cos β·A + sin β·e_r)
   *   ∂P/∂v = w·S + w·∂g/∂v·N
   */
  const evaluate = (u: number, v: number, p: Float64Array, pu?: Float64Array, pv?: Float64Array) => {
    const b = t.beta0 + k * u, cb = Math.cos(b), sb = Math.sin(b);
    const r = (L / k) * (cb0 - cb), h = (L / k) * (sb - sb0);
    const uu = Math.max(u, 1e-4), up = Math.pow(uu, WIDEST), a = PI * up;
    const w = W * (0.12 * (1 - u) + Math.sin(a));
    // g: cupped sides, a groove down the middle of the throat, ruffled margins on the outer half
    const v2 = v * v, gr = 0.12 * Math.exp(-v2 / 0.04);
    const st = Math.min(1, Math.max(0, (u - 0.3) / 0.4)), sm = st * st * (3 - 2 * st);
    const wave = Math.sin(u * 9 + phase);
    const g = t.cup * v2 - gr * (1 - u) + t.ruffle * v2 * v2 * wave * sm;
    const lift = w * g, side = v * w;
    for (let i = 0; i < 3; i++) p[i] = base[i] + r * er[i] + h * A[i] + side * S[i] + lift * (sb * A[i] - cb * er[i]);
    if (!pu || !pv) return;
    const dw = W * (-0.12 + Math.cos(a) * PI * WIDEST * up / uu);
    const dsm = st > 0 && st < 1 ? (6 * st * (1 - st)) / 0.4 : 0;
    const gu = gr + t.ruffle * v2 * v2 * (9 * Math.cos(u * 9 + phase) * sm + wave * dsm);
    const gv = 2 * t.cup * v + gr * (2 * v / 0.04) * (1 - u) + 4 * t.ruffle * v2 * v * wave * sm;
    const lu = dw * g + w * gu, lv = w * gv;
    for (let i = 0; i < 3; i++) {
      const N = sb * A[i] - cb * er[i], dN = k * (cb * A[i] + sb * er[i]);
      pu[i] = L * (sb * er[i] + cb * A[i]) + v * dw * S[i] + lu * N + lift * dN;
      pv[i] = w * S[i] + lv * N;
    }
  };
  return {
    u: [0, 1],
    v: [-1, 1],
    width,
    length: L,
    point(u, v, out) { evaluate(u, v, out); },
    frame(u, v, p, pu, pv) { evaluate(u, v, p, pu, pv); },
  };
}

/**
 * The dark spots of a lily's throat: jittered points on a grid laid over the tepal's real surface
 * (model units, so spots stay round however the tepal is shaped). Fixed for a seed.
 * Returns (u, v, radius) triples.
 */
function tepalSpots(t: Tepal, seed: number): number[] {
  const out: number[] = [];
  const g = 0.034, L = t.length;
  for (let i = Math.floor((0.1 * L) / g); i * g < 0.6 * L; i++) {
    for (let j = -8; j <= 8; j++) {
      if (hash(i, j, seed) > 0.55) continue;                         // not every cell has a spot
      const a = (i + hash(j, i, seed + 1)) * g, b = (j + hash(i + 9, j, seed + 2)) * g;
      const u = a / L, w = t.width(u);
      if (u < 0.1 || u > 0.6 || Math.abs(b) > w * 0.8) continue;
      // crowd the throat, thin out toward the tip and the margins
      const keep = (1 - smoothstep(0.32, 0.6, u)) * (1 - smoothstep(0.5, 0.8, Math.abs(b) / w));
      if (hash(i, j + 3, seed + 4) > keep) continue;
      out.push(u, b / w, 0.005 + 0.005 * hash(i, j + 5, seed));
    }
  }
  return out;
}

/** The point on the stem's centre line at s ∈ [0,1] (0 = the top, under the terminal bud). */
const STEM_TOP = 0.32, STEM_BOTTOM = -2.08;
function stemCenter(s: number, out: V3, curve: number): V3 {
  out[0] = 0.035 * Math.sin(s * PI * 1.1) + curve * 0.17 * Math.sin(PI * s) * Math.min(1, s * 4);
  out[1] = STEM_TOP - (STEM_TOP - STEM_BOTTOM) * s;
  out[2] = 0.03 * Math.sin(s * PI * 0.8 + 0.5) - 0.015 + curve * 0.07 * Math.sin(1.6 * PI * s);
  return out;
}
const stemAt = (y: number, curve: number): V3 => stemCenter((STEM_TOP - y) / (STEM_TOP - STEM_BOTTOM), [0, 0, 0], curve);

/** Open flowers: where the stalk leaves the stem (height), the flower's centre, and which way it faces. */
const FLOWERS: { from: number; center: V3; axis: V3; turn: number }[] = [
  { from: -0.58, center: [0.49, -0.04, 0.215], axis: [0.78, 0.5, 0.38], turn: 0.3 },
  { from: -0.36, center: [-0.45, 0.2, -0.17], axis: [-0.82, 0.48, -0.3], turn: 1.1 },
  { from: -0.82, center: [-0.13, -0.42, 0.51], axis: [-0.12, 0.22, 1], turn: 2.2 },
];
/** Buds: one at the top of the stem, one on a short stalk below it. */
const BUDS: { from: number | null; base: V3; axis: V3; length: number; radius: number }[] = [
  { from: null, base: [0, STEM_TOP, 0], axis: [0.04, 1, 0.02], length: 0.5, radius: 0.085 },
  { from: -0.06, base: [0.24, 0.3, -0.14], axis: [0.38, 1, -0.22], length: 0.38, radius: 0.068 },
];

export function createLily(options: Partial<RoseOptions> = {}): PointCloud {
  const o = { ...ROSE_DEFAULTS, ...options };
  const rng: Rng = mulberry32(o.seed);
  const builder = new PointCloudBuilder(o.particles);
  const leafSize = Math.min(2, Math.max(0.5, o.leafSize ?? 1));
  const leafLift = Math.min(0.3, Math.max(-0.3, o.leafLift ?? 0));
  const curve = Math.min(1.5, Math.max(0, o.stemCurve ?? 0));
  const open = Math.min(1, Math.max(0, o.bloom));
  const beta1 = 0.8 + 1.7 * open;              // 0.62 (default) → the tips curl just past flat

  const parts = {
    tepals: 0.66,
    stamens: 0.05,
    buds: 0.06,
    stem: o.stem ? 0.07 : 0,
    leaves: o.leaves ? 0.12 * leafSize * leafSize : 0,
  };
  const total = parts.tepals + parts.stamens + parts.buds + parts.stem + parts.leaves;
  const share = (f: number) => Math.round((o.particles * f) / total);

  /**
   * Growing (see animation/grow.ts): the part being sampled sets when a particle at u grows, and the
   * anchor it grows out of (null: it rises into place from a little below). The stem rises first,
   * leaves and flower stalks follow up it, then buds swell and each flower opens from its centre.
   */
  let grows: { at: (u: number) => number; from: V3 | null } = { at: () => 0, from: null };
  const put = (p: Float64Array, n: Float64Array, tone: number, material: Material, occlusion: number, depth: number, u: number) => {
    const j = gaussian(rng) * o.grain * depth;
    builder.push(SCALE * p[0] + n[0] * j, SCALE * p[1] + n[1] * j, SCALE * p[2] + n[2] * j, n[0], n[1], n[2], tone, material, occlusion);
    const a = grows.from ?? [p[0], Math.max(STEM_BOTTOM, p[1] - RISE), p[2]];
    builder.grow(grows.at(u) + 0.015 * rng(), SCALE * a[0], SCALE * a[1], SCALE * a[2]);
  };
  const petal = (p: Float64Array, n: Float64Array, tone: number, occlusion: number, u: number, depth = 1) => put(p, n, tone, Material.Petal, occlusion, depth, u);
  const foliage = (s: ParametricSurface, count: number, tone: (u: number, v: number) => number, density?: (u: number, v: number) => number, occlusion = 0.85) =>
    sampleSurface(s, count, rng, ({ p, n, u, v }) => put(p, n, tone(u, v), Material.Foliage, occlusion, 0.7, u), density);
  /** When the stem's growing tip passes height y. */
  const stemTime = (y: number) => 0.42 * Math.min(1, Math.max(0, (y - STEM_BOTTOM) / (STEM_TOP - STEM_BOTTOM)));

  // ---- flowers ----
  const sp = new Float64Array(3), sn = new Float64Array(3);
  const flowers = FLOWERS.map((F) => ({ ...F, frame: frameAround(F.axis) }));
  const perTepal = share(parts.tepals) / (flowers.length * 6);
  const perStamens = share(parts.stamens) / flowers.length;
  flowers.forEach((F, fi) => {
    const opens = stemTime(F.from) + 0.13;                             // after its stalk has reached out
    grows = { at: (u) => opens + 0.3 * u, from: F.center };
    for (let k = 0; k < 6; k++) {
      const inner = k % 2 === 1;
      const shape: TepalShape = {
        length: (inner ? 0.6 : 0.63) * BLOOM_SIZE * (1 + 0.04 * (hash(fi, k, o.seed) - 0.5)),
        width: (inner ? 0.19 : 0.15) * BLOOM_SIZE,
        beta0: inner ? 0.42 : 0.5,
        beta1: beta1 + (inner ? -0.08 : 0.06) + 0.1 * (hash(k, fi, o.seed) - 0.5),
        cup: inner ? 0.2 : 0.14,
        ruffle: inner ? 0.12 : 0.06,
      };
      const tepal = tepalSurface(F.center, F.frame, F.turn + (k * TAU) / 6, shape, fi * 3 + k);
      // per-tepal shade, so neighbouring tepals read apart (Petal tones)
      const shade = 1 - o.variation * 0.22 * hash(fi * 6 + k, 3, o.seed);
      const stripe = (u: number, v: number) => Math.exp(-(v * v) / 0.09) * (1 - smoothstep(0.35, 0.85, u));
      const spots = tepalSpots(tepal, o.seed + fi * 7 + k);
      const spotCount = Math.round(perTepal * SPOT_SHARE);
      sampleSurface(tepal, Math.round(perTepal) - spotCount, rng, ({ p, n, u, v }) => {
        // the throat and the central band take the petal's base color; the rest grades to the rim color
        const tone = smoothstep(0.04, 0.6, u) * (1 - 0.75 * stripe(u, v));
        petal(p, n, tone, (0.55 + 0.45 * smoothstep(0, 0.45, u)) * shade, u);
      }, (u, v) => {
        const vein = smoothstep(0.8, 1, Math.cos(PI * v * 8)) * smoothstep(0.1, 0.3, u) * (1 - smoothstep(0.75, 0.95, u));
        return 1 + o.edges * (3 * smoothstep(0.84, 1, Math.abs(v)) + 1.6 * smoothstep(0.9, 1, u)) + 0.8 * stripe(u, v) + o.veins * 2 * vein;
      });
      // spots: small, dense clusters of grain in the base color, shared out by spot area
      let area = 0;
      for (let i = 2; i < spots.length; i += 3) area += spots[i] * spots[i];
      for (let i = 0; i < spots.length; i += 3) {
        const [su, sv, sr] = [spots[i], spots[i + 1], spots[i + 2]];
        const m = Math.round((spotCount * sr * sr) / area);
        const w = tepal.width(su);
        for (let q = 0; q < m; q++) {
          const ang = rng() * TAU, d = sr * Math.sqrt(rng());
          const u = su + (d * Math.cos(ang)) / tepal.length, v = sv + (d * Math.sin(ang)) / w;
          areaElement(tepal, u, v, sn, sp);
          petal(sp, sn, 0, shade * 0.9, u, 0.6);
        }
      }
    }

    // stamens: six filaments arching out of the throat, each tipped with a swinging anther; a pistil in the middle
    const { A, e1, e2 } = F.frame;
    const filament = (az: number, len: number, spread: number): { tip: V3; dir: V3; path: (u: number, out: V3) => void } => {
      const er: V3 = [e1[0] * Math.cos(az) + e2[0] * Math.sin(az), e1[1] * Math.cos(az) + e2[1] * Math.sin(az), e1[2] * Math.cos(az) + e2[2] * Math.sin(az)];
      const p0 = add(F.center, A, 0.02);
      const p1 = add(add(p0, A, len * 0.45), er, len * spread * 0.3);
      const p2 = add(add(p0, A, len * 0.8), er, len * spread * 0.9);
      const p3 = add(add(p0, A, len * 0.95), er, len * spread * 1.05);
      return { tip: p3, dir: norm([p3[0] - p2[0], p3[1] - p2[1], p3[2] - p2[2]]), path: bezier(p0, p1, p2, p3) };
    };
    const per = perStamens / 8;
    grows = { at: (u) => opens + 0.2 + 0.1 * u, from: F.center };
    for (let k = 0; k < 6; k++) {
      const az = F.turn + (k * TAU) / 6 + 0.25;
      const fl = filament(az, (0.42 + 0.03 * Math.sin(k * 2.1 + fi)) * BLOOM_SIZE, 0.42);
      foliage(tubeSurface(fl.path, () => 0.0055), Math.round(per * 0.6), () => 0.95, undefined, 1);
      // anther: a small spindle across the filament's tip
      const across = norm(cross(fl.dir, A));
      const anther = tubeSurface(segment(add(fl.tip, across, -0.035), across, 0.07), (u) => 0.013 * Math.sqrt(Math.sin(PI * u)), 12);
      sampleSurface(anther, Math.round(per * 0.4), rng, ({ p, n }) => petal(p, n, 0, 1, 1, 0.5));
    }
    const pistil = filament(F.turn, 0.5 * BLOOM_SIZE, 0.12);
    foliage(tubeSurface(pistil.path, (u) => 0.008 + 0.004 * u), Math.round(per * 1.1), (u) => 0.6 + 0.35 * u, undefined, 1);
    const stigma = tubeSurface(segment(pistil.tip, pistil.dir, 0.035), (u, v) => 0.022 * Math.sqrt(Math.sin(PI * Math.min(1, u * 1.1 + 0.05))) * (1 + 0.25 * Math.cos(3 * v)), 12);
    foliage(stigma, Math.round(per * 0.9), () => 0.4, undefined, 1);
  });

  // ---- buds: club-shaped, three-ridged, green at the base flushing to petal color at the tip ----
  const perBud = share(parts.buds) / BUDS.length;
  for (const B of BUDS) {
    const axis = norm(B.axis);
    const starts = B.from === null ? stemTime(STEM_TOP) : stemTime(B.from) + 0.1;
    grows = { at: (u) => starts + 0.14 * u, from: B.base };
    const bud = tubeSurface(segment(B.base, axis, B.length), (u, v) => B.radius * Math.pow(Math.sin(PI * Math.pow(u, 1.35)), 0.8) * (1 + 0.07 * Math.cos(3 * v)) + 0.004, 32);
    sampleSurface(bud, Math.round(perBud), rng, ({ p, n, u, v }) => {
      const ridge = 0.5 + 0.5 * Math.cos(3 * v);
      if (rng() < smoothstep(0.3, 0.8, u)) petal(p, n, 0.15 + 0.4 * ridge * u, 0.9, u);
      else put(p, n, 0.3 + 0.5 * ridge, Material.Foliage, 0.85, 0.7, u);
    }, (_u, v) => 1 + o.edges * 0.8 * smoothstep(0.85, 1, Math.cos(3 * v)));
  }

  // ---- stem and flower stalks ----
  if (parts.stem) {
    const stalks: { path: (u: number, out: V3) => void; len: number; from: V3; starts: number }[] = [];
    for (const F of flowers) {
      const A = F.frame.A;
      const end = add(F.center, A, -0.14), from = stemAt(F.from, curve);
      const out = norm([end[0] - from[0], 0, end[2] - from[2]]);
      stalks.push({ path: bezier(from, add(add(from, [0, 0.16, 0]), out, 0.12), add(end, A, -0.2), end), len: Math.hypot(end[0] - from[0], end[1] - from[1], end[2] - from[2]), from, starts: stemTime(F.from) + 0.02 });
      // the ovary: a short green swelling where the flower meets its stalk
      const ovary = stemTime(F.from) + 0.11;
      grows = { at: (u) => ovary + 0.02 * u, from: end };
      foliage(tubeSurface(segment(end, A, 0.15), (u) => 0.02 + 0.008 * Math.sin(PI * u)), Math.round(share(parts.stem) * 0.03), () => 0.55);
    }
    for (const B of BUDS) {
      if (B.from === null) continue;
      const from = stemAt(B.from, curve), axis = norm(B.axis);
      stalks.push({ path: bezier(from, add(from, [0.04, 0.08, -0.02]), add(B.base, axis, -0.08), B.base), len: Math.hypot(B.base[0] - from[0], B.base[1] - from[1], B.base[2] - from[2]), from, starts: stemTime(B.from) + 0.02 });
    }
    const stemLen = STEM_TOP - STEM_BOTTOM;
    const stalkLen = stalks.reduce((s, x) => s + x.len, 0);
    const stemShare = share(parts.stem) * 0.91;
    const c: V3 = [0, 0, 0];
    const stem = tubeSurface((u, out) => { stemCenter(u, c, curve); out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; }, (u) => 0.019 + 0.01 * u, 64);
    // grain density per length stays the same on the stem and the stalks
    grows = { at: (u) => stemTime(STEM_TOP - (STEM_TOP - STEM_BOTTOM) * u), from: null };
    foliage(stem, Math.round((stemShare * stemLen * 1.3) / (stemLen * 1.3 + stalkLen)), (u) => 0.2 + 0.35 * u);
    for (const s of stalks) {
      grows = { at: (u) => s.starts + 0.09 * u, from: s.from };
      foliage(tubeSurface(s.path, () => 0.012), Math.round((stemShare * s.len) / (stemLen * 1.3 + stalkLen)), () => 0.35);
    }
  }

  // ---- leaves: lance-shaped, spiralling up the stem, arching out and down ----
  if (parts.leaves) {
    const count = 11;
    const per = share(parts.leaves) / count;
    const c: V3 = [0, 0, 0];
    for (let k = 0; k < count; k++) {
      const t = k / (count - 1);                                       // 0 = lowest leaf
      const y = -1.85 + 1.2 * t + leafLift * 2.2;
      stemCenter((STEM_TOP - y) / (STEM_TOP - STEM_BOTTOM), c, curve);
      const a = k * 2.4 + 0.6;                                         // golden-angle spiral
      const up = 0.55 + 0.25 * t;
      const leaf = leafSurface({
        base: [c[0], c[1], c[2]],
        direction: [Math.sin(a), up, Math.cos(a)],
        length: (0.62 - 0.22 * t) * leafSize * (1 + 0.08 * (hash(k, 1, o.seed) - 0.5)),
        width: (0.065 - 0.012 * t) * leafSize,
        droop: 0.55 - 0.2 * t,
        fold: 0.28,
        serration: 0,
      });
      const unfurls = stemTime(y) + 0.04;
      grows = { at: (u) => unfurls + 0.14 * u, from: [c[0], c[1], c[2]] };
      foliage(leaf, Math.round(per), (_u, v) => 0.2 + 0.8 * Math.abs(v), (_u, v) => 1 + o.edges * (2 * (1 - smoothstep(0, 0.08, Math.abs(v))) + 1.4 * smoothstep(0.8, 1, Math.abs(v))));
    }
  }

  // fill any shortfall from rounding with tepal particles of the first flower
  if (!builder.full) {
    const F = flowers[0];
    grows = { at: (u) => stemTime(F.from) + 0.13 + 0.3 * u, from: F.center };
    const tepal = tepalSurface(F.center, F.frame, F.turn, { length: 0.63 * BLOOM_SIZE, width: 0.15 * BLOOM_SIZE, beta0: 0.5, beta1, cup: 0.14, ruffle: 0.06 }, 0);
    sampleSurface(tepal, builder.capacity - builder.count, rng, ({ p, n, u }) => petal(p, n, smoothstep(0.04, 0.6, u), 0.8, u));
  }
  // growth times run 0..1: the last particle arrives as the clock reaches 1
  const cloud = builder.build();
  const g = cloud.grow!;
  let last = 0;
  for (let i = 0; i < g.length; i += 4) last = Math.max(last, g[i]);
  for (let i = 0; i < g.length; i += 4) g[i] /= last || 1;
  return cloud;
}

/** @internal one tepal, for tests of its derivatives */
export const _tepalForTest = () => tepalSurface([0, 0, 0], frameAround([0.3, 0.8, 0.5]), 0.7, { length: 0.62, width: 0.17, beta0: 0.45, beta1: 1.85, cup: 0.18, ruffle: 0.1 }, 1.3);

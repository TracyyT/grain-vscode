import { mulberry32, gaussian, type Rng } from '../math/random';
import { PointCloudBuilder, Material, normalizeGrowth, type PointCloud } from '../geometry/pointcloud';
import { sampleSurface, type ParametricSurface } from '../geometry/surface';
import { leafSurface } from '../geometry/leaf';
import { tubeSurface, bezier } from '../geometry/tube';
import { ROSE_DEFAULTS, type RoseOptions } from './rose';

type V3 = [number, number, number];

const PI = Math.PI, TAU = 2 * PI;
const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * A dandelion clock (Taraxacum): a globe of seeds on a tall hollow stem, a small young globe on a
 * shorter stem beside it, and a rosette of toothed leaves on the ground. Uses the same options
 * as the rose; rose-only ones (thorns, leaf stalk, veins) are ignored, and `bloom` sets how wide
 * each seed's parachute opens.
 *
 * Each seed sits on the receptacle at the head's centre and points out along a direction d
 * (spread evenly over the sphere, except underneath where the stem joins it):
 *
 *   achene    r ∈ [R0, R1]           a small dark spindle
 *   beak      r ∈ [R1, R2]           a long thin stalk
 *   pappus    at T = H + R2·d        an umbrella of fine bristles, each leaving T at angle φ to d
 *             and curling slightly back toward d:
 *               b(s) = T + LB·s·(cos(φ − κs)·d + sin(φ − κs)·(cos ψ·e1 + sin ψ·e2))
 *
 * The bristle tips of neighbouring seeds overlap into the soft outer shell of the globe. A patch
 * of seeds has already blown away, so the globe reads as it turns.
 */

/** Centre of the seed head; the rose's head is about as wide and sits about as high. */
const HEAD: V3 = [0, 0.02, 0];
const R0 = 0.07, R1 = 0.2, R2 = 0.66;   // receptacle, achene tip, beak tip (distance from HEAD)
const LB = 0.32;                        // bristle length
const GROUND = -2.6;
/** How far a stem particle rises into place while growing. */
const RISE = 0.3;
/** Seeds on a full sphere, before the gap under the head and the blown-away patch are removed. */
const SEEDS = 230;
/** The small globe on the second stem: its size relative to the main one, and its seeds. */
const SMALL = 0.32, SMALL_SEEDS = 110;
const BRISTLES = 24;

/** A fixed pseudo-random value in [0, 1) for an integer pair and seed. */
const hash = (i: number, j: number, seed: number) => { const h = Math.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453; return h - Math.floor(h); };

/**
 * Seed directions: a Fibonacci sphere of `count` points with a little jitter, less the gap where
 * the stem comes in (along `down`) and, if `patch`, a blown-away patch.
 */
function seedDirections(seed: number, count: number, down: V3, patch: boolean): V3[] {
  const gone: V3 = norm([Math.cos(seed * 1.7), 0.35, Math.sin(seed * 1.7)]);
  const out: V3[] = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count, r = Math.sqrt(1 - y * y), a = i * 2.399963 + seed;
    const d = norm([r * Math.cos(a) + 0.08 * (hash(i, 1, seed) - 0.5), y + 0.08 * (hash(i, 2, seed) - 0.5), r * Math.sin(a) + 0.08 * (hash(i, 3, seed) - 0.5)]);
    if (dot(d, down) > 0.72) continue;                                  // where the stem meets the head
    const blown = patch ? smoothstep(0.72, 0.86, dot(d, gone)) : 0;     // most of a patch has blown away
    if (hash(i, 4, seed) < 0.06 + 0.85 * blown) continue;               // and a few seeds elsewhere
    out.push(d);
  }
  return out;
}

/**
 * A dandelion leaf: lance-shaped, widest toward the tip, its sides cut into backward-pointing
 * lobes (runcinate) that alternate between the two sides, and a broad end lobe.
 * u ∈ [0,1] from base to tip, v ∈ [-1,1] across.
 */
function dandelionLeaf(base: V3, direction: V3, length: number, width: number, droop: number, lobes: number, phase: number): ParametricSurface {
  const D = norm(direction), G: V3 = [0, -1, 0];
  const S = norm(cross(D, G)), N = norm(cross(S, D));
  return {
    u: [0, 1],
    v: [-1, 1],
    point(u, v, out) {
      const c: V3 = [0, 0, 0];
      for (let k = 0; k < 3; k++) c[k] = base[k] + length * (u * D[k] + droop * u * u * G[k]);
      const env = Math.pow(Math.sin(PI * Math.pow(u, 0.75)), 0.7) * (0.4 + 0.6 * u);
      const f = (u * lobes + phase + (v < 0 ? 0.5 : 0)) % 1;
      const tooth = 0.35 + 0.65 * Math.pow(1 - f, 1.6);                 // a steep rise, then a long slope toward the tip
      const w = width * env * (tooth + (1 - tooth) * smoothstep(0.72, 0.86, u)) + 0.003;
      const side = v * w, lift = 0.22 * Math.abs(v) * w;
      for (let k = 0; k < 3; k++) out[k] = c[k] + S[k] * side + N[k] * lift;
    },
  };
}

export function createDandelion(options: Partial<RoseOptions> = {}): PointCloud {
  const o = { ...ROSE_DEFAULTS, ...options };
  const rng: Rng = mulberry32(o.seed);
  const builder = new PointCloudBuilder(o.particles);
  const leafSize = Math.min(2, Math.max(0.5, o.leafSize ?? 1));
  const leafLift = Math.min(0.3, Math.max(-0.3, o.leafLift ?? 0));
  const curve = Math.min(1.5, Math.max(0, o.stemCurve ?? 0));
  const phi = 0.75 + 0.55 * Math.min(1, Math.max(0, o.bloom));       // parachute half-angle: 1.09 rad (62°) by default

  const parts = {
    pappus: 0.6,
    beaks: 0.11,
    achenes: 0.05,
    bracts: o.stem ? 0.03 : 0,
    stem: o.stem ? 0.07 : 0,
    small: o.stem ? 0.075 : 0,
    leaves: o.leaves ? 0.12 * leafSize * leafSize : 0,
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const share = (f: number) => Math.round((o.particles * f) / total);

  /**
   * Growing (see animation/grow.ts): the leaves unfurl from the ground, the stems rise, the seeds
   * push out from the heart of the head and then each one's parachute opens.
   */
  let grows: { at: (u: number) => number; from: V3 | null } = { at: () => 0, from: null };
  const put = (p: ArrayLike<number>, n: ArrayLike<number>, tone: number, material: Material, occlusion: number, depth: number, u: number) => {
    const j = gaussian(rng) * o.grain * depth;
    builder.push(p[0] + n[0] * j, p[1] + n[1] * j, p[2] + n[2] * j, n[0], n[1], n[2], tone, material, occlusion);
    const a = grows.from ?? [p[0], Math.max(GROUND, p[1] - RISE), p[2]];
    builder.grow(grows.at(u) + 0.015 * rng(), a[0], a[1], a[2]);
  };
  const foliage = (s: ParametricSurface, count: number, tone: (u: number, v: number) => number, density?: (u: number, v: number) => number, occlusion = 0.85) =>
    sampleSurface(s, count, rng, ({ p, n, u, v }) => put(p, n, tone(u, v), Material.Foliage, occlusion, 0.7, u), density);

  // ---- seed heads ----
  const p: V3 = [0, 0, 0], nrm: V3 = [0, 0, 0];
  const tipBias = 1 / (2.2 + 1.5 * o.edges);                           // more grain toward the bristle tips (the globe's rim)
  /**
   * A seed head (see above) around `H`, `size` times the main one, from `count` particles shared
   * between achenes, beaks and bristles. Its seeds push out from `start` (growth time).
   */
  const seedHead = (H: V3, size: number, dirs: V3[], count: number, start: number, key: number) => {
    const n = dirs.length, whole = 0.6 + 0.11 + 0.05;
    const perSeed = { pappus: (count * 0.6) / whole / n, beak: (count * 0.11) / whole / n, achene: (count * 0.05) / whole / n };
    /** Lit like a sphere around the head, so the globe has a lit side and a shaded side. */
    const radial = (q: V3) => { const r = norm([q[0] - H[0], q[1] - H[1], q[2] - H[2]]); nrm[0] = r[0]; nrm[1] = r[1]; nrm[2] = r[2]; return nrm; };
    dirs.forEach((d, si) => {
      const e1 = norm(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), e2 = cross(d, e1);
      const shade = 1 - o.variation * 0.22 * hash(si, 7, o.seed + key);
      const lag = 0.06 * hash(si, 8, o.seed + key);                    // seeds push out and open a little apart
      const len = size * (1 + 0.06 * (hash(si, 9, o.seed + key) - 0.5));

      // achene: a small dark spindle on the receptacle
      grows = { at: (u) => start + 0.04 * u + lag * 0.3, from: H };
      for (let q = 0; q < perSeed.achene; q++) {
        const s = rng(), r = size * (R0 + (R1 - R0) * s), w = size * 0.012 * Math.sin(PI * s) * Math.sqrt(rng()), a = rng() * TAU;
        for (let k = 0; k < 3; k++) p[k] = H[k] + d[k] * r + (e1[k] * Math.cos(a) + e2[k] * Math.sin(a)) * w;
        put(p, radial(p), 0.05, Material.Petal, 0.55 * shade, 0.4, s);
      }
      // beak: a fine stalk straight out
      const R2s = R2 * len, R1s = R1 * size;
      grows = { at: (u) => start + 0.03 + 0.16 * u + lag, from: H };
      for (let q = 0; q < perSeed.beak; q++) {
        const s = rng(), r = R1s + (R2s - R1s) * s;
        for (let k = 0; k < 3; k++) p[k] = H[k] + d[k] * r;
        put(p, radial(p), 0.35 + 0.3 * s, Material.Petal, (0.6 + 0.3 * s) * shade, 0.3, s);
      }
      // pappus: bristles fanning out from the beak's tip, curling back a little toward d
      const T = add(H, d, R2s);
      grows = { at: (u) => start + 0.21 + 0.24 * u + lag, from: T };
      const turn = hash(si, 10, o.seed + key) * TAU;
      for (let q = 0; q < perSeed.pappus; q++) {
        const b = Math.floor(rng() * BRISTLES);
        const psi = turn + (b * TAU) / BRISTLES + 0.04 * (hash(si, b, o.seed + 3) - 0.5);
        const lb = LB * len * (0.9 + 0.2 * hash(b, si, o.seed + 5));
        const s = Math.pow(rng(), tipBias), ang = phi - 0.35 * s * s;
        const ca = Math.cos(ang), sa = Math.sin(ang), cp = Math.cos(psi), sp = Math.sin(psi);
        for (let k = 0; k < 3; k++) p[k] = T[k] + lb * s * (ca * d[k] + sa * (cp * e1[k] + sp * e2[k]));
        put(p, radial(p), 0.55 + 0.45 * smoothstep(0.35, 0.95, s), Material.Petal, (0.8 + 0.2 * s) * shade, 0.25, s);
      }
    });
  };
  /** Bracts: narrow, curled right back down the stem under a seed head at `top`, its stem along `axis`. */
  const bracts = (top: V3, axis: V3, size: number, count: number, start: number) => {
    const e1 = norm(cross(axis, [1, 0, 0])), e2 = cross(axis, e1);
    grows = { at: (u) => start + 0.05 * u, from: top };
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * TAU + 0.3 * hash(k, 11, o.seed);
      const out: V3 = [e1[0] * Math.cos(a) + e2[0] * Math.sin(a), e1[1] * Math.cos(a) + e2[1] * Math.sin(a), e1[2] * Math.cos(a) + e2[2] * Math.sin(a)];
      const bract = leafSurface({ base: add(top, out, 0.035 * size), direction: add(out, axis, -0.28), length: (0.13 + 0.04 * hash(k, 12, o.seed)) * size, width: 0.014 * Math.sqrt(size), droop: 1.2, fold: 0.2, serration: 0 });
      foliage(bract, Math.round(count / 14), (u) => 0.3 + 0.5 * u);
    }
  };

  const dirs = seedDirections(o.seed, SEEDS, [0, -1, 0], true);
  seedHead(HEAD, 1, dirs, share(parts.pappus + parts.beaks + parts.achenes), 0.47, 0);

  // ---- stems: the tall one carrying the seed head, and a shorter one with a small young globe ----
  const top: V3 = [HEAD[0], HEAD[1] - R0 - 0.02, HEAD[2]];
  const foot: V3 = [0.04, GROUND, -0.02];
  const mainPath = bezier(foot, [0.02 + 0.3 * curve, -1.6, 0.04], [-0.05 - 0.1 * curve, -0.7, 0.02 + 0.06 * curve], top);
  const budTop: V3 = [0.6 + 0.1 * curve, -1.92, 0.3], budAxis = norm([0.5, 1, 0.24]);
  const budPath = bezier([0.08, GROUND, 0.04], [0.12, -2.0, 0.08], add(budTop, budAxis, -0.5), budTop);
  /** When the main stem's growing tip passes height y. */
  const stemTime = (y: number) => 0.12 + 0.33 * Math.min(1, Math.max(0, (y - GROUND) / (top[1] - GROUND)));
  if (parts.stem) {
    const mainLen = top[1] - GROUND, budLen = budTop[1] - GROUND;
    const stemShare = share(parts.stem);
    grows = { at: (u) => stemTime(GROUND + mainLen * u), from: null };
    foliage(tubeSurface(mainPath, (u) => 0.028 - 0.006 * u, 64), Math.round((stemShare * mainLen) / (mainLen + budLen)), (u) => 0.2 + 0.35 * u, (u, v) => 1 + 0.4 * o.edges * smoothstep(0.7, 1, Math.cos(8 * v)) * (1 - u));
    grows = { at: (u) => 0.16 + 0.22 * u, from: null };
    foliage(tubeSurface(budPath, (u) => 0.024 - 0.006 * u, 48), Math.round((stemShare * budLen) / (mainLen + budLen)), (u) => 0.2 + 0.3 * u);

    bracts(top, [0, 1, 0], 1, share(parts.bracts) * 0.75, 0.44);

    // the small globe at the top of the second stem
    const smallHead = add(budTop, budAxis, (R0 + 0.02) * SMALL);
    const neg: V3 = [-budAxis[0], -budAxis[1], -budAxis[2]];
    seedHead(smallHead, SMALL, seedDirections(o.seed + 11, SMALL_SEEDS, neg, false), share(parts.small), 0.38, 17);
    bracts(budTop, budAxis, SMALL * 1.6, share(parts.bracts) * 0.25, 0.36);
  }

  // ---- leaves: a rosette on the ground, arching up and out ----
  if (parts.leaves) {
    const count = 9;
    const per = share(parts.leaves) / count;
    for (let k = 0; k < count; k++) {
      const t = k / (count - 1);
      const a = k * 2.4 + 0.9;
      const up = 0.28 + 0.3 * hash(k, 13, o.seed) + leafLift;
      const base: V3 = [0.04 + 0.03 * Math.sin(a), GROUND + 0.02, -0.02 + 0.03 * Math.cos(a)];
      const leaf = dandelionLeaf(base, [Math.sin(a), up, Math.cos(a)], (0.95 - 0.3 * t) * leafSize * (1 + 0.1 * (hash(k, 14, o.seed) - 0.5)), (0.17 - 0.03 * t) * leafSize, 0.45, 4 + (k % 2), hash(k, 15, o.seed));
      const unfurls = 0.015 * k;
      grows = { at: (u) => unfurls + 0.18 * u, from: base };
      foliage(leaf, Math.round(per), (_u, v) => 0.2 + 0.8 * Math.abs(v), (_u, v) => 1 + o.edges * (2 * (1 - smoothstep(0, 0.08, Math.abs(v))) + 1.4 * smoothstep(0.8, 1, Math.abs(v))));
    }
  }

  // fill any shortfall from rounding with bristle tips around the globe
  grows = { at: () => 0.92, from: HEAD };
  while (!builder.full) {
    const d = dirs[Math.floor(rng() * dirs.length)];
    for (let k = 0; k < 3; k++) p[k] = HEAD[k] + d[k] * (R2 + LB * 0.5) + 0.05 * gaussian(rng);
    put(p, norm([p[0] - HEAD[0], p[1] - HEAD[1], p[2] - HEAD[2]]), 1, Material.Petal, 0.9, 0.2, 1);
  }
  return normalizeGrowth(builder.build());
}

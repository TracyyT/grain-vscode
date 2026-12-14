import { mulberry32, gaussian, type Rng } from '../math/random';
import { PointCloudBuilder, Material, normalizeGrowth, type PointCloud } from '../geometry/pointcloud';
import { sampleSurface, type ParametricSurface } from '../geometry/surface';
import { leafSurface } from '../geometry/leaf';
import { tubeSurface, bezier } from '../geometry/tube';
import { ROSE_DEFAULTS, type RoseOptions } from './rose';

type V3 = [number, number, number];

const PI = Math.PI, TAU = 2 * PI;
const GOLDEN = PI * (3 - Math.sqrt(5));
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const smoothstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/** A fixed pseudo-random value in [0, 1) for an integer pair and seed. */
const hash = (i: number, j: number, seed: number) => { const h = Math.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453; return h - Math.floor(h); };

/**
 * A sunflower (Helianthus annuus): a large head tilted up on a tall stem, a smaller one on a side
 * stem facing the other way (so a flower is in view through the whole turn), and broad
 * heart-shaped leaves. Uses the same options as the rose; `thorns` and `bloom` are ignored.
 *
 * A head faces along its axis A. Around it:
 *
 *   disc     floret i of N sits at radius R·√((i + ½)/N) and angle i·137.5°, the packing that
 *            gives a real sunflower its two sets of crossing spirals, on a low dome with a dimple
 *   rays     two rings of long pointed petals, each arching out from the disc's rim:
 *              C(u) = base + L·∫(cos β·e_r + sin β·A) du,   β from β0 (raised) to β1 (bent back)
 *   behind   a shallow green bowl and a ring of pointed bracts
 *
 * The disc uses Material.Seed (the palette's seed brown), with golden florets around its rim.
 */

const GROUND = -2.6;
/** How far a stem particle rises into place while growing. */
const RISE = 0.3;
/** Disc radius and ray length of the large head. */
const DISC = 0.37, RAY = 0.56;
const FLORETS = 460;

interface Head { center: V3; axis: V3; size: number; florets: number; rays: number; start: number }
const MAIN: Head = { center: [0, 0.02, 0.06], axis: norm([0, 1, 1]), size: 1, florets: FLORETS, rays: 21, start: 0.5 };
const SMALL: Head = { center: [-0.5, -0.98, -0.42], axis: norm([-0.62, 0.8, -0.68]), size: 0.46, florets: 170, rays: 16, start: 0.44 };

/** A ray petal: u ∈ [0,1] from the disc's rim to the tip, v ∈ [-1,1] across. */
function raySurface(base: V3, er: V3, A: V3, length: number, width: number, b0: number, b1: number, twist: number): ParametricSurface {
  const S = cross(A, er), k = b1 - b0 || 1e-6;
  const s0 = Math.sin(b0), c0 = Math.cos(b0);
  return {
    u: [0, 1],
    v: [-1, 1],
    point(u, v, out) {
      const b = b0 + k * u, sb = Math.sin(b), cb = Math.cos(b);
      const r = (length * (sb - s0)) / k, h = (length * (c0 - cb)) / k;
      const w = width * (0.3 * (1 - u) * (1 - u) + Math.pow(Math.sin(PI * Math.pow(u, 0.8)), 0.75)) + 0.002;
      const side = v * w, lift = w * (0.35 * v * v + twist * v * u);       // gently channelled, and twisted a little
      for (let i = 0; i < 3; i++) out[i] = base[i] + r * er[i] + h * A[i] + side * S[i] + lift * (cb * A[i] - sb * er[i]);
    },
  };
}

/** A broad heart-shaped leaf: u ∈ [0,1] from the stalk to the tip, v ∈ [-1,1] across. */
function heartLeaf(base: V3, direction: V3, length: number, width: number, droop: number): ParametricSurface {
  const D = norm(direction), G: V3 = [0, -1, 0];
  const S = norm(cross(D, G)), N = norm(cross(S, D));
  return {
    u: [0, 1],
    v: [-1, 1],
    point(u, v, out) {
      const av = Math.abs(v);
      const w = width * Math.pow(Math.sin(PI * Math.pow(0.05 + 0.95 * u, 0.6)), 0.85) * (1 + 0.04 * Math.abs(Math.sin(u * PI * 8))) + 0.003;
      const along = u - 0.2 * av * av * Math.pow(1 - u, 4);                // the two lobes behind the stalk
      const lift = w * (0.22 * av + 0.05 * Math.sin(u * 11 + 2 * v) * av);
      for (let k = 0; k < 3; k++) out[k] = base[k] + length * (along * D[k] + droop * u * u * G[k]) + S[k] * v * w + N[k] * lift;
    },
  };
}

export function createSunflower(options: Partial<RoseOptions> = {}): PointCloud {
  const o = { ...ROSE_DEFAULTS, ...options };
  const rng: Rng = mulberry32(o.seed);
  const builder = new PointCloudBuilder(o.particles);
  const leafSize = clamp(o.leafSize ?? 1, 0.5, 2);
  const leafLift = clamp(o.leafLift ?? 0, -0.3, 0.3);
  const curve = clamp(o.stemCurve ?? 0, 0, 1.5);

  const parts = {
    rays: 0.43,
    disc: 0.18,
    small: o.stem ? 0.13 : 0,
    behind: o.stem ? 0.05 : 0,
    stem: o.stem ? 0.075 : 0,
    leaves: o.leaves ? 0.15 * leafSize * leafSize : 0,
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const share = (f: number) => Math.round((o.particles * f) / total);

  /**
   * Growing (see animation/grow.ts): the stem rises, each leaf unfolds as the tip passes it, then
   * the disc fills from its heart and the petals unfurl from its rim.
   */
  let grows: { at: (u: number) => number; from: V3 | null } = { at: () => 0, from: null };
  const put = (p: ArrayLike<number>, n: ArrayLike<number>, tone: number, material: Material, weight: number, depth: number, u: number) => {
    const j = gaussian(rng) * o.grain * depth;
    builder.push(p[0] + n[0] * j, p[1] + n[1] * j, p[2] + n[2] * j, n[0], n[1], n[2], tone, material, weight);
    const a = grows.from ?? [p[0], Math.max(GROUND, p[1] - RISE), p[2]];
    builder.grow(grows.at(u) + 0.015 * rng(), a[0], a[1], a[2]);
  };
  const foliage = (s: ParametricSurface, count: number, tone: (u: number, v: number) => number, density?: (u: number, v: number) => number, weight: number | ((u: number) => number) = 0.85) =>
    sampleSurface(s, Math.round(count), rng, ({ p, n, u, v }) => put(p, n, tone(u, v), Material.Foliage, typeof weight === 'number' ? weight : weight(u), 0.7, u), density);

  // ---- heads ----
  const p: V3 = [0, 0, 0];
  const frameOf = (A: V3) => { const e1 = norm(cross([0, 1, 0], A)); return { e1, e2: cross(A, e1) }; };
  const around = (f: { e1: V3; e2: V3 }, a: number): V3 => [0, 1, 2].map((k) => f.e1[k] * Math.cos(a) + f.e2[k] * Math.sin(a)) as V3;

  const drawHead = (H: Head, rayCount: number, discCount: number, key: number) => {
    const A = H.axis, f = frameOf(A), R = DISC * H.size;

    // rays: an inner ring lying over an outer one, offset by half a petal
    const perRay = rayCount / (2 * H.rays);
    for (let ring = 0; ring < 2; ring++) {
      for (let k = 0; k < H.rays; k++) {
        const id = ring * 100 + k, h = (j: number) => hash(id, j, o.seed + key);
        const er = around(f, ((k + 0.5 * ring + 0.3 * (h(1) - 0.5)) * TAU) / H.rays);
        const length = RAY * H.size * (0.9 + 0.2 * h(2)) * (ring ? 1.04 : 0.94);
        const b0 = (ring ? 0.2 : 0.5) + 0.15 * h(3), b1 = (ring ? -0.4 : -0.1) - 0.35 * h(4);
        const base = add(add(H.center, er, R * 0.94), A, -0.02 * H.size * (1 + ring));
        const ray = raySurface(base, er, A, length, 0.072 * H.size * (0.9 + 0.2 * h(5)), b0, b1, 0.5 * (h(6) - 0.5));
        const shade = (ring ? 0.72 : 1) * (1 - o.variation * 0.3 * h(7));
        const lag = 0.05 * h(8) + 0.03 * (1 - ring);
        grows = { at: (u) => H.start + 0.17 + 0.22 * u + lag, from: base };
        sampleSurface(ray, Math.round(perRay), rng, ({ p: q, n, u, v }) =>
          put(q, n, clamp(0.08 + 0.9 * smoothstep(0, 0.85, u) + 0.12 * Math.abs(v) - o.variation * 0.12 * h(9), 0, 1), Material.Petal, 1.45 * shade * (0.7 + 0.3 * smoothstep(0, 0.3, u)), 0.6, u),
        // fine veins run the length of each petal, and its edges catch the light
        (u, v) => 1 + o.edges * 1.8 * smoothstep(0.78, 1, Math.abs(v)) + o.veins * 1.3 * Math.pow(0.5 + 0.5 * Math.cos(v * PI * 5), 6) * (1 - smoothstep(0.75, 1, u)));
      }
    }

    // disc: florets in golden-angle spirals on a low dome with a dimple in the middle
    const dome = (x: number) => H.size * (0.1 * (1 - x * x) - 0.05 * Math.exp(-(x * x) / 0.07));
    const spacing = R / Math.sqrt(H.florets);
    grows = { at: (u) => H.start + 0.02 + 0.12 * u, from: add(H.center, A, -0.02) };
    for (let q = 0; q < discCount; q++) {
      if (q % 6 === 0) {                                                     // the dark bed the florets stand in
        const x = Math.sqrt(rng()), er = around(f, rng() * TAU), y = dome(x) - 0.2 * spacing;
        for (let k = 0; k < 3; k++) p[k] = H.center[k] + er[k] * x * R + A[k] * y;
        put(p, A, 0, Material.Seed, 1.2, 0.2, x);
        continue;
      }
      const i = Math.floor(rng() * H.florets);
      const x = Math.sqrt((i + 0.5) / H.florets), er = around(f, i * GOLDEN + key);
      // a floret is a small ring-edged dot, standing up a little; the gaps between stay dark
      const a = rng() * TAU, d = spacing * 0.62 * Math.pow(rng(), 0.45), to = around(f, a);
      const up = spacing * (0.9 - 1.4 * (d / spacing) ** 2) * (0.6 + 0.8 * x);
      const y = dome(x) + up;
      for (let k = 0; k < 3; k++) p[k] = H.center[k] + er[k] * x * R + to[k] * d + A[k] * y;
      const n = norm([0, 1, 2].map((k) => A[k] + er[k] * 0.55 * x + to[k] * 0.5) as V3);
      const gold = smoothstep(0.74, 0.92, x + 0.1 * (hash(i, 20, o.seed + key) - 0.5));
      if (rng() < 0.75 * gold) put(p, n, 0.1 + 0.4 * rng(), Material.Petal, 1.6, 0.2, x);              // open florets, dusted with pollen
      else put(p, n, clamp(0.85 - 1.5 * smoothstep(0.1, 0.62, x) * 0.5 + 0.2 * (rng() - 0.5), 0, 1), Material.Seed, 2.2, 0.2, x);   // paler at the heart
    }
  };
  /** The green back of a head: a shallow bowl joining the stem, and pointed bracts around it. */
  const drawBack = (H: Head, count: number, key: number) => {
    const A = H.axis, f = frameOf(A), R = DISC * H.size;
    grows = { at: (u) => H.start - 0.03 + 0.04 * u, from: add(H.center, A, -0.14 * H.size) };
    const bowl: ParametricSurface = {
      u: [0, 1], v: [0, TAU],
      point(u, v, out) { const e = around(f, v); for (let k = 0; k < 3; k++) out[k] = H.center[k] + e[k] * R * (0.1 + 0.9 * u) - A[k] * H.size * (0.03 + 0.12 * (1 - u * u)); },
    };
    foliage(bowl, count * 0.4, (u) => 0.2 + 0.4 * u, undefined, 0.45);
    const bracts = 18;
    for (let k = 0; k < bracts; k++) {
      const er = around(f, ((k + 0.4 * hash(k, 30, o.seed + key)) * TAU) / bracts);
      const base = add(add(H.center, er, R * 0.88), A, -0.05 * H.size);
      grows = { at: (u) => H.start + 0.06 + 0.1 * u, from: H.center };
      foliage(leafSurface({ base, direction: add(er, A, -0.25), length: (0.26 + 0.08 * hash(k, 31, o.seed + key)) * H.size, width: 0.055 * H.size, droop: 0.05, fold: 0.25, serration: 0 }),
        (count * 0.6) / bracts, (u, v) => 0.25 + 0.5 * u + 0.2 * Math.abs(v), (_u, v) => 1 + o.edges * 1.5 * smoothstep(0.75, 1, Math.abs(v)));
    }
  };

  const rayPart = parts.rays / (parts.rays + parts.disc);
  drawHead(MAIN, share(parts.rays), share(parts.disc), 0);
  if (parts.stem) {
    drawHead(SMALL, share(parts.small) * rayPart, share(parts.small) * (1 - rayPart), 17);
    drawBack(MAIN, share(parts.behind) * 0.78, 0);
    drawBack(SMALL, share(parts.behind) * 0.22, 17);
  }

  // ---- stems: a thick one bending up into the large head, and a side stem for the small one ----
  const top = add(MAIN.center, MAIN.axis, -0.14);
  const mainPath = bezier([0.03, GROUND, -0.04], [0.05 + 0.25 * curve, -1.7, -0.08], [-0.04 - 0.12 * curve, -0.75, -0.6], top);
  const at = (u: number): V3 => { const q: V3 = [0, 0, 0]; mainPath(u, q); return q; };
  const stemTime = (u: number) => 0.02 + 0.45 * u;
  const FORK = 0.34;
  const sideTop = add(SMALL.center, SMALL.axis, -0.14 * SMALL.size);
  const sidePath = bezier(at(FORK), add(at(FORK), [-0.12, 0.25, -0.08]), add(sideTop, SMALL.axis, -0.3), sideTop);
  if (parts.stem) {
    const n = share(parts.stem);
    grows = { at: stemTime, from: null };
    foliage(tubeSurface(mainPath, (u) => 0.046 - 0.012 * u + 0.02 * smoothstep(0.9, 1, u), 64), n * 0.78, (u) => 0.15 + 0.4 * u, (_u, v) => 1 + 0.5 * o.edges * smoothstep(0.6, 1, Math.cos(7 * v)),
      (u) => 0.85 - 0.65 * smoothstep(0.8, 0.95, u));                   // the neck is faint, so it doesn't show through the disc
    grows = { at: (u) => stemTime(FORK) + 0.2 * u, from: null };
    foliage(tubeSurface(sidePath, (u) => 0.027 - 0.006 * u, 40), n * 0.22, (u) => 0.25 + 0.35 * u, undefined, (u) => 0.85 - 0.6 * smoothstep(0.75, 0.95, u));
  }

  // ---- leaves: large hearts on stalks, spiralling up the stem, smaller toward the top ----
  if (parts.leaves) {
    const LEAVES = [0.14, 0.25, 0.37, 0.5, 0.63], size = (i: number) => (1 - 0.11 * i) * leafSize;
    const area = LEAVES.reduce((a, _s, i) => a + size(i) ** 2, 0);
    LEAVES.forEach((s, i) => {
      const a = 0.75 + i * GOLDEN, from = at(s), L = size(i), count = (share(parts.leaves) * L * L) / area;
      const out: V3 = [Math.sin(a), 0, Math.cos(a)];
      const reach = (0.14 + 0.1 * clamp(o.leafStalk ?? 1, 0, 2)) * L, rise = 0.16 + leafLift * 0.5;
      const base = add(add(from, out, reach), [0, 1, 0], rise);
      grows = { at: (u) => stemTime(s) + 0.04 * u, from };
      foliage(tubeSurface(bezier(from, add(from, out, reach * 0.5), add(base, [0, 1, 0], -0.05), base), () => 0.014, 16), count * 0.06, () => 0.35);
      grows = { at: (u) => stemTime(s) + 0.04 + 0.14 * u, from: base };
      foliage(heartLeaf(base, add(out, [0, 1, 0], 0.22 + leafLift), 0.62 * L, 0.25 * L, 0.42), count * 0.94,
        (u, v) => 0.2 + 0.55 * Math.abs(v) + 0.2 * u,
        (u, v) => {
          const av = Math.abs(v), side = Math.pow(0.5 + 0.5 * Math.cos((u * 6.5 - av * 1.7) * TAU), 14);   // veins slanting toward the tip
          return 1 + 3 * (1 - smoothstep(0, 0.06, av)) + 1.3 * side * (1 - u) + o.edges * 2 * smoothstep(0.88, 1, av);
        });
    });
  }

  // fill any shortfall from rounding with grain in the disc
  const f = frameOf(MAIN.axis);
  grows = { at: () => MAIN.start + 0.1, from: MAIN.center };
  while (!builder.full) {
    const x = Math.sqrt(rng()) * 0.9, er = around(f, rng() * TAU);
    for (let k = 0; k < 3; k++) p[k] = MAIN.center[k] + er[k] * x * DISC + MAIN.axis[k] * 0.1 * (1 - x * x);
    put(p, MAIN.axis, 0.3, Material.Seed, 1, 0.2, 0);
  }
  return normalizeGrowth(builder.build());
}

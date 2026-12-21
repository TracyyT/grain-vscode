import { mulberry32, gaussian, type Rng } from '../math/random';
import { PointCloudBuilder, Material, normalizeGrowth, type PointCloud } from '../geometry/pointcloud';
import { sampleSurface, type ParametricSurface } from '../geometry/surface';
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
 * A bowl of succulents: a large echeveria rosette with blushing leaf edges, a rosier one and a
 * small green one, a zebra haworthia (upright leaves with white bands), a round cactus with a
 * flower, and strings of pearls trailing over the rim. Uses the same options as the rose:
 * `leafSize` sets how plump the leaves are, `stem: false` leaves out the bowl, `leaves: false`
 * the trailing strings; `thorns`, `bloom`, `stemCurve` and the leaf stalk are ignored.
 *
 * Every fleshy leaf is a closed surface with an elliptical cross-section around an arching midrib:
 *
 *   P(u, v) = C(u) + w(u)·cos v·S + t(u)·sin v·N        u ∈ [0,1] base to tip, v ∈ [0, 2π)
 *
 * In a rosette leaf i of N points along angle i·137.5°; the outer leaves are long and lie almost
 * flat, the inner ones are short and upright, closing over the heart.
 */

/** The bowl: its foot, its rim, and the soil just inside it. */
const FOOT = -1.2, RIM = -0.42, SOIL = -0.5;
const FOOT_R = 0.7, RIM_R = 1.02;

interface Rosette { center: V3; axis: V3; radius: number; leaves: number; blush: number; start: number }
const ROSETTES: Rosette[] = [
  { center: [0.2, -0.42, 0.26], axis: norm([0.1, 1, 0.16]), radius: 0.7, leaves: 46, blush: 0, start: 0.2 },
  { center: [-0.62, -0.42, 0.36], axis: norm([-0.3, 1, 0.22]), radius: 0.4, leaves: 32, blush: 1, start: 0.3 },
  { center: [-0.1, -0.44, -0.72], axis: norm([-0.02, 1, -0.3]), radius: 0.3, leaves: 26, blush: 0, start: 0.36 },
];
const HAWORTHIA: V3 = [-0.4, -0.5, -0.24];
const CACTUS: V3 = [0.52, -0.22, -0.46];
const CACTUS_R = 0.3, RIBS = 13;

/**
 * A thick leaf from `base`, outward along `er` and rising around `A`: its angle above the
 * horizontal goes from b0 to b1 (radians). `widest` is where along the leaf it is broadest.
 */
function fleshyLeaf(base: V3, er: V3, A: V3, length: number, width: number, thick: number, b0: number, b1: number, widest: number): ParametricSurface {
  const S = cross(A, er), k = b1 - b0 || 1e-6, s0 = Math.sin(b0), c0 = Math.cos(b0);
  const power = Math.log(0.5) / Math.log(widest);
  return {
    u: [0, 1],
    v: [0, TAU],
    point(u, v, out) {
      const b = b0 + k * u, sb = Math.sin(b), cb = Math.cos(b);
      const r = (length * (sb - s0)) / k, h = (length * (c0 - cb)) / k;
      const shape = 0.4 * (1 - u) * (1 - u) + Math.pow(Math.sin(PI * Math.pow(Math.max(u, 1e-5), power)), 0.8) + 0.004;
      const side = width * shape * Math.cos(v), up = thick * shape * Math.sin(v);
      // the sides curve up a little, so the upper face is a shallow spoon
      const lift = up + 0.22 * width * shape * Math.cos(v) ** 2;
      for (let i = 0; i < 3; i++) out[i] = base[i] + r * er[i] + h * A[i] + side * S[i] + lift * (cb * A[i] - sb * er[i]);
    },
  };
}

export function createSucculents(options: Partial<RoseOptions> = {}): PointCloud {
  const o = { ...ROSE_DEFAULTS, ...options };
  const rng: Rng = mulberry32(o.seed);
  const builder = new PointCloudBuilder(o.particles);
  const plump = clamp(o.leafSize ?? 1, 0.6, 1.6);

  const parts = {
    rosettes: 0.54,
    haworthia: 0.12,
    cactus: 0.09,
    flower: 0.018,
    bowl: o.stem ? 0.13 : 0,
    soil: o.stem ? 0.035 : 0,
    pearls: o.leaves ? 0.07 : 0,
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const share = (f: number) => Math.round((o.particles * f) / total);

  /**
   * Growing (see animation/grow.ts): the bowl rises and fills with soil, each plant opens from its
   * heart, the pearls trail down over the rim, and the cactus flowers last.
   */
  let grows: { at: (u: number) => number; from: V3 } = { at: () => 0, from: [0, FOOT, 0] };
  const put = (p: ArrayLike<number>, n: ArrayLike<number>, tone: number, material: Material, weight: number, depth: number, u: number) => {
    const j = gaussian(rng) * o.grain * depth, a = grows.from;
    builder.push(p[0] + n[0] * j, p[1] + n[1] * j, p[2] + n[2] * j, n[0], n[1], n[2], tone, material, weight);
    builder.grow(grows.at(u) + 0.015 * rng(), a[0], a[1], a[2]);
  };
  const p: V3 = [0, 0, 0];
  const around = (A: V3, a: number): V3 => {
    const e1 = norm(cross(A, Math.abs(A[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), e2 = cross(A, e1);
    return [0, 1, 2].map((k) => e1[k] * Math.cos(a) + e2[k] * Math.sin(a)) as V3;
  };
  /** More grain on a leaf's margins and its upper face; the underside only shows through faintly. */
  const leafDensity = (_u: number, v: number) => (Math.sin(v) < -0.2 ? 0.3 : 1) + (1 + 3 * o.edges) * Math.pow(Math.abs(Math.cos(v)), 10);

  // ---- rosettes ----
  const areas = ROSETTES.map((r) => Math.pow(r.radius, 1.7)), areaSum = areas.reduce((a, b) => a + b, 0);
  ROSETTES.forEach((R, ri) => {
    const sizes = Array.from({ length: R.leaves }, (_, i) => Math.pow(1 - i / R.leaves, 0.7) * 0.82 + 0.18);   // i = 0: the outermost leaf
    const sum = sizes.reduce((a, s) => a + s * s, 0);
    sizes.forEach((s, i) => {
      const h = (j: number) => hash(i + ri * 100, j, o.seed), inner = i / (R.leaves - 1);
      const er = around(R.axis, i * GOLDEN + ri);
      const length = R.radius * s * (0.95 + 0.1 * h(1));
      const rise = 0.1 + 1.15 * Math.pow(inner, 1.15);                       // outer leaves flat, inner ones upright
      const base = add(add(R.center, er, 0.05 * R.radius * (1 - inner)), R.axis, 0.16 * R.radius * inner);
      const leaf = fleshyLeaf(base, er, R.axis, length, 0.25 * length * Math.sqrt(plump) + 0.012 * R.radius, 0.075 * length * plump, rise, rise + 0.42, 0.68);
      const shade = 1 - o.variation * 0.3 * h(2), tint = o.variation * 0.15 * (h(3) - 0.5);
      grows = { at: (u) => R.start + 0.26 * inner + 0.16 * u, from: base };   // the oldest, outermost leaves open first
      sampleSurface(leaf, Math.round((share(parts.rosettes) * areas[ri] * s * s) / areaSum / sum), rng, ({ p: q, n, u, v }) => {
        const margin = Math.pow(Math.abs(Math.cos(v)), 6) * smoothstep(0.25, 0.8, u);
        const blush = clamp(R.blush * (0.5 + 0.5 * u) + 0.95 * Math.max(margin, smoothstep(0.84, 0.97, u)), 0, 1);
        const weight = shade * (0.6 + 1.5 * smoothstep(0.05, 0.7, u));      // shaded where the leaves meet
        if (rng() < blush) put(q, n, clamp(0.35 + 0.65 * Math.max(margin, u * u) + tint, 0, 1), Material.Petal, weight * 1.1, 0.5, u);
        // a richer green toward the heart, the leaves' own soft sage outside
        else put(q, n, clamp(0.35 + 0.6 * u + tint, 0, 1), rng() < 0.3 + 0.4 * inner ? Material.Pine : Material.Foliage, weight, 0.5, u);
      }, leafDensity);
    });
  });

  // ---- haworthia: a tuft of upright pointed leaves with white bands across them ----
  {
    const LEAVES = 19;
    for (let i = 0; i < LEAVES; i++) {
      const inner = i / (LEAVES - 1), h = (j: number) => hash(i, j + 20, o.seed);
      const er = around([0, 1, 0], i * GOLDEN + 0.4);
      const length = (0.72 + 0.3 * inner) * (0.9 + 0.2 * h(1));
      const rise = 0.62 + 0.72 * inner;
      const base = add(add(HAWORTHIA, er, 0.07 * (1 - inner)), [0, 1, 0], 0.03);
      const leaf = fleshyLeaf(base, er, [0, 1, 0], length, 0.06 * Math.sqrt(plump), 0.032 * plump, rise, rise + 0.22, 0.3);
      grows = { at: (u) => 0.28 + 0.12 * inner + 0.24 * u, from: base };
      const phase = h(2);
      sampleSurface(leaf, Math.round(share(parts.haworthia) / LEAVES), rng, ({ p: q, n, u, v }) => {
        const band = Math.sin(v) < 0.35 && (u * 15 + phase) % 1 < 0.3 && u > 0.08 && u < 0.94;   // raised bands on the backs, facing out
        if (band) put(q, n, 1, Material.Ornament, 2, 0.2, u);
        else put(q, n, 0.35 + 0.5 * u, Material.Pine, 0.8 + 0.9 * u, 0.4, u);
      }, (_u, v) => 1 + 2 * o.edges * Math.pow(Math.abs(Math.cos(v)), 10));
    }
  }

  // ---- cactus: a ribbed ball with rows of spines, and a flower on its crown ----
  {
    const rib = (a: number) => Math.abs(Math.cos((a * RIBS) / 2));            // 1 on a rib's crest, 0 in the furrow
    const ball: ParametricSurface = {
      u: [0.02, 0.86], v: [0, TAU],
      point(u, v, out) {
        const t = u * PI, r = CACTUS_R * (0.86 + 0.14 * rib(v)) * Math.sin(t);
        out[0] = CACTUS[0] + r * Math.sin(v); out[1] = CACTUS[1] + CACTUS_R * 1.02 * Math.cos(t) - 0.05 * Math.exp(-(u * u) / 0.01); out[2] = CACTUS[2] + r * Math.cos(v);
      },
    };
    const root: V3 = [CACTUS[0], SOIL, CACTUS[2]], count = share(parts.cactus);
    grows = { at: (u) => 0.36 + 0.24 * (1 - u), from: root };
    sampleSurface(ball, Math.round(count * 0.72), rng, ({ p: q, n, u, v }) => put(q, n, 0.15 + 0.7 * rib(v) ** 2, Material.Pine, 0.6 + 0.8 * rib(v), 0.4, u), (_u, v) => 0.5 + 2 * rib(v) ** 4);
    const ROWS = 8;
    for (let q = 0; q < count * 0.28; q++) {
      const k = Math.floor(rng() * RIBS), row = Math.floor(rng() * ROWS), s = Math.floor(rng() * 7);
      const a = (k * TAU) / RIBS, t = PI * (0.13 + (0.6 * (row + 0.5 * (k % 2))) / ROWS);
      const out: V3 = [Math.sin(t) * Math.sin(a), Math.cos(t), Math.sin(t) * Math.cos(a)];
      const spread = around(out, (s * TAU) / 7 + k), l = rng() * 0.075;
      for (let i = 0; i < 3; i++) p[i] = CACTUS[i] + out[i] * (CACTUS_R + 0.45 * l) + spread[i] * l * 0.8;
      grows = { at: () => 0.62 + 0.1 * (1 - t / PI), from: [CACTUS[0] + out[0] * CACTUS_R, CACTUS[1] + out[1] * CACTUS_R, CACTUS[2] + out[2] * CACTUS_R] };
      put(p, out, 1, Material.Ornament, 1, 0, 0);
    }
    const crown: V3 = [CACTUS[0], CACTUS[1] + CACTUS_R * 0.96, CACTUS[2]], PETALS = 18;
    for (let i = 0; i < PETALS; i++) {
      const outer = i % 2, er = around([0, 1, 0], (i * TAU) / PETALS);
      const petal = fleshyLeaf(crown, er, [0, 1, 0], outer ? 0.2 : 0.15, 0.032, 0.005, outer ? 0.5 : 0.95, outer ? 0.25 : 0.75, 0.6);
      grows = { at: (u) => 0.86 + 0.1 * u, from: crown };
      sampleSurface(petal, Math.round(share(parts.flower) / PETALS), rng, ({ p: q, n, u }) => put(q, n, 0.3 + 0.7 * u, Material.Petal, 2, 0.3, u));
    }
  }

  // ---- bowl and soil ----
  if (parts.bowl) {
    /** The bowl's outline: foot, rounded side, and a thicker band at the rim. */
    const side = (y: number) => { const t = clamp((y - FOOT) / (RIM - FOOT), 0, 1); return FOOT_R + (RIM_R - 0.05 - FOOT_R) * Math.pow(Math.sin((t * PI) / 2), 0.8) + 0.05 * smoothstep(0.78, 0.82, t); };
    const bowl: ParametricSurface = {
      u: [0, 1], v: [0, TAU],
      point(u, v, out) { const y = FOOT + (RIM - FOOT) * u, r = side(y); out[0] = r * Math.sin(v); out[1] = y; out[2] = r * Math.cos(v); },
    };
    grows = { at: (u) => 0.12 * u, from: [0, FOOT, 0] };
    const n = share(parts.bowl);
    sampleSurface(bowl, Math.round(n * 0.86), rng, ({ p: q, n: nn, u }) => put(q, nn, 0.6 + 0.4 * u, Material.Seed, 1.3, 0.6, u), (u) => 1 + 2.5 * smoothstep(0.05, 0, u) + 1.2 * smoothstep(0.79, 0.84, u));
    for (let q = 0; q < n * 0.14; q++) {                                       // the rim's lip catches the light
      const a = rng() * TAU, r = RIM_R - 0.05 * rng();
      p[0] = r * Math.sin(a); p[1] = RIM; p[2] = r * Math.cos(a);
      put(p, [0, 1, 0], 1, Material.Seed, 1.8, 0.4, 1);
    }
    grows = { at: () => 0.14 + 0.06 * rng(), from: [0, SOIL, 0] };
    for (let q = 0, m = share(parts.soil); q < m; q++) {                       // small stones
      const k = Math.floor(rng() * 420), r = (RIM_R - 0.08) * Math.sqrt((k + 0.5) / 420), a = k * GOLDEN + hash(k, 40, o.seed);
      const d = norm([gaussian(rng), gaussian(rng), gaussian(rng)]), size = 0.012 + 0.014 * hash(k, 41, o.seed);
      p[0] = r * Math.sin(a) + d[0] * size; p[1] = SOIL + d[1] * size * 0.7; p[2] = r * Math.cos(a) + d[2] * size;
      put(p, d, 0.5 * hash(k, 42, o.seed), Material.Seed, 1.2, 0, 0);
    }
  }

  // ---- strings of pearls: thin strands over the rim, hung with small round leaves ----
  if (parts.pearls) {
    const STRANDS = 18, strands = Array.from({ length: STRANDS }, (_, i) => {
      const h = (j: number) => hash(i, j + 50, o.seed), group = [-0.3, 1.9, 3.9][i % 3];   // three clumps around the rim
      return { a: group + (Math.floor(i / 3) - 2.5) * 0.11 + 0.05 * h(1), drop: 0.34 + 0.42 * h(2), sway: 0.05 * (h(3) - 0.5) };
    });
    /** Along a strand, s ∈ [0,1]: out over the rim, then straight down, clear of the bowl. */
    const strand = (st: (typeof strands)[number], s: number, out: V3) => {
      const over = smoothstep(0, 0.3, s), r = 0.84 + 0.23 * over, a = st.a + st.sway * Math.sin(s * 5) * over;
      out[0] = r * Math.sin(a); out[1] = SOIL + 0.14 * Math.sin(PI * Math.min(1, s / 0.36)) * (s < 0.36 ? 1 : 0) + 0.06 * over - (st.drop + 0.06) * Math.max(0, (s - 0.25) / 0.75); out[2] = r * Math.cos(a);
    };
    const length = strands.reduce((x, s) => x + s.drop + 0.3, 0);
    strands.forEach((st, i) => {
      const n = Math.round((share(parts.pearls) * (st.drop + 0.3)) / length), pearls = Math.round((st.drop + 0.3) / 0.05);
      const c: V3 = [0, 0, 0], start: V3 = [0, 0, 0];
      strand(st, 0, start);
      for (let q = 0; q < n; q++) {
        const bead = q % 8 !== 0, k = Math.floor(rng() * pearls), s = bead ? (k + 0.5) / pearls : rng();
        strand(st, s, c);
        const d = norm([gaussian(rng), gaussian(rng), gaussian(rng)]);
        const side = bead ? 0.018 * (k % 2 ? 1 : -1) : 0, r = bead ? 0.021 * (0.8 + 0.4 * hash(i, k + 60, o.seed)) : 0.003;
        p[0] = c[0] + side * Math.cos(st.a) + d[0] * r; p[1] = c[1] + d[1] * r; p[2] = c[2] - side * Math.sin(st.a) + d[2] * r;
        grows = { at: () => 0.5 + 0.34 * s, from: [c[0] * 0.97, Math.min(start[1] + 0.05, c[1] + 0.12), c[2] * 0.97] };
        put(p, d, bead ? 0.55 + 0.3 * d[1] : 0.2, bead && k % 3 === 0 ? Material.Pine : Material.Foliage, 1.9, 0, s);
      }
    });
  }

  // fill any shortfall from rounding with grain in the heart of the large rosette
  const R = ROSETTES[0];
  grows = { at: () => R.start + 0.4, from: R.center };
  while (!builder.full) {
    const d = norm([gaussian(rng), gaussian(rng), gaussian(rng)]);
    for (let k = 0; k < 3; k++) p[k] = R.center[k] + R.axis[k] * 0.16 + d[k] * 0.08;
    put(p, d, 0.6, Material.Foliage, 0.6, 0.2, 0);
  }
  return normalizeGrowth(builder.build());
}

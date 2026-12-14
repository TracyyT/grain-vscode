import { mulberry32, gaussian, type Rng } from '../math/random';
import { PointCloudBuilder, Material, normalizeGrowth, type PointCloud } from '../geometry/pointcloud';
import { sampleSurface, type ParametricSurface } from '../geometry/surface';
import { tubeSurface } from '../geometry/tube';
import { ROSE_DEFAULTS, type RoseOptions } from './rose';

type V3 = [number, number, number];

const PI = Math.PI, TAU = 2 * PI;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/** A fixed pseudo-random value in [0, 1) for an integer pair and seed. */
const hash = (i: number, j: number, seed: number) => { const h = Math.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453; return h - Math.floor(h); };

/**
 * A Christmas tree: stacked layers of pine dusted with snow, gold garland draped in swags along
 * each layer's rim, red and gold baubles hanging from the rims, small lights and a small star on top.
 * Uses the same options as the rose; rose-only ones (thorns, leaf stalk, veins, bloom) are
 * ignored. `leafSize` scales the needles and `stemCurve` gives the tree a lean.
 *
 * The pine is LAYERS overlapping skirts, each a flared bell of branches radiating from the trunk.
 * Layer k spans relative heights h0..h1 (0 = the base, 1 = the tip) and flares out to a rim of
 * radius R = SPREAD·(1 − h0); at t ∈ [0,1] up the layer its radius is
 *
 *   r(t) = R · (0.1 + 0.9·(1 − t)^1.8)
 *
 * so each rim stands well out over the narrow top of the layer beneath it, and the outline
 * steps in tier by tier. Needles (Material.Pine, the palette's pine green) are lit at the rims and
 * shaded where they tuck under the next layer. The decorations are ornaments (Material.Ornament)
 * in the palette's ornament colors: red, gold and snow.
 */

const GROUND = -2.6;
/** The tree: the lowest rim's and the top's heights, and the lowest rim's radius. */
const BASE = -2.1, TIP = 0.7, SPREAD = 1.08;
const LAYERS = 5;
/** The star: its center's height and its points' radius. */
const STAR_Y = 0.76, STAR_R = 0.12;
/** Ornament tones: which of the palette's ornament colors (see Material.Ornament). */
const RED = 0, GOLD = 1 / 3, SNOW = 1;
/** Particle weights of the decorations (lower is more see-through). */
const WEIGHT = { garland: 1.1, bauble: 1.25, light: 2.2, star: 0.13, snow: 1.3 };
/** Share of the pine's grain that is snow on the branches. */
const SNOW_SHARE = 0.045;

const heightAt = (h: number) => BASE + (TIP - BASE) * h;
type Layer = { k: number; h0: number; h1: number; R: number };
const LAYER: Layer[] = Array.from({ length: LAYERS }, (_, k) => {
  const h0 = (k / LAYERS) * 0.86;
  return { k, h0, h1: Math.min(1, h0 + 1.45 / LAYERS), R: SPREAD * (1 - h0) + 0.03 };
});
/** Relative height t up a layer: its height and radius (the rim, t = 0, curls down a little). */
const skirtH = (L: Layer, t: number) => L.h0 + (L.h1 - L.h0) * t;
const skirtY = (L: Layer, t: number) => heightAt(skirtH(L, t)) - 0.2 * L.R * Math.pow(1 - t, 5);
const skirtR = (L: Layer, t: number) => L.R * (0.1 + 0.9 * Math.pow(clamp01(1 - t), 1.8));

export function createChristmasTree(options: Partial<RoseOptions> = {}): PointCloud {
  const o = { ...ROSE_DEFAULTS, ...options };
  const rng: Rng = mulberry32(o.seed);
  const builder = new PointCloudBuilder(o.particles);
  const needleSize = Math.min(2, Math.max(0.5, o.leafSize ?? 1));
  const lean = Math.min(1.5, Math.max(0, o.stemCurve ?? 0));

  const parts = {
    pine: o.leaves ? 0.6 : 0.2,
    trunk: o.stem ? 0.02 : 0,
    garland: 0.08,
    baubles: 0.1,
    lights: 0.045,
    star: 0.012,
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const share = (f: number) => Math.round((o.particles * f) / total);

  /** The tree's axis at relative height h (a slight lean with `stemCurve`). */
  const axis = (h: number): V3 => [lean * 0.12 * Math.sin(PI * h * 0.9), heightAt(h), lean * 0.04 * Math.sin(PI * h)];
  /** A point on layer L's skirt, t up the layer, at angle ang, a fraction f of the way out. */
  const onSkirt = (L: Layer, t: number, ang: number, f = 1): V3 => {
    const c = axis(skirtH(L, t)), r = skirtR(L, t) * f;
    return [c[0] + Math.sin(ang) * r, skirtY(L, t) + (c[1] - heightAt(skirtH(L, t))), c[2] + Math.cos(ang) * r];
  };

  /**
   * Growing (see animation/grow.ts): one front rises from the ground to the star, and everything
   * grows in as it passes: the trunk and the layers rise up into place, and the garland, lights
   * and baubles at each height come in with the pine around them, just behind the front (`lag`).
   * The star, highest, opens last.
   */
  const front = (y: number) => 0.02 + 0.92 * clamp01((y - GROUND) / (STAR_Y + STAR_R - GROUND));
  let grows: { lag: number; from: V3 | null } = { lag: 0, from: null };
  const put = (p: ArrayLike<number>, n: ArrayLike<number>, tone: number, material: Material, weight: number, depth: number, u: number) => {
    const j = gaussian(rng) * o.grain * depth;
    builder.push(p[0] + n[0] * j, p[1] + n[1] * j, p[2] + n[2] * j, n[0], n[1], n[2], tone, material, weight);
    const a = grows.from ?? [p[0] * 0.6, Math.max(GROUND, p[1] - 0.16), p[2] * 0.6];
    builder.grow(front(p[1]) + grows.lag * u + 0.012 * rng(), a[0], a[1], a[2]);
  };
  /** Lit like a skirt: outward from the axis and up. */
  const skirtNormal = (p: ArrayLike<number>): V3 => norm([p[0], 0.7 * Math.hypot(p[0], p[2]) + 0.05, p[2]]);
  const p: V3 = [0, 0, 0];

  // ---- pine: layered skirts of branches, needles densest and brightest at each rim ----
  {
    const weights = LAYER.map((L) => Math.pow(L.R, 0.9) + 0.05);        // the upper layers as dense as the lower
    const sum = weights.reduce((a, b) => a + b, 0);
    const count = share(parts.pine);
    grows = { lag: 0, from: null };
    LAYER.forEach((L, li) => {
      const n = Math.round((count * weights[li]) / sum);
      const branches = Math.round(10 + 16 * L.R);
      for (let q = 0; q < n; q++) {
        const b = Math.floor(rng() * branches);
        const ang = (b * TAU) / branches + li * 0.57 + 0.2 * (rng() - 0.5);
        const t = Math.pow(rng(), li === LAYERS - 1 ? 1.8 : 4) * (1 - 0.08 * hash(li, b, o.seed));   // most toward the rim; the top layer fills up to the tip
        const out = 1 - t;
        const f = 1 - 0.3 * Math.pow(rng(), 3);                                // a few tucked inside the shell
        const fuzz = 0.04 * needleSize;
        const s = onSkirt(L, t, ang, f);
        p[0] = s[0] + fuzz * gaussian(rng);
        p[1] = s[1] + 0.6 * fuzz * gaussian(rng);
        p[2] = s[2] + fuzz * gaussian(rng);
        if (t < 0.16 && rng() < SNOW_SHARE * 2.6 * out) {
          p[1] += 0.03;
          put(p, [0, 1, 0], SNOW, Material.Ornament, WEIGHT.snow, 0.2, 1);   // snow lines the top of each rim
          continue;
        }
        const light = (li === LAYERS - 1 ? 0.5 + 0.8 * out : 0.14 + 1.3 * Math.pow(out, 3)) * (1 + 0.5 * li / (LAYERS - 1)) * f * (1 - o.variation * 0.2 * hash(li, b + 50, o.seed));
        put(p, skirtNormal(p), 0.05 + 0.85 * Math.pow(out, 2) + 0.1 * rng(), Material.Pine, light, 0.4, 0);
      }
    });
  }

  // ---- trunk, just showing under the lowest layer ----
  if (parts.trunk) {
    grows = { lag: 0, from: null };
    const bottom: V3 = [0, GROUND, 0], top = axis(0.25);
    const trunk = tubeSurface((u, out) => { for (let k = 0; k < 3; k++) out[k] = bottom[k] + (top[k] - bottom[k]) * u; }, () => 0.075, 16);
    sampleSurface(trunk, share(parts.trunk), rng, ({ p: q, n }) => put(q, n, 0.05, Material.Foliage, 0.7, 0.5, 0));
  }

  // ---- garland: gold beads draped in swags along each layer's rim; the top layer gets a second, higher ring ----
  {
    const rings = LAYER.flatMap((L) => (L.k === LAYERS - 1 ? [{ L, t0: 0.3, sag: 0.24 }, { L, t0: 0.66, sag: 0.16 }] : [{ L, t0: 0.3, sag: 0.24 }]));
    const size = (g: (typeof rings)[number]) => skirtR(g.L, g.t0 - g.sag) + 0.1;
    const sum = rings.reduce((a, g) => a + size(g), 0), count = share(parts.garland);
    rings.forEach((g, li) => {
      const { L } = g, r0 = skirtR(L, g.t0 - g.sag);
      const swags = Math.max(3, Math.round(4 + 5 * r0)), n = Math.round((count * size(g)) / sum);
      const turn = hash(li, 7, o.seed) * TAU;
      for (let q = 0; q < n; q++) {
        const w = rng(), sw = Math.floor(rng() * swags);
        const ang = turn + ((sw + w) * TAU) / swags;
        const t = g.t0 - g.sag * Math.sin(PI * w);                           // pinned up at both ends, sagging between
        const s = onSkirt(L, t, ang, 1.04);
        p[0] = s[0] + 0.01 * gaussian(rng); p[1] = s[1] + 0.014 * gaussian(rng); p[2] = s[2] + 0.01 * gaussian(rng);
        grows = { lag: 0.04, from: [p[0] * 0.92, p[1] - 0.05, p[2] * 0.92] };
        put(p, skirtNormal(p), GOLD, Material.Ornament, WEIGHT.garland, 0, 1);
      }
    });
  }

  // ---- lights: small warm and white points over the visible part of each layer ----
  {
    const LIGHTS = 170, per = share(parts.lights) / LIGHTS;
    const top = (L: Layer) => L.k === LAYERS - 1;
    const lightShare = (L: Layer) => L.R * (top(L) ? 2.5 : 1);                 // the top layer's lights reach up toward the tip
    const sum = LAYER.reduce((a, L) => a + lightShare(L), 0);
    for (let k = 0; k < LIGHTS; k++) {
      let x = hash(k, 1, o.seed) * sum, li = 0;
      while (li < LAYERS - 1 && x > lightShare(LAYER[li])) { x -= lightShare(LAYER[li]); li++; }
      const L = LAYER[li], t = 0.03 + (top(L) ? 0.7 : 0.25) * hash(k, 3, o.seed), ang = hash(k, 2, o.seed) * TAU;
      const at = onSkirt(L, t, ang, 1.01);
      grows = { lag: 0.05, from: at };
      const tone = k % 3 ? SNOW : GOLD;
      for (let q = 0; q < per; q++) {
        const d = norm([gaussian(rng), gaussian(rng), gaussian(rng)]), rr = 0.02 * Math.cbrt(rng());
        for (let i = 0; i < 3; i++) p[i] = at[i] + d[i] * rr;
        put(p, d, tone, Material.Ornament, WEIGHT.light, 0, 1);
      }
    }
  }

  // ---- baubles: solid round balls hanging from the rims, mostly red, some gold, smaller toward the top ----
  {
    const chosen: { c: V3; r: number; tone: number }[] = [];
    for (let k = 0; chosen.length < 32 && k < 600; k++) {
      const li = Math.min(LAYERS - 1, Math.floor(Math.pow(hash(k, 4, o.seed), 1.1) * LAYERS));
      const L = LAYER[li], ang = hash(k, 5, o.seed) * TAU;
      const t = li === LAYERS - 1 ? 0.02 + 0.5 * hash(k, 8, o.seed) : 0.02;   // on the top layer, some hang higher up
      const r = 0.085 * (1 + 0.5 * hash(k, 6, o.seed)) * (1 - skirtH(L, t) * 0.6);
      const rim = onSkirt(L, t, ang, 0.95);
      const c: V3 = [rim[0], rim[1] - r * 1.1, rim[2]];
      if (chosen.some((b) => Math.hypot(b.c[0] - c[0], b.c[1] - c[1], b.c[2] - c[2]) < b.r + r + 0.1)) continue;
      chosen.push({ c, r, tone: chosen.length % 3 ? RED : GOLD });
    }
    const area = chosen.reduce((a, b) => a + b.r * b.r, 0);
    chosen.forEach((b) => {
      const count = Math.round((share(parts.baubles) * b.r * b.r) / area);
      grows = { lag: 0.05, from: b.c };
      for (let q = 0; q < count; q++) {
        const d = norm([gaussian(rng), gaussian(rng), gaussian(rng)]);
        const r = b.r * (q % 5 < 2 ? 1 : Math.cbrt(rng()));
        for (let k = 0; k < 3; k++) p[k] = b.c[k] + d[k] * r;
        put(p, d, b.tone, Material.Ornament, WEIGHT.bauble, 0.2, 1);
      }
    });
  }

  // ---- the star: five points, a shallow double pyramid so it reads from every side ----
  {
    const top: V3 = [axis(1)[0], STAR_Y, axis(1)[2]];
    grows = { lag: 0.04, from: top };
    const outer = STAR_R, inner = STAR_R * 0.42, depth = STAR_R * 0.26;
    const star: ParametricSurface = {
      u: [0, 1],
      v: [0, 2 * TAU],                                                  // two faces: front (v < 2π), back
      point(u, v, out) {
        const back = v >= TAU ? -1 : 1, a = v % TAU;
        // the outline: straight edges between a point (outer radius) and a notch (inner radius)
        const sector = Math.floor((a / TAU) * 10), a1 = (sector * TAU) / 10, a2 = ((sector + 1) * TAU) / 10;
        const r1 = sector % 2 ? inner : outer, r2 = sector % 2 ? outer : inner;
        const x1 = r1 * Math.sin(a1), y1 = r1 * Math.cos(a1), x2 = r2 * Math.sin(a2), y2 = r2 * Math.cos(a2);
        const dx = Math.sin(a), dy = Math.cos(a);
        const edge = (x1 * y2 - y1 * x2) / (dx * (y2 - y1) - dy * (x2 - x1));   // where the ray at angle a meets that edge
        const r = u * edge;
        out[0] = top[0] + r * Math.sin(a);
        out[1] = top[1] + r * Math.cos(a);
        out[2] = top[2] + back * depth * (1 - u);
      },
      patch: (u, v) => (v >= TAU ? 10 : 0) + Math.floor(((v % TAU) / TAU) * 10),
    };
    sampleSurface(star, share(parts.star), rng, ({ p: q, n, u }) => put(q, n, GOLD, Material.Ornament, WEIGHT.star, 0, 1));   // evenly, so it reads smooth
  }

  // fill any shortfall from rounding with pine along the lowest rims
  while (!builder.full) {
    const L = LAYER[Math.floor(rng() * 3)], t = 0.15 * rng(), q = onSkirt(L, t, rng() * TAU, 0.97);
    grows = { lag: 0, from: null };
    put(q, skirtNormal(q), 0.75, Material.Pine, 0.8, 0.4, 0);
  }
  return normalizeGrowth(builder.build());
}

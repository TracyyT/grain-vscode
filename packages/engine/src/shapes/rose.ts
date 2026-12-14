import { mulberry32, gaussian, type Rng } from '../math/random';
import { PointCloudBuilder, Material, normalizeGrowth, type PointCloud } from '../geometry/pointcloud';
import { sampleSurface, type ParametricSurface } from '../geometry/surface';
import { leafSurface } from '../geometry/leaf';

const PI = Math.PI, TAU = 2 * PI;
const mod = (a: number, b: number) => ((a % b) + b) % b;
const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** The innermost turn of the petal spiral (Nylander's upper limit for θ). */
export const THETA_MAX = 15 * PI;

/**
 * Rose head surface, after Paul Nylander's "Rose-Shaped Parametric Surface" (2006),
 * https://nylander.wordpress.com/2006/06/21/rose-shaped-parametric-surface/
 * This is an independent implementation of the published equations; see ACKNOWLEDGMENTS.md.
 *
 *   x ∈ [0,1]  from the centre of the flower out to a petal's edge
 *   θ          the angle along the petal spiral; large θ = inner petals
 *
 *   φ(θ) = (π/2)·e^(−θ/8π)                                  how far a petal leans out:
 *                                                           upright in the bud, open outside
 *   X(θ) = 1 − ½·(5/4·(1 − mod(3.6θ, 2π)/π)² − ¼)²          petal outline; a new petal every
 *                                                           2π/3.6 = 100°, so layers interleave
 *   y(x,θ) = 1.95653·x²·(1.27689x − 1)²·sin φ               cup the petal, then curl its lip outward
 *   r = X·(x·sin φ + y·cos φ),   h = X·(x·cos φ − y·sin φ)
 *
 *   P = (r·sin θ, h, r·cos θ)        (y is up; h is the height)
 */
export function rosePoint(x: number, theta: number, out: Float64Array | Float32Array | number[], o = 0, lean = 1): void {
  // `lean` < 1 tilts petals toward the axis (used by the blooming animation; 1 = Nylander's rose)
  const phi = (PI / 2) * Math.exp(-theta / (8 * PI)) * lean;
  const m = 1 - mod(3.6 * theta, TAU) / PI;
  const q = 1.25 * m * m - 0.25;
  const X = 1 - 0.5 * q * q;
  const k = 1.27689 * x - 1;
  const y = 1.95653 * x * x * k * k * Math.sin(phi);
  const sp = Math.sin(phi), cp = Math.cos(phi);
  const r = X * (x * sp + y * cp);
  out[o] = r * Math.sin(theta);
  out[o + 1] = X * (x * cp - y * sp);
  out[o + 2] = r * Math.cos(theta);
}

/**
 * `rosePoint` (lean = 1) together with its exact partial derivatives ∂P/∂x and ∂P/∂θ, in one
 * evaluation. Within a petal every term is smooth; mod(3.6θ, 2π) has slope 3.6 there.
 */
export function roseFrame(x: number, theta: number, p: Float64Array, px: Float64Array, pt: Float64Array): void {
  const phi = (PI / 2) * Math.exp(-theta / (8 * PI));
  const dphi = -phi / (8 * PI);
  const m = 1 - mod(3.6 * theta, TAU) / PI, dm = -3.6 / PI;
  const q = 1.25 * m * m - 0.25, dq = 2.5 * m * dm;
  const X = 1 - 0.5 * q * q, dX = -q * dq;
  const k = 1.27689 * x - 1;
  const sp = Math.sin(phi), cp = Math.cos(phi);
  const g = 1.95653 * x * x * k * k;                                   // y = g·sin φ
  const y = g * sp;
  const yx = 1.95653 * (2 * x * k * k + 2 * 1.27689 * x * x * k) * sp;
  const yt = g * cp * dphi;
  const a = x * sp + y * cp, b = x * cp - y * sp;                       // r = X·a, h = X·b
  const r = X * a;
  const rx = X * (sp + yx * cp), hx = X * (cp - yx * sp);
  const rt = dX * a + X * (x * cp * dphi + yt * cp - y * sp * dphi);
  const ht = dX * b + X * (-x * sp * dphi - yt * sp - y * cp * dphi);
  const st = Math.sin(theta), ct = Math.cos(theta);
  p[0] = r * st; p[1] = X * b; p[2] = r * ct;
  px[0] = rx * st; px[1] = hx; px[2] = rx * ct;
  pt[0] = rt * st + r * ct; pt[1] = ht; pt[2] = rt * ct - r * st;
}

/** Index of the petal containing θ (each petal spans 2π/3.6 of θ). */
export const petalIndex = (theta: number) => Math.floor((3.6 * theta) / TAU);

export interface RoseOptions {
  /** Total particles (head + foliage). */
  particles: number;
  seed: number;
  /**
   * How open the bloom is, 0..1. Sets the outermost turn of the spiral:
   * θ starts at 2π (closed) … −2π (Nylander's fully open rose).
   */
  bloom: number;
  /** Extra grain along petal rims and seams, which outlines each petal (0..1). */
  edges: number;
  /** Thickness of the grain layer around each surface, in model units. */
  grain: number;
  /** Fine veins fanning out from each petal's base, drawn as denser grain (0 = none, 1 = pronounced). */
  veins: number;
  /** Tone differences between petals, so overlapping layers separate (0 = uniform, 1 = strong). */
  variation: number;
  stem: boolean;
  leaves: boolean;
  /** Leaf size relative to the original leaves (1). */
  leafSize: number;
  /** Moves the leaves up the stem toward the flower, as a fraction of the stem's length (0 = original). */
  leafLift: number;
  /** Length of the leaf stalks (the branch joining the leaflets to the stem), relative to the original (1). */
  leafStalk: number;
  /** Extra, gentle bend of the stem (0 = original, 1 = a clearly curved stem). */
  stemCurve: number;
  /** Small hooked thorns along the stem (0 = none, up to 5). */
  thorns: number;
}

export const ROSE_DEFAULTS: RoseOptions = {
  particles: 100000,
  seed: 7,
  bloom: 0.62,
  edges: 0.55,
  grain: 0.0035,
  veins: 0,
  variation: 0,
  stem: true,
  leaves: true,
  leafSize: 1,
  leafLift: 0,
  leafStalk: 1,
  stemCurve: 0,
  thorns: 0,
};

/** Vertical offset that puts the middle of the head near y = 0 (the pivot height). */
export const HEAD_LIFT = -0.22;

function headSurface(theta0: number): ParametricSurface {
  return {
    u: [0, 1],
    v: [theta0, THETA_MAX],
    point(x, t, out) { rosePoint(x, t, out); out[1] += HEAD_LIFT; },
    frame(x, t, p, px, pt) { roseFrame(x, t, p, px, pt); p[1] += HEAD_LIFT; },
    patch: (_x, t) => petalIndex(t),
  };
}

/** Bottom of the stem (its centre line at s = 1). */
const STEM_BOTTOM = HEAD_LIFT - 0.06 - 2.3;
/** How far a stem particle rises into place while growing. */
const RISE = 0.3;

/** The point on the stem's centre line at s ∈ [0,1] (0 = just under the head). */
function stemCenter(s: number, out: number[], curve = 0): void {
  out[0] = 0.07 * Math.sin(s * PI * 1.15) - 0.02 * s;
  out[1] = HEAD_LIFT - 0.06 - 2.3 * s;
  out[2] = 0.05 * Math.sin(s * PI * 0.8 + 0.6) - 0.03;
  // optional bend: a soft arc to one side with a slight sway in depth; zero where it meets the head
  out[0] += curve * 0.17 * Math.sin(PI * s) * Math.min(1, s * 4);
  out[2] += curve * 0.07 * Math.sin(1.6 * PI * s);
}

/**
 * A small rose thorn: a cone growing from the stem's surface, angled downward and
 * curving further down toward its tip, as rose prickles do.
 */
function thornSurface(base: number[], out: [number, number, number], length: number, radius: number): ParametricSurface {
  const dir = normalize([out[0], out[1] - 0.45, out[2]]);
  // two directions across the thorn, for its circular cross-section
  const a = normalize([-dir[2], 0, dir[0]]);
  const b = [dir[1] * a[2] - dir[2] * a[1], dir[2] * a[0] - dir[0] * a[2], dir[0] * a[1] - dir[1] * a[0]];
  return {
    u: [0, 1],
    v: [0, TAU],
    point(u, v, p) {
      const r = radius * (1 - u) * (1 - u * 0.15);
      const cx = base[0] + dir[0] * length * u, cy = base[1] + dir[1] * length * u - 0.35 * length * u * u, cz = base[2] + dir[2] * length * u;
      const c = Math.cos(v) * r, d = Math.sin(v) * r;
      p[0] = cx + a[0] * c + b[0] * d;
      p[1] = cy + a[1] * c + b[1] * d;
      p[2] = cz + a[2] * c + b[2] * d;
    },
  };
}

function stemSurface(curve = 0): ParametricSurface {
  const c = [0, 0, 0];
  return {
    u: [0, 1],
    v: [0, TAU],
    point(s, a, out) {
      stemCenter(s, c, curve);
      // the stem is close to vertical, so a horizontal ring around the centre line is a good tube
      const r = 0.021 + 0.006 * s;
      out[0] = c[0] + r * Math.cos(a);
      out[1] = c[1];
      out[2] = c[2] + r * Math.sin(a);
    },
  };
}

export function createRose(options: Partial<RoseOptions> = {}): PointCloud {
  const o = { ...ROSE_DEFAULTS, ...options };
  const rng: Rng = mulberry32(o.seed);
  const builder = new PointCloudBuilder(o.particles);
  const theta0 = 2 * PI - 4 * PI * Math.min(1, Math.max(0, o.bloom));
  builder.theta0 = theta0;
  const leafSize = Math.min(2, Math.max(0.5, o.leafSize ?? 1));
  const leafLift = Math.min(0.3, Math.max(-0.3, o.leafLift ?? 0));
  const leafStalk = Math.min(1.5, Math.max(0.4, o.leafStalk ?? 1));
  const curve = Math.min(1.5, Math.max(0, o.stemCurve ?? 0));
  const thorns = o.stem ? Math.min(5, Math.max(0, Math.round(o.thorns ?? 0))) : 0;

  const parts = {
    head: o.stem || o.leaves ? 0.82 : 1,
    stem: o.stem ? 0.05 : 0,
    sepals: o.stem || o.leaves ? 0.03 : 0,
    leaves: o.leaves ? 0.10 * leafSize * leafSize : 0,   // grain density stays the same on larger leaves
  };
  const thornShare = thorns ? 0.0035 * thorns : 0;
  const total = parts.head + parts.stem + parts.sepals + parts.leaves + thornShare;
  const share = (f: number) => Math.round((o.particles * f) / total);

  /**
   * Growing (see animation/grow.ts), as the lily does: the stem rises from the ground, the leaves
   * unfurl as it passes them, the sepals part, and the head opens from its heart outward.
   * `grows` gives the growth time of a particle at u and the anchor it grows out of
   * (null: it rises into place from a little below). Growth has its own random stream, so the
   * rose's shape is the same as when it did not grow.
   */
  const growRng = mulberry32(o.seed ^ 0x5bd1e995);
  let grows: { at: (u: number) => number; from: number[] | null } = { at: () => 0, from: null };
  const timed = (x: number, y: number, z: number, u: number) => {
    const a = grows.from ?? [x, Math.max(STEM_BOTTOM, y - RISE), z];
    builder.grow(grows.at(u) + 0.015 * growRng(), a[0], a[1], a[2]);
  };
  /** When the stem's growing tip passes s (0 = just under the head, 1 = the ground). */
  const stemTime = (s: number) => 0.4 * (1 - Math.min(1, Math.max(0, s)));
  const HEAD_HEART = [0, HEAD_LIFT + 0.05, 0];
  const opens = (x: number, t: number) => 0.46 + 0.16 * ((THETA_MAX - t) / (THETA_MAX - theta0)) + 0.3 * x;

  // ---- head ----
  const head = headSurface(theta0);
  const thetaSpan = THETA_MAX - theta0;
  // Per-petal shade: a fixed pseudo-random value for each petal, so neighbouring layers read apart.
  const petalShade = (t: number) => {
    const h = Math.sin(petalIndex(t) * 12.9898 + o.seed * 78.233) * 43758.5453;
    return 1 - o.variation * 0.22 * (h - Math.floor(h));
  };
  sampleSurface(head, share(parts.head), rng, ({ p, n, u: x, v: t }) => {
    const j = gaussian(rng) * o.grain;
    const outer = (THETA_MAX - t) / thetaSpan;                        // 0 = innermost, 1 = outermost petal
    const occlusion = (0.42 + 0.58 * smoothstep(0.0, 0.75, x)) * (0.72 + 0.28 * outer) * petalShade(t);
    builder.push(p[0] + n[0] * j, p[1] + n[1] * j, p[2] + n[2] * j, n[0], n[1], n[2], smoothstep(0.05, 1, x), Material.Petal, occlusion, x, t, j);
    builder.grow(opens(x, t) + 0.015 * growRng(), HEAD_HEART[0], HEAD_HEART[1], HEAD_HEART[2]);
  }, (x, t) => {
    const frac = mod(3.6 * t, TAU) / TAU;                             // position across the petal, 0..1
    const seam = Math.min(frac, 1 - frac);
    // veins: thin lines of constant `frac`, which fan out as the petal widens; strongest mid-petal
    const vein = smoothstep(0.82, 1, Math.cos(TAU * frac * 13)) * smoothstep(0.08, 0.3, x) * (1 - smoothstep(0.7, 0.95, x));
    return 1 + o.edges * (2.6 * smoothstep(0.84, 1.0, x) + 1.4 * (1 - smoothstep(0.0, 0.05, seam))) + o.veins * 2.2 * vein;
  });

  // ---- foliage ----
  const foliage = (s: ParametricSurface, count: number, edge: (u: number, v: number) => number, tone: (u: number, v: number) => number) =>
    sampleSurface(s, count, rng, ({ p, n, u, v }) => {
      const j = gaussian(rng) * o.grain * 0.7;
      builder.push(p[0] + n[0] * j, p[1] + n[1] * j, p[2] + n[2] * j, n[0], n[1], n[2], tone(u, v), Material.Foliage, 0.85);
      timed(p[0], p[1], p[2], u);
    }, edge);

  if (parts.stem) {
    grows = { at: stemTime, from: null };
    foliage(stemSurface(curve), share(parts.stem), () => 1, (s) => 0.25 + 0.3 * s);
  }

  if (parts.sepals) {
    const per = Math.round(share(parts.sepals) / 5);
    grows = { at: (u) => 0.4 + 0.1 * u, from: [0, HEAD_LIFT - 0.03, 0] };
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * TAU + 0.4;
      const sep = leafSurface({
        base: [0, HEAD_LIFT - 0.03, 0],
        direction: [Math.sin(a) * 0.82, -0.5, Math.cos(a) * 0.82],
        length: 0.42 + 0.05 * Math.sin(k * 2.3),
        width: 0.045,
        droop: 0.55,
        fold: 0.25,
        serration: 0,
      });
      foliage(sep, per, (_u, v) => 1 + 1.5 * o.edges * smoothstep(0.75, 1, Math.abs(v)), (u) => 0.3 + 0.5 * u);
    }
  }

  if (parts.leaves) {
    // Rose leaves are compound: a short rachis carrying a terminal leaflet and a pair of
    // side leaflets. Three leaflets keep the silhouette readable from every angle.
    const leafDefs = [
      { s: 0.36, a: 2.2, len: 0.4, up: 0.35, size: 1 },
      { s: 0.54, a: -0.75, len: 0.36, up: 0.45, size: 0.88 },
    ];
    const perLeaf = Math.round(share(parts.leaves) / leafDefs.length);
    const c = [0, 0, 0];
    const veinDensity = (u: number, v: number) => {
      const midrib = 1 - smoothstep(0, 0.07, Math.abs(v));
      const veins = 1 - smoothstep(0, 0.06, Math.abs(mod(u * 7 - Math.abs(v) * 1.6, 1) - 0.5) - 0.44);
      return 1 + o.edges * (2.2 * midrib + 1.6 * smoothstep(0.8, 1, Math.abs(v)) + 0.6 * veins);
    };
    const leafTone = (_u: number, v: number) => 0.2 + 0.8 * Math.abs(v);
    for (const def of leafDefs) {
      const L = { ...def, s: def.s - leafLift, len: def.len * leafStalk };
      stemCenter(L.s, c, curve);
      const d = normalize([Math.sin(L.a), L.up, Math.cos(L.a)]);
      const droop = 0.3;
      // rachis point and tangent at parameter u
      const at = (u: number): [number, number, number] => [c[0] + L.len * u * d[0], c[1] + L.len * (u * d[1] - droop * u * u), c[2] + L.len * u * d[2]];
      const tangent = (u: number) => normalize([d[0], d[1] - 2 * droop * u, d[2]]);
      const side = normalize([d[2], 0, -d[0]]);   // horizontal, perpendicular to the rachis
      const rachis = leafSurface({ base: at(0), direction: d, length: L.len, width: 0.012, droop, fold: 0, serration: 0 });
      const unfurls = stemTime(L.s) + 0.03;
      grows = { at: (u) => unfurls + 0.06 * u, from: at(0) };
      foliage(rachis, Math.round(perLeaf * 0.08), () => 1, () => 0.3);
      const t1 = tangent(1), tm = tangent(0.55);
      const leaflets = [
        { base: at(1), dir: t1, len: 0.44 * L.size * leafSize, w: 0.16 * L.size * leafSize, share: 0.38 },
        { base: at(0.55), dir: normalize([tm[0] + 1.1 * side[0], tm[1] + 0.1, tm[2] + 1.1 * side[2]]), len: 0.36 * L.size * leafSize, w: 0.13 * L.size * leafSize, share: 0.27 },
        { base: at(0.55), dir: normalize([tm[0] - 1.1 * side[0], tm[1] + 0.1, tm[2] - 1.1 * side[2]]), len: 0.36 * L.size * leafSize, w: 0.13 * L.size * leafSize, share: 0.27 },
      ];
      for (const f of leaflets) {
        const leaflet = leafSurface({ base: f.base, direction: f.dir, length: f.len, width: f.w, droop: 0.22, fold: 0.3, serration: 0.35, stalk: 0.06 });
        grows = { at: (u) => unfurls + 0.06 + 0.12 * u, from: f.base };
        foliage(leaflet, Math.round(perLeaf * f.share), veinDensity, leafTone);
      }
    }
  }

  if (thorns) {
    // spaced down the stem below the leaves, turning around it; same grain density as the stem
    const c = [0, 0, 0], per = Math.round(share(thornShare) / thorns);
    for (let k = 0; k < thorns; k++) {
      const sAt = 0.56 + (0.36 * (k + 0.5)) / thorns;
      const ang = 0.9 + k * 2.4;
      stemCenter(sAt, c, curve);
      const r = 0.021 + 0.006 * sAt;
      const outward: [number, number, number] = [Math.cos(ang), 0, Math.sin(ang)];
      const base = [c[0] + outward[0] * r * 0.8, c[1], c[2] + outward[2] * r * 0.8];
      grows = { at: (u) => stemTime(sAt) + 0.02 + 0.04 * u, from: base };
      foliage(thornSurface(base, outward, 0.14 + 0.015 * Math.sin(k * 1.7), 0.034), per, () => 1, (u) => 0.35 + 0.45 * u);
    }
  }

  // fill any shortfall from rounding with head particles
  if (!builder.full) {
    sampleSurface(head, builder.capacity - builder.count, rng, ({ p, n, u: x, v: t }) => {
      builder.push(p[0], p[1], p[2], n[0], n[1], n[2], smoothstep(0.05, 1, x), Material.Petal, 0.8, x, t, 0);
      builder.grow(opens(x, t), HEAD_HEART[0], HEAD_HEART[1], HEAD_HEART[2]);
    });
  }
  return normalizeGrowth(builder.build());
}

function normalize(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

import { mulberry32, gaussian, type Rng } from '../math/random';
import { PointCloudBuilder, Material, type PointCloud } from '../geometry/pointcloud';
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
export function rosePoint(x: number, theta: number, out: Float64Array | number[], o = 0): void {
  const phi = (PI / 2) * Math.exp(-theta / (8 * PI));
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
  stem: boolean;
  leaves: boolean;
}

export const ROSE_DEFAULTS: RoseOptions = {
  particles: 100000,
  seed: 7,
  bloom: 0.62,
  edges: 0.55,
  grain: 0.0035,
  stem: true,
  leaves: true,
};

/** Vertical offset that puts the middle of the head near y = 0 (the pivot height). */
const HEAD_LIFT = -0.22;

function headSurface(theta0: number): ParametricSurface {
  return {
    u: [0, 1],
    v: [theta0, THETA_MAX],
    point(x, t, out) { rosePoint(x, t, out); out[1] += HEAD_LIFT; },
    patch: (_x, t) => petalIndex(t),
  };
}

/** The point on the stem's centre line at s ∈ [0,1] (0 = just under the head). */
function stemCenter(s: number, out: number[]): void {
  out[0] = 0.07 * Math.sin(s * PI * 1.15) - 0.02 * s;
  out[1] = HEAD_LIFT - 0.06 - 2.3 * s;
  out[2] = 0.05 * Math.sin(s * PI * 0.8 + 0.6) - 0.03;
}

function stemSurface(): ParametricSurface {
  const c = [0, 0, 0];
  return {
    u: [0, 1],
    v: [0, TAU],
    point(s, a, out) {
      stemCenter(s, c);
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

  const parts = {
    head: o.stem || o.leaves ? 0.82 : 1,
    stem: o.stem ? 0.05 : 0,
    sepals: o.stem || o.leaves ? 0.03 : 0,
    leaves: o.leaves ? 0.10 : 0,
  };
  const total = parts.head + parts.stem + parts.sepals + parts.leaves;
  const share = (f: number) => Math.round((o.particles * f) / total);

  // ---- head ----
  const head = headSurface(theta0);
  const thetaSpan = THETA_MAX - theta0;
  sampleSurface(head, share(parts.head), rng, ({ p, n, u: x, v: t }) => {
    const j = gaussian(rng) * o.grain;
    const outer = (THETA_MAX - t) / thetaSpan;                        // 0 = innermost, 1 = outermost petal
    const occlusion = (0.42 + 0.58 * smoothstep(0.0, 0.75, x)) * (0.72 + 0.28 * outer);
    builder.push(p[0] + n[0] * j, p[1] + n[1] * j, p[2] + n[2] * j, n[0], n[1], n[2], smoothstep(0.05, 1, x), Material.Petal, occlusion);
  }, (x, t) => {
    const frac = mod(3.6 * t, TAU) / TAU;
    const seam = Math.min(frac, 1 - frac);
    return 1 + o.edges * (2.6 * smoothstep(0.84, 1.0, x) + 1.4 * (1 - smoothstep(0.0, 0.05, seam)));
  });

  // ---- foliage ----
  const foliage = (s: ParametricSurface, count: number, edge: (u: number, v: number) => number, tone: (u: number, v: number) => number) =>
    sampleSurface(s, count, rng, ({ p, n, u, v }) => {
      const j = gaussian(rng) * o.grain * 0.7;
      builder.push(p[0] + n[0] * j, p[1] + n[1] * j, p[2] + n[2] * j, n[0], n[1], n[2], tone(u, v), Material.Foliage, 0.85);
    }, edge);

  if (parts.stem) foliage(stemSurface(), share(parts.stem), () => 1, (s) => 0.25 + 0.3 * s);

  if (parts.sepals) {
    const per = Math.round(share(parts.sepals) / 5);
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
    for (const L of leafDefs) {
      stemCenter(L.s, c);
      const d = normalize([Math.sin(L.a), L.up, Math.cos(L.a)]);
      const droop = 0.3;
      // rachis point and tangent at parameter u
      const at = (u: number): [number, number, number] => [c[0] + L.len * u * d[0], c[1] + L.len * (u * d[1] - droop * u * u), c[2] + L.len * u * d[2]];
      const tangent = (u: number) => normalize([d[0], d[1] - 2 * droop * u, d[2]]);
      const side = normalize([d[2], 0, -d[0]]);   // horizontal, perpendicular to the rachis
      const rachis = leafSurface({ base: at(0), direction: d, length: L.len, width: 0.012, droop, fold: 0, serration: 0 });
      foliage(rachis, Math.round(perLeaf * 0.08), () => 1, () => 0.3);
      const t1 = tangent(1), tm = tangent(0.55);
      const leaflets = [
        { base: at(1), dir: t1, len: 0.44 * L.size, w: 0.16 * L.size, share: 0.38 },
        { base: at(0.55), dir: normalize([tm[0] + 1.1 * side[0], tm[1] + 0.1, tm[2] + 1.1 * side[2]]), len: 0.36 * L.size, w: 0.13 * L.size, share: 0.27 },
        { base: at(0.55), dir: normalize([tm[0] - 1.1 * side[0], tm[1] + 0.1, tm[2] - 1.1 * side[2]]), len: 0.36 * L.size, w: 0.13 * L.size, share: 0.27 },
      ];
      for (const f of leaflets) {
        const leaflet = leafSurface({ base: f.base, direction: f.dir, length: f.len, width: f.w, droop: 0.22, fold: 0.3, serration: 0.35, stalk: 0.06 });
        foliage(leaflet, Math.round(perLeaf * f.share), veinDensity, leafTone);
      }
    }
  }

  // fill any shortfall from rounding with head particles
  if (!builder.full) {
    sampleSurface(head, builder.capacity - builder.count, rng, ({ p, n, u: x }) => {
      builder.push(p[0], p[1], p[2], n[0], n[1], n[2], smoothstep(0.05, 1, x), Material.Petal, 0.8);
    });
  }
  return builder.build();
}

function normalize(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

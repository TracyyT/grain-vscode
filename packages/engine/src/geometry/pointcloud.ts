/**
 * Particle layout, one record per particle (all float32):
 *
 *   [0..2] position x, y, z   model space, y up
 *   [3..5] unit normal        used for lighting; particles are lit like the surface they lie on
 *   [6]    tone               0..1 position within the material's gradient (e.g. petal base → rim)
 *   [7]    material           0 = petal, 1 = leaf / stem, 2 = ornament (tone 0, ⅓, ⅔, 1: Palette.ornaments[0] … [3]),
 *                               3 = pine (Palette.pine, darker toward tone 0),
 *                               4 = seed (Palette.seed, darker toward tone 0)
 *   [8]    occlusion          0..1 ambient light reaching the particle (1 = fully open)
 */
export const STRIDE = 9;

export const Material = { Petal: 0, Foliage: 1, Ornament: 2, Pine: 3, Seed: 4 } as const;
export type Material = (typeof Material)[keyof typeof Material];

export interface Bounds {
  /** Largest horizontal distance from the vertical (rotation) axis. */
  radius: number;
  yMin: number;
  yMax: number;
}

export interface PointCloud {
  data: Float32Array;
  count: number;
  bounds: Bounds;
  /**
   * Optional surface coordinates, 3 floats per particle: (u, v, offset along the normal).
   * u < 0 marks a particle that is not on a deformable surface. Lets the GPU re-evaluate
   * a surface each frame (e.g. a blooming rose) while every particle keeps its place on it.
   */
  surface?: Float32Array;
  /** Start of the rose head's θ range (its outermost petal), when `surface` is set. */
  theta0?: number;
  /**
   * Optional growth, 4 floats per particle: (time, anchor x, y, z). While a plant grows, each
   * particle moves from its anchor to its place as the growth clock passes its time (0..1);
   * time < 0 marks a particle that is always in place. See animation/grow.ts.
   */
  grow?: Float32Array;
}

/** Rescales a cloud's growth times to run 0..1, so its last particle arrives as the clock reaches 1. */
export function normalizeGrowth(cloud: PointCloud): PointCloud {
  const g = cloud.grow;
  if (!g) return cloud;
  let last = 0;
  for (let i = 0; i < g.length; i += 4) last = Math.max(last, g[i]);
  for (let i = 0; i < g.length; i += 4) if (g[i] >= 0) g[i] /= last || 1;
  return cloud;
}

export class PointCloudBuilder {
  readonly data: Float32Array;
  readonly surface: Float32Array;
  count = 0;
  theta0?: number;
  private growth: Float32Array | null = null;

  constructor(readonly capacity: number) {
    this.data = new Float32Array(capacity * STRIDE);
    this.surface = new Float32Array(capacity * 3);
  }

  get full(): boolean {
    return this.count >= this.capacity;
  }

  /** Adds a particle; `su, sv, sj` are its surface coordinates (su < 0: not on a deformable surface). */
  push(x: number, y: number, z: number, nx: number, ny: number, nz: number, tone: number, material: Material, occlusion: number, su = -1, sv = 0, sj = 0): void {
    if (this.count >= this.capacity) return;
    const i = this.count;
    this.surface[i * 3] = su; this.surface[i * 3 + 1] = sv; this.surface[i * 3 + 2] = sj;
    const o = this.count++ * STRIDE;
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + 3] = nx; d[o + 4] = ny; d[o + 5] = nz;
    d[o + 6] = tone; d[o + 7] = material; d[o + 8] = occlusion;
  }

  /** Sets the growth time and anchor of the particle pushed last (see PointCloud.grow). */
  grow(time: number, ax: number, ay: number, az: number): void {
    if (!this.count) return;
    this.growth ??= new Float32Array(this.capacity * 4).fill(-1);
    const o = (this.count - 1) * 4;
    this.growth[o] = time; this.growth[o + 1] = ax; this.growth[o + 2] = ay; this.growth[o + 3] = az;
  }

  build(): PointCloud {
    const data = this.count === this.capacity ? this.data : this.data.slice(0, this.count * STRIDE);
    let radius = 0, yMin = Infinity, yMax = -Infinity;
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE;
      radius = Math.max(radius, Math.hypot(data[o], data[o + 2]));
      yMin = Math.min(yMin, data[o + 1]);
      yMax = Math.max(yMax, data[o + 1]);
    }
    if (!this.count) { yMin = 0; yMax = 0; }
    const surface = this.count === this.capacity ? this.surface : this.surface.slice(0, this.count * 3);
    const cloud: PointCloud = { data, count: this.count, bounds: { radius, yMin, yMax } };
    if (this.theta0 !== undefined) { cloud.surface = surface; cloud.theta0 = this.theta0; }
    if (this.growth) cloud.grow = this.count === this.capacity ? this.growth : this.growth.slice(0, this.count * 4);
    return cloud;
  }
}

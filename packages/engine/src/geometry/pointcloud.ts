/**
 * Particle layout, one record per particle (all float32):
 *
 *   [0..2] position x, y, z   model space, y up
 *   [3..5] unit normal        used for lighting; particles are lit like the surface they lie on
 *   [6]    tone               0..1 position within the material's gradient (e.g. petal base → rim)
 *   [7]    material           0 = petal, 1 = leaf / stem
 *   [8]    occlusion          0..1 ambient light reaching the particle (1 = fully open)
 */
export const STRIDE = 9;

export const Material = { Petal: 0, Foliage: 1 } as const;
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
}

export class PointCloudBuilder {
  readonly data: Float32Array;
  readonly surface: Float32Array;
  count = 0;
  theta0?: number;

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
    return cloud;
  }
}

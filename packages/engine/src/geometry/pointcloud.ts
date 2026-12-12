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
}

export class PointCloudBuilder {
  readonly data: Float32Array;
  count = 0;

  constructor(readonly capacity: number) {
    this.data = new Float32Array(capacity * STRIDE);
  }

  get full(): boolean {
    return this.count >= this.capacity;
  }

  push(x: number, y: number, z: number, nx: number, ny: number, nz: number, tone: number, material: Material, occlusion: number): void {
    if (this.count >= this.capacity) return;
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
    return { data, count: this.count, bounds: { radius, yMin, yMax } };
  }
}

import { describe, expect, it } from 'vitest';
import {
  color, createRose, FrameLoop, gaussian, layoutScene, MaskField, mulberry32, readability,
  rotationYawPitch, rosePoint, roseFrame, sampleSurface, STRIDE, themePalette, transform, THETA_MAX,
  Sprinkles, SPRINKLE_DEFAULTS, sprinkleBounds,
  BLOOM_DEFAULTS, BloomCycle, bloomBounds, bloomHeadPoint, bloomLevel, petalOpenness,
  type ParametricSurface, type Scheduler,
  createFlower, createLily, createDandelion, createSunflower, createSucculents, createChristmasTree, resolvePalette, Material, GrowCycle, GROW, flowerKind, sprinklesFor,
} from '../src/index';
import { _tepalForTest } from '../src/shapes/lily';

describe('random', () => {
  it('is deterministic per seed and uniform in [0, 1)', () => {
    const a = mulberry32(42), b = mulberry32(42);
    let sum = 0;
    for (let i = 0; i < 10000; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      sum += x;
    }
    expect(sum / 10000).toBeCloseTo(0.5, 1);
  });

  it('gaussian has zero mean and unit variance', () => {
    const r = mulberry32(1);
    let s = 0, s2 = 0;
    const n = 20000;
    for (let i = 0; i < n; i++) { const g = gaussian(r); s += g; s2 += g * g; }
    expect(Math.abs(s / n)).toBeLessThan(0.03);
    expect(s2 / n).toBeCloseTo(1, 1);
  });
});

describe('rotation', () => {
  it('is orthonormal and preserves length', () => {
    const m = rotationYawPitch(0.7, 0.3);
    const out = [0, 0, 0];
    for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.3, -0.5, 0.8]]) {
      transform(m, v[0], v[1], v[2], out);
      expect(Math.hypot(...out)).toBeCloseTo(Math.hypot(...v), 5);
    }
    // columns are mutually orthogonal
    const col = (i: number) => [m[i * 3], m[i * 3 + 1], m[i * 3 + 2]];
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    expect(dot(col(0), col(1))).toBeCloseTo(0, 6);
    expect(dot(col(0), col(2))).toBeCloseTo(0, 6);
    expect(dot(col(1), col(2))).toBeCloseTo(0, 6);
  });

  it('yaw alone keeps the vertical axis fixed', () => {
    const out = [0, 0, 0];
    transform(rotationYawPitch(1.234, 0), 0, 1, 0, out);
    expect(out[0]).toBeCloseTo(0, 6);
    expect(out[1]).toBeCloseTo(1, 6);
    expect(out[2]).toBeCloseTo(0, 6);
  });
});

describe('color', () => {
  it('parses hex and rgb() forms', () => {
    expect(color.parseColor('#ff0000')).toEqual([1, 0, 0, 1]);
    expect(color.parseColor('#fff')?.slice(0, 3)).toEqual([1, 1, 1]);
    const rgba = color.parseColor('rgba(0, 128, 255, 0.5)')!;
    expect(rgba[1]).toBeCloseTo(128 / 255, 5);
    expect(rgba[3]).toBeCloseTo(0.5, 5);
    expect(color.parseColor('nonsense')).toBeNull();
  });

  it('computes WCAG contrast', () => {
    expect(color.contrast([0, 0, 0], [1, 1, 1])).toBeCloseTo(21, 3);
    expect(color.contrast([0.5, 0.5, 0.5], [0.5, 0.5, 0.5])).toBeCloseTo(1, 6);
  });

  it('round-trips through OKLCH', () => {
    for (const c of [[0.8, 0.4, 0.5], [0.12, 0.12, 0.12], [0.3, 0.7, 0.4]] as [number, number, number][]) {
      const [L, C, h] = color.srgbToOklch(c);
      const back = color.oklchToSrgb(L, C, h);
      for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(c[i], 3);
    }
  });

  it('brings out-of-gamut OKLCH colors into sRGB', () => {
    const c = color.oklchToSrgb(0.7, 0.4, 150);
    for (const v of c) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
  });
});

describe('palette', () => {
  const dark = color.parseColor('#1f1f1f')!;
  const light = color.parseColor('#ffffff')!;

  it('uses lighter pastels on dark themes and deeper ones on light themes', () => {
    const d = themePalette(dark), l = themePalette(light);
    expect(d.dark).toBe(true);
    expect(l.dark).toBe(false);
    expect(color.luminance(d.petalBase)).toBeGreaterThan(color.luminance(dark));
    expect(color.luminance(l.petalBase)).toBeLessThan(color.luminance(light));
  });

  it('keeps pastel chroma low', () => {
    for (const bg of [dark, light]) {
      const p = themePalette(bg);
      expect(color.srgbToOklch(p.petalBase)[1]).toBeLessThan(0.1);
    }
  });

  it('reports contrast loss that grows with opacity', () => {
    const p = themePalette(dark);
    const text = [{ name: 'Text', color: color.parseColor('#cccccc')! }];
    const lo = readability(text, dark, p, 0.2)[0], hi = readability(text, dark, p, 0.8)[0];
    expect(lo.worst).toBeLessThanOrEqual(lo.original);
    expect(hi.worst).toBeLessThan(lo.worst);
  });
});

describe('surface sampling', () => {
  it('is uniform by area on a non-uniformly parameterised surface', () => {
    // unit square with x = u², so area per du grows with u; uniform-by-area means x is uniform
    const s: ParametricSurface = { u: [0, 1], v: [0, 1], point: (u, v, o) => { o[0] = u * u; o[1] = v; o[2] = 0; } };
    const bins = new Array(4).fill(0);
    const n = sampleSurface(s, 20000, mulberry32(3), (smp) => { bins[Math.min(3, Math.floor(smp.p[0] * 4))]++; });
    expect(n).toBe(20000);
    for (const b of bins) expect(b / 20000).toBeCloseTo(0.25, 1);
  });

  it('is uniform by area for small sample counts too (single bound)', () => {
    const s: ParametricSurface = { u: [0, 1], v: [0, 1], point: (u, v, o) => { o[0] = u * u; o[1] = v; o[2] = 0; } };
    const bins = new Array(4).fill(0);
    const n = sampleSurface(s, 4000, mulberry32(5), (smp) => { bins[Math.min(3, Math.floor(smp.p[0] * 4))]++; });
    expect(n).toBe(4000);
    for (const b of bins) expect(b / 4000).toBeCloseTo(0.25, 1);
  });

  it('uses exact derivatives when the surface provides them, with the same result', () => {
    // the same surface with and without `frame`: identical area weighting, so the same spread
    const point = (u: number, v: number, o: Float64Array) => { o[0] = u * u; o[1] = v; o[2] = 0; };
    const exact: ParametricSurface = { u: [0, 1], v: [0, 1], point,
      frame: (u, v, p, pu, pv) => { point(u, v, p); pu[0] = 2 * u; pu[1] = 0; pu[2] = 0; pv[0] = 0; pv[1] = 1; pv[2] = 0; } };
    const bins = new Array(4).fill(0);
    sampleSurface(exact, 20000, mulberry32(3), (smp) => {
      expect(smp.p[1]).toBeCloseTo(smp.v, 12);
      bins[Math.min(3, Math.floor(smp.p[0] * 4))]++;
    });
    for (const b of bins) expect(b / 20000).toBeCloseTo(0.25, 1);
  });
});

describe('rose', () => {
  it('roseFrame gives the rose point and its exact derivatives', () => {
    const p = new Float64Array(3), px = new Float64Array(3), pt = new Float64Array(3);
    const q = new Float64Array(3), a = new Float64Array(3), b = new Float64Array(3);
    const rng = mulberry32(11), h = 1e-6;
    for (let i = 0; i < 500; i++) {
      const x = 0.02 + 0.96 * rng();
      // the middle of a petal, away from the seams where the outline restarts
      const t = (2 * Math.PI * (Math.floor(rng() * 50) - 4 + 0.1 + 0.8 * rng())) / 3.6;
      roseFrame(x, t, p, px, pt);
      rosePoint(x, t, q);
      for (let k = 0; k < 3; k++) expect(p[k]).toBeCloseTo(q[k], 12);
      rosePoint(x + h, t, a); rosePoint(x - h, t, b);
      for (let k = 0; k < 3; k++) expect(px[k]).toBeCloseTo((a[k] - b[k]) / (2 * h), 5);
      rosePoint(x, t + h, a); rosePoint(x, t - h, b);
      for (let k = 0; k < 3; k++) expect(pt[k]).toBeCloseTo((a[k] - b[k]) / (2 * h), 5);
    }
  });

  it('evaluates Nylander\'s surface to finite points', () => {
    const out = [0, 0, 0];
    for (let i = 0; i <= 100; i++) {
      rosePoint(i / 100, -2 * Math.PI + (i / 100) * (THETA_MAX + 2 * Math.PI), out);
      for (const v of out) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('is deterministic, exact in count and within its bounds', () => {
    const a = createRose({ particles: 20000, seed: 5 });
    const b = createRose({ particles: 20000, seed: 5 });
    expect(a.count).toBe(20000);
    expect(a.data).toEqual(b.data);
    const { radius, yMin, yMax } = a.bounds;
    for (let i = 0; i < a.count; i++) {
      const o = i * STRIDE;
      const [x, y, z] = [a.data[o], a.data[o + 1], a.data[o + 2]];
      expect(Math.hypot(x, z)).toBeLessThanOrEqual(radius + 1e-5);
      expect(y).toBeGreaterThanOrEqual(yMin - 1e-5);
      expect(y).toBeLessThanOrEqual(yMax + 1e-5);
      const nl = Math.hypot(a.data[o + 3], a.data[o + 4], a.data[o + 5]);
      expect(nl).toBeCloseTo(1, 2);
    }
  });

  it('changes with the seed', () => {
    expect(createRose({ particles: 5000, seed: 1 }).data).not.toEqual(createRose({ particles: 5000, seed: 2 }).data);
  });
});

describe('lily', () => {
  it('tepal frame gives the point and its exact derivatives', () => {
    const t = _tepalForTest();
    const p = new Float64Array(3), pu = new Float64Array(3), pv = new Float64Array(3);
    const q = new Float64Array(3), a = new Float64Array(3), b = new Float64Array(3);
    const rng = mulberry32(4), h = 1e-6;
    for (let i = 0; i < 500; i++) {
      const u = 0.02 + 0.96 * rng(), v = -0.98 + 1.96 * rng();
      t.frame!(u, v, p, pu, pv);
      t.point(u, v, q);
      for (let k = 0; k < 3; k++) expect(p[k]).toBeCloseTo(q[k], 12);
      t.point(u + h, v, a); t.point(u - h, v, b);
      for (let k = 0; k < 3; k++) expect(pu[k]).toBeCloseTo((a[k] - b[k]) / (2 * h), 5);
      t.point(u, v + h, a); t.point(u, v - h, b);
      for (let k = 0; k < 3; k++) expect(pv[k]).toBeCloseTo((a[k] - b[k]) / (2 * h), 5);
    }
  });

  it('is deterministic, exact in count, finite and within its bounds', () => {
    const a = createLily({ particles: 20000, seed: 5 });
    expect(a.count).toBe(20000);
    expect(a.data).toEqual(createLily({ particles: 20000, seed: 5 }).data);
    expect(a.surface).toBeUndefined();          // the lily doesn't bloom
    const { radius, yMin, yMax } = a.bounds;
    let petals = 0;
    for (let i = 0; i < a.count; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 9; k++) expect(Number.isFinite(a.data[o + k])).toBe(true);
      expect(Math.hypot(a.data[o], a.data[o + 2])).toBeLessThanOrEqual(radius + 1e-5);
      expect(a.data[o + 1]).toBeGreaterThanOrEqual(yMin - 1e-5);
      expect(a.data[o + 1]).toBeLessThanOrEqual(yMax + 1e-5);
      expect(Math.hypot(a.data[o + 3], a.data[o + 4], a.data[o + 5])).toBeCloseTo(1, 2);
      if (a.data[o + 7] === Material.Petal) petals++;
    }
    expect(petals / a.count).toBeGreaterThan(0.6);
  });

  it('is about the rose\'s size, so placement works the same for both', () => {
    const lily = createLily({ particles: 20000 }).bounds, rose = createRose({ particles: 20000 }).bounds;
    expect(lily.radius / rose.radius).toBeGreaterThan(0.85);
    expect(lily.radius / rose.radius).toBeLessThan(1.6);   // the lily's open flowers spread wider than the rose's head
    expect((lily.yMax - lily.yMin) / (rose.yMax - rose.yMin)).toBeGreaterThan(0.85);
    expect((lily.yMax - lily.yMin) / (rose.yMax - rose.yMin)).toBeLessThan(1.2);
  });

  it('without stem and leaves is all flowers and buds, and createFlower picks the kind', () => {
    const bare = createLily({ particles: 10000, stem: false, leaves: false });
    expect(bare.count).toBe(10000);
    expect(createFlower({ kind: 'lily', particles: 5000, seed: 3 }).data).toEqual(createLily({ particles: 5000, seed: 3 }).data);
    expect(createFlower({ particles: 5000, seed: 3 }).data).toEqual(createRose({ particles: 5000, seed: 3 }).data);
  });
});

describe('christmas tree', () => {
  it('is deterministic, exact in count, finite and within its bounds', () => {
    const a = createChristmasTree({ particles: 20000, seed: 5 });
    expect(a.count).toBe(20000);
    expect(a.data).toEqual(createChristmasTree({ particles: 20000, seed: 5 }).data);
    const { radius, yMin, yMax } = a.bounds;
    let ornaments = 0;
    for (let i = 0; i < a.count; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 9; k++) expect(Number.isFinite(a.data[o + k])).toBe(true);
      expect(Math.hypot(a.data[o], a.data[o + 2])).toBeLessThanOrEqual(radius + 1e-5);
      expect(a.data[o + 1]).toBeGreaterThanOrEqual(yMin - 1e-5);
      expect(a.data[o + 1]).toBeLessThanOrEqual(yMax + 1e-5);
      expect(Math.hypot(a.data[o + 3], a.data[o + 4], a.data[o + 5])).toBeCloseTo(1, 2);
      if (a.data[o + 7] === Material.Ornament) ornaments++;
    }
    // garland, baubles, lights, star and snow: a clear share, in red, gold and snow
    expect(ornaments / a.count).toBeGreaterThan(0.15);
    const tones = new Set<number>();
    for (let i = 0; i < a.count; i++) if (a.data[i * STRIDE + 7] === Material.Ornament) tones.add(a.data[i * STRIDE + 6]);
    expect(tones.size).toBe(3);
  });

  it('is about the rose\'s size, so placement works the same for both', () => {
    const t = createChristmasTree({ particles: 20000 }).bounds, rose = createRose({ particles: 20000 }).bounds;
    expect(t.radius / rose.radius).toBeGreaterThan(0.85);
    expect(t.radius / rose.radius).toBeLessThan(1.3);
    expect((t.yMax - t.yMin) / (rose.yMax - rose.yMin)).toBeGreaterThan(0.85);
    expect((t.yMax - t.yMin) / (rose.yMax - rose.yMin)).toBeLessThan(1.2);
  });

  it('grows from the bottom up in one front, everything at a height together, the star last', () => {
    const c = createChristmasTree({ particles: 20000, seed: 2 }), g = c.grow!, { yMin, yMax } = c.bounds;
    const bands = Array.from({ length: 5 }, () => ({ orn: 0, ornN: 0, all: 0, n: 0 }));
    let top = 0;
    for (let i = 0; i < c.count; i++) {
      const y = c.data[i * STRIDE + 1], t = g[i * 4];
      const b = bands[Math.min(4, Math.floor(((y - yMin) / (yMax - yMin)) * 5))];
      b.all += t; b.n++;
      if (c.data[i * STRIDE + 7] === Material.Ornament) { b.orn += t; b.ornN++; }
      if (y > yMax - 0.1) top = Math.max(top, t);
    }
    const mean = bands.map((b) => b.all / b.n);
    for (let k = 1; k < 5; k++) expect(mean[k]).toBeGreaterThan(mean[k - 1] + 0.1);
    // decorations come in with the pine at their height, not in a later pass
    for (const b of bands) if (b.ornN > 50) expect(Math.abs(b.orn / b.ornN - b.all / b.n)).toBeLessThan(0.12);
    expect(top).toBeGreaterThan(0.95);
  });

  it('createFlower picks it', () => {
    expect(createFlower({ kind: 'christmas-tree', particles: 5000, seed: 3 }).data).toEqual(createChristmasTree({ particles: 5000, seed: 3 }).data);
    expect(flowerKind('christmas-tree')).toMatchObject({ turns: true, blooms: false, grows: true });
  });

  it('the palette has vivid ornament colors and snow, and a pine green richer than the leaves', () => {
    for (const bg of [[0.12, 0.12, 0.12], [1, 1, 1]] as const) {
      const p = themePalette([...bg]);
      const chroma = (c: number[]) => Math.max(...c) - Math.min(...c);
      expect(p.ornaments).toHaveLength(4);
      for (const c of p.ornaments.slice(0, 3)) expect(chroma(c)).toBeGreaterThan(chroma(p.petalBase));   // red, gold, blue
      expect(chroma(p.ornaments[3])).toBeLessThan(chroma(p.ornaments[0]) / 2);                           // snow: nearly white
      expect(chroma(p.pine)).toBeGreaterThan(chroma(p.leafBase));
    }
  });
});

describe('sunflower', () => {
  it('is deterministic, exact in count, finite and within its bounds, mostly petals and disc', () => {
    const a = createSunflower({ particles: 20000, seed: 5 });
    expect(a.count).toBe(20000);
    expect(a.data).toEqual(createSunflower({ particles: 20000, seed: 5 }).data);
    const { radius, yMin, yMax } = a.bounds;
    let petals = 0, seeds = 0;
    for (let i = 0; i < a.count; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 9; k++) expect(Number.isFinite(a.data[o + k])).toBe(true);
      expect(Math.hypot(a.data[o], a.data[o + 2])).toBeLessThanOrEqual(radius + 1e-5);
      expect(a.data[o + 1]).toBeGreaterThanOrEqual(yMin - 1e-5);
      expect(a.data[o + 1]).toBeLessThanOrEqual(yMax + 1e-5);
      expect(Math.hypot(a.data[o + 3], a.data[o + 4], a.data[o + 5])).toBeCloseTo(1, 2);
      if (a.data[o + 7] === Material.Petal) petals++;
      if (a.data[o + 7] === Material.Seed) seeds++;
    }
    expect(petals / a.count).toBeGreaterThan(0.4);
    expect(seeds / a.count).toBeGreaterThan(0.1);
  });

  it('is about the rose\'s size, so placement works the same for both', () => {
    const s = createSunflower({ particles: 20000 }).bounds, rose = createRose({ particles: 20000 }).bounds;
    expect(s.radius / rose.radius).toBeGreaterThan(0.85);
    expect(s.radius / rose.radius).toBeLessThan(1.3);
    expect((s.yMax - s.yMin) / (rose.yMax - rose.yMin)).toBeGreaterThan(0.85);
    expect((s.yMax - s.yMin) / (rose.yMax - rose.yMin)).toBeLessThan(1.2);
  });

  it('works without stem and leaves, and createFlower picks it', () => {
    expect(createSunflower({ particles: 10000, stem: false, leaves: false }).count).toBe(10000);
    expect(createFlower({ kind: 'sunflower', particles: 5000, seed: 3 }).data).toEqual(createSunflower({ particles: 5000, seed: 3 }).data);
  });

  it('is golden on every theme, unless the user chooses a hue or color; other flowers are unchanged', () => {
    const auto = { hue: 'auto' as const, saturation: 1 };
    for (const bg of ['#1f1f1f', '#ffffff', '#002b36']) {
      const [r, g, b] = resolvePalette(bg, auto, 'sunflower').petalBase;
      expect(r).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(b * 1.3);
      expect(resolvePalette(bg, auto, 'rose')).toEqual(resolvePalette(bg, auto));
    }
    const lilac = resolvePalette('#1f1f1f', { hue: 280, saturation: 1 }, 'sunflower').petalBase;
    expect(lilac[2]).toBeGreaterThan(lilac[1]);
    expect(resolvePalette('#1f1f1f', { ...auto, colors: { petalBase: '#ff0000' } }, 'sunflower').petalBase).toEqual([1, 0, 0]);
  });
});

describe('succulents', () => {
  it('is deterministic, exact in count, finite and within its bounds', () => {
    const a = createSucculents({ particles: 20000, seed: 5 });
    expect(a.count).toBe(20000);
    expect(a.data).toEqual(createSucculents({ particles: 20000, seed: 5 }).data);
    const { radius, yMin, yMax } = a.bounds;
    const seen = new Set<number>();
    for (let i = 0; i < a.count; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 9; k++) expect(Number.isFinite(a.data[o + k])).toBe(true);
      expect(Math.hypot(a.data[o], a.data[o + 2])).toBeLessThanOrEqual(radius + 1e-5);
      expect(a.data[o + 1]).toBeGreaterThanOrEqual(yMin - 1e-5);
      expect(a.data[o + 1]).toBeLessThanOrEqual(yMax + 1e-5);
      expect(Math.hypot(a.data[o + 3], a.data[o + 4], a.data[o + 5])).toBeCloseTo(1, 2);
      seen.add(a.data[o + 7]);
    }
    expect([...seen].sort()).toEqual([Material.Petal, Material.Foliage, Material.Ornament, Material.Pine, Material.Seed]);
  });

  it('is about as wide as the rose, and lower', () => {
    const s = createSucculents({ particles: 20000 }).bounds, rose = createRose({ particles: 20000 }).bounds;
    expect(s.radius / rose.radius).toBeGreaterThan(0.85);
    expect(s.radius / rose.radius).toBeLessThan(1.3);
    expect(s.yMax - s.yMin).toBeLessThan(rose.yMax - rose.yMin);
  });

  it('grows the bowl first, then the plants', () => {
    const c = createSucculents({ particles: 20000, seed: 2 }), g = c.grow!;
    let bowl = 0, plants = 0, plantN = 0;
    for (let i = 0; i < c.count; i++) {
      if (c.data[i * STRIDE + 7] === Material.Seed) bowl = Math.max(bowl, g[i * 4]);
      else { plants += g[i * 4]; plantN++; }
    }
    expect(bowl).toBeLessThan(0.3);
    expect(plants / plantN).toBeGreaterThan(0.4);
  });

  it('works without the bowl and pearls, and createFlower picks it', () => {
    const bare = createSucculents({ particles: 10000, stem: false, leaves: false });
    expect(bare.count).toBe(10000);
    for (let i = 0; i < bare.count; i++) expect(bare.data[i * STRIDE + 7]).not.toBe(Material.Seed);
    expect(createFlower({ kind: 'succulents', particles: 5000, seed: 3 }).data).toEqual(createSucculents({ particles: 5000, seed: 3 }).data);
  });
});

describe('dandelion', () => {
  it('is deterministic, exact in count, finite and within its bounds', () => {
    const a = createDandelion({ particles: 20000, seed: 5 });
    expect(a.count).toBe(20000);
    expect(a.data).toEqual(createDandelion({ particles: 20000, seed: 5 }).data);
    expect(a.surface).toBeUndefined();          // the dandelion doesn't bloom
    const { radius, yMin, yMax } = a.bounds;
    let seeds = 0;
    for (let i = 0; i < a.count; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 9; k++) expect(Number.isFinite(a.data[o + k])).toBe(true);
      expect(Math.hypot(a.data[o], a.data[o + 2])).toBeLessThanOrEqual(radius + 1e-5);
      expect(a.data[o + 1]).toBeGreaterThanOrEqual(yMin - 1e-5);
      expect(a.data[o + 1]).toBeLessThanOrEqual(yMax + 1e-5);
      expect(Math.hypot(a.data[o + 3], a.data[o + 4], a.data[o + 5])).toBeCloseTo(1, 2);
      if (a.data[o + 7] === Material.Petal) seeds++;
    }
    expect(seeds / a.count).toBeGreaterThan(0.6);
  });

  it('is about the rose\'s size, so placement works the same for both', () => {
    const d = createDandelion({ particles: 20000 }).bounds, rose = createRose({ particles: 20000 }).bounds;
    expect(d.radius / rose.radius).toBeGreaterThan(0.85);
    expect(d.radius / rose.radius).toBeLessThan(1.3);
    expect((d.yMax - d.yMin) / (rose.yMax - rose.yMin)).toBeGreaterThan(0.85);
    expect((d.yMax - d.yMin) / (rose.yMax - rose.yMin)).toBeLessThan(1.2);
  });

  it('opens its seeds last: the parachutes arrive after the stem and leaves', () => {
    const c = createDandelion({ particles: 20000, seed: 2 }), g = c.grow!;
    let seeds = 0, seedN = 0, green = 0, greenN = 0;
    for (let i = 0; i < c.count; i++) {
      if (c.data[i * STRIDE + 7] === Material.Petal) { seeds += g[i * 4]; seedN++; } else { green += g[i * 4]; greenN++; }
    }
    expect(seeds / seedN).toBeGreaterThan(green / greenN + 0.3);
  });

  it('without stem and leaves is all seed head, and createFlower picks the kind', () => {
    expect(createDandelion({ particles: 10000, stem: false, leaves: false }).count).toBe(10000);
    expect(createFlower({ kind: 'dandelion', particles: 5000, seed: 3 }).data).toEqual(createDandelion({ particles: 5000, seed: 3 }).data);
  });
});

describe.each(['rose', 'lily', 'dandelion', 'sunflower', 'succulents', 'christmas-tree'] as const)('%s growth', (kind) => {
  const cloud = createFlower({ kind, particles: 20000, seed: 2 });
  const g = cloud.grow!;

  it('gives every particle a growth time in 0..1, the last arriving at 1', () => {
    expect(g.length).toBe(cloud.count * 4);
    let max = 0;
    for (let i = 0; i < cloud.count; i++) {
      expect(g[i * 4]).toBeGreaterThanOrEqual(0);
      expect(g[i * 4]).toBeLessThanOrEqual(1);
      for (let k = 1; k < 4; k++) expect(Number.isFinite(g[i * 4 + k])).toBe(true);
      max = Math.max(max, g[i * 4]);
    }
    expect(max).toBeCloseTo(1, 5);
  });

  it('grows from the ground up: the plant near the ground first, the flower last', () => {
    let low = 0, lowN = 0, petals = 0, petalN = 0;
    for (let i = 0; i < cloud.count; i++) {
      const y = cloud.data[i * STRIDE + 1];
      const m = cloud.data[i * STRIDE + 7], green = m === Material.Foliage || m === Material.Pine;
      if (y < cloud.bounds.yMin + 0.5 && green) { low += g[i * 4]; lowN++; }   // the plant near the ground
      if (!green) { petals += g[i * 4]; petalN++; }   // the flower: petals, seeds or ornaments
    }
    if (kind !== 'succulents') expect(low / lowN).toBeLessThan(0.25);   // its lowest green is the trailing pearls
    // the tree's decorations rise with the pine, the succulents' bowl comes first (see their own growth tests)
    if (kind !== 'christmas-tree' && kind !== 'succulents') expect(petals / petalN).toBeGreaterThan(0.5);
  });
});

describe('lily growth', () => {
  const cloud = createLily({ particles: 20000, seed: 2 });
  const g = cloud.grow!;

  it('opens each flower from its centre: a petal particle grows later the farther it is from its anchor', () => {
    let near = 0, nearN = 0, far = 0, farN = 0;
    for (let i = 0; i < cloud.count; i++) {
      if (cloud.data[i * STRIDE + 7] !== Material.Petal) continue;
      const d = Math.hypot(cloud.data[i * STRIDE] - g[i * 4 + 1], cloud.data[i * STRIDE + 1] - g[i * 4 + 2], cloud.data[i * STRIDE + 2] - g[i * 4 + 3]);
      if (d < 0.2) { near += g[i * 4]; nearN++; } else if (d > 0.5) { far += g[i * 4]; farN++; }
    }
    expect(far / farN).toBeGreaterThan(near / nearN + 0.1);
  });

  it('every kind grows and turns, only the rose blooms', () => {
    expect(flowerKind('lily')).toMatchObject({ turns: true, blooms: false, grows: true });
    expect(flowerKind('rose')).toMatchObject({ turns: true, blooms: true, grows: true });
    expect(flowerKind('dandelion')).toMatchObject({ turns: true, blooms: false, grows: true });
    expect(flowerKind(undefined)).toBe(flowerKind('rose'));
    expect(sprinklesFor('lily', { amount: 2 }).amount).toBeCloseTo(0.6);   // the lily lets fall only a few
    expect(sprinklesFor('rose', { amount: 2, fallSpeed: 0.3 })).toEqual({ amount: 2, fallSpeed: 0.3 });
    expect(sprinklesFor('dandelion', { amount: 2, fallSpeed: 0.3 }).fallSpeed).toBeCloseTo(0.12);   // seeds drift down slowly
  });

  it('the rose keeps its bloom surface while it grows', () => {
    const rose = createRose({ particles: 5000 });
    expect(rose.surface).toBeDefined();
    expect(rose.grow).toBeDefined();
  });

  it('the growth clock grows, holds, withdraws, rests and grows again, continuously', () => {
    const c = new GrowCycle();
    const full = 1 + GROW.FADE;
    const at = (s: number) => { c.restart(); for (let t = 0; t < s - 1e-9; t += 0.05) c.step(0.05); return c.clock; };
    expect(at(0)).toBe(0);
    expect(at(GROW.SECONDS / 2)).toBeCloseTo(0.5, 2);                          // growing
    expect(at(GROW.SECONDS * full + GROW.HOLD / 2)).toBeCloseTo(full, 5);       // holding in flower
    expect(at(GROW.SECONDS * full + GROW.HOLD + GROW.WITHDRAW / 2)).toBeCloseTo(full / 2, 1);   // withdrawing
    expect(at(GrowCycle.CYCLE - GROW.REST / 2)).toBe(0);                        // bare, resting
    expect(at(GrowCycle.CYCLE + GROW.SECONDS / 2)).toBeCloseTo(0.5, 1);         // and again
    expect(c.cycling).toBe(true);
  });

  it('finish() holds the grown plant; setting the clock holds it there', () => {
    const c = new GrowCycle();
    c.finish();
    c.step(100);
    expect(c.done).toBe(true);
    expect(c.cycling).toBe(false);
    c.clock = 0.4;
    c.step(5);
    expect(c.clock).toBeCloseTo(0.4, 6);
    c.restart();
    expect(c.cycling).toBe(true);
  });

  it('sprinkles fall only from parts already grown: a few while growing, more in flower', () => {
    const count = (clock: number) => {
      const s = new Sprinkles(cloud, { ...SPRINKLE_DEFAULTS, enabled: true }, 1);
      for (let k = 0; k < 60; k++) s.step(0.1, 0, undefined, clock);
      return s.count;
    };
    expect(count(0)).toBe(0);                                  // bare ground
    const growing = count(0.6), grown = count(1 + GROW.FADE);
    expect(growing).toBeGreaterThan(0);                        // off the grown leaves
    expect(grown).toBeGreaterThan(growing);
  });
});

describe('layoutScene', () => {
  it('contains every projected particle at every yaw', () => {
    const cloud = createRose({ particles: 8000 });
    const stage = { w: 1200, h: 800 };
    const camera = { elevation: 0.36, distance: 4.2 };
    const { pivot, unitPx, box } = layoutScene(stage, cloud.bounds, { x: 0.5, y: 0.5, size: 0.4 }, camera);
    const out = [0, 0, 0];
    for (let k = 0; k < 16; k++) {
      const m = rotationYawPitch((k / 16) * 2 * Math.PI, camera.elevation);
      for (let i = 0; i < cloud.count; i += 7) {
        const o = i * STRIDE;
        transform(m, cloud.data[o], cloud.data[o + 1], cloud.data[o + 2], out);
        const persp = camera.distance / (camera.distance - out[2]);
        const sx = pivot[0] + out[0] * persp * unitPx, sy = pivot[1] - out[1] * persp * unitPx;
        expect(sx).toBeGreaterThanOrEqual(box.x - 1);
        expect(sx).toBeLessThanOrEqual(box.x + box.w + 1);
        expect(sy).toBeGreaterThanOrEqual(box.y - 1);
        expect(sy).toBeLessThanOrEqual(box.y + box.h + 1);
      }
    }
  });
});

/** Scheduler with a manual clock; animation frames fire on the next timer tick. */
function fakeScheduler() {
  let t = 0, nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const rafs = new Map<number, (t: number) => void>();
  const s: Scheduler & { advance(ms: number): void; wakeups: number } = {
    wakeups: 0,
    now: () => t,
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimeout: (id) => { timers.delete(id as number); },
    requestAnimationFrame: (fn) => { const id = nextId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: (id) => { rafs.delete(id as number); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        // display refresh at 120 Hz: rAF callbacks run on the next vsync
        const vsync = Math.ceil((t + 1e-9) / (1000 / 120)) * (1000 / 120);
        const timer = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        const next = Math.min(timer ? timer[1].at : Infinity, rafs.size ? vsync : Infinity);
        if (next > end) break;
        t = next;
        if (timer && timer[1].at === next) { timers.delete(timer[0]); s.wakeups++; timer[1].fn(); continue; }
        const due = [...rafs.entries()];
        rafs.clear();
        for (const [, fn] of due) { s.wakeups++; fn(t); }
      }
      t = end;
    },
  };
  return s;
}

describe('FrameLoop', () => {
  it('holds the frame-rate cap without waking at the display rate', () => {
    const sched = fakeScheduler();
    let frames = 0, time = 0;
    const loop = new FrameLoop((dt) => { frames++; time += dt; }, 20, sched);
    loop.start();
    sched.advance(10_000);
    expect(frames).toBeGreaterThanOrEqual(195);
    expect(frames).toBeLessThanOrEqual(201);
    expect(time).toBeCloseTo(10, 0);
    expect(sched.wakeups).toBeLessThan(frames * 2 + 5);   // one timer + one rAF per frame
  });

  it('stops completely while paused and resumes without a time jump', () => {
    const sched = fakeScheduler();
    const dts: number[] = [];
    const loop = new FrameLoop((dt) => dts.push(dt), 20, sched);
    loop.start();
    sched.advance(1000);
    loop.setPaused('hidden', true);
    const n = dts.length, w = sched.wakeups;
    sched.advance(5000);
    expect(dts.length).toBe(n);
    expect(sched.wakeups).toBe(w);
    expect(loop.pauseReasons).toEqual(['hidden']);
    loop.setPaused('hidden', false);
    sched.advance(1000);
    expect(Math.max(...dts.slice(n))).toBeLessThan(0.1);
  });
});

describe('MaskField', () => {
  it('eases toward text smoothly and settles', () => {
    const m = new MaskField(8, 2);
    m.resize(320, 160);
    m.setRects([{ x: 80, y: 40, w: 160, h: 20 }]);
    const center = Math.floor(50 / 8) * m.cols + Math.floor(160 / 8);
    expect(m.data[center]).toBe(0);
    const seen: number[] = [];
    for (let i = 0; i < 40 && m.step(0.05); i++) seen.push(m.data[center]);
    expect(seen.length).toBeGreaterThan(5);                    // gradual, not a jump
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    const ref = new MaskField(8, 2);
    ref.resize(320, 160);
    ref.setRects([{ x: 80, y: 40, w: 160, h: 20 }], true);
    expect(seen[0]).toBeLessThan(ref.data[center] / 2);
    expect(Math.abs(m.data[center] - ref.data[center])).toBeLessThanOrEqual(1);
    expect(m.step(0.05)).toBe(false);                          // settled: no further work
    expect(m.data[0]).toBe(0);                                 // far corner untouched
  });

  it('can apply immediately', () => {
    const m = new MaskField();
    m.resize(100, 100);
    m.setRects([{ x: 0, y: 0, w: 100, h: 100 }], true);
    expect(m.data[Math.floor(m.data.length / 2)]).toBe(255);
  });
});

describe('Sprinkles', () => {
  const cloud = createRose({ particles: 20000, seed: 3 });
  const run = (seconds: number, opts = {}) => {
    const s = new Sprinkles(cloud, { ...SPRINKLE_DEFAULTS, enabled: true, ...opts }, 9);
    for (let t = 0; t < seconds; t += 0.05) s.step(0.05, t * 0.2);
    return s;
  };

  it('is deterministic and reaches a steady population', () => {
    const a = run(10), b = run(10);
    expect(a.count).toBe(b.count);
    expect(Array.from(a.data.subarray(0, a.count * STRIDE))).toEqual(Array.from(b.data.subarray(0, b.count * STRIDE)));
    // ~45/s for ~6 s, minus those faded at the bounds
    expect(a.count).toBeGreaterThan(120);
    expect(a.count).toBeLessThan(400);
    expect(run(10, { amount: 2 }).count).toBeGreaterThan(a.count * 1.6);
  });

  it('stays inside the drawing bounds, with weights that fade within [0, 2]', () => {
    const s = run(12);
    const b = sprinkleBounds(cloud.bounds);
    for (let i = 0; i < s.count; i++) {
      const o = i * STRIDE;
      expect(Math.hypot(s.data[o], s.data[o + 2])).toBeLessThanOrEqual(b.radius);
      expect(s.data[o + 1]).toBeGreaterThanOrEqual(b.yMin);
      expect(s.data[o + 8]).toBeGreaterThan(0);
      expect(s.data[o + 8]).toBeLessThanOrEqual(2);
    }
    // some glint brighter than the rest
    let bright = 0;
    for (let i = 0; i < s.count; i++) if (s.data[i * STRIDE + 8] > 1.1) bright++;
    expect(bright).toBeGreaterThan(0);
    expect(bright / s.count).toBeLessThan(0.35);
  });

  it('falls: sprinkles end up below where they were born', () => {
    const s = run(12);
    let below = 0;
    for (let i = 0; i < s.count; i++) if (s.data[i * STRIDE + 1] < cloud.bounds.yMax - 0.4) below++;
    expect(below / s.count).toBeGreaterThan(0.8);
  });

  it('some sprinkles flick upward before falling, and stay below the top of the drawing area', () => {
    const sp = new Sprinkles(cloud, { ...SPRINKLE_DEFAULTS, enabled: true, amount: 4 }, 9);
    sp.step(0.25, 0);                                   // one batch …
    const born = Array.from({ length: sp.count }, (_, i) => sp.data[i * STRIDE + 1]);
    sp.setOptions({ ...SPRINKLE_DEFAULTS, enabled: true, amount: 0 });
    for (let t = 0; t < 0.8; t += 0.05) sp.step(0.05, 0);   // … followed for 0.8 s, nothing new spawns
    const top = sprinkleBounds(cloud.bounds).yMax;
    let rose = 0;
    for (let i = 0; i < born.length; i++) {
      const y = sp.data[i * STRIDE + 1];
      expect(y).toBeLessThanOrEqual(top);
      if (y > born[i] + 0.05) rose++;
    }
    expect(born.length).toBeGreaterThan(20);
    expect(rose / born.length).toBeGreaterThan(0.15);
    expect(rose / born.length).toBeLessThan(0.5);
  });

  it('turns off completely', () => {
    const s = run(5);
    s.setOptions({ ...SPRINKLE_DEFAULTS, enabled: false });
    s.step(0.05, 0);
    expect(s.count).toBe(0);
  });
});

describe('rose details', () => {
  it('veins and tones off reproduce the classic rose exactly', () => {
    const a = createRose({ particles: 8000, seed: 2 });
    const b = createRose({ particles: 8000, seed: 2, veins: 0, variation: 0 });
    expect(b.data).toEqual(a.data);
    expect(createRose({ particles: 8000, seed: 2, veins: 0.5, variation: 0.6 }).data).not.toEqual(a.data);
  });
});

describe('blooming', () => {
  const cloud = createRose({ particles: 20000, seed: 3 });
  const s = cloud.surface!, t0 = cloud.theta0!;
  const opts = { ...BLOOM_DEFAULTS, enabled: true };

  it('records surface coordinates for every head particle and none elsewhere', () => {
    let head = 0;
    for (let i = 0; i < cloud.count; i++) {
      const isHead = s[i * 3] >= 0;
      expect(isHead).toBe(cloud.data[i * STRIDE + 7] === 0);
      if (isHead) head++;
    }
    expect(head).toBeGreaterThan(cloud.count * 0.7);
  });

  it('at full bloom the deformed surface is exactly the generated rose', () => {
    const p = [0, 0, 0];
    let worst = 0;
    for (let i = 0; i < cloud.count; i += 13) {
      if (s[i * 3] < 0) continue;
      bloomHeadPoint(s[i * 3], s[i * 3 + 1], 1, t0, p);
      const o = i * STRIDE, j = s[i * 3 + 2];
      // stored position = surface point + normal · grain offset
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(p[k] + cloud.data[o + 3 + k] * j - cloud.data[o + k]));
    }
    expect(worst).toBeLessThan(1e-5);
  });

  it('opens outer petals first', () => {
    for (const level of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      expect(petalOpenness(level, t0, t0)).toBeGreaterThanOrEqual(petalOpenness(level, THETA_MAX, t0));
    }
    expect(petalOpenness(0.6, t0, t0)).toBe(1);                 // outermost petal already open …
    expect(petalOpenness(0.6, THETA_MAX, t0)).toBeLessThan(0.3); // … while the centre is still unfolding
    expect(petalOpenness(0, t0, t0)).toBe(0);
    expect(petalOpenness(1, THETA_MAX, t0)).toBe(1);
  });

  it('moves particles continuously: small steps in bloom are small steps in space', () => {
    const p = [0, 0, 0], q = [0, 0, 0];
    let worst = 0;
    for (let level = 0; level < 1; level += 0.01) {
      for (let i = 0; i < cloud.count; i += 97) {
        if (s[i * 3] < 0) continue;
        bloomHeadPoint(s[i * 3], s[i * 3 + 1], level, t0, p);
        bloomHeadPoint(s[i * 3], s[i * 3 + 1], level + 0.01, t0, q);
        worst = Math.max(worst, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
      }
    }
    expect(worst).toBeLessThan(0.06);   // the head is ~2 units across
  });

  it('closes into a compact bud inside the layout bounds', () => {
    const p = [0, 0, 0];
    const all = bloomBounds(cloud);
    let r = 0;
    for (let i = 0; i < cloud.count; i++) {
      if (s[i * 3] < 0) continue;
      bloomHeadPoint(s[i * 3], s[i * 3 + 1], 0, t0, p);
      r = Math.max(r, Math.hypot(p[0], p[2]));
      expect(p[1]).toBeLessThanOrEqual(all.yMax + 0.02);
    }
    expect(r).toBeLessThan(cloud.bounds.radius * 0.45);
  });

  it('cycles bud → open → hold → bud with eased, seamless turns', () => {
    expect(bloomLevel(0, opts)).toBeCloseTo(opts.min, 6);
    expect(bloomLevel(26 / 60, opts)).toBeCloseTo(opts.max, 6);
    expect(bloomLevel(30 / 60, opts)).toBe(opts.max);          // resting in full bloom
    expect(bloomLevel(0.9999, opts)).toBeCloseTo(opts.min, 4);  // wraps back to the bud
    let worst = 0, prev = bloomLevel(0, opts);
    for (let ph = 0.0005; ph <= 1; ph += 0.0005) { const l = bloomLevel(ph, opts); worst = Math.max(worst, Math.abs(l - prev)); prev = l; }
    expect(worst).toBeLessThan(0.002);
    // swapped or out-of-range limits are tolerated
    expect(bloomLevel(0, { ...opts, min: 0.9, max: 0.2 })).toBeCloseTo(0.2, 6);
  });

  it('is fully static when off, and keeps its place when the duration changes', () => {
    const c = new BloomCycle({ ...BLOOM_DEFAULTS, enabled: false });
    c.step(10);
    expect(c.level).toBe(1);
    const on = new BloomCycle(opts);
    for (let i = 0; i < 100; i++) on.step(0.1);
    const phase = on.phase;
    on.options = { ...opts, cycleSeconds: 120 };
    expect(on.phase).toBe(phase);
    expect(phase).toBeCloseTo(10 / 60, 6);
  });

  it('sprinkles fall less while the flower is closed', () => {
    const run = (bloom: number) => {
      const sp = new Sprinkles(cloud, { ...SPRINKLE_DEFAULTS, enabled: true }, 9);
      for (let t = 0; t < 10; t += 0.05) sp.step(0.05, t * 0.2, bloom);
      return sp.count;
    };
    expect(run(0)).toBeLessThan(run(1) * 0.6);
  });

  it('larger leaves keep the rest of the rose and the same leaf grain density', () => {
    const a = createRose({ particles: 20000, seed: 3, leafSize: 1 });
    expect(a.data).toEqual(cloud.data);
    const b = createRose({ particles: 20000, seed: 3, leafSize: 1.2 });
    // foliage = stem + sepals + leaves; only the leaves grow (1.2² more area, same density)
    const foliage = (c: typeof a) => { let n = 0; for (let i = 0; i < c.count; i++) if (c.data[i * STRIDE + 7] === 1) n++; return n; };
    expect(foliage(b) / foliage(a)).toBeGreaterThan(1.15);
  });

  it('a curved stem with thorns keeps the particle count, and both are off for the classic rose', () => {
    const plain = createRose({ particles: 20000, seed: 3, stemCurve: 0, thorns: 0 });
    expect(plain.data).toEqual(cloud.data);
    const curved = createRose({ particles: 20000, seed: 3, stemCurve: 1, thorns: 3 });
    expect(curved.count).toBe(20000);
    const foliage = (c: typeof plain) => { let n = 0; for (let i = 0; i < c.count; i++) if (c.data[i * STRIDE + 7] === 1) n++; return n; };
    expect(foliage(curved)).toBeGreaterThan(foliage(plain));   // the thorns' grain
    let maxX = 0;
    for (let i = 0; i < curved.count; i++) if (curved.data[i * STRIDE + 1] < -1.2) maxX = Math.max(maxX, Math.abs(curved.data[i * STRIDE]));
    expect(maxX).toBeGreaterThan(0.15);                          // the stem bends visibly
  });
});

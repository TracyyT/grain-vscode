import { describe, expect, it } from 'vitest';
import {
  color, createRose, FrameLoop, gaussian, layoutScene, MaskField, mulberry32, readability,
  rotationYawPitch, rosePoint, sampleSurface, STRIDE, themePalette, transform, THETA_MAX,
  type ParametricSurface, type Scheduler,
} from '../src/index';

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
});

describe('rose', () => {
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

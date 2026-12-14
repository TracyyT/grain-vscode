import { FrameLoop, browserScheduler, type Scheduler } from './animation/loop';
import type { PointCloud } from './geometry/pointcloud';
import { parseColor, type RGB } from './math/color';
import { rotationYawPitch } from './math/mat3';
import { themePalette, type Palette } from './palette/palette';
import { MaskField } from './render/mask';
import { ParticleRenderer, type Rect } from './render/renderer';
import { layoutScene, type Camera, type Placement } from './scene';
import { createFlower, flowerKind, sprinklesFor, SHAPE_DEFAULTS, type ShapeOptions } from './shapes/flower';
import { GrowCycle } from './animation/grow';
import { Sprinkles, SPRINKLE_DEFAULTS, sprinkleBounds, type SprinkleOptions } from './effects/sprinkles';
import { BloomCycle, BLOOM_DEFAULTS, bloomBounds, type BloomOptions } from './animation/bloom';
import type { Bounds } from './geometry/pointcloud';

export interface GrainOptions {
  shape: ShapeOptions;
  placement: Placement;
  camera: Camera;
  motion: {
    /** Seconds for one full turn. */
    secondsPerTurn: number;
    /** 1 = counter-clockwise seen from above, −1 = clockwise. */
    direction: 1 | -1;
  };
  appearance: {
    /** Particle size in CSS px (fractions of a device pixel are rendered as reduced coverage). */
    pointSize: number;
    /** 'auto' uses the palette's suggestion for the theme. */
    opacity: number | 'auto';
    /** How quickly overlapping grain builds to full opacity, at a reference grain density (compensated for size). */
    exposure: number;
    hue: number | 'auto';
    saturation: number;
    /** Optional explicit colors (CSS), overriding the theme-derived palette. */
    colors?: Partial<Record<'petalBase' | 'petalRim' | 'leafBase' | 'leafTip', string>>;
  };
  fps: number;
  /** Glints that slip off the petal rims and fade as they fall. */
  sprinkles: SprinkleOptions;
  /** Continuous blooming: bud → open → rest → bud, while the flower keeps turning (flowers that can bloom). */
  bloom: BloomOptions;
  /** Fade particles behind text. */
  mask: { enabled: boolean; strength: number };
  /** The host's background color (read from the theme; never modified). */
  theme: { background: string };
  autoPause: { hidden: boolean; blur: boolean; reducedMotion: boolean };
}

export const DEFAULTS: GrainOptions = {
  shape: SHAPE_DEFAULTS,
  placement: { x: 0.8, y: 0.6, size: 0.36 },
  camera: { elevation: 0.36, distance: 4.2 },
  motion: { secondsPerTurn: 30, direction: 1 },
  appearance: { pointSize: 0.55, opacity: 'auto', exposure: 3, hue: 'auto', saturation: 1 },
  fps: 20,
  sprinkles: SPRINKLE_DEFAULTS,
  bloom: BLOOM_DEFAULTS,
  mask: { enabled: false, strength: 0.7 },
  theme: { background: '#1f1f1f' },
  autoPause: { hidden: true, blur: false, reducedMotion: true },
};

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

function merge<T>(base: T, patch: DeepPartial<T> | undefined): T {
  if (!patch) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    const b = out[k];
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && b && typeof b === 'object' ? merge(b, v as never) : v;
  }
  return out as T;
}

export interface GrainStats {
  fps: number;
  /** Average JavaScript time per frame, ms. */
  frameMs: number;
  particles: number;
  /** Time to generate the point cloud, ms. */
  generateMs: number;
  box: Rect;
  paused: string[];
}

/** Key light direction (model space): upper left, toward the viewer. */
export const DEFAULT_LIGHT: [number, number, number] = (() => { const l = [-0.45, 0.72, 0.52]; const n = Math.hypot(...l); return l.map((v) => v / n) as [number, number, number]; })();

/**
 * A rotating particle flower drawn into a transparent canvas inside `host`.
 * The canvas covers only the flower's screen box and ignores the pointer.
 * The host's own appearance is never changed.
 */
export class GrainView {
  options: GrainOptions;
  readonly canvas: HTMLCanvasElement;
  private renderer: ParticleRenderer;
  private cloud!: PointCloud;
  private palette!: Palette;
  private loop: FrameLoop;
  private mask = new MaskField();
  private sprinkles!: Sprinkles;
  private bloom!: BloomCycle;
  private growth = new GrowCycle();
  private grownKind = '';
  private openBounds: Bounds | null = null;
  private readonly pitchOnly = new Float32Array(9);
  private yaw = 0;
  private stage = { w: 1, h: 1 };
  private frameTimes: number[] = [];
  private frameMs = 0;
  private generateMs = 0;
  private cleanups: (() => void)[] = [];
  private disposed = false;

  constructor(readonly host: HTMLElement, options?: DeepPartial<GrainOptions>, scheduler: Scheduler = browserScheduler) {
    this.options = merge(DEFAULTS, options);
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    Object.assign(this.canvas.style, { position: 'absolute', left: '0', top: '0', width: '0', height: '0', pointerEvents: 'none' });
    host.insertBefore(this.canvas, host.firstChild);
    this.renderer = new ParticleRenderer(this.canvas);
    this.bloom = new BloomCycle(this.options.bloom);
    this.loop = new FrameLoop((dt) => this.frame(dt), this.options.fps, scheduler);
    this.regenerate();
    this.updatePalette();
    this.measure();

    const ro = new ResizeObserver(() => { this.measure(); this.draw(); });
    ro.observe(host);
    this.cleanups.push(() => ro.disconnect());
    const listen = (t: EventTarget, type: string, fn: () => void) => { t.addEventListener(type, fn); this.cleanups.push(() => t.removeEventListener(type, fn)); };
    const vis = () => this.loop.setPaused('hidden', this.options.autoPause.hidden && document.visibilityState === 'hidden');
    const focus = () => this.loop.setPaused('blur', this.options.autoPause.blur && !document.hasFocus());
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const motion = () => {
      const reduce = this.options.autoPause.reducedMotion && mq.matches;
      this.loop.setPaused('reduced-motion', reduce);
      if (reduce) this.growth.finish();   // no growing either: show the grown plant, held
      this.draw();
    };
    listen(document, 'visibilitychange', vis);
    listen(window, 'blur', focus);
    listen(window, 'focus', focus);
    listen(mq, 'change', motion);
    vis(); focus(); motion();
    this.loop.start();
    this.draw();
  }

  setOptions(patch: DeepPartial<GrainOptions>): void {
    const prev = this.options;
    this.options = merge(this.options, patch);
    if (JSON.stringify(prev.shape) !== JSON.stringify(this.options.shape)) this.regenerate();
    this.sprinkles.setOptions(sprinklesFor(this.options.shape.kind, this.options.sprinkles));
    this.bloom.options = this.options.bloom;
    if (prev.shape.kind !== this.options.shape.kind || JSON.stringify(prev.theme) !== JSON.stringify(this.options.theme) || JSON.stringify(prev.appearance) !== JSON.stringify(this.options.appearance)) this.updatePalette();
    this.loop.fps = this.options.fps;
    this.measure();
    this.draw();
  }

  /** Text rectangles in host CSS px (used when masking is enabled). */
  setTextRects(rects: readonly Rect[], immediate = false): void {
    this.mask.setRects(rects, immediate);
    if (immediate) this.draw();
  }

  /** Rotation angle in radians (for stills and tests). */
  setYaw(yaw: number): void { this.yaw = yaw; this.draw(); }

  /** Position in the bloom cycle, 0..1 (0 = bud; for stills and tests). */
  setBloomPhase(phase: number): void { this.bloom.phase = ((phase % 1) + 1) % 1; this.draw(); }

  /** Current bloom level: 0 = bud … 1 = fully open (1 when blooming is off). */
  get bloomLevel(): number { return this.blooming ? this.bloom.level : 1; }

  /** Whether the flower is blooming now: blooming is on and this kind of flower can bloom. */
  private get blooming(): boolean { return this.bloom.active && flowerKind(this.options.shape.kind).blooms; }

  /** Growth clock while the plant is still growing, else undefined. */
  private get growing(): number | undefined {
    return this.cloud.grow && !this.growth.done ? this.growth.clock : undefined;
  }

  /** Starts the growth cycle again from bare ground (for plants that grow; for previews). */
  regrow(): void { this.growth.restart(); this.draw(); }

  /** Holds the growth clock at 0 … 1 + FADE (for stills and tests; regrow() resumes the cycle). */
  setGrowth(clock: number): void { this.growth.clock = clock; this.draw(); }

  pause(on = true): void { this.loop.setPaused('manual', on); }

  get stats(): GrainStats {
    const t = this.frameTimes;
    const fps = t.length > 1 ? ((t.length - 1) * 1000) / (t[t.length - 1] - t[0]) : 0;
    return { fps, frameMs: this.frameMs, particles: this.cloud.count, generateMs: this.generateMs, box: this.layout().box, paused: this.loop.pauseReasons };
  }

  get colors(): Palette { return this.palette; }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loop.stop();
    for (const fn of this.cleanups.splice(0)) fn();
    this.renderer.dispose();
    this.canvas.remove();
  }

  // ---------------------------------------------------------------------------

  private regenerate(): void {
    const t0 = performance.now();
    this.cloud = createFlower(this.options.shape);
    // a growing plant starts from bare ground when it first appears, not each time a setting rebuilds it
    // a new kind of flower starts from its own best angle
    if (this.options.shape.kind !== this.grownKind) {
      this.grownKind = this.options.shape.kind;
      this.growth.restart();
      this.yaw = flowerKind(this.options.shape.kind).yaw;
    }
    this.generateMs = performance.now() - t0;
    this.renderer.setCloud(this.cloud);
    this.openBounds = null;
    this.sprinkles = new Sprinkles(this.cloud, sprinklesFor(this.options.shape.kind, this.options.sprinkles), this.options.shape.seed + 4);
  }

  private updatePalette(): void {
    this.palette = resolvePalette(this.options.theme.background, this.options.appearance, this.options.shape.kind);
  }

  private measure(): void {
    this.stage = { w: Math.max(1, this.host.clientWidth), h: Math.max(1, this.host.clientHeight) };
    this.mask.resize(this.stage.w, this.stage.h);
  }

  private layout() {
    // when blooming, the layout covers every stage of the cycle, so the flower never moves or clips
    const flower = this.blooming ? (this.openBounds ??= bloomBounds(this.cloud)) : this.cloud.bounds;
    const b = this.options.sprinkles.enabled ? sprinkleBounds(flower) : flower;
    return layoutScene(this.stage, b, this.options.placement, this.options.camera);
  }

  private frame(dt: number): void {
    const m = this.options.motion, kind = flowerKind(this.options.shape.kind);
    this.yaw = kind.turns ? (this.yaw + (dt * 2 * Math.PI * m.direction) / Math.max(1, m.secondsPerTurn)) % (2 * Math.PI) : kind.yaw;
    this.growth.step(dt);
    if (this.options.mask.enabled) this.mask.step(dt);
    this.bloom.step(dt);
    this.sprinkles.step(dt, this.yaw, this.blooming ? this.bloom.level : undefined, this.growing);
    this.draw();
    const now = performance.now();
    this.frameTimes.push(now);
    while (this.frameTimes.length > 2 && now - this.frameTimes[0] > 2000) this.frameTimes.shift();
  }

  private readonly rotation = new Float32Array(9);

  /** Draws the current state once. */
  draw(): void {
    if (this.disposed) return;
    const t0 = performance.now();
    const { box, pivot, unitPx } = this.layout();
    const st = this.canvas.style;
    st.left = `${box.x}px`; st.top = `${box.y}px`; st.width = `${box.w}px`; st.height = `${box.h}px`;
    if (box.w === 0 || box.h === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2, 4096 / box.w, 4096 / box.h);
    this.renderer.resize(box.w * dpr, box.h * dpr);
    const o = this.options;
    const maskOn = o.mask.enabled && o.mask.strength > 0;
    if (maskOn) this.renderer.setMask(this.mask);
    rotationYawPitch(this.yaw, o.camera.elevation, this.rotation);
    rotationYawPitch(0, o.camera.elevation, this.pitchOnly);
    this.renderer.setSprinkles(this.sprinkles.data, o.sprinkles.enabled ? this.sprinkles.count : 0);
    this.renderer.draw({
      rotation: this.rotation,
      distance: o.camera.distance,
      unitPx,
      pivot,
      region: box,
      dpr,
      pointSize: o.appearance.pointSize,
      depthRange: 2 * Math.max(0.5, this.cloud.bounds.radius),
      light: DEFAULT_LIGHT,
      colors: this.palette,
      opacity: o.appearance.opacity === 'auto' ? this.palette.opacity : o.appearance.opacity,
      exposure: o.appearance.exposure * densityCompensation(this.cloud.count, unitPx),
      maskStrength: maskOn ? o.mask.strength : 0,
      stage: this.stage,
      sprinkles: { rotation: this.pitchOnly, sizeScale: o.sprinkles.size },
      bloom: this.blooming ? this.bloom.level : undefined,
      grow: this.growing,
    });
    const ms = performance.now() - t0;
    this.frameMs = this.frameMs ? this.frameMs * 0.9 + ms * 0.1 : ms;
  }
}

/**
 * Particles per square CSS pixel of head area at which `exposure` is calibrated.
 * A larger flower spreads the same particles over more pixels; scaling exposure keeps
 * the grain's apparent density, and so the flower's look, the same at any size.
 */
const REFERENCE_DENSITY = 4.8;
export function densityCompensation(particles: number, unitPx: number): number {
  const density = particles / Math.max(1, unitPx * unitPx);
  return Math.min(3, Math.max(0.35, REFERENCE_DENSITY / density));
}

/** Theme-derived palette for a background color and kind of flower, with the user's hue, saturation and explicit color overrides applied. */
export function resolvePalette(background: string, appearance: Pick<GrainOptions['appearance'], 'hue' | 'saturation' | 'colors'>, kind?: unknown): Palette {
  const bg = parseColor(background) ?? [0.12, 0.12, 0.12, 1];
  const p = themePalette(bg, { hue: appearance.hue, saturation: appearance.saturation, natural: flowerKind(kind).natural });
  for (const [k, css] of Object.entries(appearance.colors ?? {})) {
    const c = css ? parseColor(css) : null;
    if (c) (p as unknown as Record<string, RGB>)[k] = [c[0], c[1], c[2]];
  }
  return p;
}

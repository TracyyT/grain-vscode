/*!
 * Grain: workbench script. Runs inside the VS Code window, loaded by one <script> line
 * that "Grain: Install into VS Code" added to workbench.html (with the user's consent).
 *
 * What this script does, and nothing else:
 *   - reads Grain's own settings file (grain-config.json, next to this script);
 *   - reads, never writes, the editor background color of the current theme;
 *   - inserts one transparent <canvas> per code editor, between the editor's own
 *     background and its text layer, and makes the editor's second, duplicate
 *     background layer transparent on those editors only, so the theme background
 *     shows through unchanged;
 *   - draws the turning particle flower, which grows up from the ground, holds,
 *     withdraws and grows again,
 *     its optional blooming cycle and falling sprinkles,
 *     into those canvases with WebGL2.
 *
 * No network requests (the only fetch is the local settings file), no eval, no innerHTML.
 * If anything fails, Grain removes itself and the editor stays exactly as VS Code drew it.
 *
 * Flowers: a rose, a lily, a dandelion, a sunflower, succulents or a Christmas tree. Rose surface after Paul Nylander, "Rose-Shaped Parametric Surface" (2006),
 * https://nylander.wordpress.com/2006/06/21/rose-shaped-parametric-surface/ (see ACKNOWLEDGMENTS.md).
 */
import {
  createFlower, flowerKind, sprinklesFor, GrowCycle, ParticleRenderer, FrameLoop, layoutScene, rotationYawPitch, resolvePalette,
  densityCompensation, DEFAULT_LIGHT, Sprinkles, sprinkleBounds, BloomCycle, BLOOM_DEFAULTS, bloomBounds,
  type PointCloud, type Bounds, type Palette, type Rect,
} from '@grain/engine';
import { isInjectConfig, type InjectConfig } from '../config';
import { isNewer } from '../versions';

interface Host { guard: HTMLElement; canvas: HTMLCanvasElement; renderer: ParticleRenderer; ro: ResizeObserver }
interface GrainDebug {
  version: string;
  readonly stats: Readonly<Record<string, unknown>>;
  readonly config: InjectConfig | null;
  paused(): string[];
  setVisible(visible: boolean): void;
  dispose(): void;
}
declare global { interface Window { __grain?: GrainDebug; __grainError?: string } }

(() => {
  window.__grain?.dispose();

  const SCRIPT_URL = (document.currentScript as HTMLScriptElement | null)?.src;
  const CONFIG_URL = SCRIPT_URL ? new URL('grain-config.json', SCRIPT_URL).href : null;
  /** The extension writes the config on every activation; older files mean it is not running here. */
  const PAGE_START = performance.timeOrigin;
  const STYLE_ID = 'grain-style';
  const MAX_CANVAS_PX = 4096;
  const TAU = 2 * Math.PI;

  const stats = {
    frames: 0, fps: 0, frameMs: 0, bloom: 1, hosts: 0, visibleHosts: 0, particles: 0, generateMs: 0,
    /** Startup timeline, in ms since the window started loading. */
    startup: { script: Math.round(performance.now()), config: 0, configWritten: 0, mounted: 0, generated: 0, firstFrame: 0, configPolls: 0 },
    box: { w: 0, h: 0, dpr: 0 }, darkTheme: null as boolean | null, configSource: 'waiting', configReads: 0, errors: [] as string[],
  };
  const hosts = new Map<Element, Host>();
  const fpsWindow: number[] = [];
  const rotation = new Float32Array(9);
  const pitchOnly = new Float32Array(9);
  let sprinkles: Sprinkles | null = null;
  const bloom = new BloomCycle(BLOOM_DEFAULTS);
  const growth = new GrowCycle();
  let grownKind = '';
  let openBounds: Bounds | null = null;
  let config: InjectConfig | null = null;
  let configText = '';
  let cloud: PointCloud | null = null;
  let cloudKey = '';
  let palette: Palette | null = null;
  let mounted = false;
  let visible = true;
  let disposed = false;
  let yaw = 0;
  let pollTimer = 0;
  let mountCleanups: (() => void)[] = [];
  const loop = new FrameLoop((dt) => frame(dt), 20);

  // ------------------------------------------------------------------ config

  async function readConfig(): Promise<void> {
    if (!CONFIG_URL || disposed) return;
    let text: string;
    try {
      const res = await fetch(CONFIG_URL, { cache: 'no-store' });
      if (!res.ok) return;
      text = await res.text();
    } catch { return; }
    stats.configReads++;
    if (text === configText) return;
    const parsed: unknown = JSON.parse(text);
    if (!isInjectConfig(parsed)) { stats.configSource = 'invalid'; return; }
    // written by another window that still runs an older Grain; the extension here writes it again
    if (config && isNewer(config.extensionVersion, parsed.extensionVersion)) return;
    if (!config && parsed.writtenAt < PAGE_START - 2000) { stats.configSource = 'stale (extension not active)'; return; }
    configText = text;
    config = parsed;
    stats.configSource = 'grain-config.json';
    stats.startup.config ||= Math.round(performance.now());
    stats.startup.configWritten ||= Math.round(parsed.writtenAt - PAGE_START);
    applyConfig();
  }

  /**
   * Polls the settings file. At startup, until the extension has confirmed it is running here:
   * every 250 ms for the first 15 s (so the flower appears soon after the extension starts), then
   * every second up to 2 minutes. After that, every 2 s while the window is visible.
   */
  function poll(): void {
    if (disposed) return;
    const startup = !config && performance.now() < 120_000;
    const soon = !config && performance.now() < 15_000;
    if (!config) stats.startup.configPolls++;
    if (startup || document.visibilityState === 'visible') {
      readConfig().then(() => { if (config?.enabled && !mounted) applyConfig(); }).catch(fail);
    }
    pollTimer = window.setTimeout(poll, soon ? 250 : startup ? 1000 : 2000);
  }

  function applyConfig(): void {
    const c = config!;
    if (!c.enabled) { unmount(); return; }
    if (!mounted && !mount()) return;
    const key = JSON.stringify(c.options.shape);
    if (key !== cloudKey) {
      const t0 = performance.now();
      cloud = createFlower(c.options.shape);
      // a growing plant starts from bare ground when it first appears, not each time a setting rebuilds it
      if (c.options.shape.kind !== grownKind) {
        grownKind = c.options.shape.kind;
        if (reducedMotion()) growth.finish(); else growth.restart();
        yaw = flowerKind(grownKind).yaw;   // a new kind of flower starts from its own best angle
      }
      stats.generateMs = Math.round(performance.now() - t0);
      stats.startup.generated ||= Math.round(performance.now());
      stats.particles = cloud.count;
      cloudKey = key;
      openBounds = null;
      for (const h of hosts.values()) h.renderer.setCloud(cloud);
      sprinkles = new Sprinkles(cloud, sprinklesFor(c.options.shape.kind, c.options.sprinkles), c.options.shape.seed + 4);
    }
    sprinkles?.setOptions(sprinklesFor(c.options.shape.kind, c.options.sprinkles));
    // only the rose can bloom
    const kind = flowerKind(c.options.shape.kind);
    const canBloom = kind.blooms;
    loop.setPaused('still', false);   // re-checked on the next frame
    bloom.options = { ...(c.options.bloom ?? BLOOM_DEFAULTS), ...(canBloom ? {} : { enabled: false }) };
    loop.fps = c.options.fps;
    loop.setPaused('manual', c.paused);
    updateFocus();
    refreshPalette();
  }

  // ------------------------------------------------------------------ editors

  const editorPart = () => document.querySelector<HTMLElement>('.monaco-workbench .part.editor');

  function isEligibleEditor(ed: Element): boolean {
    return !!ed.closest('.part.editor') && !ed.closest('.zone-widget, .peekview-widget, .interactive-session, .notebookOverlay')
      && !!ed.querySelector(':scope > .overflow-guard > .editor-scrollable > .lines-content');
  }

  function placeCanvas(c: HTMLCanvasElement, r: Rect): void {
    const st = c.style;
    st.left = `${r.x}px`; st.top = `${r.y}px`; st.width = `${r.w}px`; st.height = `${r.h}px`;
    st.display = r.w > 0 && r.h > 0 ? 'block' : 'none';
  }

  /** Adds a canvas to new editors and drops canvases of closed ones. Returns true if anything changed. */
  function syncHosts(): boolean {
    const part = editorPart();
    const found = new Set(part ? [...part.querySelectorAll('.monaco-editor')].filter(isEligibleEditor) : []);
    let changed = false;
    for (const [ed, h] of hosts) {
      if (!found.has(ed) || !ed.isConnected || !h.canvas.isConnected) { release(h); hosts.delete(ed); changed = true; }
    }
    for (const ed of found) {
      if (hosts.has(ed)) continue;
      const guard = ed.querySelector<HTMLElement>(':scope > .overflow-guard')!;
      const canvas = document.createElement('canvas');
      // Monaco rewrites className on its own elements, so Grain never adds classes to them;
      // everything is keyed on Grain's own canvas, and its styles are inline.
      canvas.className = 'grain-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      Object.assign(canvas.style, { position: 'absolute', pointerEvents: 'none', left: '0', top: '0', width: '0', height: '0', display: 'none' });
      const renderer = new ParticleRenderer(canvas);
      if (cloud) renderer.setCloud(cloud);
      guard.insertBefore(canvas, guard.firstChild);   // above .monaco-editor's background, below the text layer
      // the flower is laid out over the code editors, so resizing one (e.g. dragging the split) re-lays it out
      const ro = new ResizeObserver(() => render());
      ro.observe(guard);
      hosts.set(ed, { guard, canvas, renderer, ro });
      changed = true;
    }
    stats.hosts = hosts.size;
    return changed;
  }

  function release(h: Host): void {
    h.ro.disconnect();
    h.renderer.dispose();
    h.canvas.remove();
  }

  // ------------------------------------------------------------------ theme

  function refreshPalette(): void {
    const wb = document.querySelector('.monaco-workbench');
    if (!wb || !config) return;
    const bg = getComputedStyle(wb).getPropertyValue('--vscode-editor-background').trim();
    palette = resolvePalette(bg || '#1e1e1e', config.options.appearance, config.options.shape.kind);
    stats.darkTheme = palette.dark;
    render();
  }

  // ------------------------------------------------------------------ drawing

  /**
   * The area the flower is laid out over: the code editors' combined box, in editor-part
   * coordinates. Other tabs beside the code (a settings panel, a preview, an image) are left
   * out, so the flower never sits hidden behind them.
   */
  function codeArea(pr: DOMRect): { x: number; y: number; w: number; h: number; right: number } | null {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const h of hosts.values()) {
      const g = h.guard.getBoundingClientRect();
      if (g.width === 0 || g.height === 0) continue;
      x0 = Math.min(x0, g.left); y0 = Math.min(y0, g.top); x1 = Math.max(x1, g.right); y1 = Math.max(y1, g.bottom);
    }
    if (x1 <= x0 || y1 <= y0) return null;
    return { x: x0 - pr.left, y: y0 - pr.top, w: x1 - x0, h: y1 - y0, right: x1 };
  }

  /** Width of the minimap and vertical scrollbar of the editor at the right edge of the code area. */
  function rightInset(right: number, width: number): number {
    let inset = 0;
    for (const h of hosts.values()) {
      const g = h.guard.getBoundingClientRect();
      if (g.width === 0 || Math.abs(g.right - right) > 2) continue;
      for (const sel of [':scope > .minimap', ':scope > .editor-scrollable > .scrollbar.vertical']) {
        const r = h.guard.querySelector(sel)?.getBoundingClientRect();
        if (r && r.width > 0 && r.height > 0) inset = Math.max(inset, g.right - r.left);
      }
    }
    return Math.min(inset, width / 2);
  }

  function frame(dt: number): void {
    const o = config!.options, m = o.motion, kind = flowerKind(o.shape.kind);
    yaw = kind.turns ? (yaw + (dt * TAU * m.direction) / Math.max(1, m.secondsPerTurn)) % TAU : kind.yaw;
    bloom.step(dt);
    growth.step(dt);
    sprinkles?.step(dt, yaw, bloom.active ? bloom.level : undefined, growing());
    render();
    // nothing left to animate (a plant held still, e.g. for reduced motion, without sprinkles):
    // stop drawing frames until the settings change; resizes and theme changes still redraw once
    const moving = kind.turns || bloom.active || (!!cloud?.grow && growth.cycling) || (o.sprinkles.enabled && !!sprinkles);
    if (!moving) loop.setPaused('still', true);
    const now = performance.now();
    fpsWindow.push(now);
    while (fpsWindow.length && now - fpsWindow[0] > 1000) fpsWindow.shift();
    stats.fps = fpsWindow.length;
    stats.frames++;
  }

  function render(): void {
    const part = editorPart();
    if (!mounted || !part || !cloud || !palette || !config || hosts.size === 0) return;
    const t0 = performance.now();
    const o = config.options;
    const pr = part.getBoundingClientRect();
    // The flower is laid out once over the code editors' area, minus the minimap and scrollbar on
    // the right (VS Code paints those opaquely over the editor); each editor shows its own slice.
    const area = codeArea(pr) ?? { x: 0, y: 0, w: pr.width, h: pr.height, right: pr.right };
    const stage = { w: Math.max(1, area.w - rightInset(area.right, area.w)), h: Math.max(1, area.h) };
    const sprinkling = o.sprinkles.enabled && !!sprinkles;
    // blooming: one layout for the whole cycle, so the flower never shifts or clips
    const flower = bloom.active ? (openBounds ??= bloomBounds(cloud)) : cloud.bounds;
    const bounds = sprinkling ? sprinkleBounds(flower) : flower;
    const level = bloom.active ? bloom.level : undefined;
    const grow = growing();
    stats.bloom = Math.round(bloom.level * 1000) / 1000;
    const laid = layoutScene(stage, bounds, o.placement, o.camera);
    const unitPx = laid.unitPx;
    // from code-area to editor-part coordinates
    const pivot: [number, number] = [laid.pivot[0] + area.x, laid.pivot[1] + area.y];
    const box = { ...laid.box, x: laid.box.x + area.x, y: laid.box.y + area.y };
    rotationYawPitch(yaw, o.camera.elevation, rotation);
    rotationYawPitch(0, o.camera.elevation, pitchOnly);
    const opacity = o.appearance.opacity === 'auto' ? palette.opacity : o.appearance.opacity;
    const exposure = o.appearance.exposure * densityCompensation(cloud.count, unitPx);
    let shown = 0, dprUsed = 0;
    for (const h of hosts.values()) {
      // Geometry comes from the editor's own box and the flower box, never from the canvas itself.
      const g = h.guard.getBoundingClientRect();
      const gx = g.left - pr.left, gy = g.top - pr.top;
      const x0 = Math.max(box.x, gx), y0 = Math.max(box.y, gy);
      const x1 = Math.min(box.x + box.w, gx + g.width), y1 = Math.min(box.y + box.h, gy + g.height);
      const region = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
      placeCanvas(h.canvas, { x: x0 - gx, y: y0 - gy, w: region.w, h: region.h });
      if (g.width === 0 || g.height === 0 || region.w === 0 || region.h === 0) continue;
      shown++;
      const dpr = Math.min(window.devicePixelRatio || 1, 2, MAX_CANVAS_PX / region.w, MAX_CANVAS_PX / region.h);
      dprUsed = dpr;
      h.renderer.resize(region.w * dpr, region.h * dpr);
      if (!visible) { h.renderer.clear(); continue; }
      h.renderer.setSprinkles(sprinkles?.data ?? new Float32Array(0), sprinkling ? sprinkles!.count : 0);
      h.renderer.draw({
        rotation, distance: o.camera.distance, unitPx, pivot, region, dpr,
        pointSize: o.appearance.pointSize, depthRange: 2 * Math.max(0.5, cloud.bounds.radius),
        light: DEFAULT_LIGHT, colors: palette, opacity, exposure, maskStrength: 0, stage,
        sprinkles: { rotation: pitchOnly, sizeScale: o.sprinkles.size }, bloom: level, grow,
      });
    }
    stats.visibleHosts = shown;
    if (shown && !stats.startup.firstFrame) stats.startup.firstFrame = Math.round(performance.now());
    stats.box = { w: Math.round(box.w), h: Math.round(box.h), dpr: dprUsed };
    const ms = performance.now() - t0;
    stats.frameMs = stats.frameMs ? stats.frameMs * 0.95 + ms * 0.05 : ms;
  }

  // ------------------------------------------------------------------ lifecycle

  function debounce(fn: () => void, ms: number): () => void {
    let t = 0;
    return () => { clearTimeout(t); t = window.setTimeout(() => { try { fn(); } catch (e) { fail(e); } }, ms); };
  }
  function listen(target: EventTarget, type: string, fn: () => void): void {
    target.addEventListener(type, fn);
    mountCleanups.push(() => target.removeEventListener(type, fn));
  }

  /** The growth clock while the plant is still growing, else undefined (fully grown). */
  function growing(): number | undefined {
    return cloud?.grow && !growth.done ? growth.clock : undefined;
  }

  function reducedMotion(): boolean {
    return !!document.querySelector('.monaco-workbench.monaco-reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  function updateFocus(): void {
    loop.setPaused('blur', !!config?.pauseWhenUnfocused && !document.hasFocus());
    loop.setPaused('hidden', document.visibilityState === 'hidden');
    loop.setPaused('reduced-motion', reducedMotion());
    if (reducedMotion() && !growth.done) { growth.finish(); render(); }   // no growing either: show the grown plant
  }

  function mount(): boolean {
    const part = editorPart();
    const wb = document.querySelector('.monaco-workbench');
    if (!part || !wb) return false;   // workbench not ready yet; the next config read retries
    mounted = true;
    stats.startup.mounted ||= Math.round(performance.now());
    const style = document.createElement('style');
    style.id = STYLE_ID;
    // Only the duplicate background layer of editors that contain a Grain canvas becomes transparent;
    // .monaco-editor itself keeps painting the theme's background underneath.
    style.textContent = '.monaco-editor > .overflow-guard:has(> .grain-canvas) > .editor-scrollable > .lines-content.monaco-editor-background { background-color: transparent !important; }';
    document.head.appendChild(style);
    mountCleanups.push(() => style.remove());

    syncHosts();
    // Typing mutates the editor DOM constantly: only redraw here when the set of editors changed.
    const mo = new MutationObserver(debounce(() => { if (syncHosts()) render(); }, 100));
    mo.observe(part, { childList: true, subtree: true });
    const ro = new ResizeObserver(() => render());
    ro.observe(part);
    // Theme changes: VS Code rewrites style elements in <head> and toggles classes on the workbench.
    const themeSoon = debounce(() => { updateFocus(); refreshPalette(); }, 150);
    const tmo = new MutationObserver(themeSoon);
    tmo.observe(document.head, { childList: true, subtree: true, characterData: true });
    tmo.observe(wb, { attributes: true, attributeFilter: ['class'] });
    mountCleanups.push(() => { mo.disconnect(); ro.disconnect(); tmo.disconnect(); });

    listen(window, 'blur', updateFocus);
    listen(window, 'focus', updateFocus);
    listen(document, 'visibilitychange', updateFocus);
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    listen(mq, 'change', updateFocus);
    // Backup for focus events, which do not always fire (1 Hz, negligible cost, runs while paused).
    const focusPoll = window.setInterval(updateFocus, 1000);
    mountCleanups.push(() => clearInterval(focusPoll));
    loop.start();
    return true;
  }

  function unmount(): void {
    loop.stop();
    for (const fn of mountCleanups.splice(0)) { try { fn(); } catch { /* ignore */ } }
    for (const h of hosts.values()) release(h);
    hosts.clear();
    stats.hosts = stats.visibleHosts = 0;
    mounted = false;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearTimeout(pollTimer);
    unmount();
    cloud = null; cloudKey = ''; sprinkles = null;
    if (window.__grain === api) delete window.__grain;
  }

  function fail(e: unknown): void {
    stats.errors.push(String((e as Error)?.stack ?? e));
    console.error('[grain] disabled:', e);
    window.__grainError = String((e as Error)?.message ?? e);
    dispose();
  }

  // Read-only diagnostics handle (used by the integration tests and for troubleshooting).
  const api: GrainDebug = {
    version: '0.1.0',
    get stats() { return stats; },
    get config() { return config; },
    paused: () => loop.pauseReasons,
    setVisible(v) { visible = !!v; render(); },
    dispose,
  };
  window.__grain = api;
  try { poll(); } catch (e) { fail(e); }
})();

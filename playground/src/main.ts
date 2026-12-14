import { GrainView, FLOWER_KINDS, flowerKind, isFlowerKind, readability, themePalette, color, PRESETS, DEFAULT_PRESET, type DeepPartial, type GrainOptions, type PresetName, type Rect } from '@grain/engine';
import { SAMPLE, THEMES } from './presets';

// ---------------------------------------------------------------------------- state
// Flat, URL-serialisable settings. Every control maps to one key.

/** Playground controls for a named preset (flower, motion, camera, placement, appearance). */
function presetState(name: PresetName) {
  const o = PRESETS[name].options;
  return {
    kind: o.shape.kind as string, particles: o.shape.particles, seed: o.shape.seed, bloom: o.shape.bloom, edges: o.shape.edges, grain: o.shape.grain,
    veins: o.shape.veins, variation: o.shape.variation,
    stem: o.shape.stem as boolean, leaves: o.shape.leaves as boolean, leafSize: o.shape.leafSize as number, leafLift: o.shape.leafLift as number, leafStalk: o.shape.leafStalk as number, stemCurve: o.shape.stemCurve as number, thorns: o.shape.thorns as number,
    autoBloom: o.bloom.enabled as boolean, bloomCycle: o.bloom.cycleSeconds as number, bloomMin: o.bloom.min as number, bloomMax: o.bloom.max as number, bloomHold: o.bloom.holdSeconds as number,
    sprinkles: o.sprinkles.enabled as boolean, sprinkleAmount: o.sprinkles.amount, sprinkleLife: o.sprinkles.lifetime, sprinkleFall: o.sprinkles.fallSpeed, sprinkleSize: o.sprinkles.size,
    turn: o.motion.secondsPerTurn, dir: o.motion.direction as number, fps: o.fps,
    elevation: Math.round((o.camera.elevation * 180) / Math.PI), distance: o.camera.distance,
    x: o.placement.x, y: o.placement.y, size: o.placement.size,
    point: o.appearance.pointSize, autoOpacity: true, opacity: 0.5, exposure: o.appearance.exposure,
    autoHue: true, hue: 8, saturation: o.appearance.saturation,
    mask: o.mask.enabled as boolean, maskStrength: o.mask.strength,
  };
}

const DEFAULT_STATE = {
  preset: DEFAULT_PRESET as string,
  theme: 'dark-modern',
  code: true,
  play: true,
  ...presetState(DEFAULT_PRESET),
};
type State = typeof DEFAULT_STATE;
type Key = keyof State;

function readUrl(): State & { yaw?: number; phase?: number; grow?: number } {
  const s: Record<string, unknown> = { ...DEFAULT_STATE };
  const q = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(DEFAULT_STATE)) {
    const raw = q.get(k);
    if (raw === null) continue;
    s[k] = typeof v === 'boolean' ? raw === '1' : typeof v === 'number' ? Number(raw) : raw;
  }
  const yaw = q.get('yaw'), phase = q.get('phase'), grow = q.get('grow');
  return { ...(s as State), ...(yaw !== null ? { yaw: Number(yaw) } : {}), ...(phase !== null ? { phase: Number(phase) } : {}), ...(grow !== null ? { grow: Number(grow) } : {}) };
}

function writeUrl(s: State): void {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(s) as [Key, unknown][]) {
    if (v !== DEFAULT_STATE[k]) q.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  history.replaceState(null, '', q.size ? `?${q}` : location.pathname);
}

const initial = readUrl();
const state: State = { ...initial };

function toOptions(s: State): DeepPartial<GrainOptions> {
  const theme = THEMES[s.theme] ?? THEMES['dark-modern'];
  return {
    theme: { background: theme.background },
    shape: { kind: isFlowerKind(s.kind) ? s.kind : 'rose', particles: s.particles, seed: s.seed, bloom: s.bloom, edges: s.edges, grain: s.grain, veins: s.veins, variation: s.variation, stem: s.stem, leaves: s.leaves, leafSize: s.leafSize, leafLift: s.leafLift, leafStalk: s.leafStalk, stemCurve: s.stemCurve, thorns: s.thorns },
    bloom: { enabled: s.autoBloom, cycleSeconds: s.bloomCycle, min: s.bloomMin, max: s.bloomMax, holdSeconds: s.bloomHold },
    sprinkles: { enabled: s.sprinkles, amount: s.sprinkleAmount, lifetime: s.sprinkleLife, fallSpeed: s.sprinkleFall, size: s.sprinkleSize },
    motion: { secondsPerTurn: s.turn, direction: s.dir < 0 ? -1 : 1 },
    fps: s.fps,
    camera: { elevation: (s.elevation * Math.PI) / 180, distance: s.distance },
    placement: { x: s.x, y: s.y, size: s.size },
    appearance: {
      pointSize: s.point,
      opacity: s.autoOpacity ? 'auto' : s.opacity,
      exposure: s.exposure,
      hue: s.autoHue ? 'auto' : s.hue,
      saturation: s.saturation,
    },
    mask: { enabled: s.mask, strength: s.maskStrength },
  };
}

// ---------------------------------------------------------------------------- editor mock

const stage = document.getElementById('stage')!;
const code = document.getElementById('code')!;
const gutter = document.getElementById('gutter')!;

function renderCode(): void {
  const theme = THEMES[state.theme] ?? THEMES['dark-modern'];
  document.documentElement.style.setProperty('--editor-bg', theme.background);
  document.documentElement.style.setProperty('--line-number', theme.lineNumber);
  code.replaceChildren(...SAMPLE.map((line) => {
    const div = document.createElement('div');
    for (const [text, tok] of line) {
      const span = document.createElement('span');
      span.textContent = text;
      span.style.color = theme.tokens[tok];
      div.append(span);
    }
    if (!line.length) div.append('​');
    return div;
  }));
  gutter.textContent = SAMPLE.map((_, i) => String(i + 1)).join('\n');
  stage.classList.toggle('no-code', !state.code);
}

/** Rectangles covering visible text (non-whitespace spans), in stage coordinates. */
function textRects(): Rect[] {
  if (!state.code) return [];
  const origin = stage.getBoundingClientRect();
  const rects: Rect[] = [];
  for (const span of code.querySelectorAll('span')) {
    if (!span.textContent?.trim()) continue;
    const r = span.getBoundingClientRect();
    rects.push({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });
  }
  return rects;
}

// ---------------------------------------------------------------------------- view

renderCode();
const view = new GrainView(stage, toOptions(state));
if (initial.yaw !== undefined) view.setYaw(initial.yaw);
if (initial.phase !== undefined) view.setBloomPhase(initial.phase);
if (initial.grow !== undefined) view.setGrowth(initial.grow);
view.pause(!state.play);
view.setTextRects(textRects(), true);
new ResizeObserver(() => view.setTextRects(textRects())).observe(stage);
(window as unknown as { grain: GrainView }).grain = view;   // for the console and automated previews

function apply(changed: Key): void {
  writeUrl(state);
  if (changed === 'theme' || changed === 'code') {
    renderCode();
    view.setTextRects(textRects());
  }
  if (changed === 'play') view.pause(!state.play);
  if (changed === 'preset' && state.preset in PRESETS) { Object.assign(state, presetState(state.preset as PresetName)); writeUrl(state); }
  view.setOptions(toOptions(state));
  sync();
}

// ---------------------------------------------------------------------------- panel

type Control =
  | { key: Key; label: string; kind: 'range'; min: number; max: number; step: number; fmt?: (v: number) => string; enabledBy?: Key; disabledBy?: Key }
  | { key: Key; label: string; kind: 'check' }
  | { key: Key; label: string; kind: 'select'; options: [string, string][] };

const pct = (v: number) => `${Math.round(v * 100)}%`;
const SECTIONS: [string, Control[], boolean][] = [
  ['Theme', [
    { key: 'preset', label: 'Preset', kind: 'select', options: Object.entries(PRESETS).map(([k, p]) => [k, p.label]) },
    { key: 'theme', label: 'Editor theme', kind: 'select', options: Object.entries(THEMES).map(([k, t]) => [k, t.name]) },
    { key: 'code', label: 'Show code', kind: 'check' },
  ], true],
  ['Flower', [
    { key: 'kind', label: 'Flower', kind: 'select', options: Object.entries(FLOWER_KINDS).map(([k, f]) => [k, f.label]) },
    { key: 'particles', label: 'Particles', kind: 'range', min: 10000, max: 200000, step: 5000, fmt: (v) => `${v / 1000}k` },
    { key: 'bloom', label: 'Bloom', kind: 'range', min: 0, max: 1, step: 0.01, fmt: pct, disabledBy: 'autoBloom' },
    { key: 'edges', label: 'Petal edges', kind: 'range', min: 0, max: 1, step: 0.01, fmt: pct },
    { key: 'grain', label: 'Grain depth', kind: 'range', min: 0, max: 0.012, step: 0.0005, fmt: (v) => v.toFixed(4) },
    { key: 'seed', label: 'Seed', kind: 'range', min: 1, max: 999, step: 1 },
    { key: 'stem', label: 'Stem & sepals', kind: 'check' },
    { key: 'stemCurve', label: 'Stem curve', kind: 'range', min: 0, max: 1.5, step: 0.05, fmt: pct, enabledBy: 'stem' },
    { key: 'thorns', label: 'Thorns', kind: 'range', min: 0, max: 5, step: 1, enabledBy: 'stem' },
    { key: 'leaves', label: 'Leaves', kind: 'check' },
    { key: 'leafSize', label: 'Leaf size', kind: 'range', min: 0.6, max: 1.6, step: 0.05, fmt: pct, enabledBy: 'leaves' },
    { key: 'leafLift', label: 'Leaf height', kind: 'range', min: -0.2, max: 0.25, step: 0.01, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`, enabledBy: 'leaves' },
    { key: 'leafStalk', label: 'Leaf stalk', kind: 'range', min: 0.5, max: 1.3, step: 0.05, fmt: pct, enabledBy: 'leaves' },
    { key: 'veins', label: 'Petal veins', kind: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
    { key: 'variation', label: 'Petal tones', kind: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
  ], true],
  ['Blooming', [
    { key: 'autoBloom', label: 'Auto-bloom', kind: 'check' },
    { key: 'bloomCycle', label: 'Cycle', kind: 'range', min: 15, max: 240, step: 5, fmt: (v) => `${v}s`, enabledBy: 'autoBloom' },
    { key: 'bloomMin', label: 'Minimum bloom', kind: 'range', min: 0, max: 1, step: 0.01, fmt: pct, enabledBy: 'autoBloom' },
    { key: 'bloomMax', label: 'Maximum bloom', kind: 'range', min: 0, max: 1, step: 0.01, fmt: pct, enabledBy: 'autoBloom' },
    { key: 'bloomHold', label: 'Full-bloom hold', kind: 'range', min: 0, max: 60, step: 1, fmt: (v) => `${v}s`, enabledBy: 'autoBloom' },
  ], true],
  ['Sprinkles', [
    { key: 'sprinkles', label: 'Falling sprinkles', kind: 'check' },
    { key: 'sprinkleSize', label: 'Size', kind: 'range', min: 1, max: 6, step: 0.25, fmt: (v) => `${v.toFixed(2)}×`, enabledBy: 'sprinkles' },
    { key: 'sprinkleAmount', label: 'Amount', kind: 'range', min: 0.1, max: 3, step: 0.1, fmt: pct, enabledBy: 'sprinkles' },
    { key: 'sprinkleLife', label: 'Fade time', kind: 'range', min: 1.5, max: 10, step: 0.5, fmt: (v) => `${v}s`, enabledBy: 'sprinkles' },
    { key: 'sprinkleFall', label: 'Fall speed', kind: 'range', min: 0.05, max: 0.6, step: 0.01, fmt: (v) => v.toFixed(2), enabledBy: 'sprinkles' },
  ], true],
  ['Motion', [
    { key: 'play', label: 'Animate', kind: 'check' },
    { key: 'turn', label: 'One turn', kind: 'range', min: 8, max: 120, step: 1, fmt: (v) => `${v}s` },
    { key: 'dir', label: 'Direction', kind: 'select', options: [['1', 'Counter-clockwise'], ['-1', 'Clockwise']] },
    { key: 'fps', label: 'Frame rate', kind: 'range', min: 10, max: 60, step: 1, fmt: (v) => `${v}` },
  ], true],
  ['Camera', [
    { key: 'elevation', label: 'Elevation', kind: 'range', min: 0, max: 60, step: 1, fmt: (v) => `${v}°` },
    { key: 'distance', label: 'Perspective', kind: 'range', min: 2.4, max: 12, step: 0.1, fmt: (v) => v.toFixed(1) },
  ], false],
  ['Placement', [
    { key: 'x', label: 'Horizontal', kind: 'range', min: 0, max: 1, step: 0.01, fmt: pct },
    { key: 'y', label: 'Vertical', kind: 'range', min: 0, max: 1, step: 0.01, fmt: pct },
    { key: 'size', label: 'Size', kind: 'range', min: 0.1, max: 0.9, step: 0.01, fmt: pct },
  ], false],
  ['Appearance', [
    { key: 'point', label: 'Particle size', kind: 'range', min: 0.3, max: 1.5, step: 0.05, fmt: (v) => v.toFixed(2) },
    { key: 'autoOpacity', label: 'Auto opacity', kind: 'check' },
    { key: 'opacity', label: 'Opacity', kind: 'range', min: 0.05, max: 1, step: 0.01, fmt: pct, disabledBy: 'autoOpacity' },
    { key: 'exposure', label: 'Density', kind: 'range', min: 0.3, max: 3, step: 0.05, fmt: (v) => v.toFixed(2) },
    { key: 'autoHue', label: 'Match theme', kind: 'check' },
    { key: 'hue', label: 'Hue', kind: 'range', min: 0, max: 359, step: 1, fmt: (v) => `${v}°`, disabledBy: 'autoHue' },
    { key: 'saturation', label: 'Saturation', kind: 'range', min: 0, max: 1.6, step: 0.05, fmt: pct },
  ], false],
  ['Text masking', [
    { key: 'mask', label: 'Fade behind text', kind: 'check' },
    { key: 'maskStrength', label: 'Strength', kind: 'range', min: 0, max: 1, step: 0.05, fmt: pct, enabledBy: 'mask' },
  ], false],
];

const panel = document.getElementById('panel')!;
const syncers: (() => void)[] = [];

function control(c: Control): HTMLElement {
  const row = document.createElement('div');
  row.className = c.kind === 'check' ? 'row check' : 'row';
  const id = `c-${c.key}`;
  const label = document.createElement('label');
  label.htmlFor = id;
  label.textContent = c.label;
  row.append(label);
  if (c.kind === 'range') {
    const input = Object.assign(document.createElement('input'), { type: 'range', id, min: String(c.min), max: String(c.max), step: String(c.step) });
    const out = document.createElement('output');
    input.addEventListener('input', () => { (state as Record<string, unknown>)[c.key] = Number(input.value); apply(c.key); });
    row.append(input, out);
    syncers.push(() => {
      const v = state[c.key] as number;
      input.value = String(v);
      out.textContent = c.fmt ? c.fmt(v) : String(v);
      input.disabled = (c.disabledBy ? !!state[c.disabledBy] : false) || (c.enabledBy ? !state[c.enabledBy] : false);
    });
  } else if (c.kind === 'check') {
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', id });
    input.addEventListener('change', () => { (state as Record<string, unknown>)[c.key] = input.checked; apply(c.key); });
    row.append(input);
    syncers.push(() => { input.checked = !!state[c.key]; });
  } else {
    const select = Object.assign(document.createElement('select'), { id });
    for (const [value, text] of c.options) select.append(Object.assign(document.createElement('option'), { value, textContent: text }));
    select.addEventListener('change', () => {
      (state as Record<string, unknown>)[c.key] = typeof DEFAULT_STATE[c.key] === 'number' ? Number(select.value) : select.value;
      apply(c.key);
    });
    row.append(select);
    syncers.push(() => { select.value = String(state[c.key]); });
  }
  return row;
}

for (const [title, controls, open] of SECTIONS) {
  const details = document.createElement('details');
  details.open = open;
  const summary = document.createElement('summary');
  summary.textContent = title;
  const group = document.createElement('div');
  group.className = 'group';
  group.append(...controls.map(control));
  details.append(summary, group);
  panel.append(details);
}

const buttons = document.createElement('div');
buttons.className = 'buttons';
const reset = Object.assign(document.createElement('button'), { textContent: `Reset to ${PRESETS[DEFAULT_PRESET].label}`, title: PRESETS[DEFAULT_PRESET].description });
reset.addEventListener('click', () => { Object.assign(state, DEFAULT_STATE); renderCode(); view.pause(false); view.setOptions(toOptions(state)); view.setTextRects(textRects()); writeUrl(state); sync(); });
const copy = Object.assign(document.createElement('button'), { textContent: 'Copy link' });
copy.addEventListener('click', () => navigator.clipboard?.writeText(location.href));
const regrow = Object.assign(document.createElement('button'), { textContent: 'Grow again', title: 'Replays the growth of the plant' });
regrow.addEventListener('click', () => view.regrow());
buttons.append(reset, regrow, copy);
panel.append(buttons);

// stats + readability
const info = document.createElement('details');
info.open = true;
info.innerHTML = '<summary>Measurements</summary>';
const infoBody = document.createElement('div');
infoBody.className = 'group';
const stats = document.createElement('div');
stats.className = 'stats';
const read = document.createElement('div');
read.className = 'readability';
const note = document.createElement('div');
note.className = 'note';
note.textContent = 'Lowest text contrast where grain is densest (original → with flower).';
infoBody.append(stats, note, read);
info.append(infoBody);
panel.append(info);

function line(k: string, v: string, cls = ''): HTMLDivElement {
  const d = document.createElement('div');
  if (cls) d.className = cls;
  const a = document.createElement('span'); a.textContent = k;
  const b = document.createElement('span'); b.textContent = v;
  d.append(a, b);
  return d;
}

function refreshInfo(): void {
  const s = view.stats;
  stats.replaceChildren(
    line('Bloom', state.autoBloom ? pct(view.bloomLevel) : 'static'),
    line('Frame rate', s.paused.length ? `paused (${s.paused.join(', ')})` : `${s.fps.toFixed(1)} fps`),
    line('JS per frame', `${s.frameMs.toFixed(2)} ms`),
    line('Particles', s.particles.toLocaleString()),
    line('Generated in', `${s.generateMs.toFixed(0)} ms`),
    line('Canvas', `${s.box.w} × ${s.box.h} px`),
  );
  const theme = THEMES[state.theme];
  const bg = color.parseColor(theme.background)!;
  const palette = themePalette(bg, { hue: state.autoHue ? 'auto' : state.hue, saturation: state.saturation, natural: flowerKind(state.kind).natural });
  const opacity = state.autoOpacity ? palette.opacity : state.opacity;
  const behindText = state.mask ? opacity * (1 - state.maskStrength) : opacity;
  const texts = [
    { name: 'Text', color: color.parseColor(theme.foreground)! },
    { name: 'Comments', color: color.parseColor(theme.tokens.comment)! },
    { name: 'Keywords', color: color.parseColor(theme.tokens.keyword)! },
    { name: 'Strings', color: color.parseColor(theme.tokens.string)! },
    { name: 'Line numbers', color: color.parseColor(theme.lineNumber)! },
  ];
  read.replaceChildren(...readability(texts, bg, palette, behindText).map((r) =>
    line(r.name, `${r.original.toFixed(1)} → ${r.worst.toFixed(1)}`, r.worst < Math.min(4.5, r.original) ? 'low' : '')));
}

function sync(): void { for (const s of syncers) s(); refreshInfo(); }
sync();
setInterval(refreshInfo, 500);

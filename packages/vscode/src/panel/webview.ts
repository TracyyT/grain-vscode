/*!
 * Grain settings panel (runs inside a VS Code webview). Shows Grain's settings as sliders,
 * switches and color pickers, and asks the extension to save each change to the user's VS Code
 * settings; the flower in the editors next to the panel shows the result. No network requests; no innerHTML.
 */
import type { SettingKey } from '../config';
import { SECTIONS, REBUILDS, type Control, type PanelMessage, type PanelState } from './spec';

declare function acquireVsCodeApi(): { postMessage(m: PanelMessage): void };
const vscode = acquireVsCodeApi();
const send = (m: PanelMessage) => vscode.postMessage(m);

let state: PanelState | null = null;
/** Values being changed: shown before the extension confirms them. */
const pending = new Map<SettingKey, unknown>();
const updaters: (() => void)[] = [];

const has = (key: SettingKey) => pending.has(key) || (state !== null && key in state.values);
function value(key: SettingKey): unknown {
  if (pending.has(key)) return pending.get(key);
  return state && key in state.values ? state.values[key] : state?.defaults[key];
}

// ------------------------------------------------------------------ elements

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

function format(c: Extract<Control, { kind: 'slider' }>, v: number): string {
  if (c.unit === 'k') return `${Math.round(v / 1000)}k`;
  if (c.unit === 'px') return `${v.toFixed(2)} px`;
  if (c.unit === '%' || c.unit === '°') return `${Math.round(v)}${c.unit}`;
  return `${Math.round(v)} ${c.unit}`;
}

/** Sends slider values while dragging (at most every 120 ms), and always on release. */
function sender(key: SettingKey) {
  let last = 0, timer = 0;
  return (v: unknown, final: boolean) => {
    pending.set(key, v);
    clearTimeout(timer);
    const live = !REBUILDS.includes(key);
    const go = () => { last = performance.now(); send({ type: 'set', key, value: v }); };
    if (final) go();
    else if (live) { const wait = 120 - (performance.now() - last); if (wait <= 0) go(); else timer = window.setTimeout(go, wait); }
    refresh();
  };
}

function resetButton(key: SettingKey): HTMLButtonElement {
  const b = el('button', { className: 'reset', title: 'Reset to the preset value', textContent: '↺', type: 'button' });
  b.addEventListener('click', () => { pending.delete(key); send({ type: 'reset', key }); });
  updaters.push(() => { b.hidden = !has(key); });
  return b;
}

function control(c: Control, section: HTMLElement): HTMLElement {
  const id = `c-${c.key.replace(/\./g, '-')}`;
  const row = el('div', { className: `row ${c.kind}` });
  const label = el('label', { htmlFor: id, textContent: c.label });

  if (c.kind === 'switch') {
    const input = el('input', { type: 'checkbox', id, className: 'switch' });
    input.addEventListener('change', () => { pending.set(c.key, input.checked); send({ type: 'set', key: c.key, value: input.checked }); refresh(); });
    updaters.push(() => { input.checked = !!value(c.key); });
    row.append(label, input, resetButton(c.key));
  } else if (c.kind === 'slider') {
    const input = el('input', { type: 'range', id, min: String(c.min), max: String(c.max), step: String(c.step) });
    const out = el('output');
    out.setAttribute('for', id);
    const push = sender(c.key);
    input.addEventListener('input', () => push(Number(input.value), false));
    input.addEventListener('change', () => push(Number(input.value), true));
    let auto: HTMLInputElement | null = null;
    const head = el('div', { className: 'head' }, label, out);
    if (c.auto) {
      auto = el('input', { type: 'checkbox', className: 'auto', title: c.auto });
      const autoLabel = el('label', { className: 'auto-label' }, auto, c.auto);
      auto.addEventListener('change', () => {
        const v = auto!.checked ? null : Number(input.value);
        pending.set(c.key, v);
        send({ type: 'set', key: c.key, value: v });
        refresh();
      });
      head.append(autoLabel);
    }
    updaters.push(() => {
      const v = value(c.key);
      const isAuto = v === null || v === undefined;
      if (document.activeElement !== input || isAuto) input.value = String(isAuto ? (c.key === 'opacity' ? 50 : 340) : v);
      if (auto) auto.checked = isAuto;
      input.disabled = isAuto || section.classList.contains('off');
      out.textContent = isAuto ? c.auto ?? '' : format(c, Number(v));
    });
    row.append(head, el('div', { className: 'line' }, input, resetButton(c.key)));
  } else if (c.kind === 'choice') {
    const select = el('select', { id });
    for (const [v, text] of c.options) select.append(el('option', { value: v, textContent: text }));
    select.addEventListener('change', () => { pending.set(c.key, select.value); send({ type: 'set', key: c.key, value: select.value }); refresh(); });
    updaters.push(() => { select.value = String(value(c.key)); });
    row.append(label, select, resetButton(c.key));
  } else {
    const input = el('input', { type: 'color', id });
    const theme = el('input', { type: 'checkbox', className: 'auto' });
    const push = sender(c.key);
    input.addEventListener('input', () => push(input.value, false));
    input.addEventListener('change', () => push(input.value, true));
    theme.addEventListener('change', () => { const v = theme.checked ? '' : input.value; pending.set(c.key, v); send({ type: 'set', key: c.key, value: v }); refresh(); });
    updaters.push(() => {
      const v = String(value(c.key) ?? '');
      theme.checked = !v;
      if (v && document.activeElement !== input) input.value = toHex6(v);
      input.disabled = !v;
    });
    row.append(label, el('div', { className: 'line' }, el('label', { className: 'auto-label' }, theme, 'Match theme'), input, resetButton(c.key)));
  }
  return row;
}

/** <input type=color> only takes #rrggbb. */
function toHex6(css: string): string {
  const h = css.trim().replace('#', '');
  if (h.length === 3 || h.length === 4) return `#${h.slice(0, 3).split('').map((c) => c + c).join('')}`;
  return `#${h.slice(0, 6).padEnd(6, '0')}`;
}

// ------------------------------------------------------------------ layout

const controls = el('div', { className: 'controls' });
const banner = el('div', { className: 'banner', hidden: true },
  'Grain is not installed into VS Code yet, so changes here won\'t show in your editors. ');
const installBtn = el('button', { type: 'button', textContent: 'Install…' });
installBtn.addEventListener('click', () => send({ type: 'install' }));
banner.append(installBtn);

const presetRow = el('div', { className: 'presets' });
const presetNote = el('p', { className: 'note' });

for (const s of SECTIONS) {
  const section = el('section', {}, el('h2', { textContent: s.title }));
  for (const c of s.controls) section.append(control(c, section));
  const only = s.onlyFor;
  const note = only ? el('p', { className: 'note', textContent: only.note, hidden: true }) : null;
  if (note) section.querySelector('h2')!.after(note);
  if (s.enabledBy || only) updaters.unshift(() => {
    const applies = !only || value(only.key) === only.value;
    if (note) note.hidden = applies;
    section.classList.toggle('off', !applies || (!!s.enabledBy && !value(s.enabledBy)));
    section.classList.toggle('na', !applies);
  });
  if (s.title === 'Size & Position') section.append(layoutDiagram());
  controls.append(section);
}

const footer = el('div', { className: 'footer' });
const resetAll = el('button', { type: 'button', className: 'secondary', textContent: 'Reset all to preset…' });
resetAll.addEventListener('click', () => send({ type: 'resetAll' }));
const allSettings = el('button', { type: 'button', className: 'link', textContent: 'Open in VS Code Settings' });
allSettings.addEventListener('click', () => send({ type: 'openSettings' }));
footer.append(resetAll, allSettings);

document.body.append(el('main', {},
  el('header', {}, el('h1', { textContent: 'Grain' }), presetRow, presetNote, banner),
  controls, footer));

/** Where the flower sits in the editor area: a small sketch that follows the size and position sliders. */
function layoutDiagram(): HTMLElement {
  const area = el('div', { className: 'area', title: 'Editor area' });
  const dot = el('div', { className: 'dot' });
  area.append(dot);
  updaters.push(() => {
    const size = Number(value('flowerSize')) / 100, x = Number(value('position.horizontal')) / 100, y = Number(value('position.vertical')) / 100;
    const h = area.clientHeight || 90;
    const d = size * h;   // the shorter side is the height of this 16:10 sketch
    Object.assign(dot.style, { width: `${d}px`, height: `${d}px`, left: `calc(${x * 100}% - ${d / 2}px)`, top: `calc(${y * 100}% - ${d / 2}px)` });
  });
  return el('div', { className: 'row diagram' }, area);
}

// ------------------------------------------------------------------ state

function refresh(): void {
  if (!state) return;
  for (const u of updaters) u();
}

function renderPresets(): void {
  if (!state) return;
  const current = String(value('preset'));
  presetRow.replaceChildren(...state.presets.map((p) => {
    const b = el('button', { type: 'button', className: p.id === current ? 'preset active' : 'preset', textContent: p.label, title: p.description });
    b.setAttribute('aria-pressed', String(p.id === current));
    b.addEventListener('click', () => send({ type: 'preset', preset: p.id }));
    return b;
  }));
  presetNote.textContent = state.presets.find((p) => p.id === current)?.description ?? '';
}

window.addEventListener('message', (e: MessageEvent<{ type: 'state'; state: PanelState }>) => {
  if (e.data?.type !== 'state') return;
  state = e.data.state;
  // the saved value has arrived: stop overriding it, except for a slider still being dragged
  for (const k of [...pending.keys()]) {
    const active = document.activeElement as HTMLElement | null;
    if (!(active && active.id === `c-${k.replace(/\./g, '-')}`)) pending.delete(k);
  }
  banner.hidden = state.installed;
  renderPresets();
  refresh();
});

send({ type: 'ready' });

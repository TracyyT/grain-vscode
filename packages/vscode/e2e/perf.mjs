// Performance and editor-responsiveness measurements on the isolated VS Code copy.
// Compares VS Code without Grain to VS Code with Grain at the Signature Rose preset (135k particles, 20 fps).
// Launches the sandbox copy with a DevTools port (sandbox only) and reads stats over raw CDP,
// because Playwright's focus emulation hides window blur and minimize.
// Usage: GRAIN_SANDBOX=/path/to/sandbox node e2e/perf.mjs   (run `npm run build` first)
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { EXE, APP, APP_ROOT, USER_DATA, EXT_DIR, WORKSPACE, sleep } from './sandbox.mjs';
import { apply, restore, status } from '../src/patcher.ts';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const EXT = path.resolve(HERE, '..');
const OUT = path.join(HERE, 'results');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(EXT, 'package.json'), 'utf8'));
const STATE = path.join(USER_DATA, 'User', 'globalStorage', `${MANIFEST.publisher}.${MANIFEST.name}`.toLowerCase());
const SETTINGS = path.join(USER_DATA, 'User', 'settings.json');
const BASE_SETTINGS = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))).filter(([k]) => !k.startsWith('grain.')));
const PORT = 9339;
const SECONDS = Number(process.env.GRAIN_PERF_SECONDS || 20);
fs.mkdirSync(OUT, { recursive: true });
const writeSettings = (extra = {}) => fs.writeFileSync(SETTINGS, JSON.stringify({ ...BASE_SETTINGS, ...extra }, null, 2));

// ------------------------------------------------------------------ CDP
class Cdp {
  static async connect() {
    let target;
    for (let i = 0; i < 120 && !target; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page' && /workbench\.html/.test(t.url));
      } catch { /* not up yet */ }
      if (!target) await sleep(500);
    }
    if (!target) throw new Error('workbench target not found');
    const c = new Cdp();
    c.ws = new WebSocket(target.webSocketDebuggerUrl);
    c.id = 0; c.pending = new Map();
    c.ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && c.pending.has(d.id)) { c.pending.get(d.id)(d); c.pending.delete(d.id); } };
    await new Promise((r, j) => { c.ws.onopen = r; c.ws.onerror = j; });
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((r) => this.pending.set(id, r));
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description || ''));
    return r.result?.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* */ } }
}

// ------------------------------------------------------------------ processes
const parseTime = (t) => { const p = t.split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
function procs() {
  const out = execFileSync('ps', ['-axo', 'pid=,time=,rss=,command='], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const list = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m || !m[4].includes(APP)) continue;
    const cmd = m[4];
    const type = /--type=gpu-process/.test(cmd) ? 'gpu' : /--type=renderer/.test(cmd) ? 'renderer' : /--type=/.test(cmd) ? 'other' : 'main';
    list.push({ pid: +m[1], cpu: parseTime(m[2]), rssMB: +m[3] / 1024, type });
  }
  return list;
}
const gpuUtil = () => { try { const m = /"Device Utilization %"=(\d+)/.exec(execFileSync('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'], { encoding: 'utf8' })); return m ? +m[1] : null; } catch { return null; } };

const GRAIN_STATS = `window.__grain ? { frames: window.__grain.stats.frames, frameMs: window.__grain.stats.frameMs, particles: window.__grain.stats.particles, generateMs: window.__grain.stats.generateMs, hosts: window.__grain.stats.hosts, paused: window.__grain.paused() } : {}`;

async function measure(cdp, label, { seconds = SECONDS, typing = false } = {}) {
  const g0 = await cdp.eval(GRAIN_STATS);
  await cdp.eval('window.__lt = []');
  const p0 = procs(), t0 = Date.now();
  const gpu = [], latency = [];
  const stop = Date.now() + seconds * 1000;
  let tick = 0;
  if (typing) await clickIntoEditor(cdp);
  while (Date.now() < stop) {
    if (typing) {
      // one keystroke, then wait for the next rendered frame: input-to-paint latency
      const k0 = performance.now();
      await cdp.send('Input.insertText', { text: tick % 40 === 39 ? '\n' : 'a' });
      await cdp.eval('new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))');
      latency.push(performance.now() - k0);
      tick++;
      if (tick % 10 === 0) gpu.push(gpuUtil());
      await sleep(80);
    } else {
      gpu.push(gpuUtil());
      await sleep(1000);
    }
  }
  const p1 = procs(), wall = (Date.now() - t0) / 1000;
  const g = await cdp.eval(GRAIN_STATS);
  const extra = await cdp.eval('({ heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null, longTasks: window.__lt.length, longestTaskMs: Math.max(0, ...window.__lt) })');
  const byType = {};
  for (const q of p1) {
    const a = p0.find((x) => x.pid === q.pid);
    const t = (byType[q.type] ??= { cpuPct: 0, rssMB: 0 });
    t.cpuPct += a ? ((q.cpu - a.cpu) / wall) * 100 : 0;
    t.rssMB += q.rssMB;
  }
  const gpuVals = gpu.filter((v) => v !== null);
  latency.sort((a, b) => a - b);
  const pct = (p) => latency.length ? +latency[Math.min(latency.length - 1, Math.floor(latency.length * p))].toFixed(1) : null;
  const row = {
    label, seconds: +wall.toFixed(1),
    fps: g.frames !== undefined && g0.frames !== undefined ? +((g.frames - g0.frames) / wall).toFixed(1) : null,
    jsFrameMs: g.frameMs !== undefined ? +g.frameMs.toFixed(2) : null,
    particles: g.particles ?? null, paused: g.paused ?? null,
    rendererCpu: +(byType.renderer?.cpuPct ?? 0).toFixed(1), gpuProcCpu: +(byType.gpu?.cpuPct ?? 0).toFixed(1),
    totalCpu: +Object.values(byType).reduce((s, t) => s + t.cpuPct, 0).toFixed(1),
    rendererRssMB: Math.round(byType.renderer?.rssMB ?? 0), gpuRssMB: Math.round(byType.gpu?.rssMB ?? 0),
    jsHeapMB: extra.heapMB !== null ? +extra.heapMB.toFixed(1) : null,
    gpuUtilAvgPct: gpuVals.length ? +(gpuVals.reduce((a, b) => a + b, 0) / gpuVals.length).toFixed(1) : null,
    longTasks: extra.longTasks, longestTaskMs: +extra.longestTaskMs.toFixed(0),
    ...(typing ? { keys: latency.length, keyToPaintMsP50: pct(0.5), keyToPaintMsP95: pct(0.95), keyToPaintMsMax: pct(1) } : {}),
  };
  console.log(JSON.stringify(row));
  return row;
}

async function clickIntoEditor(cdp) {
  const pos = await cdp.eval(`(() => { const r = document.querySelector('.part.editor .monaco-editor .view-lines').getBoundingClientRect(); return { x: r.left + 300, y: r.top + 400 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
}

// ------------------------------------------------------------------ session
function cleanEnv() { const e = {}; for (const [k, v] of Object.entries(process.env)) if (!/^(VSCODE_|ELECTRON_)/.test(k)) e[k] = v; return e; }
async function session(fn) {
  fs.rmSync(path.join(USER_DATA, 'Backups'), { recursive: true, force: true });   // no restored dirty buffers from typing runs
  const child = spawn(EXE, ['--user-data-dir', USER_DATA, '--extensions-dir', EXT_DIR, '--new-window', '--skip-welcome', '--skip-release-notes',
    `--extensionDevelopmentPath=${EXT}`, `--remote-debugging-port=${PORT}`, path.join(WORKSPACE, 'perf-typing.txt')], { env: cleanEnv(), stdio: 'ignore' });
  const cdp = await Cdp.connect();
  try {
    await cdp.send('Runtime.enable');
    for (let i = 0; i < 60 && !(await cdp.eval('!!document.querySelector(".part.editor .monaco-editor .view-lines")')); i++) await sleep(500);
    await cdp.eval(`(() => { window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask' }); })()`);
    raise(child.pid);
    await sleep(5000);
    return await fn(cdp);
  } finally {
    cdp.close();
    child.kill('SIGTERM');
    await sleep(3000);
  }
}
// Window focus is changed like a user would, by bringing another app to the front. Measurements that need
// real focus tracking run before any synthetic input: once DevTools has injected input, Chromium keeps
// reporting the page as focused. (Minimize is checked in integration.mjs through Electron's window API.)
const raise = (pid) => execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`]);
const blurVsCode = () => execFileSync('osascript', ['-e', 'tell application "Finder" to activate']);

const results = { machine: {}, without: [], with: [], behaviour: {} };
results.machine = {
  cpu: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim(),
  memGB: Math.round(+execFileSync('sysctl', ['-n', 'hw.memsize'], { encoding: 'utf8' }) / 2 ** 30),
  macOS: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
  vscode: status(APP_ROOT, STATE).version,
};

// 1. without Grain (extension loaded, VS Code files untouched)
writeSettings();
restore(APP_ROOT, STATE);
await session(async (cdp) => {
  results.machine.dpr = await cdp.eval('devicePixelRatio');
  results.without.push(await measure(cdp, 'without Grain: idle'));
  blurVsCode(); await sleep(2500);
  results.without.push(await measure(cdp, 'without Grain: window unfocused', { seconds: 8 }));
  results.without.push(await measure(cdp, 'without Grain: typing (~10 keys/s)', { typing: true }));
});

// 2. with Grain, Signature Rose preset (the extension writes the config on activation)
apply(APP_ROOT, STATE, { 'grain-inject.js': fs.readFileSync(path.join(EXT, 'dist', 'grain-inject.js')), 'grain-config.json': '{}' });
await session(async (cdp) => {
  for (let i = 0; i < 80 && !(await cdp.eval('!!(window.__grain && window.__grain.stats.frames > 5)')); i++) await sleep(250);
  results.behaviour.startup = await cdp.eval(`({ timeline: window.__grain.stats.startup, particles: window.__grain.stats.particles, generateMs: window.__grain.stats.generateMs, hosts: window.__grain.stats.hosts, box: window.__grain.stats.box })`);
  results.with.push(await measure(cdp, 'Grain 135k @20fps: idle'));
  blurVsCode(); await sleep(2500);
  const b = await measure(cdp, 'Grain 135k: window unfocused', { seconds: 8 });
  results.with.push(b);
  results.behaviour.unfocused = { paused: b.paused, fps: b.fps };
  writeSettings({ 'grain.paused': true }); await sleep(3000);
  results.with.push(await measure(cdp, 'Grain 135k: paused (still flower)', { seconds: 12 }));
  writeSettings({ 'grain.pauseWhenUnfocused': false }); await sleep(3000);
  results.with.push(await measure(cdp, 'Grain 135k @20fps: unfocused, pauseWhenUnfocused off', { seconds: 12 }));
  writeSettings({ 'grain.pauseWhenUnfocused': false, 'grain.frameRate': 30 }); await sleep(3000);
  results.with.push(await measure(cdp, 'Grain 135k @30fps: idle', { seconds: 12 }));
  writeSettings({ 'grain.pauseWhenUnfocused': false, 'grain.flowerSize': 60 }); await sleep(3000);
  results.with.push(await measure(cdp, 'Grain 135k @20fps, size 60%: idle', { seconds: 12 }));
  writeSettings(); await sleep(3000);
  results.with.push(await measure(cdp, 'Grain 135k @20fps: typing (~10 keys/s)', { typing: true }));
});
restore(APP_ROOT, STATE);
writeSettings();
results.behaviour.restoredPristine = status(APP_ROOT, STATE).pristine;
fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results.behaviour, null, 1));

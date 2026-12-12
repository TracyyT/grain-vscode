// Measured performance + focus/minimize behaviour, without Playwright (whose focus emulation hides blur).
// Launches the sandbox copy with a DevTools port (sandbox only) and reads stats over raw CDP.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { EXE, APP, APP_ROOT, USER_DATA, EXT_DIR, WORKSPACE, sleep } from './sandbox.mjs';

const require = createRequire(import.meta.url);
const patcher = require('../extension/patcher.js');
const HERE = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.resolve(HERE, '../results/raw');
const STATE = path.join(path.dirname(USER_DATA), 'perf-state');
const PORT = 9339;
const SECONDS = Number(process.env.GRAIN_PERF_SECONDS || 20);
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- CDP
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

// ---------------------------------------------------------------- processes
const parseTime = (t) => { const p = t.split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
function procs() {
  const out = execFileSync('ps', ['-axo', 'pid=,time=,rss=,command='], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const list = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m || !m[4].includes(APP)) continue;
    const cmd = m[4];
    const type = /--type=gpu-process/.test(cmd) ? 'gpu' : /--type=renderer/.test(cmd) ? 'renderer' : /--type=utility/.test(cmd) ? (/extensionHost|node\.mojom/.test(cmd) ? 'utility' : 'utility') : /--type=/.test(cmd) ? 'other' : 'main';
    list.push({ pid: +m[1], cpu: parseTime(m[2]), rssMB: +m[3] / 1024, type });
  }
  return list;
}
const gpuUtil = () => { try { const m = /"Device Utilization %"=(\d+)/.exec(execFileSync('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'], { encoding: 'utf8' })); return m ? +m[1] : null; } catch { return null; } };

async function measure(cdp, label, seconds = SECONDS, during) {
  const g0 = await cdp.eval('window.__grain ? window.__grain.stats.frames : null');
  const p0 = procs(), t0 = Date.now();
  const gpu = [];
  const stop = Date.now() + seconds * 1000;
  let tick = 0;
  while (Date.now() < stop) {
    if (during) await during(tick++);
    gpu.push(gpuUtil());
    await sleep(during ? 100 : 1000);
  }
  const p1 = procs(), wall = (Date.now() - t0) / 1000;
  const g = await cdp.eval('window.__grain ? { frames: window.__grain.stats.frames, frameMsAvg: window.__grain.stats.frameMsAvg, particles: window.__grain.stats.particles, paused: window.__grain.paused(), heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null } : { heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null }');
  const byType = {};
  for (const q of p1) {
    const a = p0.find((x) => x.pid === q.pid);
    const t = (byType[q.type] ??= { cpuPct: 0, rssMB: 0 });
    t.cpuPct += a ? ((q.cpu - a.cpu) / wall) * 100 : 0;
    t.rssMB += q.rssMB;
  }
  for (const t of Object.values(byType)) { t.cpuPct = +t.cpuPct.toFixed(1); t.rssMB = Math.round(t.rssMB); }
  const gpuVals = gpu.filter((v) => v !== null);
  const row = {
    label, seconds: +wall.toFixed(1),
    fps: g0 !== null && g.frames !== undefined ? +((g.frames - g0) / wall).toFixed(1) : null,
    jsFrameMs: g.frameMsAvg !== undefined ? +g.frameMsAvg.toFixed(2) : null,
    particles: g.particles ?? null, paused: g.paused ?? null,
    rendererCpu: byType.renderer?.cpuPct, gpuProcCpu: byType.gpu?.cpuPct, totalCpu: +Object.values(byType).reduce((s, t) => s + t.cpuPct, 0).toFixed(1),
    rendererRssMB: byType.renderer?.rssMB, gpuRssMB: byType.gpu?.rssMB, jsHeapMB: g.heapMB !== null ? +g.heapMB.toFixed(1) : null,
    gpuUtilAvgPct: gpuVals.length ? +(gpuVals.reduce((a, b) => a + b, 0) / gpuVals.length).toFixed(1) : null,
  };
  console.log(JSON.stringify(row));
  return row;
}

// ---------------------------------------------------------------- session
function cleanEnv() { const e = {}; for (const [k, v] of Object.entries(process.env)) if (!/^(VSCODE_|ELECTRON_)/.test(k)) e[k] = v; return e; }
async function session(fn) {
  const child = spawn(EXE, ['--user-data-dir', USER_DATA, '--extensions-dir', EXT_DIR, '--new-window', '--skip-welcome', '--skip-release-notes',
    `--remote-debugging-port=${PORT}`, path.join(WORKSPACE, 'perf-typing.txt')], { env: cleanEnv(), stdio: 'ignore' });
  const cdp = await Cdp.connect();
  try {
    await cdp.send('Runtime.enable');
    for (let i = 0; i < 60 && !(await cdp.eval('!!document.querySelector(".part.editor .monaco-editor .view-lines")')); i++) await sleep(500);
    // fixed window size (same for every scenario)
    const win = await cdp.send('Browser.getWindowForTarget');
    if (win.result) await cdp.send('Browser.setWindowBounds', { windowId: win.result.windowId, bounds: { left: 60, top: 60, width: 1400, height: 900, windowState: 'normal' } });
    await sleep(4000);
    return await fn(cdp, win.result?.windowId);
  } finally {
    cdp.close();
    child.kill('SIGTERM');
    await sleep(3000);
  }
}
const typing = (cdp) => async (tick) => {
  if (tick === 0) {
    const pos = await cdp.eval(`(() => { const r = document.querySelector('.part.editor .monaco-editor .view-lines').getBoundingClientRect(); return { x: r.left + 300, y: r.top + 400 }; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  }
  await cdp.send('Input.insertText', { text: tick % 40 === 39 ? '\n' : 'a' });
};

const results = { machine: {}, unpatched: [], patched: [], behaviour: {} };
results.machine = {
  cpu: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim(),
  memGB: Math.round(+execFileSync('sysctl', ['-n', 'hw.memsize'], { encoding: 'utf8' }) / 2 ** 30),
  macOS: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
  vscode: patcher.status(APP_ROOT, STATE).version,
};

if (process.env.GRAIN_PERF_MODE === 'cost') {
  patcher.restore(APP_ROOT, STATE);
  patcher.apply(APP_ROOT, STATE, { 'grain-inject.js': fs.readFileSync(path.join(HERE, '../inject/grain-inject.js')), 'grain-config.json': '{}' });
  const rows = [];
  await session(async (cdp) => {
    for (let i = 0; i < 40 && !(await cdp.eval('!!(window.__grain && window.__grain.stats.frames > 5)')); i++) await sleep(250);
    for (const d of ['', 'noBlit', 'noGL', 'clearOnly', 'loopOnly']) {
      await cdp.eval(`window.__grain.configure({ debug: '${d}' })`); await sleep(1500);
      rows.push(await measure(cdp, `cost: ${d || 'full'}`, 8));
    }
    await cdp.eval('window.__grain.pause(true)'); await sleep(1500);
    rows.push(await measure(cdp, 'cost: paused', 8));
  });
  patcher.restore(APP_ROOT, STATE);
  fs.writeFileSync(path.join(OUT, 'cost.json'), JSON.stringify(rows, null, 2));
  process.exit(0);
}

if (process.env.GRAIN_PERF_MODE === 'rows') {
  patcher.restore(APP_ROOT, STATE);
  patcher.apply(APP_ROOT, STATE, { 'grain-inject.js': fs.readFileSync(path.join(HERE, '../inject/grain-inject.js')), 'grain-config.json': JSON.stringify({ pauseOnBlur: false }) });
  const rows = [];
  await session(async (cdp) => {
    for (let i = 0; i < 40 && !(await cdp.eval('!!(window.__grain && window.__grain.stats.frames > 5)')); i++) await sleep(250);
    for (const [n, fps] of [[120000, 30], [30000, 15], [30000, 20], [30000, 30], [30000, 60]]) {
      await cdp.eval(`window.__grain.configure({ particles: ${n}, fps: ${fps} })`); await sleep(1500);
      rows.push(await measure(cdp, `grain ${n / 1000}k @${fps}fps (pauseOnBlur off)`));
    }
  });
  patcher.restore(APP_ROOT, STATE);
  fs.writeFileSync(path.join(OUT, 'perf-rows.json'), JSON.stringify(rows, null, 2));
  process.exit(0);
}

// 1. unpatched baseline
patcher.restore(APP_ROOT, STATE);
await session(async (cdp) => {
  results.machine.dpr = await cdp.eval('devicePixelRatio');
  results.unpatched.push(await measure(cdp, 'unpatched idle'));
  results.unpatched.push(await measure(cdp, 'unpatched typing (10 chars/s)', SECONDS, typing(cdp)));
  execFileSync('osascript', ['-e', 'tell application "Finder" to activate']);
  await sleep(2500);
  results.unpatched.push(await measure(cdp, 'unpatched window unfocused', 8));
});

// 2. patched
patcher.apply(APP_ROOT, STATE, { 'grain-inject.js': fs.readFileSync(path.join(HERE, '../inject/grain-inject.js')), 'grain-config.json': '{}' });
await session(async (cdp, windowId) => {
  for (let i = 0; i < 40 && !(await cdp.eval('!!(window.__grain && window.__grain.stats.frames > 5)')); i++) await sleep(250);
  results.behaviour.palette = await cdp.eval('window.__grain.stats.palette');
  results.behaviour.canvas = await cdp.eval(`(() => { const c = document.querySelector('.grain-canvas'); return { w: c.width, h: c.height }; })()`);
  results.behaviour.genMs = {};
  for (const n of [10000, 30000, 60000, 120000]) {
    await cdp.eval(`window.__grain.configure({ particles: ${n} })`);
    results.behaviour.genMs[n] = await cdp.eval('window.__grain.stats.genMs');
    await sleep(1500);
    results.patched.push(await measure(cdp, `grain ${n / 1000}k @30fps idle`));
  }
  for (const fps of [15, 20, 60]) {
    await cdp.eval(`window.__grain.configure({ particles: 30000, fps: ${fps} })`); await sleep(1500);
    results.patched.push(await measure(cdp, `grain 30k @${fps}fps idle`));
  }
  await cdp.eval('window.__grain.configure({ fps: 30 })'); await sleep(1500);
  results.patched.push(await measure(cdp, 'grain 30k @30fps typing (10 chars/s)', SECONDS, typing(cdp)));
  await cdp.eval('window.__grain.pause(true)'); await sleep(1500);
  results.patched.push(await measure(cdp, 'grain 30k paused (static)'));
  await cdp.eval('window.__grain.pause(false)'); await sleep(1500);

  // minimize: rendering must stop
  if (windowId) {
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    await sleep(2500);
    const m = await measure(cdp, 'grain 30k minimized', 8);
    results.patched.push(m);
    results.behaviour.minimized = { paused: m.paused, fps: m.fps, visibility: await cdp.eval('document.visibilityState'), hasFocus: await cdp.eval('document.hasFocus()') };
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await sleep(2500);
  }
  // focus loss: bring Finder to the front (does not touch VS Code)
  results.behaviour.focusedBefore = await cdp.eval('({ hasFocus: document.hasFocus(), paused: window.__grain.paused() })');
  execFileSync('osascript', ['-e', 'tell application "Finder" to activate']);
  await sleep(2500);
  const b = await measure(cdp, 'grain 30k window unfocused', 8);
  results.patched.push(b);
  results.behaviour.blurred = { paused: b.paused, fps: b.fps, hasFocus: await cdp.eval('document.hasFocus()') };
});
patcher.restore(APP_ROOT, STATE);
results.behaviour.restoredPristine = patcher.status(APP_ROOT, STATE).pristine;
fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results.behaviour, null, 1));

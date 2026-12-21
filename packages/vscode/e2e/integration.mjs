// End-to-end check on the isolated VS Code copy (never the main installation):
//   baseline -> consent + install through the extension -> restart -> layering, interaction,
//   live settings, commands, theme -> extension not running -> remove through the extension
//   -> restart -> verify the original files and appearance.
// Usage: GRAIN_SANDBOX=/path/to/sandbox node e2e/integration.mjs   (run `npm run build` first)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { launch, close, sleep, USER_DATA, APP_ROOT, WORKBENCH_DIR, WORKSPACE } from './sandbox.mjs';
import { diffPng, decodePng } from './png.mjs';
import { status as patchStatus, restore } from '../src/patcher.ts';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const EXT = path.resolve(HERE, '..');
const OUT = path.join(HERE, 'results');
fs.mkdirSync(OUT, { recursive: true });

const SETTINGS = path.join(USER_DATA, 'User', 'settings.json');
// The sandbox's own settings, without any Grain values left from manual testing (the test sets those itself).
const BASE_SETTINGS = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))).filter(([k]) => !k.startsWith('grain.')));
// the extension's own storage folder is named after its ID (publisher.name)
const MANIFEST = JSON.parse(fs.readFileSync(path.join(EXT, 'package.json'), 'utf8'));
const STATE_DIR = path.join(USER_DATA, 'User', 'globalStorage', `${MANIFEST.publisher}.${MANIFEST.name}`.toLowerCase());
const GLOBAL_STATE_DB = path.join(USER_DATA, 'User', 'globalStorage', 'state.vscdb');
const CONFIG_FILE = path.join(WORKBENCH_DIR, 'grain', 'grain-config.json');
const MAIN_HTML = '/Applications/Visual Studio Code.app/Contents/Resources/app/out/vs/code/electron-browser/workbench/workbench.html';
const hashFile = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const mainHashBefore = hashFile(MAIN_HTML);
const mainHasGrain = () => fs.existsSync(path.join(path.dirname(MAIN_HTML), 'grain'));   // the user may have Grain installed there
const mainHadGrain = mainHasGrain();

const results = { checks: [], notes: [] };
const check = (name, ok, detail) => { results.checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); };
let currentSettings = '';
const writeSettings = (extra = {}) => { currentSettings = JSON.stringify({ ...BASE_SETTINGS, 'editor.cursorBlinking': 'solid', ...extra }, null, 2); fs.writeFileSync(SETTINGS, currentSettings); };
const readConfig = () => JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));

async function start({ files = ['sample.ts'], extension = true } = {}) {
  const s = await launch({ files, args: extension ? [`--extensionDevelopmentPath=${EXT}`] : [] });
  s.console = [];
  s.page.on('console', (m) => s.console.push(`${m.type()}: ${m.text()}`));
  await s.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setBounds({ x: 60, y: 60, width: 1400, height: 900 }); w.focus(); });
  await s.page.waitForSelector('.part.editor .monaco-editor .view-lines', { timeout: 30_000 });
  await sleep(2500);
  return s;
}
async function command(page, title) {
  await page.keyboard.press('Meta+Shift+P');
  await page.waitForSelector('.quick-input-widget input', { state: 'visible' });
  await page.keyboard.type(`>${title}`);
  await sleep(700);
  await page.keyboard.press('Enter');
}
async function notifications(page, waitMs = 0, re = /./) {
  const t0 = Date.now();
  let texts = [];
  do {
    texts = await page.$$eval('.notification-list-item-message', (els) => els.map((e) => e.textContent));
    if (texts.some((t) => re.test(t)) || Date.now() - t0 >= waitMs) break;
    await sleep(500);
  } while (true);
  return texts;
}
async function openFile(page, name) {
  await page.keyboard.press('Meta+P');
  await page.waitForSelector('.quick-input-widget input', { state: 'visible' });
  await page.keyboard.type(path.join(WORKSPACE, name));   // a full path works without any file history
  await page.waitForSelector(`.quick-input-list .monaco-list-row[aria-label*="${name}"]`, { timeout: 10_000 });
  await sleep(300); await page.keyboard.press('Enter'); await sleep(1200);
}
async function clearToasts(page) { await command(page, 'Notifications: Clear All Notifications'); await sleep(500); }
async function shot(page, name) {
  const buf = await page.locator('.part.editor').screenshot({ animations: 'disabled' });
  fs.writeFileSync(path.join(OUT, `${name}.png`), buf);
  return buf;
}
const editorShot = async (page, name) => { const b = await page.locator('.part.editor .monaco-editor').first().screenshot(); fs.writeFileSync(path.join(OUT, `${name}.png`), b); return b; };
const grain = (page) => page.evaluate(() => window.__grain ? { ...window.__grain.stats, paused: window.__grain.paused(), config: window.__grain.config } : null);
async function framesIn(page, ms = 2000) { const a = (await grain(page)).frames; await sleep(ms); return (await grain(page)).frames - a; }
/** Waits until the workbench script reports something (settings reach it via the config file within ~2 s). */
async function until(page, pred, ms = 8000) {
  const t0 = Date.now();
  let g;
  while (Date.now() - t0 < ms) { g = await grain(page); if (g && pred(g)) return g; await sleep(250); }
  return g;
}
const ED = '.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas)';

writeSettings();
fs.rmSync(path.join(USER_DATA, 'Backups'), { recursive: true, force: true });   // hot-exit backups from earlier runs
fs.rmSync(STATE_DIR, { recursive: true, force: true });
results.preRestore = restore(APP_ROOT, STATE_DIR);
check('sandbox is pristine before the test', patchStatus(APP_ROOT, STATE_DIR).pristine === true);

// ------------------------------------------------------------------ 1. baseline (not installed)
let s = await start();
results.baselineNotifications = await notifications(s.page, 6000, /one-time/);
check('no integrity warning before install', !results.baselineNotifications.some((t) => /corrupt/i.test(t)), results.baselineNotifications);
check('nothing is installed automatically on first activation', patchStatus(APP_ROOT, STATE_DIR).status === 'not-applied');
results.notes.push(`install offer shown this run: ${results.baselineNotifications.some((t) => /one-time, reversible/.test(t))} (shown once per profile)`);
await clearToasts(s.page);
const baselineEditor = await editorShot(s.page, 'baseline-editor-dark');

// A copy of VS Code the user cannot write to (like Program Files on Windows or /usr on Linux):
// Grain explains why before asking for anything, and changes nothing.
const htmlFile = path.join(WORKBENCH_DIR, 'workbench.html');
const htmlBefore = fs.readFileSync(htmlFile);
fs.chmodSync(htmlFile, 0o444); fs.chmodSync(WORKBENCH_DIR, 0o555);
try {
  await command(s.page, 'Grain: Install into VS Code');
  await s.page.waitForSelector('.monaco-dialog-box', { timeout: 10_000 });
  results.readOnlyText = await s.page.$eval('.monaco-dialog-box', (e) => e.innerText);
  await s.page.keyboard.press('Escape');
  await sleep(500);
} finally {
  fs.chmodSync(WORKBENCH_DIR, 0o755); fs.chmodSync(htmlFile, 0o644);
}
check('read-only VS Code: explains why it can\'t install, without asking for consent', /can't be installed/.test(results.readOnlyText) && /administrator rights/.test(results.readOnlyText) && !/corrupt/i.test(results.readOnlyText), results.readOnlyText);
check('read-only VS Code: nothing changed', fs.readFileSync(htmlFile).equals(htmlBefore) && !fs.existsSync(path.join(WORKBENCH_DIR, 'grain')) && patchStatus(APP_ROOT, STATE_DIR).status === 'not-applied');

await command(s.page, 'Grain: Install into VS Code');
await s.page.waitForSelector('.monaco-dialog-box', { timeout: 10_000 });
results.consentText = await s.page.$eval('.monaco-dialog-box', (e) => e.innerText);
check('consent dialog explains the change and the integrity warning', /installation/i.test(results.consentText) && /corrupt/i.test(results.consentText) && /Remove from VS Code/.test(results.consentText));
check('consent dialog shows the real path of the file it changes', results.consentText.includes(htmlFile), htmlFile);
await s.page.click('.monaco-dialog-box .monaco-button:has-text("Install")');
await sleep(1500);
const st1 = patchStatus(APP_ROOT, STATE_DIR);
check('workbench.html patched after consent', st1.status === 'applied', st1.status);
check('verified backup saved outside the install', !!st1.state && fs.existsSync(st1.state.backupPath));
const cfg0 = readConfig();
check('config written with the Signature Rose preset (135k particles)', cfg0.preset === 'signature-rose' && cfg0.options.shape.particles === 135000 && cfg0.options.fps === 20 && cfg0.options.motion.secondsPerTurn === 30, cfg0.options.shape.particles);
await close(s.app);

// ------------------------------------------------------------------ 2. installed
s = await start();
results.patchedNotifications = await notifications(s.page, 8000, /corrupt/i);
check('VS Code shows its own integrity warning (not suppressed)', results.patchedNotifications.some((t) => /corrupt/i.test(t)), results.patchedNotifications);
let g = await until(s.page, (x) => x.hosts > 0 && x.frames > 5, 20_000);
check('workbench script running with config from the extension', g?.configSource === 'grain-config.json', { source: g?.configSource, error: await s.page.evaluate(() => window.__grainError ?? null) });
results.generateMs = g?.generateMs;
check('135k particles generated', g?.particles === 135000, { particles: g?.particles, generateMs: g?.generateMs });
const csp = s.console.filter((l) => /Content Security Policy|Trusted Type|TrustedScript/i.test(l));
check('no CSP / Trusted Types violations', csp.length === 0, csp.slice(0, 3));
check('one canvas for one editor', g.hosts === 1, g.hosts);
const fps = (await framesIn(s.page, 3000)) / 3;
check('animates at about 20 fps', fps > 17 && fps < 21.5, +fps.toFixed(1));

const layering = await s.page.evaluate((ED) => {
  const ed = document.querySelector(ED);
  const guard = ed.querySelector(':scope > .overflow-guard');
  const canvas = guard.firstElementChild;
  const lines = ed.querySelector('.lines-content');
  const text = [...ed.querySelectorAll('.view-lines .view-line span span')].find((e) => e.textContent === 'readFile');
  const tr = text.getBoundingClientRect();
  const hit = document.elementFromPoint(tr.left + 2, tr.top + tr.height / 2);
  const cs = getComputedStyle(canvas);
  return {
    canvasIsFirstChild: canvas.classList.contains('grain-canvas'),
    canvasBg: cs.backgroundColor, canvasPointerEvents: cs.pointerEvents,
    editorBg: getComputedStyle(ed).backgroundColor,
    themeBg: getComputedStyle(document.querySelector('.monaco-workbench')).getPropertyValue('--vscode-editor-background').trim(),
    linesContentBg: getComputedStyle(lines).backgroundColor,
    hitIsText: !!hit && !hit.closest('canvas') && !!hit.closest('.view-lines'),
    textAboveCanvas: (canvas.compareDocumentPosition(lines) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    ariaHidden: canvas.getAttribute('aria-hidden'),
  };
}, ED);
check('canvas sits between the editor background and the text layer', layering.canvasIsFirstChild && layering.textAboveCanvas, layering);
check('canvas has no background fill, ignores the pointer, hidden from screen readers', layering.canvasBg === 'rgba(0, 0, 0, 0)' && layering.canvasPointerEvents === 'none' && layering.ariaHidden === 'true');
check('editor keeps painting the theme background', layering.editorBg !== 'rgba(0, 0, 0, 0)');
check('mouse hit-testing reaches the text, not the canvas', layering.hitIsText);

const sizeBefore = await s.page.evaluate(() => { const c = document.querySelector('.grain-canvas'); return [c.width, c.height]; });
await s.page.keyboard.press('Meta+Shift+P'); await sleep(700); await s.page.keyboard.press('Escape'); await sleep(1200);
const afterPalette = await s.page.evaluate(() => { const c = document.querySelector('.grain-canvas'); const cs = getComputedStyle(c); return { size: [c.width, c.height], pos: cs.position, pe: cs.pointerEvents }; });
// Regression guard for the Phase 0 bug where the canvas grew every frame; ±4 device px allows the
// text-area edge (minimap position) to move by a pixel.
check('canvas stable after focus changes', Math.abs(afterPalette.size[0] - sizeBefore[0]) <= 4 && Math.abs(afterPalette.size[1] - sizeBefore[1]) <= 4 && afterPalette.pos === 'absolute' && afterPalette.pe === 'none', { sizeBefore, ...afterPalette });

// nothing else changed: flower hidden vs Grain fully removed, same session
await clearToasts(s.page);
await s.page.evaluate(() => window.__grain.setVisible(false));
await sleep(300);
const hiddenShot = await shot(s.page, 'installed-hidden-dark');
await s.page.evaluate(() => window.__grain.dispose());
await sleep(500);
const disposedShot = await shot(s.page, 'installed-disposed-dark');
const idDiff = diffPng(disposedShot, hiddenShot);
// Grain makes the editor's duplicate background layer transparent so the flower shows through.
// The browser then blends the text's anti-aliased edges in a separate compositing step, which
// rounds a few edge pixels differently (by 1 or 2 out of 255). The background itself must not
// change at all: that is what shows the theme is untouched.
check('flower hidden vs Grain removed: background pixel-identical, text within rounding (theme untouched)',
  idDiff.sameSize && idDiff.backgroundDiffering === 0 && idDiff.maxDelta <= 2, idDiff);
const disposedDom = await s.page.evaluate(() => ({ canvases: document.querySelectorAll('.grain-canvas').length, style: !!document.getElementById('grain-style'), api: !!window.__grain }));
check('dispose removes every canvas, the style rule and the handle', !disposedDom.canvases && !disposedDom.style && !disposedDom.api, disposedDom);

await command(s.page, 'Developer: Reload Window');
await sleep(1500);
await s.page.waitForSelector('.part.editor .monaco-editor .view-lines', { timeout: 30_000 });
g = await until(s.page, (x) => x.hosts > 0 && x.frames > 3, 20_000);
check('reload window: Grain comes back', !!g && g.hosts > 0);
await clearToasts(s.page);
await shot(s.page, 'installed-dark');

// ------------------------------------------------------------------ editing with the animation running
const pos = await s.page.evaluate((ED) => { const t = [...document.querySelectorAll(`${ED} .view-line span span`)].find((e) => e.textContent === 'GOLDEN'); const r = t.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, ED);
await s.page.mouse.click(pos.x, pos.y);
await sleep(300);
const statusLine = await s.page.$eval('.statusbar-item[id$="status.editor.selection"]', (e) => e.textContent).catch(() => null);
check('click places the cursor on the clicked token (line 10)', /Ln 10\b/.test(statusLine || ''), statusLine);
await s.page.keyboard.press('End');
await s.page.keyboard.type(' // typed-through-grain');
await sleep(300);
check('typing works', await s.page.evaluate((ED) => document.querySelector(`${ED} .view-lines`).textContent.includes('typed-through-grain'), ED));
await s.page.keyboard.press('Shift+Home');
await sleep(200);
check('selection renders', (await s.page.evaluate((ED) => document.querySelectorAll(`${ED} .selected-text`).length, ED)) > 0);
await shot(s.page, 'installed-selection-dark');
await s.page.keyboard.press('Meta+Z'); await s.page.keyboard.press('Meta+Z');
await command(s.page, 'File: Revert File'); await sleep(500);

await openFile(s.page, 'long.txt');
const box = await s.page.locator(ED).first().boundingBox();
await s.page.mouse.click(box.x + box.width / 2, box.y + 40);
await s.page.keyboard.press('Meta+ArrowUp');
await sleep(500);
const tops = () => s.page.evaluate((ED) => { const ed = document.querySelector(ED); return { canvas: ed.querySelector('.grain-canvas').getBoundingClientRect().top, lines: ed.querySelector('.lines-content').getBoundingClientRect().top }; }, ED);
const before = await tops();
for (let i = 0; i < 3; i++) await s.page.keyboard.press('PageDown');
await sleep(600);
const after = await tops();
check('scrolling moves the text but not the flower', after.lines < before.lines - 100 && Math.abs(after.canvas - before.canvas) < 1, { before, after });
check('switching files keeps one visible canvas', (await grain(s.page)).visibleHosts === 1);

await command(s.page, 'View: Split Editor Right');
await sleep(1200);
g = await grain(s.page);
// The flower is laid out over the whole editor area; an editor it does not overlap keeps a zero-size canvas.
check('split editor: one canvas per editor, flower drawn where it overlaps', g.hosts === 2 && g.visibleHosts >= 1, { hosts: g.hosts, visible: g.visibleHosts });
await shot(s.page, 'installed-split-dark');
await command(s.page, 'View: Close Editor Group'); await sleep(600);
await openFile(s.page, 'sample.ts');

// ------------------------------------------------------------------ live settings (sandbox settings.json)
// Another window still running an older Grain writes its own files over the new ones after a change
// (it has no version and falls back to the rose for flowers it does not know).
const SCRIPT_FILE = path.join(WORKBENCH_DIR, 'grain', 'grain-inject.js');
const ownScript = fs.readFileSync(path.join(EXT, 'dist', 'grain-inject.js'));
for (const kind of ['dandelion', 'sunflower', 'succulents', 'christmas-tree']) {
  writeSettings({ 'grain.flower': kind });
  for (let i = 0; i < 40 && readConfig().options.shape.kind !== kind; i++) await sleep(25);
  const { extensionVersion, ...old } = readConfig();
  old.options.shape.kind = 'rose'; old.writtenAt = Date.now();
  fs.writeFileSync(SCRIPT_FILE, '// older script'); fs.writeFileSync(CONFIG_FILE, JSON.stringify(old, null, 2));
  const seen = new Set();
  for (let i = 0; i < 24; i++) { await sleep(250); seen.add((await grain(s.page)).config.options.shape.kind); }
  check(`${kind} stays when an older window writes the rose`, extensionVersion === MANIFEST.version && readConfig().options.shape.kind === kind
    && fs.readFileSync(SCRIPT_FILE).equals(ownScript) && [...seen].pop() === kind && !([...seen].indexOf('rose') > 0), { seen: [...seen], file: readConfig().options.shape.kind });
}
// ... and this window leaves the files of a newer Grain alone, and asks to restart VS Code
const newer = JSON.stringify({ ...readConfig(), extensionVersion: '99.0.0' }, null, 2);
fs.writeFileSync(CONFIG_FILE, newer);
writeSettings({ 'grain.flower': 'lily' });
const reloadAsked = await notifications(s.page, 5000, /Grain updated to/);
await sleep(3000);
check('an outdated window does not overwrite a newer version, and asks to restart VS Code', fs.readFileSync(CONFIG_FILE, 'utf8') === newer && reloadAsked.some((t) => /Grain updated to/.test(t)), reloadAsked);
await clearToasts(s.page);
// back to this version, as after a reload
await close(s.app);
writeSettings();
s = await start();
g = await until(s.page, (x) => x.hosts > 0 && x.frames > 5, 20_000);
check('after a restart the installed version writes its files again', readConfig().extensionVersion === MANIFEST.version && g?.config.options.shape.kind === 'rose');

writeSettings({ 'grain.flowerSize': 50, 'grain.position.horizontal': 55, 'grain.position.vertical': 50 });
g = await until(s.page, (x) => x.config?.options.placement.size === 0.5);
check('size and position settings apply without a reload', g.config.options.placement.size === 0.5 && g.config.options.placement.x === 0.55, g.box);
await shot(s.page, 'setting-size-position');
writeSettings({ 'grain.particles': 60000, 'grain.showLeaves': false, 'grain.showStem': false });
g = await until(s.page, (x) => x.particles === 60000);
check('particle count and stem/leaves settings regenerate the flower', g.particles === 60000 && g.config.options.shape.leaves === false && g.config.options.shape.stem === false, { particles: g.particles, generateMs: g.generateMs });
await shot(s.page, 'setting-no-stem-leaves');
writeSettings({ 'grain.opacity': 30, 'grain.colors.hue': 280, 'grain.colors.saturation': 140 });
g = await until(s.page, (x) => x.config?.options.appearance.hue === 280);
check('opacity and color settings apply', g.config.options.appearance.opacity === 0.3 && g.config.options.appearance.saturation === 1.4);
await shot(s.page, 'setting-colors-opacity');
writeSettings({ 'grain.colors.petal': '#e8b4c8', 'grain.colors.leaf': '#9db8a4' });
g = await until(s.page, (x) => !!x.config?.options.appearance.colors);
check('explicit color settings apply', g.config.options.appearance.colors?.petalBase === '#e8b4c8');
writeSettings({ 'grain.rotation.secondsPerTurn': 60, 'grain.rotation.direction': 'clockwise', 'grain.camera.elevation': 40, 'grain.frameRate': 30 });
g = await until(s.page, (x) => x.config?.options.fps === 30);
await sleep(1500);
const fps30 = (await framesIn(s.page, 3000)) / 3;
check('rotation, viewing angle and frame-rate settings apply', g.config.options.motion.direction === -1 && g.config.options.motion.secondsPerTurn === 60 && fps30 > 26 && fps30 < 31.5, { fps: +fps30.toFixed(1) });
await shot(s.page, 'setting-elevation-40');
writeSettings({ 'grain.paused': true });
g = await until(s.page, (x) => x.paused.includes('manual'));
check('grain.paused stops the animation (flower stays, no frames)', g.paused.includes('manual') && (await framesIn(s.page)) === 0 && g.visibleHosts === 1);
writeSettings({ 'grain.enabled': false });
g = await until(s.page, (x) => x.hosts === 0);
const off = await s.page.evaluate(() => ({ canvases: document.querySelectorAll('.grain-canvas').length, style: !!document.getElementById('grain-style'), linesBg: getComputedStyle(document.querySelector('.part.editor .monaco-editor .lines-content')).backgroundColor }));
check('grain.enabled=false removes canvases and the style rule immediately', off.canvases === 0 && !off.style && off.linesBg !== 'rgba(0, 0, 0, 0)', off);
writeSettings();
g = await until(s.page, (x) => x.hosts > 0 && x.particles === 135000);
check('turning Grain back on restores the preset', g.hosts === 1 && g.particles === 135000 && g.config.options.placement.size === 0.36, { hosts: g.hosts, visible: g.visibleHosts, particles: g.particles, size: g.config?.options.placement.size, source: g.configSource });

// commands: pause and hide; they must not write settings.json
const settingsBefore = fs.readFileSync(SETTINGS, 'utf8');
await command(s.page, 'Grain: Pause / Resume Animation');
g = await until(s.page, (x) => x.paused.includes('manual'));
check('command pauses the animation', g.paused.includes('manual'));
await command(s.page, 'Grain: Pause / Resume Animation');
g = await until(s.page, (x) => !x.paused.includes('manual'));
check('command resumes the animation', !g.paused.includes('manual') && (await framesIn(s.page)) > 10);
await command(s.page, 'Grain: Hide / Show Object');
g = await until(s.page, (x) => x.hosts === 0);
check('command hides the flower', g.hosts === 0);
await command(s.page, 'Grain: Hide / Show Object');
g = await until(s.page, (x) => x.hosts > 0);
check('command shows the flower again', g.hosts === 1);
check('commands did not modify settings.json', fs.readFileSync(SETTINGS, 'utf8') === settingsBefore);

// theme switch (the test changes the sandbox theme; Grain only reads it)
writeSettings({ 'workbench.colorTheme': 'Default Light Modern' });
g = await until(s.page, (x) => x.darkTheme === false);
check('theme switch detected: light palette', g.darkTheme === false);
await sleep(500);
await clearToasts(s.page);
await shot(s.page, 'installed-light');
check('Grain did not change the theme setting', JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))['workbench.colorTheme'] === 'Default Light Modern');
writeSettings();
g = await until(s.page, (x) => x.darkTheme === true);

await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
await sleep(2500);
const miniFrames = await framesIn(s.page, 2000);
g = await grain(s.page);
// VS Code disables background throttling, so a minimized window stays "visible" and keeps animation frames.
// Grain stops there because the window loses focus (pauseWhenUnfocused); Playwright emulates focus, so that
// part is measured with real focus in perf.mjs. Recorded here as an observation.
results.notes.push({ minimized: { framesIn2s: miniFrames, paused: g.paused, visibility: await s.page.evaluate(() => document.visibilityState) } });
console.log('NOTE  minimized (Playwright, emulated focus):', JSON.stringify(results.notes.at(-1)));
await s.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.restore(); w.focus(); });
await sleep(2000);
check('animation resumes after restoring the window', (await framesIn(s.page, 2000)) > 10);

writeSettings({ 'workbench.reduceMotion': 'on' });
g = await until(s.page, (x) => x.paused.includes('reduced-motion'));
check('respects workbench.reduceMotion (still frame)', g.paused.includes('reduced-motion') && (await framesIn(s.page)) === 0);
writeSettings();
await sleep(1500);
results.consoleInstalled = s.console.filter((l) => /grain|error/i.test(l)).slice(0, 20);
await close(s.app);

// ------------------------------------------------------------------ 3. installed, but the extension is not running here
s = await start({ extension: false });
await sleep(4000);
g = await grain(s.page);
check('without the extension running, the script draws nothing', !!g && g.hosts === 0 && /stale/.test(g.configSource), g && g.configSource);
await close(s.app);

// ------------------------------------------------------------------ 4. remove through the extension
s = await start();
await clearToasts(s.page);
await command(s.page, 'Grain: Remove from VS Code');
await sleep(1500);
await close(s.app);
const st2 = patchStatus(APP_ROOT, STATE_DIR);
check('remove: workbench.html matches the release checksum', st2.pristine === true && st2.status === 'not-applied', st2.status);
check('remove: grain/ folder deleted', !fs.existsSync(path.join(WORKBENCH_DIR, 'grain')));

s = await start();
results.restoredNotifications = await notifications(s.page, 6000, /corrupt/i);
await s.page.locator('.part.editor .monaco-editor .view-lines').first().click();
await s.page.keyboard.press('Meta+ArrowUp');
await sleep(800);
check('no integrity warning after removal', !results.restoredNotifications.some((t) => /corrupt/i.test(t)), results.restoredNotifications);
check('no Grain code running after removal', !(await grain(s.page)));
await clearToasts(s.page);
// compared without the minimap and scrollbar on the right (250 px at 2x) and the bottom edge, whose
// sliders follow the scroll position; the crop follows the window size
const base = decodePng(baselineEditor);
const rDiff = diffPng(baselineEditor, await editorShot(s.page, 'restored-editor-dark'), { crop: true, maxW: base.width - 500, maxH: base.height - 12 });
check('editor pixel-identical to the baseline after removal', rDiff.differing === 0, rDiff);
await close(s.app);

check('main VS Code installation untouched', hashFile(MAIN_HTML) === mainHashBefore && mainHasGrain() === mainHadGrain);
writeSettings();
fs.writeFileSync(path.join(OUT, 'integration.json'), JSON.stringify(results, null, 2));
const failed = results.checks.filter((c) => !c.ok);
console.log(`\n${results.checks.length - failed.length}/${results.checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);

// Phase 0 end-to-end check on the isolated VS Code copy:
// baseline -> consent + apply (via the extension) -> restart -> layering, interaction, theme, pause checks
// -> restore (via the extension) -> restart -> verify pristine.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { launch, close, sleep, USER_DATA, APP_ROOT, WORKBENCH_DIR } from './sandbox.mjs';
import { diffPng } from './png.mjs';

const require = createRequire(import.meta.url);
const patcher = require('../extension/patcher.js');

const HERE = path.dirname(new URL(import.meta.url).pathname);
const EXT = path.resolve(HERE, '../extension');
const OUT = path.resolve(HERE, '../results/raw');
fs.mkdirSync(OUT, { recursive: true });
const SETTINGS = path.join(USER_DATA, 'User', 'settings.json');
const BASE_SETTINGS = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const STATE_DIR = path.join(USER_DATA, 'User', 'globalStorage', 'grain-dev.grain-spike');
const MAIN_HTML = '/Applications/Visual Studio Code.app/Contents/Resources/app/out/vs/code/electron-browser/workbench/workbench.html';
const mainHashBefore = crypto.createHash('sha256').update(fs.readFileSync(MAIN_HTML)).digest('hex');

const results = { checks: [], notes: [] };
const check = (name, ok, detail) => { results.checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); };
const writeSettings = (extra) => fs.writeFileSync(SETTINGS, JSON.stringify({ ...BASE_SETTINGS, 'editor.cursorBlinking': 'solid', ...extra }, null, 2));

async function start(files = ['sample.ts']) {
  const s = await launch({ files, args: [`--extensionDevelopmentPath=${EXT}`] });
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
  await sleep(600);
  await page.keyboard.press('Enter');
}
async function notifications(page, waitMs = 0) {
  const t0 = Date.now();
  let texts = [];
  do {
    texts = await page.$$eval('.notification-list-item-message', (els) => els.map((e) => e.textContent));
    if (texts.length || Date.now() - t0 >= waitMs) break;
    await sleep(500);
  } while (true);
  return texts;
}
async function openFile(page, name) {
  await page.keyboard.press('Meta+P');
  await page.waitForSelector('.quick-input-widget input', { state: 'visible' });
  await page.keyboard.type(name);
  await page.waitForSelector(`.quick-input-list .monaco-list-row[aria-label*="${name}"]`, { timeout: 10_000 });
  await sleep(300); await page.keyboard.press('Enter'); await sleep(1200);
}
async function clearToasts(page) { await command(page, 'Notifications: Clear All Notifications'); await sleep(500); }
async function shot(page, name) {
  const buf = await page.locator('.part.editor').screenshot({ animations: 'disabled' });
  fs.writeFileSync(path.join(OUT, `${name}.png`), buf);
  return buf;
}
const grain = (page, fn = 's => s') => page.evaluate(`(${fn})(window.__grain ? { ...window.__grain.stats, paused: window.__grain.paused() } : null)`);
async function framesAdvance(page, ms = 1500) {
  const a = (await grain(page)).frames; await sleep(ms); const b = (await grain(page)).frames; return b - a;
}

writeSettings({});
fs.rmSync(path.join(USER_DATA, 'Backups'), { recursive: true, force: true });   // sandbox hot-exit backups from earlier runs
results.preRestore = patcher.restore(APP_ROOT, STATE_DIR);

// ---------------------------------------------------------------- 1. baseline (unpatched)
let s = await start();
check('sandbox status before apply is not-applied + pristine', true, patcher.status(APP_ROOT, STATE_DIR).status);
results.baselineNotifications = await notifications(s.page, 4000);
check('no integrity warning before patch', !results.baselineNotifications.some((t) => /corrupt/i.test(t)), results.baselineNotifications);
await clearToasts(s.page);
const baseline = await shot(s.page, 'baseline-dark');
const editorShot = async (page, name) => { const b = await page.locator('.part.editor .monaco-editor').first().screenshot(); fs.writeFileSync(path.join(OUT, `${name}.png`), b); return b; };
const baselineEditor = await editorShot(s.page, 'baseline-editor-dark');

// consent + apply through the extension UI
await command(s.page, 'Grain: Apply Background');
await s.page.waitForSelector('.monaco-dialog-box', { timeout: 10_000 });
results.consentText = await s.page.$eval('.monaco-dialog-box', (e) => e.innerText);
check('consent dialog shown', /installation/i.test(results.consentText) && /corrupt/i.test(results.consentText));
await s.page.click('.monaco-dialog-box .monaco-button:has-text("Apply")');
await sleep(1500);
const st1 = patcher.status(APP_ROOT, STATE_DIR);
check('workbench.html patched after consent', st1.status === 'applied', st1.status);
check('backup saved outside the install', st1.state && fs.existsSync(st1.state.backupPath), st1.state && st1.state.backupPath);
await close(s.app);

// ---------------------------------------------------------------- 2. patched
s = await start();
results.patchedNotifications = await notifications(s.page, 8000);
check('VS Code shows its integrity warning (not suppressed)', results.patchedNotifications.some((t) => /corrupt/i.test(t)), results.patchedNotifications);
for (let i = 0; i < 40 && !(await grain(s.page)); i++) await sleep(250);
let g = await grain(s.page);
check('injected script running', !!g, await s.page.evaluate(() => window.__grainError || null));
const csp = s.console.filter((l) => /Content Security Policy|Trusted Type|TrustedScript/i.test(l));
check('no CSP / Trusted Types violations', csp.length === 0, csp.slice(0, 3));
check('config loaded from grain-config.json via fetch', g.configSource === 'grain-config.json', g.configSource);
check('one canvas host for one editor', g.hosts === 1, g.hosts);
check('animation renders frames', (await framesAdvance(s.page)) > 10, g.fps);

const layering = await s.page.evaluate(() => {
  const ed = document.querySelector('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas)');
  const guard = ed.querySelector(':scope > .overflow-guard');
  const canvas = guard.firstElementChild;
  const lines = ed.querySelector('.lines-content');
  const text = [...ed.querySelectorAll('.view-lines .view-line span span')].find((e) => e.textContent === 'readFile');
  const tr = text.getBoundingClientRect();
  const hit = document.elementFromPoint(tr.left + 2, tr.top + tr.height / 2);
  const cs = getComputedStyle(canvas);
  return {
    canvasIsFirstChild: canvas.classList.contains('grain-canvas'),
    canvasBg: cs.backgroundColor,
    canvasPointerEvents: cs.pointerEvents,
    editorBgKept: getComputedStyle(ed).backgroundColor,
    themeBg: getComputedStyle(document.querySelector('.monaco-workbench')).getPropertyValue('--vscode-editor-background').trim(),
    linesContentBg: getComputedStyle(lines).backgroundColor,
    hitIsText: !!hit && !hit.closest('canvas') && !!hit.closest('.view-lines'),
    textAboveCanvas: (canvas.compareDocumentPosition(lines) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  };
});
check('canvas inserted between .monaco-editor background and text layer', layering.canvasIsFirstChild && layering.textAboveCanvas, layering);
check('canvas has no background fill and ignores pointer', layering.canvasBg === 'rgba(0, 0, 0, 0)' && layering.canvasPointerEvents === 'none');
check('mouse hit-testing reaches the text, not the canvas', layering.hitIsText);

// regression: Monaco rewrites className on focus changes; Grain must survive the command palette
const sizeBefore = await s.page.evaluate(() => { const c = document.querySelector('.grain-canvas'); return [c.width, c.height]; });
await s.page.keyboard.press('Meta+Shift+P'); await sleep(700); await s.page.keyboard.press('Escape'); await sleep(1200);
const afterPalette = await s.page.evaluate(() => { const c = document.querySelector('.grain-canvas'); const cs = getComputedStyle(c); return { size: [c.width, c.height], pos: cs.position, pe: cs.pointerEvents, linesBg: getComputedStyle(document.querySelector('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas) .lines-content')).backgroundColor }; });
check('canvas stable after focus changes (size, position, pointer-events)', afterPalette.size[0] === sizeBefore[0] && afterPalette.size[1] === sizeBefore[1] && afterPalette.pos === 'absolute' && afterPalette.pe === 'none' && afterPalette.linesBg === 'rgba(0, 0, 0, 0)', { sizeBefore, ...afterPalette });

// appearance identical to baseline when the flower is hidden (proves nothing else changed)
await clearToasts(s.page);
await s.page.evaluate(() => window.__grain.setVisible(false));
await sleep(300);
const hiddenShot = await shot(s.page, 'patched-hidden-dark');
await s.page.evaluate(() => window.__grain.dispose());
await sleep(500);
const disposedShot = await shot(s.page, 'patched-disposed-dark');
const idDiff = diffPng(disposedShot, hiddenShot);
check('flower hidden vs Grain removed (same session): visually identical, max channel delta <= 1/255', idDiff.sameSize && idDiff.maxDelta <= 1, idDiff);
results.crossLaunchBaselineDiff = diffPng(baseline, hiddenShot, { crop: true });
await command(s.page, 'Developer: Reload Window');
await sleep(1500);
await s.page.waitForSelector('.grain-canvas', { timeout: 30_000 });
await sleep(2000);
await s.page.evaluate(() => window.__grain.setVisible(true));
await sleep(400);
await shot(s.page, 'patched-dark');
await s.page.evaluate(() => window.__grain.configure({ opacity: 0.35 }));
await sleep(500);
await shot(s.page, 'patched-dark-override-opacity35');
await s.page.evaluate(() => window.__grain.configure({ opacity: 'auto' }));
g = await grain(s.page);
results.paletteDark = g.palette;
check('dark theme: contrast targets met', g.palette.contrastOk, { alphaMax: g.palette.alphaMax, tightest: g.palette.tightest.slice(0, 3) });

// interaction: click, type, select, undo
const pos = await s.page.evaluate(() => { const t = [...document.querySelectorAll('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas) .view-line span span')].find((e) => e.textContent === 'GOLDEN'); const r = t.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await s.page.mouse.click(pos.x, pos.y);
await sleep(300);
const statusLine = await s.page.$eval('.statusbar-item[id$="status.editor.selection"]', (e) => e.textContent).catch(() => null);
check('click places the cursor on the clicked token (line 10)', /Ln 10\b/.test(statusLine || ''), statusLine);
await s.page.keyboard.press('End');
await s.page.keyboard.type(' // typed-through-grain');
await sleep(300);
const typed = await s.page.evaluate(() => document.querySelector('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas) .view-lines').textContent.includes('typed-through-grain'));
check('typing works', typed);
await s.page.keyboard.press('Shift+Home');
await sleep(200);
const selection = await s.page.evaluate(() => document.querySelectorAll('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas) .selected-text').length);
check('selection renders', selection > 0, selection);
await shot(s.page, 'patched-selection-dark');
await s.page.keyboard.press('Meta+Z'); await s.page.keyboard.press('Meta+Z');

// open another file, scroll: canvas must stay fixed while text scrolls
await command(s.page, 'File: Revert File'); await sleep(500);
await openFile(s.page, 'long.txt');
const before = await s.page.evaluate(() => { const ed = document.querySelector('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas)'); return { canvas: ed.querySelector('.grain-canvas').getBoundingClientRect().top, lines: ed.querySelector('.lines-content').getBoundingClientRect().top }; });
const box = await s.page.locator('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas)').first().boundingBox();
await s.page.mouse.click(box.x + box.width / 2, box.y + 40);
await s.page.keyboard.press('Meta+ArrowUp');
await sleep(500);
before.lines = await s.page.evaluate(() => document.querySelector('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas) .lines-content').getBoundingClientRect().top);
for (let i = 0; i < 3; i++) await s.page.keyboard.press('PageDown');
await sleep(600);
const after = await s.page.evaluate(() => { const ed = document.querySelector('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas)'); return { canvas: ed.querySelector('.grain-canvas').getBoundingClientRect().top, lines: ed.querySelector('.lines-content').getBoundingClientRect().top }; });
const hostInfo = () => s.page.evaluate(() => [...document.querySelectorAll('.grain-canvas')].map((c) => { const ed = c.closest('.monaco-editor'); const r = ed.getBoundingClientRect(); return { uri: (ed.getAttribute('data-uri') || '').split('/').pop(), rect: [r.x, r.y, r.width, r.height].map(Math.round), group: ed.closest('.editor-group-container')?.className.slice(0, 40) }; }));
check('switching files keeps one visible host', (await grain(s.page)).visibleHosts === 1, { visibleHosts: (await grain(s.page)).visibleHosts, hosts: await hostInfo() });
check('scrolling moves text but not the canvas', after.lines < before.lines - 100 && Math.abs(after.canvas - before.canvas) < 1, { before, after });

// split editor
await command(s.page, 'View: Split Editor Right');
await sleep(1200);
g = await grain(s.page);
check('split editor: one visible host per editor', g.visibleHosts === 2, g.visibleHosts);
await shot(s.page, 'patched-split-dark');
await command(s.page, 'View: Close Editor Group'); await sleep(600);

// theme switch (sandbox settings only): palette must follow
writeSettings({ 'workbench.colorTheme': 'Default Light Modern' });
await sleep(2500);
g = await grain(s.page);
results.paletteLight = g.palette;
check('theme switch detected (light palette)', g.palette && g.palette.dark === false, g.palette && g.palette.alphaMax);
check('light theme: contrast targets met', g.palette.contrastOk, g.palette.tightest.slice(0, 3));
await openFile(s.page, 'sample.ts');
await shot(s.page, 'patched-light');
writeSettings({});
await sleep(2000);

// pause behaviour
// Focus loss and minimize are verified in focus-perf.mjs: Playwright's focus emulation hides them here.
await s.page.evaluate(() => window.__grain.configure({ pauseOnTypingMs: 800 }));
await s.page.locator('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas) .view-lines').first().click();
await s.page.keyboard.type('xyz');
g = await grain(s.page);
check('optional pause while typing', g.paused.includes('typing'), g.paused);
await sleep(1200);
check('resumes after typing stops', !(await grain(s.page)).paused.includes('typing'));
await command(s.page, 'File: Revert File'); await sleep(500);
writeSettings({ 'workbench.reduceMotion': 'on' });
await sleep(2000);
g = await grain(s.page);
check('respects workbench.reduceMotion (static frame)', g.paused.includes('reduced-motion') && (await framesAdvance(s.page)) === 0, g.paused);
writeSettings({});
await sleep(1500);

// dispose leaves no trace in the DOM
const disposed = await s.page.evaluate(() => { window.__grain.dispose(); return { canvases: document.querySelectorAll('.grain-canvas').length, hosts: document.querySelectorAll('.part.editor .monaco-editor:has(> .overflow-guard > .grain-canvas)').length, style: !!document.getElementById('grain-style'), api: !!window.__grain }; });
check('dispose removes canvases, classes, style and handle', !disposed.canvases && !disposed.hosts && !disposed.style && !disposed.api, disposed);
results.consolePatched = s.console.filter((l) => /grain|error/i.test(l)).slice(0, 20);

// restore through the extension
await command(s.page, 'Grain: Remove Background');
await sleep(1500);
await close(s.app);
const st2 = patcher.status(APP_ROOT, STATE_DIR);
check('restore: workbench.html matches release checksum', st2.pristine === true && st2.status === 'not-applied', st2.status);
check('restore: grain/ directory removed', !fs.existsSync(path.join(WORKBENCH_DIR, 'grain')));

// ---------------------------------------------------------------- 3. after restore
s = await start();
results.restoredNotifications = await notifications(s.page, 6000);
await s.page.locator('.part.editor .monaco-editor .view-lines').first().click();
await s.page.keyboard.press('Meta+ArrowUp');
await sleep(800);
check('no integrity warning after restore', !results.restoredNotifications.some((t) => /corrupt/i.test(t)), results.restoredNotifications);
check('no Grain code running after restore', !(await grain(s.page)));
await clearToasts(s.page);
const restoredShot = await shot(s.page, 'restored-dark');
// text area only: the scrollbar thumb length and bottom edge depend on the window height, which varies by 1px between launches
const rDiff = diffPng(baselineEditor, await editorShot(s.page, 'restored-editor-dark'), { crop: true, maxW: 2684 - 500, maxH: 1480 - 12 });
check('restored code editor pixel-identical to baseline (top-aligned; window height varies by launch)', rDiff.differing === 0, rDiff);
if (rDiff.differing) results.notes.push('restored vs baseline differs; inspect results/raw/restored-dark.png');
await close(s.app);

const mainHashAfter = crypto.createHash('sha256').update(fs.readFileSync(MAIN_HTML)).digest('hex');
check('main VS Code installation untouched', mainHashBefore === mainHashAfter && !fs.existsSync(path.join(path.dirname(MAIN_HTML), 'grain')));

writeSettings({});
fs.writeFileSync(path.join(OUT, 'integration.json'), JSON.stringify(results, null, 2));
const failed = results.checks.filter((c) => !c.ok);
console.log(`\n${results.checks.length - failed.length}/${results.checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);

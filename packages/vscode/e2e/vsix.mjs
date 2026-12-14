// End-to-end check of the packaged extension on the isolated VS Code copy (never the main install):
//   install the .vsix → Grain is set up (as after "Grain: Install into VS Code") → the extension runs
//   from the package and records the installation → uninstall the extension → restart VS Code →
//   the uninstall script has restored workbench.html to the release checksum.
// Usage: npm run package -w grain-3d && node e2e/vsix.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { APP, APP_ROOT, USER_DATA, EXT_DIR, WORKSPACE, launch, close, sleep } from './sandbox.mjs';
import { apply, restore, status } from '../src/patcher.ts';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'package.json'), 'utf8'));
const VSIX = path.join(ROOT, '..', `${PKG.name}-${PKG.version}.vsix`);
const ID = `${PKG.publisher}.${PKG.name}`.toLowerCase();
const STATE = path.join(USER_DATA, 'User', 'globalStorage', ID);
const MAIN_HTML = '/Applications/Visual Studio Code.app/Contents/Resources/app/out/vs/code/electron-browser/workbench/workbench.html';
const sha = (f) => (fs.existsSync(f) ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : null);

if (!APP.includes('grain-sandbox')) throw new Error('not the sandbox');
if (!fs.existsSync(VSIX)) throw new Error(`build the package first: ${VSIX}`);
const mainBefore = sha(MAIN_HTML);

let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); };

function cli(...args) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(VSCODE_|ELECTRON_)/.test(k)) env[k] = v;
  const r = spawnSync(path.join(APP_ROOT, 'bin', 'code'), ['--user-data-dir', USER_DATA, '--extensions-dir', EXT_DIR, ...args], { env, encoding: 'utf8' });
  return `${r.stdout}${r.stderr}`.trim();
}
const installedDir = () => fs.readdirSync(EXT_DIR).filter((d) => d.startsWith(`${ID}-`)).map((d) => path.join(EXT_DIR, d))
  .find((d) => fs.existsSync(path.join(d, 'package.json')));

// start clean
if (status(APP_ROOT, STATE).status === 'applied') restore(APP_ROOT, STATE);

console.log(cli('--install-extension', VSIX, '--force'));
const ext = installedDir();
check('the .vsix installs', !!ext && fs.existsSync(path.join(ext, 'dist', 'uninstall.js')), ext && path.basename(ext));

// what "Grain: Install into VS Code" does after the user confirms
apply(APP_ROOT, STATE, { 'grain-inject.js': fs.readFileSync(path.join(ext, 'dist', 'grain-inject.js')), 'grain-config.json': '{}' });

let s = await launch({ files: ['src/main.ts'] });
let g = null;
for (let i = 0; i < 40 && !(g?.hosts >= 1 && g?.source === 'grain-config.json'); i++) {
  await sleep(500);
  g = await s.page.evaluate(() => (window.__grain ? { hosts: window.__grain.stats.hosts, particles: window.__grain.stats.particles, source: window.__grain.stats.configSource } : null));
}
check('the packaged extension runs and the flower is drawn', g?.hosts >= 1 && g?.particles > 0 && g?.source === 'grain-config.json', g);
const recorded = JSON.parse(fs.readFileSync(path.join(ext, '.grain-installs.json'), 'utf8'));
check('the installation is recorded for the uninstall script', recorded.includes(APP_ROOT), recorded);
await close(s.app);

console.log(cli('--uninstall-extension', ID));
check('still installed in VS Code right after uninstalling (VS Code runs the clean-up at its next start)', status(APP_ROOT, STATE).status === 'applied');

// VS Code marks the extension as removed at its next start, and deletes it (running its
// "vscode:uninstall" script) at a later start: restart until that has happened
let st = status(APP_ROOT, STATE), starts = 0;
while (starts < 3 && (st.status === 'applied' || st.grainDirExists)) {
  s = await launch({ files: ['src/main.ts'] });
  starts++;
  for (let i = 0; i < 30 && (st.status === 'applied' || st.grainDirExists); i++) { await sleep(500); st = status(APP_ROOT, STATE); }
  await close(s.app);
}
console.log(`VS Code starts until clean-up: ${starts}`);
check('after the restart, workbench.html is restored', st.status !== 'applied' && st.pristine === true, { status: st.status, pristine: st.pristine });
check('Grain\'s folder inside VS Code is removed', !st.grainDirExists);
await sleep(1000);
check('the extension is gone', !installedDir());
check('main VS Code installation untouched', sha(MAIN_HTML) === mainBefore);

console.log(`\n${failed ? `${failed} check(s) failed` : 'all checks passed'}`);
process.exitCode = failed ? 1 : 0;

// Launch helper for the isolated VS Code copy used for Grain end-to-end tests.
// Never points at /Applications/Visual Studio Code.app.
import { _electron as electron } from 'playwright-core';
import os from 'node:os';
import path from 'node:path';

// Location of the isolated copy created by setup-sandbox.mjs.
export const SB = process.env.GRAIN_SANDBOX ?? path.join(os.tmpdir(), 'grain-sandbox');
export const APP = path.join(SB, 'app', 'Visual Studio Code.app');
export const EXE = path.join(APP, 'Contents', 'MacOS', 'Code');
export const APP_ROOT = path.join(APP, 'Contents', 'Resources', 'app');
export const WORKBENCH_DIR = path.join(APP_ROOT, 'out', 'vs', 'code', 'electron-browser', 'workbench');
export const USER_DATA = path.join(SB, 'user-data');
export const EXT_DIR = path.join(SB, 'extensions');
export const WORKSPACE = path.join(SB, 'workspace');

if (APP.startsWith('/Applications/')) throw new Error('refusing to touch the main install');

/** Environment without inherited VS Code / Electron variables (they could attach to the user's running VS Code). */
function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(VSCODE_|ELECTRON_)/.test(k)) continue;
    env[k] = v;
  }
  return env;
}

export async function launch({ files = [], args = [] } = {}) {
  const app = await electron.launch({
    executablePath: EXE,
    args: [
      '--user-data-dir', USER_DATA,
      '--extensions-dir', EXT_DIR,
      '--skip-release-notes',
      '--skip-welcome',
      '--new-window',
      ...args,
      ...files.map((f) => path.join(WORKSPACE, f)),
    ],
    env: cleanEnv(),
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.monaco-workbench', { timeout: 60_000 });
  return { app, page };
}

export async function close(app) {
  try { await app.close(); } catch { /* already gone */ }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Grain extension: consent, install, remove, status, and passing Grain's settings to the
// workbench script. It reads only Grain's own settings; the only writes to settings.json are
// the changes the user makes in the Grain settings panel.
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { recordInstall, forgetInstall } from './installs';
import * as patcher from './patcher';
import { openPanel } from './panel/panel';
import { buildConfig, SETTINGS, type ToggleState, type UserSettings } from './config';

const PAUSED = 'grain.pausedByCommand';
const HIDDEN = 'grain.hiddenByCommand';
const OFFERED = 'grain.installOffered';

const CONSENT_DETAIL = [
  'Grain draws behind your code by adding one line to a file inside the VS Code application:',
  '',
  '    resources/app/out/vs/code/electron-browser/workbench/workbench.html',
  '',
  'and a small script next to it. This is not an official VS Code feature.',
  '',
  '• VS Code will report that its installation "appears to be corrupt". Grain does not hide this warning.',
  '• The original file is backed up and verified. "Grain: Remove from VS Code" puts it back exactly.',
  '• VS Code updates remove the change; Grain asks before installing it again.',
  '• Your theme, settings and files are not modified.',
].join('\n');

let ctx: vscode.ExtensionContext;
const appRoot = () => vscode.env.appRoot;
const stateDir = () => ctx.globalStorageUri.fsPath;

function userSettings(): UserSettings {
  const cfg = vscode.workspace.getConfiguration('grain');
  const out: UserSettings = {};
  for (const key of SETTINGS) {
    const v = cfg.inspect(key)?.globalValue;   // only values the user set; unset keys follow the preset
    if (v !== undefined) out[key] = v;
  }
  return out;
}
const toggles = (): ToggleState => ({
  pausedByCommand: ctx.globalState.get<boolean>(PAUSED, false),
  hiddenByCommand: ctx.globalState.get<boolean>(HIDDEN, false),
});
const configJson = () => JSON.stringify(buildConfig(userSettings(), toggles()), null, 2);
const injectScript = () => fs.readFileSync(path.join(ctx.extensionPath, 'dist', 'grain-inject.js'));

function safeStatus(): patcher.StatusReport | null {
  try { return patcher.status(appRoot(), stateDir()); } catch { return null; }
}

/** Sends the current settings to the workbench script (and a newer script after an extension update). */
function push(): void {
  const s = safeStatus();
  if (s?.status !== 'applied' || !s.grainDirExists) return;
  try {
    patcher.writePayload(appRoot(), 'grain-inject.js', injectScript());
    patcher.writePayload(appRoot(), 'grain-config.json', configJson());
  } catch (e) {
    vscode.window.showErrorMessage(`Grain could not update its settings file: ${(e as Error).message}`);
  }
}

async function offerReload(message: string): Promise<void> {
  const choice = await vscode.window.showInformationMessage(message, 'Reload Window');
  if (choice === 'Reload Window') await vscode.commands.executeCommand('workbench.action.reloadWindow');
}

async function install(): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    'Install Grain into VS Code? This modifies a file in the VS Code installation.',
    { modal: true, detail: CONSENT_DETAIL },
    'Install',
  );
  if (choice !== 'Install') return;
  try {
    const r = patcher.apply(appRoot(), stateDir(), { 'grain-inject.js': injectScript(), 'grain-config.json': configJson() });
    recordInstall(ctx.extensionPath, appRoot());
    if (r.changed) await offerReload('Grain is installed. Reload the window (or restart VS Code) to see it. Other open windows show it after a reload.');
    else { push(); vscode.window.showInformationMessage('Grain is already installed.'); }
  } catch (e) {
    vscode.window.showErrorMessage(`Grain was not installed: ${(e as Error).message}`);
  }
}

async function remove(): Promise<void> {
  try {
    const r = patcher.restore(appRoot(), stateDir());
    forgetInstall(ctx.extensionPath, appRoot());
    const verified = r.pristine === true ? 'VS Code\'s files match the original release again.' : 'Could not verify against the release checksum.';
    await offerReload(`Grain was removed from VS Code. ${verified} Reload or restart to finish.`);
  } catch (e) {
    vscode.window.showErrorMessage(`Grain could not restore VS Code's files: ${(e as Error).message}`);
  }
}

function status(): void {
  const s = safeStatus();
  if (!s) { vscode.window.showErrorMessage('Grain: this VS Code layout is not supported.'); return; }
  const label = {
    'applied': 'installed',
    'not-applied': 'not installed',
    'lost-after-update': 'removed by a VS Code update',
    'foreign-modification': 'not installed (workbench.html was changed by another tool)',
  }[s.status];
  const t = toggles();
  const extra = [t.hiddenByCommand && 'hidden', t.pausedByCommand && 'paused'].filter(Boolean).join(', ');
  vscode.window.showInformationMessage(`Grain: ${label}${extra ? ` (${extra})` : ''}. VS Code ${s.version}, workbench.html ${s.pristine ? 'original' : 'modified'}.`);
}

async function toggle(key: string, on: string, off: string): Promise<void> {
  const next = !ctx.globalState.get<boolean>(key, false);
  await ctx.globalState.update(key, next);
  push();
  vscode.window.setStatusBarMessage(next ? on : off, 2500);
  if (safeStatus()?.status !== 'applied') {
    vscode.window.showInformationMessage('Grain is not installed into VS Code yet.', 'Install…').then((c) => { if (c) void install(); });
  }
}

export function activate(context: vscode.ExtensionContext): void {
  ctx = context;
  context.subscriptions.push(
    vscode.commands.registerCommand('grain.install', install),
    vscode.commands.registerCommand('grain.remove', remove),
    vscode.commands.registerCommand('grain.status', status),
    vscode.commands.registerCommand('grain.togglePause', () => toggle(PAUSED, 'Grain paused', 'Grain resumed')),
    vscode.commands.registerCommand('grain.toggleVisible', () => toggle(HIDDEN, 'Grain hidden', 'Grain shown')),
    vscode.commands.registerCommand('grain.openSettings', () => openPanel({
      extensionUri: context.extensionUri,
      userSettings,
      installed: () => safeStatus()?.status === 'applied',
    })),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('grain')) push(); }),
  );

  // Writing the config on activation also tells this window's workbench script that the
  // extension is running here (see InjectConfig.writtenAt).
  push();

  const s = safeStatus();
  // remembered for the uninstall script, which restores VS Code's files if the extension is removed
  if (s?.status === 'applied') recordInstall(context.extensionPath, appRoot());
  if (s?.status === 'lost-after-update') {
    // After a VS Code update the change is gone. Ask; never reinstall silently.
    vscode.window.showInformationMessage('A VS Code update removed Grain from the editor background. Install it again?', 'Install…', 'Not now')
      .then((c) => { if (c === 'Install…') void install(); });
  } else if (s?.status === 'not-applied' && !context.globalState.get(OFFERED)) {
    context.globalState.update(OFFERED, true);
    vscode.window.showInformationMessage('Grain draws a particle flower behind your code. This needs a one-time, reversible change to VS Code.', 'Install…', 'Not now')
      .then((c) => { if (c === 'Install…') void install(); });
  }
}

export function deactivate(): void {}

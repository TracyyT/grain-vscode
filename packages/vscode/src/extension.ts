// Grain extension: consent, install, remove, status, and passing Grain's settings to the
// workbench script. It reads only Grain's own settings; the only writes to settings.json are
// the changes the user makes in the Grain settings panel.
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { recordInstall, forgetInstall } from './installs';
import * as patcher from './patcher';
import { checkInstall, type InstallCheck } from './platform';
import { openPanel } from './panel/panel';
import { isNewer, shouldAnnounce, writtenBy } from './versions';
import { buildConfig, SETTINGS, type ToggleState, type UserSettings } from './config';

const PAUSED = 'grain.pausedByCommand';
const HIDDEN = 'grain.hiddenByCommand';
const OFFERED = 'grain.installOffered';
const ANNOUNCED = 'grain.updateAnnounced';

const consentDetail = (html: string) => [
  'Grain draws behind your code by adding one line to a file inside the VS Code application:',
  '',
  `    ${html}`,
  '',
  'and a small script next to it. This is not an official VS Code feature.',
  '',
  '• VS Code will then say its installation "appears to be corrupt". This is expected and harmless: you do not need to reinstall. Grain does not hide this warning.',
  '• The original file is backed up and verified. "Grain: Remove from VS Code" puts it back exactly.',
  '• VS Code updates remove the change; Grain asks before installing it again.',
  '• Your theme, settings and files are not modified.',
].join('\n');

const CANNOT_INSTALL = 'Grain can\'t be installed into this copy of VS Code.';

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
const ownVersion = () => String(ctx.extension.packageJSON.version);
const configJson = () => JSON.stringify({ ...buildConfig(userSettings(), toggles()), extensionVersion: ownVersion() }, null, 2);
const injectScript = () => fs.readFileSync(path.join(ctx.extensionPath, 'dist', 'grain-inject.js'));

function safeStatus(): patcher.StatusReport | null {
  try { return patcher.status(appRoot(), stateDir()); } catch { return null; }
}

/** What kind of installation this is and whether Grain can be installed into it (no writes). */
function installCheck(): InstallCheck | null {
  try { return checkInstall(appRoot(), patcher.locate(appRoot()).dir); } catch { return null; }
}

function explainCannotInstall(check: InstallCheck): void {
  void vscode.window.showWarningMessage(CANNOT_INSTALL, { modal: true, detail: check.message });
}

/** The Grain version that last wrote the settings file. */
function installedVersion(): string | undefined {
  try { return writtenBy(fs.readFileSync(path.join(patcher.locate(appRoot()).grainDir, 'grain-config.json'), 'utf8')); } catch { return undefined; }
}

let askedToReload = false;

/**
 * Sends the current settings to the workbench script (and a newer script after an extension update).
 * If another window already runs a newer Grain, this one leaves the files alone and asks to be
 * reloaded. `activating`: VS Code just started this version, so it is the installed one (also
 * after going back to an older version) and always writes. Returns true if the script changed.
 */
function push(activating = false): boolean {
  const s = safeStatus();
  if (s?.status !== 'applied' || !s.grainDirExists) return false;
  if (!activating && isNewer(installedVersion(), ownVersion())) {
    const newer = installedVersion()!;
    if (!askedToReload && ctx.globalState.get<string>(ANNOUNCED) !== newer) {
      askedToReload = true;
      void ctx.globalState.update(ANNOUNCED, newer);
      void announceUpdate(newer);
    }
    return false;
  }
  try {
    const scriptChanged = patcher.writePayload(appRoot(), 'grain-inject.js', injectScript());
    patcher.writePayload(appRoot(), 'grain-config.json', configJson());
    return scriptChanged;
  } catch (e) {
    vscode.window.showErrorMessage(`Grain could not update its settings file: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Windows still running Grain 0.3.0 or older also write the files when a setting changes, without
 * checking versions. Shortly after a change, put this version's files back if that happened.
 */
let rechecks: NodeJS.Timeout[] = [];
function pushAndRecheck(): void {
  push();
  rechecks.forEach(clearTimeout);
  rechecks = [500, 2500].map((ms) => setTimeout(() => { if (isNewer(ownVersion(), installedVersion())) push(); }, ms));
}

async function offerReload(message: string): Promise<void> {
  const choice = await vscode.window.showInformationMessage(message, 'Reload Window');
  if (choice === 'Reload Window') await vscode.commands.executeCommand('workbench.action.reloadWindow');
}

const QUIT_HINT = process.platform === 'darwin' ? '⌘Q' : 'File > Exit';

/**
 * Tells the user Grain was updated. Every open window keeps running the previous version's script
 * until VS Code restarts, so this asks for a full quit, not a window reload.
 */
async function announceUpdate(version: string): Promise<void> {
  const choice = await vscode.window.showInformationMessage(
    `Grain updated to ${version}. Quit and reopen VS Code (${QUIT_HINT}) to finish.`,
    'Quit VS Code', 'What\'s New',
  );
  if (choice === 'Quit VS Code') await vscode.commands.executeCommand('workbench.action.quit');
  else if (choice === 'What\'s New') await vscode.commands.executeCommand('extension.open', ctx.extension.id, 'changelog');
}

async function install(): Promise<void> {
  // explain first, before asking, if this installation cannot be changed
  const check = installCheck();
  if (!check) { vscode.window.showErrorMessage('Grain: this VS Code layout is not supported (workbench.html was not found).'); return; }
  if (!check.supported) { explainCannotInstall(check); return; }
  const choice = await vscode.window.showWarningMessage(
    'Install Grain into VS Code? This modifies a file in the VS Code installation.',
    { modal: true, detail: consentDetail(patcher.locate(appRoot()).html) },
    'Install',
  );
  if (choice !== 'Install') return;
  try {
    const r = patcher.apply(appRoot(), stateDir(), { 'grain-inject.js': injectScript(), 'grain-config.json': configJson() });
    recordInstall(ctx.extensionPath, appRoot());
    if (r.changed) await offerReload('Grain is installed. Reload the window (or restart VS Code) to see it. VS Code will then say its installation "appears to be corrupt": that is expected and harmless.');
    else { push(); vscode.window.showInformationMessage('Grain is already installed.'); }
  } catch (e) {
    if (e instanceof patcher.PatchError && e.code === 'NOT_WRITABLE') {
      // the folder looked writable but is not (e.g. Windows folder permissions): nothing was changed
      explainCannotInstall({ ...check, supported: false, message: `${READ_ONLY_DETAIL}\n\n(${e.message})` });
      return;
    }
    vscode.window.showErrorMessage(`Grain was not installed, and VS Code was left unchanged: ${(e as Error).message}`);
  }
}

const READ_ONLY_DETAIL = 'Grain could not write to the VS Code installation folder, so nothing was changed. '
  + 'Grain does not ask for administrator rights or change folder permissions.';

async function remove(): Promise<void> {
  try {
    const r = patcher.restore(appRoot(), stateDir());
    forgetInstall(ctx.extensionPath, appRoot());
    const verified = r.pristine === true ? 'VS Code\'s files match the original release again.' : 'Could not verify against the release checksum.';
    await offerReload(`Grain was removed from VS Code. ${verified} Reload or restart to finish.`);
  } catch (e) {
    const hint = e instanceof patcher.PatchError && e.code === 'BUSY' ? '' : ' To restore them by hand, see "Removing Grain manually" in Grain\'s README.';
    vscode.window.showErrorMessage(`Grain could not restore VS Code's files: ${(e as Error).message}${hint}`);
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
  const check = installCheck();
  const where = check ? ` This VS Code copy is ${check.label}${check.supported ? '' : ', so Grain can\'t be installed into it'}.` : '';
  const msg = `Grain: ${label}${extra ? ` (${extra})` : ''}. VS Code ${s.version}, workbench.html ${s.pristine ? 'original' : 'modified'}.${where}`;
  if (check && !check.supported && s.status !== 'applied') {
    vscode.window.showInformationMessage(msg, 'Why?').then((c) => { if (c) explainCannotInstall(check); });
  } else vscode.window.showInformationMessage(msg);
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
      extensionId: context.extension.id,
      userSettings,
      installed: () => safeStatus()?.status === 'applied',
    })),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('grain')) pushAndRecheck(); }),
    { dispose: () => rechecks.forEach(clearTimeout) },
  );

  // Writing the config on activation also tells this window's workbench script that the
  // extension is running here (see InjectConfig.writtenAt).
  const updated = push(true);
  // Shown once per version, in the first window that starts it. The open windows loaded the
  // previous version's script before the new one was written.
  const s0 = safeStatus();
  if (s0?.status === 'applied' && shouldAnnounce(ownVersion(), context.globalState.get<string>(ANNOUNCED), updated)) void announceUpdate(ownVersion());
  void context.globalState.update(ANNOUNCED, ownVersion());

  const s = safeStatus();
  // remembered for the uninstall script, which restores VS Code's files if the extension is removed
  if (s?.status === 'applied') recordInstall(context.extensionPath, appRoot());
  if (s?.status === 'lost-after-update') {
    // After a VS Code update the change is gone. Ask; never reinstall silently.
    vscode.window.showInformationMessage('A VS Code update removed Grain from the editor background. Install it again?', 'Install…', 'Not now')
      .then((c) => { if (c === 'Install…') void install(); });
  } else if (s?.status === 'not-applied' && !context.globalState.get(OFFERED)) {
    context.globalState.update(OFFERED, true);
    const check = installCheck();
    if (check && !check.supported) {
      vscode.window.showInformationMessage(`Grain draws a particle plant behind your code, but ${CANNOT_INSTALL.charAt(0).toLowerCase()}${CANNOT_INSTALL.slice(1)}`, 'Why?')
        .then((c) => { if (c) explainCannotInstall(check); });
    } else {
      vscode.window.showInformationMessage('Grain draws a particle plant behind your code. This needs a one-time, reversible change to VS Code.', 'Install…', 'Not now')
        .then((c) => { if (c === 'Install…') void install(); });
    }
  }
}

export function deactivate(): void {}

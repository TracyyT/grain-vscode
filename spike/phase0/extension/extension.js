// Grain Phase 0 spike extension: consent, apply, restore, status. No other behaviour.
'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const patcher = require('./patcher');

const CONSENT_DETAIL = [
  'Grain draws the background by adding one line to a file inside the VS Code application:',
  '',
  '    resources/app/out/vs/code/electron-browser/workbench/workbench.html',
  '',
  'and a small script next to it. This is not an official VS Code feature.',
  '',
  '• VS Code will report that its installation "appears to be corrupt". Grain does not hide this warning.',
  '• The original file is backed up and can be restored with "Grain: Remove Background".',
  '• VS Code updates remove the change; Grain will ask before applying it again.',
  '• Your settings, theme and project files are not modified.',
].join('\n');

function injectFiles(context) {
  const dir = path.join(context.extensionPath, 'inject');
  return {
    'grain-inject.js': fs.readFileSync(path.join(dir, 'grain-inject.js')),
    'grain-config.json': JSON.stringify({}, null, 2),
  };
}

async function apply(context) {
  const choice = await vscode.window.showWarningMessage(
    'Apply the Grain background? This modifies a file in the VS Code installation.',
    { modal: true, detail: CONSENT_DETAIL },
    'Apply',
  );
  if (choice !== 'Apply') return;
  try {
    const r = patcher.apply(vscode.env.appRoot, context.globalStorageUri.fsPath, injectFiles(context));
    const msg = r.changed ? 'Grain applied. Restart VS Code (quit and reopen) to load it.' : 'Grain is already applied.';
    vscode.window.showInformationMessage(msg);
  } catch (e) {
    vscode.window.showErrorMessage(`Grain could not be applied: ${e.message}`);
  }
}

async function restore(context) {
  try {
    const r = patcher.restore(vscode.env.appRoot, context.globalStorageUri.fsPath);
    const verified = r.pristine === true ? 'VS Code files verified against the release checksum.' : 'Could not verify against the release checksum.';
    vscode.window.showInformationMessage(`Grain removed. ${verified} Restart VS Code to finish.`);
  } catch (e) {
    vscode.window.showErrorMessage(`Grain restore failed: ${e.message}`);
  }
}

function status(context) {
  try {
    const s = patcher.status(vscode.env.appRoot, context.globalStorageUri.fsPath);
    vscode.window.showInformationMessage(`Grain: ${s.status} (VS Code ${s.version}, workbench.html ${s.pristine ? 'pristine' : 'modified'})`);
    return s;
  } catch (e) {
    vscode.window.showErrorMessage(`Grain status unavailable: ${e.message}`);
  }
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('grain.apply', () => apply(context)),
    vscode.commands.registerCommand('grain.restore', () => restore(context)),
    vscode.commands.registerCommand('grain.status', () => status(context)),
  );
  // After a VS Code update the patch is gone. Ask; never re-apply silently.
  try {
    const s = patcher.status(vscode.env.appRoot, context.globalStorageUri.fsPath);
    if (s.status === 'lost-after-update') {
      vscode.window.showInformationMessage('A VS Code update removed the Grain background. Apply it again?', 'Apply…', 'Not now')
        .then((c) => c === 'Apply…' && apply(context));
    }
  } catch { /* unsupported layout: commands report it */ }
}

function deactivate() {}

module.exports = { activate, deactivate };

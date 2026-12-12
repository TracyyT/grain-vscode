// The Grain settings panel: a webview beside the editor with sliders, switches and a live
// preview. Every change is saved to the user's VS Code settings (the same settings the
// Settings screen shows), so the two always agree.
import * as vscode from 'vscode';
import * as crypto from 'node:crypto';
import { PRESETS, type PresetName } from '@grain/engine';
import { SETTINGS, settingDefaults, type SettingKey, type UserSettings } from '../config';
import type { PanelMessage, PanelState } from './spec';

export interface PanelHost {
  extensionUri: vscode.Uri;
  userSettings(): UserSettings;
  installed(): boolean;
}

let current: vscode.WebviewPanel | null = null;

export function openPanel(host: PanelHost): void {
  if (current) { current.reveal(vscode.ViewColumn.Beside); return; }
  const dist = vscode.Uri.joinPath(host.extensionUri, 'dist');
  const panel = vscode.window.createWebviewPanel('grain.settings', 'Grain Settings', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false }, {
    enableScripts: true,
    localResourceRoots: [dist],
  });
  current = panel;
  panel.webview.html = html(panel.webview, vscode.Uri.joinPath(dist, 'panel.js'));

  const post = () => { void panel.webview.postMessage({ type: 'state', state: panelState(host) }); };
  const cfg = () => vscode.workspace.getConfiguration('grain');
  const save = (key: SettingKey, value: unknown) => cfg().update(key, value, vscode.ConfigurationTarget.Global);
  const valid = (key: unknown): key is SettingKey => typeof key === 'string' && (SETTINGS as readonly string[]).includes(key);

  const subs = [
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('grain')) post(); }),
    panel.onDidChangeViewState(() => { if (panel.visible) post(); }),
    panel.webview.onDidReceiveMessage(async (m: PanelMessage) => {
      try {
        if (m.type === 'ready') post();
        else if (m.type === 'set' && valid(m.key)) await save(m.key, m.value);
        else if (m.type === 'reset' && valid(m.key)) await save(m.key, undefined);
        else if (m.type === 'preset' && m.preset in PRESETS) await save('preset', m.preset);
        else if (m.type === 'install') await vscode.commands.executeCommand('grain.install');
        else if (m.type === 'openSettings') await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:grain-dev.grain');
        else if (m.type === 'resetAll') {
          const choice = await vscode.window.showWarningMessage('Reset all Grain settings to the preset?', { modal: true, detail: 'Every Grain setting you changed goes back to the preset\'s value. The chosen preset is kept.' }, 'Reset');
          if (choice === 'Reset') for (const key of SETTINGS) if (key !== 'preset') await save(key, undefined);
        }
      } catch (e) {
        vscode.window.showErrorMessage(`Grain could not save the setting: ${(e as Error).message}`);
        post();
      }
    }),
  ];
  panel.onDidDispose(() => { for (const s of subs) s.dispose(); current = null; });
}

function panelState(host: PanelHost): PanelState {
  const values = host.userSettings();
  const preset: PresetName = typeof values.preset === 'string' && values.preset in PRESETS ? (values.preset as PresetName) : 'signature-rose';
  return {
    values,
    defaults: settingDefaults(preset),
    presets: Object.entries(PRESETS).map(([id, p]) => ({ id, label: p.label, description: p.description })),
    installed: host.installed(),
  };
}

function html(webview: vscode.Webview, script: vscode.Uri): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  // Nothing loads from the network: only the panel script from the extension, by nonce.
  const csp = [`default-src 'none'`, `style-src 'nonce-${nonce}'`, `script-src 'nonce-${nonce}'`, `img-src ${webview.cspSource} data:`].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Grain Settings</title>
<style nonce="${nonce}">${CSS}</style>
</head>
<body>
<script nonce="${nonce}" src="${webview.asWebviewUri(script)}"></script>
</body>
</html>`;
}

// Uses VS Code's theme variables, so the panel looks native in every theme.
const CSS = `
:root { color-scheme: light dark; }
body { margin: 0; padding: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
main { max-width: 980px; margin: 0 auto; padding: 20px 24px 40px; }
h1 { font-size: 1.6em; font-weight: 600; margin: 0 0 12px; }
h2 { font-size: 0.85em; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--vscode-descriptionForeground); margin: 0 0 10px; }
.note { color: var(--vscode-descriptionForeground); margin: 8px 0 0; line-height: 1.4; }
.presets { display: flex; gap: 8px; flex-wrap: wrap; }
button { font: inherit; cursor: pointer; border-radius: 4px; }
.preset { padding: 6px 14px; border: 1px solid var(--vscode-button-border, var(--vscode-contrastBorder, transparent)); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
.preset:hover { background: var(--vscode-button-secondaryHoverBackground); }
.preset.active { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.banner { margin-top: 14px; padding: 10px 12px; border-radius: 4px; background: var(--vscode-inputValidation-infoBackground, var(--vscode-editorWidget-background)); border: 1px solid var(--vscode-inputValidation-infoBorder, var(--vscode-widget-border, transparent)); }
.banner button, .footer .secondary { padding: 4px 12px; border: none; background: var(--vscode-button-background); color: var(--vscode-button-foreground); margin-left: 6px; }
.footer .secondary { margin-left: 0; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
.columns { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 28px; margin-top: 22px; align-items: start; }
@media (max-width: 760px) { .columns { grid-template-columns: 1fr; } aside { order: -1; } }
aside { position: sticky; top: 0; z-index: 1; padding: 16px 0 8px; margin-top: -16px; background: var(--vscode-editor-background); }
.preview-note { margin: 0 0 8px; }
.preview { position: relative; height: 380px; border-radius: 6px; overflow: hidden; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); background: var(--vscode-editor-background); }
section { padding: 14px 16px 6px; margin-bottom: 14px; border-radius: 6px; background: var(--vscode-editorWidget-background, transparent); border: 1px solid var(--vscode-widget-border, transparent); }
section.off .row:not(:first-of-type) { opacity: .5; }
.row { display: flex; align-items: center; gap: 10px; min-height: 30px; margin-bottom: 8px; }
.row > label:first-child { flex: 1; }
.row.slider { display: block; }
.head { display: flex; align-items: baseline; gap: 10px; }
.head > label:first-child { flex: 1; }
output { font-variant-numeric: tabular-nums; color: var(--vscode-descriptionForeground); min-width: 4.5em; text-align: right; }
.line { display: flex; align-items: center; gap: 8px; }
.row.color .line { gap: 10px; }
input[type=range] { flex: 1; accent-color: var(--vscode-button-background); margin: 6px 0; }
input[type=color] { width: 40px; height: 24px; padding: 0; border: 1px solid var(--vscode-input-border, transparent); background: none; }
input[type=color]:disabled { opacity: .4; }
select { font: inherit; padding: 3px 6px; color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border, transparent); border-radius: 3px; }
.auto-label { display: inline-flex; align-items: center; gap: 4px; color: var(--vscode-descriptionForeground); font-size: .92em; }
input.switch { appearance: none; width: 34px; height: 18px; border-radius: 9px; position: relative; margin: 0; cursor: pointer; background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, #8886)); }
input.switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--vscode-descriptionForeground); transition: left .12s; }
input.switch:checked { background: var(--vscode-button-background); border-color: var(--vscode-button-background); }
input.switch:checked::after { left: 18px; background: var(--vscode-button-foreground); }
input:focus-visible, select:focus-visible, button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
.reset { border: none; background: none; color: var(--vscode-textLink-foreground); padding: 0 4px; font-size: 1.05em; }
.reset[hidden] { display: inline-block; visibility: hidden; }
.diagram { justify-content: center; }
.area { position: relative; width: 160px; height: 100px; border-radius: 4px; overflow: hidden; border: 1px dashed var(--vscode-descriptionForeground); }
.dot { position: absolute; border-radius: 50%; background: var(--vscode-button-background); opacity: .55; }
.footer { display: flex; gap: 14px; align-items: center; margin-top: 4px; }
.link { border: none; background: none; padding: 0; color: var(--vscode-textLink-foreground); }
.link:hover { text-decoration: underline; }
`;

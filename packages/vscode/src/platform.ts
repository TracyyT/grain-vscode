// What kind of VS Code installation Grain is running in, and whether Grain can be installed into
// it. Read-only checks: nothing here writes to the VS Code installation. Grain never asks for
// administrator rights and never works around a read-only or protected installation; it explains
// why it cannot install there and what the user can do instead.
import * as fs from 'node:fs';
import * as path from 'node:path';

export type InstallKind =
  | 'user'            // a VS Code copy the user can change (macOS app, Windows User setup, Linux .tar.gz)
  | 'system-wide'     // installed for all users: Windows Program Files, Linux /usr or /opt, an admin-only macOS app
  | 'snap'            // Linux Snap package (read-only by design)
  | 'flatpak'         // Linux Flatpak (read-only by design)
  | 'translocated'    // macOS runs the app from a temporary read-only copy (App Translocation)
  | 'read-only';      // any other folder Grain cannot write to

export interface InstallCheck {
  kind: InstallKind;
  /** True if Grain can be installed here (as far as can be told without writing). */
  supported: boolean;
  /** Short name of the installation kind, for Grain: Status. */
  label: string;
  /** Why Grain cannot install here, and what the user can do instead (unsupported kinds only). */
  message?: string;
}

export interface Environment {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** Whether the folder can be written, without writing to it. */
  writable(dir: string): boolean;
  exists(file: string): boolean;
}

export const realEnvironment = (): Environment => ({
  platform: process.platform,
  env: process.env,
  writable(dir) { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } },
  exists: (f) => fs.existsSync(f),
});

/** Case-insensitive "is `p` inside `dir`" for Windows paths, which may use either separator. */
function insideWin(p: string, dir: string | undefined): boolean {
  if (!dir) return false;
  const norm = (s: string) => s.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const a = norm(p), b = norm(dir);
  return a === b || a.startsWith(`${b}\\`);
}

const MESSAGES = {
  'system-wide-win32':
    'VS Code is installed for all users (in Program Files), so its files can only be changed with administrator rights. '
    + 'Grain does not ask for administrator rights. To use Grain, install the "User" version of VS Code, which keeps its files in your user folder.',
  'system-wide-linux':
    'VS Code was installed system-wide (for example from a .deb or .rpm package), so its files can only be changed by an administrator. '
    + 'Grain does not ask for administrator (sudo) rights. To use Grain, use the .tar.gz download of VS Code, unpacked in your home folder.',
  'system-wide-darwin':
    'Only an administrator can change this copy of VS Code. Grain does not ask for administrator rights. '
    + 'To use Grain, copy Visual Studio Code into the Applications folder of your own user (~/Applications) and open it from there.',
  snap:
    'VS Code was installed as a Snap package, whose files are read-only by design, so Grain cannot be installed into it. '
    + 'To use Grain, use the .tar.gz download of VS Code, unpacked in your home folder.',
  flatpak:
    'VS Code is running as a Flatpak, whose files are read-only by design, so Grain cannot be installed into it. '
    + 'To use Grain, use the .tar.gz download of VS Code, unpacked in your home folder.',
  translocated:
    'macOS is running VS Code from a temporary read-only copy, because the app has not been moved out of the folder it was downloaded to. '
    + 'Move Visual Studio Code to the Applications folder, open it from there, and try again.',
  'read-only':
    'Grain cannot write to the VS Code installation folder, so it cannot be installed into this copy of VS Code. '
    + 'Grain does not ask for administrator rights or change folder permissions.',
} as const;

/**
 * Classifies the installation at `appRoot` (the folder holding product.json) and `workbenchDir`
 * (the folder holding workbench.html). Special read-only layouts are recognised by their
 * location; anything else by whether the folder is writable.
 */
export function checkInstall(appRoot: string, workbenchDir: string, e: Environment = realEnvironment()): InstallCheck {
  const no = (kind: InstallKind, label: string, message: string): InstallCheck => ({ kind, supported: false, label, message });

  if (e.platform === 'linux') {
    if (appRoot.startsWith('/snap/') || (e.env.SNAP && appRoot.startsWith(`${e.env.SNAP}/`))) return no('snap', 'Snap package', MESSAGES.snap);
    if (e.env.FLATPAK_ID || appRoot.startsWith('/app/') || e.exists('/.flatpak-info')) return no('flatpak', 'Flatpak', MESSAGES.flatpak);
  }
  if (e.platform === 'darwin' && appRoot.includes('/AppTranslocation/')) {
    return no('translocated', 'temporary copy (App Translocation)', MESSAGES.translocated);
  }
  if (e.platform === 'win32') {
    const programFiles = [e.env.ProgramFiles, e.env['ProgramFiles(x86)'], e.env.ProgramW6432, 'C:\\Program Files', 'C:\\Program Files (x86)'];
    // On Windows, the access check ignores folder permissions, so the location decides.
    if (programFiles.some((d) => insideWin(appRoot, d))) return no('system-wide', 'installed for all users', MESSAGES['system-wide-win32']);
  }
  if (!e.writable(workbenchDir) || !e.writable(path.join(workbenchDir, 'workbench.html'))) {
    if (e.platform === 'linux' && /^\/(usr|opt)\//.test(appRoot)) return no('system-wide', 'installed system-wide', MESSAGES['system-wide-linux']);
    if (e.platform === 'darwin' && appRoot.startsWith('/Applications/')) return no('system-wide', 'installed by an administrator', MESSAGES['system-wide-darwin']);
    return no('read-only', 'read-only', MESSAGES['read-only']);
  }
  return { kind: 'user', supported: true, label: 'writable by you' };
}

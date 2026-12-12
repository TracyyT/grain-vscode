import fs from 'node:fs';
import path from 'node:path';

/**
 * A short list of the VS Code installations Grain is installed into, kept in the extension's
 * own folder so the uninstall script can find them (it runs without the VS Code API).
 * Several VS Code copies can share one extensions folder, so this is a list.
 */
const FILE = '.grain-installs.json';

export function readInstalls(extensionDir: string): string[] {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(path.join(extensionDir, FILE), 'utf8'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

function write(extensionDir: string, roots: string[]): void {
  try {
    if (roots.length) fs.writeFileSync(path.join(extensionDir, FILE), JSON.stringify(roots, null, 2));
    else fs.rmSync(path.join(extensionDir, FILE), { force: true });
  } catch { /* best effort: the uninstall script also finds the running VS Code itself */ }
}

export function recordInstall(extensionDir: string, appRoot: string): void {
  const roots = readInstalls(extensionDir);
  if (!roots.includes(appRoot)) write(extensionDir, [...roots, appRoot]);
}

export function forgetInstall(extensionDir: string, appRoot: string): void {
  const roots = readInstalls(extensionDir);
  if (roots.includes(appRoot)) write(extensionDir, roots.filter((r) => r !== appRoot));
}

/**
 * The VS Code app folder (the one holding product.json) for a VS Code executable:
 * macOS  …/Visual Studio Code.app/Contents/Resources/app   (also from the helper apps inside)
 * Windows and Linux  …/resources/app
 */
export function findAppRoot(execPath: string): string | null {
  let dir = path.dirname(execPath);
  for (let i = 0; i < 10; i++) {
    for (const rel of ['Resources/app', 'resources/app']) {
      const candidate = path.join(dir, rel);
      if (fs.existsSync(path.join(candidate, 'product.json'))) return candidate;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

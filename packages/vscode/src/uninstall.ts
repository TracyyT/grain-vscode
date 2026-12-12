/**
 * Runs when the Grain extension is uninstalled (package.json "vscode:uninstall").
 *
 * VS Code runs this script with Node after the extension has been removed, usually at the next
 * start of VS Code. It has no access to the VS Code API, so it finds the VS Code installations
 * where Grain was installed and restores their workbench.html, exactly as
 * "Grain: Remove from VS Code and Restore Original Files" does:
 *   - every installation recorded in the extension's own folder (see installs.ts), and
 *   - the installation running this script, found from its executable path.
 * Without Grain's saved state, restore() removes Grain's exact line, which gives back the
 * original bytes; the result is checked against VS Code's own checksum.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { restore, status } from './patcher';
import { readInstalls, findAppRoot } from './installs';

export function uninstall(extensionDir: string, execPath: string, log: (line: string) => void = console.log): number {
  const roots = new Set(readInstalls(extensionDir));
  const running = findAppRoot(execPath);
  if (running) roots.add(running);
  // a state folder that does not exist: restore() then removes Grain's exact line
  const noState = path.join(os.tmpdir(), `grain-uninstall-${process.pid}`);
  let failures = 0;
  for (const appRoot of roots) {
    try {
      if (!fs.existsSync(appRoot)) continue;
      const before = status(appRoot, noState);
      if (before.status !== 'applied' && !before.grainDirExists) { log(`grain: nothing to restore in ${appRoot}`); continue; }
      const r = restore(appRoot, noState);
      log(`grain: restored ${appRoot} (${r.pristine === true ? 'matches the release checksum' : 'not verified'})`);
    } catch (e) {
      failures++;
      log(`grain: could not restore ${appRoot}: ${(e as Error).message}`);
    }
  }
  return failures;
}

// When run by VS Code (not when imported by tests)
if (require.main === module) {
  const failures = uninstall(path.resolve(__dirname, '..'), process.execPath);
  process.exitCode = failures ? 1 : 0;
}

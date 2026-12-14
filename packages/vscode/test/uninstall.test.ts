import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as patcher from '../src/patcher';
import { findAppRoot, forgetInstall, readInstalls, recordInstall } from '../src/installs';
import { uninstall } from '../src/uninstall';

const REL = 'out/vs/code/electron-browser/workbench/workbench.html';
const HTML = '<!DOCTYPE html>\n<html>\n\t<head></head>\n\t<body></body>\n</html>\n';

/** A fake macOS-style VS Code bundle with a helper executable inside it. */
function fakeApp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grain-uninstall-'));
  const contents = path.join(root, 'Code.app', 'Contents');
  const appRoot = path.join(contents, 'Resources', 'app');
  const file = path.join(appRoot, REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, HTML);
  fs.writeFileSync(path.join(appRoot, 'product.json'), JSON.stringify({ version: '1', commit: 'c', checksums: { [REL.replace(/^out\//, '')]: patcher.productDigest(Buffer.from(HTML)) } }));
  const helper = path.join(contents, 'Frameworks', 'Code Helper.app', 'Contents', 'MacOS', 'Code Helper');
  fs.mkdirSync(path.dirname(helper), { recursive: true });
  fs.writeFileSync(helper, '');
  const ext = path.join(root, 'extensions', 'tracyyt.grain-3d-0.1.0');
  fs.mkdirSync(ext, { recursive: true });
  return { root, appRoot, file, helper, ext, state: path.join(root, 'state') };
}

describe('uninstall', () => {
  it('finds the app folder from the main executable or a helper inside the bundle', () => {
    const f = fakeApp();
    expect(findAppRoot(f.helper)).toBe(f.appRoot);
    expect(findAppRoot(path.join(f.root, 'Code.app', 'Contents', 'MacOS', 'Code'))).toBe(f.appRoot);
    expect(findAppRoot(path.join(os.tmpdir(), 'nowhere', 'node'))).toBeNull();
  });

  it('keeps a list of installations in the extension folder', () => {
    const f = fakeApp();
    recordInstall(f.ext, '/a'); recordInstall(f.ext, '/b'); recordInstall(f.ext, '/a');
    expect(readInstalls(f.ext)).toEqual(['/a', '/b']);
    forgetInstall(f.ext, '/a'); forgetInstall(f.ext, '/b');
    expect(readInstalls(f.ext)).toEqual([]);
    expect(fs.existsSync(path.join(f.ext, '.grain-installs.json'))).toBe(false);
  });

  it('restores the exact original file, even without Grain\'s saved state', () => {
    const f = fakeApp();
    const before = fs.readFileSync(f.file);
    patcher.apply(f.appRoot, f.state, { 'grain-inject.js': '/**/', 'grain-config.json': '{}' });
    fs.rmSync(f.state, { recursive: true });      // e.g. VS Code's user data is gone
    const lines: string[] = [];
    expect(uninstall(f.ext, f.helper, (l) => lines.push(l))).toBe(0);
    expect(fs.readFileSync(f.file)).toEqual(before);
    expect(fs.existsSync(path.join(path.dirname(f.file), 'grain'))).toBe(false);
    expect(lines.join('\n')).toContain('matches the release checksum');
  });

  it('restores every recorded installation and leaves untouched ones alone', () => {
    const a = fakeApp(), b = fakeApp();
    patcher.apply(a.appRoot, a.state, { 'grain-inject.js': '/**/' });
    patcher.apply(b.appRoot, b.state, { 'grain-inject.js': '/**/' });
    recordInstall(a.ext, a.appRoot); recordInstall(a.ext, b.appRoot);
    const c = fakeApp();                              // the running VS Code, never patched
    expect(uninstall(a.ext, c.helper, () => {})).toBe(0);
    for (const x of [a, b, c]) expect(fs.readFileSync(x.file, 'utf8')).toBe(HTML);
  });
});

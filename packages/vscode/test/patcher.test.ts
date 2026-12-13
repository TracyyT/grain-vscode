import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as patcher from '../src/patcher';

const REL = 'out/vs/code/electron-browser/workbench/workbench.html';
const HTML = '<!DOCTYPE html>\n<html>\n\t<head></head>\n\t<body></body>\n\t<script src="./workbench.js" type="module"></script>\n</html>\n';
const FILES = { 'grain-inject.js': '/* inject */', 'grain-config.json': '{}' };

function fixture({ html = HTML, commit = 'c1' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grain-test-'));
  const appRoot = path.join(root, 'app');
  const file = path.join(appRoot, REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  const product = { version: '1.0.0', commit, checksums: { [REL.replace(/^out\//, '')]: patcher.productDigest(Buffer.from(html)) } };
  fs.writeFileSync(path.join(appRoot, 'product.json'), JSON.stringify(product));
  return { root, appRoot, file, grainDir: path.join(path.dirname(file), 'grain'), stateDir: path.join(root, 'state') };
}
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as patcher.PatchError).code; } return null; };

describe('patcher', () => {
  it('apply then restore returns the byte-identical original', () => {
    const f = fixture();
    const before = fs.readFileSync(f.file);
    expect(patcher.apply(f.appRoot, f.stateDir, FILES).changed).toBe(true);
    const patched = fs.readFileSync(f.file, 'utf8');
    expect(patched.split(patcher.BEGIN).length).toBe(2);
    expect(patched.indexOf(patcher.BEGIN)).toBeLessThan(patched.indexOf('</html>'));
    expect(patcher.status(f.appRoot, f.stateDir).status).toBe('applied');
    expect(fs.existsSync(path.join(f.grainDir, 'grain-inject.js'))).toBe(true);
    const r = patcher.restore(f.appRoot, f.stateDir);
    expect(r.method).toBe('backup');
    expect(r.pristine).toBe(true);
    expect(fs.readFileSync(f.file)).toEqual(before);
    expect(fs.existsSync(f.grainDir)).toBe(false);
    expect(patcher.status(f.appRoot, f.stateDir).status).toBe('not-applied');
  });

  it('is idempotent', () => {
    const f = fixture();
    patcher.apply(f.appRoot, f.stateDir, FILES);
    const once = fs.readFileSync(f.file);
    expect(patcher.apply(f.appRoot, f.stateDir, FILES).changed).toBe(false);
    expect(fs.readFileSync(f.file)).toEqual(once);
  });

  it('restore when nothing is applied changes nothing', () => {
    const f = fixture();
    const before = fs.readFileSync(f.file);
    expect(patcher.restore(f.appRoot, f.stateDir).htmlRestored).toBe(false);
    expect(fs.readFileSync(f.file)).toEqual(before);
  });

  it('refuses to patch a file another tool already modified', () => {
    const f = fixture();
    fs.appendFileSync(f.file, '<!-- other tool -->');
    expect(code(() => patcher.apply(f.appRoot, f.stateDir, FILES))).toBe('NOT_PRISTINE');
    expect(fs.existsSync(f.grainDir)).toBe(false);
    expect(patcher.status(f.appRoot, f.stateDir).status).toBe('foreign-modification');
  });

  it('restore after a later modification removes only Grain\'s line', () => {
    const f = fixture();
    patcher.apply(f.appRoot, f.stateDir, FILES);
    fs.writeFileSync(f.file, fs.readFileSync(f.file, 'utf8').replace('<head></head>', '<head><!-- x --></head>'));
    expect(patcher.restore(f.appRoot, f.stateDir).method).toBe('remove-line');
    expect(fs.readFileSync(f.file, 'utf8')).toBe(HTML.replace('<head></head>', '<head><!-- x --></head>'));
  });

  it('reports a VS Code update and leaves the new files untouched', () => {
    const f = fixture();
    patcher.apply(f.appRoot, f.stateDir, FILES);
    const NEW = HTML.replace('<body></body>', '<body class="v2"></body>');
    fs.writeFileSync(f.file, NEW);
    fs.rmSync(f.grainDir, { recursive: true });
    fs.writeFileSync(path.join(f.appRoot, 'product.json'), JSON.stringify({ version: '1.1.0', commit: 'c2', checksums: { [REL.replace(/^out\//, '')]: patcher.productDigest(Buffer.from(NEW)) } }));
    expect(patcher.status(f.appRoot, f.stateDir).status).toBe('lost-after-update');
    const r = patcher.restore(f.appRoot, f.stateDir);
    expect(r.htmlRestored).toBe(false);
    expect(r.pristine).toBe(true);
    expect(fs.readFileSync(f.file, 'utf8')).toBe(NEW);
    expect(patcher.apply(f.appRoot, f.stateDir, FILES).changed).toBe(true);
    expect(patcher.restore(f.appRoot, f.stateDir).pristine).toBe(true);
  });

  it.skipIf(process.getuid?.() === 0)('fails cleanly on a read-only install', () => {
    const f = fixture();
    const dir = path.dirname(f.file);
    fs.chmodSync(f.file, 0o444);
    fs.chmodSync(dir, 0o555);
    try {
      expect(code(() => patcher.apply(f.appRoot, f.stateDir, FILES))).toBe('NOT_WRITABLE');
      expect(fs.existsSync(f.grainDir)).toBe(false);
    } finally {
      fs.chmodSync(dir, 0o755);
      fs.chmodSync(f.file, 0o644);
    }
  });

  it.skipIf(process.getuid?.() === 0)('refuses when only workbench.html is read-only, leaving no test file behind', () => {
    const f = fixture();
    const before = fs.readFileSync(f.file);
    fs.chmodSync(f.file, 0o444);
    try {
      expect(code(() => patcher.apply(f.appRoot, f.stateDir, FILES))).toBe('NOT_WRITABLE');
      expect(fs.readFileSync(f.file)).toEqual(before);
      expect(fs.readdirSync(path.dirname(f.file)).sort()).toEqual(['workbench.html']);
    } finally {
      fs.chmodSync(f.file, 0o644);
    }
  });

  it.skipIf(process.getuid?.() === 0)('leaves VS Code unchanged if writing Grain\'s files fails part-way', () => {
    const f = fixture();
    const before = fs.readFileSync(f.file);
    fs.mkdirSync(f.grainDir);
    fs.chmodSync(f.grainDir, 0o555);   // the folder exists but cannot be written
    try {
      expect(code(() => patcher.apply(f.appRoot, f.stateDir, FILES))).toBe('NOT_WRITABLE');
      expect(fs.readFileSync(f.file)).toEqual(before);
      expect(fs.readdirSync(f.grainDir)).toEqual([]);
      expect(patcher.status(f.appRoot, f.stateDir).status).toBe('not-applied');
    } finally {
      fs.chmodSync(f.grainDir, 0o755);
    }
  });

  it('reports an unknown layout as unsupported', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grain-test-'));
    expect(code(() => patcher.status(root, path.join(root, 's')))).toBe('UNSUPPORTED');
  });

  it('writes payload files only inside its own folder, and never workbench.html', () => {
    const f = fixture();
    expect(code(() => patcher.writePayload(f.appRoot, 'grain-config.json', '{}'))).toBe('NOT_APPLIED');
    patcher.apply(f.appRoot, f.stateDir, FILES);
    const html = fs.readFileSync(f.file);
    expect(patcher.writePayload(f.appRoot, 'grain-config.json', '{"a":1}')).toBe(true);
    expect(patcher.writePayload(f.appRoot, 'grain-config.json', '{"a":1}')).toBe(false);
    expect(fs.readFileSync(path.join(f.grainDir, 'grain-config.json'), 'utf8')).toBe('{"a":1}');
    expect(fs.readFileSync(f.file)).toEqual(html);
    expect(code(() => patcher.writePayload(f.appRoot, '../workbench.html' as never, 'x'))).toBe('BAD_FILE');
    expect(code(() => patcher.apply(fixture().appRoot, f.stateDir, { 'evil.js': 'x' } as never))).toBe('BAD_FILE');
  });
});

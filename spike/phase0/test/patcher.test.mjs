import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const patcher = require('../extension/patcher.js');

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
  return { root, appRoot, file, stateDir: path.join(root, 'state') };
}

test('apply then restore returns byte-identical original', () => {
  const f = fixture();
  const before = fs.readFileSync(f.file);
  const r = patcher.apply(f.appRoot, f.stateDir, FILES);
  assert.equal(r.changed, true);
  const patched = fs.readFileSync(f.file, 'utf8');
  assert.equal(patched.split(patcher.BEGIN).length, 2, 'exactly one marker');
  assert.ok(patched.indexOf(patcher.BEGIN) < patched.indexOf('</html>'));
  assert.equal(patcher.status(f.appRoot, f.stateDir).status, 'applied');
  assert.ok(fs.existsSync(path.join(path.dirname(f.file), 'grain', 'grain-inject.js')));
  const rr = patcher.restore(f.appRoot, f.stateDir);
  assert.equal(rr.method, 'backup');
  assert.equal(rr.pristine, true);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal(fs.existsSync(path.join(path.dirname(f.file), 'grain')), false);
  assert.equal(patcher.status(f.appRoot, f.stateDir).status, 'not-applied');
});

test('apply is idempotent', () => {
  const f = fixture();
  patcher.apply(f.appRoot, f.stateDir, FILES);
  const once = fs.readFileSync(f.file);
  assert.equal(patcher.apply(f.appRoot, f.stateDir, FILES).changed, false);
  assert.deepEqual(fs.readFileSync(f.file), once);
});

test('restore when nothing applied is a no-op', () => {
  const f = fixture();
  const before = fs.readFileSync(f.file);
  const r = patcher.restore(f.appRoot, f.stateDir);
  assert.equal(r.htmlRestored, false);
  assert.deepEqual(fs.readFileSync(f.file), before);
});

test('refuses to patch a file another tool already modified', () => {
  const f = fixture();
  fs.appendFileSync(f.file, '<!-- other tool -->');
  assert.throws(() => patcher.apply(f.appRoot, f.stateDir, FILES), { code: 'NOT_PRISTINE' });
  assert.equal(fs.existsSync(path.join(path.dirname(f.file), 'grain')), false, 'nothing written');
  assert.equal(patcher.status(f.appRoot, f.stateDir).status, 'foreign-modification');
});

test('restore after the patched file was further modified removes only our line', () => {
  const f = fixture();
  patcher.apply(f.appRoot, f.stateDir, FILES);
  const other = fs.readFileSync(f.file, 'utf8').replace('<head></head>', '<head><!-- x --></head>');
  fs.writeFileSync(f.file, other);
  const r = patcher.restore(f.appRoot, f.stateDir);
  assert.equal(r.method, 'remove-line');
  assert.equal(fs.readFileSync(f.file, 'utf8'), HTML.replace('<head></head>', '<head><!-- x --></head>'));
});

test('VS Code update (new file + new commit) is reported and left untouched', () => {
  const f = fixture();
  patcher.apply(f.appRoot, f.stateDir, FILES);
  // simulate an update: installer writes a fresh workbench.html and product.json, drops grain/
  const NEW = HTML.replace('<body></body>', '<body class="v2"></body>');
  fs.writeFileSync(f.file, NEW);
  fs.rmSync(path.join(path.dirname(f.file), 'grain'), { recursive: true });
  fs.writeFileSync(path.join(f.appRoot, 'product.json'), JSON.stringify({ version: '1.1.0', commit: 'c2', checksums: { [REL.replace(/^out\//, '')]: patcher.productDigest(Buffer.from(NEW)) } }));
  assert.equal(patcher.status(f.appRoot, f.stateDir).status, 'lost-after-update');
  const r = patcher.restore(f.appRoot, f.stateDir);
  assert.equal(r.htmlRestored, false);
  assert.equal(r.pristine, true);
  assert.equal(fs.readFileSync(f.file, 'utf8'), NEW);
  // and re-applying on the new version works
  assert.equal(patcher.apply(f.appRoot, f.stateDir, FILES).changed, true);
  assert.equal(patcher.restore(f.appRoot, f.stateDir).pristine, true);
});

test('read-only install fails cleanly without partial writes', { skip: process.getuid?.() === 0 }, () => {
  const f = fixture();
  const dir = path.dirname(f.file);
  fs.chmodSync(f.file, 0o444);
  fs.chmodSync(dir, 0o555);
  try {
    assert.throws(() => patcher.apply(f.appRoot, f.stateDir, FILES), { code: 'NOT_WRITABLE' });
    assert.equal(fs.existsSync(path.join(dir, 'grain')), false);
  } finally {
    fs.chmodSync(dir, 0o755);
    fs.chmodSync(f.file, 0o644);
  }
});

test('unknown layout is reported as unsupported', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grain-test-'));
  assert.throws(() => patcher.status(root, path.join(root, 's')), { code: 'UNSUPPORTED' });
});

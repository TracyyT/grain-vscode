// Grain patcher: adds or removes one <script> line in VS Code's workbench.html.
// Consent is handled by the caller; this module only does verified file operations.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BEGIN = '<!-- grain:begin -->';
const END = '<!-- grain:end -->';
const TAG = `${BEGIN}<script src="./grain/grain-inject.js"></script>${END}`;
const PATCH_LINE = `\t${TAG}\n`;
const WORKBENCH_CANDIDATES = [
  'out/vs/code/electron-browser/workbench/workbench.html',
  'out/vs/code/electron-sandbox/workbench/workbench.html', // older releases
];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();
const hex = (buf) => sha256(buf).toString('hex');
/** product.json stores base64 sha256 without padding */
const productDigest = (buf) => sha256(buf).toString('base64').replace(/=+$/, '');

class PatchError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function locate(appRoot) {
  for (const rel of WORKBENCH_CANDIDATES) {
    const html = path.join(appRoot, rel);
    if (fs.existsSync(html)) {
      return { appRoot, rel, html, dir: path.dirname(html), grainDir: path.join(path.dirname(html), 'grain') };
    }
  }
  throw new PatchError('UNSUPPORTED', `workbench.html not found under ${appRoot} (unsupported VS Code layout)`);
}

function readProduct(appRoot) {
  try { return JSON.parse(fs.readFileSync(path.join(appRoot, 'product.json'), 'utf8')); } catch { return {}; }
}

function expectedChecksum(loc) {
  const p = readProduct(loc.appRoot);
  const key = loc.rel.replace(/^out\//, '');
  return { checksum: p.checksums ? p.checksums[key] : undefined, version: p.version, commit: p.commit };
}

function writeAtomic(file, data) {
  const tmp = `${file}.grain-tmp-${process.pid}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function checkWritable(loc) {
  try {
    fs.accessSync(loc.dir, fs.constants.W_OK);
    fs.accessSync(loc.html, fs.constants.W_OK);
  } catch (e) {
    throw new PatchError('NOT_WRITABLE', `VS Code's installation folder is not writable (${e.code}): ${loc.dir}`);
  }
}

function stateFile(stateDir) { return path.join(stateDir, 'state.json'); }
function readState(stateDir) {
  try { return JSON.parse(fs.readFileSync(stateFile(stateDir), 'utf8')); } catch { return null; }
}

/**
 * not-applied | applied | lost-after-update | foreign-modification
 */
function status(appRoot, stateDir) {
  const loc = locate(appRoot);
  const html = fs.readFileSync(loc.html);
  const { checksum, version, commit } = expectedChecksum(loc);
  const st = readState(stateDir);
  const hasMarker = html.includes(BEGIN);
  const pristine = checksum ? productDigest(html) === checksum : undefined;
  let s;
  if (hasMarker) s = 'applied';
  else if (st && st.applied && st.commit !== commit) s = 'lost-after-update';
  else if (pristine === false) s = 'foreign-modification';
  else s = 'not-applied';
  return { status: s, pristine, version, commit, html: loc.html, grainDirExists: fs.existsSync(loc.grainDir), state: st };
}

/**
 * Apply: refuses unless workbench.html matches VS Code's own checksum (never stacks on other patches).
 * files: { 'grain-inject.js': Buffer|string, 'grain-config.json': ... } copied into <workbench>/grain/.
 */
function apply(appRoot, stateDir, files) {
  const loc = locate(appRoot);
  const original = fs.readFileSync(loc.html);
  if (original.includes(BEGIN)) return { changed: false, reason: 'already-applied' };
  const { checksum, version, commit } = expectedChecksum(loc);
  if (!checksum) throw new PatchError('UNSUPPORTED', 'No checksum for workbench.html in product.json; cannot verify the original file.');
  if (productDigest(original) !== checksum) throw new PatchError('NOT_PRISTINE', 'workbench.html differs from the VS Code release (another tool may have modified it). Grain will not patch it.');
  const text = original.toString('utf8');
  const idx = text.lastIndexOf('</html>');
  if (idx < 0 || text.indexOf('</html>') !== idx) throw new PatchError('UNSUPPORTED', 'Unexpected workbench.html structure.');
  checkWritable(loc);

  // 1. backup outside the install (survives updates) and next to the patch (manual restore)
  fs.mkdirSync(stateDir, { recursive: true });
  const backupPath = path.join(stateDir, `workbench.${commit || 'unknown'}.html`);
  fs.writeFileSync(backupPath, original);
  if (hex(fs.readFileSync(backupPath)) !== hex(original)) throw new PatchError('BACKUP_FAILED', 'Backup verification failed.');

  // 2. payload directory
  fs.mkdirSync(loc.grainDir, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    if (name.includes('/') || name.includes('\\')) throw new PatchError('BAD_FILE', name);
    fs.writeFileSync(path.join(loc.grainDir, name), data);
  }
  fs.writeFileSync(path.join(loc.grainDir, 'workbench.html.orig'), original);

  // 3. the one-line patch
  const patched = Buffer.from(text.slice(0, idx) + PATCH_LINE + text.slice(idx), 'utf8');
  const st = { applied: true, version, commit, html: loc.html, originalSha256: hex(original), patchedSha256: hex(patched), backupPath, appliedAt: new Date().toISOString() };
  fs.writeFileSync(stateFile(stateDir), JSON.stringify(st, null, 2));
  writeAtomic(loc.html, patched);
  if (hex(fs.readFileSync(loc.html)) !== st.patchedSha256) throw new PatchError('VERIFY_FAILED', 'Patched file verification failed.');
  return { changed: true, ...st };
}

/** Restore: puts back the exact original bytes; result is verified against VS Code's own checksum. */
function restore(appRoot, stateDir) {
  const loc = locate(appRoot);
  const st = readState(stateDir);
  const current = fs.readFileSync(loc.html);
  const { checksum } = expectedChecksum(loc);
  const result = { htmlRestored: false, grainDirRemoved: false, method: null };

  if (current.includes(BEGIN)) {
    checkWritable(loc);
    let next;
    if (st && st.patchedSha256 === hex(current) && st.backupPath && fs.existsSync(st.backupPath)
      && hex(fs.readFileSync(st.backupPath)) === st.originalSha256) {
      next = fs.readFileSync(st.backupPath);
      result.method = 'backup';
    } else {
      // File changed since we patched it: remove only our exact line, touch nothing else.
      const text = current.toString('utf8');
      if (text.split(PATCH_LINE).length !== 2) throw new PatchError('RESTORE_AMBIGUOUS', 'Grain line not found exactly once; leaving the file unchanged.');
      next = Buffer.from(text.replace(PATCH_LINE, ''), 'utf8');
      result.method = 'remove-line';
    }
    writeAtomic(loc.html, next);
    result.htmlRestored = true;
  }
  if (fs.existsSync(loc.grainDir)) {
    checkWritable(loc);
    fs.rmSync(loc.grainDir, { recursive: true, force: true });
    result.grainDirRemoved = true;
  }
  const after = fs.readFileSync(loc.html);
  result.pristine = checksum ? productDigest(after) === checksum : undefined;
  if (st) fs.writeFileSync(stateFile(stateDir), JSON.stringify({ ...st, applied: false, restoredAt: new Date().toISOString() }, null, 2));
  return result;
}

/** Rewrite only the config file of an applied patch (no change to workbench.html). */
function writeConfig(appRoot, config) {
  const loc = locate(appRoot);
  if (!fs.existsSync(loc.grainDir)) throw new PatchError('NOT_APPLIED', 'Grain is not applied.');
  writeAtomic(path.join(loc.grainDir, 'grain-config.json'), JSON.stringify(config, null, 2));
}

module.exports = { apply, restore, status, locate, writeConfig, PatchError, PATCH_LINE, BEGIN, productDigest };

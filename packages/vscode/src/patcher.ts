// Adds or removes one <script> line in VS Code's workbench.html, with a verified backup.
// Consent is handled by the caller; this module only does verified file operations.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

export const BEGIN = '<!-- grain:begin -->';
const END = '<!-- grain:end -->';
const TAG = `${BEGIN}<script src="./grain/grain-inject.js"></script>${END}`;
export const PATCH_LINE = `\t${TAG}\n`;
const WORKBENCH_CANDIDATES = [
  'out/vs/code/electron-browser/workbench/workbench.html',
  'out/vs/code/electron-sandbox/workbench/workbench.html', // older releases
];
/** Files Grain may place next to workbench.html, inside its own `grain/` folder. */
export const PAYLOAD_FILES = ['grain-inject.js', 'grain-config.json'] as const;
export type PayloadName = (typeof PAYLOAD_FILES)[number];

const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest();
const hex = (buf: Buffer) => sha256(buf).toString('hex');
/** product.json stores base64 sha256 without padding. */
export const productDigest = (buf: Buffer) => sha256(buf).toString('base64').replace(/=+$/, '');

export type PatchErrorCode = 'UNSUPPORTED' | 'NOT_PRISTINE' | 'NOT_WRITABLE' | 'BUSY' | 'BACKUP_FAILED' | 'BAD_FILE' | 'VERIFY_FAILED' | 'RESTORE_AMBIGUOUS' | 'NOT_APPLIED';
export class PatchError extends Error {
  readonly code: PatchErrorCode;
  constructor(code: PatchErrorCode, message: string) { super(message); this.code = code; }
}

export interface Location { appRoot: string; rel: string; html: string; dir: string; grainDir: string }

export function locate(appRoot: string): Location {
  for (const rel of WORKBENCH_CANDIDATES) {
    const html = path.join(appRoot, rel);
    if (fs.existsSync(html)) return { appRoot, rel, html, dir: path.dirname(html), grainDir: path.join(path.dirname(html), 'grain') };
  }
  throw new PatchError('UNSUPPORTED', `workbench.html not found under ${appRoot} (unsupported VS Code layout)`);
}

interface Product { version?: string; commit?: string; checksums?: Record<string, string> }
function readProduct(appRoot: string): Product {
  try { return JSON.parse(fs.readFileSync(path.join(appRoot, 'product.json'), 'utf8')); } catch { return {}; }
}
function expectedChecksum(loc: Location) {
  const p = readProduct(loc.appRoot);
  return { checksum: p.checksums?.[loc.rel.replace(/^out\//, '')], version: p.version, commit: p.commit };
}

const errno = (e: unknown) => (e as NodeJS.ErrnoException)?.code ?? '';
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Runs a file operation, retrying for about a second while the file is briefly locked (on Windows,
 * antivirus and search indexing open new files for a moment). Permission errors become
 * NOT_WRITABLE and lasting locks BUSY, with a plain message.
 */
function fileOp<T>(what: string, fn: () => T): T {
  for (let attempt = 0; ; attempt++) {
    try { return fn(); } catch (e) {
      const code = errno(e);
      const locked = code === 'EBUSY' || (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES'));
      if (locked && attempt < 8) { sleepSync(125); continue; }
      if (code === 'EBUSY') throw new PatchError('BUSY', `${what}: a file is in use by another program (for example antivirus). Try again in a moment.`);
      if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') throw new PatchError('NOT_WRITABLE', `${what}: VS Code's installation folder cannot be written (${code}).`);
      throw e;
    }
  }
}

function writeAtomic(file: string, data: string | Buffer): void {
  const tmp = `${file}.grain-tmp-${process.pid}`;
  fileOp('Writing a file', () => fs.writeFileSync(tmp, data));
  try { fileOp('Replacing a file', () => fs.renameSync(tmp, file)); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/**
 * Confirms the installation folder can really be written by creating and deleting a small test
 * file (folder permission checks alone are unreliable on Windows). Only called after consent.
 */
function checkWritable(loc: Location): void {
  const probe = path.join(loc.dir, `.grain-write-test-${process.pid}`);
  fileOp('Checking the VS Code folder', () => { fs.writeFileSync(probe, ''); fs.rmSync(probe, { force: true }); });
  fileOp('Checking workbench.html', () => fs.closeSync(fs.openSync(loc.html, 'r+')));
}

export interface PatchState {
  applied: boolean;
  version?: string;
  commit?: string;
  html: string;
  originalSha256: string;
  patchedSha256: string;
  backupPath: string;
  appliedAt: string;
  restoredAt?: string;
}
const stateFile = (stateDir: string) => path.join(stateDir, 'state.json');
function readState(stateDir: string): PatchState | null {
  try { return JSON.parse(fs.readFileSync(stateFile(stateDir), 'utf8')); } catch { return null; }
}

export type Status = 'not-applied' | 'applied' | 'lost-after-update' | 'foreign-modification';
export interface StatusReport {
  status: Status;
  pristine: boolean | undefined;
  version?: string;
  commit?: string;
  html: string;
  grainDirExists: boolean;
  state: PatchState | null;
}

export function status(appRoot: string, stateDir: string): StatusReport {
  const loc = locate(appRoot);
  const html = fs.readFileSync(loc.html);
  const { checksum, version, commit } = expectedChecksum(loc);
  const st = readState(stateDir);
  const pristine = checksum ? productDigest(html) === checksum : undefined;
  let s: Status;
  if (html.includes(BEGIN)) s = 'applied';
  else if (st?.applied && st.commit !== commit) s = 'lost-after-update';
  else if (pristine === false) s = 'foreign-modification';
  else s = 'not-applied';
  return { status: s, pristine, version, commit, html: loc.html, grainDirExists: fs.existsSync(loc.grainDir), state: st };
}

function checkName(name: string): asserts name is PayloadName {
  if (!(PAYLOAD_FILES as readonly string[]).includes(name)) throw new PatchError('BAD_FILE', `unexpected payload file: ${name}`);
}

/**
 * Refuses unless workbench.html matches VS Code's own checksum (never stacks on other patches).
 * `files` are copied into `<workbench>/grain/`.
 */
export function apply(appRoot: string, stateDir: string, files: Partial<Record<PayloadName, string | Buffer>>): { changed: boolean; reason?: string } & Partial<PatchState> {
  const loc = locate(appRoot);
  const original = fs.readFileSync(loc.html);
  if (original.includes(BEGIN)) return { changed: false, reason: 'already-applied' };
  const { checksum, version, commit } = expectedChecksum(loc);
  if (!checksum) throw new PatchError('UNSUPPORTED', 'No checksum for workbench.html in product.json; cannot verify the original file.');
  if (productDigest(original) !== checksum) throw new PatchError('NOT_PRISTINE', 'workbench.html differs from the VS Code release (another tool may have modified it). Grain will not patch it.');
  const text = original.toString('utf8');
  const idx = text.lastIndexOf('</html>');
  if (idx < 0 || text.indexOf('</html>') !== idx) throw new PatchError('UNSUPPORTED', 'Unexpected workbench.html structure.');
  for (const name of Object.keys(files)) checkName(name);
  checkWritable(loc);

  // 1. backup outside the install (survives updates) and next to the patch (manual restore)
  fs.mkdirSync(stateDir, { recursive: true });
  const backupPath = path.join(stateDir, `workbench.${commit || 'unknown'}.html`);
  fs.writeFileSync(backupPath, original);
  if (hex(fs.readFileSync(backupPath)) !== hex(original)) throw new PatchError('BACKUP_FAILED', 'Backup verification failed.');

  const patched = Buffer.from(text.slice(0, idx) + PATCH_LINE + text.slice(idx), 'utf8');
  const st: PatchState = { applied: true, version, commit, html: loc.html, originalSha256: hex(original), patchedSha256: hex(patched), backupPath, appliedAt: new Date().toISOString() };
  const hadGrainDir = fs.existsSync(loc.grainDir);
  try {
    // 2. payload directory
    fileOp('Creating Grain\'s folder', () => fs.mkdirSync(loc.grainDir, { recursive: true }));
    for (const [name, data] of Object.entries(files)) if (data !== undefined) fileOp(`Writing ${name}`, () => fs.writeFileSync(path.join(loc.grainDir, name), data));
    fileOp('Writing the backup copy', () => fs.writeFileSync(path.join(loc.grainDir, 'workbench.html.orig'), original));

    // 3. the one-line patch
    writeAtomic(loc.html, patched);
    if (hex(fs.readFileSync(loc.html)) !== st.patchedSha256) throw new PatchError('VERIFY_FAILED', 'Patched file verification failed.');
  } catch (e) {
    // leave VS Code exactly as it was
    try { if (!fs.readFileSync(loc.html).equals(original)) writeAtomic(loc.html, original); } catch { /* reported below */ }
    if (!hadGrainDir) try { fs.rmSync(loc.grainDir, { recursive: true, force: true }); } catch { /* best effort */ }
    throw e;
  }
  fs.writeFileSync(stateFile(stateDir), JSON.stringify(st, null, 2));
  return { changed: true, ...st };
}

export interface RestoreResult { htmlRestored: boolean; grainDirRemoved: boolean; method: 'backup' | 'remove-line' | null; pristine?: boolean }

/** Puts back the exact original bytes; the result is verified against VS Code's own checksum. */
export function restore(appRoot: string, stateDir: string): RestoreResult {
  const loc = locate(appRoot);
  const st = readState(stateDir);
  const current = fs.readFileSync(loc.html);
  const { checksum } = expectedChecksum(loc);
  const result: RestoreResult = { htmlRestored: false, grainDirRemoved: false, method: null };

  if (current.includes(BEGIN)) {
    checkWritable(loc);
    let next: Buffer;
    if (st && st.patchedSha256 === hex(current) && st.backupPath && fs.existsSync(st.backupPath)
      && hex(fs.readFileSync(st.backupPath)) === st.originalSha256) {
      next = fs.readFileSync(st.backupPath);
      result.method = 'backup';
    } else {
      // The file changed since Grain patched it: remove only Grain's exact line, touch nothing else.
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
    fileOp('Removing Grain\'s folder', () => fs.rmSync(loc.grainDir, { recursive: true, force: true }));
    result.grainDirRemoved = true;
  }
  result.pristine = checksum ? productDigest(fs.readFileSync(loc.html)) === checksum : undefined;
  if (st) fs.writeFileSync(stateFile(stateDir), JSON.stringify({ ...st, applied: false, restoredAt: new Date().toISOString() }, null, 2));
  return result;
}

/**
 * Updates one of Grain's own files inside an applied installation (config changes, or a newer
 * injected script after an extension update). Never touches workbench.html.
 * Returns false if the content was already identical.
 */
export function writePayload(appRoot: string, name: PayloadName, data: string | Buffer): boolean {
  checkName(name);
  const loc = locate(appRoot);
  if (!fs.existsSync(loc.grainDir)) throw new PatchError('NOT_APPLIED', 'Grain is not installed into VS Code.');
  const file = path.join(loc.grainDir, name);
  const next = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  try { if (fs.readFileSync(file).equals(next)) return false; } catch { /* missing: write it */ }
  writeAtomic(file, next);
  return true;
}

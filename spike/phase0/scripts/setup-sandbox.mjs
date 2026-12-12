// Creates the isolated VS Code copy used by the spike. Reads the installed app; never writes to it.
//   node scripts/setup-sandbox.mjs [path/to/Visual Studio Code.app]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SB, APP, USER_DATA, EXT_DIR, WORKSPACE } from './sandbox.mjs';

const SOURCE = process.argv[2] ?? '/Applications/Visual Studio Code.app';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const FIXTURES = path.resolve(HERE, '../fixtures');

if (path.resolve(SB).startsWith('/Applications')) throw new Error('sandbox must not be inside /Applications');
if (fs.existsSync(APP)) {
  console.log(`sandbox already exists: ${SB}`);
} else {
  fs.mkdirSync(path.dirname(APP), { recursive: true });
  execFileSync('ditto', [SOURCE, APP]);   // APFS clone where possible; the source is only read
}
fs.mkdirSync(path.join(USER_DATA, 'User'), { recursive: true });
fs.mkdirSync(EXT_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.copyFileSync(path.join(FIXTURES, 'settings.json'), path.join(USER_DATA, 'User', 'settings.json'));
for (const f of fs.readdirSync(path.join(FIXTURES, 'workspace'))) fs.copyFileSync(path.join(FIXTURES, 'workspace', f), path.join(WORKSPACE, f));
fs.writeFileSync(path.join(WORKSPACE, 'long.txt'),
  Array.from({ length: 120 }, (_, i) => `line ${i + 1}: the quick brown fox jumps over the lazy dog — scrolling filler text`).join('\n') + '\n');
console.log(`sandbox ready: ${SB}`);

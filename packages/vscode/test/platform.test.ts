import { describe, expect, it } from 'vitest';
import { checkInstall, type Environment } from '../src/platform';

const WB = 'out/vs/code/electron-browser/workbench';
function env(platform: NodeJS.Platform, { writable = true, vars = {}, files = [] as string[] } = {}): Environment {
  return { platform, env: vars, writable: () => writable, exists: (f) => files.includes(f) };
}
const check = (appRoot: string, e: Environment) => checkInstall(appRoot, `${appRoot}/${WB}`, e);

describe('checkInstall', () => {
  it('accepts a copy the user can write to on every platform', () => {
    expect(check('/Applications/Visual Studio Code.app/Contents/Resources/app', env('darwin'))).toMatchObject({ kind: 'user', supported: true });
    expect(check('C:\\Users\\ana\\AppData\\Local\\Programs\\Microsoft VS Code\\resources\\app', env('win32', { vars: { ProgramFiles: 'C:\\Program Files' } })))
      .toMatchObject({ kind: 'user', supported: true });
    expect(check('/home/ana/apps/VSCode-linux-x64/resources/app', env('linux'))).toMatchObject({ kind: 'user', supported: true });
  });

  it('refuses the Windows system installer (Program Files) even if the access check passes', () => {
    // on Windows the access check ignores folder permissions, so the location decides
    for (const root of ['C:\\Program Files\\Microsoft VS Code\\resources\\app', 'c:/program files/Microsoft VS Code/resources/app', 'D:\\Apps\\Program Files\\VS Code\\resources\\app']) {
      const r = check(root, env('win32', { vars: { ProgramFiles: root.startsWith('D:') ? 'D:\\Apps\\Program Files' : 'C:\\Program Files' } }));
      expect(r).toMatchObject({ kind: 'system-wide', supported: false });
      expect(r.message).toMatch(/administrator rights/);
      expect(r.message).toMatch(/"User" version/);
    }
    // a folder merely named like Program Files elsewhere is not system-wide
    expect(check('C:\\Users\\ana\\Program Files Stuff\\VS Code\\resources\\app', env('win32', { vars: { ProgramFiles: 'C:\\Program Files' } })).supported).toBe(true);
  });

  it('refuses Linux system packages, Snap and Flatpak, with what to do instead', () => {
    const deb = check('/usr/share/code/resources/app', env('linux', { writable: false }));
    expect(deb).toMatchObject({ kind: 'system-wide', supported: false });
    expect(deb.message).toMatch(/sudo/);
    expect(deb.message).toMatch(/\.tar\.gz/);
    expect(check('/snap/code/180/usr/share/code/resources/app', env('linux'))).toMatchObject({ kind: 'snap', supported: false });
    expect(check('/app/extra/vscode/resources/app', env('linux'))).toMatchObject({ kind: 'flatpak', supported: false });
    expect(check('/home/ana/vscode/resources/app', env('linux', { vars: { FLATPAK_ID: 'com.visualstudio.code' } }))).toMatchObject({ kind: 'flatpak' });
    expect(check('/home/ana/vscode/resources/app', env('linux', { files: ['/.flatpak-info'] }))).toMatchObject({ kind: 'flatpak' });
  });

  it('explains macOS App Translocation and admin-only copies', () => {
    const t = check('/private/var/folders/x/AppTranslocation/ABC/d/Visual Studio Code.app/Contents/Resources/app', env('darwin', { writable: false }));
    expect(t).toMatchObject({ kind: 'translocated', supported: false });
    expect(t.message).toMatch(/Applications folder/);
    expect(check('/Applications/Visual Studio Code.app/Contents/Resources/app', env('darwin', { writable: false }))).toMatchObject({ kind: 'system-wide', supported: false });
  });

  it('refuses any other read-only folder, without suggesting a workaround to the protection', () => {
    const r = check('/Volumes/ReadOnly/VS Code.app/Contents/Resources/app', env('darwin', { writable: false }));
    expect(r).toMatchObject({ kind: 'read-only', supported: false });
    expect(r.message).toMatch(/does not ask for administrator rights/);
    for (const m of [r.message, check('/usr/share/code/resources/app', env('linux', { writable: false })).message]) {
      expect(m).not.toMatch(/chmod|chown|sudo code|run .* as administrator|Run as administrator/i);
    }
  });
});

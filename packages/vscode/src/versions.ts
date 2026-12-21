// Every open VS Code window runs its own copy of the extension, and all of them write the same
// grain-config.json. After an update, windows that have not been reloaded still run the old
// version, so each config says which version wrote it and the newest one wins.

/** True if version `a` is newer than `b`. A missing version (Grain 0.3.0 and older) is the oldest. */
export function isNewer(a: string | undefined, b: string | undefined): boolean {
  const parts = (v: string | undefined) => (v ?? '').split('.').map((n) => parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** The Grain version that wrote a config file's text; undefined if it does not say. */
export function writtenBy(configText: string): string | undefined {
  try {
    const v = (JSON.parse(configText) as { extensionVersion?: unknown } | null)?.extensionVersion;
    return typeof v === 'string' ? v : undefined;
  } catch { return undefined; }
}

/**
 * Whether to tell the user that Grain was updated. `lastAnnounced`: the version the notice was last
 * shown for, in any window (none yet when updating from 0.5.0 or older). Without it, an update is
 * recognised by this version having just replaced the workbench script. Never for a downgrade.
 */
export function shouldAnnounce(own: string, lastAnnounced: string | undefined, scriptChanged: boolean): boolean {
  return lastAnnounced === undefined ? scriptChanged : isNewer(own, lastAnnounced);
}

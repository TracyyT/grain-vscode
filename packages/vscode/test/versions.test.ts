import { describe, expect, it } from 'vitest';
import { isNewer, shouldAnnounce, writtenBy } from '../src/versions';

describe('versions', () => {
  it('compares by number, part by part', () => {
    expect(isNewer('0.3.1', '0.3.0')).toBe(true);
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('0.3.1', '0.3.1')).toBe(false);
    expect(isNewer('0.3.1', '1.0.0')).toBe(false);
  });

  it('treats a missing version (0.3.0 and older) as the oldest', () => {
    expect(isNewer('0.3.1', undefined)).toBe(true);
    expect(isNewer(undefined, '0.3.1')).toBe(false);
    expect(isNewer(undefined, undefined)).toBe(false);
  });

  it('reads which version wrote a config, and tolerates anything else', () => {
    expect(writtenBy('{"version":1,"extensionVersion":"0.3.1"}')).toBe('0.3.1');
    for (const text of ['{"version":1}', '{"extensionVersion":3}', 'null', '{ broken', '']) expect(writtenBy(text)).toBeUndefined();
  });

  it('announces each update once, and not a first install or a downgrade', () => {
    expect(shouldAnnounce('0.6.0', '0.5.1', false)).toBe(true);    // updated
    expect(shouldAnnounce('0.6.0', '0.6.0', true)).toBe(false);    // already shown in another window
    expect(shouldAnnounce('0.5.1', '0.6.0', true)).toBe(false);    // went back to an older version
    expect(shouldAnnounce('0.6.0', undefined, true)).toBe(true);   // updated from a version that did not record it
    expect(shouldAnnounce('0.6.0', undefined, false)).toBe(false); // first install
  });
});

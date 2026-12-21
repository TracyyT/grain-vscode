import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FLOWER_KINDS } from '@grain/engine';
import { SETTINGS } from '../src/config';
import { SECTIONS } from '../src/panel/spec';

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const sections = manifest.contributes.configuration as { title: string; properties: Record<string, { minimum?: number; maximum?: number; type: unknown; enum?: string[] }> }[];
const props = Object.assign({}, ...sections.map((s) => s.properties));

describe('settings panel', () => {
  it('has a control for every setting except the preset (only in VS Code Settings), in the Settings screen\'s sections', () => {
    const keys = SECTIONS.flatMap((s) => s.controls.map((c) => c.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys, 'preset'].sort()).toEqual([...SETTINGS].sort());
    expect(SECTIONS.map((s) => s.title)).toEqual(sections.map((s) => s.title));
  });

  it('chooses the object first, with a label for every choice', () => {
    expect(SECTIONS[0].controls.map((c) => c.key)).toEqual(['flower']);
    const c = SECTIONS[0].controls[0];
    const p = props['grain.flower'] as unknown as { enumItemLabels: string[]; enumDescriptions: string[]; enum: string[] };
    expect(c.kind === 'choice' && c.options.map(([, text]) => text)).toEqual(p.enumItemLabels);
    expect(c.kind === 'choice' && c.options).toEqual(Object.entries(FLOWER_KINDS).map(([k, v]) => [k, v.label]));
    expect(p.enumDescriptions.length).toBe(p.enum.length);
  });

  it('uses the same ranges and choices as the settings', () => {
    for (const c of SECTIONS.flatMap((s) => s.controls)) {
      const p = props[`grain.${c.key}`];
      if (c.kind === 'slider') {
        expect([c.key, c.min, c.max]).toEqual([c.key, p.minimum, p.maximum]);
        expect(Number.isInteger(Math.round((c.max - c.min) / c.step * 1e6) / 1e6)).toBe(true);
      }
      if (c.kind === 'choice') expect(c.options.map(([v]) => v)).toEqual(p.enum);
      if (c.kind === 'switch') expect(p.type).toBe('boolean');
      if (c.kind === 'color') expect(p.type).toBe('string');
    }
  });
});

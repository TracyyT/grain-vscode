import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PRESETS } from '@grain/engine';
import { buildConfig, isInjectConfig, SETTINGS, settingDefaults } from '../src/config';

const OFF = { pausedByCommand: false, hiddenByCommand: false };
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));

describe('buildConfig', () => {
  it('with no settings, reproduces the Signature Rose preset', () => {
    const c = buildConfig({}, OFF, 123);
    const p = PRESETS['signature-rose'].options;
    expect(c.writtenAt).toBe(123);
    expect(c.enabled).toBe(true);
    expect(c.paused).toBe(false);
    expect(c.options.shape).toMatchObject(p.shape);
    expect(c.options.placement).toEqual(p.placement);
    expect(c.options.camera).toEqual(p.camera);
    expect(c.options.motion).toEqual(p.motion);
    expect(c.options.appearance).toMatchObject(p.appearance);
    expect(c.options.fps).toBe(20);
    expect(c.options.bloom).toEqual(p.bloom);
    expect(c.options.shape.particles).toBe(135_000);
    expect(isInjectConfig(c)).toBe(true);
  });

  it('applies each customization', () => {
    const c = buildConfig({
      flowerSize: 50, 'position.horizontal': 20, 'position.vertical': 30, particles: 80_000, particleSize: 0.8,
      showStem: false, showLeaves: false, opacity: 40, 'colors.hue': 280, 'colors.saturation': 50,
      'colors.petal': '#d9a5b3', 'colors.leaf': '#8fa89a', 'rotation.secondsPerTurn': 60,
      'rotation.direction': 'clockwise', 'camera.elevation': 35, frameRate: 30, paused: true, pauseWhenUnfocused: false,
    }, OFF);
    const o = c.options;
    expect(o.placement).toEqual({ x: 0.2, y: 0.3, size: 0.5 });
    expect(o.shape).toMatchObject({ particles: 80_000, stem: false, leaves: false });
    expect(o.appearance).toMatchObject({ pointSize: 0.8, opacity: 0.4, hue: 280, saturation: 0.5 });
    expect(o.appearance.colors).toEqual({ petalBase: '#d9a5b3', leafBase: '#8fa89a', leafTip: '#8fa89a' });
    expect(o.motion).toEqual({ secondsPerTurn: 60, direction: -1 });
    expect(o.camera.elevation).toBeCloseTo((35 * Math.PI) / 180);
    expect(o.fps).toBe(30);
    expect(c.paused).toBe(true);
    expect(c.pauseWhenUnfocused).toBe(false);
  });

  it('chooses the flower, drawing the rose for anything unknown', () => {
    expect(buildConfig({}, OFF).options.shape.kind).toBe('rose');
    expect(buildConfig({ flower: 'lily' }, OFF).options.shape.kind).toBe('lily');
    expect(buildConfig({ flower: 'dandelion' }, OFF).options.shape.kind).toBe('dandelion');
    expect(buildConfig({ flower: 'sunflower' }, OFF).options.shape.kind).toBe('sunflower');
    expect(buildConfig({ flower: 'succulents' }, OFF).options.shape.kind).toBe('succulents');
    expect(buildConfig({ flower: 'tulip' }, OFF).options.shape.kind).toBe('rose');
    expect(buildConfig({ flower: 'toString' }, OFF).options.shape.kind).toBe('rose');
    expect(settingDefaults('classic-rose').flower).toBe('rose');
  });

  it('clamps out-of-range values and ignores malformed ones', () => {
    const o = buildConfig({ particles: 5, frameRate: 500, flowerSize: 'big', 'colors.petal': 'url(x)', opacity: null, 'colors.hue': null }, OFF).options;
    expect(o.shape.particles).toBe(10_000);
    expect(o.fps).toBe(60);
    expect(o.placement.size).toBe(0.36);
    expect(o.appearance.colors).toBeUndefined();
    expect(o.appearance.opacity).toBe('auto');
    expect(o.appearance.hue).toBe('auto');
  });

  it('applies the blooming settings, and the Classic Rose stays static', () => {
    const o = buildConfig({ 'bloom.enabled': true, 'bloom.cycleSeconds': 90, 'bloom.minimum': 30, 'bloom.maximum': 80, 'bloom.holdSeconds': 12, leafSize: 140 }, OFF).options;
    expect(o.bloom).toEqual({ enabled: true, cycleSeconds: 90, min: 0.3, max: 0.8, holdSeconds: 12 });
    expect(o.shape.leafSize).toBeCloseTo(1.4);
    expect(buildConfig({ 'bloom.enabled': false }, OFF).options.bloom.enabled).toBe(false);
    expect(buildConfig({ preset: 'classic-rose' }, OFF).options.bloom.enabled).toBe(false);
    expect(buildConfig({ preset: 'classic-rose' }, OFF).options.shape.leafSize).toBe(1);
    // a hold longer than the cycle leaves time to open and close
    expect(buildConfig({ 'bloom.cycleSeconds': 20, 'bloom.holdSeconds': 60 }, OFF).options.bloom.holdSeconds).toBe(16);
  });

  it('settingDefaults gives each preset\'s values in setting units', () => {
    for (const preset of ['signature-rose', 'classic-rose'] as const) {
      const d = settingDefaults(preset);
      expect(Object.keys(d).sort()).toEqual([...SETTINGS].sort());
      const a = buildConfig(d, OFF, 0), b = buildConfig({ preset }, OFF, 0);
      expect(a.options.camera.elevation).toBeCloseTo(b.options.camera.elevation, 6);
      a.options.camera.elevation = b.options.camera.elevation;
      expect(a).toEqual(b);
    }
    expect(settingDefaults('signature-rose')).toMatchObject({ flowerSize: 36, 'bloom.cycleSeconds': 60, 'camera.elevation': 30 });
  });

  it('disables or pauses Grain from settings or commands', () => {
    expect(buildConfig({ enabled: false }, OFF).enabled).toBe(false);
    expect(buildConfig({}, { ...OFF, hiddenByCommand: true }).enabled).toBe(false);
    expect(buildConfig({}, { ...OFF, pausedByCommand: true }).paused).toBe(true);
  });

  it('every setting in package.json is read, with defaults equal to the preset', () => {
    const sections = manifest.contributes.configuration as { title: string; properties: Record<string, { default: unknown; scope: string }> }[];
    expect(sections.map((x) => x.title)).toEqual(['Object', 'General', 'Size & Position', 'Blooming', 'Sprinkles', 'Details', 'Colors', 'Motion']);
    const props = Object.assign({}, ...sections.map((x) => x.properties)) as Record<string, { default: unknown; scope: string }>;
    expect(Object.keys(props).map((k) => k.replace(/^grain\./, '')).sort()).toEqual([...SETTINGS].sort());
    for (const p of Object.values(props)) expect(p.scope).toBe('application');
    const user = Object.fromEntries(Object.entries(props).map(([k, p]) => [k.replace(/^grain\./, ''), p.default]));
    const fromDefaults = buildConfig(user, OFF, 0);
    const fromPreset = buildConfig({}, OFF, 0);
    expect(fromDefaults.options.camera.elevation).toBeCloseTo(fromPreset.options.camera.elevation, 12);
    fromDefaults.options.camera.elevation = fromPreset.options.camera.elevation;
    expect(fromDefaults).toEqual(fromPreset);
  });
});

import type { SettingKey } from '../config';

/** Applies only while `key` has `value`; otherwise dimmed, with `note` shown. */
export interface OnlyFor { key: SettingKey; value: string; note: string }

/** One control in the Grain settings panel; every control edits exactly one setting. */
export type Control =
  | { key: SettingKey; kind: 'switch'; label: string }
  | { key: SettingKey; kind: 'slider'; label: string; min: number; max: number; step: number; unit: string; auto?: string }
  | { key: SettingKey; kind: 'choice'; label: string; options: [string, string][] }
  | { key: SettingKey; kind: 'color'; label: string };

export interface Section {
  title: string;
  controls: Control[];
  /** A switch that turns the section's other controls on or off. */
  enabledBy?: SettingKey;
  /** The section applies only while `key` has `value`; otherwise it is dimmed and shows `note`. */
  onlyFor?: OnlyFor;
}

/** Settings that rebuild the flower's particles: written when a slider is released, not while dragging. */
export const REBUILDS: readonly SettingKey[] = ['flower', 'particles', 'showStem', 'showLeaves', 'leafSize', 'petalVeins', 'petalTones'];

/** Same sections, order and ranges as the Settings screen (package.json). */
export const SECTIONS: Section[] = [
  {
    title: 'General',
    controls: [
      { key: 'enabled', kind: 'switch', label: 'Show the flower' },
      { key: 'paused', kind: 'switch', label: 'Pause the animation' },
      { key: 'pauseWhenUnfocused', kind: 'switch', label: 'Pause while VS Code is in the background' },
    ],
  },
  {
    title: 'Size & Position',
    controls: [
      { key: 'flowerSize', kind: 'slider', label: 'Flower size', min: 10, max: 90, step: 1, unit: '%' },
      { key: 'position.horizontal', kind: 'slider', label: 'Horizontal position', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'position.vertical', kind: 'slider', label: 'Vertical position', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  {
    title: 'Blooming',
    enabledBy: 'bloom.enabled',
    onlyFor: { key: 'flower', value: 'rose', note: 'Only the rose blooms. Every flower grows, holds and withdraws on its own cycle.' },
    controls: [
      { key: 'bloom.enabled', kind: 'switch', label: 'Auto-bloom' },
      { key: 'bloom.cycleSeconds', kind: 'slider', label: 'Cycle length', min: 15, max: 600, step: 5, unit: 's' },
      { key: 'bloom.minimum', kind: 'slider', label: 'Most closed', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'bloom.maximum', kind: 'slider', label: 'Most open', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'bloom.holdSeconds', kind: 'slider', label: 'Full-bloom hold', min: 0, max: 120, step: 1, unit: 's' },
    ],
  },
  {
    title: 'Sprinkles',
    enabledBy: 'sprinkles.enabled',
    controls: [
      { key: 'sprinkles.enabled', kind: 'switch', label: 'Falling sprinkles' },
      { key: 'sprinkles.amount', kind: 'slider', label: 'Amount', min: 10, max: 300, step: 10, unit: '%' },
      { key: 'sprinkles.size', kind: 'slider', label: 'Size', min: 30, max: 200, step: 10, unit: '%' },
    ],
  },
  {
    title: 'Flower',
    controls: [
      { key: 'flower', kind: 'choice', label: 'Flower', options: [['rose', 'Rose'], ['lily', 'Lily'], ['dandelion', 'Dandelion'], ['sunflower', 'Sunflower'], ['christmas-tree', 'Christmas tree']] },
      { key: 'showStem', kind: 'switch', label: 'Stem and flower stalks' },
      { key: 'showLeaves', kind: 'switch', label: 'Leaves' },
      { key: 'leafSize', kind: 'slider', label: 'Leaf size', min: 60, max: 160, step: 5, unit: '%' },
      { key: 'petalVeins', kind: 'slider', label: 'Petal veins', min: 0, max: 100, step: 5, unit: '%' },
      { key: 'petalTones', kind: 'slider', label: 'Petal tones', min: 0, max: 100, step: 5, unit: '%' },
      { key: 'particles', kind: 'slider', label: 'Particles', min: 10_000, max: 300_000, step: 5_000, unit: 'k' },
      { key: 'particleSize', kind: 'slider', label: 'Particle size', min: 0.3, max: 1.5, step: 0.05, unit: 'px' },
    ],
  },
  {
    title: 'Colors',
    controls: [
      { key: 'opacity', kind: 'slider', label: 'Opacity', min: 5, max: 100, step: 1, unit: '%', auto: 'Automatic' },
      { key: 'colors.hue', kind: 'slider', label: 'Hue', min: 0, max: 359, step: 1, unit: '°', auto: 'Match theme' },
      { key: 'colors.saturation', kind: 'slider', label: 'Saturation', min: 0, max: 160, step: 5, unit: '%' },
      { key: 'colors.petal', kind: 'color', label: 'Petal color' },
      { key: 'colors.petalEdge', kind: 'color', label: 'Petal edge color' },
      { key: 'colors.leaf', kind: 'color', label: 'Leaf and stem color' },
    ],
  },
  {
    title: 'Motion',
    controls: [
      { key: 'rotation.secondsPerTurn', kind: 'slider', label: 'One turn every', min: 5, max: 600, step: 1, unit: 's' },
      { key: 'rotation.direction', kind: 'choice', label: 'Direction', options: [['counterclockwise', 'Counterclockwise'], ['clockwise', 'Clockwise']] },
      { key: 'camera.elevation', kind: 'slider', label: 'Viewing angle', min: -10, max: 75, step: 1, unit: '°' },
      { key: 'frameRate', kind: 'slider', label: 'Frame rate', min: 5, max: 60, step: 1, unit: 'fps' },
    ],
  },
];

/** Messages from the panel to the extension. */
export type PanelMessage =
  | { type: 'ready' }
  | { type: 'set'; key: SettingKey; value: unknown }
  | { type: 'reset'; key: SettingKey }
  | { type: 'resetAll' }
  | { type: 'preset'; preset: string }
  | { type: 'install' }
  | { type: 'openSettings' };

/** The extension's view of Grain's settings, sent to the panel. */
export interface PanelState {
  /** Values the user set; absent keys follow the preset. */
  values: Partial<Record<SettingKey, unknown>>;
  /** The preset's value for every setting. */
  defaults: Record<SettingKey, unknown>;
  presets: { id: string; label: string; description: string }[];
  installed: boolean;
}

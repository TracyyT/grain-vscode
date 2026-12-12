import type { DeepPartial, GrainOptions } from './view';

export interface Preset {
  label: string;
  description: string;
  options: DeepPartial<GrainOptions>;
}

/**
 * Named, complete configurations. Every value is spelled out so a preset keeps its
 * look even if engine defaults change later.
 */
export const PRESETS = {
  'signature-rose': {
    label: 'Signature Rose',
    description: 'The approved Phase 1 rose: 135k fine particles, one slow turn every 30 s, pastels matched to the theme.',
    options: {
      shape: { particles: 135_000, seed: 7, bloom: 0.62, edges: 0.55, grain: 0.0035, stem: true, leaves: true },
      placement: { x: 0.8, y: 0.6, size: 0.36 },
      camera: { elevation: (21 * Math.PI) / 180, distance: 4.2 },
      motion: { secondsPerTurn: 30, direction: 1 },
      appearance: { pointSize: 0.55, opacity: 'auto', exposure: 3, hue: 'auto', saturation: 1 },
      fps: 20,
      mask: { enabled: false, strength: 0.7 },
    },
  },
} as const satisfies Record<string, Preset>;

export type PresetName = keyof typeof PRESETS;
export const DEFAULT_PRESET: PresetName = 'signature-rose';

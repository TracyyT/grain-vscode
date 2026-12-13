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
    description: 'Blooms from a bud to a full rose and back every 60 s, with fine petal veins, layered petal tones and slow falling sprinkles; 135k particles, one turn every 30 s.',
    options: {
      shape: { kind: 'rose', particles: 135_000, seed: 7, bloom: 0.62, edges: 0.55, grain: 0.0035, veins: 0.5, variation: 0.6, stem: true, leaves: true, leafSize: 1.2, leafLift: 0.1, leafStalk: 0.75, stemCurve: 0.45, thorns: 3 },
      placement: { x: 0.8, y: 0.6, size: 0.36 },
      camera: { elevation: (30 * Math.PI) / 180, distance: 4.2 },
      motion: { secondsPerTurn: 30, direction: 1 },
      appearance: { pointSize: 0.55, opacity: 'auto', exposure: 3, hue: 'auto', saturation: 1 },
      fps: 20,
      sprinkles: { enabled: true, amount: 1, lifetime: 6, fallSpeed: 0.32, size: 4.5 },
      bloom: { enabled: true, cycleSeconds: 60, min: 0.12, max: 1, holdSeconds: 8 },
      mask: { enabled: false, strength: 0.7 },
    },
  },
  'classic-rose': {
    label: 'Classic Rose',
    description: 'A still, fully open rose with plain petals and no sprinkles; 135k particles, one turn every 30 s.',
    options: {
      shape: { kind: 'rose', particles: 135_000, seed: 7, bloom: 0.62, edges: 0.55, grain: 0.0035, veins: 0, variation: 0, stem: true, leaves: true, leafSize: 1, leafLift: 0, leafStalk: 1, stemCurve: 0, thorns: 0 },
      placement: { x: 0.8, y: 0.6, size: 0.36 },
      camera: { elevation: (21 * Math.PI) / 180, distance: 4.2 },
      motion: { secondsPerTurn: 30, direction: 1 },
      appearance: { pointSize: 0.55, opacity: 'auto', exposure: 3, hue: 'auto', saturation: 1 },
      fps: 20,
      sprinkles: { enabled: false, amount: 1, lifetime: 6, fallSpeed: 0.32, size: 4.5 },
      bloom: { enabled: false, cycleSeconds: 60, min: 0.12, max: 1, holdSeconds: 8 },
      mask: { enabled: false, strength: 0.7 },
    },
  },
} as const satisfies Record<string, Preset>;

export type PresetName = keyof typeof PRESETS;
export const DEFAULT_PRESET: PresetName = 'signature-rose';

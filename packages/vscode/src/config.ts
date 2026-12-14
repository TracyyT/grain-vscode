import { PRESETS, DEFAULT_PRESET, SHAPE_DEFAULTS, isFlowerKind, DEFAULTS, SPRINKLE_DEFAULTS, BLOOM_DEFAULTS, type GrainOptions, type PresetName } from '@grain/engine';

/** Fully resolved flower options sent to the workbench (theme and masking are handled there). */
export type FlowerOptions = Pick<GrainOptions, 'shape' | 'placement' | 'camera' | 'motion' | 'appearance' | 'fps' | 'sprinkles' | 'bloom'>;

/**
 * The file `grain-config.json` next to the injected script. The extension writes it;
 * the workbench script only reads it.
 */
export interface InjectConfig {
  version: 1;
  /**
   * When the extension last wrote this file (ms since epoch). Written on every activation,
   * so a window only shows Grain if the extension is installed, enabled and running there.
   */
  writtenAt: number;
  /** The Grain version that wrote this file; missing from 0.3.0 and older (see versions.ts). */
  extensionVersion?: string;
  enabled: boolean;
  paused: boolean;
  pauseWhenUnfocused: boolean;
  preset: PresetName;
  options: FlowerOptions;
}

/** Every setting Grain reads. All are application-wide (`scope: application`). */
export const SETTINGS = [
  'enabled', 'preset', 'paused', 'pauseWhenUnfocused',
  'flowerSize', 'position.horizontal', 'position.vertical',
  'flower', 'particles', 'particleSize', 'showStem', 'showLeaves', 'leafSize', 'petalVeins', 'petalTones', 'sprinkles.enabled', 'sprinkles.amount', 'sprinkles.size',
  'bloom.enabled', 'bloom.cycleSeconds', 'bloom.minimum', 'bloom.maximum', 'bloom.holdSeconds',
  'opacity', 'colors.hue', 'colors.saturation', 'colors.petal', 'colors.petalEdge', 'colors.leaf',
  'rotation.secondsPerTurn', 'rotation.direction', 'camera.elevation', 'frameRate',
] as const;
export type SettingKey = (typeof SETTINGS)[number];

/** Values the user set explicitly; `undefined` means "use the preset". */
export type UserSettings = Partial<Record<SettingKey, unknown>>;

/** Command toggles kept by the extension (not written to settings.json). */
export interface ToggleState { pausedByCommand: boolean; hiddenByCommand: boolean }

const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const hex = (v: unknown): string | undefined => (typeof v === 'string' && HEX.test(v.trim()) ? v.trim() : undefined);
const RAD = Math.PI / 180;

/**
 * Builds the workbench configuration: the preset, overridden by each setting the user
 * set explicitly. Out-of-range values are clamped; malformed values fall back to the preset.
 */
export function buildConfig(user: UserSettings, toggles: ToggleState, now = Date.now()): InjectConfig {
  const presetName: PresetName = typeof user.preset === 'string' && user.preset in PRESETS ? (user.preset as PresetName) : DEFAULT_PRESET;
  const p = PRESETS[presetName].options;
  const shape = { ...SHAPE_DEFAULTS, ...p.shape };
  const placement = { ...DEFAULTS.placement, ...p.placement };
  const camera = { ...DEFAULTS.camera, ...p.camera };
  const motion = { ...DEFAULTS.motion, ...p.motion };
  const appearance = { ...DEFAULTS.appearance, ...p.appearance };
  const sprinkles = { ...SPRINKLE_DEFAULTS, ...p.sprinkles };
  const veins = num(user.petalVeins, 0, 100), tones = num(user.petalTones, 0, 100), amount = num(user['sprinkles.amount'], 10, 300);
  const sprinkleSize = num(user['sprinkles.size'], 30, 200);
  const bloom = { ...BLOOM_DEFAULTS, ...p.bloom };
  const leafSize = num(user.leafSize, 60, 160);
  const bloomMin = num(user['bloom.minimum'], 0, 100), bloomMax = num(user['bloom.maximum'], 0, 100);
  const cycleSeconds = num(user['bloom.cycleSeconds'], 15, 600) ?? bloom.cycleSeconds;

  const size = num(user.flowerSize, 10, 90);
  const px = num(user['position.horizontal'], 0, 100);
  const py = num(user['position.vertical'], 0, 100);
  const opacity = num(user.opacity, 5, 100);
  const hue = num(user['colors.hue'], 0, 359);
  const saturation = num(user['colors.saturation'], 0, 160);
  const elevation = num(user['camera.elevation'], -10, 75);
  const petal = hex(user['colors.petal']), petalEdge = hex(user['colors.petalEdge']), leaf = hex(user['colors.leaf']);
  const colors: NonNullable<FlowerOptions['appearance']['colors']> = {};
  if (petal) colors.petalBase = petal;
  if (petalEdge) colors.petalRim = petalEdge;
  if (leaf) { colors.leafBase = leaf; colors.leafTip = leaf; }
  const direction = user['rotation.direction'] === 'clockwise' ? -1 : user['rotation.direction'] === 'counterclockwise' ? 1 : motion.direction;

  return {
    version: 1,
    writtenAt: now,
    enabled: (bool(user.enabled) ?? true) && !toggles.hiddenByCommand,
    paused: (bool(user.paused) ?? false) || toggles.pausedByCommand,
    pauseWhenUnfocused: bool(user.pauseWhenUnfocused) ?? true,
    preset: presetName,
    options: {
      shape: {
        ...shape,
        kind: isFlowerKind(user.flower) ? user.flower : shape.kind,
        particles: Math.round(num(user.particles, 10_000, 300_000) ?? shape.particles),
        stem: bool(user.showStem) ?? shape.stem,
        leaves: bool(user.showLeaves) ?? shape.leaves,
        veins: veins !== undefined ? veins / 100 : shape.veins,
        variation: tones !== undefined ? tones / 100 : shape.variation,
        leafSize: leafSize !== undefined ? leafSize / 100 : shape.leafSize,
      },
      bloom: {
        enabled: bool(user['bloom.enabled']) ?? bloom.enabled,
        cycleSeconds,
        min: bloomMin !== undefined ? bloomMin / 100 : bloom.min,
        max: bloomMax !== undefined ? bloomMax / 100 : bloom.max,
        // the hold never takes the whole cycle: at least 2 s each to open and to close
        holdSeconds: Math.min(num(user['bloom.holdSeconds'], 0, 120) ?? bloom.holdSeconds, cycleSeconds - 4),
      },
      sprinkles: {
        ...sprinkles,
        enabled: bool(user['sprinkles.enabled']) ?? sprinkles.enabled,
        amount: amount !== undefined ? amount / 100 : sprinkles.amount,
        size: sprinkleSize !== undefined ? (sprinkleSize / 100) * SPRINKLE_DEFAULTS.size : sprinkles.size,
      },
      placement: {
        x: px !== undefined ? px / 100 : placement.x,
        y: py !== undefined ? py / 100 : placement.y,
        size: size !== undefined ? size / 100 : placement.size,
      },
      camera: { ...camera, elevation: elevation !== undefined ? elevation * RAD : camera.elevation },
      motion: { secondsPerTurn: num(user['rotation.secondsPerTurn'], 5, 600) ?? motion.secondsPerTurn, direction },
      appearance: {
        ...appearance,
        pointSize: num(user.particleSize, 0.3, 1.5) ?? appearance.pointSize,
        opacity: opacity !== undefined ? opacity / 100 : appearance.opacity,
        hue: hue ?? appearance.hue,
        saturation: saturation !== undefined ? saturation / 100 : appearance.saturation,
        ...(Object.keys(colors).length ? { colors } : {}),
      },
      fps: Math.round(num(user.frameRate, 5, 60) ?? p.fps ?? DEFAULTS.fps),
    },
  };
}

/** Checks a parsed config file before the workbench uses it. */
export function isInjectConfig(v: unknown): v is InjectConfig {
  const c = v as InjectConfig;
  return !!c && c.version === 1 && typeof c.writtenAt === 'number' && typeof c.enabled === 'boolean'
    && !!c.options && typeof c.options.shape?.particles === 'number' && typeof c.options.fps === 'number';
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Each setting's value for a preset, in the units the settings use (percent, seconds, degrees).
 * The settings panel shows these for settings the user has not set.
 * buildConfig(settingDefaults(p)) equals buildConfig({ preset: p }).
 */
export function settingDefaults(preset: PresetName): Record<SettingKey, unknown> {
  const o = buildConfig({ preset }, { pausedByCommand: false, hiddenByCommand: false }, 0).options;
  const a = o.appearance;
  return {
    enabled: true, preset, paused: false, pauseWhenUnfocused: true,
    flowerSize: r1(o.placement.size * 100), 'position.horizontal': r1(o.placement.x * 100), 'position.vertical': r1(o.placement.y * 100),
    flower: o.shape.kind, particles: o.shape.particles, particleSize: a.pointSize, showStem: o.shape.stem, showLeaves: o.shape.leaves,
    leafSize: r1(o.shape.leafSize * 100), petalVeins: r1(o.shape.veins * 100), petalTones: r1(o.shape.variation * 100),
    'sprinkles.enabled': o.sprinkles.enabled, 'sprinkles.amount': r1(o.sprinkles.amount * 100), 'sprinkles.size': r1((o.sprinkles.size / SPRINKLE_DEFAULTS.size) * 100),
    'bloom.enabled': o.bloom.enabled, 'bloom.cycleSeconds': o.bloom.cycleSeconds, 'bloom.minimum': r1(o.bloom.min * 100), 'bloom.maximum': r1(o.bloom.max * 100), 'bloom.holdSeconds': o.bloom.holdSeconds,
    opacity: a.opacity === 'auto' ? null : r1(a.opacity * 100), 'colors.hue': a.hue === 'auto' ? null : a.hue, 'colors.saturation': r1(a.saturation * 100),
    'colors.petal': '', 'colors.petalEdge': '', 'colors.leaf': '',
    'rotation.secondsPerTurn': o.motion.secondsPerTurn, 'rotation.direction': o.motion.direction < 0 ? 'clockwise' : 'counterclockwise',
    'camera.elevation': r1((o.camera.elevation * 180) / Math.PI), frameRate: o.fps,
  };
}

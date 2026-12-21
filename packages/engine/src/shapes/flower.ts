import type { PointCloud } from '../geometry/pointcloud';
import { createRose, ROSE_DEFAULTS, type RoseOptions } from './rose';
import { createLily } from './lily';
import { createDandelion } from './dandelion';
import { createSunflower } from './sunflower';
import { createSucculents } from './succulents';
import { createChristmasTree } from './christmas-tree';

/**
 * The kinds of flower Grain can draw, and how each one moves:
 *   turns   spins about its stem (otherwise it holds still)
 *   yaw     the angle it is first seen from (where it starts turning, or holds)
 *   blooms  can open and close (the blooming cycle)
 *   grows   rises from the ground up, holds, withdraws and grows again (see animation/grow.ts)
 *   sprinkles  how many sprinkles fall, relative to the rose (scales the Amount setting)
 *   fall    how fast they fall, relative to the Fall speed setting (dandelion seeds drift slowly)
 *   natural the flower's own petal color, used unless the user sets a hue (the others match the theme)
 */
export const FLOWER_KINDS = {
  rose: { label: 'Rose', turns: true, blooms: true, grows: true, yaw: 0, sprinkles: 1, fall: 1 },
  lily: { label: 'Lily', turns: true, blooms: false, grows: true, yaw: 3.25, sprinkles: 0.3, fall: 1 },
  dandelion: { label: 'Dandelion', turns: true, blooms: false, grows: true, yaw: 0.6, sprinkles: 0.45, fall: 0.4 },
  sunflower: { label: 'Sunflower', turns: true, blooms: false, grows: true, yaw: 0.35, sprinkles: 0.4, fall: 0.8, natural: { hue: 78, chroma: 2 } },
  succulents: { label: 'Succulents', turns: true, blooms: false, grows: true, yaw: 0.2, sprinkles: 0.2, fall: 0.8 },
  'christmas-tree': { label: 'Christmas tree', turns: true, blooms: false, grows: true, yaw: 0.3, sprinkles: 0.5, fall: 0.6 },
} as const;
export type FlowerKind = keyof typeof FLOWER_KINDS;
interface FlowerMotion {
  label: string; turns: boolean; blooms: boolean; grows: boolean; yaw: number; sprinkles: number; fall: number;
  natural?: { hue: number; chroma: number };
}

/** Shape options: which flower, and the options every flower shares (see RoseOptions). */
export interface ShapeOptions extends RoseOptions {
  kind: FlowerKind;
}

export const SHAPE_DEFAULTS: ShapeOptions = { kind: 'rose', ...ROSE_DEFAULTS };

/** How a flower of this kind moves (an unknown or missing kind moves like the rose). */
export const flowerKind = (kind: unknown): FlowerMotion => FLOWER_KINDS[isFlowerKind(kind) ? kind : 'rose'];

export const isFlowerKind = (v: unknown): v is FlowerKind => typeof v === 'string' && Object.hasOwn(FLOWER_KINDS, v);

/** Sprinkle options for a kind of flower: the lily lets fall only a few, the dandelion's drift down slowly. */
export function sprinklesFor<T extends { amount: number; fallSpeed?: number }>(kind: unknown, options: T): T {
  const k = flowerKind(kind);
  return { ...options, amount: options.amount * k.sprinkles, ...(options.fallSpeed === undefined ? {} : { fallSpeed: options.fallSpeed * k.fall }) };
}

/** Builds the point cloud for the chosen flower (an unknown kind draws the rose). */
export function createFlower(options: Partial<ShapeOptions> = {}): PointCloud {
  if (options.kind === 'lily') return createLily(options);
  if (options.kind === 'dandelion') return createDandelion(options);
  if (options.kind === 'sunflower') return createSunflower(options);
  if (options.kind === 'succulents') return createSucculents(options);
  if (options.kind === 'christmas-tree') return createChristmasTree(options);
  return createRose(options);
}

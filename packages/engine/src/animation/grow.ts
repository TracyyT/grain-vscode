/**
 * Growing: a plant rises from the ground up, holds in full flower, withdraws the way it came
 * (flowers first, the stem last) and grows again, continuously.
 *
 * Every particle has a growth time t ∈ [0,1] and an anchor (PointCloud.grow). The clock runs
 * from 0 to 1 + FADE while growing and back to 0 while withdrawing; a particle arrives over the
 * FADE that follows its time:
 *
 *   e   = smoothstep((clock − t) / FADE)          0 = not yet grown … 1 = in place
 *   P   = mix(anchor, position, e)                 it travels from its anchor into place
 *   w   = e + GLINT·4·e·(1 − e)                    and glints briefly on the way
 *
 * One cycle: grow (SECONDS) → hold (HOLD) → withdraw (WITHDRAW) → rest, bare (REST) → …
 * The shader (render/shaders.ts) uses the same numbers.
 */
export const GROW = { SECONDS: 9, FADE: 0.08, GLINT: 1.6, HOLD: 10, WITHDRAW: 6, REST: 1.2 } as const;

const FULL = 1 + GROW.FADE;
const GROWING = GROW.SECONDS * FULL;                       // seconds to grow fully
const CYCLE = GROWING + GROW.HOLD + GROW.WITHDRAW + GROW.REST;

/** The growth clock for a moment `t` seconds into the cycle (0 … 1 + FADE). */
export function growClock(t: number): number {
  t = ((t % CYCLE) + CYCLE) % CYCLE;
  if (t < GROWING) return t / GROW.SECONDS;
  t -= GROWING;
  if (t < GROW.HOLD) return FULL;
  t -= GROW.HOLD;
  if (t < GROW.WITHDRAW) return FULL * (1 - t / GROW.WITHDRAW);
  return 0;
}

/** The running growth cycle. `finish()` holds the grown plant (e.g. for reduced motion). */
export class GrowCycle {
  /** Seconds into the cycle. */
  time = 0;
  private held = false;

  /** Starts again from bare ground, cycling. */
  restart(): void { this.time = 0; this.held = false; }

  /** Shows the fully grown plant and stops cycling. */
  finish(): void { this.time = GROWING; this.held = true; }

  /** Sets the clock directly, holding there (for stills and tests). */
  set clock(c: number) { this.time = Math.min(FULL, Math.max(0, c)) * GROW.SECONDS; this.held = true; }

  get clock(): number { return this.held ? Math.min(FULL, this.time / GROW.SECONDS) : growClock(this.time); }

  step(dt: number): void { if (!this.held) this.time = (this.time + Math.min(dt, 0.25)) % CYCLE; }

  /** Fully grown at this moment. */
  get done(): boolean { return this.clock >= FULL; }

  /** Still changing over time (false once held). */
  get cycling(): boolean { return !this.held; }

  /** Seconds in one cycle. */
  static readonly CYCLE = CYCLE;
}

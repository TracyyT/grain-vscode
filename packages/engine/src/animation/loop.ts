/** Timing functions, injectable for tests. */
export interface Scheduler {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  requestAnimationFrame(fn: (t: number) => void): unknown;
  cancelAnimationFrame(id: unknown): void;
}

export const browserScheduler: Scheduler = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  requestAnimationFrame: (fn) => requestAnimationFrame(fn),
  cancelAnimationFrame: (id) => cancelAnimationFrame(id as number),
};

/**
 * Frame loop with a frame-rate cap and named pause reasons.
 *
 * Frames are paced by deadline: a timer waits until the next frame is due, then
 * requests a single animation frame so drawing lines up with the display refresh.
 * (Requesting every animation frame and skipping most of them would wake the page
 * at the display rate, e.g. 120 Hz, even at a 20 fps cap.)
 *
 * Time only advances while running, so resuming never makes the flower jump.
 */
export class FrameLoop {
  private paused = new Set<string>();
  private timer: unknown = null;
  private raf: unknown = null;
  private due = 0;
  private last = 0;
  private stopped = true;

  constructor(
    private readonly onFrame: (dtSec: number) => void,
    public fps = 20,
    private readonly sched: Scheduler = browserScheduler,
  ) {}

  get running(): boolean { return !this.stopped && this.paused.size === 0; }
  get pauseReasons(): string[] { return [...this.paused]; }

  start(): void { this.stopped = false; this.schedule(); }

  stop(): void { this.stopped = true; this.cancel(); }

  setPaused(reason: string, on: boolean): void {
    const was = this.paused.size;
    if (on) this.paused.add(reason); else this.paused.delete(reason);
    if (this.paused.size) this.cancel();
    else if (was) this.schedule();
  }

  private cancel(): void {
    if (this.timer !== null) this.sched.clearTimeout(this.timer);
    if (this.raf !== null) this.sched.cancelAnimationFrame(this.raf);
    this.timer = this.raf = null;
    this.due = 0;
    this.last = 0;
  }

  private schedule(): void {
    if (!this.running || this.timer !== null || this.raf !== null) return;
    const interval = 1000 / Math.max(1, this.fps);
    const now = this.sched.now();
    this.due = this.due && now - this.due < interval ? this.due + interval : now;
    const wait = Math.max(0, this.due - now - 4);
    this.timer = this.sched.setTimeout(() => {
      this.timer = null;
      if (this.running) this.raf = this.sched.requestAnimationFrame(this.tick);
    }, wait);
  }

  private tick = (t: number): void => {
    this.raf = null;
    if (!this.running) return;
    const dt = this.last ? Math.min(0.25, (t - this.last) / 1000) : 0;
    this.last = t;
    this.onFrame(dt);
    this.schedule();
  };
}

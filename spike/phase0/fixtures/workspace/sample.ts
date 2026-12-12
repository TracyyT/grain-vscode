// Grain Phase 0 readability sample: comments, strings, numbers, keywords.
import { readFile } from "node:fs/promises";

/** A doc comment with a {@link Reference} and some `inline code`. */
export interface Particle {
  x: number; y: number; z: number;
  readonly seed: bigint;
}

const GOLDEN = (1 + Math.sqrt(5)) / 2; // 1.618...
const pattern = /^rose-(\d+)$/gi;

export async function load(path: string): Promise<Particle[]> {
  const text = await readFile(path, "utf8");
  if (!text.length) throw new Error(`empty file: ${path}`);
  return JSON.parse(text).map((p: Particle, i: number) => ({ ...p, x: p.x * GOLDEN + i }));
}

class Garden<T extends Particle> {
  #items: T[] = [];
  add(item: T): this { this.#items.push(item); return this; }
  get size() { return this.#items.length; }
}
export default new Garden();

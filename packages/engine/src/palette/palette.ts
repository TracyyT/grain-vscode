import { contrast, luminance, oklchToSrgb, over, srgbToOklch, type RGB, type RGBA } from '../math/color';

/**
 * Particle colors derived from the editor's background. The theme itself is only
 * read, never changed: Grain adapts its own colors to sit quietly on top of it.
 *
 *   dark themes   muted, dusty pastels a little lighter than the text tone
 *   light themes  soft, washed-out pastels a little darker than the background
 *
 * Colors are chosen in OKLCH so lightness and chroma stay even across hues.
 */
export interface Palette {
  dark: boolean;
  petalBase: RGB;
  petalRim: RGB;
  leafBase: RGB;
  leafTip: RGB;
  /**
   * Ornaments (a Christmas tree's decorations): three vivid colors, about twice the chroma of the
   * petals, a little lighter on dark themes and a little darker on light ones, with hues spaced
   * from the petal hue (red, gold and blue with the default rose hue); and a soft snow white.
   */
  ornaments: [RGB, RGB, RGB, RGB];
  /** A Christmas tree's needles: a clear pine green, richer than the leaves. */
  pine: RGB;
  /** A sunflower's disc: a warm seed brown, darker than the petals. */
  seed: RGB;
  /** Opacity that reads well on this background; users can override it. */
  opacity: number;
}

export interface PaletteOptions {
  /** Petal hue in degrees, or 'auto' (dusty rose, or a complement of a tinted background). */
  hue?: number | 'auto';
  /** Chroma multiplier: 0 = greyscale, 1 = default pastel, up to ~1.6. */
  saturation?: number;
  /**
   * A flower with a color of its own (a sunflower is golden): the petal hue used for 'auto', on
   * every theme, and how strong the petal color is relative to the usual pastel.
   */
  natural?: { hue: number; chroma: number };
}

const ROSE_HUE = 8;
const LEAF_HUE = 145;
const SEED_HUE = 55;
/** Ornament hues relative to the petal hue (with the rose's: red, gold, blue). */
const ORNAMENT_HUES = [12, 80, 230];

export function themePalette(background: RGB | RGBA, options: PaletteOptions = {}): Palette {
  const [bgL, bgC, bgH] = srgbToOklch(background);
  const dark = bgL < 0.6;
  const sat = Math.max(0, options.saturation ?? 1);
  let hue = ROSE_HUE;
  if (typeof options.hue === 'number') hue = options.hue;
  else if (options.natural) hue = options.natural.hue;
  else if (bgC > 0.025) hue = (bgH + 170) % 360;          // tinted theme: a soft complement of its background hue

  // Keep a fixed perceptual distance from the background so the flower is visible but never loud.
  // On dark themes the petal rims catch the light; on light themes they read as fine ink edges.
  const base = dark ? Math.max(bgL + 0.42, 0.7) : Math.min(bgL - 0.34, 0.66);
  const rim = dark ? Math.min(base + 0.12, 0.92) : base - 0.08;
  const chroma = (dark ? 0.06 : 0.075) * (options.natural?.chroma ?? 1);
  const ornamentL = dark ? Math.min(base + 0.1, 0.86) : Math.max(base - 0.1, 0.45);
  return {
    dark,
    petalBase: oklchToSrgb(base, chroma * sat, hue),
    petalRim: oklchToSrgb(rim, (chroma - 0.015) * sat, (hue + 12) % 360),
    leafBase: oklchToSrgb(base - (dark ? 0.08 : -0.02), 0.035 * sat, LEAF_HUE),
    leafTip: oklchToSrgb(rim - (dark ? 0.06 : -0.02), 0.03 * sat, LEAF_HUE + 15),
    ornaments: [
      ...ORNAMENT_HUES.map((h, i) => oklchToSrgb(ornamentL + (i === 1 ? 0.04 : 0), 0.14 * sat, (hue + h) % 360)),
      oklchToSrgb(dark ? 0.95 : Math.max(bgL - 0.22, 0.6), 0.012, 250),   // snow: near white, or a pale blue-grey on light themes
    ] as [RGB, RGB, RGB, RGB],
    pine: oklchToSrgb(base + (dark ? 0.02 : 0.04), 0.1 * sat, LEAF_HUE + 5),
    seed: oklchToSrgb(base - (dark ? 0.1 : 0.14), 0.07 * sat, SEED_HUE),
    opacity: dark ? 0.5 : 0.6,
  };
}

export interface ReadabilityRow {
  name: string;
  /** Contrast of the text against the plain theme background. */
  original: number;
  /** Lowest contrast where particles are densest (full coverage at the given opacity). */
  worst: number;
}

/**
 * How much the flower can reduce text contrast at its densest. Grain's composite is
 * `particle over background` with alpha ≤ opacity, where the particle color lies between
 * the palette's darkest and lightest components, so the worst case is one of those two
 * extremes at full opacity (or a background-like color, if the range spans the text).
 */
export function readability(texts: { name: string; color: RGB | RGBA }[], background: RGB | RGBA, palette: Palette, opacity: number): ReadabilityRow[] {
  const bg: RGB = [background[0], background[1], background[2]];
  const colors = [palette.petalBase, palette.petalRim, palette.leafBase, palette.leafTip, ...(palette.ornaments ?? []), ...(palette.pine ? [palette.pine] : []), ...(palette.seed ? [palette.seed] : [])];
  const lo = [0, 1, 2].map((i) => Math.min(...colors.map((c) => c[i]))) as RGB;
  const hi = [0, 1, 2].map((i) => Math.max(...colors.map((c) => c[i]))) as RGB;
  const a = over(lo, opacity, bg), b = over(hi, opacity, bg);
  const La = luminance(a), Lb = luminance(b), Lmin = Math.min(La, Lb, luminance(bg)), Lmax = Math.max(La, Lb, luminance(bg));
  return texts.map(({ name, color }) => {
    const Lt = luminance(color);
    const worst = Lt >= Lmin && Lt <= Lmax ? 1 : Math.min(contrast(color, a), contrast(color, b));
    return { name, original: contrast(color, bg), worst };
  });
}

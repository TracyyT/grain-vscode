/**
 * Color utilities. All "RGB" tuples are sRGB-encoded components in [0, 1]
 * unless a name says linear.
 *
 * Palettes are built in OKLCH (perceptual lightness, chroma, hue), which makes
 * "muted pastel at this lightness" easy to express and keeps hues even.
 */
export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];

export const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export const linearToSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
export const toLinear = (c: RGB): RGB => [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])];

/** WCAG relative luminance. */
export function luminance(c: RGB | RGBA): number {
  return 0.2126 * srgbToLinear(c[0]) + 0.7152 * srgbToLinear(c[1]) + 0.0722 * srgbToLinear(c[2]);
}

/** WCAG contrast ratio, 1..21. */
export function contrast(a: RGB | RGBA, b: RGB | RGBA): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `top` over `under` with alpha, in sRGB space (how browsers composite). */
export function over(top: RGB, alpha: number, under: RGB): RGB {
  return [0, 1, 2].map((i) => top[i] * alpha + under[i] * (1 - alpha)) as RGB;
}

/** Parses #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(). Returns null if unrecognised. */
export function parseColor(input: string): RGBA | null {
  const s = (input || '').trim();
  let m = /^#([0-9a-f]{3,8})$/i.exec(s);
  if (m && [3, 4, 6, 8].includes(m[1].length)) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    const v = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
    return [v(0), v(2), v(4), h.length === 8 ? v(6) : 1];
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
    if (p.length >= 3 && p.slice(0, 3).every(Number.isFinite)) return [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1];
  }
  return null;
}

// ---- OKLab / OKLCH (Björn Ottosson, 2020) ----

export function linearToOklab([r, g, b]: RGB): RGB {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToLinear([L, a, b]: RGB): RGB {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** sRGB → OKLCH as [L 0..1, C ≥ 0, h degrees]. */
export function srgbToOklch(c: RGB | RGBA): RGB {
  const [L, a, b] = linearToOklab(toLinear([c[0], c[1], c[2]]));
  const h = (Math.atan2(b, a) * 180) / Math.PI;
  return [L, Math.hypot(a, b), h < 0 ? h + 360 : h];
}

/** OKLCH → sRGB, reducing chroma until the color fits the sRGB gamut. */
export function oklchToSrgb(L: number, C: number, h: number): RGB {
  const hr = (h * Math.PI) / 180;
  for (let c = C; c >= 0; c -= 0.002) {
    const lin = oklabToLinear([L, c * Math.cos(hr), c * Math.sin(hr)]);
    if (lin.every((v) => v >= -1e-4 && v <= 1 + 1e-4)) {
      return lin.map((v) => linearToSrgb(Math.min(1, Math.max(0, v)))) as RGB;
    }
  }
  const g = linearToSrgb(Math.min(1, Math.max(0, L ** 3)));
  return [g, g, g];
}

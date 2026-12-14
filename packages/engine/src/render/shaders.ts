import { BUD } from '../animation/bloom';
import { GROW } from '../animation/grow';
import { HEAD_LIFT, THETA_MAX } from '../shapes/rose';

/**
 * Pass 1 — particles. Each particle is projected with a pinhole perspective and
 * adds its weighted color to a floating-point buffer (additive blending), so
 * overlapping petals build up density instead of clipping.
 *
 *   p      = R · position                       rotate (yaw about the vertical axis, then camera pitch)
 *   persp  = d / (d − p.z)                      camera at distance d on +z, looking at the pivot
 *   screen = pivot + (p.x, −p.y) · persp · unitPx
 */
const f = (v: number) => v.toFixed(6);

export const PARTICLE_VS = /* glsl */ `#version 300 es
precision highp float;
in vec3 aPos;
in vec3 aNrm;
in float aTone;
in float aMaterial;
in float aOcclusion;
in vec3 aSurf;              // rose head particles: (x, θ, grain offset); x < 0 elsewhere
in vec4 aGrow;              // growing plants: (time, anchor); time < 0: always in place

uniform mat3 uRot;
uniform float uDist;
uniform float uUnitPx;
uniform vec2 uPivot;        // CSS px, in region space
uniform vec2 uRegionSize;   // CSS px
uniform float uPointPx;     // device px at the pivot depth
uniform float uDepthRange;  // model units; maps p.z to 0..1 for depth cues
uniform vec3 uLight;
uniform vec3 uPetalBase, uPetalRim, uLeafBase, uLeafTip;   // linear RGB
uniform vec3 uOrnament0, uOrnament1, uOrnament2, uOrnament3;   // ornament colors (Material.Ornament), picked by tone
uniform vec3 uPine;                                      // a Christmas tree's needles (Material.Pine)
uniform vec3 uSeed;                                      // a sunflower's disc (Material.Seed)
uniform float uWeightScale;
uniform float uDeform;      // 1: blooming; head particles follow the deformed surface
uniform float uBloom;       // bloom level, 0 = bud … 1 = the generated (static) rose
uniform float uTheta0;      // outermost petal's θ
uniform float uGrow;        // growth clock, 0 … 1 + FADE; < 0: fully grown (see animation/grow.ts)

out vec4 vColor;
out float vPointPx;

// Rose head at bloom level uBloom; the same equations as bloomHeadPoint() in animation/bloom.ts.
const float PI = 3.14159265;
const float TAU = 6.28318531;
vec3 headPoint(float x, float t) {
  float rank = clamp((${f(THETA_MAX)} - t) / (${f(THETA_MAX)} - uTheta0), 0.0, 1.0);
  float c = 1.0 - smoothstep(0.0, 1.0, (uBloom - ${f(BUD.STAGGER)} * (1.0 - rank)) / ${f(1 - BUD.STAGGER)});
  float lean = (1.0 - c * ${f(1 - BUD.LEAN)}) * (1.0 - c * ${f(BUD.CLOSE)} * pow(x, ${f(BUD.TIP)}));
  float scale = 1.0 - c * (1.0 - mix(${f(BUD.SCALE_INNER)}, ${f(BUD.SCALE_OUTER)}, rank));
  float phi = 0.5 * PI * exp(-t / (8.0 * PI)) * lean;
  float m = 1.0 - mod(3.6 * t, TAU) / PI;
  float q = 1.25 * m * m - 0.25;
  float X = 1.0 - 0.5 * q * q;
  float k = 1.27689 * x - 1.0;
  float sp = sin(phi), cp = cos(phi);
  float y = 1.95653 * x * x * k * k * sp;
  float r = X * (x * sp + y * cp);
  float h = X * (x * cp - y * sp);
  r *= 1.0 - c * ${f(BUD.TAPER)} * smoothstep(${f(BUD.TAPER_FROM)}, 1.0, h);
  return vec3(r * sin(t), h, r * cos(t)) * scale + vec3(0.0, ${f(HEAD_LIFT)}, 0.0);
}

void main() {
  vec3 pos = aPos;
  vec3 nrm = aNrm;
  float budWeight = 1.0;
  if (uDeform > 0.5 && aSurf.x >= 0.0) {
    // Normal from finite differences, stepping toward the inside of the petal so a step never
    // crosses onto the neighbouring petal.
    float x = aSurf.x, t = aSurf.y;
    float hx = x > 0.5 ? -1e-3 : 1e-3;
    float ht = fract(3.6 * t / TAU) > 0.5 ? -2e-3 : 2e-3;
    vec3 P = headPoint(x, t);
    vec3 nn = cross((headPoint(x + hx, t) - P) / hx, (headPoint(x, t + ht) - P) / ht);
    float len = length(nn);
    if (len > 1e-6) nrm = nn / len;
    pos = P + nrm * aSurf.z;
    float rank = clamp((${f(THETA_MAX)} - t) / (${f(THETA_MAX)} - uTheta0), 0.0, 1.0);
    float open = smoothstep(0.0, 1.0, (uBloom - ${f(BUD.STAGGER)} * (1.0 - rank)) / ${f(1 - BUD.STAGGER)});
    budWeight = mix(${f(BUD.WEIGHT)}, 1.0, open);
  }
  if (uGrow >= 0.0 && aGrow.x >= 0.0) {
    // rise from the anchor into place, glinting on arrival
    float e = smoothstep(0.0, 1.0, (uGrow - aGrow.x) / ${f(GROW.FADE)});
    pos = mix(aGrow.yzw, pos, e);
    budWeight *= e + ${f(GROW.GLINT)} * 4.0 * e * (1.0 - e);
  }
  vec3 p = uRot * pos;
  vec3 n = uRot * nrm;
  float persp = uDist / (uDist - p.z);
  vec2 screen = uPivot + vec2(p.x, -p.y) * persp * uUnitPx;
  vec2 clip = screen / uRegionSize * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);

  // Particles nearer the camera are slightly larger. GPUs draw at least one pixel,
  // so a "smaller than a pixel" particle instead contributes proportionally less.
  float size = uPointPx * persp;
  float coverage = size < 1.0 ? size * size : 1.0;
  gl_PointSize = max(size, 1.0);
  vPointPx = gl_PointSize;

  // Soft two-sided lighting: a particle has no back face, so use |n·l|, lifted so nothing goes black.
  float diffuse = abs(dot(n, uLight));
  float light = 0.38 + 0.62 * diffuse;
  // Depth cue: far particles fade a little, which separates overlapping petals.
  float depth = clamp(0.5 + p.z / uDepthRange, 0.0, 1.0);
  float fog = mix(0.42, 1.0, depth);

  vec3 color = aMaterial < 0.5 ? mix(uPetalBase, uPetalRim, aTone) : mix(uLeafBase, uLeafTip, aTone);
  if (aMaterial > 3.5) color = uSeed * (0.55 + 0.45 * aTone);                    // seeds: darker between and around them
  else if (aMaterial > 2.5) color = uPine * (0.42 + 0.58 * aTone);                    // pine: darker deeper in
  else if (aMaterial > 1.5) color = aTone < 0.17 ? uOrnament0 : aTone < 0.5 ? uOrnament1 : aTone < 0.83 ? uOrnament2 : uOrnament3;   // ornaments
  float w = light * fog * aOcclusion * coverage * uWeightScale * budWeight;
  vColor = vec4(color * w, w);
}`;

export const PARTICLE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec4 vColor;
in float vPointPx;
out vec4 outColor;
void main() {
  // Grain-sized points (about one pixel) are drawn whole. Larger points, such as sprinkles,
  // become small round dots with a one-pixel antialiased edge; no glow, so their weight stays even.
  float k = 1.0;
  if (vPointPx > 2.0) {
    float r = length(gl_PointCoord - 0.5) * vPointPx;     // distance from the centre, in pixels
    k = clamp(0.5 * vPointPx - r + 0.5, 0.0, 1.0);
    if (k <= 0.0) discard;
  }
  outColor = vColor * k;
}`;

/**
 * Pass 2 — resolve to the visible canvas. Density becomes coverage through a soft
 * exposure curve, a = opacity · (1 − e^(−k·density)), which never exceeds `opacity`,
 * so dense petal cores stay soft instead of glowing. Output is premultiplied and fully
 * transparent wherever there are no particles. An optional mask lowers opacity
 * smoothly behind text.
 */
export const QUAD_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const RESOLVE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uAccum;
uniform sampler2D uMask;
uniform float uOpacity;
uniform float uExposure;
uniform float uMaskStrength;
uniform vec4 uMaskRect;     // region origin and size, as fractions of the mask (stage) area
out vec4 outColor;

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec4 acc = texture(uAccum, vUv);
  if (acc.a < 1e-5) { outColor = vec4(0.0); return; }
  vec3 color = toSrgb(clamp(acc.rgb / acc.a, 0.0, 1.0));
  float a = uOpacity * (1.0 - exp(-uExposure * acc.a));
  if (uMaskStrength > 0.0) {
    vec2 m = uMaskRect.xy + vec2(vUv.x, 1.0 - vUv.y) * uMaskRect.zw;
    a *= 1.0 - uMaskStrength * texture(uMask, m).r;
  }
  outColor = vec4(color * a, a);
}`;

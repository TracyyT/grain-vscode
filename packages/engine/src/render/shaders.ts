/**
 * Pass 1 — particles. Each particle is projected with a pinhole perspective and
 * adds its weighted color to a floating-point buffer (additive blending), so
 * overlapping petals build up density instead of clipping.
 *
 *   p      = R · position                       rotate (yaw about the vertical axis, then camera pitch)
 *   persp  = d / (d − p.z)                      camera at distance d on +z, looking at the pivot
 *   screen = pivot + (p.x, −p.y) · persp · unitPx
 */
export const PARTICLE_VS = /* glsl */ `#version 300 es
precision highp float;
in vec3 aPos;
in vec3 aNrm;
in float aTone;
in float aMaterial;
in float aOcclusion;

uniform mat3 uRot;
uniform float uDist;
uniform float uUnitPx;
uniform vec2 uPivot;        // CSS px, in region space
uniform vec2 uRegionSize;   // CSS px
uniform float uPointPx;     // device px at the pivot depth
uniform float uDepthRange;  // model units; maps p.z to 0..1 for depth cues
uniform vec3 uLight;
uniform vec3 uPetalBase, uPetalRim, uLeafBase, uLeafTip;   // linear RGB
uniform float uWeightScale;

out vec4 vColor;

void main() {
  vec3 p = uRot * aPos;
  vec3 n = uRot * aNrm;
  float persp = uDist / (uDist - p.z);
  vec2 screen = uPivot + vec2(p.x, -p.y) * persp * uUnitPx;
  vec2 clip = screen / uRegionSize * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);

  // Particles nearer the camera are slightly larger. GPUs draw at least one pixel,
  // so a "smaller than a pixel" particle instead contributes proportionally less.
  float size = uPointPx * persp;
  float coverage = size < 1.0 ? size * size : 1.0;
  gl_PointSize = max(size, 1.0);

  // Soft two-sided lighting: a particle has no back face, so use |n·l|, lifted so nothing goes black.
  float diffuse = abs(dot(n, uLight));
  float light = 0.38 + 0.62 * diffuse;
  // Depth cue: far particles fade a little, which separates overlapping petals.
  float depth = clamp(0.5 + p.z / uDepthRange, 0.0, 1.0);
  float fog = mix(0.42, 1.0, depth);

  vec3 color = aMaterial < 0.5 ? mix(uPetalBase, uPetalRim, aTone) : mix(uLeafBase, uLeafTip, aTone);
  float w = light * fog * aOcclusion * coverage * uWeightScale;
  vColor = vec4(color * w, w);
}`;

export const PARTICLE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 outColor;
void main() { outColor = vColor; }`;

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

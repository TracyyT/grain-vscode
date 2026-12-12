/*
 * Grain: Phase 0 integration spike. Runs inside the VS Code workbench page.
 *
 * What this file does, and nothing else:
 *   - reads (never writes) theme colors from CSS variables and token style rules;
 *   - inserts one transparent <canvas> per code editor, between the editor's own
 *     background (.monaco-editor) and its text layer;
 *   - makes the editor's duplicate background layer (.lines-content) transparent
 *     on those editors only, so the original background shows through unchanged;
 *   - draws a particle rose with WebGL2 into an offscreen canvas and copies each
 *     editor's slice of it into that editor's canvas.
 *
 * No network requests, no eval, no innerHTML, no dependencies.
 * Everything it adds is removed by window.__grain.dispose().
 */
(() => {
  'use strict';

  if (window.__grain) window.__grain.dispose();

  const SCRIPT_URL = document.currentScript && document.currentScript.src;
  const DEFAULTS = {
    particles: 30000,
    seed: 7,
    fps: 30,
    secondsPerTurn: 90,   // slow: one full turn every 90 s
    tilt: 0.42,           // radians; camera looks slightly down into the bloom
    size: 0.36,           // flower height as a fraction of the editor area's smaller side
    centerX: 0.70,        // flower position within the editor area (0..1)
    centerY: 0.52,
    pointSize: 1.0,       // CSS px; <1 device px is clamped by GPUs, so keep ~1
    pauseOnBlur: true,
    pauseOnTypingMs: 0,   // 0 = keep animating while typing
    opacity: 'auto',      // 'auto' = largest opacity that keeps text contrast targets; or a number 0..1
    maxOpacity: 0.55,     // upper bound for 'auto'; readability first
  };

  const PI = Math.PI;
  const TAU = 2 * PI;
  const state = {
    cfg: { ...DEFAULTS },
    disposed: false,
    hosts: new Map(),          // .monaco-editor element -> { canvas, guard, R (its WebGL renderer) }
    raf: 0, timer: 0, lastFrame: 0, rotation: 0, bound: 1.2,
    paused: new Set(),          // reasons: 'blur' | 'hidden' | 'typing' | 'reduced-motion' | 'manual'
    typingTimer: 0,
    visible: true,
    palette: null,
    stats: { frames: 0, frameMsAvg: 0, fps: 0, fpsWindow: [], hosts: 0, particles: 0, genMs: 0, errors: [], configSource: 'defaults' },
    cleanups: [],
  };

  // ---------------------------------------------------------------- math

  /** mulberry32: tiny seeded PRNG so the same seed always yields the same flower. */
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const mod = (a, b) => ((a % b) + b) % b;

  /**
   * Parametric rose surface after Paul Nylander's Mathematica rose.
   * x in [0,1] runs from petal base to petal tip; t in [-2pi, 15pi] winds the petals.
   *   phi(t) = (pi/2) e^(-t / 8pi)                     petal opening: tight bud inside, open outside
   *   X(t)   = 1 - 1/2 (5/4 (1 - mod(3.6t, 2pi)/pi)^2 - 1/4)^2   petal outline; 3.6 petals per turn
   *   y(x,t) = 1.95653 x^2 (1.27689x - 1)^2 sin(phi)    curl of the petal edge
   *   r = X (x sin phi + y cos phi),  h = X (x cos phi - y sin phi)
   * Writes [r sin t, h, r cos t] (y up) into out at offset o.
   */
  function rosePoint(x, t, out, o) {
    const phi = (PI / 2) * Math.exp(-t / (8 * PI));
    const m = 1 - mod(3.6 * t, TAU) / PI;
    const q = 1.25 * m * m - 0.25;
    const X = 1 - 0.5 * q * q;
    const k = 1.27689 * x - 1;
    const y = 1.95653 * x * x * k * k * Math.sin(phi);
    const sp = Math.sin(phi), cp = Math.cos(phi);
    const r = X * (x * sp + y * cp);
    const h = X * (x * cp - y * sp);
    out[o] = r * Math.sin(t);
    out[o + 1] = h;
    out[o + 2] = r * Math.cos(t);
  }

  const T0 = -2 * PI, T1 = 15 * PI;
  const petalIndex = (t) => Math.floor((3.6 * t) / TAU);

  /** Surface element |dP/dx x dP/dt| and unit normal, with one-sided differences across petal seams. */
  function areaAndNormal(x, t, nrm, tmp) {
    const dx = 1e-3, dt = 1e-3;
    const x0 = Math.max(0, x - dx), x1 = Math.min(1, x + dx);
    let ta = t - dt, tb = t + dt;
    const p = petalIndex(t);
    if (petalIndex(ta) !== p) ta = t;
    if (petalIndex(tb) !== p) tb = t;
    rosePoint(x0, t, tmp, 0); rosePoint(x1, t, tmp, 3);
    rosePoint(x, ta, tmp, 6); rosePoint(x, tb, tmp, 9);
    const ux = (tmp[3] - tmp[0]) / (x1 - x0), uy = (tmp[4] - tmp[1]) / (x1 - x0), uz = (tmp[5] - tmp[2]) / (x1 - x0);
    const vx = (tmp[9] - tmp[6]) / (tb - ta), vy = (tmp[10] - tmp[7]) / (tb - ta), vz = (tmp[11] - tmp[8]) / (tb - ta);
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1e-9;
    nrm[0] = nx / len; nrm[1] = ny / len; nrm[2] = nz / len;
    return len;
  }

  /**
   * Area-weighted rejection sampling: points land evenly over the petal surface
   * instead of bunching where the parameterisation is compressed.
   * Layout per particle (7 floats): position xyz, normal xyz, x (base->tip).
   */
  function generateRose(count, seed) {
    const t0 = performance.now();
    const rand = rng(seed);
    const tmp = new Float64Array(12), nrm = new Float64Array(3), pos = new Float64Array(3);
    // Estimate the area bound from a pilot sample (98th percentile avoids seam outliers).
    const pilot = new Float64Array(4000);
    for (let i = 0; i < pilot.length; i++) pilot[i] = areaAndNormal(rand(), T0 + rand() * (T1 - T0), nrm, tmp);
    pilot.sort();
    const aMax = pilot[Math.floor(pilot.length * 0.98)];
    const data = new Float32Array(count * 7);
    let n = 0, guard = 0;
    while (n < count && guard++ < count * 60) {
      const x = rand(), t = T0 + rand() * (T1 - T0);
      const a = areaAndNormal(x, t, nrm, tmp);
      if (rand() * aMax > a) continue;
      rosePoint(x, t, pos, 0);
      const o = n * 7;
      data[o] = pos[0]; data[o + 1] = pos[1] - 0.45; data[o + 2] = pos[2]; // centre vertically
      data[o + 3] = nrm[0]; data[o + 4] = nrm[1]; data[o + 5] = nrm[2];
      data[o + 6] = x;
      n++;
    }
    let b = 0;
    for (let i = 0; i < n; i++) { const o = i * 7; b = Math.max(b, Math.hypot(data[o], data[o + 1], data[o + 2])); }
    state.bound = b;
    state.stats.genMs = +(performance.now() - t0).toFixed(1);
    state.stats.particles = n;
    return n === count ? data : data.subarray(0, n * 7);
  }

  // ---------------------------------------------------------------- color & contrast (read-only theme access)

  function parseColor(s) {
    s = (s || '').trim();
    let m = /^#([0-9a-f]{3,8})$/i.exec(s);
    if (m) {
      let h = m[1];
      if (h.length <= 4) h = [...h].map((c) => c + c).join('');
      const v = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
      return [v(0), v(2), v(4), h.length === 8 ? v(6) : 1];
    }
    m = /^rgba?\(([^)]+)\)$/i.exec(s);
    if (m) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
      return [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1];
    }
    return null;
  }
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const contrastL = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const over = (top, a, under) => [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)); // sRGB "over", as the browser composites

  function hsl(h, s, l) {
    const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0), f(8), f(4)];
  }

  /** Text colors that must stay readable: editor foreground, line numbers, and every syntax token color. */
  function readThemeColors() {
    const wb = document.querySelector('.monaco-workbench');
    const v = (n) => parseColor(getComputedStyle(wb).getPropertyValue(n));
    const bg = v('--vscode-editor-background');
    const texts = [];
    const add = (c, name) => { if (c && c[3] > 0.5) texts.push({ c, name }); };
    add(v('--vscode-editor-foreground'), 'editor.foreground');
    add(v('--vscode-editorLineNumber-foreground'), 'lineNumber');
    add(v('--vscode-editorLineNumber-activeForeground'), 'lineNumber.active');
    for (const sheet of document.styleSheets) {
      let rules; try { rules = sheet.cssRules; } catch { continue; }
      for (const r of rules) {
        if (r.selectorText && /^\.mtk\d+$/.test(r.selectorText)) add(parseColor(r.style.color), r.selectorText);
      }
    }
    const sel = v('--vscode-editor-selectionBackground');
    return { bg, texts, sel };
  }

  /**
   * Choose particle colors from the theme, then the largest particle opacity A such that every
   * text color keeps its contrast target against anything the canvas can produce.
   *
   * The canvas output at a pixel is c over bg with alpha a <= A, where c lies channel-wise between
   * the palette's darkest and lightest corners. So every composite lies in a channel-wise box whose
   * luminance spans [L(lo), L(hi)]; contrast with text t is worst at the end nearest L(t), or 1 if
   * the range contains L(t). Targets: 4.5:1 for text that already has it (and at least 80% of its
   * original contrast); text below 4.5:1 in the original theme (e.g. comments) keeps >= 90% of it.
   * Text over selections is checked the same way. Syntax colors themselves are never changed.
   */
  function buildPalette() {
    const { bg, texts, sel } = readThemeColors();
    if (!bg) return null;
    const dark = lum(bg) < 0.25;
    // Dusty rose -> warm ivory. Low saturation; dark themes get lighter pastels, light themes washed-out deeper tones.
    const base = dark ? hsl(345, 0.18, 0.60) : hsl(345, 0.20, 0.52);
    const tip = dark ? hsl(25, 0.22, 0.82) : hsl(20, 0.18, 0.66);
    const cLo = [0, 1, 2].map((i) => Math.min(base[i], tip[i]));
    const cHi = [0, 1, 2].map((i) => Math.max(base[i], tip[i]));

    const grounds = [{ name: 'background', b: bg }];
    if (sel && sel[3] > 0) grounds.push({ name: 'selection', b: over(sel, sel[3], bg), sel });

    function worst(A) {
      // composite box corners under alpha A (channel-wise min / max, including a = 0)
      const lo = [0, 1, 2].map((i) => Math.min(bg[i], cLo[i] * A + bg[i] * (1 - A)));
      const hi = [0, 1, 2].map((i) => Math.max(bg[i], cHi[i] * A + bg[i] * (1 - A)));
      let ok = true, report = [];
      for (const g of grounds) {
        const L0 = lum(g.b);
        const box = g.sel ? [over(g.sel, g.sel[3], lo), over(g.sel, g.sel[3], hi)] : [lo, hi];
        const Llo = lum(box[0]), Lhi = lum(box[1]);
        for (const t of texts) {
          const Lt = lum(t.c);
          const orig = contrastL(Lt, L0);
          const target = orig >= 4.5 ? Math.max(4.5, orig * 0.8) : orig * 0.9;
          const min = Lt >= Llo && Lt <= Lhi ? 1 : Math.min(contrastL(Lt, Llo), contrastL(Lt, Lhi));
          if (min < target - 1e-6) ok = false;
          report.push({ ground: g.name, text: t.name, original: +orig.toFixed(2), worst: +min.toFixed(2), target: +target.toFixed(2) });
        }
      }
      return { ok, report };
    }

    let A;
    if (typeof state.cfg.opacity === 'number') {
      A = Math.max(0, Math.min(1, state.cfg.opacity));
    } else {
      let lo = 0, hi = state.cfg.maxOpacity;
      if (worst(hi).ok) lo = hi;
      else for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (worst(mid).ok) lo = mid; else hi = mid; }
      A = lo;
    }
    const check = worst(A);
    const tight = check.report.slice().sort((a, b) => (a.worst - a.target) - (b.worst - b.target)).slice(0, 5);
    return { dark, bg, base, tip, alphaMax: A, contrastOk: check.ok, tightest: tight, textColors: texts.length };
  }

  // ---------------------------------------------------------------- WebGL2

  const VS_POINTS = `#version 300 es
  in vec3 aPos; in vec3 aNrm; in float aU;
  uniform mat3 uRot; uniform vec2 uCenter; uniform vec2 uScale; uniform float uDist;
  uniform float uPointSize; uniform vec3 uBase; uniform vec3 uTip; uniform vec3 uLight;
  out vec4 vColor;
  void main() {
    vec3 p = uRot * aPos;
    vec3 n = uRot * aNrm;
    float z = uDist - p.z;                    // camera on +z looking toward -z
    float persp = uDist / z;                  // pinhole perspective
    gl_Position = vec4(uCenter + p.xy * persp * uScale, 0.0, 1.0);
    gl_PointSize = uPointSize * persp;
    float diffuse = abs(dot(n, uLight));      // two-sided Lambert: points have no back face
    float depth = clamp(0.5 + p.z * 0.6, 0.0, 1.0);
    float w = (0.30 + 0.70 * diffuse) * mix(0.45, 1.0, depth);
    vec3 c = mix(uBase, uTip, smoothstep(0.15, 1.0, aU));
    vColor = vec4(c * w, w);                  // weighted linear color, accumulated additively
  }`;
  const FS_POINTS = `#version 300 es
  precision highp float; in vec4 vColor; out vec4 o; void main() { o = vColor; }`;
  const VS_QUAD = `#version 300 es
  out vec2 vUv; void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
  const FS_RESOLVE = `#version 300 es
  precision highp float; in vec2 vUv; uniform sampler2D uAcc; uniform float uAlphaMax; uniform float uK; out vec4 o;
  vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  void main() {
    vec4 acc = texture(uAcc, vUv);
    if (acc.a < 1e-5) { o = vec4(0.0); return; }   // fully transparent where there are no particles
    vec3 c = toSrgb(clamp(acc.rgb / acc.a, 0.0, 1.0));
    float a = uAlphaMax * (1.0 - exp(-uK * acc.a));  // soft exposure; never exceeds uAlphaMax
    o = vec4(c * a, a);                              // premultiplied
  }`;

  function createGL(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL2 unavailable');
    const floatTargets = !!gl.getExtension('EXT_color_buffer_float');
    const compile = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = (vs, fs) => {
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
      return { p, u };
    };
    const points = program(VS_POINTS, FS_POINTS);
    const resolve = program(VS_QUAD, FS_RESOLVE);
    const vao = gl.createVertexArray(), vbo = gl.createBuffer();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const attr = (name, size, offset) => { const l = gl.getAttribLocation(points.p, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, 28, offset); };
    attr('aPos', 3, 0); attr('aNrm', 3, 12); attr('aU', 1, 24);
    gl.bindVertexArray(null);
    const quadVao = gl.createVertexArray();
    const tex = gl.createTexture(), fbo = gl.createFramebuffer();
    return { canvas, gl, floatTargets, points, resolve, vao, vbo, quadVao, tex, fbo, count: 0, w: 0, h: 0 };
  }

  function uploadParticles(R, data) {
    const { gl } = R;
    gl.bindBuffer(gl.ARRAY_BUFFER, R.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    R.count = data.length / 7;
  }

  function resizeGL(R, w, h) {
    if (R.w === w && R.h === h) return;
    const { gl } = R;
    R.canvas.width = R.w = w; R.canvas.height = R.h = h;
    gl.bindTexture(gl.TEXTURE_2D, R.tex);
    if (R.floatTargets) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, R.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function rotationMatrix(yaw, tilt) {
    // R = Rx(tilt) * Ry(yaw), column-major for WebGL
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(tilt), sx = Math.sin(tilt);
    return new Float32Array([
      cy, sx * sy, -cx * sy,
      0, cx, sx,
      sy, -sx * cy, cx * cy,
    ]);
  }
  const ROT = new Float32Array(9);

  /**
   * Screen-space box that can contain the flower at any rotation: the sampled points lie within a sphere
   * of radius state.bound, and perspective enlarges by at most dist / (dist - bound).
   * Drawing only this box (instead of the whole editor area) keeps per-frame GPU and compositing work small.
   */
  const DIST = 4.0;
  function flowerBox(area) {
    const cfg = state.cfg;
    const unitPx = (Math.min(area.w, area.h) * cfg.size) / 2;            // CSS px per model unit
    const half = state.bound * (DIST / (DIST - state.bound)) * unitPx + 3;
    const cx = cfg.centerX * area.w, cy = cfg.centerY * area.h;
    const x0 = Math.max(0, Math.floor(cx - half)), y0 = Math.max(0, Math.floor(cy - half));
    const x1 = Math.min(area.w, Math.ceil(cx + half)), y1 = Math.min(area.h, Math.ceil(cy + half));
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0), cx, cy, unitPx };
  }

  /** Draw the part of the flower that falls inside region (CSS px, editor-part coordinates) into R's canvas. */
  function drawGL(R, box, region, dpr) {
    const { gl, points, resolve } = R;
    const cfg = state.cfg, pal = state.palette;
    // pass 1: accumulate weighted particle color into the offscreen target
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.fbo);
    gl.viewport(0, 0, R.w, R.h);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(points.p);
    ROT.set(rotationMatrix(state.rotation, cfg.tilt));
    gl.uniformMatrix3fv(points.u.uRot, false, ROT);
    // map model units to this box's clip space
    gl.uniform2f(points.u.uCenter, ((box.cx - region.x) / region.w) * 2 - 1, 1 - ((box.cy - region.y) / region.h) * 2);
    gl.uniform2f(points.u.uScale, (2 * box.unitPx) / region.w, (2 * box.unitPx) / region.h);
    gl.uniform1f(points.u.uDist, DIST);
    gl.uniform1f(points.u.uPointSize, cfg.pointSize * dpr);
    gl.uniform3fv(points.u.uBase, pal.base.map(lin));
    gl.uniform3fv(points.u.uTip, pal.tip.map(lin));
    const l = [-0.4, 0.7, 0.6], ll = Math.hypot(...l);
    gl.uniform3f(points.u.uLight, l[0] / ll, l[1] / ll, l[2] / ll);
    gl.bindVertexArray(R.vao);
    gl.drawArrays(gl.POINTS, 0, R.count);
    gl.bindVertexArray(null);
    // pass 2: resolve to a premultiplied, transparent-by-default image
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(resolve.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, R.tex);
    gl.uniform1i(resolve.u.uAcc, 0);
    gl.uniform1f(resolve.u.uAlphaMax, pal.alphaMax);
    gl.uniform1f(resolve.u.uK, 1.1);
    gl.bindVertexArray(R.quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  // ---------------------------------------------------------------- DOM integration

  const STYLE_ID = 'grain-style';
  // Monaco rewrites className on its own elements (e.g. on focus), so Grain never adds classes to them.
  // Everything is keyed on Grain's own canvas, which Monaco does not touch. Canvas styles are inline.
  const MAX_CANVAS_PX = 4096;

  function installStyle() {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    // Only the duplicate background of editors that contain a Grain canvas becomes transparent;
    // .monaco-editor itself keeps painting the theme background underneath.
    style.textContent =
      '.monaco-editor > .overflow-guard:has(> .grain-canvas) > .editor-scrollable > .lines-content.monaco-editor-background { background-color: transparent !important; }';
    document.head.appendChild(style);
    state.cleanups.push(() => style.remove());
  }

  function isEligibleEditor(ed) {
    return ed.closest('.part.editor') && !ed.closest('.zone-widget, .peekview-widget, .interactive-session, .notebookOverlay')
      && ed.querySelector(':scope > .overflow-guard > .editor-scrollable > .lines-content');
  }

  function placeCanvas(c, x, y, w, h) {
    const st = c.style;
    st.position = 'absolute'; st.pointerEvents = 'none';
    st.left = `${x}px`; st.top = `${y}px`; st.width = `${w}px`; st.height = `${h}px`;
    st.display = w > 0 && h > 0 ? 'block' : 'none';
  }

  function releaseHost(h) {
    h.canvas.remove();
    const ext = h.R.gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }

  function syncHosts() {
    const part = document.querySelector('.monaco-workbench .part.editor');
    const found = new Set(part ? [...part.querySelectorAll('.monaco-editor')].filter(isEligibleEditor) : []);
    let added = false;
    for (const [ed, h] of state.hosts) {
      if (!found.has(ed) || !ed.isConnected || !h.canvas.isConnected) { releaseHost(h); state.hosts.delete(ed); added = true; }
    }
    for (const ed of found) {
      if (state.hosts.has(ed)) continue;
      added = true;
      const guard = ed.querySelector(':scope > .overflow-guard');
      const canvas = document.createElement('canvas');
      canvas.className = 'grain-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.width = canvas.height = 1;
      placeCanvas(canvas, 0, 0, 0, 0);
      const R = createGL(canvas);
      if (particles) uploadParticles(R, particles);
      guard.insertBefore(canvas, guard.firstChild);   // first child: above .monaco-editor's background, below the text layer
      state.hosts.set(ed, { canvas, guard, R });
    }
    const changed = added;
    state.stats.hosts = state.hosts.size;
    return changed;
  }

  // ---------------------------------------------------------------- loop

  let particles = null;

  function frame(now) {
    state.raf = 0;
    if (state.disposed || state.paused.size) return;
    const dtSec = state.lastFrame ? Math.min(0.25, (now - state.lastFrame) / 1000) : 0;
    state.lastFrame = now;
    state.rotation = (state.rotation + (dtSec * TAU) / state.cfg.secondsPerTurn) % TAU;
    render();
    const s = state.stats, w = s.fpsWindow;
    w.push(now); while (w.length && now - w[0] > 1000) w.shift();
    s.fps = w.length;
    schedule();
  }

  function render() {
    const t0 = performance.now();
    const part = document.querySelector('.monaco-workbench .part.editor');
    if (!part || !particles || !state.palette || state.hosts.size === 0) return;
    const pr = part.getBoundingClientRect();
    const area = { w: Math.max(1, pr.width), h: Math.max(1, pr.height) };
    const box = flowerBox(area);
    if (box.w === 0 || box.h === 0) return;
    const dbg = state.cfg.debug || '';          // Phase 0 cost experiment only
    let visibleHosts = 0, dprUsed = 0;
    for (const [, h] of state.hosts) {
      // Geometry comes from the editor's own box and the flower box, never from the canvas itself.
      const g = h.guard.getBoundingClientRect();
      if (g.width === 0 || g.height === 0) { placeCanvas(h.canvas, 0, 0, 0, 0); continue; }   // editor kept hidden by VS Code
      visibleHosts++;
      const gx = g.left - pr.left, gy = g.top - pr.top;
      // intersection of the flower box with this editor, in part coordinates
      const ix0 = Math.max(box.x, gx), iy0 = Math.max(box.y, gy);
      const ix1 = Math.min(box.x + box.w, gx + g.width), iy1 = Math.min(box.y + box.h, gy + g.height);
      const iw = Math.max(0, ix1 - ix0), ih = Math.max(0, iy1 - iy0);
      placeCanvas(h.canvas, ix0 - gx, iy0 - gy, iw, ih);
      if (iw === 0 || ih === 0) continue;
      // capped so no canvas exceeds MAX_CANVAS_PX
      const dpr = Math.min(window.devicePixelRatio || 1, 2, MAX_CANVAS_PX / iw, MAX_CANVAS_PX / ih);
      dprUsed = dpr;
      resizeGL(h.R, Math.round(iw * dpr), Math.round(ih * dpr));
      if (dbg === 'loopOnly') continue;
      if (!state.visible) { const gl = h.R.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); continue; }
      drawGL(h.R, box, { x: ix0, y: iy0, w: iw, h: ih }, dpr);
    }
    const s = state.stats;
    s.visibleHosts = visibleHosts;
    s.box = { w: Math.round(box.w), h: Math.round(box.h), dpr: dprUsed };
    s.frames++;
    const ms = performance.now() - t0;
    s.frameMsAvg = s.frameMsAvg ? s.frameMsAvg * 0.95 + ms * 0.05 : ms;
  }

  /**
   * Wait with a timer until the next frame is due, then ask for one animation frame.
   * (Requesting animation frames continuously and skipping most of them wakes the renderer at the
   * display refresh rate, 120 Hz on ProMotion, which measured as ~12% CPU on its own.)
   */
  function schedule() {
    if (state.disposed || state.raf || state.timer || state.paused.size) return;
    // Deadline pacing: the next frame is due one interval after the previous one was due.
    const interval = 1000 / state.cfg.fps, now = performance.now();
    state.due = state.due && now - state.due < interval ? state.due + interval : now;
    const wait = Math.max(0, state.due - now - 4);   // rAF then lands on the next display refresh
    state.timer = setTimeout(() => {
      state.timer = 0;
      if (!state.disposed && !state.paused.size) state.raf = requestAnimationFrame(frame);
    }, wait);
  }

  function setPaused(reason, on) {
    const before = state.paused.size;
    if (on) state.paused.add(reason); else state.paused.delete(reason);
    if (state.paused.size) {
      if (state.raf) cancelAnimationFrame(state.raf);
      clearTimeout(state.timer);
      state.raf = 0; state.timer = 0; state.lastFrame = 0; state.due = 0;
    } else if (before) schedule();
  }

  function reducedMotion() {
    const wb = document.querySelector('.monaco-workbench');
    return (wb && wb.classList.contains('monaco-reduce-motion')) || matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function refreshPalette() {
    state.palette = buildPalette();
    state.stats.palette = state.palette && { dark: state.palette.dark, alphaMax: +state.palette.alphaMax.toFixed(3), contrastOk: state.palette.contrastOk, tightest: state.palette.tightest };
    render();
  }

  function debounce(fn, ms) { let t = 0; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

  function on(target, type, fn, opts) { target.addEventListener(type, fn, opts); state.cleanups.push(() => target.removeEventListener(type, fn, opts)); }

  async function loadConfig() {
    if (!SCRIPT_URL) return;
    try {
      const res = await fetch(new URL('grain-config.json', SCRIPT_URL));
      if (res.ok) { Object.assign(state.cfg, await res.json()); state.stats.configSource = 'grain-config.json'; }
    } catch (e) { state.stats.configSource = `defaults (${e && e.message})`; }
  }

  async function start() {
    await loadConfig();
    // wait for the editor part to exist
    for (let i = 0; i < 300 && !document.querySelector('.monaco-workbench .part.editor'); i++) await new Promise((r) => setTimeout(r, 100));
    if (state.disposed) return;
    installStyle();
    particles = generateRose(state.cfg.particles, state.cfg.seed);
    syncHosts();
    refreshPalette();

    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const motion = () => { setPaused('reduced-motion', reducedMotion()); render(); };
    const part = document.querySelector('.monaco-workbench .part.editor');
    // Typing mutates the DOM constantly; only redraw here when the set of editors changed.
    const syncSoon = debounce(() => { try { if (syncHosts()) render(); } catch (e) { fail(e); } }, 100);
    const mo = new MutationObserver(syncSoon);
    mo.observe(part, { childList: true, subtree: true });
    state.cleanups.push(() => mo.disconnect());
    const ro = new ResizeObserver(() => render());
    ro.observe(part);
    state.cleanups.push(() => ro.disconnect());

    // Theme changes: VS Code swaps the workbench theme class and rewrites style elements in <head>.
    const themeSoon = debounce(() => { refreshPalette(); motion(); }, 150);
    const tmo = new MutationObserver(themeSoon);
    tmo.observe(document.head, { childList: true, subtree: true, characterData: true });
    tmo.observe(document.querySelector('.monaco-workbench'), { attributes: true, attributeFilter: ['class'] });
    state.cleanups.push(() => tmo.disconnect());

    on(window, 'blur', () => state.cfg.pauseOnBlur && setPaused('blur', true));
    on(window, 'focus', () => setPaused('blur', false));
    on(document, 'visibilitychange', () => setPaused('hidden', document.hidden));
    on(window, 'keydown', () => {
      if (!state.cfg.pauseOnTypingMs) return;
      setPaused('typing', true);
      clearTimeout(state.typingTimer);
      state.typingTimer = setTimeout(() => setPaused('typing', false), state.cfg.pauseOnTypingMs);
    }, { capture: true, passive: true });
    on(mq, 'change', motion);
    motion();
    // Backup for focus/visibility events: a 1 Hz check (negligible cost, also runs while paused).
    const poll = setInterval(() => {
      setPaused('blur', state.cfg.pauseOnBlur && !document.hasFocus());
      setPaused('hidden', document.visibilityState === 'hidden');
    }, 1000);
    state.cleanups.push(() => clearInterval(poll));
    if (!document.hasFocus() && state.cfg.pauseOnBlur) setPaused('blur', true);
    if (document.hidden) setPaused('hidden', true);
    schedule();
  }

  function dispose() {
    state.disposed = true;
    if (state.raf) cancelAnimationFrame(state.raf);
    clearTimeout(state.timer);
    clearTimeout(state.typingTimer);
    for (const fn of state.cleanups.splice(0)) { try { fn(); } catch { /* ignore */ } }
    for (const [, h] of state.hosts) releaseHost(h);
    state.hosts.clear();
    particles = null;
    if (window.__grain === api) delete window.__grain;
  }

  // Diagnostics handle used by the Phase 0 test harness.
  const api = {
    version: 'phase0',
    get stats() { return state.stats; },
    get config() { return { ...state.cfg }; },
    paused: () => [...state.paused],
    setVisible(v) { state.visible = !!v; render(); },
    pause(on) { setPaused('manual', !!on); },
    configure(patch) {
      const regen = ('particles' in patch && patch.particles !== state.cfg.particles) || ('seed' in patch && patch.seed !== state.cfg.seed);
      Object.assign(state.cfg, patch);
      if (regen && particles) { particles = generateRose(state.cfg.particles, state.cfg.seed); for (const [, h] of state.hosts) uploadParticles(h.R, particles); }
      refreshPalette();
    },
    dispose,
  };
  window.__grain = api;

  // Any failure removes Grain entirely and leaves the editor as VS Code drew it.
  function fail(e) {
    state.stats.errors.push(String(e && e.stack || e));
    console.error('[grain] disabled:', e);
    dispose();
    window.__grainError = String(e && e.message || e);
  }
  start().catch(fail);
})();

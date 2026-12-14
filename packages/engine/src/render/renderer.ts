import { STRIDE, type PointCloud } from '../geometry/pointcloud';
import { toLinear, type RGB } from '../math/color';
import type { Mat3 } from '../math/mat3';
import { PARTICLE_FS, PARTICLE_VS, QUAD_VS, RESOLVE_FS } from './shaders';

export interface Rect { x: number; y: number; w: number; h: number }

export interface FrameParams {
  rotation: Mat3;
  /** Camera distance from the pivot, in model units (smaller = stronger perspective). */
  distance: number;
  /** CSS px per model unit at the pivot's depth. */
  unitPx: number;
  /** Pivot (flower axis) position in stage CSS px. */
  pivot: [number, number];
  /** The part of the stage this canvas shows, in stage CSS px. */
  region: Rect;
  /** Device pixels per CSS px for this canvas. */
  dpr: number;
  /** Particle size in CSS px. */
  pointSize: number;
  depthRange: number;
  light: [number, number, number];
  colors: { petalBase: RGB; petalRim: RGB; leafBase: RGB; leafTip: RGB; ornaments?: [RGB, RGB, RGB, RGB]; pine?: RGB; seed?: RGB };
  opacity: number;
  exposure: number;
  /** 0 disables masking. */
  maskStrength: number;
  /** Stage size, for mapping the region into the mask. */
  stage: { w: number; h: number };
  /**
   * Falling sprinkles (see setSprinkles), drawn with `rotation` = camera pitch only, since
   * their positions already include the flower's turn. `sizeScale` multiplies pointSize.
   */
  sprinkles?: { rotation: Mat3; sizeScale: number };
  /**
   * Blooming: the rose head is re-shaped on the GPU for this bloom level (0 = bud … 1 = the
   * generated rose). Omit to draw the generated shape as is.
   */
  bloom?: number;
  /** Growing: the growth clock (see animation/grow.ts). Omit to draw the plant fully grown. */
  grow?: number;
}

export interface MaskImage { data: Uint8Array; cols: number; rows: number; version: number }

type Program = { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> };

/**
 * Draws a point cloud into one canvas with WebGL2. One renderer per canvas;
 * several renderers can share a PointCloud and draw different regions of the same scene.
 */
export class ParticleRenderer {
  readonly gl: WebGL2RenderingContext;
  private particles!: Program;
  private resolve!: Program;
  private vao!: WebGLVertexArrayObject;
  private vbo!: WebGLBuffer;
  private surfaceVbo!: WebGLBuffer;
  private hasSurface = false;
  private growVbo!: WebGLBuffer;
  private sprinkleVao!: WebGLVertexArrayObject;
  private sprinkleVbo!: WebGLBuffer;
  private sprinkleCount = 0;
  private quad!: WebGLVertexArrayObject;
  private accum!: WebGLTexture;
  private fbo!: WebGLFramebuffer;
  private maskTex!: WebGLTexture;
  private maskVersion = -1;
  private floatTargets = false;
  private count = 0;
  private width = 0;
  private height = 0;
  private cloud: PointCloud | null = null;
  lost = false;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: 'low-power',
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    if ('addEventListener' in canvas) {
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; }, false);
      canvas.addEventListener('webglcontextrestored', () => { this.init(); if (this.cloud) this.setCloud(this.cloud); this.lost = false; }, false);
    }
    this.init();
  }

  private init(): void {
    const gl = this.gl;
    this.floatTargets = !!gl.getExtension('EXT_color_buffer_float');
    this.particles = this.program(PARTICLE_VS, PARTICLE_FS);
    this.resolve = this.program(QUAD_VS, RESOLVE_FS);
    const layout = (vao: WebGLVertexArrayObject, vbo: WebGLBuffer) => {
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const attr = (name: string, size: number, offset: number) => {
        const loc = gl.getAttribLocation(this.particles.program, name);
        if (loc < 0) return;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
      };
      attr('aPos', 3, 0); attr('aNrm', 3, 3); attr('aTone', 1, 6); attr('aMaterial', 1, 7); attr('aOcclusion', 1, 8);
      gl.bindVertexArray(null);
    };
    this.vao = gl.createVertexArray()!;
    this.vbo = gl.createBuffer()!;
    layout(this.vao, this.vbo);
    // surface coordinates live in their own buffer; only the flower's VAO reads them
    this.surfaceVbo = gl.createBuffer()!;
    const surf = gl.getAttribLocation(this.particles.program, 'aSurf');
    if (surf >= 0) {
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.surfaceVbo);
      gl.bufferData(gl.ARRAY_BUFFER, 12, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(surf);
      gl.vertexAttribPointer(surf, 3, gl.FLOAT, false, 12, 0);
      gl.bindVertexArray(null);
      // VAOs without the attribute (sprinkles) read this constant: "not on the head surface"
      gl.vertexAttrib3f(surf, -1, 0, 0);
    }
    this.hasSurface = false;
    // growth (time, anchor) likewise; constant "always in place" for VAOs without it
    this.growVbo = gl.createBuffer()!;
    const grow = gl.getAttribLocation(this.particles.program, 'aGrow');
    if (grow >= 0) {
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.growVbo);
      gl.bufferData(gl.ARRAY_BUFFER, 16, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(grow);
      gl.vertexAttribPointer(grow, 4, gl.FLOAT, false, 16, 0);
      gl.bindVertexArray(null);
      gl.vertexAttrib4f(grow, -1, 0, 0, 0);
    }
    this.sprinkleVao = gl.createVertexArray()!;
    this.sprinkleVbo = gl.createBuffer()!;
    layout(this.sprinkleVao, this.sprinkleVbo);
    this.sprinkleCount = 0;
    this.quad = gl.createVertexArray()!;
    this.accum = gl.createTexture()!;
    this.fbo = gl.createFramebuffer()!;
    this.maskTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
    this.texParams(gl.LINEAR);
    this.width = this.height = 0;
    this.maskVersion = -1;
  }

  private texParams(filter: number): void {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private program(vsSrc: string, fsSrc: string): Program {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader compile failed');
      return s;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program link failed');
    const uniforms: Program['uniforms'] = {};
    const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(program, i)!.name;
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }

  setCloud(cloud: PointCloud): void {
    this.cloud = cloud;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.data.subarray(0, cloud.count * STRIDE), gl.STATIC_DRAW);
    this.count = cloud.count;
    // uploaded once; blooming then only changes uniforms
    this.hasSurface = !!cloud.surface && cloud.theta0 !== undefined;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.surfaceVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.hasSurface ? cloud.surface!.subarray(0, cloud.count * 3) : new Float32Array(cloud.count * 3).fill(-1), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.growVbo);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.grow ? cloud.grow.subarray(0, cloud.count * 4) : new Float32Array(cloud.count * 4).fill(-1), gl.STATIC_DRAW);
  }

  /** Uploads this frame's sprinkles (point-cloud layout, `count` particles). */
  setSprinkles(data: Float32Array, count: number): void {
    const gl = this.gl;
    this.sprinkleCount = count;
    if (!count) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sprinkleVbo);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * STRIDE), gl.STREAM_DRAW);
  }

  setMask(mask: MaskImage): void {
    if (mask.version === this.maskVersion) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mask.cols, mask.rows, 0, gl.RED, gl.UNSIGNED_BYTE, mask.data);
    this.maskVersion = mask.version;
  }

  /** Resizes the drawing buffer (device px). */
  resize(width: number, height: number): void {
    width = Math.max(1, Math.round(width)); height = Math.max(1, Math.round(height));
    if (width === this.width && height === this.height) return;
    const gl = this.gl;
    this.canvas.width = this.width = width;
    this.canvas.height = this.height = height;
    gl.bindTexture(gl.TEXTURE_2D, this.accum);
    if (this.floatTargets) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.texParams(gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.accum, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Clears to fully transparent (used when hidden). */
  clear(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  draw(f: FrameParams): void {
    if (this.lost || !this.count) return;
    const gl = this.gl;
    const u = this.particles.uniforms;
    // without float targets, accumulation clamps at 1: scale weights down and exposure up
    const weightScale = this.floatTargets ? 1 : 0.2;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.particles.program);
    gl.uniformMatrix3fv(u.uRot, false, f.rotation);
    gl.uniform1f(u.uDist, f.distance);
    gl.uniform1f(u.uUnitPx, f.unitPx);
    gl.uniform2f(u.uPivot, f.pivot[0] - f.region.x, f.pivot[1] - f.region.y);
    gl.uniform2f(u.uRegionSize, f.region.w, f.region.h);
    gl.uniform1f(u.uPointPx, f.pointSize * f.dpr);
    gl.uniform1f(u.uDepthRange, f.depthRange);
    gl.uniform3fv(u.uLight, f.light);
    gl.uniform3fv(u.uPetalBase, toLinear(f.colors.petalBase));
    gl.uniform3fv(u.uPetalRim, toLinear(f.colors.petalRim));
    gl.uniform3fv(u.uLeafBase, toLinear(f.colors.leafBase));
    gl.uniform3fv(u.uLeafTip, toLinear(f.colors.leafTip));
    const orn = f.colors.ornaments ?? [f.colors.petalBase, f.colors.petalRim, f.colors.leafTip, f.colors.petalRim];
    gl.uniform3fv(u.uOrnament0, toLinear(orn[0]));
    gl.uniform3fv(u.uOrnament1, toLinear(orn[1]));
    gl.uniform3fv(u.uOrnament2, toLinear(orn[2]));
    gl.uniform3fv(u.uOrnament3, toLinear(orn[3]));
    gl.uniform3fv(u.uPine, toLinear(f.colors.pine ?? f.colors.leafTip));
    gl.uniform3fv(u.uSeed, toLinear(f.colors.seed ?? f.colors.leafBase));
    gl.uniform1f(u.uWeightScale, weightScale);
    const deform = f.bloom !== undefined && this.hasSurface;
    gl.uniform1f(u.uDeform, deform ? 1 : 0);
    gl.uniform1f(u.uBloom, deform ? Math.min(1, Math.max(0, f.bloom!)) : 1);
    gl.uniform1f(u.uTheta0, this.cloud?.theta0 ?? 0);
    gl.uniform1f(u.uGrow, f.grow ?? -1);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.POINTS, 0, this.count);
    if (f.sprinkles && this.sprinkleCount) {
      gl.uniformMatrix3fv(u.uRot, false, f.sprinkles.rotation);
      gl.uniform1f(u.uPointPx, f.pointSize * f.sprinkles.sizeScale * f.dpr);
      gl.uniform1f(u.uDeform, 0);
      gl.uniform1f(u.uGrow, -1);
      gl.bindVertexArray(this.sprinkleVao);
      gl.drawArrays(gl.POINTS, 0, this.sprinkleCount);
    }
    gl.bindVertexArray(null);

    const r = this.resolve.uniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.resolve.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.accum);
    gl.uniform1i(r.uAccum, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(r.uMask, 1);
    gl.uniform1f(r.uOpacity, f.opacity);
    gl.uniform1f(r.uExposure, f.exposure / weightScale);
    gl.uniform1f(r.uMaskStrength, f.maskStrength);
    gl.uniform4f(r.uMaskRect, f.region.x / f.stage.w, f.region.y / f.stage.h, f.region.w / f.stage.w, f.region.h / f.stage.h);
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.cloud = null;
  }
}

import {
  INSTANCE_BYTES,
  type AtlasTexture,
  type SceneBackend,
  type SceneDrawData,
} from "../backend.js";
import type { SceneBackendKind } from "../protocol.js";

const VERTEX_SHADER = [
  "#version 300 es",
  "layout(location = 0) in vec2 a_unit;",
  "layout(location = 1) in float a_x;",
  "layout(location = 2) in float a_y;",
  "layout(location = 3) in float a_scale;",
  "layout(location = 4) in float a_rotation;",
  "layout(location = 5) in vec4 a_color;",
  "layout(location = 6) in float a_frame;",
  "layout(location = 7) in float a_depth;",
  "uniform vec2 u_resolution;",
  "uniform vec2 u_origin;",
  "uniform vec2 u_fit;",
  "uniform vec2 u_sprite;",
  "uniform float u_shape;",
  "uniform float u_hasAtlas;",
  "uniform vec2 u_frameSize;",
  "uniform vec2 u_atlasSize;",
  "uniform float u_frameColumns;",
  "out vec2 v_uv;",
  "out vec4 v_color;",
  "out vec2 v_local;",
  "void main() {",
  "  float s = sin(a_rotation);",
  "  float c = cos(a_rotation);",
  "  vec2 half_size = vec2(u_sprite.x, u_sprite.y) * 0.5 * a_scale;",
  "  vec2 local = a_unit * half_size;",
  "  vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);",
  "  vec2 device = u_origin + vec2(a_x, a_y) * u_fit + rotated * u_fit;",
  "  vec2 clip = vec2((device.x / u_resolution.x) * 2.0 - 1.0, 1.0 - (device.y / u_resolution.y) * 2.0);",
  "  gl_Position = vec4(clip, 0.0, 1.0);",
  "  v_color = vec4(a_color.rgb * a_color.a, a_color.a);",
  "  v_local = a_unit;",
  "  if (u_hasAtlas > 0.5) {",
  "    float index = a_frame;",
  "    float col = mod(index, u_frameColumns);",
  "    float row = floor(index / u_frameColumns);",
  "    float u = (col * u_frameSize.x + (a_unit.x + 0.5) * u_frameSize.x) / u_atlasSize.x;",
  "    float v = (row * u_frameSize.y + (a_unit.y + 0.5) * u_frameSize.y) / u_atlasSize.y;",
  "    v_uv = vec2(u, v);",
  "  } else {",
  "    v_uv = vec2(0.5);",
  "  }",
  "}",
].join("\n");

const FRAGMENT_SHADER = [
  "#version 300 es",
  "precision highp float;",
  "in vec2 v_uv;",
  "in vec4 v_color;",
  "in vec2 v_local;",
  "uniform sampler2D u_atlas;",
  "uniform float u_hasAtlas;",
  "uniform float u_shape;",
  "out vec4 out_color;",
  "void main() {",
  "  if (u_shape > 0.5) {",
  "    float d = length(v_local) * 2.0;",
  "    if (u_shape < 1.5) { if (d > 1.0) discard; }",
  "    else { if (d > 1.0 || d < 0.55) discard; }",
  "  }",
  "  vec4 texel = u_hasAtlas > 0.5 ? texture(u_atlas, v_uv) : vec4(1.0);",
  "  out_color = texel * v_color;",
  "}",
].join("\n");

interface AtlasEntry {
  readonly texture: WebGLTexture;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly columns: number;
  readonly atlasWidth: number;
  readonly atlasHeight: number;
}

export class RawWebglBackend implements SceneBackend {
  readonly kind: SceneBackendKind = "raw-webgl2";
  readonly maxInstances = Number.POSITIVE_INFINITY;

  #gl: WebGL2RenderingContext | null = null;
  #program: WebGLProgram | null = null;
  #quadBuffer: WebGLBuffer | null = null;
  #instanceBuffer: WebGLBuffer | null = null;
  #whiteTexture: WebGLTexture | null = null;
  #atlas = new Map<string, AtlasEntry>();
  #resolution = 1;
  #instanceCapacity = 0;
  #uniforms = new Map<string, WebGLUniformLocation | null>();

  async init(canvas: HTMLCanvasElement, resolution: number): Promise<void> {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("webgl2 is not available");
    this.#gl = gl;
    this.#resolution = resolution;

    const program = linkProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER);
    this.#program = program;
    gl.useProgram(program);

    const quad = gl.createBuffer();
    if (!quad) throw new Error("cannot create the quad buffer");
    this.#quadBuffer = quad;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    const aUnit = gl.getAttribLocation(program, "a_unit");
    gl.enableVertexAttribArray(aUnit);
    gl.vertexAttribPointer(aUnit, 2, gl.FLOAT, false, 0, 0);

    const instances = gl.createBuffer();
    if (!instances) throw new Error("cannot create the instance buffer");
    this.#instanceBuffer = instances;
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    gl.bufferData(gl.ARRAY_BUFFER, INSTANCE_BYTES * 4096, gl.DYNAMIC_DRAW);

    const stride = INSTANCE_BYTES;
    const layout: { name: string; size: number; offset: number }[] = [
      { name: "a_x", size: 1, offset: 0 },
      { name: "a_y", size: 1, offset: 4 },
      { name: "a_scale", size: 1, offset: 8 },
      { name: "a_rotation", size: 1, offset: 12 },
      { name: "a_color", size: 4, offset: 16 },
      { name: "a_frame", size: 1, offset: 20 },
      { name: "a_depth", size: 1, offset: 24 },
    ];
    for (const entry of layout) {
      const location = gl.getAttribLocation(program, entry.name);
      if (location < 0) continue;
      gl.enableVertexAttribArray(location);
      if (entry.name === "a_color") {
        gl.vertexAttribPointer(location, 4, gl.UNSIGNED_BYTE, true, stride, entry.offset);
      } else if (entry.name === "a_frame") {
        gl.vertexAttribPointer(location, 1, gl.UNSIGNED_SHORT, false, stride, entry.offset);
      } else {
        gl.vertexAttribPointer(location, entry.size, gl.FLOAT, false, stride, entry.offset);
      }
      gl.vertexAttribDivisor(location, 1);
    }

    const white = gl.createTexture();
    if (!white) throw new Error("cannot create the fallback texture");
    this.#whiteTexture = white;
    gl.bindTexture(gl.TEXTURE_2D, white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
  }

  resize(cssWidth: number, cssHeight: number, resolution: number): void {
    const gl = this.#gl;
    if (!gl) return;
    this.#resolution = resolution;
    const width = Math.max(1, Math.round(cssWidth * resolution));
    const height = Math.max(1, Math.round(cssHeight * resolution));
    if (gl.canvas.width !== width) gl.canvas.width = width;
    if (gl.canvas.height !== height) gl.canvas.height = height;
    gl.viewport(0, 0, width, height);
  }

  setAtlas(sceneId: string, atlas: AtlasTexture): void {
    const gl = this.#gl;
    if (!gl) return;
    const texture = gl.createTexture();
    if (!texture) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.bitmap as TexImageSource);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const columns = atlas.columns > 0 ? atlas.columns : 1;
    this.#atlas.set(sceneId, {
      texture,
      frameWidth: atlas.frameWidth,
      frameHeight: atlas.frameHeight,
      columns,
      atlasWidth: atlas.width,
      atlasHeight: atlas.height,
    });
  }

  clearAtlas(sceneId: string): void {
    const gl = this.#gl;
    const entry = this.#atlas.get(sceneId);
    if (!gl || !entry) return;
    gl.deleteTexture(entry.texture);
    this.#atlas.delete(sceneId);
  }

  draw(scenes: readonly SceneDrawData[], nowMs: number): void {
    const gl = this.#gl;
    const program = this.#program;
    const instanceBuffer = this.#instanceBuffer;
    if (!gl || !program || !instanceBuffer) return;
    void nowMs;

    gl.useProgram(program);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.#uniform(gl, "u_atlas"), 0);
    gl.uniform2f(this.#uniform(gl, "u_resolution"), gl.canvas.width, gl.canvas.height);

    for (const scene of scenes) {
      if (!scene.visible || scene.instances.count === 0) continue;
      const resolution = this.#resolution;
      const atlas = this.#atlas.get(scene.sceneId);
      if (atlas) {
        gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
        gl.uniform1f(this.#uniform(gl, "u_hasAtlas"), 1);
        gl.uniform2f(this.#uniform(gl, "u_frameSize"), atlas.frameWidth, atlas.frameHeight);
        gl.uniform2f(this.#uniform(gl, "u_atlasSize"), atlas.atlasWidth, atlas.atlasHeight);
        gl.uniform1f(this.#uniform(gl, "u_frameColumns"), atlas.columns);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, this.#whiteTexture);
        gl.uniform1f(this.#uniform(gl, "u_hasAtlas"), 0);
      }

      if (scene.blend === "add") {
        gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE);
      } else {
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }

      const originX = (scene.rect.x + scene.transform.offsetX) * resolution;
      const originY = (scene.rect.y + scene.transform.offsetY) * resolution;
      gl.uniform2f(this.#uniform(gl, "u_origin"), originX, originY);
      gl.uniform2f(this.#uniform(gl, "u_fit"), scene.transform.scaleX * resolution, scene.transform.scaleY * resolution);
      gl.uniform2f(this.#uniform(gl, "u_sprite"), scene.sprite.width, scene.sprite.height);
      gl.uniform1f(
        this.#uniform(gl, "u_shape"),
        scene.sprite.shape === "rect" ? 0 : scene.sprite.shape === "circle" ? 1 : 2,
      );

      const needed = scene.instances.count * INSTANCE_BYTES;
      gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
      if (needed > this.#instanceCapacity) {
        gl.bufferData(gl.ARRAY_BUFFER, needed, gl.DYNAMIC_DRAW);
        this.#instanceCapacity = needed;
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Uint8Array(scene.instances.bytes, 0, needed), 0, needed);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, scene.instances.count);
    }
  }

  dispose(): void {
    const gl = this.#gl;
    if (!gl) return;
    for (const entry of this.#atlas.values()) gl.deleteTexture(entry.texture);
    this.#atlas.clear();
    if (this.#quadBuffer) gl.deleteBuffer(this.#quadBuffer);
    if (this.#instanceBuffer) gl.deleteBuffer(this.#instanceBuffer);
    if (this.#whiteTexture) gl.deleteTexture(this.#whiteTexture);
    if (this.#program) gl.deleteProgram(this.#program);
    this.#gl = null;
    this.#program = null;
    this.#quadBuffer = null;
    this.#instanceBuffer = null;
    this.#whiteTexture = null;
    this.#instanceCapacity = 0;
  }

  #uniform(gl: WebGL2RenderingContext, name: string): WebGLUniformLocation | null {
    const cached = this.#uniforms.get(name);
    if (cached !== undefined) return cached;
    const program = this.#program;
    if (!program) return null;
    const location = gl.getUniformLocation(program, name);
    this.#uniforms.set(name, location);
    return location;
  }
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("cannot create a shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "unknown error";
    gl.deleteShader(shader);
    throw new Error("shader compilation failed: " + log);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("cannot create a program");
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertex);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragment);
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "unknown error";
    gl.deleteProgram(program);
    throw new Error("program link failed: " + log);
  }
  return program;
}

"use strict";

const echoViewCamera = EchoWorld.camera([0, 0, 0], 0, 0);
const echoHitGlow = [0, 0.19, 0.45, 1];
const echoGlowDirections = Array.from({length: 28}, (_, index) => {
  const angle = index * Math.PI * 2 / 28;
  return [Math.cos(angle), Math.sin(angle)];
});
const echoCameraUniforms = ["Eye", "Right", "Up", "Forward", "Lens"];
const echoProjection = [
  "uniform vec3 uEye, uRight, uUp, uForward;",
  "uniform vec2 uLens;",
  "vec4 project(vec3 point) {",
  "  vec3 delta = point - uEye;",
  "  float z = dot(delta, uForward);",
  "  float near = 0.055, far = 85.0;",
  "  return vec4(dot(delta, uRight) * uLens.x, dot(delta, uUp) * uLens.y,",
  "    z * (far + near) / (far - near) - 2.0 * far * near / (far - near), z);",
  "}",
].join("\n");

const echoMenuScanFragment = (() => {
  const {range, speed, life, strength, tail} = EchoWorld.echoes.menu;
  return [
    "uniform vec4 uMenuScans[3];",
    "float menuLight(vec3 point) {",
    "  float light = 0.0;",
    "  for (int i = 0; i < 3; ++i) {",
    "    vec4 wave = uMenuScans[i];",
    "    if (wave.w < 0.0) continue;",
    `    float relative = length(point - wave.xyz) / ${range.toFixed(4)};`,
    `    float age = wave.w - relative * ${(range / speed).toFixed(6)};`,
    `    if (relative >= 1.0 || age < 0.0 || age >= ${life.toFixed(4)}) continue;`,
    "    float head = (age - 0.073) / 0.071;",
    `    float tail = ${tail.toFixed(4)} * pow(1.0 - age / ${life.toFixed(4)}, 1.24);`,
    "    float envelope = (1.0 - exp(-age / 0.035)) * (0.88 * exp(-head * head) + tail);",
    `    light = max(light, ${strength.toFixed(4)} * envelope * (1.0 - smoothstep(0.70, 1.0, relative)) * (1.0 - 0.52 * relative));`,
    "  }",
    "  return light;",
    "}",
  ].join("\n");
})();

class EchoRenderer {
  constructor(canvas, acoustics) {
    this.canvas = canvas;
    this.acoustics = acoustics;
    const attributes = {alpha: false, antialias: true, depth: true, stencil: true};
    this.gl = canvas.getContext("webgl", attributes) || canvas.getContext("experimental-webgl", attributes);
    if (!this.gl) throw new Error("需要支持 WebGL 的浏览器才能打开游戏。");
    const gl = this.gl;
    this.hasStencil = gl.getParameter(gl.STENCIL_BITS) > 0;
    this.depthBuffer = gl.createBuffer();
    this.solidBuffer = gl.createBuffer();
    this.movingBuffer = gl.createBuffer();
    this.lineBuffer = gl.createBuffer();
    this.hintStrokes = new Map();
    this.cube = this.parseMesh({
      vertices: [
        [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5],
        [-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5],
      ],
      triangles: [
        [0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6], [0, 4, 5], [0, 5, 1],
        [3, 2, 6], [3, 6, 7], [0, 3, 7], [0, 7, 4], [1, 5, 6], [1, 6, 2],
      ],
      edges: [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]],
    });
    this.defaultMeshes = new Map();
    if (EchoCharacterMotion.reference) {
      this.defaultMeshes.set("patrolModel", EchoCharacterMotion.reference);
    } else if (globalThis.ECHO_PATROL_CHARACTER) {
      this.defaultMeshes.set("patrolModel", this.parseMesh(globalThis.ECHO_PATROL_CHARACTER));
    }
    for (const [role, mesh] of Object.entries(EchoCharacterMotion.mpxArms)) this.defaultMeshes.set(role, mesh);
    this.meshes = new Map(this.defaultMeshes);
    this.pendingMeshes = null;
    this.fixedLegs = new Map();

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0, 0, 0, 1);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    this.black = false;
  }

  async prepare() {
    await nextStartupFrame();
    const {gl} = this;
    this.program = this.createProgram();
    this.position = gl.getAttribLocation(this.program, "aPosition");
    this.tint = gl.getAttribLocation(this.program, "aTint");
    this.uniforms = this.findUniforms(this.program, [...echoCameraUniforms, "WhiteWave", "PixelOffset", "GripA", "GripB", "GripWave"]);
    this.hardSurface = new EchoHardSurface(this);
    await nextStartupFrame();
    try {
      this.refraction = this.createRefraction();
    } catch (error) {
      console.warn("Water refraction unavailable:", error.message);
    }
    this.hearingPass = this.createHearingPass();
    await nextStartupFrame();
    this.doorSign = this.createDoorSign();
    this.footprintPass = this.createFootprintPass();
    await nextStartupFrame();
    this.surfaceNormals = new EchoSurfaceNormals(this, globalThis.ECHO_MEETING_NORMALS);
    await nextStartupFrame();
    await this.prepareMap(EchoWorld.geometry);
    await nextStartupFrame();
    this.buildWorld();
    await Promise.all([this.footprintPass.loaded, this.surfaceNormals.texturesReady, this.warmWeaponMeshes()]);
  }

  createProgram() {
    const vertex = [
      "attribute vec3 aPosition;",
      "attribute vec4 aTint;",
      "uniform vec2 uPixelOffset;",
      echoProjection,
      "varying mediump vec4 vTint;",
      "varying mediump vec3 vWorld;",
      "void main() {",
      "  gl_Position = project(aPosition);",
      "  gl_Position.xy += uPixelOffset * gl_Position.w;",
      "  vTint = aTint;",
      "  vWorld = aPosition;",
      "}",
    ].join("\n");

    const fragment = [
      "precision mediump float;",
      "uniform vec4 uWhiteWave;",
      "uniform vec3 uGripA, uGripB;",
      "uniform vec2 uGripWave;",
      "varying mediump vec4 vTint;",
      "varying mediump vec3 vWorld;",
      "void main() {",
      "  if (uGripWave.y > 0.0) {",
      "    float contact = min(length(vWorld-uGripA), length(vWorld-uGripB));",
      "    float spread = (contact - uGripWave.x) / 0.024;",
      "    float ripple = exp(-spread * spread) * uGripWave.y;",
      "    gl_FragColor = vec4(vTint.rgb, min(1.0, vTint.a + ripple));",
      "    return;",
      "  }",
      "  if (uWhiteWave.w < 0.0) { gl_FragColor = vTint; return; }",
      "  float distanceToSource = length(vWorld - uWhiteWave.xyz);",
      "  float fill = smoothstep(-1.08, 0.20, uWhiteWave.w - distanceToSource);",
      "  gl_FragColor = vec4(vec3(0.85, 0.884, 0.922) * fill, 1.0);",
      "}",
    ].join("\n");

    return this.linkProgram(vertex, fragment);
  }

  createDoorSign() {
    const gl = this.gl;
    const program = this.linkProgram([
      "attribute vec3 aPosition;",
      "attribute vec2 aUv;",
      echoProjection,
      "varying mediump vec2 vUv;",
      "void main(){ vUv = aUv; gl_Position = project(aPosition); }",
    ].join("\n"), [
      "precision mediump float;",
      "varying mediump vec2 vUv;",
      "uniform sampler2D uSign;",
      "uniform float uAlpha;",
      "void main(){ vec4 pixel=texture2D(uSign,vUv); gl_FragColor=vec4(pixel.rgb,pixel.a*uAlpha); }",
    ].join("\n"));
    const card = document.createElement("canvas");
    card.width = 512;
    card.height = 160;
    const ink = card.getContext("2d");
    ink.font = "600 67px 'Microsoft YaHei UI', 'Noto Sans CJK SC', sans-serif";
    ink.textAlign = "center";
    ink.textBaseline = "middle";
    ink.fillStyle = "#deeff5";
    ink.shadowColor = "#89cce5";
    ink.shadowBlur = 12;
    ink.fillText("禁止通行", 256, 84);
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, card);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return {program, texture, buffer: gl.createBuffer(),
      position: gl.getAttribLocation(program, "aPosition"), uv: gl.getAttribLocation(program, "aUv"),
      uniforms: this.findUniforms(program, [...echoCameraUniforms, "Sign", "Alpha"])};
  }

  createHearingPass() {
    const gl = this.gl;
    const vertex = [
      "attribute vec2 aCorner;",
      "varying mediump vec2 vUv;",
      "void main() {",
      "  vUv = 0.5 + 0.5 * aCorner;",
      "  gl_Position = vec4(aCorner, 0.0, 1.0);",
      "}",
    ].join("\n");
    const fragment = [
      "#ifdef GL_FRAGMENT_PRECISION_HIGH",
      "precision highp float;",
      "#else",
      "precision mediump float;",
      "#endif",
      "varying mediump vec2 vUv;",
      "uniform sampler2D uScene;",
      "uniform vec2 uSize;",
      "uniform float uStrength, uTick;",
      "float grain(vec2 position) {",
      "  vec3 cell = fract(vec3(position.xyx) * 0.1031);",
      "  cell += dot(cell, cell.yzx + 33.33);",
      "  return fract((cell.x + cell.y) * cell.z);",
      "}",
      "void main() {",
      "  vec2 edge = abs(vUv * 2.0 - 1.0);",
      "  float rim = smoothstep(0.56, 0.99, max(edge.x, edge.y)) * uStrength;",
      "  vec3 scene = texture2D(uScene, vUv).rgb;",
      "  float row = grain(vec2(floor(gl_FragCoord.y * 0.43), uTick));",
      "  vec2 shift = vec2((row - 0.5) * 13.0, 1.8 + 2.8 * row) * rim / uSize;",
      "  vec3 echo = texture2D(uScene, clamp(vUv + shift, 0.0, 1.0)).rgb;",
      "  float speckle = max(0.0, grain(floor(gl_FragCoord.xy * 0.58) + uTick) - 0.61);",
      "  vec3 haze = vec3(0.65, 0.79, 0.91) * (0.39 * echo + 0.65 * speckle);",
      "  gl_FragColor = vec4(scene * (1.0 - 0.10 * rim) + haze * rim, 1.0);",
      "}",
    ].join("\n");
    const program = this.linkProgram(vertex, fragment);
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return {
      program, corners, texture, width: 0, height: 0, limit: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      corner: gl.getAttribLocation(program, "aCorner"),
      uniforms: this.findUniforms(program, ["Scene", "Size", "Strength", "Tick"]),
    };
  }

  drawHearingEdge(strength, time, width, height) {
    const gl = this.gl;
    const pass = this.hearingPass;
    if (width > pass.limit || height > pass.limit) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pass.texture);
    if (width !== pass.width || height !== pass.height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, width, height, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
      pass.width = width;
      pass.height = height;
    }
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
    gl.useProgram(pass.program);
    gl.uniform1i(pass.uniforms.Scene, 0);
    gl.uniform2f(pass.uniforms.Size, width, height);
    gl.uniform1f(pass.uniforms.Strength, strength);
    gl.uniform1f(pass.uniforms.Tick, Math.floor(time * 26) % 128);
    gl.bindBuffer(gl.ARRAY_BUFFER, pass.corners);
    gl.enableVertexAttribArray(pass.corner);
    gl.vertexAttribPointer(pass.corner, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(pass.corner);
    gl.enable(gl.DEPTH_TEST);
  }

  createRefraction() {
    const gl = this.gl;
    const vertex = [
      "attribute vec3 aPosition;",
      "attribute vec2 aPlane;",
      echoProjection,
      "varying mediump vec2 vPlane;",
      "void main() {",
      "  gl_Position = project(aPosition);",
      "  vPlane = aPlane;",
      "}",
    ].join("\n");
    const fragment = [
      "#ifdef GL_FRAGMENT_PRECISION_HIGH",
      "precision highp float;",
      "#else",
      "precision mediump float;",
      "#endif",
      "varying mediump vec2 vPlane;",
      "uniform sampler2D uScene;",
      "uniform vec2 uSize;",
      "uniform vec3 uTangent, uCrosswise;",
      "uniform vec3 uBands[3];",
      "void main() {",
      "  float r = length(vPlane);",
      "  float slope = 0.0;",
      "  for (int i = 0; i < 3; ++i) {",
      "    vec3 band = uBands[i];",
      "    float q = (r - band.x) / max(0.035, band.y);",
      "    if (abs(q) < 2.55) slope += band.z * q * exp(-0.88 * q * q);",
      "  }",
      "  if (abs(slope) < 0.004 || r < 0.014) discard;",
      "  vec3 radial = (uTangent * vPlane.x + uCrosswise * vPlane.y) / r;",
      "  vec2 uv = gl_FragCoord.xy / uSize;",
      "  vec2 ndc = 2.0 * uv - 1.0;",
      "  vec2 shift = (radial.xy - ndc * radial.z) * (0.14 * slope * gl_FragCoord.w);",
      "  vec2 limit = vec2(16.0) / uSize;",
      "  vec2 inset = 0.5 / uSize;",
      "  vec2 source = clamp(uv + clamp(shift, -limit, limit), inset, 1.0 - inset);",
      "  gl_FragColor = texture2D(uScene, source);",
      "}",
    ].join("\n");
    const program = this.linkProgram(vertex, fragment);
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return {program, texture, buffer: gl.createBuffer(), width: 0, height: 0, limit: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      position: gl.getAttribLocation(program, "aPosition"), plane: gl.getAttribLocation(program, "aPlane"),
      uniforms: this.findUniforms(program, [...echoCameraUniforms, "Scene", "Size", "Tangent", "Crosswise", "Bands[0]"])};
  }

  findUniforms(program, names) {
    return Object.fromEntries(names.map((name) => [name, this.gl.getUniformLocation(program, "u" + name)]));
  }

  linkProgram(vertex, fragment) {
    const gl = this.gl;
    const compile = (kind, code) => {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    };

    const program = gl.createProgram();
    const shaders = [compile(gl.VERTEX_SHADER, vertex), compile(gl.FRAGMENT_SHADER, fragment)];
    for (const shader of shaders) gl.attachShader(program, shader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    for (const shader of shaders) {
      gl.detachShader(program, shader);
      gl.deleteShader(shader);
    }
    return program;
  }

  parseMesh({vertices, triangles, edges, size = [0.85, 1.84, 0.54]}) {
    if (!Array.isArray(vertices) || vertices.length < 3 || vertices.length > 10000 ||
        !vertices.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) {
      throw new Error("Invalid mesh vertices");
    }
    const valid = (list, size) => Array.isArray(list) && list.length > 0 &&
      list.length <= 20000 && list.every((row) => Array.isArray(row) && row.length === size &&
        row.every((i) => Number.isInteger(i) && i >= 0 && i < vertices.length));
    if (!valid(triangles, 3) || !valid(edges, 2)) throw new Error("Invalid mesh indices");
    if (!Array.isArray(size) || size.length !== 3 || !size.every((axis) => Number.isFinite(axis) && axis > 0)) {
      throw new Error("Invalid mesh size");
    }
    return {vertices, triangles, edges, size};
  }

  async loadMeshes(paths) {
    const configured = Object.entries(paths).filter(([, url]) => url);
    if (!configured.length) return;
    const entries = await Promise.all(configured.map(async ([role, url]) => {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error("HTTP " + response.status);
        return [role, this.parseMesh(await response.json())];
      } catch (error) {
        console.warn("Model asset " + role + " uses a cube.", error);
        return null;
      }
    }));
    this.pendingMeshes = new Map(entries.filter(Boolean));
  }

  applyMeshes() {
    if (!this.pendingMeshes) return;
    this.meshes = new Map([...this.defaultMeshes, ...this.pendingMeshes]);
    if (!this.pendingMeshes.has("patrolModel") && (this.pendingMeshes.has("patrol") || this.pendingMeshes.has("patrolHead"))) {
      this.meshes.delete("patrolModel");
    }
    this.pendingMeshes = null;
    this.buildWorld();
  }

  transformed(b) {
    const fallbackRole = b.role.startsWith("hand") ? "hand" : b.role.startsWith("sleeve") ? "sleeve" : b.role;
    const replacement = this.meshes.get(b.role) || this.meshes.get(fallbackRole) ||
      (b.role === "phone" && this.meshes.get("exit"));
    if (b.geometry && !replacement) return b.geometry;
    const source = b.animatedMesh || replacement || this.cube;
    const mesh = source.hardSurface ? this.hardSurface.geometry(source) : source;
    const vertices = mesh.vertices.map((vertex, i) => {
      let offset = mesh.meters ? vertex : vertex.map((value, axis) => value * b.size[axis]);
      if (mesh.slideWeights && b.slideOffset) {
        offset = EchoWorld.add(offset, EchoWorld.scale(b.slideOffset, mesh.slideWeights[i] / 65535));
      }
      return b.frame ? EchoWorld.fromFrame(b.frame, offset) : EchoWorld.add(b.center, offset);
    });
    return {vertices, triangles: mesh.triangles, edges: mesh.edges, links: mesh.links, silhouette: b.silhouette,
      rimmedContour: b.role === "casing"};
  }

  appendDepth(target, mesh) {
    const {vertices, triangles} = mesh;
    for (const [i, j, k] of triangles) {
      const a = vertices[i], b = vertices[j], c = vertices[k];
      target.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    }
  }

  async prepareMap(data) {
    const positions = new Int16Array(echoDecodeBytes(data.vertices).buffer);
    const triangles = new Uint32Array(echoDecodeBytes(data.triangles).buffer);
    const edges = new Uint32Array(echoDecodeBytes(data.edges).buffer);
    const vertex = (index) => {
      const offset = index * 3;
      return [positions[offset] / 1000, positions[offset + 1] / 1000, positions[offset + 2] / 1000];
    };
    this.mapDepth = new Float32Array(triangles.length * 3);
    for (let i = 0; i < triangles.length; i += 1) {
      const source = triangles[i] * 3, target = i * 3;
      this.mapDepth[target] = positions[source] / 1000;
      this.mapDepth[target + 1] = positions[source + 1] / 1000;
      this.mapDepth[target + 2] = positions[source + 2] / 1000;
    }
    const equipmentProps = data.equipmentProps ?? [];
    await nextStartupFrame();
    this.uploadStaticDepth(equipmentProps);
    this.prepareFloorSurfaces();
    await nextStartupFrame();
    const body = {role: "wall", color: [1, 1, 1]};
    const equipmentBody = {...body, equipmentProp: true};
    this.mapSegments = [];
    for (let i = 0; i < edges.length; i += 2) {
      const index = edges[i];
      const isEquipmentProp = equipmentProps.some(({firstVertex, vertexCount}) =>
        index >= firstVertex && index < firstVertex + vertexCount);
      this.appendSegments(this.mapSegments, vertex(index), vertex(edges[i + 1]), isEquipmentProp ? equipmentBody : body);
    }
    this.floorGrid = EchoWater.points.map(([x, y, z]) => {
      const ground = this.floorHeightAt(x, z);
      return [x, ground === null ? y : ground + 0.005, z];
    });
    this.floorSamples = this.floorGrid.map((center) =>
      ({center, key: this.traceKey(center), disabled: !EchoWorld.onFloor(center[0], center[2])}));
  }

  prepareFloorSurfaces() {
    const positions = this.mapDepth;
    const cells = this.floorSurfaces = new Map();
    for (let i = 0; i < positions.length; i += 9) {
      const ay = positions[i + 1], by = positions[i + 4], cy = positions[i + 7];
      if (Math.min(ay, by, cy) < -0.018 || Math.max(ay, by, cy) > 0.085) continue;
      const ax = positions[i], az = positions[i + 2];
      const bx = positions[i + 3], bz = positions[i + 5];
      const cx = positions[i + 6], cz = positions[i + 8];
      const ux = bx - ax, uz = bz - az, uy = by - ay;
      const vx = cx - ax, vz = cz - az, vy = cy - ay;
      const det = ux * vz - uz * vx;
      if (Math.abs(det) < 0.000008 || Math.hypot(uy * vz - uz * vy, ux * vy - uy * vx) > 0.38 * Math.abs(det)) continue;
      const tile = {ax, ay, az, ux, uy, uz, vx, vy, vz, inverse: 1 / det};
      const xMax = Math.floor(Math.max(ax, bx, cx)), zMax = Math.floor(Math.max(az, bz, cz));
      for (let x = Math.floor(Math.min(ax, bx, cx)); x <= xMax; x += 1) {
        for (let z = Math.floor(Math.min(az, bz, cz)); z <= zMax; z += 1) {
          const key = x + "," + z;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(tile);
        }
      }
    }
  }

  floorHeightAt(x, z) {
    if (!EchoWorld.onFloor(x, z)) return null;
    const cell = this.floorSurfaces.get(Math.floor(x) + "," + Math.floor(z)) ?? [];
    let height = 0;
    for (const {ax, ay, az, ux, uy, uz, vx, vy, vz, inverse} of cell) {
      const dx = x - ax, dz = z - az;
      const u = (dx * vz - dz * vx) * inverse, v = (ux * dz - uz * dx) * inverse;
      if (u >= -0.00001 && v >= -0.00001 && u + v <= 1.00001) height = Math.max(height, ay + uy * u + vy * v);
    }
    return height;
  }

  uploadStaticDepth(equipmentProps) {
    const positions = this.mapDepth;
    const tiles = new Map();
    for (let i = 0; i < positions.length; i += 9) {
      const x = Math.floor((positions[i] + positions[i + 3] + positions[i + 6]) / 18);
      const z = Math.floor((positions[i + 2] + positions[i + 5] + positions[i + 8]) / 18);
      const equipmentProp = equipmentProps.some(({firstTriangle, triangleCount}) =>
        i / 9 >= firstTriangle && i / 9 < firstTriangle + triangleCount);
      const key = x + "," + z + (equipmentProp ? ",equipment" : "");
      if (!tiles.has(key)) tiles.set(key, {indices: [], equipmentProp, bounds: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]});
      const {indices, bounds} = tiles.get(key);
      indices.push(i);
      for (let axis = 0; axis < 3; axis += 1) {
        const a = positions[i + axis], b = positions[i + 3 + axis], c = positions[i + 6 + axis];
        bounds[axis] = Math.min(bounds[axis], a, b, c);
        bounds[axis + 3] = Math.max(bounds[axis + 3], a, b, c);
      }
    }
    const ordered = new Float32Array(positions.length);
    let offset = 0;
    this.depthBatches = Array.from(tiles.values(), ({indices, bounds, equipmentProp}) => {
      const first = offset / 3;
      for (const i of indices) {
        for (let j = 0; j < 9; j += 1) ordered[offset++] = positions[i + j];
      }
      return {first, count: indices.length * 3, equipmentProp, ...this.enclosingSphere(bounds)};
    });
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.depthBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, ordered, gl.STATIC_DRAW);
  }

  appendSegments(target, a, b, body) {
    const {add, sub, scale, length} = EchoWorld;
    const delta = sub(b, a);
    const count = Math.max(1, Math.ceil(length(delta) / 0.59));
    for (let k = 0; k < count; k += 1) {
      const from = add(a, scale(delta, k / count));
      const to = add(a, scale(delta, (k + 1) / count));
      const center = add(a, scale(delta, (k + 0.5) / count));
      target.push({from, to, body, center, key: this.traceKey(center)});
    }
  }

  traceKey(center) {
    return center.map((axis) => Math.floor(axis / 0.36)).join(",");
  }

  buildWorld() {
    const vertices = [];
    this.segments = this.mapSegments.slice();
    this.legCache = new Map();
    this.lastTraces = new Map();
    this.shotTraces = [];
    this.surfaceNormals.resolveReceivers();
    for (const b of EchoWorld.boxes) {
      if (b.visual === false) continue;
      const mesh = this.transformed(b);
      if (EchoWorld.active(b)) this.appendDepth(vertices, mesh);
      for (const [i, j] of mesh.edges) {
        this.appendSegments(this.segments, mesh.vertices[i], mesh.vertices[j], b);
      }
    }

    this.prepareSegmentBatches();
    this.activeDepth = new Float32Array(vertices);
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.activeDepth, gl.STATIC_DRAW);
    this.warmSurfaceLegs();
  }

  prepareSegmentBatches() {
    const batches = new Map();
    this.segments.forEach(({from, to, center}, index) => {
      const key = Math.floor(center[0] / 4) + "," + Math.floor(center[2] / 4);
      if (!batches.has(key)) batches.set(key, {indices: [], bounds: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]});
      const {indices, bounds} = batches.get(key);
      indices.push(index);
      for (let axis = 0; axis < 3; axis += 1) {
        bounds[axis] = Math.min(bounds[axis], from[axis], to[axis]);
        bounds[axis + 3] = Math.max(bounds[axis + 3], from[axis], to[axis]);
      }
    });
    this.segmentBatches = Array.from(batches.values(), ({indices, bounds}) => ({indices, ...this.enclosingSphere(bounds)}));
    this.segmentBatchIds = new Uint32Array(this.segments.length);
    this.segmentLight = new Float64Array(this.segments.length);
    this.visibleSegmentBatches = new Uint8Array(this.segmentBatches.length);
    this.segmentBatches.forEach(({indices}, batch) => {
      for (const index of indices) this.segmentBatchIds[index] = batch;
    });
  }

  enclosingSphere(bounds) {
    const [x0, y0, z0, x1, y1, z1] = bounds;
    return {center: [(x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5],
      radius: Math.hypot(x1 - x0, y1 - y0, z1 - z0) * 0.5};
  }

  visibleSphere(camera, fov, aspect) {
    const slope = Math.tan(fov * Math.PI / 360);
    const horizontal = slope * aspect;
    const {position, forward, right, up} = camera;
    return (center, radius) => {
      const x = center[0] - position[0], y = center[1] - position[1], z = center[2] - position[2];
      const nearEdge = x * forward[0] + y * forward[1] + z * forward[2] + radius;
      return nearEdge >= 0.052 &&
        Math.abs(x * right[0] + y * right[1] + z * right[2]) <= nearEdge * horizontal + radius &&
        Math.abs(x * up[0] + y * up[1] + z * up[2]) <= nearEdge * slope + radius;
    };
  }

  async warmWeaponMeshes() {
    const meshes = new Set();
    for (const rig of [EchoCharacterMotion.gun, EchoCharacterMotion.mpx]) {
      for (const {mesh} of (rig?.parts ?? []).concat(rig?.worldParts ?? [])) {
        if (mesh?.hardSurface) meshes.add(mesh);
      }
    }
    let deadline = performance.now() + 8;
    for (const mesh of meshes) {
      if (performance.now() >= deadline) {
        await nextStartupFrame();
        deadline = performance.now() + 8;
      }
      this.hardSurface.upload(mesh);
    }
  }

  warmSurfaceLegs() {
    if (typeof requestIdleCallback !== "function") return;
    const cache = this.legCache;
    const samples = this.surfaceNormals.samples;
    let index = 0;
    const warm = (deadline) => {
      if (this.legCache !== cache) return;
      const stop = performance.now() + 3.5;
      while (index < samples.length && deadline.timeRemaining() > 1 && performance.now() < stop) {
        const {body, key, normal, center, disabled} = samples[index++];
        if (normal && !disabled && (!body || EchoWorld.active(body))) this.cachedLegs(center, key);
      }
      if (index < samples.length) requestIdleCallback(warm);
    };
    requestIdleCallback(warm);
  }

  pickDistance(origin, direction) {
    const [x, y, z] = origin;
    const [dx, dy, dz] = direction;
    let nearest = 85;
    for (const vertices of [this.mapDepth, this.activeDepth]) {
      for (let i = 0; i < vertices.length; i += 9) {
        const ax = vertices[i], ay = vertices[i + 1], az = vertices[i + 2];
        const ux = vertices[i + 3] - ax, uy = vertices[i + 4] - ay, uz = vertices[i + 5] - az;
        const vx = vertices[i + 6] - ax, vy = vertices[i + 7] - ay, vz = vertices[i + 8] - az;
        const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx;
        const determinant = ux * px + uy * py + uz * pz;
        if (Math.abs(determinant) < 1e-9) continue;
        const inverse = 1 / determinant;
        const tx = x - ax, ty = y - ay, tz = z - az;
        const u = (tx * px + ty * py + tz * pz) * inverse;
        if (u < 0 || u > 1) continue;
        const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux;
        const v = (dx * qx + dy * qy + dz * qz) * inverse;
        if (v < 0 || u + v > 1) continue;
        const distance = (vx * qx + vy * qy + vz * qz) * inverse;
        if (distance > 0.055 && distance < nearest) nearest = distance;
      }
    }
    return nearest < 85 ? nearest : Infinity;
  }

  createWave(field, time, kind, rangeScale = 1, reflection = 0, weapon) {
    const base = EchoWorld.echoes[kind];
    const profile = {
      ...base,
      range: base.range * (weapon?.range ?? 1) * rangeScale * (1 + reflection * 0.20),
      strength: base.strength * (weapon?.strength ?? 1) * (0.62 + 0.38 * rangeScale),
    };
    if (kind === "shot") profile.routedStrength = 0.58 + reflection * 0.19;
    if (kind === "casing") profile.groundHeight += field.source[1];
    const signature = [kind, weapon?.sound, rangeScale, reflection].join(",");
    const key = signature + "," + field.source.map((axis) => Math.round(axis * 50)).join(",");
    let trace = this.lastTraces.get(key);
    if (!trace && kind === "shot") {
      // Reuse nearby visual samples on the same side of an occluder. Sound and timing retain the actual muzzle.
      for (let i = this.shotTraces.length - 1; !trace && i >= 0; i -= 1) {
        const entry = this.shotTraces[i];
        if (entry.signature === signature && EchoWorld.distance(entry.source, field.source) <= 0.42 &&
            !this.acoustics.occlusion.blocked(entry.source, field.source)) trace = entry;
      }
    }
    if (!trace) {
      const routes = new Map();
      trace = {edges: this.sampleWave(this.segments, field, profile, routes),
        floor: this.sampleWave(this.floorSamples, field, profile, routes),
        surfaces: this.sampleWave(this.surfaceNormals.samples, field, profile, routes), signature, source: field.source};
      if (kind === "shot") {
        this.shotTraces.push(trace);
        if (this.shotTraces.length > 8) this.shotTraces.shift();
      }
    }
    this.lastTraces.set(key, trace);
    if (this.lastTraces.size > 12) this.lastTraces.delete(this.lastTraces.keys().next().value);
    const {edges, floor, surfaces} = trace;
    const duration = profile.sustainPeriod ? Infinity : (profile.duration ?? profile.range / profile.speed + profile.life);
    return {field, time, kind, profile, ...edges, floor, surfaces, expires: time + duration};
  }

  sampleWave(samples, field, profile, routes) {
    const arrivals = new Float32Array(samples.length).fill(Infinity);
    const strength = new Float32Array(samples.length);
    const indices = [];
    const [x, y, z] = field.source;
    const {range, speed, groundHeight = Infinity} = profile;
    const rangeSquared = range * range;
    for (let index = 0; index < samples.length; index += 1) {
      const {body, center, key, disabled, normal} = samples[index];
      if (disabled || (body && !EchoWorld.active(body)) || center[1] > groundHeight) continue;
      const dx = x - center[0], dy = y - center[1], dz = z - center[2];
      if (dx * dx + dy * dy + dz * dz > rangeSquared + 1e-9) continue;
      const straight = Math.hypot(dx, dy, dz);
      if (straight > range) continue;
      let path = routes.get(key);
      if (!path) {
        path = field.pathTo(center, () => this.cachedLegs(center, normal ? key : null), straight);
        if (path.node >= 0) {
          path.firstLeg = path.distance - EchoWorld.distance(this.acoustics.nodes[path.node], center);
        }
        routes.set(key, path);
      }
      const traveled = path.direct ? straight : path.node < 0 ? Infinity :
        path.firstLeg + EchoWorld.distance(this.acoustics.nodes[path.node], center);
      if (traveled > range) continue;
      arrivals[index] = traveled / speed;
      strength[index] = this.strength({distance: traveled, direct: path.direct}, profile);
      indices.push(index);
    }
    return {arrivals, strength, indices: Uint32Array.from(indices)};
  }

  cachedLegs(center, receiver = null) {
    // An explicit surface receiver lies on one specific side of its occluder.
    const key = receiver ?? center.map((axis) => Math.floor(axis / 0.44)).join(",");
    if (this.legCache.has(key)) return this.legCache.get(key);
    let legs;
    if (receiver) {
      // Reuse fixed-wall visibility when a door opens or an object breaks.
      let fixed = this.fixedLegs.get(receiver);
      if (!fixed || EchoWorld.distance(fixed.center, center) > 1e-7) {
        fixed = {center, legs: this.acoustics.distancesFromNodes(center, this.acoustics.fixedOcclusion)};
        this.fixedLegs.set(receiver, fixed);
      }
      legs = this.acoustics.applyMovableBarriers(center, fixed.legs);
    } else legs = this.acoustics.distancesFromNodes(center);
    this.legCache.set(key, legs);
    return legs;
  }

  strength(path, profile) {
    return profile.strength * (1 - path.distance / profile.range * 0.64) *
      (path.direct ? 1 : profile.routedStrength ?? 0.66);
  }

  waveLights(waves, time) {
    const lights = [];
    const settledShots = new Map();
    for (const wave of waves) {
      const elapsed = time - wave.time;
      if (elapsed < 0 || time >= wave.expires) continue;
      const {profile} = wave;
      const shot = wave.kind === "shot";
      const fade = shot ? Math.max(0, 1 - elapsed / profile.duration) ** 1.15 *
        (0.58 + 0.42 * Math.exp(-elapsed / 0.18)) : null;
      const entry = {wave, elapsed, fade, fromFoot: wave.kind === "step" || wave.kind === "quietStep"};
      if (shot && elapsed >= profile.range / profile.speed + 0.034) {
        // Once the crests have passed, identical traces only need their brightest contribution.
        const previous = settledShots.get(wave.arrivals);
        if (!previous || fade > previous.fade) settledShots.set(wave.arrivals, entry);
      } else {
        lights.push(entry);
      }
    }
    return lights.concat(Array.from(settledShots.values()));
  }

  glow(age, strength, profile, fade = null) {
    if (age < 0 || strength === 0) return 0;
    if (fade !== null) return strength * fade;
    if (profile.sustainPeriod) {
      const crest = (0.5 + 0.5 * Math.cos(2 * Math.PI * (age - 0.08) / profile.sustainPeriod)) ** 4;
      return strength * (1 - Math.exp(-age / 0.11)) * (0.54 + 0.11 * crest);
    }
    const {life} = profile;
    if (age >= life) return 0;
    const remaining = 1 - age / life;
    if (profile.groundHeight !== undefined) {
      const ramp = Math.min(age / 0.22, 1);
      return strength * ramp * ramp * (3 - 2 * ramp) * Math.pow(remaining, 1.18);
    }
    const leading = 1 - Math.exp(-age / 0.035);
    const crest = Math.exp(-Math.pow((age - 0.073) / 0.071, 2));
    const tail = profile.tail === undefined ? 0.40 * remaining * remaining : profile.tail * Math.pow(remaining, 1.24);
    return strength * leading * (0.88 * crest + tail);
  }

  senseAt(point, sense) {
    return sense ? sense.strength * Math.max(0, 1 - EchoWorld.distance(point, sense.origin) / sense.range) : 0;
  }

  lightAt(point, lights) {
    let alpha = 0;
    let lastOcclusion, lastLegs;
    const legsToPoint = (occlusion) => {
      if (!lastLegs || occlusion !== lastOcclusion) {
        lastOcclusion = occlusion;
        lastLegs = this.acoustics.distancesFromNodes(point, occlusion);
      }
      return lastLegs;
    };
    for (let index = lights.length - 1; index >= 0; index -= 1) {
      const {wave: {profile, field}, elapsed, fade} = lights[index];
      if (point[1] > (profile.groundHeight ?? Infinity)) continue;
      const straight = EchoWorld.distance(field.source, point);
      if (straight > profile.range || elapsed < (straight - 1e-9) / profile.speed) continue;
      if (fade !== null) {
        // A route can't arrive any earlier or make this shot brighter than its direct path.
        const ceiling = this.strength({distance: straight, direct: true}, profile) * fade;
        if (ceiling + 1e-9 <= alpha) continue;
      }
      const path = field.pathTo(point, legsToPoint, straight);
      if (path.distance > profile.range) continue;
      alpha = Math.max(alpha, this.glow(elapsed - path.distance / profile.speed, this.strength(path, profile), profile, fade));
    }
    return alpha;
  }

  appendLine(buffer, a, b, color, alpha, endAlpha = alpha) {
    const [r, g, blue] = color;
    buffer.push(a[0], a[1], a[2], r, g, blue, Math.min(1, alpha),
      b[0], b[1], b[2], r, g, blue, Math.min(1, endAlpha));
  }

  appendTutorialGuide(buffer, {path, age}) {
    const {add, sub, scale, distance, clamp} = EchoWorld;
    const color = [0.15, 0.70, 1];
    const lengths = path.slice(1).map((point, index) => distance(path[index], point));
    const total = lengths.reduce((sum, length) => sum + length, 0);
    const crest = Math.min(1, age / 1.02) * total;
    const fade = clamp(Math.min(age / 0.12, (1.36 - age) / 0.32), 0, 1);
    const intensity = (along) => fade * (0.19 + 0.81 * Math.exp(-(((along - crest) / 2.8) ** 2)));
    let along = 0;
    for (const [index, length] of lengths.entries()) {
      const start = path[index];
      const edge = sub(path[index + 1], start);
      const steps = Math.ceil(length / 0.27);
      let point = start;
      let light = intensity(along);
      for (let step = 1; step <= steps; step += 1) {
        const next = add(start, scale(edge, step / steps));
        const nextLight = intensity(along + step * length / steps);
        this.appendLine(buffer, point, next, color, light, nextLight);
        point = next;
        light = nextLight;
      }
      along += length;
    }
  }

  appendMeshOutline(buffer, mesh, color, alpha, eye) {
    if (eye && (mesh.silhouette || mesh.rimmedContour)) {
      this.appendSilhouette(buffer, mesh, color, eye, () => alpha);
      return;
    }
    for (const [i, j] of mesh.edges) this.appendLine(buffer, mesh.vertices[i], mesh.vertices[j], color, alpha);
  }

  appendSilhouette(buffer, mesh, color, eye, opacity, pulse = false) {
    const {cross, dot, sub} = EchoWorld;
    const rimKeys = mesh.rimmedContour ? new Set(mesh.edges.map(([a, b]) => Math.min(a, b) * 65536 + Math.max(a, b))) : null;
    const facing = mesh.triangles.map(([i, j, k]) => {
      const a = mesh.vertices[i], b = mesh.vertices[j], c = mesh.vertices[k];
      return dot(cross(sub(b, a), sub(c, a)), sub(eye, a)) > 0;
    });
    for (const {a, b, faces} of mesh.links ?? EchoCharacterMotion.adjacency(mesh.triangles)) {
      if (faces.length > 1 && faces.every((face) => facing[face] === facing[faces[0]]) && !rimKeys?.has(a * 65536 + b)) continue;
      const first = opacity(a), second = opacity(b);
      if (pulse || Math.max(first, second) > 0.009) this.appendLine(buffer, mesh.vertices[a], mesh.vertices[b], color, first, second);
    }
  }

  appendDissolve(surfaces, lines, mesh, body, color, surfaceAlpha, eye, lineAlpha = 0.46) {
    const {clamp} = EchoWorld;
    const plane = 1.11 - 1.22 * body.dissolve;
    const opacities = mesh.vertices.map((point) => {
      const t = clamp((point[1] / body.dissolveHeight - plane + 0.10) / 0.18, 0, 1);
      return 1 - t * t * (3 - 2 * t);
    });
    if (mesh.silhouette && eye) {
      const strength = lineAlpha * (1 - 0.90 * body.dissolve);
      this.appendSilhouette(lines, mesh, color, eye, (index) => opacities[index] * strength);
      return;
    }
    for (const triangle of mesh.triangles) {
      if (triangle.every((index) => opacities[index] === 0)) continue;
      for (const index of triangle) surfaces.push(...mesh.vertices[index], ...color, opacities[index] * surfaceAlpha);
    }
    if (!lines) return;
    for (const [i, j] of mesh.edges) {
      if (opacities[i] + opacities[j] > 0.012) {
        this.appendLine(lines, mesh.vertices[i], mesh.vertices[j], color, opacities[i] * lineAlpha, opacities[j] * lineAlpha);
      }
    }
    for (let index = 7; index < mesh.vertices.length; index += 43) {
      const [x, y, z] = mesh.vertices[index];
      const travel = (y / body.dissolveHeight - plane) / 0.39;
      if (travel <= 0 || travel >= 1) continue;
      const spread = Math.sin(index * 2.1) * travel * 0.19;
      const rise = y + travel * 0.44;
      const half = 0.009 + 0.016 * (1 - travel);
      const alpha = Math.sin(travel * Math.PI) * (1 - body.dissolve) * 0.41;
      const lower = [x + spread - half, rise - half, z];
      const upper = [x + spread + half, rise + half, z];
      this.appendLine(lines, lower, [upper[0], lower[1], z], color, alpha);
      this.appendLine(lines, [upper[0], lower[1], z], upper, color, alpha);
      this.appendLine(lines, upper, [lower[0], upper[1], z], color, alpha);
      this.appendLine(lines, [lower[0], upper[1], z], lower, color, alpha);
    }
  }

  appendEnvironment(buffer, lights, time, footPower, sense, visible) {
    if (!lights.length && !sense) return;
    const {segmentLight, segmentBatches, segmentBatchIds, visibleSegmentBatches, segments} = this;
    segmentLight.fill(0);
    segmentBatches.forEach(({center, radius}, batch) => {
      visibleSegmentBatches[batch] = Number(!visible || visible(center, radius));
    });
    // Visit only the receivers each echo can reach, then emit each visible edge once.
    for (const {wave, elapsed, fade, fromFoot} of lights) {
      const multiplier = fromFoot ? footPower : 1;
      if (multiplier <= 0) continue;
      const {indices, arrivals, strength, profile} = wave;
      for (let slot = 0; slot < indices.length; slot += 1) {
        const index = indices[slot];
        if (!visibleSegmentBatches[segmentBatchIds[index]]) continue;
        const age = elapsed - arrivals[index];
        if (age < 0) continue;
        const intensity = (fade === null ? this.glow(age, strength[index], profile) : strength[index] * fade) * multiplier;
        if (intensity > segmentLight[index]) segmentLight[index] = intensity;
      }
    }
    for (let batch = 0; batch < segmentBatches.length; batch += 1) {
      if (!visibleSegmentBatches[batch]) continue;
      for (const index of segmentBatches[batch].indices) {
        const {from, to, body, center} = segments[index];
        if (!EchoWorld.active(body) || body.role === "phone") continue;
        const alpha = sense ? Math.max(segmentLight[index], this.senseAt(center, sense)) : segmentLight[index];
        if (alpha > 0.012) this.appendLine(buffer, from, to, body.color, alpha);
      }
    }
    this.appendFloor(buffer, lights, time, footPower, sense);
  }

  appendFloor(buffer, lights, time, footPower, sense, tint) {
    const light = new Float32Array(EchoWater.points.length);
    if (sense) EchoWater.lightGridNear(light, sense.origin, sense.range, sense.strength * 0.79);
    for (const {wave, elapsed, fade, fromFoot} of lights) {
      const multiplier = fromFoot ? 0.68 * footPower : 0.71;
      const {indices, arrivals, strength} = wave.floor;
      if (multiplier > 0) {
        for (let slot = 0; slot < indices.length; slot += 1) {
          const index = indices[slot];
          const intensity = this.glow(elapsed - arrivals[index], strength[index], wave.profile, fade) * multiplier;
          if (intensity > light[index]) light[index] = intensity;
        }
      }
      EchoWater.appendCrests((a, b, color, alpha) => this.appendLine(buffer, a, b, tint ?? color, alpha), wave, time, fade ?? 1);
    }
    this.appendGrid(buffer, light, tint);
  }

  appendFootprintGrid(buffer, footprints, time, footPower, quietBlend, patrolFootPower = footPower) {
    const light = new Float32Array(EchoWater.points.length);
    for (const print of footprints) {
      const alpha = this.footprintAlpha(print, time, print.local ? footPower : patrolFootPower, quietBlend);
      if (alpha > 0.008) EchoWater.lightGridNear(light, print.position, print.quiet ? 0.95 : 1.20, alpha * 0.87);
    }
    this.appendGrid(buffer, light);
  }

  appendGrid(buffer, light, color = [1, 1, 1]) {
    for (const [a, b] of EchoWater.edges) {
      if (Math.max(light[a], light[b]) < 0.008) continue;
      this.appendLine(buffer, this.floorGrid[a], this.floorGrid[b], color, light[a], light[b]);
    }
  }

  drawRefraction(camera, fov, width, height, ripples) {
    const pass = this.refraction;
    if (!pass || !ripples.length || width > pass.limit || height > pass.limit) return;
    const {sub, dot} = EchoWorld;
    const focal = 1 / Math.tan(fov * Math.PI / 360);
    const lensX = focal * height / width;
    const patches = [];
    for (const ripple of ripples) {
      if (!ripple.hit.ground && !ripple.hit.airWall) continue;
      const {vertices, extent} = EchoWater.opticalPatch(ripple);
      if (!vertices.length) continue;
      const delta = sub(ripple.hit.position, camera.position);
      const z = dot(delta, camera.forward) + extent;
      if (z <= 0.055 || (Math.abs(dot(delta, camera.right)) - extent) * lensX > z ||
          (Math.abs(dot(delta, camera.up)) - extent) * focal > z) continue;
      patches.push({ripple, vertices});
    }
    if (!patches.length) return;
    const gl = this.gl;
    const {uniforms} = pass;
    gl.useProgram(pass.program);
    this.setCamera(uniforms, camera, lensX, focal);
    gl.uniform1i(uniforms.Scene, 0);
    gl.uniform2f(uniforms.Size, width, height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pass.texture);
    if (pass.width !== width || pass.height !== height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, width, height, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
      pass.width = width;
      pass.height = height;
    }
    // Only the world color is copied. The rings, hand model and interaction prompt are drawn afterward.
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.bindBuffer(gl.ARRAY_BUFFER, pass.buffer);
    gl.enableVertexAttribArray(pass.position);
    gl.enableVertexAttribArray(pass.plane);
    gl.vertexAttribPointer(pass.position, 3, gl.FLOAT, false, 20, 0);
    gl.vertexAttribPointer(pass.plane, 2, gl.FLOAT, false, 20, 12);

    const projection = (axis) => [dot(axis, camera.right) * lensX, dot(axis, camera.up) * focal, dot(axis, camera.forward)];
    const values = new Float32Array(9);
    for (const {ripple, vertices} of patches) {
      values.fill(0);
      ripple.bands.forEach(({radius, width, alpha}, index) => values.set([radius, width, alpha], index * 3));
      gl.uniform3fv(uniforms["Bands[0]"], values);
      gl.uniform3fv(uniforms.Tangent, projection(ripple.hit.tangent));
      gl.uniform3fv(uniforms.Crosswise, projection(ripple.hit.crosswise));
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 5);
    }
    gl.disableVertexAttribArray(pass.position);
    gl.disableVertexAttribArray(pass.plane);
    gl.depthMask(true);
    this.setView(camera, fov, width, height);
  }

  footprintAlpha(print, time, footPower, quietBlend) {
    const remaining = 1 - (time - print.time) / EchoWorld.tuning.footprintLife;
    if (remaining <= 0 || remaining > 1) return 0;
    const quietFactor = print.local ? (print.quiet ? 0.30 : 1 - 0.65 * quietBlend) : 1;
    return footPower * (print.local ? 0.49 : 0.58) * quietFactor * Math.pow(remaining, 1.18);
  }

  createFootprintPass() {
    const gl = this.gl;
    const program = this.linkProgram([
      "attribute vec3 aPosition;",
      "attribute vec2 aUv;",
      "attribute vec4 aColor;",
      echoProjection,
      "varying mediump vec2 vUv;",
      "varying mediump vec4 vColor;",
      "void main() { vUv=aUv; vColor=aColor; gl_Position=project(aPosition); }",
    ].join("\n"), [
      "precision mediump float;",
      "uniform sampler2D uMask;",
      "varying mediump vec2 vUv;",
      "varying mediump vec4 vColor;",
      "void main() {",
      "  float ink=smoothstep(0.12,0.82,texture2D(uMask,vUv).r);",
      "  gl_FragColor=vec4(vColor.rgb, vColor.a*ink);",
      "}",
    ].join("\n"));
    const pass = {program, buffer: gl.createBuffer(), texture: gl.createTexture(), ready: false,
      attributes: ["aPosition", "aUv", "aColor"].map((name) => gl.getAttribLocation(program, name)),
      uniforms: this.findUniforms(program, [...echoCameraUniforms, "Mask"])};
    if (globalThis.ECHO_FOOTPRINT_MASK) {
      const image = new Image();
      const loaded = new Promise((resolve) => {
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
      });
      pass.loaded = loaded.then((ready) => {
        if (!ready) return;
        let mask = image;
        if (image.naturalWidth !== 128 || image.naturalHeight !== 256) {
          mask = document.createElement("canvas");
          mask.width = 128;
          mask.height = 256;
          const context = mask.getContext("2d");
          context.imageSmoothingQuality = "high";
          context.drawImage(image, 0, 0, mask.width, mask.height);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, pass.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
        if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(8, gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        gl.generateMipmap(gl.TEXTURE_2D);
        pass.ready = true;
      });
      image.src = globalThis.ECHO_FOOTPRINT_MASK;
    }
    return pass;
  }

  drawFootprintMasks(footprints, time, footPower, quietBlend, camera, fov, width, height, patrolFootPower = footPower) {
    const {gl, footprintPass: pass} = this;
    if (!pass.ready) return;
    const vertices = [];
    for (const print of footprints) {
      const alpha = this.footprintAlpha(print, time, print.local ? footPower : patrolFootPower, quietBlend);
      if (alpha < 0.006) continue;
      const color = print.local ? [0.29, 0.55, 1] : [1, 0.21, 0.18];
      const x = Math.sin(print.heading), z = Math.cos(print.heading);
      const mirrored = print.foot === -1;
      const vertex = (u, v) => {
        const across = (u - 0.5) * 0.246, along = (0.5 - v) * 0.327;
        const offsetX = z * across + x * along, offsetZ = -x * across + z * along;
        const worldX = print.position[0] + offsetX, worldZ = print.position[2] + offsetZ;
        const height = this.floorHeightAt(worldX, worldZ) ?? print.position[1];
        return [worldX, height + 0.004, worldZ, mirrored ? 1 - u : u, v, ...color, alpha * 0.84];
      };
      const a = vertex(0, 0), b = vertex(0, 1), c = vertex(1, 0), d = vertex(1, 1);
      vertices.push(...a, ...b, ...c, ...c, ...b, ...d);
    }
    if (!vertices.length) return;
    gl.useProgram(pass.program);
    const focal = 1 / Math.tan(fov * Math.PI / 360);
    this.setCamera(pass.uniforms, camera, focal * height / width, focal);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pass.texture);
    gl.uniform1i(pass.uniforms.Mask, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, pass.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.DYNAMIC_DRAW);
    pass.attributes.forEach((attribute) => gl.enableVertexAttribArray(attribute));
    gl.vertexAttribPointer(pass.attributes[0], 3, gl.FLOAT, false, 36, 0);
    gl.vertexAttribPointer(pass.attributes[1], 2, gl.FLOAT, false, 36, 12);
    gl.vertexAttribPointer(pass.attributes[2], 4, gl.FLOAT, false, 36, 20);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 9);
    gl.depthMask(true);
    pass.attributes.forEach((attribute) => gl.disableVertexAttribArray(attribute));
    this.setView(camera, fov, width, height);
  }

  appendImpactSparks(buffer, sparks, time) {
    const {add, scale, cross, unit, tuning} = EchoWorld;
    for (const spark of sparks) {
      const age = time - spark.time;
      if (age < 0 || age >= tuning.sparkLife) continue;
      const decay = Math.pow(1 - age / tuning.sparkLife, 1.6);
      const normal = spark.normal;
      const basis = Math.abs(normal[1]) > 0.94 ? [0, 0, 1] : [0, 1, 0];
      const tangent = unit(cross(basis, normal));
      const vertical = cross(normal, tangent);
      for (let i = 0; i < 13; i += 1) {
        const theta = spark.phase + i * 2.39996;
        const spread = 0.31 + (i % 4) * 0.16;
        const lateral = add(scale(tangent, Math.cos(theta) * spread), scale(vertical, Math.sin(theta) * spread));
        const velocity = scale(unit(add(normal, lateral)), 1.32 + (i % 7) * 0.34);
        const positionAt = (t) => add(add(spark.position, scale(velocity, t)), [0, -2.5 * t * t, 0]);
        this.appendLine(buffer, positionAt(age + 0.012), positionAt(Math.max(0, age - 0.03)),
          [1, 1, 1], 0.96 * decay, 0.18 * decay);
      }
    }
  }

  appendPhone(buffer, camera, age, phone) {
    const {add, sub, scale, unit} = EchoWorld;
    const mesh = this.transformed(phone);
    const length = EchoWorld.tuning.phoneBuzzLength;
    const vibration = Math.min(age / 0.033, 1) * Math.max(0, Math.min((length - age) / 0.16, 1));
    const offset = add(scale(camera.right, Math.sin(age * 107) * 0.042 * vibration),
      scale(camera.up, Math.sin(age * 149 + 0.7) * 0.027 * vibration));
    const towardCamera = scale(unit(sub(camera.position, phone.center)), 0.014);
    const shift = add(offset, towardCamera);
    const vertices = mesh.vertices.map((point) => add(point, add(shift, scale(sub(point, phone.center), 0.044))));
    this.appendMeshOutline(buffer, {...mesh, vertices, silhouette: true}, phone.color, 0.59 + 0.40 * vibration, camera.position);
  }

  appendSightlines(buffer, patrols, lights) {
    if (!lights.length) return;
    const {add, scale, camera, wallDistance, tuning} = EchoWorld;
    const color = [1, 0.23, 0.18];
    for (const patrol of patrols) {
      const eye = [patrol.position[0], 1.53, patrol.position[2]];
      const intensity = this.lightAt(eye, lights);
      if (intensity < 0.055) continue;
      const segments = [];
      for (let i = 0; i <= 8; i += 1) {
        const spread = (i / 4 - 1) * tuning.patrolVision.halfAngle;
        const heading = camera(eye, patrol.yaw + spread, patrol.pitch).forward;
        const distance = wallDistance(eye, heading, 3.5);
        segments.push({point: add(eye, scale(heading, Math.max(0, distance - 0.035))), distance});
      }
      const power = Math.min(0.29, intensity * 0.30);
      this.appendLine(buffer, eye, segments[0].point, color, power, power * 0.26);
      this.appendLine(buffer, eye, segments[8].point, color, power, power * 0.26);
      for (let i = 0; i < 8; i += 1) {
        const a = segments[i], b = segments[i + 1];
        if (Math.abs(a.distance - b.distance) < 0.6) {
          this.appendLine(buffer, a.point, b.point, color, power * 0.40);
        }
      }
    }
  }

  drawDoorSigns(signs, camera, fov, width, height) {
    const gl = this.gl;
    const {program, texture, buffer, position, uv, uniforms} = this.doorSign;
    const {add, scale, cross} = EchoWorld;
    gl.useProgram(program);
    const focal = 1 / Math.tan(fov * Math.PI / 360);
    this.setCamera(uniforms, camera, focal * height / width, focal);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(uniforms.Sign, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(position);
    gl.enableVertexAttribArray(uv);
    gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 20, 0);
    gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 20, 12);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const sign of signs) {
      const right = cross([0, 1, 0], sign.normal);
      const corner = (u, v) => [...add(add(sign.center, scale(right, (u - 0.5) * sign.width)),
        [0, (0.5 - v) * sign.width * 0.32, 0]), u, v];
      const quad = [...corner(0, 0), ...corner(0, 1), ...corner(1, 0), ...corner(1, 1)];
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(quad), gl.DYNAMIC_DRAW);
      gl.uniform1f(uniforms.Alpha, sign.alpha);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.depthMask(true);
    gl.disableVertexAttribArray(position);
    gl.disableVertexAttribArray(uv);
    this.setView(camera, fov, width, height);
  }

  textHintStrokes(label) {
    if (this.hintStrokes.has(label)) return this.hintStrokes.get(label);
    const card = document.createElement("canvas");
    card.width = 32;
    card.height = 28;
    const ink = card.getContext("2d");
    ink.fillStyle = "#fff";
    ink.textAlign = "center";
    ink.textBaseline = "middle";
    ink.font = "600 19px 'Microsoft YaHei UI', 'Segoe UI', sans-serif";
    ink.fillText(label, 16, 14, 27);
    const pixels = ink.getImageData(0, 0, card.width, card.height).data;
    const strokes = [];
    for (let y = 0; y < card.height; y += 1) {
      let start = -1;
      for (let x = 0; x <= card.width; x += 1) {
        const filled = x < card.width && pixels[(y * card.width + x) * 4 + 3] > 95;
        if (filled && start < 0) start = x;
        if (!filled && start >= 0) {
          strokes.push([1.42 * start / card.width - 0.71, 0.64 - 1.28 * (y + 1) / card.height,
            1.42 * x / card.width - 0.71, 0.64 - 1.28 * y / card.height, 0.96]);
          start = -1;
        }
      }
    }
    this.hintStrokes.set(label, strokes);
    return strokes;
  }

  appendInteractionGlyph(buffer, anchor, camera, fov, viewportHeight, letter = "F") {
    const {add, sub, scale, dot} = EchoWorld;
    const depth = dot(sub(anchor, camera.position), camera.forward);
    if (depth <= 0.055) return;
    const fraction = Math.min(0.034, 26 / viewportHeight);
    const size = Math.min(0.054, depth * Math.tan(fov * Math.PI / 360) * fraction);
    const vertex = (x, y, alpha) =>
      [...add(anchor, add(scale(camera.right, x * size), scale(camera.up, y * size))), 1, 1, 1, alpha];
    const strokes = [
      [-1, -1, 1, -0.89, 0.72], [-1, 0.89, 1, 1, 0.72],
      [-1, -0.89, -0.89, 0.89, 0.72], [0.89, -0.89, 1, 0.89, 0.72],
    ];
    if (letter === "F") strokes.push([-0.34, -0.51, -0.18, 0.50, 1], [-0.18, 0.34, 0.36, 0.50, 1],
      [-0.18, -0.011, 0.22, 0.145, 1]);
    if (letter !== "F" && letter !== "V") strokes.push(...this.textHintStrokes(letter));
    for (const [left, bottom, right, top, alpha] of strokes) {
      const a = vertex(left, bottom, alpha);
      const b = vertex(right, bottom, alpha);
      const c = vertex(right, top, alpha);
      const d = vertex(left, top, alpha);
      buffer.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
    if (letter === "V") {
      const bottomLeft = vertex(-0.085, -0.53, 1), bottomRight = vertex(0.085, -0.53, 1);
      const left = vertex(-0.43, 0.50, 1), leftInner = vertex(-0.25, 0.50, 1);
      const right = vertex(0.43, 0.50, 1), rightInner = vertex(0.25, 0.50, 1);
      buffer.push(...left, ...leftInner, ...bottomRight, ...left, ...bottomRight, ...bottomLeft,
        ...rightInner, ...right, ...bottomRight, ...rightInner, ...bottomRight, ...bottomLeft);
    }
  }

  prepareTutorialCards(groups, bindings) {
    const {gl} = this;
    const atlas = document.createElement("canvas");
    atlas.width = 1024;
    atlas.height = 1024;
    const ink = atlas.getContext("2d");
    const {texture, buffer} = this.tutorialCards ?? {texture: gl.createTexture(), buffer: gl.createBuffer()};
    const vertices = [];
    const width = 512, height = 128;
    groups.forEach(({rows, description, x, z, width: span, uniformKeys}, index) => {
      const left = (index % 2) * width, top = Math.floor(index / 2) * height;
      const depth = uniformKeys ? 0.65 * rows.length : 0.47;
      ink.font = "600 34px 'Microsoft YaHei UI', 'Noto Sans CJK SC', sans-serif";
      ink.textBaseline = "middle";
      ink.lineWidth = 3;
      ink.strokeStyle = "rgba(114,190,222,.72)";
      ink.textAlign = "center";
      const keycap = (key, center, y, span, thickness) => {
        ink.fillStyle = "#b6e9ff";
        ink.strokeRect(left + center - span * 0.5, top + y - thickness * 0.5, span, thickness);
        ink.fillText(key, left + center, top + y, span - 12);
      };
      if (uniformKeys) {
        const capWidth = 105, columnStep = 121;
        const rowHeight = height / rows.length;
        rows.forEach((row, rowIndex) => row.forEach(({key}, col) => {
          const center = width * 0.5 + (col - (row.length - 1) * 0.5) * columnStep;
          keycap(key, center, (rowIndex + 0.5) * rowHeight, capWidth, rowHeight * 0.57);
        }));
        const columns = Math.max(...rows.map((row) => row.length));
        const labelX = (width + (columns - 1) * columnStep + capWidth) * 0.5 + 13;
        ink.fillStyle = "#cbe6ef";
        ink.textAlign = "left";
        ink.fillText(description, left + labelX, top + height * 0.5, width - labelX - 4);
      } else {
        const space = 10;
        const labelWidth = Math.min(210, ink.measureText(description).width + 18);
        const caps = rows[0].map(({key}) => Math.max(54, Math.min(160, ink.measureText(key).width + 24)));
        const total = caps.reduce((sum, cap) => sum + cap + space, labelWidth);
        const scale = Math.min(1, (width - 24) / total);
        let cursor = (width - scale * total) * 0.5;
        rows[0].forEach(({key}, col) => {
          const cap = caps[col] * scale;
          keycap(key, cursor + cap * 0.5, 64, cap, 68);
          cursor += cap + space * scale;
        });
        ink.fillStyle = "#cbe6ef";
        ink.fillText(description, left + cursor + labelWidth * scale * 0.5, top + 64, labelWidth * scale);
      }
      const y = (this.floorHeightAt(x, z) ?? 0) + 0.026;
      const vertex = (u, v) => [x + (v - 0.5) * depth, y, z + (u - 0.5) * span,
        (left + u * width) / atlas.width, (top + v * height) / atlas.height];
      const a = vertex(0, 0), b = vertex(0, 1), c = vertex(1, 0), d = vertex(1, 1);
      vertices.push(...a, ...b, ...c, ...c, ...b, ...d);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
    this.tutorialCards = {texture, buffer, count: vertices.length / 5, groups, bindings};
  }

  drawTutorialCards(cards, camera, fov, width, height) {
    const {gl} = this;
    const {program, position, uv, uniforms} = this.doorSign;
    gl.useProgram(program);
    const focal = 1 / Math.tan(fov * Math.PI / 360);
    this.setCamera(uniforms, camera, focal * height / width, focal);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, cards.texture);
    gl.uniform1i(uniforms.Sign, 0);
    gl.uniform1f(uniforms.Alpha, 0.86);
    gl.bindBuffer(gl.ARRAY_BUFFER, cards.buffer);
    gl.enableVertexAttribArray(position);
    gl.enableVertexAttribArray(uv);
    gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 20, 0);
    gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 20, 12);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    gl.drawArrays(gl.TRIANGLES, 0, cards.count);
    gl.depthMask(true);
    gl.disableVertexAttribArray(position);
    gl.disableVertexAttribArray(uv);
    this.setView(camera, fov, width, height);
  }

  appendHitGlows(buffer, impacts, camera, time) {
    const {add, sub, scale, distance, unit} = EchoWorld;
    const {hitGlowLife} = EchoWorld.tuning;
    const colors = [[1, 0.57, 0.51], [1, 0.22, 0.17], [1, 0.045, 0.027], [0.73, 0.013, 0.020]];
    const levels = [1, 0.90, 0.48, 0];
    for (const impact of impacts) {
      const age = time - impact.time;
      if (age < 0 || age >= hitGlowLife || EchoWorld.blocked(camera.position, impact.position)) continue;
      const intensity = Math.pow(1 - age / hitGlowLife, 1.47);
      const radius = Math.min(0.42, 0.186 + distance(impact.position, camera.position) * 0.016) * (1 + age * 0.29);
      const center = add(impact.position, scale(unit(sub(camera.position, impact.position)), 0.024));
      for (const [scaleX, scaleY, power] of [[1, 1, 1], [2.42, 0.135, 0.76], [0.115, 2.13, 0.71]]) {
        const vertex = ([x, y], layer) => {
          const reach = radius * echoHitGlow[layer];
          const offset = add(scale(camera.right, reach * x * scaleX), scale(camera.up, reach * y * scaleY));
          return [...add(center, offset), ...colors[layer], levels[layer] * intensity * power];
        };
        for (let index = 0; index < echoGlowDirections.length; index += 1) {
          const a = echoGlowDirections[index];
          const b = echoGlowDirections[(index + 1) % echoGlowDirections.length];
          for (let layer = 0; layer < echoHitGlow.length - 1; layer += 1) {
            const aa = vertex(a, layer);
            const bb = vertex(b, layer);
            const outerA = vertex(a, layer + 1);
            const outerB = vertex(b, layer + 1);
            buffer.push(...aa, ...outerA, ...outerB);
            if (layer) buffer.push(...aa, ...outerB, ...bb);
          }
        }
      }
    }
  }

  resizeCanvas() {
    const gl = this.gl;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.65);
    const width = Math.max(1, Math.round(this.canvas.clientWidth * pixelRatio));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * pixelRatio));
    const changed = this.canvas.width !== width || this.canvas.height !== height;
    if (changed) {
      this.canvas.width = width;
      this.canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    return {width, height, changed, pixelRatio};
  }

  draw(camera, moving, waves, time, {footprints = [], impacts = [], bulletHits = [], airHits = [], stains = [], view = null, fov = EchoWorld.tuning.worldFov,
    phoneAge = null, phone = null, footPower = 1, patrolFootPower = footPower, quietBlend = 0, sense = null,
    flash = null, warning = 0, letter = null,
    executionHint = false, interactionKey = executionHint ? "V" : "F", doorSigns = [], sightlines = [],
    tutorialGuide = null, tutorialKeys = null, lights = this.waveLights(waves, time)} = {}) {
    const gl = this.gl;
    const {width, height, changed, pixelRatio} = this.resizeCanvas();
    const active = Boolean(camera &&
      (flash || warning > 0.015 || sense || letter || lights.length || footprints.length || impacts.length ||
        bulletHits.length || airHits.length || stains.some((stain) => time - stain.time < 1.15) ||
        view || doorSigns.length || phoneAge !== null || tutorialGuide || tutorialKeys ||
        moving.some((part) => part.hintAlpha > 0 || part.dissolve !== undefined)));
    if (!active && this.black && !changed) return;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.black = !active;
    if (!active) return;

    const dynamicMeshes = [];
    const hardWeapons = [];
    const slope = Math.tan(fov * Math.PI / 360);
    for (const body of moving) {
      if (flash && body.dissolve !== undefined) continue;
      if (body.weaponContour && !this.visibleWeaponPart(body, camera, slope, width / height)) continue;
      if (body.animatedMesh?.hardSurface) {
        const nearby = !flash && body.droppedWeapon ? this.senseAt(body.center, sense) : 0;
        const alpha = flash ? 1 : Math.max(this.lightAt(body.center, lights), body.hintAlpha ?? 0, nearby);
        hardWeapons.push({body, alpha});
        continue;
      }
      dynamicMeshes.push({body, mesh: this.transformed(body)});
    }
    const dynamicDepth = [];
    for (const entry of dynamicMeshes) {
      if (entry.body.dissolve === undefined) this.appendDepth(dynamicDepth, entry.mesh);
    }
    const glows = [];
    this.appendHitGlows(glows, impacts, camera, time);
    this.setView(camera, fov, width, height, flash);
    if (flash) {
      this.drawOverexposed(dynamicMeshes, true);
      this.hardSurface.draw(hardWeapons, camera, fov, width, height, {flash});
      if (view) {
        const {sub} = EchoWorld;
        const offset = sub(flash.origin, camera.position);
        const inViewSpace = [camera.right, camera.up, camera.forward].map((axis) =>
          axis[0] * offset[0] + axis[1] * offset[1] + axis[2] * offset[2]);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        const viewFov = view.fov ?? EchoWorld.tuning.worldFov;
        const flashInView = {origin: inViewSpace, radius: flash.radius};
        this.setView(echoViewCamera, viewFov, width, height, flashInView);
        const gun = [], detail = [];
        for (const body of view.models) {
          if (body.silhouette || (body.viewOpacity ?? 1) <= 0.4) continue;
          if (body.animatedMesh?.hardSurface) detail.push({body, alpha: 1});
          else gun.push({body, mesh: this.transformed(body)});
        }
        this.drawOverexposed(gun, false);
        this.hardSurface.draw(detail, echoViewCamera, viewFov, width, height, {flash: flashInView});
      }
      if (glows.length) {
        this.setView(camera, fov, width, height);
        gl.disable(gl.DEPTH_TEST);
        this.drawColored(glows, gl.TRIANGLES, gl.ONE_MINUS_SRC_ALPHA);
        gl.enable(gl.DEPTH_TEST);
      }
      return;
    }

    const sceneLines = [];
    this.appendEnvironment(sceneLines, lights, time, footPower, sense, this.visibleSphere(camera, fov, width / height));
    this.appendSightlines(sceneLines, sightlines, lights);
    if (tutorialGuide) this.appendTutorialGuide(sceneLines, tutorialGuide);
    const ripples = EchoWater.ripples(airHits.length ? bulletHits.concat(airHits) : bulletHits, footprints, time, footPower, patrolFootPower);
    const particles = [];
    this.appendImpactSparks(particles, bulletHits, time);
    const appendParticle = (a, b, color, alpha) => this.appendLine(particles, a, b, color, alpha);
    for (const ripple of ripples) EchoWater.appendRipple(appendParticle, ripple);
    for (const print of footprints) EchoWater.appendSpray(appendParticle, print, time, print.local ? footPower : patrolFootPower);
    const overlayLines = [];
    if (phone && phoneAge !== null) this.appendPhone(overlayLines, camera, phoneAge, phone);

    const transparent = [];
    const blood = [];
    EchoHitStains.append(blood, stains, time, camera.position,
      (point) => Math.max(this.lightAt(point, lights), this.senseAt(point, sense)));
    const weapons = [];
    for (const {body, mesh} of dynamicMeshes) {
      if (body.dissolve !== undefined) {
        this.appendDissolve(transparent, sceneLines, mesh, body, body.color, 0.075, camera.position);
        continue;
      }
      const nearby = body.droppedWeapon || body.tutorialSense ? this.senseAt(body.center, sense) : 0;
      const alpha = Math.max(this.lightAt(body.center, lights), body.hintAlpha ?? 0, nearby);
      if (alpha <= 0.012) continue;
      if (body.weaponContour) weapons.push({body, mesh, alpha});
      else this.appendMeshOutline(sceneLines, mesh, body.color, alpha, camera.position);
    }

    const surfaceLight = this.surfaceNormals.groups.length && (sense || lights.length);
    if (sceneLines.length || transparent.length || particles.length || blood.length || letter || surfaceLight || weapons.length ||
        hardWeapons.some(({alpha}) => alpha > 0.012) || doorSigns.length || footprints.length || tutorialKeys) {
      this.drawSolidGeometry(dynamicDepth, true);
      if (hardWeapons.length) {
        this.hardSurface.draw(hardWeapons, camera, fov, width, height);
        this.setView(camera, fov, width, height);
      }
      if (surfaceLight) {
        this.surfaceNormals.draw(camera, fov, width, height, lights, footPower, sense);
        this.setView(camera, fov, width, height);
      }
      if (transparent.length) this.drawColored(transparent, gl.TRIANGLES, gl.ONE_MINUS_SRC_ALPHA);
      if (sceneLines.length) this.drawColored(sceneLines, gl.LINES);
      this.drawWeaponContours(weapons, camera, width, height);
      if (hardWeapons.length) {
        this.hardSurface.draw(hardWeapons, camera, fov, width, height, {outline: true});
        this.setView(camera, fov, width, height);
      }
      if (doorSigns.length) this.drawDoorSigns(doorSigns, camera, fov, width, height);
      if (tutorialKeys) this.drawTutorialCards(tutorialKeys, camera, fov, width, height);
      if (sceneLines.length || surfaceLight || airHits.length) this.drawRefraction(camera, fov, width, height, ripples);
      if (particles.length) this.drawColored(particles, gl.LINES);
      if (blood.length) this.drawColored(blood, gl.TRIANGLES, gl.ONE_MINUS_SRC_ALPHA);
      if (footprints.length) {
        const footGrid = [];
        this.appendFootprintGrid(footGrid, footprints, time, footPower, quietBlend, patrolFootPower);
        gl.disable(gl.DEPTH_TEST);
        if (footGrid.length) this.drawColored(footGrid, gl.LINES);
        this.drawFootprintMasks(footprints, time, footPower, quietBlend, camera, fov, width, height, patrolFootPower);
        gl.enable(gl.DEPTH_TEST);
      }
      if (letter) {
        const glyph = [];
        this.appendInteractionGlyph(glyph, letter, camera, fov, height / pixelRatio, interactionKey);
        if (executionHint) gl.disable(gl.DEPTH_TEST);
        if (glyph.length) this.drawColored(glyph, gl.TRIANGLES);
        if (executionHint) gl.enable(gl.DEPTH_TEST);
      }
    }
    if (glows.length || overlayLines.length) {
      gl.disable(gl.DEPTH_TEST);
      if (glows.length) this.drawColored(glows, gl.TRIANGLES);
      if (overlayLines.length) this.drawColored(overlayLines, gl.LINES);
      gl.enable(gl.DEPTH_TEST);
    }

    if (view) {
      const depth = [];
      const surfaces = [];
      const fading = [];
      const lines = [];
      const held = [];
      const detail = [];
      for (const body of view.models) {
        const opacity = body.viewOpacity ?? 1;
        if (opacity <= 0.012) continue;
        const alpha = view.alpha * opacity;
        if (body.animatedMesh?.hardSurface) {
          detail.push({body, alpha});
          continue;
        }
        const mesh = this.transformed(body);
        if (view.alpha > 0 && opacity >= 1) this.appendHeldSurface(surfaces, mesh, body, view.alpha, 1);
        else {
          if (opacity > 0.27) this.appendDepth(depth, mesh);
          if (view.alpha > 0) this.appendHeldSurface(fading, mesh, body, view.alpha, opacity);
        }
        if (body.weaponContour) held.push({body, mesh, alpha});
        else if (body.silhouette && view.pulse) {
          this.appendSilhouette(lines, mesh, body.color, echoViewCamera.position, () => alpha, true);
        } else if (alpha > 0) this.appendMeshOutline(lines, mesh, body.color, alpha, echoViewCamera.position);
      }
      // Camera-space faces share depth before the contour and grip passes.
      gl.clear(gl.DEPTH_BUFFER_BIT);
      const viewFov = view.fov ?? EchoWorld.tuning.worldFov;
      this.setView(echoViewCamera, viewFov, width, height);
      if (depth.length) this.drawSolidGeometry(depth, false);
      if (surfaces.length) {
        gl.disable(gl.BLEND);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(1, 1);
        this.bindColored(surfaces);
        gl.drawArrays(gl.TRIANGLES, 0, surfaces.length / 7);
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }
      if (detail.length) {
        this.hardSurface.draw(detail, echoViewCamera, viewFov, width, height);
        this.hardSurface.draw(detail, echoViewCamera, viewFov, width, height, {outline: true, pulse: view.pulse});
        this.setView(echoViewCamera, viewFov, width, height);
      }
      if (fading.length) this.drawColored(fading, gl.TRIANGLES, gl.ONE_MINUS_SRC_ALPHA);
      this.drawWeaponContours(held, echoViewCamera, width, height, view.pulse);
      if (lines.length) {
        this.setGripPulse(view.pulse);
        this.drawColored(lines, gl.LINES);
        this.setGripPulse(null);
      }
    }
    if (warning > 0.015) this.drawHearingEdge(warning, time, width, height);
  }

  appendHeldSurface(buffer, mesh, body, light, opacity) {
    const reflectance = body.silhouette ? 0.245 : body.role === "optic" ? 0.187 :
      body.role === "barrel" ? 0.14 : 0.163;
    const strength = reflectance * (0.67 + 0.48 * light);
    const [r, g, b] = body.color.map((channel) => channel * strength);
    const {vertices} = mesh;
    for (const [i, j, k] of mesh.triangles) {
      const first = vertices[i], second = vertices[j], third = vertices[k];
      const ux = second[0] - first[0], uy = second[1] - first[1], uz = second[2] - first[2];
      const vx = third[0] - first[0], vy = third[1] - first[1], vz = third[2] - first[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const span = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (span < 0.000000001) continue;
      const shade = 0.48 + 0.56 * Math.abs(0.38 * nx + 0.78 * ny - 0.50 * nz) / span;
      const red = r * shade, green = g * shade, blue = b * shade;
      buffer.push(...first, red, green, blue, opacity, ...second, red, green, blue, opacity,
        ...third, red, green, blue, opacity);
    }
  }

  visibleWeaponPart(body, camera, slope, aspect) {
    const {sub, dot, length} = EchoWorld;
    const relative = sub(body.center, camera.position);
    const radius = length(body.size) * 0.5 + 0.08;
    const farEdge = dot(relative, camera.forward) + radius;
    return farEdge >= 0.055 && Math.abs(dot(relative, camera.right)) <= farEdge * slope * aspect + radius &&
      Math.abs(dot(relative, camera.up)) <= farEdge * slope + radius;
  }

  setView(camera, fov, width, height, flash = null) {
    const gl = this.gl;
    gl.useProgram(this.program);
    const focal = 1 / Math.tan(fov * Math.PI / 360);
    this.worldVisible = this.visibleSphere(camera, fov, width / height);
    this.setCamera(this.uniforms, camera, focal * height / width, focal);
    const [x, y, z] = flash ? flash.origin : [0, 0, 0];
    gl.uniform4f(this.uniforms.WhiteWave, x, y, z, flash ? flash.radius : -1);
  }

  drawWeaponContours(entries, camera, width, height, pulse = null) {
    if (!entries.length) return;
    const gl = this.gl;
    if (!pulse && !entries.some(({alpha}) => alpha > 0)) return;
    if (!this.hasStencil) {
      const lines = [];
      for (const {mesh, body, alpha} of entries) {
        this.appendSilhouette(lines, mesh, body.color, camera.position, () => alpha, Boolean(pulse));
      }
      this.setGripPulse(pulse);
      this.drawColored(lines, gl.LINES);
      this.setGripPulse(null);
      return;
    }
    const vertices = [];
    const batches = [];
    for (const {mesh, body, alpha} of entries) {
      const start = vertices.length / 7;
      for (const triangle of mesh.triangles) {
        for (const index of triangle) vertices.push(...mesh.vertices[index], ...body.color, alpha);
      }
      if (alpha > 0 || pulse) batches.push({start, count: vertices.length / 7 - start});
    }
    this.bindColored(vertices);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    // Each outlined piece uses its own mask. The pulse only reaches its projected rim.
    this.setGripPulse(pulse);
    gl.enable(gl.STENCIL_TEST);
    gl.clearStencil(0);
    gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    let tag = 0;
    for (const part of batches) {
      if (tag === 255) {
        gl.clear(gl.STENCIL_BUFFER_BIT);
        tag = 0;
      }
      tag += 1;
      gl.stencilFunc(gl.ALWAYS, tag, 0xff);
      gl.colorMask(false, false, false, false);
      gl.disable(gl.DEPTH_TEST);
      gl.drawArrays(gl.TRIANGLES, part.start, part.count);
      gl.colorMask(true, true, true, true);
      gl.enable(gl.DEPTH_TEST);
      gl.stencilFunc(gl.NOTEQUAL, tag, 0xff);
      for (const [x, y] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        gl.uniform2f(this.uniforms.PixelOffset, 2.4 * x / width, 2.4 * y / height);
        gl.drawArrays(gl.TRIANGLES, part.start, part.count);
      }
      gl.uniform2f(this.uniforms.PixelOffset, 0, 0);
    }
    gl.disable(gl.STENCIL_TEST);
    this.setGripPulse(null);
    gl.depthMask(true);
  }

  setGripPulse(pulse) {
    const gl = this.gl;
    if (pulse) {
      gl.uniform3fv(this.uniforms.GripA, pulse.points[0]);
      gl.uniform3fv(this.uniforms.GripB, pulse.points[1]);
    }
    gl.uniform2f(this.uniforms.GripWave, pulse?.radius ?? 0, pulse?.strength ?? 0);
  }

  drawOverexposed(entries, withWorld) {
    const solid = [];
    for (const {mesh} of entries) this.appendDepth(solid, mesh);
    this.drawSolidGeometry(solid, withWorld, true);
  }

  setCamera(uniforms, camera, lensX, lensY) {
    const gl = this.gl;
    gl.uniform3fv(uniforms.Eye, camera.position);
    gl.uniform3fv(uniforms.Right, camera.right);
    gl.uniform3fv(uniforms.Up, camera.up);
    gl.uniform3fv(uniforms.Forward, camera.forward);
    gl.uniform2f(uniforms.Lens, lensX, lensY);
  }

  setMenuScans(location, scans) {
    const slots = [0, 0, 0, -1, 0, 0, 0, -1, 0, 0, 0, -1];
    scans.forEach((scan, index) => slots.splice(index * 4, 4, ...scan));
    this.gl.uniform4fv(location, slots);
  }

  drawSolidGeometry(dynamicDepth, withWorld, color = false) {
    const gl = this.gl;
    // Normal echoes use these triangles as occluders. The overexposure wave shades their surfaces.
    gl.colorMask(color, color, color, color);
    gl.disable(gl.BLEND);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1, 1);
    gl.enableVertexAttribArray(this.position);
    gl.disableVertexAttribArray(this.tint);

    if (withWorld) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.depthBuffer);
      gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 0, 0);
      for (const {first, count, center, radius} of this.depthBatches) {
        if (this.worldVisible(center, radius)) gl.drawArrays(gl.TRIANGLES, first, count);
      }
      if (this.activeDepth.length) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuffer);
        gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, this.activeDepth.length / 3);
      }
    }
    if (dynamicDepth.length) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.movingBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(dynamicDepth), gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, dynamicDepth.length / 3);
    }

    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.colorMask(true, true, true, true);
  }

  bindColored(vertices) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.position);
    gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(this.tint);
    gl.vertexAttribPointer(this.tint, 4, gl.FLOAT, false, 28, 12);
  }

  drawColored(vertices, primitive, destination = this.gl.ONE) {
    const gl = this.gl;
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, destination);
    this.bindColored(vertices);
    gl.drawArrays(primitive, 0, vertices.length / 7);
    gl.depthMask(true);
  }
}


"use strict";

async function echoLineMaskTexture(gl, encoded) {
  const image = new Image();
  const loaded = new Promise((resolve) => {
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
  });
  image.src = "data:image/png;base64," + encoded;
  if (!(await loaded)) return null;
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);
  return texture;
}

class EchoSurfaceNormals {
  constructor(renderer, data) {
    this.renderer = renderer;
    this.gl = renderer.gl;
    this.samples = [];
    this.groups = [];
    this.edgeMasks = new Map();
    this.texturesReady = Promise.resolve();
    const gl = this.gl;
    if (!data?.edgeMasks || !gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision) return;
    this.vertexReceivers = data.vertexReceivers && gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) > 0;
    try {
      this.program = this.createProgram();
    } catch (error) {
      console.warn("Normal-map outlines unavailable:", error.message);
      return;
    }

    const boxes = new Map(EchoWorld.boxes.filter((box) => box.geometry).map((box) => [box.name, box]));
    this.stride = data.vertexStride ?? 12;
    this.samples = data.samples.map(([x, y, z, name, ...normal], index) => {
      const surface = [x, y, z];
      return {surface, center: surface, normal: normal.length ? normal : null, body: boxes.get(name), key: "normal:" + index};
    });
    this.groups = data.groups.map((group) => ({...group, ...renderer.enclosingSphere(group.bounds), body: boxes.get(group.body)}));
    this.uniforms = renderer.findUniforms(this.program,
      [...echoCameraUniforms, "EdgeMap", "EchoLevels", "LevelRows", "EdgeStrength", "Sense", "SenseStrength", "PositionScale",
        "SurfaceFill", "Tint", "MenuScans[0]"]);
    this.position = gl.getAttribLocation(this.program, "aPosition");
    this.uv = gl.getAttribLocation(this.program, "aUv");
    this.sample = gl.getAttribLocation(this.program, "aSample");

    this.geometry = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.geometry);
    if (data.vertexChunks) {
      const parts = globalThis.ECHO_MEETING_NORMAL_VERTICES;
      gl.bufferData(gl.ARRAY_BUFFER, data.vertexBytes, gl.STATIC_DRAW);
      let offset = 0;
      for (const encoded of parts) {
        const chunk = echoDecodeBytes(encoded);
        gl.bufferSubData(gl.ARRAY_BUFFER, offset, chunk);
        offset += chunk.length;
      }
      if (offset !== data.vertexBytes) throw new Error("会议室法线数据不完整");
    } else {
      gl.bufferData(gl.ARRAY_BUFFER, echoDecodeBytes(data.vertices), gl.STATIC_DRAW);
    }
    this.rows = Math.ceil(this.samples.length / 256);
    this.levels = new Uint8Array(this.rows * 256);
    this.lightTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lightTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 256, this.rows, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, this.levels);
    this.flatMask = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.flatMask);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 1, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, new Uint8Array([0]));
    this.texturesReady = Promise.all(Object.entries(data.edgeMasks).map(([name, source]) => this.loadMask(name, source)));
  }

  resolveReceivers() {
    const tolerance = 0.001;
    const barriers = EchoWorld.soundBarriers().map(({min, max}) => ({
      min: min.map((value) => value - tolerance), max: max.map((value) => value + tolerance),
    }));
    for (const sample of this.samples) {
      const {surface, normal} = sample;
      if (!normal) continue;
      const [x, y, z] = surface, [nx, ny, nz] = normal;
      let offset = 0.026;
      sample.disabled = true;
      while (offset <= 0.48) {
        const px = x + offset * nx, py = y + offset * ny, pz = z + offset * nz;
        let next = offset;
        for (const {min, max} of barriers) {
          if (px <= min[0] || px >= max[0] || py <= min[1] || py >= max[1] || pz <= min[2] || pz >= max[2]) continue;
          const exit = Math.min(
            nx ? ((nx > 0 ? max[0] : min[0]) - x) / nx : Infinity,
            ny ? ((ny > 0 ? max[1] : min[1]) - y) / ny : Infinity,
            nz ? ((nz > 0 ? max[2] : min[2]) - z) / nz : Infinity);
          next = Math.max(next, exit + 0.014);
        }
        if (next === offset) {
          sample.center = [px, py, pz];
          sample.disabled = false;
          break;
        }
        offset = next;
      }
    }
  }

  createProgram() {
    const projectedEcho = this.vertexReceivers ? "varying float vEcho;" : "varying vec2 vEchoUv;";
    const vertex = [
      "attribute vec3 aPosition;",
      "attribute vec2 aUv;",
      "attribute float aSample;",
      "uniform float uLevelRows, uPositionScale;",
      "varying vec3 vWorld;",
      "varying vec2 vUv;",
      projectedEcho,
      this.vertexReceivers ? "uniform sampler2D uEchoLevels;" : "",
      echoProjection,
      "void main() {",
      "  vWorld = aPosition * uPositionScale;",
      "  vUv = aUv / 4096.0;",
      "  vec2 echoUv = vec2((mod(aSample, 256.0) + 0.5) / 256.0, (floor(aSample / 256.0) + 0.5) / uLevelRows);",
      this.vertexReceivers ? "  vEcho = texture2D(uEchoLevels, echoUv).r;" : "  vEchoUv = echoUv;",
      "  gl_Position = project(vWorld);",
      "  gl_Position.z -= 0.000002 * gl_Position.w;",
      "}",
    ].join("\n");
    const fragment = [
      "precision highp float;",
      "uniform vec4 uSense;",
      "uniform float uSenseStrength, uEdgeStrength, uSurfaceFill;",
      "uniform sampler2D uEdgeMap, uEchoLevels;",
      "uniform vec3 uTint;",
      "varying vec3 vWorld;",
      "varying vec2 vUv;",
      projectedEcho,
      echoMenuScanFragment,
      "void main() {",
      this.vertexReceivers ? "  float echo = vEcho;" : "  float echo = texture2D(uEchoLevels, vEchoUv).r;",
      "  float sense = uSenseStrength * max(0.0, 1.0 - length(vWorld - uSense.xyz) / uSense.w);",
      "  float edge = texture2D(uEdgeMap, vUv).r;",
      "  float light = max(max(echo, sense), menuLight(vWorld));",
      "  float alpha = light * (uSurfaceFill + 0.64 * min(1.0, edge * uEdgeStrength));",
      "  if (alpha < 0.002) discard;",
      "  gl_FragColor = vec4(uTint, alpha);",
      "}",
    ].join("\n");
    return this.renderer.linkProgram(vertex, fragment);
  }

  async loadMask(name, encoded) {
    const texture = await echoLineMaskTexture(this.gl, encoded);
    if (texture) this.edgeMasks.set(name, texture);
    else console.warn("Unable to load outline mask " + name);
  }

  echoLevels(lights, footPower) {
    this.levels.fill(0);
    for (const {wave, elapsed, fade, fromFoot} of lights) {
      if (!wave.surfaces) continue;
      const {indices, arrivals, strength} = wave.surfaces;
      const gain = fromFoot ? footPower : 1;
      if (gain <= 0) continue;
      for (let slot = 0; slot < indices.length; slot += 1) {
        const index = indices[slot];
        if (elapsed < arrivals[index]) continue;
        const alpha = this.renderer.glow(elapsed - arrivals[index], strength[index], wave.profile, fade) * gain;
        this.levels[index] = Math.max(this.levels[index], Math.min(255, Math.round(alpha * 255)));
      }
    }
  }

  withinSense({bounds}, sense) {
    if (!sense) return false;
    const [x, y, z] = sense.origin;
    const dx = Math.max(0, bounds[0] - x, x - bounds[3]);
    const dy = Math.max(0, bounds[1] - y, y - bounds[4]);
    const dz = Math.max(0, bounds[2] - z, z - bounds[5]);
    return dx * dx + dy * dy + dz * dz < sense.range * sense.range;
  }

  draw(camera, fov, width, height, lights, footPower, sense, {scans = [], tint = [1, 1, 1]} = {}) {
    if (!this.program || !this.groups.length) return;
    this.echoLevels(lights, footPower);
    const gl = this.gl;
    const uniforms = this.uniforms;
    gl.useProgram(this.program);
    const focal = 1 / Math.tan(fov * Math.PI / 360);
    this.renderer.setCamera(uniforms, camera, focal * height / width, focal);
    gl.uniform1i(uniforms.EdgeMap, 0);
    gl.uniform1i(uniforms.EchoLevels, 1);
    gl.uniform3fv(uniforms.Tint, tint);
    this.renderer.setMenuScans(uniforms["MenuScans[0]"], scans);
    gl.uniform1f(uniforms.LevelRows, this.rows);
    const compact = this.stride === 12;
    gl.uniform1f(uniforms.PositionScale, compact ? 0.001 : 1);
    const [x, y, z] = sense?.origin ?? [0, 0, 0];
    gl.uniform4f(uniforms.Sense, x, y, z, sense?.range ?? 1);
    gl.uniform1f(uniforms.SenseStrength, sense?.strength ?? 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lightTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, this.rows, gl.LUMINANCE, gl.UNSIGNED_BYTE, this.levels);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.geometry);
    gl.enableVertexAttribArray(this.position);
    gl.enableVertexAttribArray(this.uv);
    gl.enableVertexAttribArray(this.sample);
    gl.vertexAttribPointer(this.position, 3, compact ? gl.SHORT : gl.FLOAT, false, this.stride, 0);
    gl.vertexAttribPointer(this.uv, 2, gl.SHORT, false, this.stride, compact ? 6 : 12);
    gl.vertexAttribPointer(this.sample, 1, gl.UNSIGNED_SHORT, false, this.stride, compact ? 10 : this.vertexReceivers ? 18 : 16);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    let bound = null;
    const visible = this.renderer.visibleSphere(camera, fov, width / height);
    for (const group of this.groups) {
      if ((group.body && !EchoWorld.active(group.body)) || !visible(group.center, group.radius)) continue;
      if (!scans.length && !this.withinSense(group, sense) && !group.samples.some((id) => this.levels[id] > 0)) continue;
      const texture = this.edgeMasks.get(group.texture) ?? this.flatMask;
      if (texture !== bound) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        bound = texture;
      }
      gl.uniform1f(uniforms.EdgeStrength, group.strength);
      gl.uniform1f(uniforms.SurfaceFill, group.texture ? 0.046 : 0.081);
      gl.drawArrays(gl.TRIANGLES, group.first, group.count);
    }
    gl.disableVertexAttribArray(this.uv);
    gl.disableVertexAttribArray(this.sample);
    gl.depthMask(true);
  }
}

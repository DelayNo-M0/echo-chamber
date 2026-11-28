"use strict";

const echoMenuHomeCamera = [4.85, 1.72, -7.98, 0.67, -0.20, 57];
const echoMenuEquipmentCamera = [8.62, 1.36, -6.36, 0.17, -0.32, 43];
const echoMenuPulseTint = [0.26, 0.38, 0.44];

class EchoMenuScene {
  constructor(renderer) {
    const {gl} = renderer;
    this.renderer = renderer;
    this.gl = gl;
    this.water = new EchoEndingWater(document.getElementById("menu-water"));
    this.scans = [];
    this.pointer = [0, 0];
    this.parallax = [0, 0];
    this.flight = 0;
    this.lastInput = null;
    this.lastFrame = null;
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.roomProgram();
    this.equipment = {mpx: this.prepareWeaponPreview()};
    for (const [name, batches] of Object.entries(globalThis.ECHO_MENU_EQUIPMENT ?? {})) {
      this.equipment[name] = this.prepareGearPreview(batches);
    }
    const visibleEdges = renderer.mapSegments.filter(({body}) => !body.equipmentProp);
    const propEdges = renderer.mapSegments.filter(({body}) => body.equipmentProp);
    const edges = new Float32Array(renderer.mapSegments.length * 6);
    visibleEdges.concat(propEdges).forEach(({from, to}, index) => {
      edges.set(from, index * 6);
      edges.set(to, index * 6 + 3);
    });
    this.edges = gl.createBuffer();
    this.edgeCount = edges.length / 3;
    this.equipmentEdgeCount = visibleEdges.length * 2;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edges);
    gl.bufferData(gl.ARRAY_BUFFER, edges, gl.STATIC_DRAW);
  }

  prepareWeaponPreview() {
    const position = [9.08, 0.822 + EchoWeapons.dropHeight("MPX"), -5.02];
    const item = {position, launch: position, yaw: Math.PI / 2 + 0.23, time: 0, weapon: EchoWeapons.loaded("MPX")};
    return EchoWeapons.droppedModel(item, EchoWorld.tuning.weaponDropTime)
      .filter((body) => body.animatedMesh?.hardSurface)
      .map((body) => ({body, alpha: 0.92}));
  }

  warmHome() {
    const {camera, fov} = this.view();
    this.render(camera, fov, this.renderer.resizeCanvas(), 0, null, [0, 0, 0], 0.13, [], 0);
    this.renderer.draw(null, [], [], 0);
  }

  prepareGearPreview(batches) {
    const {add, sub, cross, unit} = EchoWorld;
    const positionScale = 1 / (10000 * this.renderer.hardSurface.scale);
    const surfaces = [];
    for (const {vertices} of batches) {
      const raw = echoDecodeBytes(vertices);
      const points = new Int16Array(raw.buffer);
      const normalAt = new Map();
      const point = (i) => [points[i], points[i + 1], points[i + 2]];
      const keyAt = (i) => point(i).join(",");
      for (let i = 0; i < points.length; i += 9) {
        const a = point(i);
        const normal = cross(sub(point(i + 6), a), sub(point(i + 3), a));
        for (let corner = i; corner < i + 9; corner += 3) {
          const key = keyAt(corner);
          normalAt.set(key, add(normalAt.get(key) ?? [0, 0, 0], normal));
        }
      }
      const maxVertices = 65535;
      for (let start = 0; start < points.length; start += maxVertices * 3) {
        const count = Math.min(maxVertices, (points.length - start) / 3);
        const attributes = new Int16Array(count * 7);
        const indices = new Uint16Array(count);
        for (let i = 0; i < count; i += 1) {
          const offset = start + i * 3;
          const local = point(offset).map((axis) => Math.round(axis * positionScale));
          const normal = unit(normalAt.get(keyAt(offset))).map((axis) => Math.round(axis * 32767));
          attributes.set([...local, ...normal, 0], i * 7);
        }
        // The source pack swaps the Blender Y and Z axes.
        for (let i = 0; i < count; i += 3) {
          indices[i] = i;
          indices[i + 1] = i + 2;
          indices[i + 2] = i + 1;
        }
        surfaces.push({attributes, indices});
      }
    }
    const frame = EchoWorld.camera([9.18, 0.822, -5.25], 0, 0);
    const color = this.equipment.mpx[0]?.body.color ?? [1, 0.54, 0.13];
    return [{body: {frame, color, animatedMesh: {hardSurface: () => surfaces}}, alpha: 0.92}];
  }

  roomProgram() {
    const {renderer, gl} = this;
    const derivatives = gl.getExtension("OES_standard_derivatives");
    const program = renderer.linkProgram([
      "attribute vec3 aPosition;",
      "uniform vec3 uOrigin;",
      echoProjection,
      "varying mediump vec3 vWorld, vView;",
      "void main() { vWorld = aPosition + uOrigin; vView = uEye - vWorld; gl_Position = project(vWorld); }",
    ].join("\n"), [
      derivatives ? "#extension GL_OES_standard_derivatives : enable" : "",
      "precision mediump float;",
      "varying mediump vec3 vWorld, vView;",
      "uniform vec3 uTint, uHover;",
      "uniform vec2 uInverseSize;",
      "uniform float uEdge, uAmbient, uBeat, uAspect;",
      echoMenuScanFragment,
      "void main() {",
      "  vec2 screen = gl_FragCoord.xy * uInverseSize - uHover.xy;",
      "  float reveal = uAmbient + uHover.z * (1.0 - smoothstep(0.02, 0.44, length(screen * vec2(uAspect, 1.0))));",
      "  float scan = menuLight(vWorld);",
      "  vec3 direction = vView;",
      "  float fog = exp(-max(0.0, length(direction) - 0.7) * 0.135);",
      "  if (uEdge > 0.5) {",
      "    gl_FragColor = vec4(uTint * (0.30 + 0.70 * fog) * min(1.7, reveal + 1.26 * uBeat + 1.26 * scan), 1.0);",
      "    return;",
      "  }",
      derivatives ?
        "  vec3 facing = cross(dFdx(vWorld), dFdy(vWorld));\n" +
        "  vec3 normal = facing / max(length(facing), 0.00001);\n" +
        "  if (dot(normal, direction) < 0.0) normal = -normal;\n" +
        "  float weight = max(0.0, dot(normal, normalize(vec3(-0.35, 0.82, -0.45))));\n" +
        "  float rim = pow(1.0 - clamp(dot(normal, normalize(direction)), 0.0, 1.0), 2.5);" :
        "  float weight = 0.70;\n  float rim = 0.20;",
      "  vec3 shaded = uTint * (0.24 + 0.66 * weight + 0.26 * rim);",
      "  gl_FragColor = vec4(shaded * (0.29 + 0.71 * fog) * min(1.25, reveal + 0.64 * scan), 1.0);",
      "}",
    ].join("\n"));
    this.room = {program, position: gl.getAttribLocation(program, "aPosition"),
      uniforms: renderer.findUniforms(program,
        [...echoCameraUniforms, "Origin", "Tint", "Edge", "Ambient", "Hover", "InverseSize", "Beat", "Aspect", "MenuScans[0]"])};
  }

  clearPointer() {
    this.water.clear();
    this.water.canvas.hidden = true;
    this.lastInput = null;
  }

  reset() {
    this.pointer = [0, 0];
    this.parallax = [0, 0];
    this.flight = 0;
    this.clearPointer();
    this.scans.length = 0;
    this.lastView = null;
    this.lastFrame = null;
  }

  track(event, click = false) {
    const rect = this.renderer.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const {clamp} = EchoWorld;
    const x = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const y = clamp(1 - (event.clientY - rect.top) / rect.height, 0, 1);
    if (click) {
      const view = this.lastView ?? this.view();
      return this.scanAt(view.camera, view.fov, rect.width / rect.height, x, y);
    }
    const prior = this.lastInput;
    this.pointer = [x * 2 - 1, y * 2 - 1];
    this.lastInput = {x, y, clientX: event.clientX, clientY: event.clientY, time: performance.now() / 1000};
    if (!this.reducedMotion.matches) {
      this.water.canvas.hidden = false;
      this.water.stroke(prior?.clientX ?? event.clientX - 2, prior?.clientY ?? event.clientY, event.clientX, event.clientY);
    }
  }

  scanAt(camera, fov, aspect, x, y) {
    const {add, scale, unit} = EchoWorld;
    const slope = Math.tan(fov * Math.PI / 360);
    const direction = unit(add(camera.forward, add(
      scale(camera.right, (2 * x - 1) * aspect * slope), scale(camera.up, (2 * y - 1) * slope))));
    const depth = this.renderer.pickDistance(camera.position, direction);
    if (!Number.isFinite(depth)) return null;

    const {acoustics} = this.renderer;
    const point = add(camera.position, scale(direction, depth));
    let origin = point;
    // Collision proxies can extend a little beyond the actual clicked surface.
    for (let clearance = 0.035; clearance <= Math.min(depth - 0.008, 0.62); clearance += 0.045) {
      origin = add(point, scale(direction, -clearance));
      if (!acoustics.barriers.some(({min, max}) => origin.every((value, axis) => value >= min[axis] && value <= max[axis]))) break;
    }
    const wave = this.renderer.createWave(acoustics.emit(origin), performance.now() / 1000, "menu");
    const duration = wave.expires - wave.time;
    wave.time = performance.now() / 1000;
    wave.expires = wave.time + duration;
    wave.point = point;
    wave.pointer = [x, y];
    this.scans.push(wave);
    if (this.scans.length > 3) this.scans.shift();
    return wave;
  }

  view() {
    const smooth = this.flight * this.flight * (3 - 2 * this.flight);
    const [x, y, z, yaw, pitch, fov] = echoMenuHomeCamera.map((value, i) => value + (echoMenuEquipmentCamera[i] - value) * smooth);
    const [px, py] = this.parallax.map((axis) => axis * (1 - 0.50 * smooth));
    const camera = EchoWorld.camera([x + Math.cos(yaw) * px * 0.18, y + py * 0.09, z - Math.sin(yaw) * px * 0.18],
      yaw + px * 0.071, pitch + py * 0.044);
    return {camera, fov};
  }

  draw(dt, page, preview) {
    const time = performance.now() / 1000;
    this.scans = this.scans.filter(({expires}) => time < expires);
    const target = Number(page === "equipment");
    const active = page === "home" || page === "equipment";
    const reduced = this.reducedMotion.matches;
    const ease = reduced ? 1 : 1 - Math.exp(-5.6 * dt);
    if (Math.abs(target - this.flight) < 0.001) this.flight = target;
    else this.flight += (target - this.flight) * ease;
    this.parallax = this.parallax.map((position, axis) => {
      const desired = active && !reduced ? this.pointer[axis] : 0;
      return Math.abs(desired - position) < 0.001 ? desired : position + (desired - position) * ease;
    });

    const {camera, fov} = this.view();
    this.lastView = {camera, fov};
    const beat = this.music?.pulse() ?? 0;
    const input = this.lastInput;
    const fade = active && input ? Math.max(0, 1 - (time - input.time) / 0.95) ** 1.5 : 0;
    const hover = [input?.x ?? 0, input?.y ?? 0, 0.73 * fade];
    const quietPage = page === "settings" || page === "achievements";
    const ambient = page === "equipment" ? 0.85 : quietPage ? 0.46 : this.flight * 0.42;
    if (fade === 0 && ambient === 0 && beat < 0.003 && this.scans.length === 0) {
      this.renderer.draw(null, [], [], 0);
      this.lastFrame = null;
      return;
    }

    const size = this.renderer.resizeCanvas();
    const stamp = [page, preview, this.flight, ...this.parallax, Math.round(fade * 64), Math.round(beat * 64),
      size.width, size.height].join("/");
    if (!this.scans.length && stamp === this.lastFrame && !this.renderer.black) return;
    this.lastFrame = stamp;
    this.render(camera, fov, size, ambient, this.flight > 0.62 ? preview : null, hover, beat,
      this.renderer.waveLights(this.scans, time), time);
  }

  drawPause(camera, fov) {
    const size = this.renderer.resizeCanvas();
    const stamp = ["pause", ...camera.position, ...camera.forward, size.width, size.height].join("/");
    if (stamp === this.lastFrame && !this.renderer.black) return;
    this.lastFrame = stamp;
    this.render(camera, fov, size, 0.78, null, [0, 0, 0], 0, [], 0);
  }

  render(camera, fov, {width, height}, ambient, equipment, hover, beat, lights, time) {
    const {renderer, gl, room} = this;
    const lens = 1 / Math.tan(fov * Math.PI / 360);
    renderer.black = false;
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(room.program);
    renderer.setCamera(room.uniforms, camera, lens * height / width, lens);
    gl.uniform1f(room.uniforms.Aspect, width / height);
    gl.uniform2f(room.uniforms.InverseSize, 1 / width, 1 / height);
    gl.uniform1f(room.uniforms.Ambient, ambient);
    gl.uniform3fv(room.uniforms.Hover, hover);
    gl.uniform1f(room.uniforms.Beat, beat);
    const hideProps = Boolean(equipment);
    const scans = hideProps ? [] : lights.map(({wave, elapsed}) => [...wave.field.source, elapsed]);
    renderer.setMenuScans(room.uniforms["MenuScans[0]"], scans);
    gl.enableVertexAttribArray(room.position);
    gl.uniform3fv(room.uniforms.Origin, [0, 0, 0]);
    const draw = (buffer, count, mode, color, first = 0) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(room.position, 3, gl.FLOAT, false, 0, 0);
      gl.uniform3fv(room.uniforms.Tint, color);
      gl.uniform1f(room.uniforms.Edge, Number(mode === gl.LINES));
      gl.drawArrays(mode, first, count);
    };
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1, 1);
    const walls = [0.205, 0.255, 0.285];
    const visible = renderer.visibleSphere(camera, fov, width / height);
    for (const {first, count, center, radius, equipmentProp} of renderer.depthBatches) {
      if (visible(center, radius) && !(hideProps && equipmentProp)) draw(renderer.depthBuffer, count, gl.TRIANGLES, walls, first);
    }
    if (renderer.activeDepth.length) draw(renderer.solidBuffer, renderer.activeDepth.length / 3, gl.TRIANGLES, walls);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.depthMask(false);
    draw(this.edges, hideProps ? this.equipmentEdgeCount : this.edgeCount, gl.LINES, echoMenuPulseTint);
    gl.depthMask(true);
    gl.disableVertexAttribArray(room.position);
    const preview = this.equipment[equipment];
    if (preview) {
      renderer.hardSurface.draw(preview, camera, fov, width, height);
      renderer.hardSurface.draw(preview, camera, fov, width, height, {outline: true});
    }
    if (scans.length) {
      renderer.surfaceNormals.draw(camera, fov, width, height, [], 1, null, {scans, tint: echoMenuPulseTint});
      const lines = [];
      renderer.appendFloor(lines, lights, time, 1, null, echoMenuPulseTint);
      renderer.setView(camera, fov, width, height);
      if (lines.length) renderer.drawColored(lines, gl.LINES);
    }
  }
}

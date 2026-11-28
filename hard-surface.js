"use strict";

class EchoHardSurface {
  constructor(renderer) {
    const gl = renderer.gl;
    this.renderer = renderer;
    this.gl = gl;
    this.buffers = new WeakMap();
    this.cpuMeshes = new WeakMap();
    this.scale = 1 / (globalThis.ECHO_CHARACTER_MOTION?.quantize ?? 8192);
    this.program = renderer.linkProgram([
      "attribute vec3 aLocal, aNormal;",
      "attribute float aSlide;",
      "uniform mat3 uMount;",
      "uniform vec3 uOrigin, uSlide;",
      "uniform float uScale;",
      "uniform mediump float uOutline;",
      "uniform vec2 uPixel;",
      "varying mediump vec3 vNormal, vWorld, vView;",
      echoProjection,
      "void main() {",
      "  vWorld = uOrigin + uMount * (aLocal * uScale + aSlide * uSlide);",
      "  vNormal = uMount * aNormal;",
      "  vView = uEye - vWorld;",
      "  vec4 clip = project(vWorld);",
      "  if (uOutline > 0.0) {",
      "    vec2 rim = vec2(dot(vNormal, uRight), dot(vNormal, uUp));",
      "    clip.xy += rim / max(0.20, length(rim)) * uPixel * clip.w;",
      "    clip.z += 0.00011 / max(0.055, clip.w);",
      "  }",
      "  gl_Position = clip;",
      "}",
    ].join("\n"), [
      "precision mediump float;",
      "uniform vec3 uTint, uKey, uGripA, uGripB;",
      "uniform vec4 uWhiteWave;",
      "uniform vec2 uPulse;",
      "uniform float uLight, uOpacity, uMetal, uOutline;",
      "varying mediump vec3 vNormal, vWorld, vView;",
      "void main() {",
      "  if (uWhiteWave.w >= 0.0) {",
      "    float amount = smoothstep(-1.08, 0.20, uWhiteWave.w - length(vWorld - uWhiteWave.xyz));",
      "    gl_FragColor = vec4(vec3(0.85, 0.884, 0.922) * amount, 1.0);",
      "    return;",
      "  }",
      "  if (uOutline > 0.0) {",
      "    float distanceToGrip = min(length(vWorld - uGripA), length(vWorld - uGripB));",
      "    float spread = (distanceToGrip - uPulse.x) / 0.024;",
      "    float glow = exp(-spread * spread) * uPulse.y;",
      "    gl_FragColor = vec4(uTint, min(1.0, uLight + glow) * uOpacity);",
      "    return;",
      "  }",
      "  if (uLight < 0.012) { gl_FragColor = vec4(0.0); return; }",
      "  vec3 view = normalize(vView);",
      "  vec3 normal = normalize(vNormal);",
      "  if (dot(view, normal) < 0.0) normal = -normal;",
      "  float diffuse = max(0.0, dot(normal, uKey));",
      "  float specular = pow(max(0.0, dot(normal, normalize(uKey + view))), mix(15.0, 44.0, uMetal));",
      "  float rim = pow(1.0 - clamp(dot(normal, view), 0.0, 1.0), 3.0);",
      "  float brightness = 0.68 + 0.52 * uLight;",
      "  vec3 paint = uTint * (0.048 + 0.20 * diffuse + 0.041 * rim);",
      "  vec3 steel = mix(uTint * 0.43, vec3(0.54, 0.68, 0.82), 0.55) * specular * mix(0.07, 0.25, uMetal);",
      "  gl_FragColor = vec4((paint + steel) * brightness, uOpacity);",
      "}",
    ].join("\n"));
    this.attributes = ["aLocal", "aNormal", "aSlide"].map((name) => gl.getAttribLocation(this.program, name));
    this.uniforms = renderer.findUniforms(this.program, [...echoCameraUniforms, "Mount", "Origin", "Slide", "Scale", "Outline",
      "Pixel", "Tint", "Key", "GripA", "GripB", "WhiteWave", "Pulse", "Light", "Opacity", "Metal"]);
  }

  upload(mesh) {
    if (!this.buffers.has(mesh)) {
      const gl = this.gl;
      const parts = mesh.hardSurface().map(({attributes, indices}) => {
        const vertices = gl.createBuffer();
        const triangles = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
        gl.bufferData(gl.ARRAY_BUFFER, attributes, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triangles);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
        return {vertices, triangles, count: indices.length};
      });
      this.buffers.set(mesh, parts);
    }
    return this.buffers.get(mesh);
  }

  geometry(mesh) {
    if (!this.cpuMeshes.has(mesh)) {
      const vertices = [], triangles = [], weights = [];
      for (const {attributes, indices} of mesh.hardSurface()) {
        const offset = vertices.length;
        for (let i = 0; i < attributes.length; i += 7) {
          vertices.push([attributes[i] * this.scale, attributes[i + 1] * this.scale, attributes[i + 2] * this.scale]);
          weights.push(Math.round(attributes[i + 6] * 65535 / 32767));
        }
        for (let i = 0; i < indices.length; i += 3) {
          triangles.push([indices[i] + offset, indices[i + 1] + offset, indices[i + 2] + offset]);
        }
      }
      this.cpuMeshes.set(mesh, {vertices, triangles, slideWeights: weights, meters: true, edges: []});
    }
    return this.cpuMeshes.get(mesh);
  }

  draw(entries, camera, fov, width, height, {outline = false, pulse = null, flash = null} = {}) {
    if (!entries.length) return;
    const gl = this.gl;
    const u = this.uniforms;
    const {add, scale, unit} = EchoWorld;
    const lens = 1 / Math.tan(fov * Math.PI / 360);
    const key = unit(add(add(scale(camera.right, 0.48), scale(camera.up, 0.76)), scale(camera.forward, -0.44)));
    const origin = flash ? flash.origin : [0, 0, 0];
    gl.useProgram(this.program);
    this.renderer.setCamera(u, camera, lens * height / width, lens);
    gl.uniform1f(u.Scale, this.scale);
    gl.uniform1f(u.Outline, Number(outline));
    gl.uniform2f(u.Pixel, 2.35 / width, 2.35 / height);
    gl.uniform3fv(u.Key, key);
    gl.uniform4f(u.WhiteWave, ...origin, flash ? flash.radius : -1);
    gl.uniform2f(u.Pulse, pulse?.radius ?? 0, pulse?.strength ?? 0);
    if (pulse) {
      gl.uniform3fv(u.GripA, pulse.points[0]);
      gl.uniform3fv(u.GripB, pulse.points[1]);
    }
    if (outline) {
      gl.enable(gl.CULL_FACE);
      gl.frontFace(gl.CW);
      gl.cullFace(gl.FRONT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
    } else {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1, 1);
    }
    const [position, normal, slide] = this.attributes;
    for (const index of this.attributes) gl.enableVertexAttribArray(index);
    for (const {body, alpha} of entries) {
      if (outline && alpha <= 0.012 && !pulse) continue;
      const opacity = flash ? 1 : body.viewOpacity ?? 1;
      const visible = Boolean(flash) || alpha > 0.012;
      if (!outline) {
        gl.colorMask(visible, visible, visible, visible);
        gl.depthMask(opacity > 0.27);
        if (opacity < 1) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        } else gl.disable(gl.BLEND);
      }
      const {position: anchor, right, up, forward} = body.frame;
      gl.uniformMatrix3fv(u.Mount, false, [...right, ...up, ...forward]);
      gl.uniform3fv(u.Origin, anchor);
      gl.uniform3fv(u.Slide, body.slideOffset ?? [0, 0, 0]);
      gl.uniform3fv(u.Tint, body.color);
      gl.uniform1f(u.Light, alpha);
      gl.uniform1f(u.Opacity, opacity);
      gl.uniform1f(u.Metal, ["grip", "stock", "magazine", "spare-magazine"].includes(body.component) ? 0.28 : 1);
      for (const part of this.upload(body.animatedMesh)) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.vertices);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.triangles);
        gl.vertexAttribPointer(position, 3, gl.SHORT, false, 14, 0);
        gl.vertexAttribPointer(normal, 3, gl.SHORT, true, 14, 6);
        gl.vertexAttribPointer(slide, 1, gl.SHORT, true, 14, 12);
        gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_SHORT, 0);
      }
    }
    for (const index of this.attributes) gl.disableVertexAttribArray(index);
    gl.disable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);
    gl.cullFace(gl.BACK);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
  }
}

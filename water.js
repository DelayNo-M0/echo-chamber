"use strict";

const EchoWater = (() => {
  const spacing = 0.75;
  const floorY = 0.02;
  const [minX, minZ, maxX, maxZ] = EchoWorld.bounds;
  const startX = Math.ceil(minX / spacing) * spacing;
  const startZ = Math.ceil(minZ / spacing) * spacing;
  const columns = Math.floor((maxX - startX) / spacing) + 1;
  const rows = Math.floor((maxZ - startZ) / spacing) + 1;
  const points = [];
  const edges = [];
  const cells = [];
  const floor = [];
  const floorTiles = EchoWorld.boxes.filter(({role}) => role === "floor" || role === "threshold");

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = startX + column * spacing;
      const z = startZ + row * spacing;
      points.push([x, floorY, z]);
      floor.push(EchoWorld.onFloor(x, z));
    }
  }
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column;
      if (!floor[index]) continue;
      const right = column + 1 < columns && floor[index + 1];
      const below = row + 1 < rows && floor[index + columns];
      if (right) edges.push([index, index + 1]);
      if (below) edges.push([index, index + columns]);
      if (right && below && floor[index + columns + 1]) {
        cells.push([index, index + 1, index + 1 + columns, index + columns]);
      }
    }
  }

  const ringDirections = Array.from({length: 40}, (_, index) => {
    const angle = index * Math.PI * 2 / 40;
    return [Math.cos(angle), Math.sin(angle)];
  });
  const white = [1, 1, 1];
  const impactBands = [[0, 1, 0.90], [0.074, 0.94, 0.55], [0.158, 0.87, 0.32]];
  const surfaceBands = [[0, 1.18, 0.52]];

  function contour(append, arrivals, surfaceTime, maxJump, alpha) {
    const color = [1, 1, 1];
    for (const cell of cells) {
      const intersections = [];
      for (let i = 0; i < 4; i += 1) {
        const a = cell[i];
        const b = cell[(i + 1) % 4];
        const first = arrivals[a];
        const second = arrivals[b];
        if ((first <= surfaceTime) === (second <= surfaceTime) || Math.abs(second - first) > maxJump) continue;
        const t = (surfaceTime - first) / (second - first);
        const pa = points[a];
        const pb = points[b];
        intersections.push([pa[0] + (pb[0] - pa[0]) * t, floorY + 0.004, pa[2] + (pb[2] - pa[2]) * t]);
      }
      for (let i = 0; i + 1 < intersections.length; i += 2) {
        append(intersections[i], intersections[i + 1], color, alpha);
      }
    }
  }

  function appendCrests(append, wave, time, brightness = 1) {
    const {profile} = wave;
    if (profile.groundHeight !== undefined) return;
    for (const [lag, intensity] of [[0.011, 0.75], [0.0335, 0.29]]) {
      const elapsed = time - wave.time - lag;
      const reach = elapsed * profile.speed;
      if (reach <= 0 || reach >= profile.range) continue;
      const alpha = brightness * intensity * profile.strength * Math.min(reach / 0.80, 1) * (1 - reach / profile.range * 0.72);
      contour(append, wave.floor.arrivals, elapsed, spacing * 1.9 / profile.speed, alpha);
    }
  }

  function lightGridNear(light, position, radius, alpha) {
    const x = (position[0] - startX) / spacing;
    const z = (position[2] - startZ) / spacing;
    const reach = radius / spacing;
    for (let row = Math.max(0, Math.ceil(z - reach)); row <= Math.min(rows - 1, z + reach); row += 1) {
      for (let column = Math.max(0, Math.ceil(x - reach)); column <= Math.min(columns - 1, x + reach); column += 1) {
        const falloff = Math.max(0, 1 - ((column - x) ** 2 + (row - z) ** 2) / (reach * reach));
        const index = row * columns + column;
        if (!floor[index]) continue;
        light[index] = Math.max(light[index], alpha * falloff * falloff);
      }
    }
  }

  function createImpact(position, normal, time, surface = null, {airWall = false} = {}) {
    const {add, sub, dot, unit, cross} = EchoWorld;
    const axis = Math.abs(normal[1]) > 0.91 ? [0, 0, 1] : [0, 1, 0];
    const tangent = unit(cross(axis, normal));
    const padding = normal.map((value) => 0.002 + Math.abs(value) * 0.062);
    const ground = normal[1] > 0.95 &&
      (surface ? surface.role === "floor" || surface.role === "threshold" : Math.abs(position[1]) < 0.08);
    const bounds = surface && !ground ? {min: sub(surface.min, padding), max: add(surface.max, padding)} : null;
    return {position, normal, tangent, crosswise: cross(normal, tangent), bounds, ground, airWall, time,
      phase: time * 31 + dot(position, [1.19, 0.73, 2.51])};
  }

  function impactRipples(hits, time, ripples) {
    for (const hit of hits) {
      const age = time - hit.time;
      const full = hit.ground || hit.airWall;
      const duration = full ? 0.56 : 0.24;
      const reach = full ? 1.21 : 0.33;
      const profile = full ? impactBands : surfaceBands;
      const bands = [];
      for (const [delay, speed, intensity] of profile) {
        const elapsed = age - delay;
        if (elapsed <= 0 || elapsed >= duration) continue;
        const radius = 0.047 + reach * (1 - Math.exp(-3.74 * elapsed * speed));
        const alpha = intensity * Math.min(elapsed / 0.038, 1) * Math.pow(1 - elapsed / duration, 1.48);
        bands.push({radius, alpha, width: 0.055 + elapsed * 0.102});
      }
      if (bands.length) ripples.push({hit, bands});
    }
  }

  function ripples(hits, footprints, time, footPower, patrolFootPower = footPower) {
    const active = [];
    impactRipples(hits, time, active);
    for (const print of footprints) {
      const age = time - print.time;
      if (age < 0 || age >= 0.77) continue;
      const quiet = print.quiet ? 0.43 : 1;
      const power = print.local ? footPower : patrolFootPower;
      const bands = [];
      for (const [lag, speed, strength] of [[0, 1.14, 0.53], [0.092, 0.91, 0.31]]) {
        const t = age - lag;
        if (t < 0 || t >= 0.67) continue;
        const radius = 0.056 + t * speed * (print.quiet ? 0.72 : 1);
        const alpha = strength * quiet * power * Math.min(t / 0.065, 1) * Math.pow(1 - t / 0.67, 1.42);
        if (alpha > 0.009) bands.push({radius, alpha, width: 0.045 + t * 0.067});
      }
      if (bands.length) {
        const [x, y, z] = print.position;
        active.push({hit: createImpact([x, y + 0.004, z], [0, 1, 0], print.time, {role: "floor"}), bands});
      }
    }
    return active;
  }

  function appendSurfaceLine(append, a, b, alpha, bounds) {
    if (!bounds) {
      append(a, b, white, alpha);
      return;
    }
    const {add, sub, scale, rayBox} = EchoWorld;
    const delta = sub(b, a);
    const enter = rayBox(a, delta, bounds, 0, 1);
    if (enter === Infinity) return;
    const leave = 1 - rayBox(b, scale(delta, -1), bounds, 0, 1);
    if (leave <= enter + 0.000001) return;
    append(add(a, scale(delta, enter)), add(a, scale(delta, leave)), white, alpha);
  }

  function surfacePoint(hit, u, v, lift) {
    const {add, scale} = EchoWorld;
    return add(hit.position, add(add(scale(hit.tangent, u), scale(hit.crosswise, v)), scale(hit.normal, lift)));
  }

  function appendRipple(append, {hit, bands}) {
    const tiles = hit.ground ? groundTiles(hit, Math.max(...bands.map(({radius}) => radius))) : [];
    for (const {radius, alpha} of bands) {
      const vertices = ringDirections.map(([x, y]) => surfacePoint(hit, x * radius, y * radius, 0.016));
      for (let index = 0; index < vertices.length; index += 1) {
        const a = vertices[index];
        const b = vertices[(index + 1) % vertices.length];
        if (!hit.ground) {
          appendSurfaceLine(append, a, b, alpha, hit.bounds);
          continue;
        }
        for (const {min, max} of tiles) {
          const height = max[1] + 0.016;
          appendSurfaceLine(append, [a[0], height, a[2]], [b[0], height, b[2]], alpha,
            {min, max: [max[0], height, max[2]]});
        }
      }
    }
  }

  function groundTiles(hit, extent) {
    const [x, , z] = hit.position;
    return floorTiles.filter(({min, max}) =>
      min[0] < x + extent && max[0] > x - extent && min[2] < z + extent && max[2] > z - extent);
  }

  function opticalPatch({hit, bands}) {
    const {sub, dot} = EchoWorld;
    const extent = Math.max(...bands.map(({radius, width}) => radius + width * 2.55));
    if (hit.ground) {
      const [x, , z] = hit.position;
      const vertices = [];
      for (const {min, max} of groundTiles(hit, extent)) {
        const left = Math.max(min[0], x - extent), right = Math.min(max[0], x + extent);
        const bottom = Math.max(min[2], z - extent), top = Math.min(max[2], z + extent);
        const vertex = (px, pz) => {
          const point = [px, max[1] + 0.012, pz];
          const delta = sub(point, hit.position);
          return [...point, dot(delta, hit.tangent), dot(delta, hit.crosswise)];
        };
        const a = vertex(left, bottom), b = vertex(right, bottom);
        const c = vertex(right, top), d = vertex(left, top);
        vertices.push(...a, ...b, ...c, ...a, ...c, ...d);
      }
      return {extent, vertices};
    }
    const interval = (axis) => {
      if (!hit.bounds) return [-extent, extent];
      const min = dot(sub(hit.bounds.min, hit.position), axis);
      const max = dot(sub(hit.bounds.max, hit.position), axis);
      return [Math.max(-extent, Math.min(min, max)), Math.min(extent, Math.max(min, max))];
    };
    const [left, right] = interval(hit.tangent);
    const [bottom, top] = interval(hit.crosswise);
    const vertex = (x, y) => [...surfacePoint(hit, x, y, 0.012), x, y];
    const a = vertex(left, bottom);
    const b = vertex(right, bottom);
    const c = vertex(right, top);
    const d = vertex(left, top);
    return {extent, vertices: [...a, ...b, ...c, ...a, ...c, ...d]};
  }

  function appendSpray(append, print, time, visibility = 1) {
    const age = time - print.time;
    if (age < 0 || age >= 0.27) return;
    const [x, y, z] = print.position;
    const quiet = (print.quiet ? 0.43 : 1) * visibility;
    const progress = age / 0.27;
    const radius = 0.089 + progress * 0.25;
    const height = y + 0.027 + Math.sin(Math.PI * progress) * 0.12;
    const alpha = quiet * 0.42 * (1 - progress) * Math.min(progress * 4, 1);
    for (let i = 1; i < ringDirections.length; i += 6) {
      const [dx, dz] = ringDirections[i];
      append([x + dx * radius, height, z + dz * radius],
        [x + dx * (radius + 0.044), height + 0.021, z + dz * (radius + 0.044)], white, alpha);
    }
  }

  return {points, edges, appendCrests, lightGridNear, createImpact, ripples, appendRipple, opticalPatch, appendSpray};
})();

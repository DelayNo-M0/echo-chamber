"use strict";

const EchoHitStains = (() => {
  const {add, scale, dot, unit, clamp, castBarrier, impactNormal} = EchoWorld;
  const limit = 96;
  const red = [0.79, 0.040, 0.075];

  function surfaceFaces(mapDepth, position, axis, horizontal, vertical) {
    const faces = [];
    const x = position[horizontal], y = position[vertical], z = position[axis];
    for (let i = 0; i < mapDepth.length; i += 9) {
      const az = mapDepth[i + axis], bz = mapDepth[i + 3 + axis], cz = mapDepth[i + 6 + axis];
      if (Math.max(Math.abs(az - z), Math.abs(bz - z), Math.abs(cz - z)) > 0.21) continue;
      const ax = mapDepth[i + horizontal] - x, bx = mapDepth[i + 3 + horizontal] - x, cx = mapDepth[i + 6 + horizontal] - x;
      const ay = mapDepth[i + vertical] - y, by = mapDepth[i + 3 + vertical] - y, cy = mapDepth[i + 6 + vertical] - y;
      if (Math.min(ax, bx, cx) > 0.8 || Math.max(ax, bx, cx) < -0.8 ||
          Math.min(ay, by, cy) > 0.8 || Math.max(ay, by, cy) < -0.8) continue;
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 0.000001) continue;
      const dx = ((bz - az) * (cy - ay) - (cz - az) * (by - ay)) / area;
      const dy = ((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / area;
      if (Math.abs(dx) + Math.abs(dy) > 0.28) continue;
      const plane = az - dx * ax - dy * ay;
      const corners = area > 0 ? [[ax, ay], [bx, by], [cx, cy]] : [[ax, ay], [cx, cy], [bx, by]];
      const sides = corners.map(([u, v], j) => {
        const [nextU, nextV] = corners[(j + 1) % 3];
        return ([px, py]) => (nextU - u) * (py - v) - (nextV - v) * (px - u);
      });
      faces.push({plane, dx, dy, sides});
    }
    return faces;
  }

  function clip(polygon, sides) {
    for (const side of sides) {
      if (polygon.length === 0) return polygon;
      const clipped = [];
      let prior = polygon[polygon.length - 1];
      let from = side(prior);
      for (const point of polygon) {
        const to = side(point);
        if ((from < 0) !== (to < 0)) {
          const t = from / (from - to);
          clipped.push([prior[0] + (point[0] - prior[0]) * t, prior[1] + (point[1] - prior[1]) * t]);
        }
        if (to >= 0) clipped.push(point);
        prior = point;
        from = to;
      }
      polygon = clipped;
    }
    return polygon;
  }

  function pattern(center, direction, size, seed) {
    let state = seed >>> 0;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    const triangles = [];
    function blot(x, y, radius, angle, stretch, corners, irregularity) {
      const cosine = Math.cos(angle), sine = Math.sin(angle);
      const perimeter = Array.from({length: corners}, (_, i) => {
        const a = Math.PI * 2 * (i + random() * 0.4) / corners;
        const length = radius * (1 - irregularity * random());
        const u = Math.cos(a) * length * stretch, v = Math.sin(a) * length;
        return [x + u * cosine - v * sine, y + u * sine + v * cosine];
      });
      for (let i = 0; i < corners; i += 1) {
        triangles.push([[x, y], perimeter[i], perimeter[(i + 1) % corners]]);
      }
    }
    const [x, y] = center;
    const lead = Math.cos(direction), lift = Math.sin(direction);
    blot(x, y, size * 0.58, direction, 1.70, 29, 0.71);
    blot(x + lead * size * 0.50, y + lift * size * 0.50, size * 0.30, direction + 0.55, 2.05, 17, 0.54);
    for (let i = 0; i < 19; i += 1) {
      const ahead = i < 13;
      const angle = direction + (ahead ? (random() - 0.5) * 2.45 : random() * Math.PI * 2);
      const reach = size * (0.63 + random() * (ahead ? 1.67 : 0.84));
      blot(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach,
        size * (0.023 + 0.102 * random()), angle, 1.24 + random() * 1.37, 8, 0.46);
    }
    return triangles;
  }

  function projectStain(origin, direction, time, mapDepth, role, size, spray) {
    const floor = role === "floor";
    const {surface, distance} = castBarrier(origin, direction, floor ? 3.15 : 5.2, 0.001);
    if (surface?.role !== role) return null;
    const guessed = add(origin, scale(direction, distance));
    const normal = impactNormal(surface, guessed, direction);
    const axis = floor ? 1 : normal[0] !== 0 ? 0 : 2;
    const horizontal = floor ? 0 : 2 - axis;
    const vertical = floor ? 2 : 1;
    if (Math.abs(normal[axis]) < 0.9 || Math.abs(direction[axis]) < 0.16) return null;
    const faces = surfaceFaces(mapDepth, guessed, axis, horizontal, vertical);
    let alignment = null;
    let closest = 0.20;
    for (const face of faces) {
      const {plane, dx, dy} = face;
      const approach = direction[axis] - dx * direction[horizontal] - dy * direction[vertical];
      if (Math.abs(approach) < 0.08) continue;
      const offset = (plane - guessed[axis]) / approach;
      if (Math.abs(offset) > 0.20 || offset >= closest || distance + offset < 0) continue;
      const point = [direction[horizontal] * offset, direction[vertical] * offset];
      if (face.sides.some((side) => side(point) < -0.000002)) continue;
      alignment = {face, point};
      closest = offset;
    }
    if (!alignment) return null;
    const {face: primary, point} = alignment;
    const position = add(guessed, add(scale(direction, closest), scale(normal, 0.012)));
    const seed = Math.round(time * 1447 + dot(position, [2089, -1699, 1031]));
    const angle = Math.atan2(spray[vertical], spray[horizontal]);
    const marks = pattern(point, angle, size * (floor ? 1 : Math.min(1.45, 1 + distance * 0.12)), seed);
    const vertices = [];
    for (const face of faces) {
      const {plane, dx, dy, sides} = face;
      if (Math.abs(plane - primary.plane) > 0.012 || Math.abs(dx - primary.dx) + Math.abs(dy - primary.dy) > 0.056) continue;
      const project = ([u, v]) => {
        const projected = [0, 0, 0];
        projected[horizontal] = guessed[horizontal] + u;
        projected[vertical] = guessed[vertical] + v;
        projected[axis] = plane + dx * u + dy * v + normal[axis] * 0.003;
        return projected;
      };
      for (const mark of marks) {
        const polygon = clip(mark, sides);
        for (let i = 2; i < polygon.length; i += 1) {
          vertices.push(project(polygon[0]), project(polygon[i - 1]), project(polygon[i]));
        }
      }
    }
    return vertices.length ? {position, time, vertices, role} : null;
  }

  function create(contact, direction, time, mapDepth) {
    const level = clamp((0.83 - contact[1]) / 0.68, 0, 1);
    const horizontal = unit([direction[0], 0, direction[2]]);
    const wall = projectStain(add(contact, scale(direction, 0.026)), direction,
      time, mapDepth, "wall", 0.16 + (1 - level) * 0.028, direction);
    const base = [contact[0], Math.max(0.075, contact[1]), contact[2]];
    const behind = add(base, scale(horizontal, 0.10 + level * 0.12));
    const fall = unit(add(scale(horizontal, 0.54 + level * 0.36), [0, -1, 0]));
    const extent = 0.105 + 0.13 * level + (wall ? 0 : 0.035);
    const floor = projectStain(behind, fall, time, mapDepth, "floor", extent, horizontal) ??
      projectStain(base, [0, -1, 0], time, mapDepth, "floor", extent, horizontal);
    return [wall, floor].filter(Boolean);
  }

  function append(buffer, stains, time, eye, lightAt) {
    for (const stain of stains) {
      if (EchoWorld.distance(stain.position, eye) > 20) continue;
      const age = time - stain.time;
      const fresh = age >= 0 ? 0.76 * Math.max(0, 1 - age / 1.15) : 0;
      const alpha = Math.min(0.93, Math.max(fresh, 0.72 * lightAt(stain.position)));
      if (alpha < 0.025) continue;
      for (const point of stain.vertices) buffer.push(...point, ...red, alpha * (stain.role === "floor" ? 0.84 : 1));
    }
  }

  return {create, append, limit};
})();

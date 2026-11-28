"use strict";

function echoDecodeBytes(encoded) {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(encoded);
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const EchoWorld = (() => {
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const scale = (v, factor) => [v[0] * factor, v[1] * factor, v[2] * factor];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const length = (v) => Math.hypot(v[0], v[1], v[2]);
  const distance = (a, b) => length(sub(a, b));
  const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
  const unit = (v) => scale(v, 1 / (length(v) || 1));
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];

  const tuning = {
    eyeHeight: 1.57,
    walkSpeed: 2.72,
    quietSpeed: 1.48,
    bodyRadius: 0.26,
    lean: {reach: 0.42, dip: 0.052, roll: 0.14, response: 14, clearance: 0.11},
    health: 3,
    patrolStandOff: 3.55,
    patrolVision: {range: 30, halfAngle: Math.PI * 0.33},
    worldFov: 61,
    aimedFov: 38,
    aimTapTime: 240,
    footprintLife: 4,
    sense: {expandTime: 0.5, contractTime: 0.30, near: {range: 3, strength: 0.19}, focused: {range: 4.6, strength: 0.31}},
    hitGlowLife: 1.02,
    playerHitGain: 1.58,
    defeatDelay: 1.16,
    sparkLife: 0.38,
    impactRippleLife: 0.72,
    meleeReach: 1.53,
    weaponReach: 1.38,
    weaponDropTime: 0.31,
    tinnitus: {
      referenceDb: 98, closest: 0.8, routedLoss: 6, occludedLoss: 18, decayTime: 1.28,
      warningAt: 0.56, threshold: 1, peakPerShot: 0.74, peakExposure: 2.2, leadTime: 0.11,
      whiteTime: 1, ringFade: 0.43, recoveryTime: 5, sweepSpeed: 245, minRange: 0.16, easyVisualRange: 0.70,
    },
    patrolDissolveTime: 0.60,
    emptyPickupRange: 5.2,
    audioSpeed: 448,
    introLength: 3.23,
    endingFade: 1.35,
    phoneInterval: 1.94,
    phoneBuzzLength: 1.05,
    phoneSecondPulse: 0.34,
    pickupRadius: 1.08,
    doorReach: 1.95,
    restrictedDoorReach: 2.75,
  };

  const map = globalThis.ECHO_MEETING_MAP;
  const [minX, minZ, maxX, maxZ] = map.bounds;
  const mapScale = Math.hypot(maxX - minX, maxZ - minZ) / 45;
  const echoes = {
    shot: {
      range: clamp(31 * mapScale, 11, 52), speed: 98,
      duration: clamp(Math.round(30 * mapScale) / 20, 0.45, 2.1),
      strength: 1.62,
    },
    menu: {range: clamp(22 * mapScale, 9, 34), speed: 74, life: 0.85, strength: 0.94, tail: 0.76},
    step: {range: 3.7, speed: 42, life: 0.70, strength: 0.21, groundHeight: 0.65},
    quietStep: {range: 1.85, speed: 34, life: 0.65, strength: 0.12, groundHeight: 0.42},
    break: {range: 7.2, speed: 74, life: 0.65, strength: 0.62},
    casing: {range: 2.15, speed: 48, life: 0.38, strength: 0.14, groundHeight: 0.49},
    door: {range: 6.0, speed: 64, life: 1.28, strength: 0.52, tail: 0.82},
    phone: {range: 5.2, speed: 56, life: 0.71, strength: 0.38, tail: 0.63},
    whisper: {range: 8.1, speed: 55, sustainPeriod: 0.76, strength: 0.45},
    impact: {range: 4.4, speed: 72, life: 0.52, strength: 0.43},
    handling: {range: 2.85, speed: 48, life: 0.46, strength: 0.24},
  };

  const colors = {
    wall: [1, 1, 1],
    floor: [1, 1, 1],
    ceiling: [1, 1, 1],
    threshold: [1, 1, 1],
    door: [1, 1, 1],
    cover: [1, 1, 1],
    prop: [1, 1, 1],
    phone: [1, 0.53, 0.115],
    casing: [1, 0.57, 0.18],
    patrol: [1, 0.19, 0.17],
    patrolHead: [1, 0.19, 0.17],
    patrolModel: [1, 0.19, 0.17],
    weapon: [0.31, 0.59, 1],
    barrel: [0.29, 0.57, 1],
    optic: [0.37, 0.67, 1],
    hand: [0.36, 0.62, 1],
    sleeve: [0.27, 0.53, 1],
  };

  function box(role, center, size, blocksSound = true, blocksWalk = true) {
    const half = scale(size, 0.5);
    return {
      role, center, size, blocksSound, blocksWalk, color: colors[role],
      min: sub(center, half),
      max: add(center, half),
    };
  }

  function fromBounds(role, min, max, blocksSound = true, blocksWalk = true) {
    return box(role, scale(add(min, max), 0.5), sub(max, min), blocksSound, blocksWalk);
  }

  const boxes = map.solids.map(({role, min, max, walk, name, geometry, blockedSide}) => ({
    ...fromBounds(role, min, max, true, walk), name, geometry, blockedSide,
    visual: Boolean(geometry), breakable: role === "prop",
    broken: false, open: false,
  }));
  const doors = boxes.filter((body) => body.role === "door");
  for (const exit of doors) {
    if (!exit.blockedSide) continue;
    const {axis, outward} = restrictedPlane(exit);
    const across = 2 - axis;
    const lintel = boxes.find((body) => body.role === "wall" && body.name?.startsWith("SM_Wall_Frame_door") &&
      body.min[axis] <= exit.max[axis] && body.max[axis] >= exit.min[axis] &&
      body.min[across] < exit.center[across] && body.max[across] > exit.center[across] &&
      Math.abs(body.min[1] - exit.max[1]) < 0.12);
    const frame = lintel ?? exit;
    exit.signCenter = exit.center.slice();
    exit.signCenter[axis] = (outward > 0 ? frame.max[axis] : frame.min[axis]) + outward * 0.16;
    exit.signCenter[1] = exit.min[1] + exit.size[1] * 0.69;
  }
  const door = doors.find((body) => body.name === map.entry);
  const phones = map.phones ? map.phones.map(({min, max, name, geometry}) =>
    ({...fromBounds("phone", min, max, false, false), name, geometry}))
    : [box("phone", map.phone, [0.18, 0.055, 0.31], false, false)];
  const nodes = map.nodes.map(([x, z]) => [x, tuning.eyeHeight, z]);
  const start = [map.start[0], tuning.eyeHeight, map.start[1]];
  const patrols = map.patrols;

  function onFloor(x, z, margin = 0) {
    return map.floors.some(([minX, minZ, maxX, maxZ]) =>
      x >= minX - margin && x <= maxX + margin && z >= minZ - margin && z <= maxZ + margin);
  }

  function inPhoneRoom(position, phone) {
    if (!map.phones && map.phoneRoom) {
      const [x, , z] = position;
      const [minX, minZ, maxX, maxZ] = map.phoneRoom;
      return x >= minX && x <= maxX && z >= minZ && z <= maxZ && onFloor(x,z);
    }
    const point = [phone.center[0], Math.max(1.2, phone.center[1] + 0.2), phone.center[2]];
    return distance(position, point) < 5.2 && !blocked(position, point);
  }

  const barriers = boxes.filter((b) => b.blocksSound);
  const blockers = boxes.filter((b) => b.blocksWalk).concat(doors.filter((b) => b.blockedSide)
    .map(({min, max}) => fromBounds("wall", min, max, false, true)));

  const active = (b) => !b.broken && !b.open;

  function soundBarriers() {
    return barriers.filter(active);
  }

  function resetSolids() {
    let changed = false;
    for (const b of boxes) {
      if (!b.broken && !b.open) continue;
      b.broken = false;
      b.open = false;
      changed = true;
    }
    return changed;
  }

  function rayBox(origin, direction, bounds, from, until) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = origin[axis];
      const delta = direction[axis];
      if (Math.abs(delta) < 0.000001) {
        if (value < bounds.min[axis] || value > bounds.max[axis]) return Infinity;
        continue;
      }
      const a = (bounds.min[axis] - value) / delta;
      const b = (bounds.max[axis] - value) / delta;
      from = Math.max(from, Math.min(a, b));
      until = Math.min(until, Math.max(a, b));
      if (from > until) return Infinity;
    }
    return from;
  }

  function shortestRoutes(costs, links) {
    const parents = new Int16Array(costs.length).fill(-1);
    const settled = new Uint8Array(costs.length);
    for (let step = 0; step < costs.length; step += 1) {
      let current = -1;
      for (let i = 0; i < costs.length; i += 1) {
        if (!settled[i] && (current < 0 || costs[i] < costs[current])) current = i;
      }
      if (current < 0 || !Number.isFinite(costs[current])) break;
      settled[current] = 1;
      links[current].forEach((span, i) => {
        const cost = costs[current] + span;
        if (!settled[i] && cost < costs[i] - 0.0001) {
          costs[i] = cost;
          parents[i] = current;
        }
      });
    }
    return parents;
  }

  function walkingBounds(radius) {
    return blockers.filter(active).map(({min, max}) => ({
      min: [min[0] - radius, -1, min[2] - radius],
      max: [max[0] + radius, 4, max[2] + radius],
    }));
  }

  function blocked(from, to, snapshot = null) {
    const delta = sub(to, from);
    const minX = Math.min(from[0], to[0]), maxX = Math.max(from[0], to[0]);
    const minY = Math.min(from[1], to[1]), maxY = Math.max(from[1], to[1]);
    const minZ = Math.min(from[2], to[2]), maxZ = Math.max(from[2], to[2]);
    for (const b of snapshot || barriers) {
      if (!snapshot && !active(b)) continue;
      if (b.max[0] < minX || b.min[0] > maxX || b.max[1] < minY ||
          b.min[1] > maxY || b.max[2] < minZ || b.min[2] > maxZ) continue;
      if (rayBox(from, delta, b, 0.002, 0.998) !== Infinity) return true;
    }
    return false;
  }

  function castBarrier(origin, direction, limit, minimum = 0.014) {
    let nearest = limit;
    let surface = null;
    for (const b of barriers) {
      if (!active(b)) continue;
      const hit = rayBox(origin, direction, b, minimum, nearest);
      if (hit < nearest) {
        nearest = hit;
        surface = b;
      }
    }
    return {distance: nearest, surface};
  }

  function wallDistance(origin, direction, limit) {
    return castBarrier(origin, direction, limit).distance;
  }

  function impactNormal(surface, point, direction) {
    if (!surface) return scale(direction, -1);
    let nearest = Infinity;
    let face = 0;
    for (let axis = 0; axis < 3; axis += 1) {
      if (Math.abs(direction[axis]) < 0.000001) continue;
      const plane = direction[axis] > 0 ? surface.min[axis] : surface.max[axis];
      const gap = Math.abs(plane - point[axis]);
      if (gap >= nearest) continue;
      nearest = gap;
      face = axis;
    }
    const normal = [0, 0, 0];
    normal[face] = direction[face] > 0 ? -1 : 1;
    return normal;
  }

  function overlapsBody({min, max}, x, z, radius) {
    const dx = x - clamp(x, min[0], max[0]);
    const dz = z - clamp(z, min[2], max[2]);
    return dx * dx + dz * dz < radius * radius;
  }

  function canStand(x, z, radius, extraWalls) {
    return onFloor(x, z) && onFloor(x + radius, z) && onFloor(x - radius, z) &&
      onFloor(x, z + radius) && onFloor(x, z - radius) &&
      !blockers.some((b) => active(b) && overlapsBody(b, x, z, radius)) &&
      !extraWalls?.some((wall) => overlapsBody(wall, x, z, radius));
  }

  function move(position, dx, dz, radius, extraWalls) {
    const x = position[0];
    const z = position[2];
    if (canStand(x + dx, z, radius, extraWalls)) position[0] += dx;
    if (canStand(position[0], z + dz, radius, extraWalls)) position[2] += dz;
    return Math.hypot(position[0] - x, position[2] - z);
  }

  function restrictedPlane(door) {
    const axis = door.blockedSide[0] ? 0 : 2;
    const outward = door.blockedSide[axis];
    return {axis, outward, plane: outward > 0 ? door.min[axis] : door.max[axis]};
  }

  function restrictedContact(from, requested, stopped, radius) {
    for (const door of doors) {
      if (!door.open || !door.blockedSide) continue;
      const {axis, outward, plane} = restrictedPlane(door);
      const across = 2 - axis;
      const gap = (plane - from[axis]) * outward;
      const advance = (requested[axis] - from[axis]) * outward;
      const traveled = (stopped[axis] - from[axis]) * outward;
      if (gap < 0 || gap - radius > advance || advance <= Math.max(0, traveled) + 0.0001) continue;
      const timing = clamp((gap - radius) / advance, 0, 1);
      const lateral = from[across] + (requested[across] - from[across]) * timing;
      if (lateral < door.min[across] - 0.08 || lateral > door.max[across] + 0.08) continue;
      const position = [0, clamp(from[1] - 0.10, door.min[1] + 0.14, door.max[1] - 0.14), 0];
      position[axis] = plane;
      position[across] = clamp(lateral, door.min[across] + 0.04, door.max[across] - 0.04);
      return {position, normal: scale(door.blockedSide, -1), door};
    }
    return null;
  }

  function camera(position, yaw, pitch) {
    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);
    const sp = Math.sin(pitch);
    const cp = Math.cos(pitch);
    return {
      position,
      right: [cy, 0, -sy],
      up: [-sy * sp, cp, -cy * sp],
      forward: [sy * cp, sp, cy * cp],
    };
  }

  function fromFrame(frame, point) {
    return add(frame.position, add(scale(frame.right, point[0]), add(scale(frame.up, point[1]), scale(frame.forward, point[2]))));
  }

  function closestPoint(body, point) {
    if (!body.frame) return point.map((value, axis) => clamp(value, body.min[axis], body.max[axis]));
    const offset = sub(point, body.center);
    const axes = [body.frame.right, body.frame.up, body.frame.forward];
    const local = axes.map((axis, index) => clamp(dot(offset, axis), -body.size[index] * 0.5, body.size[index] * 0.5));
    return fromFrame(body.frame, local);
  }

  return {
    add, sub, scale, dot, length, distance, clamp, unit, cross, tuning, echoes, box, boxes, nodes, door, doors, phones, inPhoneRoom,
    start, startYaw: map.startYaw, bounds: map.bounds, geometry: map.geometry, patrols, active, rayBox, castBarrier, wallDistance,
    blocked, soundBarriers, resetSolids, onFloor, canStand, overlapsBody, move, restrictedPlane, restrictedContact, camera, fromFrame,
    walkingBounds, shortestRoutes, impactNormal, closestPoint,
  };
})();


"use strict";

const EchoCharacterMotion = (() => {
  const bank = globalThis.ECHO_CHARACTER_MOTION;
  const {add, clamp, cross, dot, scale, sub, unit, fromFrame} = EchoWorld;
  const states = new WeakMap();
  const frames = new WeakMap();
  const palms = new WeakMap();
  const meters = 1 / (bank?.quantize || 8192);
  const bytes = (data) => echoDecodeBytes(data).buffer;
  const signed = (data) => new Int16Array(bytes(data));
  const unsigned = (data) => new Uint16Array(bytes(data));
  const smooth = (x) => x * x * (3 - 2 * x);
  const ease = (x) => {
    const t = clamp(x, 0, 1);
    return t * t * t * (10 + t * (-15 + 6 * t));
  };
  const executionClip = bank?.execution;
  const windup = 0.105;
  const recovery = 0.13;
  const actionEnd = windup + (executionClip?.length ?? 0);
  const executionDuration = executionClip ? actionEnd + recovery : 0;
  const executionImpact = executionClip ? windup + executionClip.contact : 0;
  const executionSweep = executionClip ? windup + executionClip.contact * 0.52 : 0;
  const holding = {weight: 0, lowered: 0, phase: 0};
  const player = (weapon) => weapon === "MPX" && bank?.mpxPlayer ? bank.mpxPlayer : bank?.player;

  function rows(values, width, factor = 1) {
    return Array.from({length: values.length / width}, (_, i) =>
      Array.from(values.subarray(i * width, (i + 1) * width), (value) => value * factor));
  }

  function adjacency(triangles) {
    const links = new Map();
    triangles.forEach(([a, b, c], face) => {
      for (const [start, end] of [[a, b], [b, c], [c, a]]) {
        const low = Math.min(start, end), high = Math.max(start, end);
        const key = low * 65536 + high;
        if (!links.has(key)) links.set(key, {a: low, b: high, faces: []});
        links.get(key).faces.push(face);
      }
    });
    return Array.from(links.values());
  }

  function decode(frame) {
    if (!frames.has(frame)) {
      const triangles = rows(unsigned(frame.faces), 3);
      frames.set(frame, {...frame, triangles, vertices: signed(frame.vertices), full: signed(frame.full),
        anchors: unsigned(frame.anchors), links: adjacency(triangles)});
    }
    return frames.get(frame);
  }

  function sample(clip, phase, amount = 1) {
    const frame = clamp(phase, 0, 1) * (clip.frames.length - 1);
    const start = Math.min(clip.frames.length - 2, Math.floor(frame));
    const weight = frame - start;
    return [[clip.frames[start], (1 - weight) * amount], [clip.frames[start + 1], weight * amount]];
  }

  function evaluate(poses, topology, additions = []) {
    const active = poses.concat(additions).filter(([, weight]) => Math.abs(weight) > 0.00001)
      .map(([frame, weight]) => [decode(frame), weight]);
    const {vertices, full, anchors, links, triangles} = decode(topology);
    const result = [];
    // The sampled collapse topology follows the continuous skin position of its source vertices.
    for (let i = 0; i < anchors.length; i += 1) {
      const target = i * 3, source = anchors[i] * 3;
      const point = [vertices[target] - full[source], vertices[target + 1] - full[source + 1], vertices[target + 2] - full[source + 2]];
      for (const [sample, weight] of active) {
        point[0] += sample.full[source] * weight;
        point[1] += sample.full[source + 1] * weight;
        point[2] += sample.full[source + 2] * weight;
      }
      result.push(scale(point, meters));
    }
    const mount = [0, 0, 0];
    const weaponAxes = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    let hasAxes = false;
    let pitch = 0;
    for (const [frame, weight] of active) {
      if (!frame.mount) continue;
      for (let axis = 0; axis < 3; axis += 1) mount[axis] += frame.mount[axis] * weight;
      if (frame.weaponAxes) {
        hasAxes = true;
        for (let axis = 0; axis < 3; axis += 1) {
          weaponAxes[axis] = add(weaponAxes[axis], scale(frame.weaponAxes[axis], weight));
        }
      }
      pitch += frame.pitch * weight;
    }
    return {vertices: result, triangles, links, mount, pitch, weaponAxes: hasAxes ? weaponAxes : null, meters: true};
  }

  function strongest(poses) {
    return poses.reduce((best, entry) => entry[1] > best[1] ? entry : best)[0];
  }

  function patrolPose(patrol, time) {
    if (!bank) return null;
    const {enemy} = bank;
    const fallen = patrol.defeatedAt !== null;
    const reloading = !fallen && patrol.reloadEnds !== null;
    const movement = patrol.moving && !reloading && !fallen;
    const name = fallen ? "fall" : patrol.caller && enemy.call ? "call" : reloading ? "reload" : movement ?
      (patrol.threat && !patrol.reloadCover ? "retreat" : "walk") : patrol.threat ? "aim" : "idle";
    const clip = enemy[name];
    const age = fallen ? time - patrol.defeatedAt : reloading ? time - patrol.reloadEnds + EchoWeapons.reloadTime : null;
    const loop = movement ? patrol.motionTravel / (name === "retreat" ? 0.86 : 1.02) : (time + 0.11 * patrol.id) / clip.length;
    const current = sample(clip, age === null ? loop - Math.floor(loop) : age / clip.length);
    let record = states.get(patrol);
    if (!record) {
      record = {name, at: time, yaw: patrol.yaw, last: time, poses: current, from: null};
      states.set(patrol, record);
    }
    if (record.name !== name) {
      record.name = name;
      record.at = time;
      record.from = record.poses;
    }
    const blend = record.from ? smooth(clamp((time - record.at) / (fallen ? 0.095 : 0.18), 0, 1)) : 1;
    const poses = blend >= 1 ? current :
      record.from.map(([frame, weight]) => [frame, weight * (1 - blend)])
        .concat(current.map(([frame, weight]) => [frame, weight * blend]));
    if (blend >= 1) record.from = null;
    record.poses = poses.filter(([, weight]) => weight > 0.001);
    const yawDelta = Math.atan2(Math.sin(patrol.yaw - record.yaw), Math.cos(patrol.yaw - record.yaw));
    record.yaw += yawDelta * (1 - Math.exp(-17 * Math.max(0, time - record.last)));
    record.last = time;

    const additions = [];
    let topology = strongest(poses);
    if (!fallen && !reloading) {
      for (const [index, [action, playedAt]] of [["fire", patrol.lastShot], ["hit", patrol.hitAt]].entries()) {
        const timeSince = time - playedAt;
        if (!(timeSince >= 0 && timeSince < enemy[action].length)) continue;
        const detail = sample(enemy[action], timeSince / enemy[action].length, 0.85);
        additions.push(...detail, [enemy[action].frames[0], -0.85]);
        if (!movement && timeSince > 0.027 && timeSince < (index ? 0.14 : 0.105)) topology = strongest(detail);
      }
    }
    return {...evaluate(poses, topology, additions), yaw: record.yaw};
  }

  function executionAt(age) {
    if (age < 0 || age >= executionDuration) return holding;
    const weight = ease((age - 0.038) / (windup - 0.038)) * (1 - ease((age - actionEnd) / 0.076));
    const lowered = ease(age / windup) * (1 - ease((age - actionEnd - 0.031) / (recovery - 0.031)));
    return {weight, lowered, phase: clamp((age - windup) / executionClip.length, 0, 1)};
  }

  function playerPose(aim, execution, weapon, holdFrame, armFrame = holdFrame) {
    const source = player(weapon);
    if (!source) return null;
    const arms = sample(source.aim, aim);
    const weight = execution?.weight ?? 0;
    const strike = weight ? sample(executionClip, execution.phase) : null;
    const topology = weight >= 0.5 ? strongest(strike) : strongest(arms);
    const held = evaluate(arms, topology);
    const action = strike ? evaluate(strike, topology) : null;
    if (source.palmWeights && !palms.has(source)) palms.set(source, new Uint8Array(bytes(source.palmWeights)));
    const skin = palms.get(source);
    const anchors = decode(topology).anchors;
    const vertices = held.vertices.map((point, i) => {
      const grip = fromFrame(holdFrame, point);
      const amount = skin ? skin[anchors[i]] / 255 : 1;
      const wrist = armFrame === holdFrame || amount >= 1 ? grip :
        add(scale(grip, amount), scale(fromFrame(armFrame, point), 1 - amount));
      return action ? add(scale(wrist, 1 - weight), scale(action.vertices[i], weight)) : wrist;
    });
    return {...held, vertices};
  }

  function weaponMount(aim, name = "G19") {
    const mounts = player(name)?.mounts;
    if (!mounts) return null;
    const [rest, raised] = mounts;
    const mix = (i) => rest[i].map((value, j) => value + (raised[i][j] - value) * aim);
    const forward = unit(mix(3));
    const rightCandidate = mix(1);
    const right = unit(sub(rightCandidate, scale(forward, dot(rightCandidate, forward))));
    return {position: mix(0), forward, right, up: cross(forward, right)};
  }

  function handContacts(aim, name = "G19") {
    const contacts = player(name)?.contacts;
    if (!contacts) return [[0, -0.075, -0.015], [-0.026, -0.040, 0.025]];
    const [hip, ads] = contacts;
    return hip.map((point, i) => point.map((axis, j) => axis + (ads[i][j] - axis) * aim));
  }

  function weaponFov(aim, aspect, name = "G19", execution = holding) {
    const lenses = player(name)?.lenses;
    if (!lenses) return EchoWorld.tuning.worldFov;
    const tangent = ({focalLength, sensorWidth, sensorHeight, fit}) => {
      const vertical = fit === "VERTICAL" || (fit === "AUTO" && aspect < 1);
      const sensor = fit === "VERTICAL" ? sensorHeight : sensorWidth;
      return sensor / (2 * focalLength * (vertical ? 1 : aspect));
    };
    const [hip, ads] = lenses.map(tangent);
    const current = hip + (ads - hip) * aim;
    const focal = execution.weight ? current * (1 - execution.weight) + tangent(executionClip.lens) * execution.weight : current;
    return Math.atan(focal) * 360 / Math.PI;
  }

  function prop(data) {
    if (!data) return null;
    if (data.hardSurface) {
      let parts;
      return {size: data.size, center: data.center, meters: true, hardSurface: () => parts ??=
        data.hardSurface.map(({attributes, indices}) => ({attributes: signed(attributes), indices: unsigned(indices)}))};
    }
    const vertices = rows(signed(data.vertices), 3, meters);
    const center = [0, 1, 2].map((axis) => {
      const points = vertices.map((vertex) => vertex[axis]);
      return (Math.min(...points) + Math.max(...points)) * 0.5;
    });
    const triangles = rows(unsigned(data.faces), 3);
    const slideWeights = data.slideWeights ? unsigned(data.slideWeights) : null;
    return {vertices, triangles, edges: rows(unsigned(data.edges), 2), links: adjacency(triangles), slideWeights,
      size: data.size, center, meters: data.meters !== false};
  }

  function weaponParts(data) {
    if (!data) return null;
    const parts = data.parts.map((part) => ({...part, mesh: prop(part.mesh)}));
    const byName = new Map(parts.map(({name, mesh}) => [name, mesh]));
    const worldParts = data.worldParts?.map((part) => ({...part, mesh: part.mesh ? prop(part.mesh) : byName.get(part.name)}));
    return {...data, parts, worldParts};
  }

  function wrist(poses) {
    return poses.reduce((point, [frame, weight]) => add(point, scale(frame.wrist, weight)), [0, 0, 0]);
  }

  function executionTool(aim, execution, weapon, holdFrame) {
    if (!executionMesh || execution.weight <= 0.67) return null;
    const sampled = sample(executionClip, execution.phase);
    const [first, second] = sampled;
    const [point, right, up, forward] = first[0].tool.map((vector, i) =>
      add(scale(vector, first[1]), scale(second[0].tool[i], second[1])));
    const hand = fromFrame(holdFrame, wrist(sample(player(weapon).aim, aim)));
    const position = add(point, scale(sub(hand, wrist(sampled)), 1 - execution.weight));
    return {mesh: executionMesh, frame: {position, right, up, forward}, opacity: ease((execution.weight - 0.67) / 0.33)};
  }

  const gun = weaponParts(bank?.g19);
  const mpx = weaponParts(bank?.mpx);
  const executionMesh = prop(executionClip?.prop);
  const casing = prop(bank?.casing);
  const callerPhone = prop(bank?.callerPhone);
  const mpxArms = Object.fromEntries(Object.entries(bank?.mpxArms ?? {}).map(([role, asset]) => [role, prop(asset)]));
  const enemySize = [0.56, 1.69, 0.67];
  const first = bank?.enemy.idle.frames[0];
  const reference = first ? {...evaluate([[first, 1]], first), size: enemySize} : null;
  return {patrolPose, playerPose, weaponMount, handContacts, weaponFov, adjacency, gun, mpx, casing, callerPhone,
    mpxArms, enemySize, reference, executionAt, executionImpact, executionDuration, executionSweep, executionTool, ease};
})();

"use strict";

const EchoWeapons = (() => {
  const {add, sub, scale, unit, cross, dot, length, box, camera, fromFrame, castBarrier, clamp} = EchoWorld;
  const firing = {
    G19: {capacity: 20, interval: 0, recoilLift: 1, recoilCamera: 1, recoilTime: 0.29},
    MPX: {capacity: 44, interval: 60 / 850, recoilLift: 0.42, recoilCamera: 0.34, recoilTime: 0.18},
  };
  const reloadTime = 0.8;
  const ammunition = {pistol: 90.4, smg: 92.4, shotgun: 95.3};
  const acoustics = {
    G19: {sound: "g19Fire", range: 1, strength: 1},
    MPX: {sound: "mpxFire", range: 1.08, strength: 1.08},
  };
  const droppedTint = [1, 0.54, 0.13];
  const weaponRoles = new Set(["weapon", "barrel", "optic"]);
  const modelCamera = camera([0, 0, 0], 0, 0);
  const playerKit = (name) => name === "MPX" ? EchoCharacterMotion.mpx : EchoCharacterMotion.gun;
  const firingProfile = (name) => firing[name] ?? firing.G19;
  const rifleParts = [
    {role: "weapon", center: [0, -0.015, 0.04], size: [0.166, 0.125, 0.35]},
    {role: "barrel", center: [0, 0.008, 0.305], size: [0.062, 0.066, 0.225]},
    {role: "optic", center: [0, 0.094, 0.035], size: [0.127, 0.094, 0.104]},
  ];
  const pistolParts = [
    {role: "weapon", center: [0, -0.018, 0.024], size: [0.086, 0.102, 0.175]},
    {role: "barrel", center: [0, 0.015, 0.125], size: [0.052, 0.060, 0.116]},
    {role: "optic", center: [0, 0.057, 0.065], size: [0.034, 0.035, 0.066]},
  ];

  function part(role, frame, center, size, tint) {
    const position = fromFrame(frame, center);
    const base = role.startsWith("hand") ? "hand" : role.startsWith("sleeve") ? "sleeve" : role;
    const body = box(base, position, size, false, false);
    return {...body, role, color: tint || body.color, frame: {...frame, position},
      silhouette: base === "hand" || base === "sleeve", weaponContour: weaponRoles.has(role)};
  }

  function posedPart(role, mesh, frame, tint, silhouette = false) {
    const size = mesh.size ?? [0.62, 0.42, 0.61];
    const center = fromFrame(frame, mesh.center ?? [0, 0, 0]);
    const body = box(role, center, size, false, false);
    return {...body, color: tint || body.color, frame, animatedMesh: mesh, silhouette, weaponContour: weaponRoles.has(role)};
  }

  function slideProgress(age, empty, startingAmount, name) {
    const cycle = playerKit(name)?.slideCycle;
    if (!cycle) return 0;
    const interval = fireInterval(name);
    if (interval) age *= Math.max(1, cycle.at(-1)[0] / interval);
    if (empty && age >= cycle[1][0]) return 1;
    for (let i = 1; i < cycle.length; i += 1) {
      const [start, value] = cycle[i - 1];
      const [end, to] = cycle[i];
      if (age >= end) continue;
      const from = i === 1 ? startingAmount ?? 0 : value;
      const t = clamp((age - start) / (end - start), 0, 1);
      return from + (to - from) * t * t * (3 - 2 * t);
    }
    return 0;
  }

  function weapon(frame, tint, name, slideAmount = 0, aim = 0, firstPerson = false) {
    const gun = playerKit(name);
    const components = firstPerson || name === "G19" ? gun?.parts : gun?.worldParts;
    if (components) {
      const travel = !firstPerson && gun.worldSlideTravel ? gun.worldSlideTravel :
        add(scale(gun.slideTravel, 1 - aim), scale(gun.slideTravelAds ?? gun.slideTravel, aim));
      const slideOffset = scale(travel, slideAmount);
      const slide = fromFrame(frame, slideOffset);
      const sliding = {...frame, position: slide};
      return components.map(({name, role, onSlide, mesh}) =>
        ({...posedPart(role, mesh, onSlide ? sliding : frame, tint), component: name, slideOffset}));
    }
    const parts = name === "G19" ? pistolParts : rifleParts;
    return parts.map(({role, center, size}) => part(role, frame, center, size, tint));
  }

  function loaded(name = "G19", ammo = name === "MPX" ? "smg" : "pistol") {
    return {name, ammo, magazine: firingProfile(name).capacity, chambered: true};
  }

  function feed(rounds) {
    if (rounds.chambered || rounds.magazine === 0) return;
    rounds.magazine -= 1;
    rounds.chambered = true;
  }

  function fireInterval(name) {
    return firingProfile(name).interval;
  }

  function nextShotAt(rounds) {
    const interval = fireInterval(rounds.name);
    return interval ? (rounds.firedAt ?? -Infinity) + interval : -Infinity;
  }

  function fire(rounds, time = -Infinity) {
    if (!rounds.chambered || time < nextShotAt(rounds)) return false;
    if (playerKit(rounds.name) && Number.isFinite(time)) {
      rounds.slideFrom = slideProgress(shotAge(rounds, time), false, rounds.slideFrom, rounds.name);
    }
    rounds.chambered = false;
    feed(rounds);
    rounds.firedAt = time;
    return true;
  }

  function reload(rounds) {
    rounds.magazine = firingProfile(rounds.name).capacity;
    feed(rounds);
  }

  function empty(rounds) {
    return !rounds.chambered && rounds.magazine === 0;
  }

  function shotAge(rounds, time) {
    return time - (rounds.firedAt ?? -Infinity);
  }

  function randomRecoil() {
    const lateral = () => {
      const value = Math.random() * 2 - 1;
      return (value < 0 ? -1 : 1) * (0.64 + 0.36 * Math.abs(value));
    };
    return {lift: 0.86 + Math.random() * 0.28, yaw: lateral(), roll: lateral()};
  }

  const neutralRecoil = {lift: 1, yaw: 1, roll: 1};

  function recoilAt(age, aim, weapon) {
    const {recoilLift, recoilCamera, recoilTime} = firingProfile(weapon?.name);
    if (!(age >= 0 && age < recoilTime)) return {lift: 0, pitch: 0, yaw: 0, roll: 0};
    const shot = weapon?.recoil ?? neutralRecoil;
    const remaining = 1 - age / recoilTime;
    const lift = remaining ** 2.4 * (1.14 - 0.18 * Math.exp(-age / 0.012));
    const jolt = Math.exp(-age * 17) * remaining;
    const phase = age * 116;
    const strength = (1 - aim * 0.24) * recoilCamera;
    return {lift: lift * recoilLift * shot.lift,
      pitch: strength * shot.lift * (0.018 * lift + Math.sin(phase) * jolt * 0.006),
      yaw: strength * shot.yaw * Math.sin(phase * 0.79 + 0.56) * jolt * 0.0063,
      roll: strength * shot.roll * Math.sin(phase * 0.67 + 1.02) * jolt * 0.0095};
  }

  function limb(role, from, to, width, height) {
    const difference = sub(to, from);
    const forward = unit(difference);
    const hint = Math.abs(forward[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];
    const right = unit(cross(hint, forward));
    const up = cross(forward, right);
    const position = scale(add(from, to), 0.5);
    return part(role, {position, right, up, forward}, [0, 0, 0], [width, height, length(difference)]);
  }

  function playerFrames(aim, recoil, swing, name, {time = 0, step = 0, stride = 0, turn, execution}) {
    const bob = Math.sin(step * Math.PI * 2) * stride * (1 - aim * 0.79);
    const breathing = Math.sin(time * 2.4) * (0.0031 + 0.0025 * (1 - aim));
    if (playerKit(name)) {
      const sway = (1 - aim) * bob;
      const lowered = execution?.lowered ?? 0;
      const turnScale = (1 - aim * 0.67) * (1 - lowered);
      const turnFrame = (angle) => camera([sway * 0.015 + lowered * 0.16 + angle * 0.105,
        breathing * (1 - aim) + Math.abs(sway) * 0.016 - lowered * 0.39, -recoil * 0.024 - lowered * 0.052],
        sway * 0.017 + lowered * 0.20 + angle, recoil * 0.050 - lowered * 0.36);
      const palmTurn = (turn?.palm ?? 0) * turnScale;
      const armTurn = (turn?.arm ?? 0) * turnScale;
      const follow = turnFrame(palmTurn);
      const arm = Math.abs(palmTurn - armTurn) > 0.00002 ? turnFrame(armTurn) : follow;
      const reference = EchoCharacterMotion.weaponMount(aim, name);
      const rotate = (axis) => sub(fromFrame(follow, axis), follow.position);
      const fitted = {position: fromFrame(follow, reference.position),
        right: rotate(reference.right), up: rotate(reference.up), forward: rotate(reference.forward)};
      return {mount: fitted, reference, follow, arm};
    }
    const mount = camera([0.30 * (1 - aim) + swing * 0.20 + bob * 0.018,
      -0.28 + aim * 0.185 - swing * 0.24 + breathing + Math.abs(bob) * 0.016, 0.87 - recoil * 0.055],
      swing * 0.32, 0.025 * (1 - aim) + recoil * 0.045 - swing * 0.26);
    return {mount, reference: camera([0.30 * (1 - aim), -0.28 + aim * 0.185, 0.87], 0, 0.025 * (1 - aim))};
  }

  function viewModel(aim, recoil, swing = 0, name = "G19", motion = {}) {
    const {shotAge = Infinity, slideFrom = 0, empty = false, execution = EchoCharacterMotion.executionAt(Infinity)} = motion;
    const {mount, follow, arm} = playerFrames(aim, recoil, swing, name, motion);
    if (follow) {
      const opacity = 1 - EchoCharacterMotion.ease((execution.lowered - 0.65) / 0.35);
      const arms = EchoCharacterMotion.playerPose(aim, execution, name, follow, arm);
      const result = weapon(mount, null, name, slideProgress(shotAge, empty, slideFrom, name), aim, true);
      for (const part of result) part.viewOpacity = opacity;
      result.push(posedPart("hand", arms, modelCamera, null, true));
      const tool = EchoCharacterMotion.executionTool(aim, execution, name, follow);
      if (tool) result.push({...posedPart("weapon", tool.mesh, tool.frame, null), component: "execution-prop", viewOpacity: tool.opacity});
      return result;
    }
    const pistol = name === "G19";
    const rightWrist = fromFrame(mount, [pistol ? 0.037 : 0.069, -0.078, -0.053]);
    const leftHand = add(fromFrame(mount, [pistol ? -0.034 : -0.078, -0.069, pistol ? 0.004 : 0.185]),
      [-0.38 * swing, 0.27 * swing, 0.37 * swing]);
    const leftWrist = add(leftHand, [0, -0.009, -0.041]);
    return [
      ...weapon(mount, null, name),
      limb("sleeveRight", [0.54, -0.55, 0.45], rightWrist, 0.126, 0.13),
      limb("sleeveLeft", [-0.46, -0.53, 0.53], leftWrist, 0.116, 0.124),
      part("handRight", mount, [pistol ? 0.036 : 0.065, -0.069, -0.025], [0.096, 0.09, 0.13]),
      part("handLeft", {...mount, position: leftHand}, [0, 0, 0], [0.097, 0.084, 0.125]),
    ];
  }

  function patrolMount(patrol, pose) {
    const [x, , z] = patrol.position;
    const heading = pose?.yaw ?? patrol.yaw;
    const root = camera([x, 0, z], heading, 0);
    const position = fromFrame(root, pose?.mount ?? [0.19, 1.276, 0.405]);
    if (pose?.weaponAxes) {
      const [rightAxis, , forwardAxis] = pose.weaponAxes.map((axis) => sub(fromFrame(root, axis), root.position));
      const forward = unit(forwardAxis);
      const right = unit(sub(rightAxis, scale(forward, dot(rightAxis, forward))));
      return {position, right, up: cross(forward, right), forward};
    }
    return camera(position, heading, patrol.pitch + (pose?.pitch ?? 0));
  }

  function patrolModel(patrol, pose, time) {
    const slide = slideProgress(shotAge(patrol.weapon, time), empty(patrol.weapon), patrol.weapon.slideFrom, patrol.weapon.name);
    return weapon(patrolMount(patrol, pose), [1, 0.24, 0.21], patrol.weapon.name, slide);
  }

  function dropHeight(name) {
    const parts = name === "MPX" ? EchoCharacterMotion.mpx?.worldParts : null;
    if (!parts?.length) return 0.12;
    const contact = Math.min(...parts.map(({mesh}) => mesh.center[0] - mesh.size[0] * 0.5));
    return 0.009 - contact;
  }

  function droppedModel(drop, time, hintAlpha = 0) {
    const {clamp, tuning} = EchoWorld;
    const progress = clamp((time - drop.time) / tuning.weaponDropTime, 0, 1);
    const fall = progress * progress;
    const position = [
      drop.launch[0] + (drop.position[0] - drop.launch[0]) * progress,
      drop.launch[1] + (drop.position[1] - drop.launch[1]) * fall,
      drop.launch[2] + (drop.position[2] - drop.launch[2]) * progress,
    ];
    const slide = slideProgress(shotAge(drop.weapon, time), empty(drop.weapon), drop.weapon.slideFrom, drop.weapon.name);
    const frame = camera(position, drop.yaw + (1 - progress) * 0.74, (1 - progress) * 0.38);
    const roll = Math.PI * 0.5 * EchoCharacterMotion.ease(progress);
    const {right, up} = frame;
    frame.right = add(scale(right, Math.cos(roll)), scale(up, Math.sin(roll)));
    frame.up = add(scale(up, Math.cos(roll)), scale(right, -Math.sin(roll)));
    return weapon(frame, droppedTint, drop.weapon.name, slide)
      .map((part) => ({...part, hintAlpha, droppedWeapon: true}));
  }

  function visibleOrigin(anchor, desired) {
    const delta = sub(desired, anchor);
    const span = length(delta);
    const direction = unit(delta);
    const hit = castBarrier(anchor, direction, span);
    return hit.surface ? add(anchor, scale(direction, Math.max(0, hit.distance - 0.03))) : desired;
  }

  function aimedShot(eye, aim, recoil, swing, name, motion, fov, modelFov) {
    const {mount, reference, follow} = playerFrames(aim, recoil, swing, name, motion);
    const gun = follow ? playerKit(name) : null;
    const sight = gun?.sight ?? [0, 0.13, 0.24];
    const base = fromFrame(reference, sight);
    const current = fromFrame(mount, sight);
    const ratio = Math.tan(fov * Math.PI / 360) / Math.tan(modelFov * Math.PI / 360);
    const delta = [0, 1].map((i) => ratio * (current[i] / current[2] - base[i] / base[2]));
    const toWorld = (local) => fromFrame(eye, fromFrame(mount, local));
    const direction = unit(sub(fromFrame(eye, [...delta, 1]), eye.position));
    const muzzle = visibleOrigin(eye.position, toWorld(gun?.muzzle ?? [0, 0.008, 0.42]));
    const port = gun ? visibleOrigin(eye.position, toWorld(gun.eject)) : null;
    return {direction, muzzle, port};
  }

  function patrolMuzzle(patrol, pose) {
    const gun = playerKit(patrol.weapon.name);
    const local = (patrol.weapon.name === "MPX" ? gun?.worldMuzzle : gun?.muzzle) ??
      [0, 0.008, patrol.weapon.name === "G19" ? 0.186 : 0.42];
    const desired = fromFrame(patrolMount(patrol, pose), local);
    return visibleOrigin(patrol.position, desired);
  }

  function gripPulse(name, aim, frame, time, shotAge) {
    const interval = 1.58;
    const age = time % interval;
    const progress = Math.min(age, shotAge) / 0.64;
    if (!(progress >= 0 && progress < 1)) return null;
    const hands = playerKit(name) ? EchoCharacterMotion.handContacts(aim, name) : [[0.053, -0.074, -0.052], [-0.034, -0.078, 0.185]];
    return {points: hands.map((point) => fromFrame(frame, point)), radius: 0.020 + 0.225 * progress,
      strength: 0.42 * (1 - progress) ** 1.16};
  }

  return {loaded, fire, fireInterval, nextShotAt, reload, empty, shotAge, recoilAt, randomRecoil, reloadTime, ammunition, acoustics,
    viewModel, patrolModel, dropHeight, droppedModel,
    aimedShot, gripPulse, patrolMuzzle};
})();

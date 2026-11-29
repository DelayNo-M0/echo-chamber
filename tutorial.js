"use strict";

const echoTutorialText = {
  start: "利用声音，帮你探测场景",
  overload: "声音过大也会造成听力过载",
  hit: "你只有三次机会",
  pickup: "寻找场景中的特定物品",
  ammo: "管理好你的弹药",
};

const echoTutorialLayout = {
  phone: [-9.185, 1.397, 8.33],
  actors: [
    {route: [[-0.13, 9.27]], phase: 0, yaw: Math.PI * 0.68, weapon: "MPX", lessonRole: "overload"},
    {route: [[8.18, 2.56]], phase: 0, yaw: 0, weapon: "MPX", lessonRole: "hit"},
  ],
  triggerX: 2.55,
  triggerZ: [6.1, 9.64],
  // The marked line in the Blender +X/+Y top view.
  hitLine: {x: 8.53, minZ: 4.22, maxZ: 12},
  hitLockTime: 1,
  hitTurnTime: 0.32,
  walls: [
    EchoWorld.box("wall", [-3.81, 1.75, 5.53], [8.62, 3.5, 0.05], false),
    EchoWorld.box("wall", [8.30, 1.75, -0.49], [1.24, 3.5, 0.05], false),
  ],
  floorPath: [
    [14.72, 0.027, 7.11], [12.5, 0.027, 7.41], [2.59, 0.027, 7.40],
    [1.39, 0.027, 6.78], [0.23, 0.027, 6.78], [-0.62, 0.027, 7.55], [-8.65, 0.027, 8.33],
  ],
  floorKeys: [
    {x: 14.63, z: 6.98, width: 1.60, description: "静步", rows: [["quiet"]]},
    {x: 13.48, z: 7.24, width: 1.93, uniformKeys: true, description: "移动", rows: [["forward"], ["left", "back", "right"]]},
    {x: 12.23, z: 7.24, width: 1.93, uniformKeys: true, description: "探头", rows: [["leanLeft", "leanRight"]]},
    {x: 11.33, z: 7.24, width: 1.20, description: "处决", rows: [["execute"]]},
    {x: 9.78, z: 7.24, width: 2.15, description: "视角", rows: [["mouseLook", "turnLeft", "turnRight", "lookUp", "lookDown"]]},
    {x: 8.91, z: 6.73, width: 1.07, description: "开火", rows: [["fire"]]},
    {x: 8.91, z: 7.92, width: 1.07, description: "开镜", rows: [["aim"]]},
    {x: 8.02, z: 7.24, width: 1.58, description: "开门 / 拾取", rows: [["interact"]]},
    {x: 7.12, z: 7.24, width: 1.19, description: "暂停", rows: [["pause"]]},
  ],
};

class EchoTutorial {
  constructor(game) {
    this.game = game;
    this.actors = EchoWorld.patrols.filter((patrol) => patrol.caller).concat(echoTutorialLayout.actors);
    const source = EchoWorld.phones[0];
    const {add, sub, box} = EchoWorld;
    const offset = sub(echoTutorialLayout.phone, source.center);
    this.phone = {
      ...box("phone", echoTutorialLayout.phone, source.size, false, false),
      geometry: source.geometry && {...source.geometry, vertices: source.geometry.vertices.map((point) => add(point, offset))},
    };
    this.phoneSound = add(this.phone.center, [0.205, 0, 0]);
    this.walls = echoTutorialLayout.walls;
    this.captions = [];
    this.caption = null;
    this.wallNotice = null;
    this.barrage = "waiting";
    this.hitAt = Infinity;
    this.shotQueued = false;
    this.closing = false;
  }

  say(text, time, interrupt = false) {
    if (interrupt || !this.caption || time >= this.caption.until - 1.7) {
      if (interrupt && this.caption && time < this.caption.until - 1.7) this.captions.unshift(this.caption.text);
      this.caption = {text, until: time + 3};
    } else if (this.caption.text !== text && !this.captions.includes(text)) {
      this.captions.push(text);
    }
  }

  captionAt(time) {
    if (this.closing) return echoTutorialText.pickup;
    if (this.caption && time >= this.caption.until) this.caption = null;
    if (!this.caption && this.captions.length) this.say(this.captions.shift(), time);
    return this.caption?.text ?? "";
  }

  guideAt(age) {
    const cycle = age % 3;
    if (cycle < 0 || cycle >= 1.36) return null;
    return {path: echoTutorialLayout.floorPath, age: cycle};
  }

  crossHitLine(from, to) {
    if (this.shotQueued || Number.isFinite(this.hitAt)) return;
    const {x, minZ, maxZ} = echoTutorialLayout.hitLine;
    if ((from[0] > x) === (to[0] > x)) return;
    const fraction = (x - from[0]) / (to[0] - from[0]);
    const z = from[2] + (to[2] - from[2]) * fraction;
    if (z >= minZ && z <= maxZ) this.shotQueued = true;
  }

  floorKeys() {
    const {ui, renderer} = this.game;
    const bindings = echoBindingRows.map(([action]) => ui.labelFor(action)).join("|");
    if (renderer.tutorialCards?.bindings !== bindings) {
      const groups = echoTutorialLayout.floorKeys.map((group) => ({
        ...group,
        rows: group.rows.map((row) => row.map((action) => ({
          action, key: action === "mouseLook" ? "鼠标移动" : ui.labelFor(action).toUpperCase(),
        }))),
      }));
      renderer.prepareTutorialCards(groups, bindings);
    }
    return renderer.tutorialCards;
  }

  phoneNear(eye) {
    const point = this.phoneSound;
    return EchoWorld.distance(eye, point) < 5.2 && !EchoWorld.blocked(eye, point);
  }

  protects(patrol, time) {
    if (patrol.lessonRole === "hit") return time < this.hitAt + 0.5;
    return patrol.lessonRole === "overload" && this.barrage !== "complete";
  }

  locksActions(time) {
    return time >= this.hitAt && time < this.hitAt + echoTutorialLayout.hitLockTime;
  }

  guideHitView(time) {
    if (!this.locksActions(time)) return;
    const {yaw, pitch, yawTravel, pitchTravel} = this.hitView;
    const fraction = Math.min(1, (time - this.hitAt) / echoTutorialLayout.hitTurnTime);
    const eased = fraction * fraction * (3 - 2 * fraction);
    this.game.state.yaw = yaw + yawTravel * eased;
    this.game.state.pitch = pitch + pitchTravel * eased;
  }

  update(patrol) {
    if (!patrol.alive) return;
    if (patrol.lessonRole === "overload") this.updateBarrage(patrol);
    else if (this.shotQueued) this.updateSingleShot(patrol);
  }

  updateBarrage(patrol) {
    if (this.barrage === "complete") return;
    const {game} = this;
    const {time, position, hearing} = game.state;
    const {triggerX, triggerZ} = echoTutorialLayout;
    const flash = game.hearing().flash;
    if (this.barrage === "whiteout") {
      if (flash) return;
      this.barrage = "complete";
      this.say(echoTutorialText.overload, time);
      return;
    }
    if (flash) {
      if (this.barrage === "firing") this.barrage = "whiteout";
      return;
    }
    const [x, , z] = position;
    if (this.barrage === "waiting" && (x > triggerX || z < triggerZ[0] || z > triggerZ[1])) return;
    if (EchoWorld.distance(position, patrol.position) > 5.2 || hearing.pending || time - patrol.lastShot < 0.11) return;

    // Fire across the corridor. Training boosts the simulated exposure for this source even along reflected paths.
    this.barrage = "firing";
    patrol.yaw = Math.PI * 0.77;
    patrol.pitch = 0;
    if (!patrol.weapon.chambered) EchoWeapons.reload(patrol.weapon);
    const {muzzle, frame} = this.shotPose(patrol, time);
    if (!EchoWeapons.fire(patrol.weapon, time)) return;
    game.gunfire(patrol.weapon, muzzle, frame, {exposureBoost: 26.5});
    patrol.lastShot = time;
    const hit = EchoWorld.castBarrier(muzzle, frame.forward, 16);
    if (hit.surface) game.bulletImpact(muzzle, frame.forward, hit.distance, hit.surface);
  }

  updateSingleShot(patrol) {
    const {game} = this;
    const {time, position, yaw, pitch} = game.state;
    const {distance, unit, sub, clamp} = EchoWorld;
    const [x, , z] = patrol.position;
    const target = [position[0], 1.24, position[2]];
    patrol.yaw = Math.atan2(target[0] - x, target[2] - z);
    const {muzzle, frame} = this.shotPose(patrol, time);
    if (!EchoWeapons.fire(patrol.weapon, time)) return;
    this.shotQueued = false;
    this.hitAt = time;
    this.say(echoTutorialText.hit, time, true);
    patrol.lastShot = time;
    const direction = unit(sub(target, muzzle));
    const travel = Math.max(0.018, distance(target, muzzle) - 0.16);
    game.gunfire(patrol.weapon, muzzle, frame);
    game.projectileSound(muzzle, direction, travel);
    game.hitPlayer(muzzle, direction, travel);
    const [dx, dy, dz] = sub([x, 1.43, z], position);
    const turn = Math.atan2(dx, dz) - yaw;
    this.hitView = {
      yaw, pitch,
      yawTravel: Math.atan2(Math.sin(turn), Math.cos(turn)),
      pitchTravel: clamp(Math.atan2(dy, Math.hypot(dx, dz)), -1.27, 1.27) - pitch,
    };
    game.trigger = null;
    game.resetAimInput();
  }

  shotPose(patrol, time) {
    const muzzle = EchoWeapons.patrolMuzzle(patrol, EchoCharacterMotion.patrolPose(patrol, time));
    return {muzzle, frame: EchoWorld.camera(muzzle, patrol.yaw, patrol.pitch)};
  }

  refill() {
    const {game} = this;
    const {position, time, yaw} = game.state;
    const {move, camera} = EchoWorld;
    const {forward} = camera(position, yaw, 0);
    const landing = position.slice();
    move(landing, forward[0] * 0.64, forward[2] * 0.64, 0.22, this.walls);
    const launch = [position[0], position[1] + 0.72, position[2]];
    game.dropWeapon(EchoWeapons.loaded("G19"), landing, yaw, launch);
    this.say(echoTutorialText.ammo, time, true);
  }

  wallContact(from, requested, stopped, radius) {
    const {overlapsBody, clamp} = EchoWorld;
    const blockedX = Math.abs(requested[0] - stopped[0]) > 0.0001;
    const blockedZ = Math.abs(requested[2] - stopped[2]) > 0.0001;
    for (const wall of this.walls) {
      if (!(blockedX && overlapsBody(wall, requested[0], from[2], radius)) &&
          !(blockedZ && overlapsBody(wall, stopped[0], requested[2], radius))) continue;
      const side = from[2] > wall.center[2] ? 1 : -1;
      return {
        door: wall, normal: [0, 0, side],
        position: [clamp(stopped[0], wall.min[0] + 0.04, wall.max[0] - 0.04), from[1] - 0.10, wall.center[2]],
      };
    }
    return null;
  }

  showWallNotice({door, position, normal}, time) {
    const {clamp, scale} = EchoWorld;
    const width = Math.min(1.5, door.size[0] * 0.88);
    const center = [clamp(position[0], door.min[0] + width / 2, door.max[0] - width / 2),
      position[1], position[2]];
    this.wallNotice = {center, normal: scale(normal, -1), width, time};
  }

  wallSign(time) {
    if (!this.wallNotice) return null;
    const age = time - this.wallNotice.time;
    if (age >= 1.12) return null;
    return {...this.wallNotice, alpha: EchoWorld.clamp(Math.min(age / 0.14, (1.12 - age) / 0.54), 0, 1)};
  }
}

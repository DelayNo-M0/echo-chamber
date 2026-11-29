"use strict";

const echoDifficulty = {
  easy: {whiteout: false, patrolRange: 18, reaction: 0.72, burstRounds: 2, shotPause: 0.23, burstPause: 1.85, threatMemory: 2.7, aimSpread: 0.079},
  standard: {whiteout: true, patrolRange: 24, reaction: 0.38, burstRounds: 3, shotPause: 0.125, burstPause: 1.18, threatMemory: 3.4, aimSpread: 0.041},
  hard: {whiteout: true, patrolRange: EchoWorld.tuning.patrolVision.range, reaction: 0, burstRounds: 3,
    shotPause: 0, burstPause: 0.68, threatMemory: 4.8, aimSpread: 0, longBursts: true},
};

const echoPatrolBurst = {
  short: [-0.43, 0.07, 0.44],
  long: [-0.58, 0.07, 0.64, -0.50, 0.50, -0.07, 0.63, -0.56, 0.42, 0.045],
  longChance: 0.30,
  interval: 0.145,
};

const echoIntro = [
  {at: 0.32, sound: "parking"},
  {at: 1.52, sound: "readyMechanism"},
  {at: 2.12, sound: "doorOpen"},
  {at: 2.82, sound: "doorClose", scan: true},
];

const echoAimTapTravel = 9;

class EchoGame {
  constructor() {
    this.canvas = document.getElementById("world");
    this.menu = document.getElementById("menu");
    this.result = document.getElementById("result");
    this.notice = document.getElementById("notice");
    this.primary = document.getElementById("primary");
    this.restart = document.getElementById("restart");
    this.tutorialCaption = document.getElementById("tutorial-caption");
    this.tutorialFade = document.getElementById("tutorial-fade");
    this.tutorialTransition = null;
    this.mode = "first-entry";
    this.resumeMode = "intro";
    this.keys = new Set();
    this.state = null;
    this.locked = false;
    this.aimMouse = false;
    this.aimToggled = false;
    this.aimPress = null;
    this.mousePosition = null;
    this.trigger = null;
    this.pausedView = null;
  }

  async initialize(assets) {
    this.acoustics = new EchoAcoustics();
    await nextStartupFrame();
    this.cover = new EchoCover();
    await nextStartupFrame();
    this.renderer = new EchoRenderer(this.canvas, this.acoustics);
    await this.renderer.prepare();
    this.renderer.loadMeshes(assets.models);
    this.progress = new EchoProgress();
    this.ui = new EchoMenu(this);
    this.audio = new EchoAudio(assets.audio, this.ui.preferences.volume / 100);
    const audioPreparation = this.audio.prepare().catch(() => {});
    this.menuMusic = new EchoMenuMusic(this.ui.preferences.musicVolume / 100, this.ui.preferences.musicOrder);
    this.menuMusic.onChange = () => this.ui.updateMusic();
    this.menuMusic.onProgress = () => this.ui.updateMusicProgress();
    this.ui.scene.music = this.menuMusic;
    this.ui.updateMusic();
    this.ending = new EchoEnding(() => this.showScreen("won"));
    this.bindControls();
    await nextStartupFrame();
    this.ui.scene.warmHome();
    await audioPreparation;
    this.lastFrame = performance.now();
    requestAnimationFrame((now) => this.frame(now));
    return this;
  }

  inRound() {
    return this.mode === "intro" || this.mode === "playing";
  }

  actionsLocked() {
    return this.state?.lesson?.locksActions(this.state.time) === true;
  }

  lockedElement() {
    return document.pointerLockElement || document.webkitPointerLockElement || document.mozPointerLockElement;
  }

  resetAimInput() {
    this.aimMouse = false;
    this.aimToggled = false;
    this.aimPress = null;
    this.mousePosition = null;
  }

  bindControls() {
    this.primary.addEventListener("click", () => this.begin(this.mode === "paused", this.mode === "lost" && this.state.tutorial));
    this.ui.tutorialButton.addEventListener("click", () => this.begin(false, true));
    this.restart.addEventListener("click", () => this.begin(false, this.state?.tutorial));
    window.addEventListener("keydown", (event) => {
      if (!this.inRound()) {
        this.ui.keydown(event);
        return;
      }
      const code = echoKeyCode(event);
      if (code === "ContextMenu" || (event.shiftKey && code === "F10")) {
        event.preventDefault();
        return;
      }
      if (this.pressInput(code, event)) event.preventDefault();
    });
    window.addEventListener("keyup", (event) => this.releaseInput(echoKeyCode(event), false, event));
    window.addEventListener("blur", () => this.pause());
    window.addEventListener("pagehide", () => {
      this.trigger = null;
      this.menuMusic.pause();
      this.audio.stopVoices();
      this.audio.setHearing();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.pause();
    });
    const updateLock = () => {
      const wasLocked = this.locked;
      this.locked = this.lockedElement() === this.canvas;
      this.mousePosition = null;
      if (wasLocked && !this.locked) this.pause();
    };
    for (const name of ["pointerlockchange", "webkitpointerlockchange", "mozpointerlockchange"]) {
      document.addEventListener(name, updateLock);
    }
    window.addEventListener("mousemove", (event) => this.moveMouse(event));
    const consume = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const name of ["contextmenu", "dragstart"]) {
      window.addEventListener(name, (event) => {
        if (this.inRound()) consume(event);
      }, true);
    }
    window.addEventListener("auxclick", (event) => {
      if (this.inRound() && (event.button === 1 || event.button === 2)) consume(event);
    }, true);
    window.addEventListener("mousedown", (event) => {
      if (!this.inRound()) return;
      const code = "Mouse" + event.button;
      if (!echoMouseBits[code]) return;
      const handled = (this.locked || event.target === this.canvas) && this.pressInput(code, event);
      if (handled || event.button !== 0) consume(event);
    }, true);
    this.canvas.addEventListener("pointerdown", (event) => {
      if (!this.inRound() || event.pointerType !== "mouse") return;
      const code = "Mouse" + event.button;
      const action = this.ui.actionFor(code);
      if (action === "aim") this.pressInput(code, event);
      if (this.locked || !this.canvas.setPointerCapture) return;
      if (event.button !== 2 && action !== "aim" && action !== "fire") return;
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // Mouse releases are also observed at the window.
      }
    });
    window.addEventListener("mouseup", (event) => {
      this.releaseInput("Mouse" + event.button, false, event);
      if (this.inRound() && (event.button === 1 || event.button === 2)) consume(event);
    }, true);
    window.addEventListener("pointerup", (event) => {
      if (event.pointerType === "mouse") this.recoverMouseButtons(event);
    }, true);
    window.addEventListener("pointercancel", (event) => {
      if (event.pointerType !== "mouse") return;
      for (const code of Object.keys(echoMouseBits)) this.releaseInput(code, true);
    }, true);
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.graphicsUnavailable = true;
      this.pause();
      this.showNotice("图形设备已断开。重新加载这个页面即可重试。");
      this.ui.updateStartAvailability();
      this.restart.disabled = true;
    });
  }

  pressInput(code, event) {
    const action = code === "Escape" ? "pause" : this.ui.actionFor(code);
    if (!action) return false;
    if (action === "pause") {
      if (!event.repeat) this.pause();
      return true;
    }
    if (this.mode !== "playing" || this.keys.has(code) || event.repeat) return true;
    this.keys.add(code);
    if (action === "fire") this.pressTrigger(code);
    if (action === "aim" && !this.actionsLocked()) {
      this.aimPress = {code, x: event.clientX, y: event.clientY, dragged: false, locked: this.locked,
        at: performance.now(), timeStamp: event.timeStamp};
      this.aimMouse = true;
    }
    if (action === "interact" || action === "execute") this.interact(action === "execute" ? "V" : "F");
    return true;
  }

  releaseInput(code, cancelled = false, event = null) {
    this.keys.delete(code);
    if (this.trigger?.input === code) this.trigger = null;
    const press = this.aimPress;
    if (!press || press.code !== code) return;
    if (!cancelled && this.mode === "playing") {
      const timestamp = event?.timeStamp;
      const elapsed = press.timeStamp > 0 && timestamp >= press.timeStamp ?
        timestamp - press.timeStamp : performance.now() - press.at;
      const moved = press.dragged || Math.hypot(event?.clientX - press.x, event?.clientY - press.y) > echoAimTapTravel;
      const isTap = elapsed < EchoWorld.tuning.aimTapTime && (!echoMouseBits[code] || press.locked || this.locked || !moved);
      this.aimToggled = isTap && !this.aimToggled;
    }
    this.aimMouse = false;
    this.aimPress = null;
  }

  recoverMouseButtons(event) {
    if (typeof event.buttons !== "number") return;
    for (const [code, mask] of Object.entries(echoMouseBits)) {
      if (this.keys.has(code) && !(event.buttons & mask)) this.releaseInput(code, false, event);
    }
  }

  held(action) {
    const code = this.ui.preferences.bindings[action];
    if (code === "Shift") return this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    return this.keys.has(code);
  }

  moveMouse(event) {
    const prior = this.mousePosition;
    const {clientX: x, clientY: y, buttons} = event;
    this.mousePosition = [x, y];
    if (this.mode !== "playing" || this.actionsLocked()) return;
    const press = this.aimPress;
    if (press && echoMouseBits[press.code] && Math.hypot(x - press.x, y - press.y) > echoAimTapTravel) press.dragged = true;
    this.recoverMouseButtons(event);
    if (!this.locked && ((buttons & 2) || !(event.target === this.canvas || (buttons & 4)))) return;
    const dx = this.locked ? event.movementX || 0 : prior ? x - prior[0] : 0;
    const dy = this.locked ? event.movementY || 0 : prior ? y - prior[1] : 0;
    const {clamp} = EchoWorld;
    const view = this.ui.preferences.view;
    const sensitivity = view ? (view.hipSensitivity + (view.aimSensitivity - view.hipSensitivity) * this.state.aim) / 100 : undefined;
    this.turn(clamp(dx, -130, 130) * 0.00235, -clamp(dy, -130, 130) * 0.00235, sensitivity);
  }

  captureMouse() {
    const request = this.canvas.requestPointerLock || this.canvas.webkitRequestPointerLock || this.canvas.mozRequestPointerLock;
    if (!request || this.lockedElement() === this.canvas) return;
    try {
      const lock = request.call(this.canvas);
      if (lock && typeof lock.catch === "function") lock.catch(() => {});
    } catch {
      // The mouse and keyboard controls still work without pointer lock.
    }
  }

  begin(resuming, tutorial = false) {
    if (this.graphicsUnavailable || this.inRound() || this.tutorialTransition) return;
    if (resuming ? this.mode !== "paused" : !tutorial && !this.progress.tutorialCompleted) return;
    try {
      const audioReady = this.audio.start();
      if (!resuming) this.newRound(tutorial);
      const round = this.state;
      this.mode = resuming ? this.resumeMode : "intro";
      if (round.walkman) this.menuMusic.activate();
      else if (!resuming) {
        const fade = this.menuMusic.fadeOut();
        round.musicFading = Boolean(this.menuMusic.fading);
        fade.then(() => { round.musicFading = false; });
      }
      document.documentElement.classList.add("in-play");
      this.result.hidden = true;
      this.notice.hidden = true;
      this.ui.hide();
      this.pausedView = null;
      this.lastFrame = performance.now();
      this.audio.setListener(this.camera());
      this.updateTinnitusAudio();
      audioReady.catch((error) => {
        if (!this.inRound()) return;
        this.pause();
        this.showNotice(this.audio.media ? error.message : "音频启动失败。点继续游戏重试。");
      });
      this.captureMouse();
    } catch (error) {
      this.showNotice(error.message);
    }
  }

  newRound(tutorial = false) {
    const {tuning, start, patrols, phones} = EchoWorld;
    const lesson = tutorial ? new EchoTutorial(this) : null;
    const actors = lesson?.actors ?? patrols;
    const {difficulty, equipment, walkman} = this.ui.preferences;
    this.audio.stopVoices();
    if (EchoWorld.resetSolids()) this.refreshGeometry();
    this.renderer.applyMeshes();
    this.keys.clear();
    this.resetAimInput();
    this.trigger = null;
    this.state = {
      time: 0, position: start.slice(), yaw: EchoWorld.startYaw, pitch: 0, lean: 0,
      tutorial, lesson, difficulty: echoDifficulty[tutorial ? "standard" : difficulty],
      difficultyId: tutorial ? "tutorial" : difficulty, equipment,
      health: tuning.health, waves: [], footprints: [], impacts: [], bulletHits: [], airHits: [], stains: [], airDoor: null, shots: 0,
      weapon: EchoWeapons.loaded(equipment === "mpx" ? "MPX" : "G19"), drops: [], hitsTaken: 0, roundResult: null,
      walkman, walkmanEligible: walkman, musicFading: false,
      introCue: 0, playStart: 0, aim: 0, quietBlend: 0, execution: null, bumpReady: 0,
      viewTravel: 0, viewStride: 0, viewTurn: {delta: 0, palm: 0, arm: 0},
      senseFocus: 0,
      stepTravel: 0, nextFoot: -1, endingAt: null,
      hearing: new EchoHearing(!tutorial && equipment === "headphones" ? 5 : 1),
      phone: lesson?.phone ?? phones[Math.floor(Math.random() * phones.length)],
      phoneBuzz: -Infinity, nextPhoneBuzz: Infinity, phoneEchoAt: Infinity, footMasks: [], casings: new EchoCasings(),
      patrols: actors.map(({route, phase, weapon = "MPX", caller = false, yaw, lessonRole}, index) => ({
        position: [route[0][0], tuning.eyeHeight, route[0][1]],
        route, index: 1, id: index, alive: true, defeatedAt: null, health: tuning.health,
        yaw: yaw ?? Math.atan2(route[1][0] - route[0][0], route[1][1] - route[0][1]), pitch: 0,
        caller, lessonRole, nextWhisper: tuning.introLength + 0.18, whisperAt: null, whisperWave: null,
        weapon: caller ? null : EchoWeapons.loaded(weapon), burst: null, nextBurst: 0, threat: null, targetSince: null,
        reloadEnds: null, reloadCover: null, exitCover: null,
        retreatPoint: null, retreatUntil: 0,
        stepTravel: phase, nextFoot: -1, stuckTime: 0, motionTravel: phase, moving: false, lastShot: -Infinity, hitAt: -Infinity,
      })),
    };
  }

  showNotice(text) {
    this.notice.textContent = text;
    this.notice.hidden = false;
  }

  clearRoundInput() {
    document.documentElement.classList.remove("in-play");
    this.audio.setHearing();
    this.keys.clear();
    this.resetAimInput();
    this.trigger = null;
    if (this.state) {
      this.state.viewTurn.delta = 0;
      this.state.lean = 0;
    }
    const exitLock = document.exitPointerLock || document.webkitExitPointerLock || document.mozExitPointerLock;
    if (exitLock && this.lockedElement() === this.canvas) exitLock.call(document);
  }

  showScreen(mode) {
    this.mode = mode;
    this.clearRoundInput();
    this.ending.close();
    this.ui.show(mode);
    this.progress.show(mode === "won" ? this.state.roundResult : null);
    if (!this.result.hidden) {
      this.result.textContent = "用时 " + Math.ceil(this.state.time - this.state.playStart) + " 秒　开枪 " + this.state.shots + " 次";
    }
    this.primary.focus({preventScroll: true});
  }

  returnToMenu() {
    this.mode = "menu";
    this.audio.stopVoices();
    this.clearRoundInput();
    this.ending.close();
    this.state = null;
    this.pausedView = null;
    if (EchoWorld.resetSolids()) this.refreshGeometry();
    this.ui.scene.reset();
    this.ui.show("home");
    this.menuMusic.activate();
    this.progress.show(null);
    this.ui.focusHomeAction();
  }

  pause() {
    if (!this.inRound()) return;
    this.resumeMode = this.mode;
    this.pausedView = this.playerView();
    this.audio.stopVoices();
    for (const patrol of this.state.patrols) {
      if (patrol.caller && patrol.whisperAt !== null) patrol.nextWhisper = this.state.time;
    }
    this.showScreen("paused");
  }

  setWalkman(enabled) {
    if (this.mode !== "paused" || this.state.walkman === enabled) return;
    this.state.walkman = enabled;
    if (enabled) this.menuMusic.activate(true);
    else {
      this.state.walkmanEligible = false;
      this.menuMusic.fadeOut(0.35);
    }
  }

  finish(won) {
    const {lesson} = this.state;
    this.menuMusic.fadeOut(0.35);
    this.audio.stopVoices();
    if (!won) {
      this.state.showDifficultyHint = !this.state.tutorial && this.progress.recordFailure();
      this.showScreen("lost");
      return;
    }
    if (lesson) {
      lesson.closing = true;
      this.mode = "tutorial-ending";
      this.clearRoundInput();
      this.audio.play("exit");
      this.tutorialTransition = {fadeAt: performance.now() + 3000, revealAt: null};
      this.tutorialFade.style.opacity = "0";
      this.tutorialFade.hidden = false;
      return;
    }
    this.state.roundResult ??= this.progress.recordWin(this.state);
    this.mode = "ending";
    this.clearRoundInput();
    this.audio.play("exit");
    this.ending.open(EchoWorld.tuning.endingFade);
  }

  advanceTutorialTransition(now) {
    const transition = this.tutorialTransition;
    if (!transition) return;
    const duration = 560;
    if (transition.revealAt === null) {
      const opacity = EchoWorld.clamp((now - transition.fadeAt) / duration, 0, 1);
      this.tutorialFade.style.opacity = opacity;
      if (opacity < 1) return;
      this.progress.completeTutorial();
      transition.revealAt = now;
      this.returnToMenu();
    } else {
      const opacity = Math.max(0, 1 - (now - transition.revealAt) / duration);
      this.tutorialFade.style.opacity = opacity;
      if (opacity > 0) return;
      this.tutorialFade.hidden = true;
      this.tutorialTransition = null;
    }
  }

  canPickUp() {
    return Boolean(this.targetInteraction("phone", [this.state.phone], EchoWorld.tuning.pickupRadius));
  }

  doorSoundPoint(door = EchoWorld.door) {
    const axis = door.size[0] < door.size[2] ? 0 : 2;
    const source = [door.center[0], 0.96, door.center[2]];
    const side = this.state.position[axis] > door.center[axis] ? 1 : -1;
    source[axis] += side * (door.size[axis] * 0.5 + 0.048);
    return source;
  }

  doorIsOccupied(door) {
    const {tuning, overlapsBody} = EchoWorld;
    const [x, , z] = this.state.position;
    return overlapsBody(door, x, z, tuning.bodyRadius) || this.state.patrols.some((patrol) =>
      patrol.alive && overlapsBody(door, patrol.position[0], patrol.position[2], 0.29));
  }

  doorSigns() {
    const {doors, tuning, clamp, distance, restrictedPlane} = EchoWorld;
    const {position} = this.state;
    const signs = [];
    for (const door of doors) {
      if (!door.signCenter || !door.open) continue;
      const {axis, outward, plane} = restrictedPlane(door);
      if ((position[axis] - plane) * outward >= 0) continue;
      const center = door.signCenter;
      const range = distance(position, center);
      if (range >= tuning.restrictedDoorReach) continue;
      const width = door.size[2 - axis] * 0.87;
      signs.push({center, width, normal: door.blockedSide, alpha: clamp((tuning.restrictedDoorReach - range) / 0.92, 0, 1)});
    }
    const wallSign = this.state.lesson?.wallSign(this.state.time);
    if (wallSign) signs.push(wallSign);
    return signs;
  }

  interaction(key) {
    if (this.mode !== "playing" || this.state.endingAt !== null || this.state.execution || this.actionsLocked()) return null;
    const {doors, tuning} = EchoWorld;
    const {position, time, drops, phone} = this.state;
    if (key !== "F") {
      const execution = this.executionTarget();
      if (execution || key === "V") return execution;
    }
    let nearest = this.targetInteraction("phone", [phone], tuning.pickupRadius);
    const entry = this.targetInteraction("door", doors.filter((door) => !door.open || !this.doorIsOccupied(door)), tuning.doorReach);
    if (entry && (!nearest || entry.distance < nearest.distance)) nearest = entry;
    for (const drop of drops) {
      if (!drop.landed || Math.hypot(drop.position[0] - position[0], drop.position[2] - position[2]) > tuning.weaponReach + 0.48) continue;
      const item = this.targetInteraction("weapon", EchoWeapons.droppedModel(drop, time), tuning.weaponReach);
      if (item && (!nearest || item.distance < nearest.distance)) nearest = {...item, drop};
    }
    return nearest;
  }

  targetInteraction(kind, bodies, reach) {
    const {closestPoint, distance, blocked, add, sub, unit, scale} = EchoWorld;
    const {position} = this.state;
    let target = null;
    for (const body of bodies) {
      const point = closestPoint(body, position);
      const delta = sub(position, point);
      if (Math.hypot(delta[0], delta[2]) > reach) continue;
      const gap = distance(position, point);
      if (target && gap >= target.distance) continue;
      const anchor = add(point, scale(unit(delta), 0.072));
      if (!blocked(position, anchor)) target = {kind, anchor, distance: gap, body};
    }
    return target;
  }

  interact(key = "F") {
    const action = this.interaction(key);
    if (!action) return;
    if (action.kind === "execution") {
      this.executePatrol(action.patrol);
      return;
    }
    if (action.kind === "phone") {
      this.finish(true);
      return;
    }
    if (action.kind === "weapon") {
      const {state} = this;
      const {position, yaw} = state;
      const original = state.weapon;
      this.trigger = null;
      state.drops.splice(state.drops.indexOf(action.drop), 1);
      state.weapon = action.drop.weapon;
      const landing = position.slice();
      const {right, forward} = EchoWorld.camera(position, yaw, 0);
      EchoWorld.move(landing, right[0] * 0.70 + forward[0] * 0.45, right[2] * 0.70 + forward[2] * 0.45, 0.23, state.lesson?.walls);
      this.dropWeapon(original, landing, yaw + 0.46, [position[0], 1.08, position[2]]);
      this.reveal("handling", "weaponPickup", position, {local: true, gain: 0.78});
      return;
    }
    const door = action.body;
    door.open = !door.open;
    this.refreshGeometry();
    const point = this.doorSoundPoint(door);
    this.reveal("door", door.open ? "doorOpen" : "doorClose", point, {room: this.acoustics.enclosure(point)});
  }

  leanView() {
    const {position, yaw, lean} = this.state;
    if (!lean) return {position, amount: 0};
    const {add, castBarrier, length, scale, tuning} = EchoWorld;
    const {reach, dip, clearance} = tuning.lean;
    const offset = [lean * reach * Math.cos(yaw), -dip * Math.abs(lean), -lean * reach * Math.sin(yaw)];
    const span = length(offset);
    const direction = scale(offset, 1 / span);
    const obstacle = castBarrier(position, direction, span + clearance, 0.001);
    const travel = Math.max(0, obstacle.distance - clearance) / span;
    return {position: add(position, scale(offset, travel)), amount: lean * travel};
  }

  camera(kick = null) {
    const {yaw, pitch} = this.state;
    const {camera, add, scale, tuning} = EchoWorld;
    const {position, amount} = this.leanView();
    const view = camera(position, yaw + (kick?.yaw ?? 0), pitch + (kick?.pitch ?? 0));
    const roll = (kick?.roll ?? 0) - tuning.lean.roll * amount;
    if (!roll) return view;
    const cosine = Math.cos(roll), sine = Math.sin(roll);
    return {...view, right: add(scale(view.right, cosine), scale(view.up, sine)),
      up: add(scale(view.up, cosine), scale(view.right, -sine))};
  }

  playerView() {
    const state = this.state;
    const view = this.ui.preferences.view;
    const hipFov = view?.hipFov ?? EchoWorld.tuning.worldFov;
    const aimFov = view?.aimFov ?? EchoWorld.tuning.aimedFov;
    const shotAge = EchoWeapons.shotAge(state.weapon, state.time);
    const kick = EchoWeapons.recoilAt(shotAge, state.aim, state.weapon);
    const execution = EchoCharacterMotion.executionAt(state.time - (state.execution?.start ?? -Infinity));
    const swing = Math.max(execution.weight, execution.lowered * 0.68);
    for (const axis of ["lift", "pitch", "yaw", "roll"]) kick[axis] *= 1 - execution.weight;
    const aim = state.aim;
    const fov = hipFov + (aimFov - hipFov) * aim * (1 - execution.lowered);
    const aspect = Math.max(1, this.canvas.clientWidth) / Math.max(1, this.canvas.clientHeight);
    const modelFov = EchoCharacterMotion.weaponFov(aim, aspect, state.weapon.name, execution);
    const motion = {time: state.time, step: state.viewTravel / 1.08, stride: state.viewStride, turn: state.viewTurn, shotAge,
      slideFrom: state.weapon.slideFrom, empty: EchoWeapons.empty(state.weapon), execution};
    return {camera: this.camera(kick), kick, aim, swing, fov, modelFov, motion};
  }

  turn(dx, dy, sensitivity = 1 - this.state.aim * 0.42) {
    const state = this.state;
    const yaw = dx * sensitivity;
    state.yaw = (state.yaw + yaw) % (2 * Math.PI);
    state.pitch = EchoWorld.clamp(state.pitch + dy * sensitivity, -1.27, 1.27);
    state.viewTurn.delta += yaw;
  }

  advanceViewTurn(dt) {
    if (dt <= 0) return;
    const turn = this.state.viewTurn;
    const target = 0.057 * Math.tanh(turn.delta / (2.3 * Math.max(dt, 0.010)));
    turn.delta = 0;
    turn.palm += (target - turn.palm) * (1 - Math.exp(-dt * 29));
    turn.arm += (turn.palm - turn.arm) * (1 - Math.exp(-dt * 10));
  }

  patrolParts(patrol) {
    const [x, , z] = patrol.position;
    return [
      EchoWorld.box("patrol", [x, 0.69, z], [0.88, 1.38, 0.88], false, false),
      EchoWorld.box("patrolHead", [x, 1.61, z], [0.46, 0.46, 0.46], false, false),
    ];
  }

  patrolVisual(patrol, time) {
    const imported = this.renderer.meshes.get("patrolModel");
    const pose = imported && imported === this.renderer.defaultMeshes.get("patrolModel") ?
      EchoCharacterMotion.patrolPose(patrol, time) : null;
    const size = pose ? EchoCharacterMotion.enemySize : imported?.size;
    let models = this.patrolParts(patrol);
    if (imported) {
      const [x, , z] = patrol.position;
      const center = [x, size[1] * 0.5, z];
      const model = EchoWorld.box("patrolModel", center, size, false, false);
      model.frame = EchoWorld.camera(pose ? [x, 0, z] : center, pose?.yaw ?? patrol.yaw, 0);
      model.animatedMesh = pose;
      model.silhouette = true;
      models = [model];
    }
    if (patrol.lessonRole === "hit") {
      for (const model of models) model.tutorialSense = true;
    }
    if (patrol.alive) {
      if (patrol.weapon) return [...models, ...EchoWeapons.patrolModel(patrol, pose, time)];
      const phone = EchoCharacterMotion.callerPhone;
      if (phone) {
        const [x, , z] = patrol.position;
        const frame = EchoWorld.camera([x, 0, z], pose?.yaw ?? patrol.yaw, 0);
        models.push({...EchoWorld.box("patrolModel", EchoWorld.fromFrame(frame, phone.center), phone.size, false, false),
          frame, animatedMesh: phone, silhouette: true, callerPhone: true});
      }
      return models;
    }
    const dissolve = (time - patrol.defeatedAt) / EchoWorld.tuning.patrolDissolveTime;
    return models.map((model) => ({...model, dissolve, dissolveHeight: size?.[1] ?? 1.84}));
  }

  dropVisuals() {
    const {position, drops, time, weapon} = this.state;
    const {distance, tuning} = EchoWorld;
    const empty = EchoWeapons.empty(weapon);
    return drops.flatMap((drop) => {
      const proximity = Math.max(0, 1 - distance(position, drop.position) / tuning.emptyPickupRange);
      const pulse = 0.13 + 0.24 * (0.5 + 0.5 * Math.cos((time - drop.time) * 3.6));
      return EchoWeapons.droppedModel(drop, time, empty && drop.landed ? pulse * proximity : 0);
    });
  }

  hearing() {
    const {hearing, time, difficulty} = this.state;
    const exposure = hearing.read(time);
    if (difficulty.whiteout) return exposure;
    const visibleRange = EchoWorld.tuning.tinnitus.easyVisualRange;
    return {...exposure, flash: null, range: visibleRange + (1 - visibleRange) * exposure.range};
  }

  updateTinnitusAudio() {
    const {muffle, ringing} = this.hearing();
    this.audio.setHearing(muffle, ringing);
  }

  probe(kind, origin, field = this.acoustics.emit(origin), reflection = 0, weapon) {
    const state = this.state;
    const {range} = this.hearing();
    if (range > 0) state.waves.push(this.renderer.createWave(field, state.time, kind, range, reflection, weapon));
    return field;
  }

  reveal(kind, name, origin, {local = false, ...options} = {}) {
    const field = this.probe(kind, origin);
    if (local) {
      this.audio.play(name, options);
    } else {
      this.audio.spatial(name, field, this.acoustics, this.leanView().position, options);
    }
    return field;
  }

  refreshGeometry() {
    this.acoustics.refresh();
    this.cover.refresh();
    this.renderer.buildWorld();
    if (this.state) this.state.waves = this.state.waves.filter((wave) => wave.kind !== "whisper");
  }

  gunfire(weapon, muzzle, frame, {ejection = null, exposureBoost = 0} = {}) {
    const state = this.state;
    const field = this.acoustics.emit(muzzle);
    state.casings.eject(muzzle, frame, state.time, ejection);
    const profile = EchoWeapons.acoustics[weapon.name] ?? EchoWeapons.acoustics.G19;
    const level = EchoWeapons.ammunition[weapon.ammo] ?? EchoWeapons.ammunition.pistol;
    const listener = this.leanView().position;
    state.hearing.shot(field, listener, level + exposureBoost, state.time);
    const {delay, duration, strength, reflection} = this.audio.gunshot(profile.sound, field, this.acoustics, listener);
    this.probe("shot", muzzle, field, reflection, profile);
    const arrival = state.time + delay;
    state.footMasks.push({duration, strength, arrival, expires: arrival + duration});
    return field;
  }

  footVisibility() {
    let mask = 0;
    for (const burst of this.state.footMasks) {
      const age = this.state.time - burst.arrival;
      if (age < 0 || age >= burst.duration) continue;
      mask = Math.max(mask, burst.strength * Math.pow(1 - age / burst.duration, 1.42));
    }
    return 1 - mask;
  }

  aimContact(origin, direction) {
    const wall = EchoWorld.castBarrier(origin, direction, 30);
    let surface = wall.surface;
    let nearest = wall.distance;
    let target = null;
    for (const patrol of this.state.patrols) {
      if (!patrol.alive) continue;
      for (const part of this.patrolParts(patrol)) {
        const hit = EchoWorld.rayBox(origin, direction, part, 0.018, nearest);
        if (hit < nearest) {
          nearest = hit;
          surface = part;
          target = patrol;
        }
      }
    }
    return {distance: nearest, surface, target};
  }

  breakProp(surface, origin) {
    surface.broken = true;
    this.refreshGeometry();
    this.reveal("break", "objectBreak", origin);
  }

  projectileSound(origin, direction, reach, local = false) {
    if (reach < 0.06) return;
    const {add, sub, scale, dot, clamp, distance} = EchoWorld;
    const listener = this.leanView().position;
    const limit = reach - 0.024;
    const travel = clamp(dot(sub(listener, origin), direction), Math.min(limit * 0.55, 1.05), limit);
    const point = add(origin, scale(direction, travel));
    if (!local && distance(listener, point) > 7.5) return;
    this.audio.spatial("projectileCrack", this.acoustics.emit(point), this.acoustics, listener,
      {gain: local ? 0.63 : 1, delay: 0.021 + Math.min(0.042, travel * 0.0035)});
  }

  bulletImpact(origin, direction, distance, surface = null, actor = false, local = false) {
    const state = this.state;
    const {add, scale, impactNormal} = EchoWorld;
    const contact = add(origin, scale(direction, distance));
    const normal = impactNormal(surface, contact, direction);
    const point = add(origin, scale(direction, Math.max(0, distance - 0.027)));
    if (actor) this.stainHit(contact, direction);
    else state.bulletHits.push(EchoWater.createImpact(contact, normal, state.time, surface));
    const name = actor ? "actorImpact" : surface?.breakable ? "woodImpact" : "bulletImpact";
    const delay = actor ? 0.063 : 0.029 + Math.min(0.079, distance * 0.0045);
    this.reveal("impact", name, point, {local, delay, gain: actor && local ? EchoWorld.tuning.playerHitGain : 1});
    return point;
  }

  stainHit(contact, direction) {
    const {state, renderer} = this;
    const stains = EchoHitStains.create(contact, direction, state.time, renderer.mapDepth);
    if (!stains.length) return;
    state.stains.push(...stains);
    const excess = state.stains.length - EchoHitStains.limit;
    if (excess > 0) state.stains.splice(0, excess);
  }

  alertPatrols(field, range, duration) {
    for (const patrol of this.state.patrols) {
      if (!patrol.alive) continue;
      const path = field.pathTo(patrol.position);
      if (path.distance < range) {
        const [x, , z] = field.source;
        patrol.threat = {position: [x, EchoWorld.tuning.eyeHeight, z],
          until: Math.max(this.state.time + duration, patrol.threat?.until ?? 0)};
      }
    }
  }

  pressTrigger(input = null) {
    const state = this.state;
    if (this.mode !== "playing" || state.endingAt !== null || state.execution || this.trigger || this.actionsLocked()) return;
    const {weapon, time} = state;
    if (EchoWeapons.fireInterval(weapon.name) && weapon.chambered) {
      this.trigger = {weapon, pressedAt: time, input};
      this.advanceTrigger();
    } else this.fire();
  }

  advanceTrigger() {
    if (!this.trigger) return;
    const {weapon, pressedAt} = this.trigger;
    const state = this.state;
    if (this.mode !== "playing" || state.weapon !== weapon || state.endingAt !== null || state.execution || !weapon.chambered) {
      this.trigger = null;
      return;
    }
    const shotAt = Math.max(pressedAt, EchoWeapons.nextShotAt(weapon));
    if (state.time < shotAt) return;
    this.fire(shotAt);
    if (!weapon.chambered) this.trigger = null;
  }

  fire(shotAt = this.state?.time) {
    const state = this.state;
    if (this.mode !== "playing" || state.endingAt !== null || state.execution || this.actionsLocked()) return;
    const weapon = state.weapon;
    if (!weapon.chambered) {
      this.audio.play("weaponEmpty");
      return;
    }
    const {camera, kick, aim, swing, fov, modelFov, motion} = this.playerView();
    if (!EchoWeapons.fire(weapon, shotAt)) return;
    weapon.recoil = EchoWeapons.randomRecoil();
    state.shots += 1;

    const {add, sub, scale, unit, dot} = EchoWorld;
    const shot = EchoWeapons.aimedShot(camera, aim, kick.lift, swing, weapon.name, motion, fov, modelFov);
    const sight = this.aimContact(camera.position, shot.direction);
    const sightPoint = add(camera.position, scale(shot.direction, sight.distance + 0.035));
    let muzzle = shot.muzzle;
    const muzzleOffset = sub(muzzle, camera.position);
    const depth = dot(muzzleOffset, shot.direction);
    const available = Math.max(0.02, sight.distance - 0.045);
    if (depth > available) muzzle = add(camera.position, scale(muzzleOffset, available / depth));
    const direction = unit(sub(sightPoint, muzzle));
    const hit = this.aimContact(muzzle, direction);
    this.audio.setListener(camera);
    const field = this.gunfire(weapon, muzzle, camera, {ejection: shot.port});
    this.alertPatrols(field, 14.4, 5.4);
    const {target, surface, distance} = hit;
    this.projectileSound(muzzle, direction, distance, true);
    const damageable = target && !state.lesson?.protects(target, state.time);
    const point = surface ? this.bulletImpact(muzzle, direction, distance, surface, Boolean(damageable)) : null;
    if (damageable) {
      const headshot = surface.role === "patrolHead";
      target.health -= headshot ? EchoWorld.tuning.health : 1;
      target.hitAt = state.time;
      if (target.health <= 0) this.disablePatrol(target, true, headshot ? "headshot" : "shot");
    }
    if (surface?.breakable) this.breakProp(surface, point);
    if (EchoWeapons.empty(weapon)) state.lesson?.refill();
  }

  disablePatrol(patrol, playCue = true, method = null) {
    if (!patrol.alive || this.state.lesson?.protects(patrol, this.state.time)) return;
    patrol.alive = false;
    patrol.defeatedAt = this.state.time;
    patrol.defeatMethod = method;
    patrol.health = 0;
    patrol.burst = null;
    if (patrol.caller) {
      this.audio.stopSound("callerWhisper");
      if (patrol.whisperWave) patrol.whisperWave.expires = this.state.time;
    }
    if (patrol.weapon) this.dropWeapon(EchoWeapons.loaded(patrol.weapon.name, patrol.weapon.ammo), patrol.position, patrol.yaw);
    if (playCue) this.audio.spatial("disabled", this.acoustics.emit(patrol.position), this.acoustics, this.state.position);
  }

  dropWeapon(weapon, [x, , z], yaw, launch = [x, 1.11, z]) {
    this.state.drops.push({position: [x, EchoWeapons.dropHeight(weapon.name), z], launch, yaw, time: this.state.time, landed: false, weapon});
  }

  executionTarget() {
    const {tuning, sub, distance, dot, blocked} = EchoWorld;
    const state = this.state;
    if (state.execution || this.hearing().flash) return null;
    const view = this.camera();
    let nearest = tuning.meleeReach;
    let action = null;
    for (const patrol of state.patrols) {
      if (!patrol.alive || state.lesson?.protects(patrol, state.time)) continue;
      const [x, , z] = patrol.position;
      const point = [x, 1.36, z];
      const range = distance(state.position, point);
      const facing = sub(point, state.position);
      if (range > nearest || dot(facing, view.forward) < range * 0.82 ||
          blocked(state.position, point)) continue;
      nearest = range;
      action = {kind: "execution", anchor: point, distance: range, patrol};
    }
    return action;
  }

  executePatrol(patrol) {
    const state = this.state;
    if (state.execution || !patrol.alive || state.lesson?.protects(patrol, state.time)) return;
    this.trigger = null;
    state.execution = {patrol, start: state.time, swung: false, hit: false};
    patrol.moving = false;
    this.advanceExecution();
  }

  advanceExecution() {
    const state = this.state;
    const execution = state.execution;
    if (!execution) return;
    const {patrol, start} = execution;
    const {executionSweep, executionImpact, executionDuration} = EchoCharacterMotion;
    const age = state.time - start;
    if (!execution.swung && age >= executionSweep) {
      execution.swung = true;
      const field = this.reveal("handling", "meleeSwing", state.position, {local: true});
      this.alertPatrols(field, 2.75, 1.65);
    }
    if (!execution.hit && age >= executionImpact) {
      execution.hit = true;
      const [x, , z] = patrol.position;
      const point = [x, 1.36, z];
      const direction = EchoWorld.unit([x - state.position[0], 0, z - state.position[2]]);
      this.stainHit(point, direction);
      const take = this.audio.takeFor("executionImpact");
      this.reveal("impact", "executionImpact", point, {local: true, at: point, gain: 1.10, take});
      this.disablePatrol(patrol, false, "melee");
    }
    if (age >= executionDuration) state.execution = null;
  }

  footstep(actor, heading, local, playbackRate, quiet = false) {
    const foot = actor.nextFoot;
    const side = foot * 0.135;
    actor.nextFoot *= -1;
    const x = actor.position[0] + Math.cos(heading) * side;
    const z = actor.position[2] - Math.sin(heading) * side;
    const ground = this.renderer.floorHeightAt(x, z);
    const position = [x, ground ?? 0, z];
    if (ground !== null) this.state.footprints.push({position, heading, foot, local, quiet, time: this.state.time});
    const field = this.reveal(quiet ? "quietStep" : "step", local ? "playerStep" : "patrolStep", [x, position[1] + 0.075, z],
      {local, playbackRate, gain: quiet ? 0.26 : 1});
    if (local) this.alertPatrols(field, quiet ? 0.85 : 2.9, quiet ? 1.2 : 2.2);
  }

  isQuiet() {
    return this.held("quiet");
  }

  movePlayer(dt, quiet = this.isQuiet()) {
    const state = this.state;
    if (this.actionsLocked()) return 0;
    const key = (name) => Number(this.held(name));
    this.turn((key("turnRight") - key("turnLeft")) * dt * 1.65, (key("lookUp") - key("lookDown")) * dt * 1.36);
    if (state.execution) return 0;
    const sideways = key("right") - key("left");
    const forward = key("forward") - key("back");
    if (!sideways && !forward) {
      state.airDoor = null;
      return 0;
    }

    const sx = Math.sin(state.yaw);
    const cx = Math.cos(state.yaw);
    const distance = (quiet ? EchoWorld.tuning.quietSpeed : EchoWorld.tuning.walkSpeed) * dt;
    const factor = distance / Math.hypot(sideways, forward);
    const before = state.position.slice();
    const [x, y, z] = before;
    const dx = (cx * sideways + sx * forward) * factor;
    const dz = (cx * forward - sx * sideways) * factor;
    const {bodyRadius} = EchoWorld.tuning;
    const moved = EchoWorld.move(state.position, dx, dz, bodyRadius, state.lesson?.walls);
    if (moved) state.lesson?.crossHitLine(before, state.position);
    const requested = [x + dx, y, z + dz];
    const contact = moved < distance - 0.0001 ?
      EchoWorld.restrictedContact(before, requested, state.position, bodyRadius) ??
        state.lesson?.wallContact(before, requested, state.position, bodyRadius) : null;
    if (contact && state.airDoor !== contact.door) {
      state.airHits.push(EchoWater.createImpact(contact.position, contact.normal, state.time, contact.door, {airWall: true}));
      if (state.lesson?.walls.includes(contact.door)) state.lesson.showWallNotice(contact, state.time);
    }
    state.airDoor = contact?.door ?? null;
    state.stepTravel += moved;
    if (state.stepTravel >= 0.76) {
      state.stepTravel -= 0.76;
      const heading = Math.atan2(state.position[0] - x, state.position[2] - z);
      this.footstep(state, heading, true, 0.96 + 0.08 * (Math.floor(state.time * 11) % 2), quiet);
    }
    if (moved < distance * 0.30 && state.time >= state.bumpReady) {
      this.audio.play("bump", {gain: quiet ? 0.32 : 1});
      state.bumpReady = state.time + 0.48;
    }
    return moved;
  }

  advanceLean(dt) {
    const state = this.state;
    const target = state.execution || this.actionsLocked() ? 0 : Number(this.held("leanRight")) - Number(this.held("leanLeft"));
    state.lean += (target - state.lean) * (1 - Math.exp(-dt * EchoWorld.tuning.lean.response));
    if (Math.abs(state.lean) < 0.001) state.lean = 0;
  }

  proximitySense(rangeScale) {
    if ((this.mode !== "playing" && this.mode !== "tutorial-ending") || rangeScale <= 0) return null;
    const {sense} = EchoWorld.tuning;
    const {position, senseFocus} = this.state;
    const blend = senseFocus * senseFocus * (3 - 2 * senseFocus);
    return {
      origin: [position[0], 0.88, position[2]],
      range: (sense.near.range + (sense.focused.range - sense.near.range) * blend) * rangeScale,
      strength: (sense.near.strength + (sense.focused.strength - sense.near.strength) * blend) * rangeScale,
    };
  }

  updatePatrol(patrol, dt, playerEye = this.leanView().position) {
    const state = this.state;
    const time = state.time;
    if (!patrol.alive || state.execution?.patrol === patrol) return;
    patrol.moving = false;

    const target = this.patrolTarget(patrol, state.position, playerEye);
    if (patrol.caller) {
      this.updateCaller(patrol, Boolean(target));
      return;
    }
    if (target) {
      patrol.targetSince ??= time;
      patrol.threat = {position: target.slice(), until: time + state.difficulty.threatMemory};
    } else {
      patrol.targetSince = null;
      patrol.burst = null;
      if (patrol.threat && time >= patrol.threat.until) patrol.threat = null;
    }
    if (!patrol.weapon.chambered) {
      this.updatePatrolReload(patrol, dt);
      return;
    }
    if (patrol.threat) {
      this.updatePatrolCombat(patrol, dt, target);
      return;
    }
    patrol.exitCover = null;
    patrol.retreatPoint = null;
    const [x, z] = patrol.route[patrol.index];
    if (this.travelPatrol(patrol, [x, patrol.position[1], z], dt, 1.23)) {
      patrol.index = (patrol.index + 1) % patrol.route.length;
    } else if (patrol.stuckTime > 0.8) {
      const reachable = patrol.route.findIndex(([x, z]) => EchoWorld.distance(patrol.position, [x, patrol.position[1], z]) > 0.45 &&
        this.cover.walkClear(patrol.position, [x, patrol.position[1], z]));
      if (reachable >= 0) patrol.index = reachable;
      patrol.stuckTime = 0;
    }
  }

  patrolTarget(patrol, player, playerEye = player) {
    const {tuning, camera, dot, sub, length, blocked} = EchoWorld;
    const eye = [patrol.position[0], 1.53, patrol.position[2]];
    const heading = camera(eye, patrol.yaw, patrol.pitch).forward;
    const sightRange = this.state.difficulty.patrolRange;
    const cone = Math.cos(tuning.patrolVision.halfAngle);
    const torso = [player[0], 1.32, player[2]];
    return [torso, playerEye].find((point) => {
      const offset = sub(point, eye);
      const range = length(offset);
      return range <= sightRange && dot(offset, heading) >= range * cone && !blocked(eye, point);
    }) ?? null;
  }

  updateCaller(patrol, visible) {
    const {time, position, waves} = this.state;
    if (visible) this.facePatrol(patrol, position);
    if (patrol.whisperAt === null && time < patrol.nextWhisper) return;
    patrol.whisperAt ??= time;
    const center = [patrol.position[0], 1.49, patrol.position[2]];
    const scale = Math.ceil(this.hearing().range * 4) / 4;
    if (scale > 0 && (!waves.includes(patrol.whisperWave) || patrol.whisperScale !== scale)) {
      if (patrol.whisperWave) patrol.whisperWave.expires = time;
      const field = this.acoustics.emit(center);
      patrol.whisperWave = this.renderer.createWave(field, patrol.whisperAt, "whisper", scale);
      patrol.whisperScale = scale;
      waves.push(patrol.whisperWave);
    }
    if (time >= patrol.nextWhisper) {
      const field = patrol.whisperWave?.field ?? this.acoustics.emit(center);
      this.audio.spatial("callerWhisper", field, this.acoustics, position,
        {gain: 0.92, wet: 0.55, room: this.acoustics.enclosure(center)});
      patrol.nextWhisper = time + 2.50;
    }
  }

  facePatrol(patrol, point) {
    const [dx, , dz] = EchoWorld.sub(point, patrol.position);
    patrol.yaw = Math.atan2(dx, dz);
    patrol.pitch = Math.atan2(point[1] - 1.30, Math.hypot(dx, dz));
  }

  updatePatrolCombat(patrol, dt, target) {
    const {distance, dot, sub} = EchoWorld;
    const {time, difficulty} = this.state;
    const threat = patrol.threat.position;
    if (patrol.exitCover && !target) {
      const reached = this.travelPatrol(patrol, patrol.exitCover, dt, 2.05);
      if (!reached && patrol.stuckTime < 0.75) return;
    }
    patrol.exitCover = null;
    if (target && distance(patrol.position, threat) < 8.2) {
      if (!patrol.retreatPoint || time >= patrol.retreatUntil) {
        patrol.retreatPoint = this.cover.retreat(patrol.position, threat, true);
        patrol.retreatUntil = time + 0.24;
      }
      if (patrol.retreatPoint && dot(sub(patrol.retreatPoint, patrol.position), sub(patrol.position, threat)) >= 0) {
        this.travelPatrol(patrol, patrol.retreatPoint, dt, 1.83);
      }
    } else patrol.retreatPoint = null;

    this.facePatrol(patrol, target ?? threat);
    if (!target) return;
    if (!patrol.burst) {
      if (time < Math.max(patrol.nextBurst, patrol.targetSince + difficulty.reaction)) return;
      const {short, long, longChance} = echoPatrolBurst;
      const useLong = difficulty.longBursts && patrol.weapon.name === "MPX" &&
        patrol.weapon.magazine + 1 >= long.length && Math.random() < longChance;
      patrol.burst = {offsets: useLong ? long : short.slice(0, difficulty.burstRounds), index: 0, nextAt: time};
    }
    const burst = patrol.burst;
    const shotAt = Math.max(burst.nextAt, EchoWeapons.nextShotAt(patrol.weapon));
    if (time < shotAt) return;
    this.firePatrolRound(patrol, target, burst.offsets[burst.index], shotAt);
    burst.index += 1;
    const shotInterval = EchoWeapons.fireInterval(patrol.weapon.name) || echoPatrolBurst.interval;
    burst.nextAt = shotAt + Math.max(difficulty.shotPause, shotInterval);
    if (burst.index === burst.offsets.length || !patrol.weapon.chambered) {
      patrol.nextBurst = time + difficulty.burstPause + patrol.id * 0.06;
      patrol.burst = null;
    }
  }

  updatePatrolReload(patrol, dt) {
    const {time} = this.state;
    if (patrol.reloadEnds !== null) {
      if (time + 0.000001 < patrol.reloadEnds) return;
      EchoWeapons.reload(patrol.weapon);
      patrol.reloadEnds = null;
      patrol.exitCover = patrol.reloadCover?.exit ?? null;
      patrol.reloadCover = null;
      patrol.nextBurst = time + 0.14 + this.state.difficulty.reaction;
      return;
    }
    patrol.burst = null;
    patrol.retreatPoint = null;
    if (!patrol.reloadCover && patrol.threat) {
      patrol.reloadCover = this.cover.forReload(patrol.position, patrol.threat.position);
    }
    const path = patrol.reloadCover?.path;
    if (path?.length) {
      if (this.travelPatrol(patrol, path[0], dt, 2.24)) path.shift();
      if (path.length && patrol.stuckTime < 0.76) return;
      if (path.length) {
        patrol.reloadCover = null;
        patrol.stuckTime = 0;
      }
    }
    patrol.reloadEnds = time + EchoWeapons.reloadTime;
    this.reveal("handling", "weaponReload", patrol.position);
  }

  firePatrolRound(patrol, target, spread, shotAt = this.state.time) {
    const state = this.state;
    if (!EchoWeapons.fire(patrol.weapon, shotAt)) return;
    const {add, sub, scale, unit, camera, castBarrier, rayBox, tuning} = EchoWorld;
    const muzzle = EchoWeapons.patrolMuzzle(patrol, EchoCharacterMotion.patrolPose(patrol, state.time));
    const frame = camera(muzzle, patrol.yaw, patrol.pitch);
    let lateral = spread * (patrol.id % 2 ? -1 : 1);
    let vertical = 0;
    if (state.difficulty.aimSpread > 0) {
      const error = EchoWorld.distance(muzzle, target) * state.difficulty.aimSpread;
      lateral += (2 * Math.random() - 1) * error;
      vertical = (2 * Math.random() - 1) * error * 0.48;
    }
    const aim = add(add(target, scale(frame.right, lateral)), scale(frame.up, vertical));
    const direction = unit(sub(aim, muzzle));
    const hit = castBarrier(muzzle, direction, 30);
    this.gunfire(patrol.weapon, muzzle, frame);
    patrol.lastShot = shotAt;
    const [x, , z] = state.position;
    const [headX, headY, headZ] = this.leanView().position;
    const r = tuning.bodyRadius;
    const torso = {min: [x - r, 0.12, z - r], max: [x + r, 1.43, z + r]};
    const head = {min: [headX - r, headY - 0.15, headZ - r], max: [headX + r, headY + 0.15, headZ + r]};
    const torsoDistance = rayBox(muzzle, direction, torso, 0.014, hit.distance);
    const headDistance = rayBox(muzzle, direction, head, 0.014, hit.distance);
    const player = headDistance < torsoDistance ? head : torso;
    const distance = Math.min(torsoDistance, headDistance);
    this.projectileSound(muzzle, direction, Math.min(distance, hit.distance));
    if (distance < hit.distance) {
      this.hitPlayer(muzzle, direction, distance, player);
    } else if (hit.surface) {
      const point = this.bulletImpact(muzzle, direction, hit.distance, hit.surface);
      if (hit.surface.breakable) this.breakProp(hit.surface, point);
    }
  }

  hitPlayer(muzzle, direction, distance, body = null) {
    const state = this.state;
    this.bulletImpact(muzzle, direction, distance, body, true, true);
    state.health -= 1;
    state.hitsTaken += 1;
    state.impacts.push({position: muzzle, time: state.time});
    if (state.health <= 0) {
      this.trigger = null;
      state.endingAt = state.time + EchoWorld.tuning.defeatDelay;
    }
  }

  travelPatrol(patrol, goal, dt, speed) {
    const [x, , z] = patrol.position;
    const dx = goal[0] - x, dz = goal[2] - z;
    const remaining = Math.hypot(dx, dz);
    if (remaining <= 0.14) {
      patrol.stuckTime = 0;
      return true;
    }
    const factor = Math.min(remaining, dt * speed) / remaining;
    patrol.yaw = Math.atan2(dx, dz);
    patrol.pitch = 0;
    const traveled = EchoWorld.move(patrol.position, dx * factor, dz * factor, 0.29);
    patrol.moving ||= traveled > dt * 0.13;
    patrol.motionTravel += traveled;
    patrol.stuckTime = traveled < dt * 0.14 ? patrol.stuckTime + dt : 0;
    patrol.stepTravel += traveled;
    if (patrol.stepTravel >= 0.66) {
      patrol.stepTravel -= 0.66;
      const heading = Math.atan2(patrol.position[0] - x, patrol.position[2] - z);
      this.footstep(patrol, heading, false, patrol.id ? 1.10 : 0.92);
    }
    return false;
  }

  advanceIntro(dt) {
    const state = this.state;
    if (state.musicFading || !this.audio.isReady()) return;
    state.time += dt;
    const door = this.doorSoundPoint();
    while (state.introCue < echoIntro.length && state.time >= echoIntro[state.introCue].at) {
      const cue = echoIntro[state.introCue++];
      if (cue.scan) {
        this.reveal("door", cue.sound, door, {room: this.acoustics.enclosure(door)});
      } else if (cue.sound === "doorOpen") {
        this.audio.spatial(cue.sound, this.acoustics.emit(door), this.acoustics, state.position);
      } else {
        const sound = cue.sound === "readyMechanism" && state.weapon.name === "MPX" ? "weaponReload" : cue.sound;
        this.audio.play(sound);
      }
    }
    if (state.time < EchoWorld.tuning.introLength) return;
    state.playStart = state.time;
    this.mode = "playing";
    state.lesson?.say(echoTutorialText.start, state.time);
  }

  updatePhone() {
    const state = this.state;
    const heard = state.lesson ? state.lesson.phoneNear(state.position) : EchoWorld.inPhoneRoom(state.position, state.phone);
    const point = state.lesson?.phoneSound ?? state.phone.center;
    if (state.phoneBuzz === -Infinity &&
      (heard || state.patrols.every((patrol) => !patrol.alive))) {
      state.nextPhoneBuzz = state.time;
    }
    if (state.time >= state.phoneEchoAt) {
      this.probe("phone", point);
      state.phoneEchoAt = Infinity;
    }
    if (state.time < state.nextPhoneBuzz) return;
    this.reveal("phone", "phone", point);
    state.phoneBuzz = state.time;
    state.nextPhoneBuzz = state.time + EchoWorld.tuning.phoneInterval;
    state.phoneEchoAt = state.time + EchoWorld.tuning.phoneSecondPulse;
  }

  advance(dt) {
    const state = this.state;
    const {tuning} = EchoWorld;
    state.time += dt;
    state.waves = state.waves.filter((wave) => state.time < wave.expires);
    state.footprints = state.footprints.filter((print) => state.time - print.time < tuning.footprintLife);
    state.impacts = state.impacts.filter((mark) => state.time - mark.time < tuning.hitGlowLife);
    state.bulletHits = state.bulletHits.filter((hit) => state.time - hit.time < tuning.impactRippleLife);
    state.airHits = state.airHits.filter((hit) => state.time - hit.time < tuning.impactRippleLife);
    state.footMasks = state.footMasks.filter((mask) => state.time < mask.expires);
    state.casings.advance(dt, state.time, (point) => this.reveal("casing", "casingDrop", point));
    for (const drop of state.drops) {
      if (drop.landed || state.time - drop.time < tuning.weaponDropTime) continue;
      drop.landed = true;
      this.reveal("handling", "weaponDrop", drop.position);
    }
    if (state.hearing.advance(state.time) && state.difficulty.whiteout) state.waves = [];
    this.updateTinnitusAudio();
    if (this.mode === "tutorial-ending") return;
    if (state.endingAt !== null) {
      if (state.time >= state.endingAt) this.finish(false);
      return;
    }
    this.advanceExecution();
    state.lesson?.guideHitView(state.time);

    state.aim += (Number(this.aimMouse || this.aimToggled) - state.aim) * (1 - Math.exp(-dt * 15));
    const quiet = this.isQuiet();
    state.quietBlend += (Number(quiet) - state.quietBlend) * (1 - Math.exp(-dt * 13));
    const moved = this.movePlayer(dt, quiet);
    this.advanceLean(dt);
    this.advanceViewTurn(dt);
    state.viewTravel += moved;
    const pace = EchoWorld.clamp(moved / Math.max(dt * tuning.walkSpeed, 0.00001), 0, 1);
    state.viewStride += (pace - state.viewStride) * (1 - Math.exp(-dt * 11));
    const targetFocus = quiet ? 1 : 1 - EchoWorld.clamp((pace - 0.04) / 0.88, 0, 1);
    const {expandTime, contractTime} = tuning.sense;
    state.senseFocus += EchoWorld.clamp(targetFocus - state.senseFocus, -dt / contractTime, dt / expandTime);
    const listener = this.camera();
    this.audio.setListener(listener);
    this.advanceTrigger();

    this.updatePhone();
    for (const patrol of state.patrols) {
      if (patrol.lessonRole) state.lesson.update(patrol);
      else this.updatePatrol(patrol, dt, listener.position);
      if (state.endingAt !== null) break;
    }
  }

  frame(now) {
    const dt = EchoWorld.clamp((now - this.lastFrame) / 1000, 0, 0.055);
    this.lastFrame = now;
    if (this.mode === "playing" || this.mode === "tutorial-ending") this.advance(dt);
    else if (this.mode === "intro") this.advanceIntro(dt);
    this.advanceTutorialTransition(now);
    const showMusicCards = !this.ui.musicPlaylist.hidden && !this.ui.musicTracks.hidden;
    const beat = this.mode === "menu" || showMusicCards ? this.menuMusic.pulse() : 0;
    if (showMusicCards) this.ui.updateMusicPulse(beat);
    const lesson = this.state?.lesson;
    const tutorialClosing = this.mode === "tutorial-ending";
    const caption = (this.mode === "playing" || tutorialClosing) && lesson ? lesson.captionAt(this.state.time) : "";
    if (this.tutorialCaption.textContent !== caption) this.tutorialCaption.textContent = caption;
    const closingScene = tutorialClosing || (this.mode === "ending" && this.ending.fading);
    if (this.inRound() || closingScene) {
      const state = this.state;
      const {camera, kick, aim, swing, fov, modelFov, motion} = this.playerView();
      const hearing = this.hearing();
      const flash = hearing.flash;
      const observable = (point) => hearing.range >= 1 ||
        (hearing.range > 0 && EchoWorld.distance(camera.position, point) <= EchoWorld.echoes.shot.range * hearing.range);
      const waves = state.waves;
      const footprints = state.footprints.filter(({position}) => observable(position));
      const bulletHits = state.bulletHits.filter(({position}) => observable(position));
      const airHits = state.airHits.filter(({position}) => observable(position));
      const lights = this.renderer.waveLights(waves, state.time);
      const alpha = this.renderer.lightAt(camera.position, lights);
      const inControl = this.mode === "playing" || closingScene;
      const sense = this.proximitySense(hearing.range);
      const interaction = this.mode === "playing" && !flash ? this.interaction() : null;
      const letter = interaction?.anchor ?? null;
      const phoneAge = inControl && Number.isFinite(state.phoneBuzz) ? state.time - state.phoneBuzz : null;
      const drops = inControl ? this.dropVisuals() : [];
      const fading = state.patrols.filter((patrol) => patrol.defeatedAt !== null &&
        state.time - patrol.defeatedAt < EchoWorld.tuning.patrolDissolveTime);
      const inView = this.renderer.visibleSphere(camera, fov, this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight));
      const visible = inControl &&
        (flash || sense || letter || waves.length || footprints.length || state.impacts.length ||
          bulletHits.length || phoneAge !== null || fading.length || drops.some((part) => part.hintAlpha > 0)) ? [
        ...state.patrols.filter((patrol) => patrol.alive).concat(fading).flatMap((patrol) => {
          const [x, , z] = patrol.position;
          return inView([x, 0.92, z], 1.62) ? this.patrolVisual(patrol, state.time) : [];
        }),
        ...drops,
        ...state.casings.models(),
      ] : [];
      const gripLight = Math.max(alpha, swing * 0.50, motion.empty ? 0.16 : 0, aim * 0.13, kick.lift * 0.26);
      let view = null;
      if (inControl) {
        const models = EchoWeapons.viewModel(aim, kick.lift, swing, state.weapon.name, motion);
        const pulse = swing > 0.01 ? null :
          EchoWeapons.gripPulse(state.weapon.name, aim, models[0].frame, state.time - state.playStart, motion.shotAge);
        view = {models, alpha: Math.min(1, 0.125 + gripLight), fov: modelFov, pulse};
      }
      const footNoise = this.footVisibility();
      this.renderer.draw(camera, visible, waves, state.time,
        {footprints, impacts: state.impacts, bulletHits, airHits, stains: state.stains, view, fov, phoneAge, phone: state.phone, lights,
          doorSigns: inControl && !flash ? this.doorSigns() : [],
          sightlines: inControl ? state.patrols.filter((patrol) => patrol.alive) : [],
          flash, warning: hearing.warning, letter,
          executionHint: interaction?.kind === "execution",
          interactionKey: this.ui.labelFor(interaction?.kind === "execution" ? "execute" : "interact"),
          footPower: footNoise * hearing.range,
          patrolFootPower: Math.max(0.57, footNoise) * hearing.range, quietBlend: state.quietBlend, sense,
          tutorialGuide: inControl && !flash ? lesson?.guideAt(state.time - state.playStart) : null,
          tutorialKeys: inControl && !flash ? lesson?.floorKeys() : null});
    } else if (this.mode === "menu") {
      this.ui.scene.draw(dt, this.ui.page, this.ui.preview, beat);
    } else if (this.mode === "paused" && this.pausedView) {
      this.ui.scene.drawPause(this.pausedView.camera, this.pausedView.fov);
    } else {
      this.renderer.draw(null, [], [], 0);
    }
    requestAnimationFrame((next) => this.frame(next));
  }
}

let echoGame;

async function initializeEchoGame() {
  const game = new EchoGame();
  echoGame = await game.initialize(globalThis.ECHO_ASSETS);
  return echoGame;
}


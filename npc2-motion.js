"use strict";

const EchoNpc2Motion = (() => {
  const bank = globalThis.ECHO_NPC2_MOTION;
  const clipFor = (patrol) => bank?.clips[patrol.weapon.name === "G19" ? "pistol" : "rifle"];

  function lookup(patrol, time) {
    const clips = clipFor(patrol);
    if (!clips) return null;
    let state = "idle";
    let elapsed = time + 0.067 * patrol.id;
    let loop = true;
    if (patrol.reloadEnds !== null) {
      state = "reload";
      elapsed = time - (patrol.reloadEnds - EchoWeapons.reloadTime);
      loop = false;
    } else if (time - patrol.lastShot < clips.shoot.length) {
      state = "shoot";
      elapsed = time - patrol.lastShot;
      loop = false;
    } else if (patrol.moving) {
      state = patrol.threat && !patrol.reloadCover ? "retreat" : "walk";
      elapsed = patrol.motionTravel * clips[state].length / 0.98;
    } else if (patrol.threat) {
      state = "aim";
    }
    const {length, frames} = clips[state];
    const progress = loop ? (Math.max(0, elapsed) % length) / length : EchoWorld.clamp(elapsed / length, 0, 1);
    return frames[Math.round(progress * (frames.length - 1))];
  }

  return {size: bank?.size, lookup};
})();

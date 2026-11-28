"use strict";

class EchoCasings {
  constructor() {
    this.items = [];
    this.serial = 0;
  }

  eject(muzzle, frame, time, port = null) {
    const {add, scale, length, unit, castBarrier} = EchoWorld;
    let position = port;
    if (!position) {
      const offset = add(scale(frame.forward, 0.36), scale(frame.right, 0.07));
      const ahead = length(offset);
      const contact = castBarrier(muzzle, unit(offset), ahead, 0.002);
      position = add(muzzle, scale(unit(offset), Math.max(0, contact.distance - 0.012)));
    }
    const variation = (this.serial % 5 - 2) * 0.14;
    const velocity = add(scale(frame.right, 2.65 + variation),
      add(scale(frame.forward, 0.54 - variation * 0.52), [0, 1.30 + variation * 0.47, 0]));
    this.items.push({position, velocity, time, angle: this.serial++ * 1.17, landed: false});
  }

  advance(dt, time, onLand) {
    const {add, scale, length, unit, castBarrier} = EchoWorld;
    this.items = this.items.filter((item) => time - item.time < 3.65);
    const floorClearance = (EchoCharacterMotion.casing?.size[1] ?? 0.045) * 0.51;
    if (!dt) return;
    for (const item of this.items) {
      if (item.landed) continue;
      item.velocity[1] -= dt * 10.1;
      const change = scale(item.velocity, dt);
      const next = add(item.position, change);
      const travel = length(change);
      const direction = unit(change);
      const hit = castBarrier(item.position, direction, travel, 0.001);
      const contact = add(item.position, scale(direction, hit.distance));
      const top = hit.surface?.max[1] ?? 0;
      const hitTop = hit.surface && change[1] < 0 && item.position[1] >= top - 0.006 &&
        Math.abs(contact[1] - top) < 0.019;
      if (hitTop || (!hit.surface && next[1] <= 0.021)) {
        item.position = [contact[0], (hitTop ? top : 0) + floorClearance, contact[2]];
        item.landed = true;
        onLand(item.position);
        continue;
      }
      if (hit.surface) {
        item.position = add(item.position, scale(direction, Math.max(0, hit.distance - 0.005)));
        item.velocity[0] *= -0.38;
        item.velocity[2] *= -0.38;
        if (change[1] > 0) item.velocity[1] *= -0.34;
      } else {
        item.position = next;
      }
      item.angle += dt * 10;
    }
  }

  models() {
    const shell = EchoCharacterMotion.casing;
    return this.items.map((item) => ({
      ...EchoWorld.box("casing", item.position, shell?.size ?? [0.045, 0.045, 0.111], false, false),
      animatedMesh: shell,
      frame: EchoWorld.camera(item.position, item.angle, item.landed ? 0 : Math.sin(item.angle) * 0.88),
    }));
  }
}

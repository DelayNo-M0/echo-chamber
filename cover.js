"use strict";

class EchoCover {
  constructor() {
    const {boxes, tuning} = EchoWorld;
    const create = (x, z) => [x, tuning.eyeHeight, z];
    const exits = (x, z, dx, dz) => [create(x, z), create(x + 0.92 * dx, z + 0.92 * dz)];
    this.posts = boxes.filter((box) => box.role === "cover" && box.max[1] > tuning.eyeHeight + 0.04)
      .flatMap((box) => {
        const [x, , z] = box.center;
        const left = box.min[0] - 0.51;
        const right = box.max[0] + 0.51;
        const front = box.min[2] - 0.51;
        const back = box.max[2] + 0.51;
        return [
          {box, hide: create(left, z), exits: [...exits(left, front, 0, -1), ...exits(left, back, 0, 1)]},
          {box, hide: create(right, z), exits: [...exits(right, front, 0, -1), ...exits(right, back, 0, 1)]},
          {box, hide: create(x, front), exits: [...exits(left, front, -1, 0), ...exits(right, front, 1, 0)]},
          {box, hide: create(x, back), exits: [...exits(left, back, -1, 0), ...exits(right, back, 1, 0)]},
        ];
      });
    this.refresh();
  }

  refresh() {
    this.bounds = EchoWorld.walkingBounds(0.31);
    const candidates = [...EchoWorld.nodes, ...this.posts.flatMap((post) => [post.hide, ...post.exits])];
    const unique = new Map(candidates.map((point) => [point.join(","), point]));
    this.nodes = [...unique.values()].filter((point) => this.walkClear(point, point));
    this.links = this.nodes.map((from) => this.nodes.map((to) =>
      this.walkClear(from, to) ? EchoWorld.distance(from, to) : Infinity));
  }

  walkClear(from, to) {
    const delta = EchoWorld.sub(to, from);
    const samples = Math.max(1, Math.ceil(Math.hypot(delta[0], delta[2]) / 0.42));
    for (let i = 0; i <= samples; i += 1) {
      if (!EchoWorld.onFloor(from[0] + delta[0] * i / samples, from[2] + delta[2] * i / samples)) return false;
    }
    return !this.bounds.some((shape) => EchoWorld.rayBox(from, delta, shape, 0, 1) !== Infinity);
  }

  keepsDistance(from, to, threat, minimum = EchoWorld.tuning.patrolStandOff) {
    const dx = to[0] - from[0];
    const dz = to[2] - from[2];
    const x = threat[0] - from[0];
    const z = threat[2] - from[2];
    const fraction = EchoWorld.clamp((x * dx + z * dz) / (dx * dx + dz * dz || 1), 0, 1);
    return Math.hypot(x - dx * fraction, z - dz * fraction) >= minimum;
  }

  routes(origin, threat) {
    const {distance, shortestRoutes, tuning} = EchoWorld;
    const minimum = Math.min(tuning.patrolStandOff, Math.max(0, distance(origin, threat) - 0.04));
    const possible = (from, to) => this.walkClear(from, to) && this.keepsDistance(from, to, threat, minimum);
    const costs = this.nodes.map((point) => possible(origin, point) ? distance(origin, point) : Infinity);
    const links = this.links.map((row, from) => row.map((span, to) =>
      Number.isFinite(span) && this.keepsDistance(this.nodes[from], this.nodes[to], threat, minimum) ? span : Infinity));
    const parents = shortestRoutes(costs, links);
    return (goal) => {
      if (possible(origin, goal)) return {length: distance(origin, goal), path: [goal]};
      let best = Infinity;
      let last = -1;
      this.nodes.forEach((point, index) => {
        if (!Number.isFinite(costs[index]) || !possible(point, goal)) return;
        const length = costs[index] + distance(point, goal);
        if (length < best) { best = length; last = index; }
      });
      if (last < 0) return null;
      const path = [goal];
      for (let index = last; index >= 0; index = parents[index]) path.push(this.nodes[index]);
      return {length: best, path: path.reverse()};
    };
  }

  protects(post, threat) {
    const {distance, rayBox, sub, tuning} = EchoWorld;
    return distance(post.hide, threat) >= tuning.patrolStandOff + 0.1 &&
      rayBox(threat, sub(post.hide, threat), post.box, 0.003, 0.997) !== Infinity;
  }

  canExit(post, exit, threat) {
    const {distance, blocked, tuning} = EchoWorld;
    const range = distance(exit, threat);
    return range >= tuning.patrolStandOff && range <= 10.5 && !blocked(exit, threat) &&
      this.walkClear(post.hide, exit) && this.keepsDistance(post.hide, exit, threat);
  }

  forReload(origin, threat) {
    const {distance} = EchoWorld;
    const route = this.routes(origin, threat);
    let best = null;
    let bestScore = Infinity;
    for (const post of this.posts) {
      const range = distance(post.hide, threat);
      if (range > 10.7 || !this.protects(post, threat)) continue;
      const approach = route(post.hide);
      if (!approach || approach.length > 6.7) continue;
      for (const exit of post.exits) {
        if (!this.canExit(post, exit, threat)) continue;
        const score = approach.length + distance(post.hide, exit) * 0.35;
        if (score >= bestScore) continue;
        bestScore = score;
        best = {exit, path: approach.path};
      }
    }
    return best;
  }

  retreat(origin, threat, keepSight) {
    const {distance, blocked, tuning} = EchoWorld;
    const current = distance(origin, threat);
    const heading = Math.atan2(origin[0] - threat[0], origin[2] - threat[2]);
    let best = null;
    let separation = current + 0.12;
    for (const angle of [0, -0.52, 0.52, -1.04, 1.04, -1.45, 1.45]) {
      for (const length of [2.15, 1.28, 0.66]) {
        const direction = heading + angle;
        const point = [origin[0] + length * Math.sin(direction), tuning.eyeHeight, origin[2] + length * Math.cos(direction)];
        const range = distance(point, threat);
        if (range <= separation || !this.walkClear(origin, point) || (keepSight && blocked(point, threat))) continue;
        separation = range;
        best = point;
      }
    }
    return best;
  }
}

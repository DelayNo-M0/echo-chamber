"use strict";

// Grid traversal visits only cells crossed by the ray. Box tests still use the complete ray.
class EchoOcclusion {
  constructor(boxes) {
    this.cellSize = 2.35;
    this.boxes = boxes;
    this.stamps = new Uint32Array(boxes.length);
    this.serial = 0;
    const low = [Infinity, Infinity], high = [-Infinity, -Infinity];
    const tile = (value) => Math.floor(value / this.cellSize);
    for (const {min, max} of boxes) {
      low[0] = Math.min(low[0], tile(min[0]));
      low[1] = Math.min(low[1], tile(min[2]));
      high[0] = Math.max(high[0], tile(max[0]));
      high[1] = Math.max(high[1], tile(max[2]));
    }
    this.originX = low[0];
    this.originZ = low[1];
    this.columns = boxes.length ? high[0] - low[0] + 1 : 0;
    this.rows = boxes.length ? high[1] - low[1] + 1 : 0;
    this.cells = Array.from({length: this.columns * this.rows}, () => []);
    boxes.forEach(({min, max}, index) => {
      for (let z = tile(min[2]); z <= tile(max[2]); z += 1) {
        for (let x = tile(min[0]); x <= tile(max[0]); x += 1) {
          this.cells[(z - low[1]) * this.columns + x - low[0]].push(index);
        }
      }
    });
  }

  blocked(from, to) {
    if (!this.columns) return false;
    const x = from[0], y = from[1], z = from[2], {cellSize, columns, rows, cells, stamps, boxes} = this;
    const dx = to[0] - x, dy = to[1] - y, dz = to[2] - z;
    const ix = Math.abs(dx) < 1e-6 ? 0 : 1 / dx;
    const iy = Math.abs(dy) < 1e-6 ? 0 : 1 / dy;
    const iz = Math.abs(dz) < 1e-6 ? 0 : 1 / dz;
    const stepX = Math.sign(ix), stepZ = Math.sign(iz);
    let cellX = Math.floor((x + (ix ? dx * 0.002 : 0)) / cellSize), cellZ = Math.floor((z + (iz ? dz * 0.002 : 0)) / cellSize);
    const jumpX = stepX ? Math.abs(cellSize * ix) : Infinity;
    const jumpZ = stepZ ? Math.abs(cellSize * iz) : Infinity;
    let nextX = stepX ? ((cellX + Number(stepX > 0)) * cellSize - x) * ix : Infinity;
    let nextZ = stepZ ? ((cellZ + Number(stepZ > 0)) * cellSize - z) * iz : Infinity;
    cellX -= this.originX;
    cellZ -= this.originZ;
    this.serial = (this.serial + 1) >>> 0;
    if (!this.serial) {
      stamps.fill(0);
      this.serial = 1;
    }
    const id = this.serial;
    for (;;) {
      if (cellX >= 0 && cellX < columns && cellZ >= 0 && cellZ < rows) {
        const items = cells[cellZ * columns + cellX];
        for (let i = 0; i < items.length; i += 1) {
          const index = items[i];
          if (stamps[index] === id) continue;
          stamps[index] = id;
          if (this.crosses(boxes[index], x, y, z, ix, iy, iz)) return true;
        }
      }
      if (Math.min(nextX, nextZ) > 0.998) return false;
      if (nextX <= nextZ) {
        cellX += stepX;
        nextX += jumpX;
      } else {
        cellZ += stepZ;
        nextZ += jumpZ;
      }
    }
  }

  crosses({min, max}, x, y, z, ix, iy, iz) {
    let from = 0.002, until = 0.998;
    if (iy !== 0) {
      from = Math.max(from, ((iy > 0 ? min[1] : max[1]) - y) * iy);
      until = Math.min(until, ((iy > 0 ? max[1] : min[1]) - y) * iy);
      if (from > until) return false;
    } else if (y < min[1] || y > max[1]) return false;
    if (ix !== 0) {
      from = Math.max(from, ((ix > 0 ? min[0] : max[0]) - x) * ix);
      until = Math.min(until, ((ix > 0 ? max[0] : min[0]) - x) * ix);
      if (from > until) return false;
    } else if (x < min[0] || x > max[0]) return false;
    if (iz !== 0) {
      from = Math.max(from, ((iz > 0 ? min[2] : max[2]) - z) * iz);
      until = Math.min(until, ((iz > 0 ? max[2] : min[2]) - z) * iz);
      return from <= until;
    }
    return z >= min[2] && z <= max[2];
  }
}

class EchoAcoustics {
  constructor() {
    this.nodes = EchoWorld.nodes;
    this.fixedOcclusion = new EchoOcclusion(EchoWorld.soundBarriers().filter((box) => !this.moves(box)));
    this.refresh();
  }

  moves(box) {
    return box.role === "door" || box.breakable;
  }

  refresh() {
    this.barriers = EchoWorld.soundBarriers();
    this.occlusion = new EchoOcclusion(this.barriers);
    this.movableOcclusion = new EchoOcclusion(this.barriers.filter((box) => this.moves(box)));
    this.links = this.nodes.map((point) => this.distancesFromNodes(point));
  }

  distancesFromNodes(point, occlusion = this.occlusion) {
    return this.nodes.map((node) => occlusion.blocked(node, point) ? Infinity : EchoWorld.distance(node, point));
  }

  applyMovableBarriers(point, legs) {
    if (!this.movableOcclusion.columns) return legs;
    return legs.map((distance, index) => Number.isFinite(distance) && this.movableOcclusion.blocked(this.nodes[index], point) ? Infinity : distance);
  }

  emit(origin) {
    const source = origin.slice();
    const {occlusion, links, nodes} = this;
    let costs = null;
    const pathTo = (target, knownLegs, distance) => {
      const dx = source[0] - target[0], dy = source[1] - target[1], dz = source[2] - target[2];
      const direct = distance ?? Math.hypot(dx, dy, dz);
      if (!occlusion.blocked(source, target)) return {distance: direct, direct: true, node: -1};
      if (!costs) {
        costs = this.distancesFromNodes(source, occlusion);
        EchoWorld.shortestRoutes(costs, links);
      }
      const finalLegs = typeof knownLegs === "function" ? knownLegs(occlusion) : knownLegs || this.distancesFromNodes(target, occlusion);
      let best = Infinity;
      let lastNode = -1;
      for (let i = 0; i < nodes.length; i += 1) {
        const distance = costs[i] + finalLegs[i];
        if (distance < best) {
          lastNode = i;
          best = distance;
        }
      }
      return {distance: best, direct: false, node: lastNode};
    };
    return {source, pathTo};
  }

  enclosure(origin) {
    const range = 6.25;
    let total = 0;
    for (let index = 0; index < 12; index += 1) {
      const angle = index * Math.PI / 6;
      total += EchoWorld.wallDistance(origin, [Math.sin(angle), 0, Math.cos(angle)], range);
    }
    const mean = total / 12;
    if (mean < 2.7) return "tight";
    if (mean < 4.45) return "room";
    return "open";
  }
}

const EchoAudio = (() => {
  const {clamp, distance, tuning} = EchoWorld;
  const TAU = Math.PI * 2;
  const tone = (frequency, t) => Math.sin(TAU * frequency * t);
  const sweep = (from, to, t, duration) => Math.sin(TAU * (from * t + (to - from) * t * t / (2 * duration)));

  function envelope(t, start, duration, decay = 3.8) {
    const age = t - start;
    if (age < 0 || age >= duration) return 0;
    return Math.min(1, age / 0.005) * Math.exp(-decay * age / duration);
  }

  const impulse = (t, decay) => Math.min(1, t / 0.0015) * Math.exp(-t * decay);
  const roomResponse = {
    tight: {seconds: 1.28, onset: 0.021, send: 0.74, tail: "shotTailTight", tailGain: 0.87, tailDelay: 0.033,
      taps: [[0.013, 0.52], [0.028, 0.39], [0.052, 0.26], [0.083, 0.18], [0.133, 0.12]]},
    room: {seconds: 1.78, onset: 0.042, send: 0.79, tail: "shotTailRoom", tailGain: 0.95, tailDelay: 0.048,
      taps: [[0.027, 0.49], [0.052, 0.35], [0.083, 0.27], [0.128, 0.18], [0.189, 0.12]]},
    open: {seconds: 2.12, onset: 0.066, send: 0.55, tail: "shotTailOpen", tailGain: 0.73, tailDelay: 0.069,
      taps: [[0.045, 0.32], [0.091, 0.27], [0.142, 0.19], [0.206, 0.15], [0.272, 0.09]]},
  };
  const actionLayer = {gain: 0.44, delay: 0.045};
  const gunLayersBySound = {
    g19Fire: {shotPressure: {gain: 0.90, delay: 0.006}, shotAction: actionLayer},
    mpxFire: {mpxShotPressure: {gain: 1.78, delay: 0.006}, mpxBody: {gain: 0.86, delay: 0.032}, shotAction: actionLayer},
  };
  const referenceDistance = {g19Fire: 14.4, mpxFire: 14.4,
    phone: 9, callerWhisper: 2.9, casingDrop: 4.8, bulletImpact: 6.1, patrolStep: 6, objectBreak: 6,
    woodImpact: 6.1, actorImpact: 4.8, executionImpact: 4.8, projectileCrack: 4.0, weaponDrop: 4.8, weaponReload: 5.4};
  const attenuation = (meters, reference = 8.6) => Math.pow(1 + meters / reference, -1.5);
  const delayAt = (meters) => Math.min(0.27, meters / tuning.audioSpeed);

  const placeholders = {
    g19Fire: [0.32, (t, n, smooth) =>
      (0.87 * n + 0.27 * tone(711, t)) * impulse(t, 116) +
      (0.91 * sweep(168, 56, t, 0.20) + 0.56 * smooth) * envelope(t, 0.003, 0.2, 3.4) +
      0.36 * smooth * envelope(t, 0.039, 0.27, 4.1)],
    mpxFire: [0.34, (t, n, smooth) =>
      (0.82 * n + 0.21 * tone(862, t)) * impulse(t, 99) +
      (0.89 * sweep(224, 64, t, 0.23) + 0.48 * smooth) * envelope(t, 0.004, 0.23, 3.7) +
      0.30 * smooth * envelope(t, 0.048, 0.26, 4.3)],
    playerStep: [0.15, (t, n, smooth) =>
      (0.42 * smooth + 0.27 * n + 0.40 * tone(94, t)) * envelope(t, 0, 0.14, 4.7)],
    patrolStep: [0.19, (t, n, smooth) =>
      (0.48 * smooth + 0.25 * n + 0.54 * tone(143, t)) * envelope(t, 0, 0.12, 4.2) +
      0.29 * tone(685, t) * envelope(t, 0.057, 0.13, 4.7)],
    phone: [0.66, (t, n, smooth) => {
      const motor = 0.62 * tone(118, t) + 0.33 * tone(236, t) + 0.18 * tone(472, t) + 0.28 * smooth;
      return motor * (envelope(t, 0, 0.24, 0.92) + envelope(t, 0.34, 0.26, 0.92));
    }],
    casingDrop: [0.25, (t, n) =>
      (0.51 * tone(1825, t) + 0.37 * tone(2795, t) + 0.20 * n) * envelope(t, 0, 0.102, 4.6) +
      0.48 * tone(2240, t) * envelope(t, 0.066, 0.12, 4.3)],
    bulletImpact: [0.23, (t, n, smooth) =>
      (0.66 * n + 0.25 * tone(1140, t)) * impulse(t, 141) +
      (0.58 * smooth + 0.48 * sweep(227, 72, t, 0.14)) * envelope(t, 0.007, 0.14, 4.2)],
    parking: [1.16, (t, n, smooth) =>
      (0.51 * sweep(82, 29, t, 1.10) + 0.19 * smooth) * envelope(t, 0, 1.12, 2.4) +
      (0.52 * smooth + 0.15 * n) * envelope(t, 0.16, 0.62, 1.9) +
      0.31 * sweep(110, 37, t, 0.26) * envelope(t, 0.77, 0.34, 4.6)],
    readyMechanism: [0.43, (t, n, smooth) =>
      (0.56 * n + 0.37 * tone(1260, t)) * envelope(t, 0, 0.12, 4.6) +
      0.63 * smooth * envelope(t, 0.065, 0.19, 2.1) +
      (0.48 * tone(1610, t) + 0.31 * n) * envelope(t, 0.24, 0.15, 5.1)],
    doorOpen: [0.58, (t, n, smooth) =>
      (0.31 * smooth + 0.42 * sweep(247, 385, t, 0.51)) * envelope(t, 0.018, 0.49, 2.2) +
      (0.24 * n + 0.34 * tone(113, t)) * envelope(t, 0.35, 0.2, 4.7)],
    doorClose: [0.35, (t, n, smooth) =>
      (0.72 * sweep(123, 40, t, 0.24) + 0.48 * smooth) * envelope(t, 0, 0.23, 3.2) +
      (0.37 * tone(976, t) + 0.26 * n) * envelope(t, 0.042, 0.12, 4.9)],
    bump: [0.1, (t, n, smooth) =>
      (0.42 * smooth + 0.6 * tone(84, t)) * envelope(t, 0, 0.095, 4.0)],
    disabled: [0.35, (t) =>
      0.62 * sweep(495, 220, t, 0.32) * envelope(t, 0, 0.32, 2.7)],
    objectBreak: [0.42, (t, n, smooth) =>
      (0.73 * n + 0.32 * tone(192, t)) * envelope(t, 0, 0.105, 4.1) +
      (0.64 * smooth + 0.34 * tone(682, t)) * envelope(t, 0.074, 0.12, 4.0) +
      (0.51 * n + 0.28 * tone(461, t)) * envelope(t, 0.154, 0.17, 5.1)],
    exit: [tuning.endingFade, (t, n, smooth) => {
      const click = (0.52 * (n - smooth) + 0.26 * tone(940, t)) * impulse(t, 145);
      const signal = 0.67 * tone(620, t) * envelope(t, 0.035, 0.16, 1.0) +
        0.58 * tone(425, t) * envelope(t, 0.215, 0.26, 1.1);
      const tail = (0.07 * tone(425, t) + 0.05 * smooth) * envelope(t, 0.39, tuning.endingFade - 0.39, 1.4);
      return (click + signal + tail) * (1 - t / tuning.endingFade) ** 2;
    }],
    weaponEmpty: [0.095, (t, n) =>
      (0.56 * n + 0.31 * tone(597, t)) * envelope(t, 0, 0.077, 4.8)],
    weaponReload: [0.78, (t, n, smooth) =>
      (0.53 * smooth + 0.31 * tone(494, t)) * envelope(t, 0.04, 0.21, 2.9) +
      (0.48 * n + 0.31 * tone(983, t)) * envelope(t, 0.34, 0.16, 4.2) +
      (0.56 * smooth + 0.27 * tone(727, t)) * envelope(t, 0.57, 0.19, 4.5)],
    weaponDrop: [0.34, (t, n, smooth) =>
      (0.55 * sweep(212, 54, t, 0.20) + 0.64 * smooth) * envelope(t, 0, 0.19, 3.7) +
      (0.28 * n + 0.21 * tone(1370, t)) * envelope(t, 0.078, 0.22, 5.1)],
    meleeSwing: [0.26, (t, n, smooth) =>
      (0.61 * smooth + 0.18 * n + 0.22 * sweep(163, 72, t, 0.24)) * envelope(t, 0.022, 0.23, 1.9)],
    projectileCrack: [0.105, (t, n, smooth) =>
      (0.71 * (n - smooth) + 0.23 * sweep(2870, 1150, t, 0.055)) * impulse(t, 80)],
    woodImpact: [0.23, (t, n, smooth) =>
      (0.49 * n + 0.41 * tone(486, t)) * impulse(t, 92) + 0.38 * smooth * envelope(t, 0.015, 0.17)],
    actorImpact: [0.26, (t, n, smooth) =>
      (0.59 * smooth + 0.41 * sweep(207, 69, t, 0.21)) * envelope(t, 0, 0.22, 3.7) + 0.31 * n * impulse(t, 151)],
    executionImpact: [0.32, (t, n, smooth) =>
      (0.66 * smooth + 0.36 * sweep(158, 56, t, 0.23)) * envelope(t, 0, 0.28, 3.7) + 0.28 * n * impulse(t, 125)],
  };

  const volumes = {
    g19Fire: 2.54, mpxFire: 4.76, playerStep: 0.24, patrolStep: 0.58,
    phone: 0.63, callerWhisper: 0.68, casingDrop: 0.28, bulletImpact: 0.43, parking: 0.53, readyMechanism: 0.45, doorOpen: 0.46, doorClose: 0.47,
    bump: 0.27, disabled: 0.35,
    objectBreak: 0.60, exit: 0.39,
    weaponEmpty: 0.34, weaponReload: 0.48, weaponDrop: 0.46, weaponPickup: 0.58, meleeSwing: 0.46,
    projectileCrack: 0.46, woodImpact: 0.46, actorImpact: 0.170, executionImpact: 0.74,
    shotPressure: 1.43, mpxShotPressure: 1.43, mpxBody: 1.62, shotAction: 0.36,
    shotTailTight: 1.07, shotTailRoom: 1.07, shotTailOpen: 1.07,
  };
  const gunLayers = new Set([...echoMediaShotLayers, ...Object.values(gunLayersBySound).flatMap(Object.keys)]);

  function noiseGenerator(seed) {
    return () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 2147483648 - 1;
    };
  }

  function synthesize(rate) {
    return new Map(Object.entries(placeholders).map(([name, [seconds, generator]], index) => {
      const samples = new Float32Array(Math.ceil(seconds * rate));
      // Keep environmental sounds reproducible after removing the generic distant shot.
      const noise = noiseGenerator(63209 + 1597 * (index < 2 ? index : index + 1));
      let smooth = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const n = noise();
        smooth = 0.74 * smooth + 0.26 * n;
        samples[i] = clamp(generator(i / rate, n, smooth), -0.95, 0.95);
      }
      return [name, samples];
    }));
  }

  return class EchoAudio {
    static synthesize(rate) { return synthesize(rate); }
    static gunLayers(name) { return gunLayersBySound[name]; }
    static levels() { return volumes; }

    constructor(paths, volume) {
      this.paths = paths;
      this.volume = volume;
      this.samples = new Map();
      this.variants = new Map();
      this.takeCounters = new Map();
      this.live = new Set();
      this.reverb = new Map();
      this.muffleMix = 0;
      this.ringing = 0;
    }

    start() {
      if (!(window.AudioContext || window.webkitAudioContext)) {
        if (!this.media) this.media = new EchoMediaAudio(this.paths, this.volume, volumes);
        return this.media.start();
      }
      const preparation = this.prepare();
      return this.ctx ? Promise.all([preparation, this.resume()]) : preparation;
    }

    prepare() {
      const AudioType = window.AudioContext || window.webkitAudioContext;
      if (!AudioType) return Promise.resolve();
      this.preparation ??= this.prepareAudio(AudioType).catch((error) => {
        this.ctx?.close?.().catch(() => {});
        this.ctx = null;
        this.preparation = null;
        throw error;
      });
      return this.preparation;
    }

    async prepareAudio(AudioType) {
      try {
        this.ctx = new AudioType({latencyHint: "interactive"});
      } catch {
        this.ctx = new AudioType();
      }
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;

      const compression = this.ctx.createDynamicsCompressor();
      compression.threshold.value = -2.5;
      compression.knee.value = 3;
      compression.ratio.value = 8;
      compression.attack.value = 0.002;
      compression.release.value = 0.095;
      const limiter = this.ctx.createWaveShaper();
      limiter.curve = Float32Array.from({length: 2049}, (_, i) => {
        const x = i / 1024 - 1;
        const excess = Math.max(0, Math.abs(x) - 0.82);
        return Math.sign(x) * (Math.min(0.82, Math.abs(x)) + 0.155 * Math.tanh(excess / 0.155));
      });
      this.mix = compression;
      this.master.connect(this.mix);
      this.mix.connect(limiter);
      limiter.connect(this.ctx.destination);

      this.clearCutoff = Math.min(19500, this.ctx.sampleRate * 0.45);
      this.sceneHearing = this.makeHearingChannel(this.master);
      this.sceneFilter = this.sceneHearing.filter;
      this.gunBus = this.ctx.createGain();
      this.gunBus.connect(this.sceneFilter);
      await nextStartupFrame();
      for (const [name, samples] of synthesize(this.ctx.sampleRate)) {
        const audio = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
        audio.getChannelData(0).set(samples);
        this.samples.set(name, audio);
      }
      await nextStartupFrame();
      await this.loadBank();
      for (const [name, response] of Object.entries(roomResponse)) {
        await nextStartupFrame();
        this.makeReverb(name, response);
      }
      this.loadSamples();
      this.prepared = true;
    }

    resume() {
      return typeof this.ctx.resume === "function" ? Promise.resolve(this.ctx.resume()) : Promise.resolve();
    }

    isReady() {
      return this.media ? this.media.ready : Boolean(this.prepared && (!this.ctx.state || this.ctx.state === "running"));
    }

    makeHearingChannel(destination) {
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      const muffle = this.muffleMix;
      filter.type = "lowpass";
      filter.frequency.value = this.clearCutoff * Math.pow(325 / this.clearCutoff, muffle);
      filter.Q.value = 0.25 + 0.68 * muffle;
      gain.gain.value = 1 - 0.48 * muffle;
      filter.connect(gain);
      gain.connect(destination);
      return {filter, gain};
    }

    makeReverb(name, {seconds, onset, taps}) {
      const frames = Math.ceil(seconds * this.ctx.sampleRate);
      const ir = this.ctx.createBuffer(2, frames, this.ctx.sampleRate);
      for (let channel = 0; channel < 2; channel += 1) {
        const noise = noiseGenerator(10739 + frames + 439 * channel);
        const data = ir.getChannelData(channel);
        let smoothed = 0;
        for (let i = Math.round(onset * this.ctx.sampleRate); i < frames; i += 1) {
          const t = i / this.ctx.sampleRate - onset;
          const white = noise();
          smoothed = 0.83 * smoothed + 0.17 * white;
          const buildup = Math.min(1, t * 30);
          data[i] = (smoothed + 0.09 * white) * buildup * 0.013 * Math.exp(-t * 7.2 / seconds);
        }
        for (const [delay, strength] of taps) {
          const spread = channel ? 0.0046 + delay * 0.034 : 0;
          const frame = Math.round((delay + spread) * this.ctx.sampleRate);
          data[frame] += strength * (channel ? 0.89 : 1);
        }
      }
      const convolver = this.ctx.createConvolver();
      convolver.normalize = false;
      convolver.buffer = ir;
      convolver.connect(this.sceneFilter);
      this.reverb.set(name, convolver);
    }

    async loadBank() {
      const bank = globalThis.ECHO_AUDIO_BANK;
      if (!bank) return;
      const decoded = new Map();
      let deadline = performance.now() + 8;
      for (const [id, base64] of Object.entries(bank.clips)) {
        if (performance.now() >= deadline) {
          await nextStartupFrame();
          deadline = performance.now() + 8;
        }
        const pcm = new Int16Array(echoDecodeBytes(base64).buffer);
        const clip = this.ctx.createBuffer(1, pcm.length, bank.sampleRate);
        const samples = clip.getChannelData(0);
        for (let frame = 0; frame < pcm.length; frame += 1) samples[frame] = pcm[frame] / 32768;
        decoded.set(id, clip);
      }
      for (const [name, ids] of Object.entries(bank.groups)) {
        this.variants.set(name, ids.map((id) => decoded.get(id)));
      }
    }

    takeFor(name, take) {
      const count = globalThis.ECHO_AUDIO_BANK?.groups[name]?.length || 1;
      if (take !== undefined) return take % count;
      if (name === "executionImpact" || name === "actorImpact" || name === "weaponPickup") return Math.floor(Math.random() * count);
      const next = this.takeCounters.get(name) || 0;
      this.takeCounters.set(name, (next + 1) % count);
      return next;
    }

    async loadSamples() {
      for (const [name, url] of Object.entries(this.paths)) {
        if (!url) continue;
        fetch(url)
          .then((response) => {
            if (!response.ok) throw new Error("HTTP " + response.status);
            return response.arrayBuffer();
          })
          .then((bytes) => new Promise((resolve, reject) => {
            const decode = this.ctx.decodeAudioData(bytes, resolve, reject);
            if (decode && typeof decode.then === "function") decode.then(resolve, reject);
          }))
          .then((sample) => {
            this.samples.set(name, sample);
            this.variants.delete(name);
          })
          .catch((error) => console.warn("Audio asset " + name + " uses its bundled sound.", error));
      }
    }

    setVolume(volume) {
      this.volume = volume;
      if (this.media) this.media.setVolume(volume);
      if (this.master) this.master.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.03);
    }

    setHearing(muffle = 0, ringing = 0) {
      if ((!this.ctx && !this.media) || (muffle === this.muffleMix && ringing === this.ringing)) return;
      this.muffleMix = muffle;
      this.ringing = ringing;
      if (this.media) {
        this.media.setHearing(muffle, ringing);
        return;
      }
      const now = this.ctx.currentTime;
      const cutoff = this.clearCutoff * Math.pow(325 / this.clearCutoff, muffle);
      const {filter, gain} = this.sceneHearing;
      filter.frequency.setTargetAtTime(cutoff, now, 0.046);
      filter.Q.setTargetAtTime(0.25 + 0.68 * muffle, now, 0.046);
      gain.gain.setTargetAtTime(1 - 0.48 * muffle, now, 0.046);
      if (ringing && !this.overloadTone) {
        this.overloadTone = this.ctx.createGain();
        this.overloadTone.gain.value = 0;
        this.overloadTone.connect(this.master);
        const source = this.ctx.createOscillator();
        source.frequency.value = 1840;
        source.connect(this.overloadTone);
        source.start();
      }
      if (this.overloadTone) {
        this.overloadTone.gain.setTargetAtTime(0.037 * ringing, now, 0.016);
      }
    }

    setListener(camera) {
      if (this.media) this.media.setListener(camera);
      if (!this.ctx) return;
      const {listener} = this.ctx;
      const [x, y, z] = camera.position;
      const [fx, fy, fz] = camera.forward;
      const [ux, uy, uz] = camera.up;
      if (listener.positionX) {
        listener.positionX.value = x;
        listener.positionY.value = y;
        listener.positionZ.value = -z;
        listener.forwardX.value = fx;
        listener.forwardY.value = fy;
        listener.forwardZ.value = -fz;
        listener.upX.value = ux;
        listener.upY.value = uy;
        listener.upZ.value = -uz;
      } else {
        listener.setPosition(x, y, -z);
        listener.setOrientation(fx, fy, -fz, ux, uy, -uz);
      }
    }

    stopVoices() {
      if (this.media) this.media.stopVoices();
      for (const voice of this.live) voice.stop();
      this.live.clear();
      if (this.gunBus) {
        this.gunBus.gain.cancelScheduledValues(this.ctx.currentTime);
        this.gunBus.gain.setValueAtTime(1, this.ctx.currentTime);
      }
    }

    stopSound(name) {
      this.media?.stopSound(name);
      for (const voice of this.live) {
        if (voice.echoClip === name) voice.stop();
      }
    }

    play(name, {gain = 1, delay = 0, cutoff = 16000, at = null, room = null, wet = 0.44, playbackRate = 1, take,
      dryPanners} = {}) {
      const version = this.takeFor(name, take);
      if (this.media) {
        this.media.play(name, {gain, delay, cutoff, at, room, playbackRate, take: version});
        return;
      }
      const sample = this.variants.get(name)?.[version] ?? this.samples.get(name);
      if (!this.ctx || !sample || gain < 0.006) return;
      const src = this.ctx.createBufferSource();
      src.buffer = sample;
      src.echoClip = name;
      src.playbackRate.value = playbackRate;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = Math.min(this.ctx.sampleRate * 0.47, cutoff);
      filter.Q.value = 0.3;
      const level = this.ctx.createGain();
      level.gain.value = gain * volumes[name];
      src.connect(filter);
      filter.connect(level);

      const nodes = [src, filter, level];
      const destination = gunLayers.has(name) ? this.gunBus : this.sceneFilter;
      let output = level;
      let shared = null;
      if (at) {
        shared = dryPanners?.get(at);
        if (shared) {
          output = shared.node;
        } else {
          const panner = this.ctx.createPanner();
          try {
            panner.panningModel = "HRTF";
          } catch {
            panner.panningModel = "equalpower";
          }
          panner.rolloffFactor = 0;
          if (panner.positionX) {
            panner.positionX.value = at[0];
            panner.positionY.value = at[1];
            panner.positionZ.value = -at[2];
          } else {
            panner.setPosition(at[0], at[1], -at[2]);
          }
          if (dryPanners) {
            shared = {node: panner, voices: 0};
            dryPanners.set(at, shared);
          } else nodes.push(panner);
          output = panner;
          output.connect(destination);
        }
        if (shared) shared.voices += 1;
        level.connect(output);
      } else output.connect(destination);

      if (room && this.reverb.has(room)) {
        const send = this.ctx.createGain();
        send.gain.value = roomResponse[room].send * wet;
        output.connect(send);
        send.connect(this.reverb.get(room));
        nodes.push(send);
      }

      this.live.add(src);
      src.onended = () => {
        this.live.delete(src);
        nodes.forEach((node) => node.disconnect());
        if (shared && --shared.voices === 0) shared.node.disconnect();
      };
      const atTime = this.ctx.currentTime + delay;
      if ((name === "actorImpact" || name === "executionImpact") && gain >= 0.16) {
        const level = this.gunBus.gain;
        level.cancelScheduledValues(atTime);
        level.setTargetAtTime(name === "executionImpact" ? 0.43 : 0.55, atTime, 0.012);
        level.setTargetAtTime(1, atTime + 0.13, 0.045);
      }
      src.start(atTime);
    }

    gunshot(name, field, acoustics, listener) {
      const room = acoustics.enclosure(field.source);
      const profile = roomResponse[room];
      const duration = profile.seconds;
      const reflection = duration * profile.send * profile.tailGain;
      const take = this.takeFor(name);
      const path = field.pathTo(listener);
      const straight = distance(field.source, listener);
      const meters = Number.isFinite(path.distance) ? path.distance : straight;
      const reference = referenceDistance[name];
      const cutoff = 3200 + 12800 * Math.exp(-meters / 13);
      this.spatial(name, field, acoustics, listener, {reference, room, path, take, wet: 1.14, cutoff});
      if (!this.media) {
        // The supplemental layers share the same dry output and acoustic position.
        const dryPanners = new Map();
        for (const [layer, settings] of Object.entries(gunLayersBySound[name])) {
          this.spatial(layer, field, acoustics, listener, {reference, path, take, cutoff, dryPanners, ...settings});
        }
      }
      this.spatial(profile.tail, field, acoustics, listener,
        {reference, path, take, delay: profile.tailDelay, gain: profile.tailGain, cutoff: Math.min(cutoff, 8200)});
      const heard = attenuation(meters, reference) * (path.direct ? 1 : path.node >= 0 ? 0.88 : 0.12);
      return {delay: delayAt(meters), duration, strength: Math.min(0.92, heard * 1.07), reflection};
    }

    spatial(name, field, acoustics, listener,
      {gain = 1, delay = 0, cutoff = 16000, reference = referenceDistance[name] || 8.6,
        path = field.pathTo(listener), take = this.takeFor(name), ...options} = {}) {
      if (gain < 0.006) return;
      const {source} = field;
      const straight = distance(source, listener);
      if (path.direct) {
        this.play(name, {...options, take, at: source,
          gain: gain * attenuation(straight, reference), delay: delay + delayAt(straight), cutoff});
        return;
      }
      // A quiet, low-frequency leak comes through the closed surface.
      this.play(name, {...options, take, room: null, at: source,
        gain: gain * 0.12 * attenuation(straight, reference), delay: delay + delayAt(straight), cutoff: Math.min(540, cutoff)});

      // The clearer component is heard at the last opening along the available route.
      if (path.node >= 0) {
        this.play(name, {...options, take, at: acoustics.nodes[path.node],
          gain: gain * 0.88 * attenuation(path.distance, reference), delay: delay + delayAt(path.distance),
          cutoff: Math.min(cutoff, clamp(4600 - (path.distance - straight) * 125, 1900, 4600))});
      }
    }
  };
})();


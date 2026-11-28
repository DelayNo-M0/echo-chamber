"use strict";

class EchoHearing {
  constructor(thresholdMultiplier = 1) {
    this.thresholdMultiplier = thresholdMultiplier;
    this.value = 0;
    this.time = 0;
    this.pending = null;
    this.exposure = null;
  }

  decay(time) {
    if (time <= this.time) return;
    this.value *= Math.exp(-(time - this.time) / EchoWorld.tuning.tinnitus.decayTime);
    this.time = time;
  }

  shot(field, listener, level, time) {
    const config = EchoWorld.tuning.tinnitus;
    const threshold = config.threshold * this.thresholdMultiplier;
    this.decay(time);
    const path = field.pathTo(listener);
    const meters = Number.isFinite(path.distance) ? path.distance : EchoWorld.distance(field.source, listener);
    const loss = path.direct ? 0 : path.node >= 0 ? config.routedLoss : config.occludedLoss;
    const atListener = level - 20 * Math.log10(Math.max(config.closest, meters)) - loss;
    const contribution = Math.min(config.peakPerShot, Math.pow(10, (atListener - config.referenceDb) / 10));
    this.value = Math.min(config.peakExposure * this.thresholdMultiplier, this.value + contribution);
    if (this.value < threshold) return;
    if (this.exposure && time < this.exposure.whiteUntil) {
      this.exposure.whiteUntil = time + config.whiteTime;
    } else if (!this.pending) {
      this.pending = {time: time + config.leadTime, origin: field.source.slice()};
    }
  }

  advance(time) {
    this.decay(time);
    if (!this.pending || time + 0.000001 < this.pending.time) return false;
    this.exposure = {...this.pending, whiteUntil: this.pending.time + EchoWorld.tuning.tinnitus.whiteTime};
    this.pending = null;
    return true;
  }

  read(time) {
    const config = EchoWorld.tuning.tinnitus;
    const ramp = (x) => {
      const t = EchoWorld.clamp(x, 0, 1);
      return t * t * (3 - 2 * t);
    };
    if (this.exposure && time < this.exposure.whiteUntil) {
      const age = Math.max(0, time - this.exposure.time);
      return {
        flash: {origin: this.exposure.origin, radius: 0.5 + age * config.sweepSpeed},
        range: 0, muffle: 1, ringing: ramp(age / config.whiteTime), warning: 0,
      };
    }
    const recovery = this.exposure ? time - this.exposure.whiteUntil : Infinity;
    const eased = ramp(recovery / config.recoveryTime);
    return {
      flash: null,
      range: config.minRange + (1 - config.minRange) * eased,
      muffle: 1 - eased,
      ringing: 1 - ramp(recovery / config.ringFade),
      warning: this.pending ? 1 : ramp((this.value / this.thresholdMultiplier - config.warningAt) / (config.threshold - config.warningAt)),
    };
  }
}

"use strict";

const echoMediaSpatialClips = new Set([
  "g19Fire", "mpxFire", "patrolStep", "phone", "callerWhisper", "casingDrop", "bulletImpact", "woodImpact",
  "actorImpact", "executionImpact", "projectileCrack",
  "doorOpen", "doorClose", "disabled", "objectBreak", "weaponDrop", "weaponReload",
  "shotTailTight", "shotTailRoom", "shotTailOpen",
]);
const echoMediaGunshots = new Set(["g19Fire", "mpxFire"]);
const echoMediaBakedShotGain = (name) => name === "mpxFire" ? 1.9 : 1.56;
const echoMediaShotLayers = new Set([...echoMediaGunshots, "shotTailTight", "shotTailRoom", "shotTailOpen"]);

// Stereo PCM playback for builds that expose <audio> without Web Audio.
class EchoMediaAudio {
  constructor(paths, volume, levels) {
    this.paths = paths;
    this.volume = volume;
    this.levels = levels;
    this.voices = [];
    this.serial = 0;
    this.mix = 0;
    this.ringing = 0;
    this.ready = false;
  }

  start() {
    if (this.ready) return Promise.resolve();
    if (this.pending) return this.pending;
    if (typeof Audio !== "function" || !new Audio().canPlayType("audio/wav")) {
      throw new Error("浏览器无法播放此原型的音频。");
    }

    const silence = "media/silence.wav";
    const slots = Array.from({length: 18}, (_, index) =>
      ({audio: new Audio(silence), age: -1, channel: index === 16 ? "executionImpact" :
        index === 14 || index === 15 ? "actorImpact" : "regular"}));
    this.pending = new Promise((resolve, reject) => {
      let remaining = slots.length;
      slots.forEach((voice, index) => {
        voice.audio.volume = 0;
        const deadline = setTimeout(() => finish(false), 3000);
        let waiting = true;
        const finish = (started) => {
          if (!waiting) return;
          waiting = false;
          clearTimeout(deadline);
          voice.audio.pause();
          voice.audio.removeAttribute("src");
          remaining -= 1;
          if (started && index === slots.length - 1) this.tone = voice;
          else if (started) this.voices.push(voice);
          if (!this.ready && this.voices.length) {
            this.ready = true;
            resolve();
          } else if (!this.ready && remaining === 0) {
            reject(new Error(location.protocol === "file:" ? "此浏览器限制本地文件音频。用网页地址打开后可播放。"
              : "浏览器拒绝播放音频。点继续游戏重试。"));
          }
        };
        try {
          Promise.resolve(voice.audio.play()).then(() => finish(true), () => finish(false));
        } catch {
          finish(false);
        }
      });
    }).finally(() => { this.pending = null; });
    return this.pending;
  }

  setListener(frame) {
    this.listener = frame;
  }

  applyLevels() {
    const activeShots = this.voices.filter((voice) => voice.age >= 0 && voice.shot).length;
    const duck = this.voices.some((voice) => voice.duck) ? 0.55 : 1;
    const headroom = Math.sqrt(2 / Math.max(2, activeShots)) * duck;
    for (const voice of this.voices) {
      if (voice.age >= 0) {
        const level = this.volume * voice.gain * (1 - this.mix * 0.48) * (voice.shot ? headroom : 1);
        voice.audio.volume = EchoWorld.clamp(level, 0, 1);
      }
    }
    if (this.tone) this.tone.audio.volume = this.volume * 0.037 * this.ringing;
  }

  setVolume(value) {
    this.volume = value;
    this.applyLevels();
  }

  release(voice) {
    clearTimeout(voice.timer);
    clearTimeout(voice.duckTimer);
    voice.audio.onended = null;
    voice.audio.pause();
    voice.audio.removeAttribute("src");
    voice.url = null;
    voice.age = -1;
    voice.name = null;
    voice.duck = false;
  }

  setHearing(muffle, ringing) {
    this.mix = muffle;
    this.ringing = ringing;
    this.applyLevels();
    if (ringing && this.tone && !this.tone.url) {
      const age = this.serial++;
      this.tone.age = age;
      this.tone.url = "media/overload-tone.wav";
      this.tone.audio.src = this.tone.url;
      this.tone.audio.loop = true;
      this.tone.audio.play()?.catch(() => {
        if (this.tone.age === age) this.release(this.tone);
      });
    } else if (!ringing && this.tone?.url) {
      this.release(this.tone);
    }
  }

  stopVoices() {
    for (const voice of this.voices) if (voice.age >= 0) this.release(voice);
  }

  stopSound(name) {
    for (const voice of this.voices) {
      if (voice.age >= 0 && voice.name === name) this.release(voice);
    }
    this.applyLevels();
  }

  play(name, {gain, delay, cutoff, at, playbackRate, take = 0}) {
    if (!this.ready || !this.levels[name] || gain < 0.006) return;
    const impact = name === "actorImpact" || name === "executionImpact";
    const preferred = this.voices.filter((voice) => voice.channel === (impact ? name : "regular"));
    const pool = preferred.length ? preferred : this.voices;
    const voice = pool.find((candidate) => candidate.age < 0) ||
      pool.reduce((first, candidate) => candidate.age < first.age ? candidate : first);
    if (voice.age >= 0) this.release(voice);
    voice.age = this.serial++;
    voice.name = name;
    voice.shot = echoMediaShotLayers.has(name);
    const event = voice.age;
    let pan = 0;
    if (at && this.listener) {
      const direction = EchoWorld.unit(EchoWorld.sub(at, this.listener.position));
      const right = this.listener.right;
      pan = EchoWorld.clamp(direction[0] * right[0] + direction[1] * right[1] + direction[2] * right[2], -0.96, 0.96);
    }
    const side = echoMediaSpatialClips.has(name) && Math.abs(pan) > 0.26 ? (pan > 0 ? "right" : "left") : "center";
    const custom = this.paths[name];
    const variant = this.mix > 0.25 || cutoff < 3600 ? "muffled"
      : echoMediaGunshots.has(name) && cutoff < 9000 ? "distant" : "clear";
    const suffix = "-" + side + "-" + variant + ".wav";
    const base = "media/" + name + suffix;
    const selected = take ? "media/" + name + "-" + (take + 1) + suffix : base;
    const sources = [...new Set([custom, selected, base].filter(Boolean))];
    const loadSource = () => {
      voice.url = sources.shift();
      voice.audio.src = voice.url;
      voice.audio.playbackRate = playbackRate;
      const bakedGain = voice.url !== custom && echoMediaGunshots.has(name) ? echoMediaBakedShotGain(name) : 1;
      voice.gain = gain * this.levels[name] / bakedGain;
      this.applyLevels();
    };
    loadSource();
    const play = () => {
      if (impact && gain >= 0.16) {
        voice.duck = true;
        clearTimeout(voice.duckTimer);
        voice.duckTimer = setTimeout(() => {
          voice.duck = false;
          this.applyLevels();
        }, 130);
        this.applyLevels();
      }
      voice.audio.onended = () => {
        this.release(voice);
        this.applyLevels();
      };
      voice.audio.play()?.catch(() => {
        if (voice.age !== event) return;
        if (sources.length) {
          loadSource();
          play();
        } else {
          this.release(voice);
        }
      });
    };
    if (delay > 0) voice.timer = setTimeout(play, delay * 1000);
    else play();
  }
}

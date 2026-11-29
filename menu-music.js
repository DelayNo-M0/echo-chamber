"use strict";

const echoMusicOrders = ["sequence", "shuffle", "repeat"];
const echoBeatRate = 30;
// At 30 samples per second, this leaves more than half a second between accents.
const echoBeatMinimumGap = 16;

function echoMusicPulseEnvelope(beats) {
  const peaks = [];
  const rise = 3;
  const fall = 11;
  for (let sample = 0; sample < beats.length; sample += 1) {
    const strength = beats.charCodeAt(sample);
    const before = beats.charCodeAt(sample - 1) || 0;
    const after = beats.charCodeAt(sample + 1) || 0;
    if (strength < 12 || strength <= before || strength < after) continue;
    const lastPeak = peaks.at(-1);
    if (lastPeak && sample - lastPeak.sample < echoBeatMinimumGap) {
      if (strength > lastPeak.strength) Object.assign(lastPeak, {sample, strength});
    } else peaks.push({sample, strength});
  }
  const envelope = new Uint8Array(beats.length);
  for (const {sample, strength} of peaks) {
    const crest = 0.78 * (strength / 255) ** 0.88;
    for (let offset = -rise; offset <= fall; offset += 1) {
      const index = sample + offset;
      if (index < 0 || index >= envelope.length) continue;
      const phase = offset <= 0 ? 1 + offset / rise : 1 - offset / fall;
      const level = crest * phase * phase * (3 - 2 * phase);
      envelope[index] = Math.max(envelope[index], Math.round(level * 255));
    }
  }
  return Array.from(envelope, value => String.fromCharCode(value)).join("");
}

async function analyseEchoMusic(file, waitForPlayer) {
  const data = await file.arrayBuffer();
  await waitForPlayer();
  const Decoder = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
  const decoder = new Decoder(1, 1, 12000);
  const audio = await decoder.decodeAudioData(data);
  await waitForPlayer();
  const channels = Array.from({length: audio.numberOfChannels}, (_, index) => audio.getChannelData(index));
  const samplesPerBeat = Math.round(audio.sampleRate / echoBeatRate);
  const hop = Math.max(1, Math.round(samplesPerBeat / 72));
  const lowPass = 1 - Math.exp(-2 * Math.PI * 175 * hop / audio.sampleRate);
  const highPass = 1 - Math.exp(-2 * Math.PI * 30 * hop / audio.sampleRate);
  const low = new Float32Array(channels.length);
  const sub = new Float32Array(channels.length);
  const loudness = new Float32Array(Math.ceil(audio.length / samplesPerBeat));
  let level = 0;
  let average = 0.005;
  let bassAverage = 0.004;
  let previousBass = 0;
  let beats = "";
  let deadline = performance.now() + 5;
  for (let frame = 0; frame < loudness.length; frame += 1) {
    if (frame % 64 === 0 && performance.now() >= deadline) {
      await new Promise(resolve => setTimeout(resolve, 0));
      await waitForPlayer();
      deadline = performance.now() + 5;
    }
    const start = frame * samplesPerBeat;
    const end = Math.min(start + samplesPerBeat, audio.length);
    let squares = 0;
    let bassSquares = 0;
    for (const [index, channel] of channels.entries()) {
      let lowSample = low[index];
      let subSample = sub[index];
      for (let sample = start; sample < end; sample += hop) {
        const value = channel[sample];
        squares += value * value;
        subSample += (value - subSample) * highPass;
        lowSample += (value - subSample - lowSample) * lowPass;
        bassSquares += lowSample * lowSample;
      }
      low[index] = lowSample;
      sub[index] = subSample;
    }
    const count = channels.length * Math.ceil((end - start) / hop);
    const rms = Math.sqrt(squares / count);
    const bass = Math.sqrt(bassSquares / count);
    loudness[frame] = rms;
    average += (rms - average) * 0.085;
    const attack = (rms - (loudness[frame - 1] ?? rms)) / Math.max(0.007, average);
    const peak = rms >= 0.004 ? Math.min(1, Math.max(0, (attack - 0.18) * 0.90)) : 0;
    bassAverage += (bass - bassAverage) * 0.085;
    const bassAttack = frame ? (bass - previousBass) / Math.max(0.007, bassAverage) : 0;
    const kick = bass >= 0.0034 ? Math.min(1, Math.max(0, (bassAttack - 0.095) * 1.16)) : 0;
    previousBass = bass;
    level = Math.max(peak, kick, level * 0.80);
    beats += String.fromCharCode(Math.round(level * 255));
  }
  const bins = 96;
  const waveform = Array.from({length: bins}, (_, index) => {
    const start = Math.floor(index * loudness.length / bins);
    const end = Math.max(start + 1, Math.floor((index + 1) * loudness.length / bins));
    let total = 0;
    for (let frame = start; frame < end; frame += 1) total += loudness[frame];
    return total / (end - start);
  });
  const maximum = Math.max(0.00001, ...waveform);
  return {beats, waveform: btoa(String.fromCharCode(...waveform.map(value => Math.round(Math.sqrt(value / maximum) * 255))))};
}

function openEchoCustomMusic() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("echo-chamber-music", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("songs");
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  }).catch(() => null);
}

class EchoMenuMusic {
  constructor(volume, order) {
    this.songs = [...(globalThis.ECHO_MENU_SOUNDTRACK ?? [])];
    this.waveformRequests = [];
    this.waveformAttempted = new WeakSet();
    this.visualPulse = 0;
    this.pulseTime = performance.now();
    this.pulseAudioTime = 0;
    this.pulseQuietUntil = 0;
    this.reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    this.player = document.getElementById("menu-soundtrack") ?? new Audio();
    this.player.preload = "metadata";
    this.volume = volume;
    this.active = false;
    this.manuallyPaused = false;
    this.fading = null;
    this.playAttempt = 0;
    this.autoplayBlocked = false;
    this.importMessage = "";
    this.playbackMessage = "";
    this.index = Math.max(0, this.songs.findIndex(({id}) => id === "The_Kinetic_Shutdown"));
    this.setOrder(order);
    this.player.addEventListener("ended", () => {
      if (this.active && !this.fading && this.order !== "repeat") this.skip(1);
    });
    for (const event of ["play", "pause"]) {
      this.player.addEventListener(event, () => this.notify());
    }
    for (const event of ["timeupdate", "durationchange"]) {
      this.player.addEventListener(event, () => this.onProgress?.());
    }
    this.player.addEventListener("seeking", () => this.quietMusicPulse(performance.now()));
    this.player.addEventListener("error", () => {
      if (!this.player.error || !this.songs[this.index]?.file) return;
      this.active = false;
      this.playbackMessage = "浏览器无法播放这首歌曲。请换一个音频文件。";
      this.notify();
    });
    if (this.songs.length) this.load(this.index);
    this.library = openEchoCustomMusic();
    this.libraryReady = this.restoreCustomSongs();
  }

  notify() {
    this.onChange?.();
  }

  title() {
    return this.songs[this.index]?.title ?? "";
  }

  async customStorage(mode, useStore) {
    const database = await this.library;
    if (!database) throw new Error("Custom music storage is unavailable");
    return new Promise((resolve, reject) => {
      const transaction = database.transaction("songs", mode);
      const readResult = useStore(transaction.objectStore("songs"));
      transaction.oncomplete = () => resolve(readResult?.());
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async restoreCustomSongs() {
    const saved = await this.customStorage("readonly", store => {
      const legacy = store.get("custom");
      const range = IDBKeyRange.bound(1, Number.MAX_SAFE_INTEGER);
      const keys = store.getAllKeys(range);
      const added = store.getAll(range);
      return () => [["custom", legacy.result], ...keys.result.map((key, index) => [key, added.result[index]])];
    }).catch(() => []);
    const songs = saved.filter(([, song]) => song?.file instanceof Blob && song.file.size && typeof song.title === "string")
      .map(([storageKey, {title, file}]) => ({storageKey, title, file}));
    if (!songs.length) return;
    this.songs = [...this.songs, ...songs];
    this.pool = [];
    this.notify();
  }

  prepareCustomWaveforms(indices) {
    this.waveformRequests = indices;
    this.analyseNextSong();
  }

  setAnalysisSuspended(suspended) {
    if (Boolean(this.analysisWait) === suspended) return;
    if (suspended) {
      this.analysisWait = new Promise(resolve => { this.resumeAnalysis = resolve; });
    } else {
      this.analysisWait = null;
      this.resumeAnalysis();
      this.resumeAnalysis = null;
      this.analyseNextSong();
    }
  }

  analyseNextSong() {
    if (this.analysing || this.analysisWait) return;
    const index = [this.index, ...this.waveformRequests].find(candidate => {
      const song = this.songs[candidate];
      return song?.file && !song.waveform && !this.waveformAttempted.has(song);
    });
    if (index === undefined) return;
    const song = this.songs[index];
    this.analysing = true;
    this.waveformAttempted.add(song);
    analyseEchoMusic(song.file, () => this.analysisWait).then(({beats, waveform}) => {
      if (!this.songs.includes(song)) return;
      song.visualBeats = echoMusicPulseEnvelope(beats);
      song.waveform = waveform;
      if (this.songs[this.index] === song) this.beats = song.visualBeats;
      this.notify();
    }).catch(() => {}).finally(() => {
      this.analysing = false;
      this.analyseNextSong();
    });
  }

  async importCustomSongs(files) {
    if (!files.length) return;
    const audioFiles = files.filter(file => file.size && (file.type.startsWith("audio/") ||
      /\.(mp3|m4a|aac|wav|ogg|flac|opus|webm|aiff?)$/i.test(file.name)));
    if (!audioFiles.length) {
      this.importMessage = "请选择音频文件。";
      this.notify();
      return;
    }
    const songs = audioFiles.map(file => ({
      title: file.name.replace(/\.[^.]+$/, "").trim() || file.name,
      file,
    }));
    await this.libraryReady;
    const first = this.songs.length;
    this.importMessage = songs.length === files.length ? "" : "已跳过不支持的文件。";
    const saving = this.customStorage("readwrite", store => {
      const lastKey = store.get("lastTrackKey");
      const newest = store.openKeyCursor(IDBKeyRange.bound(1, Number.MAX_SAFE_INTEGER), "prev");
      const keys = [];
      newest.onsuccess = () => {
        let key = Math.max(lastKey.result ?? 0, newest.result?.key ?? 0);
        for (const song of songs) {
          keys.push(++key);
          store.add({title: song.title, file: song.file}, key);
        }
        store.put(key, "lastTrackKey");
      };
      return () => keys;
    }).then(keys => {
      songs.forEach((song, index) => { song.storageKey = keys[index]; });
    }).catch(() => {
      this.importMessage = "浏览器未能保存刚添加的歌曲。本次游玩仍可播放。";
      this.notify();
    }).finally(() => {
      for (const song of songs) delete song.saving;
    });
    for (const song of songs) song.saving = saving;
    this.songs = [...this.songs, ...songs];
    this.select(first);
    await saving;
  }

  async removeCustomSong(song) {
    if (!song?.file || !this.songs.includes(song)) return false;
    await song.saving;
    try {
      if (song.storageKey !== undefined) {
        await this.customStorage("readwrite", store => { store.delete(song.storageKey); });
      }
    } catch {
      this.importMessage = "浏览器未能移除这首自定义歌曲，请重试。";
      this.notify();
      return false;
    }
    const index = this.songs.indexOf(song);
    if (index < 0) return false;
    this.importMessage = "";
    this.waveformRequests = [];
    this.songs = this.songs.filter(track => track !== song);
    if (!this.songs.length) {
      this.index = 0;
      this.beats = "";
      this.playbackMessage = "";
      if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
      this.player.removeAttribute("src");
      this.player.load();
      this.pause();
    } else if (index === this.index) {
      const resume = this.active && !this.fading;
      this.load(index % this.songs.length);
      if (resume) this.activate();
    } else if (index < this.index) {
      this.index -= 1;
    }
    this.setOrder(this.order);
    this.notify();
    return true;
  }

  load(index) {
    const song = this.songs[index];
    this.playAttempt += 1;
    this.player.pause();
    this.quietMusicPulse(performance.now());
    this.index = index;
    this.beats = song.visualBeats ??= song.beat ? echoMusicPulseEnvelope(atob(song.beat)) : "";
    this.playbackMessage = "";
    const previousUrl = this.objectUrl;
    this.objectUrl = song.file ? URL.createObjectURL(song.file) : null;
    const source = this.objectUrl ?? song.src;
    if (this.player.getAttribute("src") !== source) this.player.src = source;
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    if (song.file) this.analyseNextSong();
    this.notify();
  }

  select(index) {
    if (!this.songs[index]) return;
    if (index !== this.index) {
      this.load(index);
      this.setOrder(this.order);
    }
    this.activate(true);
  }

  setOrder(order) {
    this.order = echoMusicOrders.includes(order) ? order : "sequence";
    this.player.loop = this.order === "repeat";
    this.history = [this.index];
    this.historyIndex = 0;
    this.pool = [];
  }

  shuffleIndex(direction) {
    if (direction < 0) this.historyIndex = Math.max(0, this.historyIndex - 1);
    else {
      if (this.historyIndex === this.history.length - 1) {
        if (!this.pool.length) this.pool = this.songs.map((_, index) => index).filter((index) => index !== this.index);
        const [next] = this.pool.splice(Math.floor(Math.random() * this.pool.length), 1);
        this.history.push(next ?? this.index);
        if (this.history.length > 48) this.history.shift();
        else this.historyIndex += 1;
      } else this.historyIndex += 1;
    }
    return this.history[this.historyIndex];
  }

  skip(direction) {
    if (!this.songs.length) return;
    const index = this.order === "shuffle" ? this.shuffleIndex(direction) :
      (this.index + this.songs.length + direction) % this.songs.length;
    this.cancelFade();
    if (index === this.index) this.seek(0);
    else this.load(index);
    this.activate();
  }

  toggle() {
    if (this.active) {
      this.manuallyPaused = true;
      this.pause();
    } else this.activate(true);
  }

  seek(seconds) {
    if (!Number.isFinite(this.player.duration)) return;
    this.player.currentTime = EchoWorld.clamp(seconds, 0, this.player.duration);
    this.onProgress?.();
  }

  activate(force = false) {
    if (!this.songs.length || (this.manuallyPaused && !force)) return;
    if (force) this.manuallyPaused = false;
    this.cancelFade();
    this.autoplayBlocked = false;
    this.active = true;
    this.applyVolume(1);
    if (this.player.paused) {
      const attempt = ++this.playAttempt;
      this.player.play().catch((error) => {
        if (this.playAttempt !== attempt || !this.player.paused) return;
        this.active = false;
        this.autoplayBlocked = error.name === "NotAllowedError";
      }).finally(() => this.notify());
    }
    this.notify();
  }

  pause() {
    this.playAttempt += 1;
    this.active = false;
    this.autoplayBlocked = false;
    this.player.pause();
    this.quietMusicPulse(performance.now());
    this.cancelFade();
    this.applyVolume(0);
    this.notify();
  }

  cancelFade() {
    if (!this.fading) return;
    const {timer, interval, resolve} = this.fading;
    this.fading = null;
    clearTimeout(timer);
    clearInterval(interval);
    resolve();
  }

  fadeOut(seconds = 0.65) {
    if (this.fading) return this.fading.promise;
    if (this.player.paused || !this.volume || !this.active) {
      this.pause();
      return Promise.resolve();
    }
    const transition = {level: 1};
    transition.promise = new Promise((resolve) => { transition.resolve = resolve; });
    this.fading = transition;
    const start = performance.now();
    transition.interval = setInterval(() => {
      transition.level = Math.max(0, 1 - (performance.now() - start) / (seconds * 1000));
      this.applyVolume(transition.level);
    }, 24);
    transition.timer = setTimeout(() => this.pause(), seconds * 1000);
    return transition.promise;
  }

  setVolume(volume) {
    this.volume = volume;
    this.applyVolume(this.fading?.level ?? Number(this.active));
  }

  applyVolume(factor) {
    this.player.volume = this.volume * factor;
  }

  quietMusicPulse(now) {
    this.pulseQuietUntil = now + (1000 * echoBeatMinimumGap) / echoBeatRate;
  }

  pulse() {
    const now = performance.now();
    const elapsed = Math.min(now - this.pulseTime, 50);
    this.pulseTime = now;
    const time = this.player.currentTime;
    if (time + .03 < this.pulseAudioTime) this.quietMusicPulse(now);
    this.pulseAudioTime = time;
    const playing = this.active && !this.player.paused && this.beats;
    let target = 0;
    if (playing && this.reducedMotion.matches) target = .045;
    else if (playing && now >= this.pulseQuietUntil) target = this.beatAt(time);
    const easing = 1 - Math.exp(-elapsed / (target > this.visualPulse ? 37 : 72));
    this.visualPulse += (target - this.visualPulse) * easing;
    if (Math.abs(this.visualPulse - target) < .001) this.visualPulse = target;
    return this.visualPulse;
  }

  beatAt(time) {
    const sample = time * echoBeatRate;
    const index = Math.floor(sample);
    const a = this.beats?.charCodeAt(index) || 0;
    const b = this.beats?.charCodeAt(index + 1) || 0;
    return (a + (b - a) * (sample - index)) / 255;
  }
}

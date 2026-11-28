"use strict";

const echoMusicOrders = ["sequence", "shuffle", "repeat"];

class EchoMenuMusic {
  constructor(volume, order) {
    this.songs = globalThis.ECHO_MENU_SOUNDTRACK ?? [];
    this.player = document.getElementById("menu-soundtrack") ?? new Audio();
    this.player.preload = "metadata";
    this.volume = volume;
    this.active = false;
    this.manuallyPaused = false;
    this.fading = null;
    this.playAttempt = 0;
    this.autoplayBlocked = false;
    this.index = Math.max(0, this.songs.findIndex(({id}) => id === "The_Kinetic_Shutdown"));
    this.setOrder(order);
    this.player.addEventListener("ended", () => {
      if (this.active && !this.fading && this.order !== "repeat") this.skip(1);
    });
    for (const event of ["play", "pause", "timeupdate", "durationchange"]) {
      this.player.addEventListener(event, () => this.notify());
    }
    if (this.songs.length) this.load(this.index);
  }

  notify() {
    this.onChange?.();
  }

  title() {
    return this.songs[this.index]?.title ?? "";
  }

  load(index) {
    const song = this.songs[index];
    this.playAttempt += 1;
    this.player.pause();
    this.index = index;
    this.beats = atob(song.beat);
    if (this.player.getAttribute("src") !== song.src) this.player.src = song.src;
    this.notify();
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
    this.notify();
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

  pulse() {
    if (!this.active || this.player.paused || !this.beats) return 0;
    return this.beatAt(this.player.currentTime);
  }

  beatAt(time) {
    const sample = time * 30;
    const index = Math.floor(sample);
    const a = this.beats?.charCodeAt(index) || 0;
    const b = this.beats?.charCodeAt(index + 1) || 0;
    return (a + (b - a) * (sample - index)) / 255;
  }
}

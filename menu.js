"use strict";

const echoBindingRows = [
  ["forward", "向前", "KeyW"], ["back", "向后", "KeyS"],
  ["left", "向左", "KeyA"], ["right", "向右", "KeyD"],
  ["turnLeft", "左转", "ArrowLeft"], ["turnRight", "右转", "ArrowRight"],
  ["lookUp", "抬头", "ArrowUp"], ["lookDown", "低头", "ArrowDown"],
  ["quiet", "静步", "Shift"], ["leanLeft", "左探头", "KeyQ"], ["leanRight", "右探头", "KeyE"],
  ["fire", "开火", "Mouse0"], ["aim", "开镜", "Mouse2"],
  ["interact", "开门 / 拾取", "KeyF"], ["execute", "处决", "KeyV"], ["pause", "暂停", "Escape"],
];
const echoDefaultBindings = Object.fromEntries(echoBindingRows.map(([action, , code]) => [action, code]));
const echoMouseBits = {Mouse0: 1, Mouse1: 4, Mouse2: 2};
const echoKeyLabels = {
  Mouse0: "左键", Mouse1: "中键", Mouse2: "右键", Escape: "Esc", Space: "空格",
  ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Enter: "回车",
};
const echoSettingsKey = "echo-fps-settings-v1";
const echoViewOptions = [
  {key: "hipSensitivity", label: "腰射灵敏度", min: 10, max: 300, initial: 100, unit: "%"},
  {key: "aimSensitivity", label: "举镜灵敏度", min: 10, max: 300, initial: 58, unit: "%"},
  {key: "hipFov", label: "腰射垂直 FOV", min: 25, max: 100, initial: EchoWorld.tuning.worldFov, unit: "°"},
  {key: "aimFov", label: "举镜垂直 FOV", min: 25, max: 100, initial: EchoWorld.tuning.aimedFov, unit: "°"},
];
const echoMenuTitles = {
  home: "ECHO CHAMBER", settings: "设置", equipment: "装备选择", achievements: "成就",
  paused: "已暂停", won: "任务完成", lost: "撤离失败",
};
const echoMusicOrderNames = {sequence: "顺序播放", shuffle: "随机播放", repeat: "单曲循环"};
const echoKeyLabel = (code) => echoKeyLabels[code] ?? code.replace(/^(Key|Digit|Numpad)/, "");
const echoInputBinding = (code) => code === "ShiftLeft" || code === "ShiftRight" ? "Shift" : code;
const echoBindableInput = /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|Arrow(Left|Right|Up|Down)|Space|Enter|Shift|Mouse[0-2]|Escape)$/;

function echoKeyCode(event) {
  if (event.code) return event.code;
  if (event.key === "Shift") return "ShiftLeft";
  if (event.key === " ") return "Space";
  if (/^[a-z]$/i.test(event.key)) return "Key" + event.key.toUpperCase();
  if (/^[0-9]$/.test(event.key)) return "Digit" + event.key;
  return event.key;
}

class EchoMenu {
  constructor(game) {
    this.game = game;
    this.stage = game.menu;
    this.scene = new EchoMenuScene(game.renderer);
    this.preferences = this.readPreferences();
    this.preview = this.preferences.equipment;
    this.settingsReturn = "home";
    this.binding = null;
    this.heading = document.getElementById("title");
    this.titleStroke = new EchoTitleStroke(this.heading);
    this.actions = document.getElementById("menu-actions");
    this.tutorialButton = document.getElementById("menu-tutorial");
    this.primaryLabel = document.getElementById("primary-label");
    this.tutorialLock = document.getElementById("tutorial-lock");
    this.settings = document.getElementById("settings-screen");
    this.equipment = document.getElementById("equipment-screen");
    this.achievements = document.getElementById("achievements-screen");
    this.failureCaption = document.getElementById("failure-caption");
    this.settingsButton = document.getElementById("menu-settings");
    this.equipmentButton = document.getElementById("menu-equipment");
    this.achievementsButton = document.getElementById("menu-achievements");
    this.leaveButton = document.getElementById("menu-leave");
    this.backButton = document.getElementById("menu-back");
    this.capture = document.getElementById("bind-capture");
    this.bindMessage = document.getElementById("bind-message");
    this.bindList = document.getElementById("binding-list");
    this.detail = document.getElementById("equipment-detail");
    this.volume = document.getElementById("volume");
    this.musicPlayer = document.getElementById("music-player");
    this.homeMusic = document.getElementById("home-music");
    this.walkmanMusic = document.getElementById("walkman-music");
    this.musicTrack = document.getElementById("music-track");
    this.musicPlaylist = document.getElementById("music-playlist");
    this.musicPlaylist.style.setProperty("--song-rgb", echoMenuPulseTint.map(channel => (channel * 255).toFixed(1)).join(" "));
    this.musicTracks = document.getElementById("music-tracks");
    this.songStack = new EchoSongStack(this.musicTracks, direction => game.menuMusic.skip(direction));
    this.musicImport = document.getElementById("music-import");
    this.walkmanPlaylist = document.getElementById("walkman-playlist");
    this.walkmanImport = document.getElementById("walkman-import");
    this.songWheel = new EchoSongWheel(document.getElementById("walkman-tracks"), index => game.menuMusic.select(index));
    this.musicFile = document.getElementById("music-file");
    this.musicStatus = document.getElementById("music-status");
    this.musicToggle = this.musicPlayer.querySelector('[data-music="toggle"]');
    this.musicPosition = document.getElementById("music-position");
    this.musicTime = document.getElementById("music-time");
    this.musicVolume = document.getElementById("music-volume");
    this.musicVolumeValue = document.getElementById("music-volume-value");
    this.musicOrder = document.getElementById("music-order");
    this.musicVolume.value = this.preferences.musicVolume;
    this.musicVolumeValue.textContent = this.preferences.musicVolume + "%";
    this.renderMusicOrder();
    this.musicVolume.addEventListener("input", () => {
      const volume = this.musicVolume.valueAsNumber;
      this.preferences.musicVolume = volume;
      this.game.menuMusic.setVolume(volume / 100);
      this.musicVolumeValue.textContent = volume + "%";
      this.savePreferences();
    });
    this.musicPosition.addEventListener("change", () => this.game.menuMusic.seek(this.musicPosition.valueAsNumber));
    this.musicFile.addEventListener("change", () => {
      const files = Array.from(this.musicFile.files);
      this.musicFile.value = "";
      this.game.menuMusic.importCustomSongs(files);
    });
    this.musicOrder.addEventListener("click", () => {
      const current = echoMusicOrders.indexOf(this.preferences.musicOrder);
      this.preferences.musicOrder = echoMusicOrders[(current + 1) % echoMusicOrders.length];
      this.game.menuMusic.setOrder(this.preferences.musicOrder);
      this.renderMusicOrder();
      this.savePreferences();
    });
    this.firstEntry = document.getElementById("first-entry");
    this.musicResize = new ResizeObserver(() => this.positionMusicPlaylist());
    this.musicResize.observe(this.musicPlayer);
    window.addEventListener("resize", () => this.positionMusicPlaylist());
    this.stage.addEventListener("scroll", () => this.positionMusicPlaylist(), {passive: true});
    this.viewOptionDisplays = new Map();
    this.makeViewOptions();
    this.makeBindings();
    this.stage.addEventListener("click", (event) => {
      if (game.mode === "menu") {
        const withinPlayer = this.musicPlayer.contains(event.target) || this.musicPlaylist.contains(event.target);
        if (!withinPlayer) game.menuMusic.activate();
        if (this.page === "home" && !withinPlayer && !event.target.closest("button")) this.scene.track(event, true);
      }
      this.click(event);
    });
    this.stage.addEventListener("pointermove", (event) => {
      if (game.mode === "menu" && (this.page === "home" || this.page === "equipment") &&
          !this.musicPlayer.contains(event.target) && !this.musicPlaylist.contains(event.target)) this.scene.track(event);
    });
    const retryMusic = (event) => {
      if (game.mode !== "menu" || !game.menuMusic.autoplayBlocked || !event.isTrusted) return;
      if (this.songWheel.root.contains(event.target)) return;
      const control = event.target.closest?.("button");
      const activatesControl = event.type !== "keydown" || event.key === "Enter" || event.key === " ";
      if (activatesControl && control &&
          (this.musicPlayer.contains(control) || this.musicPlaylist.contains(control) ||
            control === this.tutorialButton || control === game.primary)) return;
      game.menuMusic.activate();
    };
    window.addEventListener("pointerup", retryMusic, true);
    window.addEventListener("keydown", retryMusic, true);
    window.addEventListener("storage", (event) => {
      if ((event.key === echoProgressKey || event.key === null) && this.page === "home") this.updateStartAvailability();
    });
  }

  openHome() {
    this.game.mode = "menu";
    this.show("home");
    this.focusHomeAction();
    this.game.menuMusic.activate();
  }

  renderMusicOrder() {
    const {musicOrder} = this.preferences;
    const name = echoMusicOrderNames[musicOrder];
    this.musicOrder.dataset.order = musicOrder;
    this.musicOrder.title = name;
    this.musicOrder.setAttribute("aria-label", "播放顺序，" + name);
  }

  readPreferences() {
    let stored;
    try {
      stored = JSON.parse(localStorage.getItem(echoSettingsKey));
    } catch {
      stored = null;
    }
    const bindings = {...echoDefaultBindings};
    for (const action of Object.keys(bindings)) {
      const code = stored?.bindings?.[action];
      if (echoBindableInput.test(code) && (code !== "Escape" || action === "pause")) bindings[action] = code;
    }
    const view = Object.fromEntries(echoViewOptions.map(({key, min, max, initial}) => {
      const value = stored?.view?.[key];
      return [key, Number.isFinite(value) ? Math.round(EchoWorld.clamp(value, min, max)) : initial];
    }));
    return {
      difficulty: ["easy", "standard", "hard"].includes(stored?.difficulty) ? stored.difficulty : "standard",
      volume: Number.isFinite(stored?.volume) ? EchoWorld.clamp(stored.volume, 0, 100) : 64,
      musicVolume: Number.isFinite(stored?.musicVolume) ? EchoWorld.clamp(stored.musicVolume, 0, 100) : 64,
      musicOrder: echoMusicOrders.includes(stored?.musicOrder) ? stored.musicOrder : "sequence",
      walkman: stored?.walkman === true,
      equipment: ["headphones", "mpx"].includes(stored?.equipment) ? stored.equipment : "none",
      view,
      bindings: new Set(Object.values(bindings)).size === echoBindingRows.length ? bindings : {...echoDefaultBindings},
    };
  }

  savePreferences() {
    try {
      localStorage.setItem(echoSettingsKey, JSON.stringify(this.preferences));
    } catch {
      // The settings remain available for the current page session.
    }
  }

  makeViewOptions() {
    const group = document.getElementById("view-options");
    if (!group) return;
    for (const {key, label, min, max, unit} of echoViewOptions) {
      const row = document.createElement("div");
      row.className = "setting-row";
      const name = document.createElement("label");
      const control = document.createElement("div");
      control.className = "view-option";
      const input = document.createElement("input");
      const value = document.createElement("output");
      input.type = "range";
      input.id = "view-" + key;
      input.min = min;
      input.max = max;
      name.htmlFor = input.id;
      name.textContent = label;
      value.setAttribute("for", input.id);
      const showValue = () => {
        input.value = this.preferences.view[key];
        value.value = input.value + unit;
        input.setAttribute("aria-valuetext", value.value);
      };
      this.viewOptionDisplays.set(key, showValue);
      showValue();
      input.addEventListener("input", () => {
        this.preferences.view[key] = input.valueAsNumber;
        showValue();
        this.savePreferences();
      });
      control.append(input, value);
      row.append(name, control);
      group.append(row);
    }
  }

  makeBindings() {
    for (const [action, title] of echoBindingRows) {
      const item = document.createElement("div");
      const label = document.createElement("span");
      label.textContent = title;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.binding = action;
      item.append(label, button);
      this.bindList.append(item);
    }
  }

  actionFor(code) {
    const binding = echoInputBinding(code);
    for (const [action, value] of Object.entries(this.preferences.bindings)) {
      if (value === binding) return action;
    }
    return null;
  }

  labelFor(action) {
    return echoKeyLabel(this.preferences.bindings[action]);
  }

  updateMusic() {
    if (this.stage.hidden || this.musicPlayer.hidden) return;
    const deck = this.game.menuMusic;
    const title = deck.title();
    const titleChanged = this.musicTrack.textContent !== title;
    if (titleChanged || !this.musicTrack.title) {
      this.musicTrack.textContent = title;
      const listLabel = title ? "播放列表 · " + title : "播放列表";
      this.musicTrack.title = listLabel;
      this.musicTrack.setAttribute("aria-label", listLabel);
    }
    const status = deck.playbackMessage || deck.importMessage;
    if (this.musicStatus.textContent !== status) this.musicStatus.textContent = status;
    if (this.musicStatus.hidden !== !status) this.musicStatus.hidden = !status;
    if (!this.musicPlaylist.hidden) {
      this.renderMusicPlaylist(deck, {reposition: titleChanged});
    }
    const playing = String(deck.active);
    if (this.musicToggle.dataset.playing !== playing) {
      const mode = deck.active ? "暂停" : "播放";
      this.musicToggle.dataset.playing = playing;
      this.musicToggle.setAttribute("aria-label", mode);
      this.musicToggle.title = mode;
    }
    this.updateMusicProgress();
  }

  updateMusicProgress() {
    if (this.stage.hidden || this.musicPlayer.hidden) return;
    const {currentTime, duration} = this.game.menuMusic.player;
    const total = Number.isFinite(duration) ? duration : 0;
    if (total !== this.musicDuration) {
      this.musicDuration = total;
      this.musicPosition.disabled = !total;
      this.musicPosition.max = total;
    }
    if (Math.abs(this.musicPosition.valueAsNumber - currentTime) >= .125 && !this.musicPosition.matches(":active")) {
      this.musicPosition.value = currentTime;
    }
    const format = (time) => Math.floor(time / 60) + ":" + String(Math.floor(time) % 60).padStart(2, "0");
    const time = format(currentTime) + " / " + format(total);
    if (this.musicTime.textContent !== time) this.musicTime.textContent = time;
  }

  renderMusicPlaylist(deck, {opening = false, reposition = false} = {}) {
    if (this.page === "settings") {
      if (this.songWheel.songs !== deck.songs) this.songWheel.setSongs(deck.songs);
      this.songWheel.sync(deck.index, opening);
      if (opening || reposition) this.positionMusicPlaylist();
      return;
    }
    const libraryChanged = this.songStack.songs !== deck.songs;
    if (libraryChanged) this.songStack.setSongs(deck.songs, deck.index);
    if (opening || reposition || libraryChanged) this.positionMusicPlaylist();
    this.songStack.select(deck.index);
    this.syncStackWaveforms(deck);
  }

  syncStackWaveforms(deck) {
    const layout = this.songStack.layout;
    if (this.playlistLayout !== layout) {
      this.playlistLayout = layout;
      this.waveformSlots = layout.slice(0, -1).map(card => Number(card.firstElementChild.dataset.musicIndex));
      deck.prepareCustomWaveforms(this.waveformSlots);
    }
    for (const index of this.waveformSlots) this.songStack.setWaveform(index, deck.songs[index]?.waveform);
  }

  positionMusicPlaylist() {
    if (this.musicPlaylist.hidden) return;
    const player = this.musicPlayer.getBoundingClientRect();
    const seek = this.musicPosition.getBoundingClientRect();
    const viewportWidth = this.stage.clientWidth;
    const viewportHeight = this.stage.clientHeight;
    const wheel = this.page === "settings";
    const margin = 10;
    const anchor = Math.ceil(player.right) + 16;
    const availableWidth = viewportWidth - anchor - margin;
    const below = availableWidth < 150;
    const idealWidth = wheel ? Math.max(196, Math.min(274, player.width * .72)) :
      Math.max(220, Math.min(370, player.width * 1.10));
    const rightPadding = parseFloat(getComputedStyle(this.stage).paddingRight);
    const inlineWidth = Math.floor(viewportWidth - player.left - rightPadding);
    const widthLimit = below ? Math.min(this.musicPlayer.parentElement.clientWidth, inlineWidth) : availableWidth;
    const bottom = Math.min(viewportHeight - margin, seek.bottom + 4);
    const availableHeight = below ? Math.min(360, viewportHeight * .72) : bottom - margin;
    const size = wheel ? {width: Math.min(idealWidth, widthLimit)} : this.songStack.fit(idealWidth, widthLimit, availableHeight);
    this.musicPlaylist.dataset.dock = below ? "below" : "side";
    if (below && this.musicPlaylist.previousElementSibling !== this.musicPlayer) this.musicPlayer.after(this.musicPlaylist);
    if (!below && this.musicPlaylist.parentElement !== this.stage) this.stage.append(this.musicPlaylist);
    this.musicPlaylist.style.width = size.width + "px";
    this.musicPlaylist.style.visibility = !below && (player.bottom < 0 || player.top >= viewportHeight) ? "hidden" : "";
    const height = size.height ?? this.walkmanPlaylist.offsetHeight;
    const top = wheel ? player.top + (player.height - height) / 2 : bottom - height;
    this.musicPlaylist.style.left = below ? "" : anchor + "px";
    this.musicPlaylist.style.top = below ? "" : Math.max(margin, Math.min(viewportHeight - height - margin, top)) + "px";
    if (!wheel) this.syncStackWaveforms(this.game.menuMusic);
  }

  updateMusicPulse(beat) {
    const level = (Math.round(beat * 64) / 64).toFixed(4);
    if (level === this.playlistPulse) return;
    this.playlistPulse = level;
    this.musicPlaylist.style.setProperty("--song-pulse", level);
  }

  setMusicPlaylist(open) {
    this.musicPlaylist.hidden = !open;
    this.musicTrack.setAttribute("aria-expanded", String(open));
    if (!open) {
      this.songStack.close();
      this.songWheel.close();
      this.playlistLayout = null;
      this.game.menuMusic?.prepareCustomWaveforms([]);
      if (this.musicPlaylist.parentElement !== this.stage) this.stage.append(this.musicPlaylist);
      return;
    }
    const wheel = this.page === "settings";
    this.musicTracks.hidden = wheel;
    this.walkmanPlaylist.hidden = !wheel;
    this.renderMusicPlaylist(this.game.menuMusic, {opening: true});
    if (wheel) this.songWheel.root.focus({preventScroll: true});
    else this.songStack.enter();
  }

  placeMusicPlayer() {
    const settingsPlayer = this.page === "settings" && this.preferences.walkman;
    const target = settingsPlayer ? this.walkmanMusic : this.homeMusic;
    if (this.musicPlayer.parentElement !== target) target.append(this.musicPlayer);
    this.musicPlayer.hidden = this.page !== "home" && !settingsPlayer;
    this.game.menuMusic.setAnalysisSuspended(this.musicPlayer.hidden);
    if (this.musicPlayer.hidden) this.setMusicPlaylist(false);
    else this.updateMusic();
    this.musicPlayer.setAttribute("aria-label", settingsPlayer ? "随身听播放器" : "音乐播放器");
  }

  renderSettings() {
    const {difficulty, volume, walkman} = this.preferences;
    this.volume.textContent = volume + "%";
    for (const button of this.settings.querySelectorAll("[data-walkman]")) {
      button.setAttribute("aria-pressed", String((button.dataset.walkman === "on") === walkman));
    }
    this.placeMusicPlayer();
    for (const button of this.settings.querySelectorAll("[data-difficulty]")) {
      button.setAttribute("aria-pressed", String(button.dataset.difficulty === difficulty));
    }
    for (const button of this.bindList.querySelectorAll("[data-binding]")) {
      const action = button.dataset.binding;
      const label = this.labelFor(action);
      button.textContent = action === this.binding ? "按新键" : label;
      button.setAttribute("aria-label", button.previousElementSibling.textContent + " " + label);
    }
  }

  updateStartAvailability() {
    const locked = this.page === "home" && !this.game.progress.tutorialCompleted;
    this.game.primary.disabled = locked || Boolean(this.game.graphicsUnavailable);
    this.tutorialButton.disabled = Boolean(this.game.graphicsUnavailable);
    this.tutorialLock.hidden = !locked;
    if (locked) this.game.primary.setAttribute("aria-describedby", this.tutorialLock.id);
    else this.game.primary.removeAttribute("aria-describedby");
  }

  focusHomeAction() {
    const button = this.game.primary.disabled ? this.tutorialButton : this.game.primary;
    button.focus({preventScroll: true});
  }

  show(page) {
    const drawTitle = page === "home" && (this.page !== page || this.stage.hidden);
    this.titleStroke.stop();
    if (page !== this.page) {
      this.scene.clearPointer();
      this.setMusicPlaylist(false);
    }
    this.page = page;
    this.stage.dataset.screen = page;
    this.stage.hidden = false;
    this.heading.textContent = echoMenuTitles[page];
    if (page === "home") {
      const brand = document.createElement("span");
      brand.dataset.titleLine = 0;
      brand.lang = "en";
      brand.textContent = echoMenuTitles.home;
      const translation = document.createElement("span");
      translation.className = "menu-title-translation";
      const subtitle = document.createElement("span");
      subtitle.dataset.titleLine = 1;
      subtitle.textContent = "回声暗室";
      translation.append(subtitle);
      this.heading.replaceChildren(brand, " ", translation);
    }
    this.binding = null;
    this.capture.hidden = true;
    this.actions.hidden = page === "settings" || page === "equipment" || page === "achievements";
    this.settings.hidden = page !== "settings";
    this.equipment.hidden = page !== "equipment";
    if (page !== "equipment") this.detail.hidden = true;
    this.achievements.hidden = page !== "achievements";
    this.backButton.hidden = this.actions.hidden === false;
    this.settingsButton.hidden = page !== "home" && page !== "paused";
    this.tutorialButton.hidden = page !== "home";
    this.equipmentButton.hidden = page !== "home";
    this.achievementsButton.hidden = page !== "home";
    this.leaveButton.hidden = page === "home";
    this.game.restart.hidden = page !== "paused";
    const {tutorial} = this.game.state ?? {};
    this.primaryLabel.textContent = ({paused: tutorial ? "继续教程" : "继续游戏", won: "再玩一次",
      lost: tutorial ? "重试教程" : "重新开始"})[page] ?? "开始游戏";
    this.updateStartAvailability();
    this.game.result.hidden = page !== "won" && page !== "lost";
    this.failureCaption.hidden = page !== "lost" || !this.game.state.showDifficultyHint;
    this.game.canvas.classList.toggle("scene-defocused", page === "settings" || page === "paused" || page === "achievements");
    if (page === "settings") this.renderSettings();
    else this.placeMusicPlayer();
    if (page === "achievements") this.game.progress.showCatalog();
    if (page === "equipment") {
      this.preview = this.preferences.equipment;
      this.renderEquipment();
    }
    if (drawTitle) this.titleStroke.play();
  }

  hide() {
    this.scene.clearPointer();
    this.titleStroke.stop();
    this.game.menuMusic.setAnalysisSuspended(true);
    this.setMusicPlaylist(false);
    this.failureCaption.hidden = true;
    this.stage.hidden = true;
    this.game.canvas.classList.remove("scene-defocused");
  }

  renderEquipment() {
    for (const button of this.equipment.querySelectorAll("[data-equipment]")) {
      const name = button.dataset.equipment;
      button.setAttribute("aria-pressed", String(name === this.preferences.equipment));
      button.classList.toggle("is-previewed", name === this.preview && name !== this.preferences.equipment);
    }
    const detail = {headphones: "耳鸣触发阈值 ×5", mpx: "44+1 发 · 全自动"}[this.preview];
    this.detail.hidden = !detail;
    this.detail.textContent = detail ?? "";
  }

  click(event) {
    if (this.songStack.removalCard && !this.songStack.removalCard.contains(event.target)) {
      this.songStack.showRemoval(null);
    }
    const button = event.target.closest("button");
    if (!button) return;
    const {difficulty, volume, binding, bindMouse, equipment, music, musicIndex, walkman} = button.dataset;
    if (button === this.musicTrack) {
      this.setMusicPlaylist(this.musicPlaylist.hidden);
    } else if (button === this.musicImport || button === this.walkmanImport) {
      this.musicFile.click();
    } else if (button === this.songStack.removalButton) {
      this.confirmSongRemoval();
    } else if (musicIndex !== undefined) {
      this.clickSongCard(button, Number(musicIndex));
    } else if (music) {
      if (music === "toggle") this.game.menuMusic.toggle();
      else this.game.menuMusic.skip(music === "next" ? 1 : -1);
    } else if (walkman) {
      const enabled = walkman === "on";
      this.preferences.walkman = enabled;
      this.game.setWalkman(enabled);
      this.savePreferences();
      this.renderSettings();
    } else if (difficulty) {
      this.preferences.difficulty = difficulty;
      this.savePreferences();
      this.renderSettings();
    } else if (volume) {
      this.preferences.volume = EchoWorld.clamp(this.preferences.volume + Number(volume), 0, 100);
      this.game.audio.setVolume(this.preferences.volume / 100);
      this.savePreferences();
      this.renderSettings();
    } else if (binding) {
      if (!this.musicPlaylist.hidden) this.setMusicPlaylist(false);
      this.binding = binding;
      this.capture.hidden = false;
      this.bindMessage.textContent = "按新键，Esc 取消";
      this.renderSettings();
    } else if (bindMouse) {
      this.chooseBinding(bindMouse);
    } else if (equipment) {
      this.preview = equipment;
      if (equipment !== "suppressor") {
        this.preferences.equipment = equipment;
        this.savePreferences();
      }
      this.renderEquipment();
    } else if (button.id === "reset-bindings") {
      this.preferences.bindings = {...echoDefaultBindings};
      for (const {key, initial, unit} of echoViewOptions) {
        if (unit !== "°") continue;
        this.preferences.view[key] = initial;
        this.viewOptionDisplays.get(key)?.();
      }
      this.cancelBinding();
      this.savePreferences();
    } else if (button === this.settingsButton) {
      this.settingsReturn = this.game.mode === "paused" ? "paused" : "home";
      this.show("settings");
      this.settings.querySelector('[aria-pressed="true"]').focus({preventScroll: true});
    } else if (button === this.equipmentButton) {
      this.show("equipment");
      this.equipment.querySelector('[aria-pressed="true"]').focus({preventScroll: true});
    } else if (button === this.achievementsButton) {
      this.show("achievements");
      this.heading.focus({preventScroll: true});
    } else if (button === this.backButton) {
      this.back();
    } else if (button === this.leaveButton) {
      this.game.returnToMenu();
    }
  }

  clickSongCard(button, index) {
    const deck = this.game.menuMusic;
    const card = button.parentElement;
    if (card === this.songStack.removalCard) {
      this.songStack.showRemoval(null);
      return;
    }
    if (!deck.songs[index]?.file || card !== this.songStack.front || index !== deck.index) {
      deck.select(index);
      return;
    }
    if (!this.songStack.motions.has(card) && !this.removingSong) this.songStack.showRemoval(card);
  }

  async confirmSongRemoval() {
    const card = this.songStack.removalCard;
    if (!card || card !== this.songStack.front || this.removingSong) return;
    const deck = this.game.menuMusic;
    const index = Number(card.firstElementChild.dataset.musicIndex);
    const song = deck.songs[index];
    if (!song?.file || index !== deck.index) return;
    this.removingSong = song;
    card.setAttribute("aria-busy", "true");
    try {
      const removed = await deck.removeCustomSong(song);
      if (removed && !this.musicPlaylist.hidden && this.page === "home" && document.activeElement === document.body) {
        (this.songStack.front?.firstElementChild ?? this.musicImport).focus({preventScroll: true});
      }
    } finally {
      this.removingSong = null;
      card.removeAttribute("aria-busy");
    }
  }

  back() {
    if (this.page === "settings") {
      this.show(this.settingsReturn);
      this.settingsButton.focus({preventScroll: true});
    } else if (this.page === "equipment" || this.page === "achievements") {
      const button = this.page === "equipment" ? this.equipmentButton : this.achievementsButton;
      this.show("home");
      button.focus({preventScroll: true});
    }
  }

  keydown(event) {
    if (this.stage.hidden) return;
    const code = echoInputBinding(echoKeyCode(event));
    if (this.page === "settings" && this.binding) {
      if (code === "Tab") return;
      event.preventDefault();
      if (event.repeat) return;
      if (code === "Escape") this.cancelBinding();
      else if (echoBindableInput.test(code)) this.chooseBinding(code);
      return;
    }
    if (code === "Escape" && !this.musicPlaylist.hidden) {
      event.preventDefault();
      if (this.songStack.removalCard) {
        this.songStack.showRemoval(null);
        return;
      }
      this.setMusicPlaylist(false);
      this.musicTrack.focus({preventScroll: true});
      return;
    }
    if (code === "Escape" && (this.page === "settings" || this.page === "equipment" || this.page === "achievements")) {
      event.preventDefault();
      this.back();
    }
  }

  chooseBinding(code) {
    if (!this.binding) return;
    const owner = this.actionFor(code);
    if (owner && owner !== this.binding) {
      const row = echoBindingRows.find(([action]) => action === owner);
      this.bindMessage.textContent = echoKeyLabel(code) + " 已绑定" + row[1];
      return;
    }
    this.preferences.bindings[this.binding] = code;
    this.savePreferences();
    this.cancelBinding();
  }

  cancelBinding() {
    const previous = this.binding;
    this.binding = null;
    this.capture.hidden = true;
    this.renderSettings();
    if (previous) this.bindList.querySelector('[data-binding="' + previous + '"]').focus({preventScroll: true});
  }
}


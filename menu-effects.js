"use strict";

function echoSvgNode(name, attributes = {}) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

class EchoTitleStroke {
  constructor(heading) {
    this.heading = heading;
    this.reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    this.drawings = [];
    window.addEventListener("resize", () => this.stop());
  }

  play() {
    this.stop();
    if (this.reducedMotion.matches || !Element.prototype.animate) return;

    const parent = this.heading.parentElement;
    const origin = parent.getBoundingClientRect();
    for (const line of this.heading.querySelectorAll("[data-title-line]")) {
      const rects = line.getClientRects();
      if (rects.length !== 1 || !rects[0].width) continue;
      const {left, top, width, height} = rects[0];
      const style = getComputedStyle(line);
      const textStyle = {
        fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
        letterSpacing: style.letterSpacing, whiteSpace: "pre",
      };
      const fontSize = parseFloat(style.fontSize);
      const pad = 2;
      const layer = document.createElement("span");
      layer.className = "menu-title-drawing";
      layer.setAttribute("aria-hidden", "true");
      Object.assign(layer.style, {
        left: left - origin.left - pad + "px", top: top - origin.top - pad + "px",
        width: width + 2 * pad + "px", height: height + 2 * pad + "px",
      });

      const outline = echoSvgNode("svg", {preserveAspectRatio: "none"});
      const stroke = echoSvgNode("text", {x: 0, y: 0, fill: "none", stroke: "#b2d5e3",
        "stroke-width": Math.min(1.45, fontSize * 0.047), "stroke-linecap": "round", "stroke-linejoin": "round"});
      Object.assign(stroke.style, textStyle);
      const glyphs = Array.from(line.textContent, character => {
        const part = echoSvgNode("tspan");
        part.textContent = character;
        stroke.append(part);
        return part;
      });
      outline.append(stroke);
      layer.append(outline);
      parent.append(layer);
      const box = stroke.getBBox();
      if (!box.width || !box.height) {
        layer.remove();
        continue;
      }
      const viewBox = [box.x - pad, box.y - pad, box.width + 2 * pad, box.height + 2 * pad].join(" ");
      outline.setAttribute("viewBox", viewBox);
      const fill = echoSvgNode("svg", {viewBox, preserveAspectRatio: "none", class: "menu-title-fill"});
      const paint = stroke.cloneNode(true);
      paint.setAttribute("fill", style.color);
      paint.setAttribute("stroke", "none");
      fill.append(paint);
      layer.append(fill);

      line.classList.add("is-drawing");
      const delay = Number(line.dataset.titleLine) * 180;
      const dash = Math.max(fontSize * 7, 200) + "px";
      const animations = glyphs.map((glyph, index) => {
        glyph.style.strokeDasharray = dash;
        return glyph.animate([{strokeDashoffset: dash}, {strokeDashoffset: "0px"}], {
          duration: 1600, delay: delay + index * 50, easing: "cubic-bezier(.16,.66,.27,1)", fill: "both",
        });
      });
      animations.push(fill.animate([{clipPath: "inset(0 100% 0 0)"}, {clipPath: "inset(0 0 0 0)"}], {
        duration: 800, delay: delay + 1800, easing: "ease-in-out", fill: "both",
      }));
      const drawing = {layer, line, animations};
      this.drawings.push(drawing);
      Promise.allSettled(animations.map(animation => animation.finished)).then(() => this.clear(drawing));
    }
  }

  clear(drawing) {
    const index = this.drawings.indexOf(drawing);
    if (index === -1) return;
    this.drawings.splice(index, 1);
    drawing.line.classList.remove("is-drawing");
    drawing.layer.remove();
  }

  stop() {
    for (const drawing of this.drawings.slice()) {
      this.clear(drawing);
      for (const animation of drawing.animations) animation.cancel();
    }
  }
}

class EchoSongStack {
  constructor(list, step) {
    this.list = list;
    this.importCard = list.lastElementChild;
    this.step = step;
    this.songs = [];
    this.cards = new Map();
    this.waveforms = new WeakMap();
    this.visibleSlots = 8;
    this.layout = [];
    this.selected = -1;
    this.motions = new Map();
    this.reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    this.swipeReleased = -Infinity;

    list.addEventListener("keydown", event => {
      if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
      const direction = {ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1}[event.key];
      if (!direction) return;
      event.preventDefault();
      this.step(direction);
      this.cards.get(this.selected)?.firstElementChild.focus({preventScroll: true});
    });
    list.addEventListener("pointerdown", event => this.press(event));
    list.addEventListener("pointermove", event => this.move(event));
    list.addEventListener("pointerup", event => this.release(event));
    list.addEventListener("pointercancel", event => this.release(event));
    list.addEventListener("wheel", event => {
      if (event.ctrlKey || !event.deltaY || this.songs.length < 2) return;
      event.preventDefault();
      const now = performance.now();
      if (now - (this.lastScroll ?? -Infinity) < 150) return;
      this.lastScroll = now;
      this.step(Math.sign(event.deltaY));
    }, {passive: false});
    list.addEventListener("click", event => {
      if (!event.detail || performance.now() - this.swipeReleased > 220) return;
      this.swipeReleased = -Infinity;
      event.stopPropagation();
    }, true);
  }

  setSongs(songs, selected) {
    if (!this.songs.every((song, index) => songs[index] === song)) {
      this.close();
      this.cards.clear();
      this.layout = [];
      this.selected = -1;
      this.front = null;
      this.list.replaceChildren(this.importCard);
    }
    this.songs = songs;
    this.arrange(this.front ?? this.cardAt(selected));
  }

  cardAt(index) {
    const song = this.songs[index];
    if (!song) return null;
    const existing = this.cards.get(index);
    if (existing) return existing;
    const card = document.createElement("li");
    const button = document.createElement("button");
    const face = document.createElement("span");
    const title = document.createElement("span");
    const media = document.createElement("span");
    const wave = echoSvgNode("svg", {class: "song-waveform", "aria-hidden": "true", preserveAspectRatio: "none"});
    wave.append(echoSvgNode("path"));
    face.className = "song-card-face";
    title.className = "song-card-title";
    media.className = "song-card-media";
    button.type = "button";
    button.dataset.musicIndex = index;
    button.title = song.title;
    title.textContent = song.title;
    media.append(wave);
    face.append(title, media);
    button.append(face);
    card.append(button);
    this.cards.set(index, card);
    return card;
  }

  fit(preferredWidth, availableWidth, availableHeight) {
    const skew = 5;
    const height = 72;
    const maximumStep = 33;
    const minimumStep = 27;
    const slope = .20;
    const shear = Math.tan(skew * Math.PI / 180);
    const targetWidth = Math.min(preferredWidth, availableWidth) - 4;
    const padding = height + shear * targetWidth + 16;
    const heightSlots = Math.max(1, Math.floor((availableHeight - padding) / minimumStep));
    const widthSlots = Math.max(1, Math.floor((availableWidth * .32 - 4) / (maximumStep * slope)));
    const lastSlot = Math.min(this.songs.length, 8, heightSlots, widthSlots);
    const stepY = Math.max(minimumStep, Math.min(maximumStep, (availableHeight - padding) / Math.max(1, lastSlot)));
    const stepX = stepY * slope;
    const tailOffset = stepX * lastSlot;
    const cardWidth = Math.min(targetWidth, availableWidth - 4 - tailOffset);
    const foot = shear * cardWidth + 2;
    const stackHeight = Math.ceil(height + foot + 14 + stepY * lastSlot);
    const style = this.list.style;
    style.height = stackHeight + "px";
    style.setProperty("--song-width", cardWidth + "px");
    style.setProperty("--song-height", height + "px");
    style.setProperty("--song-foot", foot + "px");
    style.setProperty("--song-dx", stepX + "px");
    style.setProperty("--song-dy", stepY + "px");
    style.setProperty("--song-skew", skew + "deg");
    if (this.visibleSlots !== lastSlot) {
      this.visibleSlots = lastSlot;
      this.arrange(this.front);
    }
    return {width: Math.ceil(cardWidth + tailOffset + 4), height: stackHeight};
  }

  arrange(front, motion = false) {
    const pivot = Number(front?.firstElementChild.dataset.musicIndex ?? 0);
    const leaving = this.front;
    const oldLayout = this.layout;
    const animate = motion && leaving?.animate && !this.reducedMotion.matches;
    const previous = animate ? new Map(this.layout.map(card => [card, getComputedStyle(card).transform])) : null;
    if (this.removalCard && this.removalCard !== front) this.showRemoval(null);
    this.clearDrag();
    leaving?.removeAttribute("data-front");
    this.front = front;
    front?.setAttribute("data-front", "");
    const count = Math.min(this.visibleSlots, this.songs.length);
    this.layout = Array.from({length: count}, (_, slot) => this.cardAt((pivot + slot) % this.songs.length));
    this.layout.push(this.importCard);
    for (const card of oldLayout) {
      this.motions.get(card)?.cancel();
      if (this.layout.includes(card)) continue;
      this.cards.delete(Number(card.firstElementChild.dataset.musicIndex));
      card.remove();
    }
    this.layout.forEach((card, slot) => {
      if (card.parentElement !== this.list) this.importCard.before(card);
      card.style.setProperty("--song-slot", slot);
      card.style.zIndex = this.layout.length - slot;
    });
    if (!animate) return;
    const destinations = this.layout.map(card => getComputedStyle(card).transform);
    const rear = previous.get(this.importCard);
    this.layout.forEach((card, index) => {
      if (card === this.importCard) return;
      const start = previous.get(card) ?? rear;
      const end = destinations[index];
      if (card === leaving) {
        const drop = "translateY(" + (card.offsetHeight + 12) + "px) " + start;
        const top = String(this.layout.length + 1);
        const layer = card.style.zIndex;
        this.animate(card, [
          {transform: start, zIndex: top},
          {transform: drop, zIndex: top, offset: .31},
          {transform: drop, zIndex: layer, offset: .32},
          {transform: end, zIndex: layer},
        ], {duration: 490, easing: "cubic-bezier(.24,.67,.29,1)"});
      } else {
        this.animate(card, [{transform: start}, {transform: end}], {
          duration: 385, delay: index * 15, easing: "cubic-bezier(.19,.8,.29,1.04)", fill: "backwards",
        });
      }
    });
  }

  setWaveform(index, encoded) {
    const card = this.cards.get(index);
    if (!encoded || !card || this.waveforms.get(card) === encoded) return;
    this.waveforms.set(card, encoded);
    const wave = card.querySelector(".song-waveform");
    const samples = atob(encoded);
    wave.setAttribute("viewBox", "0 0 " + samples.length + " 18");
    const bars = Array.from(samples, (sample, column) => {
      const half = Math.max(0.5, sample.charCodeAt(0) * 8 / 255);
      return "M" + (column + 0.5) + " " + (9 - half).toFixed(2) + "v" + (2 * half).toFixed(2);
    });
    wave.firstElementChild.setAttribute("d", bars.join(""));
  }

  animate(card, frames, options) {
    this.motions.get(card)?.cancel();
    if (this.reducedMotion.matches || !card.animate) return;
    const animation = card.animate(frames, options);
    this.motions.set(card, animation);
    animation.finished.catch(() => {}).then(() => {
      if (this.motions.get(card) === animation) this.motions.delete(card);
    });
  }

  select(index) {
    if (index === this.selected) return;
    const card = this.cardAt(index);
    if (!card) return;
    const prior = this.cards.get(this.selected);
    prior?.firstElementChild.removeAttribute("aria-current");
    this.selected = index;
    card.firstElementChild.setAttribute("aria-current", "true");
    if (card !== this.front) this.arrange(card, !!prior);
  }

  showRemoval(card) {
    const prior = this.removalCard?.firstElementChild;
    const restoreFocus = prior && document.activeElement === this.removalButton;
    if (this.removalCard) {
      prior.removeAttribute("aria-label");
      this.removalVeil.remove();
      this.removalButton.remove();
    }
    this.removalCard = card;
    if (!card) {
      if (restoreFocus) prior.focus({preventScroll: true});
      return;
    }
    if (!this.removalVeil) {
      const veil = document.createElement("span");
      veil.className = "song-card-removal";
      veil.setAttribute("aria-hidden", "true");
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "song-card-delete";
      const icon = echoSvgNode("svg", {viewBox: "0 0 24 24", "aria-hidden": "true", fill: "none", stroke: "currentColor",
        "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round"});
      icon.append(echoSvgNode("path", {d: "M3.5 6.5h17M9 6.5v-3h6v3M6 6.5l1 14h10l1-14M10 10v7m4-7v7"}));
      remove.append(icon);
      this.removalVeil = veil;
      this.removalButton = remove;
    }
    const button = card.firstElementChild;
    button.setAttribute("aria-label", "取消移除 " + button.title);
    this.removalButton.setAttribute("aria-label", "移除自定义歌曲 " + button.title);
    button.querySelector(".song-card-face").append(this.removalVeil);
    card.append(this.removalButton);
  }

  enter() {
    if (this.reducedMotion.matches) return;
    this.close();
    const positions = this.layout.map(card => getComputedStyle(card).transform);
    const origin = positions[0];
    for (const [slot, card] of this.layout.entries()) {
      this.animate(card, [{transform: "translateY(12px) " + origin, opacity: 0}, {transform: positions[slot], opacity: 1}], {
        duration: 340, delay: slot * 24, easing: "cubic-bezier(.18,.7,.3,1)", fill: "backwards",
      });
    }
  }

  press(event) {
    const card = this.front;
    if (event.button !== 0 || this.songs.length < 2 || !card?.firstElementChild.contains(event.target)) return;
    this.drag = {id: event.pointerId, card, x: event.clientX, y: event.clientY, traveled: false};
  }

  move(event) {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) return;
    const x = event.clientX - drag.x;
    const y = event.clientY - drag.y;
    const distance = Math.hypot(x, y);
    if (!drag.traveled && distance < 5) return;
    if (!drag.traveled) {
      this.list.setPointerCapture(event.pointerId);
      drag.rest = getComputedStyle(drag.card).transform;
      this.motions.get(drag.card)?.cancel();
    }
    drag.traveled = true;
    drag.offset = distance;
    if (this.reducedMotion.matches) return;
    const tilt = Math.max(-8, Math.min(8, x * .06));
    drag.card.style.transform = "translate(" + x + "px," + y + "px) rotate(" + tilt + "deg) " + drag.rest;
  }

  release(event) {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) return;
    const start = drag.card.style.transform;
    this.clearDrag();
    if (!drag.traveled) return;
    if (start) this.animate(drag.card, [{transform: start}, {transform: getComputedStyle(drag.card).transform}], {
      duration: 320, easing: "ease-out",
    });
    if (event.type === "pointerup" && drag.offset > 54 && drag.card === this.front) this.step(1);
  }

  clearDrag() {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    drag.card.style.removeProperty("transform");
    if (this.list.hasPointerCapture(drag.id)) this.list.releasePointerCapture(drag.id);
    if (drag.traveled) this.swipeReleased = performance.now();
  }

  close() {
    this.showRemoval(null);
    this.clearDrag();
    for (const animation of this.motions.values()) animation.cancel();
    this.motions.clear();
    this.swipeReleased = -Infinity;
  }
}

class EchoSongWheel {
  constructor(root, chooseTrack) {
    this.root = root;
    this.chooseTrack = chooseTrack;
    this.options = [];
    this.visible = [];
    this.position = 0;
    this.target = 0;
    this.playing = -1;
    this.highlight = -1;
    this.frame = 0;
    this.settleTimer = 0;
    this.dragReleased = -Infinity;
    this.row = 25;
    this.reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

    root.addEventListener("wheel", event => this.scroll(event), {passive: false});
    root.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      clearTimeout(this.settleTimer);
      this.dragReleased = -Infinity;
      this.drag = {id: event.pointerId, start: this.target, y: event.clientY, moved: false};
    });
    root.addEventListener("pointermove", event => {
      const drag = this.drag;
      if (!drag || event.pointerId !== drag.id) return;
      const offset = event.clientY - drag.y;
      if (!drag.moved && Math.abs(offset) < 5) return;
      if (!drag.moved) root.setPointerCapture(drag.id);
      drag.moved = true;
      this.moveTo(drag.start - offset / this.row);
    });
    root.addEventListener("pointerup", event => this.release(event));
    root.addEventListener("pointercancel", event => this.release(event));
    root.addEventListener("click", event => {
      const index = event.target.closest("[data-wheel-song]")?.dataset.wheelSong;
      if (index === undefined || performance.now() - this.dragReleased < 180) return;
      this.choose(Number(index));
    });
    root.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (!event.repeat) this.choose(Math.round(this.target));
        return;
      }
      const direction = {ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1}[event.key];
      if (!direction && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      clearTimeout(this.settleTimer);
      this.moveTo(direction ? Math.round(this.target) + direction : event.key === "Home" ? 0 : this.options.length - 1);
    });
  }

  setSongs(songs) {
    if (this.songs && !this.songs.every((song, index) => songs[index] === song)) {
      this.close();
      this.options = [];
      this.visible = [];
      this.playing = -1;
      this.highlight = -1;
      this.centered = -1;
      this.root.removeAttribute("aria-activedescendant");
      this.root.replaceChildren();
    }
    this.songs = songs;
    const first = this.options.length;
    const added = songs.slice(first).map((song, offset) => {
      const index = first + offset;
      const option = document.createElement("div");
      option.className = "song-wheel-option";
      option.id = "walkman-song-" + index;
      option.dataset.wheelSong = index;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.setAttribute("aria-posinset", index + 1);
      option.title = song.title;
      option.textContent = song.title;
      option.hidden = true;
      return option;
    });
    this.root.append(...added);
    this.options.push(...added);
    for (const option of this.options) option.setAttribute("aria-setsize", this.options.length);
    this.paint();
  }

  sync(index, immediate = false) {
    if (this.playing === index && !immediate) return;
    this.options[this.playing]?.setAttribute("aria-selected", "false");
    this.playing = this.options[index] ? index : -1;
    this.options[this.playing]?.setAttribute("aria-selected", "true");
    clearTimeout(this.settleTimer);
    this.moveTo(index, immediate);
  }

  moveTo(value, immediate = false) {
    if (!this.options.length) return;
    this.target = Math.max(0, Math.min(this.options.length - 1, value));
    const highlight = Math.round(this.target);
    if (highlight !== this.highlight) {
      this.options[this.highlight]?.removeAttribute("data-highlighted");
      this.highlight = highlight;
      this.options[highlight].setAttribute("data-highlighted", "");
      this.root.setAttribute("aria-activedescendant", this.options[highlight].id);
    }
    const distance = this.target - this.position;
    if (immediate || this.reducedMotion.matches || Math.abs(distance) < .002) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.position = this.target;
      this.paint();
      return;
    }
    if (Math.abs(distance) > 2.8) this.position = this.target - Math.sign(distance) * 2.8;
    if (this.frame) return;
    let last = performance.now();
    const run = now => {
      const elapsed = Math.min(50, now - last);
      last = now;
      const remaining = this.target - this.position;
      this.position += remaining * (1 - Math.exp(-elapsed / 95));
      const settled = Math.abs(this.target - this.position) < .004;
      if (settled) this.position = this.target;
      this.paint();
      this.frame = settled ? 0 : requestAnimationFrame(run);
    };
    this.frame = requestAnimationFrame(run);
  }

  paint() {
    const center = Math.round(this.position);
    const first = Math.max(0, center - 3);
    const last = Math.min(this.options.length - 1, center + 3);
    if (this.centered !== center) {
      this.options[this.centered]?.removeAttribute("data-centered");
      this.centered = this.options[center] ? center : -1;
      this.options[this.centered]?.setAttribute("data-centered", "");
    }
    for (const index of this.visible) {
      if (index < first || index > last) this.options[index].hidden = true;
    }
    this.visible = [];
    for (let index = first; index <= last; index += 1) {
      const option = this.options[index];
      const offset = index - this.position;
      const distance = Math.abs(offset);
      const y = offset * this.row;
      const style = option.style;
      style.transform = `translateY(calc(${y.toFixed(2)}px - 50%))`;
      style.opacity = String(Math.max(.06, 1 - distance * .51));
      if (option.hidden) option.hidden = false;
      this.visible.push(index);
    }
  }

  scroll(event) {
    if (event.ctrlKey || !event.deltaY || this.options.length < 2) return;
    event.preventDefault();
    const delta = event.deltaMode === 1 ? event.deltaY * 24 : event.deltaY;
    this.moveTo(this.target + Math.max(-1, Math.min(1, delta / this.row)));
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.moveTo(Math.round(this.target)), 140);
  }

  choose(index) {
    clearTimeout(this.settleTimer);
    this.moveTo(index);
    if (this.options[this.target]) this.chooseTrack(this.target);
  }

  release(event) {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.id) return;
    this.clearDrag();
    if (!drag.moved) return;
    this.dragReleased = performance.now();
    this.moveTo(Math.round(event.type === "pointerup" ? this.target : drag.start));
  }

  clearDrag() {
    const drag = this.drag;
    this.drag = null;
    if (drag && this.root.hasPointerCapture(drag.id)) this.root.releasePointerCapture(drag.id);
  }

  close() {
    clearTimeout(this.settleTimer);
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.clearDrag();
    this.dragReleased = -Infinity;
  }
}


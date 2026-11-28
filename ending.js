"use strict";

const echoEndingBraille = ["⠠⠠⠺⠑⠇⠉⠕⠍⠑", "⠠⠠⠃⠁⠉⠅"];
const echoGlyphSymbols = "#/+=?%0123456789";

class EchoEndingWater {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.frame = 0;
    this.last = 0;
  }

  clear() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.present?.fill(0);
    this.previous?.fill(0);
    this.context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  stroke(fromX, fromY, toX, toY) {
    const bounds = this.canvas.getBoundingClientRect();
    if (!this.context || !bounds.width || !bounds.height || Math.hypot(toX - fromX, toY - fromY) < 1) return;
    const scale = Math.min(1 / 4.6, 300 / Math.max(bounds.width, bounds.height));
    const width = Math.max(8, Math.round(bounds.width * scale));
    const height = Math.max(8, Math.round(bounds.height * scale));
    if (this.canvas.width !== width || this.canvas.height !== height || !this.present) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.present = new Float32Array(width * height);
      this.previous = new Float32Array(width * height);
      this.image = this.context.createImageData(width, height);
      for (let i = 0; i < this.image.data.length; i += 4) {
        this.image.data.set([166, 219, 231], i);
      }
    }

    const x0 = (fromX - bounds.left) * width / bounds.width;
    const y0 = (fromY - bounds.top) * height / bounds.height;
    const x1 = (toX - bounds.left) * width / bounds.width;
    const y1 = (toY - bounds.top) * height / bounds.height;
    const dx = x1 - x0, dy = y1 - y0;
    const length = dx * dx + dy * dy;
    const radius = 2.4;
    for (let y = Math.max(1, Math.floor(Math.min(y0, y1) - radius)); y <= Math.min(height - 2, Math.ceil(Math.max(y0, y1) + radius)); y += 1) {
      for (let x = Math.max(1, Math.floor(Math.min(x0, x1) - radius)); x <= Math.min(width - 2, Math.ceil(Math.max(x0, x1) + radius)); x += 1) {
        const progress = EchoWorld.clamp(((x - x0) * dx + (y - y0) * dy) / length, 0, 1);
        const distance = (x - x0 - dx * progress) ** 2 + (y - y0 - dy * progress) ** 2;
        const influence = Math.max(0, 1 - distance / (radius * radius));
        const index = y * width + x;
        this.present[index] = Math.min(0.72, this.present[index] + 0.40 * influence * influence);
      }
    }
    this.last = performance.now();
    if (!this.frame) this.frame = requestAnimationFrame((time) => this.draw(time));
  }

  draw(time) {
    const still = time - this.last;
    if (still > 1180) {
      this.clear();
      return;
    }
    const fade = Math.min(1, (1180 - still) / 260);
    const {width, height} = this.canvas;
    const {present, previous} = this;
    const pixels = this.image.data;
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const i = y * width + x;
        const center = present[i];
        const neighbors = present[i - 1] + present[i + 1] + present[i - width] + present[i + width];
        previous[i] = 0.972 * (2 * center - previous[i] + 0.28 * (neighbors - 4 * center));
        const slope = Math.hypot(present[i + 1] - present[i - 1], present[i + width] - present[i - width]);
        pixels[i * 4 + 3] = fade * Math.min(128, 178 * Math.max(0, slope - 0.021));
      }
    }
    this.present = previous;
    this.previous = present;
    this.context.putImageData(this.image, 0, 0);
    this.frame = requestAnimationFrame((now) => this.draw(now));
  }
}

class EchoEnding {
  constructor(continueToResults) {
    this.stage = document.getElementById("ending");
    this.braille = document.getElementById("ending-braille");
    this.ink = document.getElementById("ending-ink");
    this.letters = this.ink.firstElementChild;
    this.glyphs = [];
    const glyphNodes = [...this.letters.textContent].map((character) => {
      if (character === " ") return document.createTextNode(character);
      const node = document.createElement("span");
      node.className = "ending-glyph";
      node.textContent = character;
      this.glyphs.push({node, character, at: Infinity, scrambleAt: Infinity});
      return node;
    });
    this.letters.replaceChildren(...glyphNodes);
    this.water = new EchoEndingWater(document.getElementById("ending-water"));
    this.stage.querySelector(".ending-card").addEventListener("transitionend", (event) => {
      if (event.propertyName === "opacity") this.completeFade();
    });

    for (const word of echoEndingBraille) {
      const group = document.createElement("span");
      group.className = "braille-word";
      for (const symbol of word) {
        const cell = document.createElement("span");
        cell.className = "braille-cell";
        const bits = symbol.codePointAt(0) - 0x2800;
        for (const dot of [1, 4, 2, 5, 3, 6]) {
          const marker = document.createElement("span");
          marker.className = "braille-dot";
          if (bits & (1 << (dot - 1))) marker.classList.add("is-raised");
          cell.append(marker);
        }
        group.append(cell);
      }
      this.braille.append(group);
    }

    this.touch = document.createElement("span");
    this.touch.className = "ending-touch";
    this.touch.setAttribute("aria-hidden", "true");
    this.braille.append(this.touch);
    this.braille.addEventListener("pointermove", (event) => this.slide(event));
    this.braille.addEventListener("pointerleave", (event) => this.leave(event));
    this.braille.addEventListener("pointercancel", () => this.clearTouch());
    this.stage.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.repeat) {
        event.preventDefault();
        continueToResults();
      } else {
        this.readWithKeys(event);
      }
    });
    this.stage.addEventListener("pointerdown", ({clientX, clientY}) => {
      this.press = {x: clientX, y: clientY, dragged: false};
    });
    this.stage.addEventListener("pointermove", ({clientX, clientY, buttons}) => {
      if (this.press && buttons && Math.hypot(clientX - this.press.x, clientY - this.press.y) > 8) {
        this.press.dragged = true;
      }
    });
    this.stage.addEventListener("pointercancel", () => { this.press = null; });
    this.stage.addEventListener("click", (event) => {
      const dragged = this.press?.dragged;
      this.press = null;
      if (event.button === 0 && !dragged) continueToResults();
    });
    this.close();
  }

  open(seconds) {
    const duration = seconds * 1000;
    this.stage.style.setProperty("--ending-fade", duration + "ms");
    this.stage.hidden = false;
    // Apply the transparent state before starting the transition.
    this.stage.getBoundingClientRect();
    this.stage.classList.add("is-open");
    this.stage.focus({preventScroll: true});
    this.readableAt = performance.now() + duration * 0.42;
    this.fading = true;
    this.fadeTimer = setTimeout(() => this.completeFade(), duration + 200);
  }

  completeFade() {
    clearTimeout(this.fadeTimer);
    this.fading = false;
  }

  close() {
    clearTimeout(this.fadeTimer);
    cancelAnimationFrame(this.glyphFrame);
    this.glyphFrame = 0;
    for (const glyph of this.glyphs) {
      glyph.at = Infinity;
      glyph.scrambleAt = Infinity;
      glyph.node.dataset.glyph = "";
      glyph.node.classList.remove("is-decoding");
    }
    this.stage.hidden = true;
    this.stage.classList.remove("is-open");
    this.ink.style.removeProperty("--ending-mask");
    this.ink.setAttribute("aria-hidden", "true");
    this.water.clear();
    this.strokes = [];
    this.clearTouch();
    this.keyPosition = null;
    this.press = null;
    this.read = false;
    this.fading = false;
    this.readableAt = Infinity;
  }

  slide(event) {
    if (!event.isPrimary || performance.now() < this.readableAt) return;
    const bounds = this.braille.getBoundingClientRect();
    const {clientX: x, clientY: y} = event;
    if (y < bounds.top || y > bounds.bottom || x < bounds.left || x > bounds.right) return;
    let pointer = this.pointer;
    if (pointer?.id !== event.pointerId || pointer.leaving || pointer.bounds.width !== bounds.width ||
        pointer.bounds.left !== bounds.left || pointer.bounds.top !== bounds.top) {
      const dots = Array.from(this.braille.querySelectorAll(".is-raised"), (dot) => {
        const rect = dot.getBoundingClientRect();
        return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, radius: rect.width * 0.87 + 2};
      });
      pointer = {id: event.pointerId, x, y, targetX: x, targetY: y, bounds, dots, at: performance.now(), leaving: false};
      this.pointer = pointer;
      const position = (x - bounds.left) / bounds.width;
      this.brush(position, position, bounds);
    }
    pointer.targetX = x;
    pointer.targetY = y;
    this.braille.classList.add("is-touching");
    this.queueTouch();
  }

  leave(event) {
    const pointer = this.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    const {targetX, targetY, bounds} = pointer;
    const dx = event.clientX - targetX, dy = event.clientY - targetY;
    const limitX = dx ? ((dx > 0 ? bounds.right : bounds.left) - targetX) / dx : 1;
    const limitY = dy ? ((dy > 0 ? bounds.bottom : bounds.top) - targetY) / dy : 1;
    const progress = Math.min(1, limitX, limitY);
    pointer.targetX += dx * progress;
    pointer.targetY += dy * progress;
    pointer.leaving = true;
    this.braille.classList.remove("is-touching");
    this.queueTouch();
  }

  queueTouch() {
    if (!this.touchFrame) this.touchFrame = requestAnimationFrame((time) => this.moveTouch(time));
  }

  moveTouch(time) {
    this.touchFrame = 0;
    const pointer = this.pointer;
    if (!pointer) return;
    const {x, y, targetX, targetY, bounds, dots} = pointer;
    let pressure = 0;
    for (const dot of dots) {
      const distance = Math.hypot(dot.x - x, dot.y - y);
      pressure = Math.max(pressure, 1 - distance / dot.radius);
    }
    const step = EchoWorld.clamp(time - pointer.at, 4, 40);
    const remaining = Math.hypot(targetX - x, targetY - y);
    const travel = remaining <= 0.8 ? 1 : 1 - Math.exp(-step / (28 + 56 * pressure));
    pointer.x += (targetX - x) * travel;
    pointer.y += (targetY - y) * travel;
    pointer.at = time;
    this.touch.style.transform = `translate(${pointer.x - bounds.left}px, ${pointer.y - bounds.top}px) translate(-50%, -50%) scale(${1 - pressure * 0.22})`;
    this.touch.style.opacity = String((pointer.leaving ? 0.48 : 1) * (0.50 + pressure * 0.36));
    if (remaining > 0) {
      this.water.stroke(x, y, pointer.x, pointer.y);
      this.brush((x - bounds.left) / bounds.width, (pointer.x - bounds.left) / bounds.width, bounds);
    }
    if (travel < 1) this.queueTouch();
    else if (pointer.leaving) this.clearTouch();
  }

  clearTouch() {
    cancelAnimationFrame(this.touchFrame);
    this.touchFrame = 0;
    this.pointer = null;
    this.touch.style.opacity = "0";
    this.braille.classList.remove("is-touching");
  }

  readWithKeys(event) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    if (this.read || performance.now() < this.readableAt) return;
    const step = (event.key === "ArrowRight" ? 1 : -1) / 15;
    const from = this.keyPosition ?? (step > 0 ? 0 : 1);
    this.keyPosition = EchoWorld.clamp(from + step, 0, 1);
    this.clearTouch();
    const bounds = this.braille.getBoundingClientRect();
    const height = bounds.top + bounds.height * 0.5;
    this.water.stroke(bounds.left + from * bounds.width, height, bounds.left + this.keyPosition * bounds.width, height);
    this.brush(from, this.keyPosition, bounds);
  }

  brush(from, to, bounds) {
    if (this.read) return;
    const radius = 0.045;
    this.strokes.push([Math.max(0, Math.min(from, to) - radius), Math.min(1, Math.max(from, to) + radius)]);
    this.strokes.sort(([a], [b]) => a - b);
    const merged = [];
    for (const stroke of this.strokes) {
      const last = merged[merged.length - 1];
      if (last && stroke[0] <= last[1]) last[1] = Math.max(last[1], stroke[1]);
      else merged.push(stroke);
    }
    this.strokes = merged;

    const text = this.letters.getBoundingClientRect();
    const left = (text.left - bounds.left) / bounds.width;
    const right = (text.right - bounds.left) / bounds.width;
    if (merged.some(([a, b]) => a <= left && b >= right)) {
      this.read = true;
      this.ink.style.setProperty("--ending-mask", "none");
    } else {
      const stops = merged.flatMap(([a, b]) => [
        `transparent ${a * 100}%`, `#000 ${a * 100}%`, `#000 ${b * 100}%`, `transparent ${b * 100}%`,
      ]);
      this.ink.style.setProperty("--ending-mask", "linear-gradient(90deg, " + stops.join(", ") + ")");
    }
    const time = performance.now();
    let started = false;
    for (const glyph of this.glyphs) {
      if (Number.isFinite(glyph.at)) continue;
      const rect = glyph.node.getBoundingClientRect();
      const center = (rect.left + rect.width * 0.5 - bounds.left) / bounds.width;
      if (this.read || merged.some(([a, b]) => center >= a && center <= b)) {
        glyph.at = time;
        glyph.node.dataset.glyph = "_";
        glyph.node.classList.add("is-decoding");
        started = true;
      }
    }
    if (started && !this.glyphFrame) this.glyphFrame = requestAnimationFrame((now) => this.decode(now));
    else if (this.read && !this.glyphFrame) this.ink.removeAttribute("aria-hidden");
  }

  decode(now) {
    this.glyphFrame = 0;
    let running = false;
    this.glyphs.forEach((glyph, index) => {
      const {node, character, at} = glyph;
      if (!Number.isFinite(at) || node.dataset.glyph === character) return;
      if (now - at < 104) {
        running = true;
        return;
      }
      if (!Number.isFinite(glyph.scrambleAt)) glyph.scrambleAt = now;
      const age = now - glyph.scrambleAt;
      if (age < 210) {
        running = true;
        const symbol = echoGlyphSymbols[(index * 5 + Math.floor(age / 36)) % echoGlyphSymbols.length];
        if (node.dataset.glyph !== symbol) node.dataset.glyph = symbol;
      } else {
        node.dataset.glyph = character;
        node.classList.remove("is-decoding");
      }
    });
    if (running) this.glyphFrame = requestAnimationFrame((time) => this.decode(time));
    else if (this.read) this.ink.removeAttribute("aria-hidden");
  }
}

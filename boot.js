"use strict";

const nextStartupFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

function loadGameScript(file, ordered = false) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.async = !ordered;
    script.src = file;
    script.onload = resolve;
    script.onerror = () => reject(new Error("无法加载 " + file));
    document.head.append(script);
  });
}

async function startEcho() {
  const advice = document.getElementById("first-entry");
  advice.focus({preventScroll: true});
  await nextStartupFrame();
  await nextStartupFrame();
  performance.mark("echo-advice-visible");
  const minAdvisoryTime = new Promise((resolve) => setTimeout(resolve, 4800));

  try {
    const normals = loadGameScript("meeting-normals.js").then(() =>
      Promise.all((globalThis.ECHO_MEETING_NORMALS.vertexChunks ?? []).map((file) => loadGameScript(file))));
    const assets = ["assets", "audio-bank", "meeting-map", "menu-equipment", "footprint-mask",
      "patrol-character", "character-motion-data", "menu-music-tracks"];
    await Promise.all([normals, ...assets.map((name) => loadGameScript(name + ".js"))]);
    const engine = [
      "world", "media-audio", "acoustics", "water", "hit-stains", "character-motion", "surface-normals", "hard-surface",
      "renderer", "weapons", "casings", "hearing", "cover", "ending", "menu-music", "menu-scene", "menu-effects", "menu", "progress", "tutorial", "game",
    ];
    await Promise.all(engine.map((name) => loadGameScript(name + ".js", true)));
    const game = await initializeEchoGame();
    performance.mark("echo-resources-ready");
    await minAdvisoryTime;
    advice.setAttribute("aria-busy", "false");
    advice.classList.add("is-leaving");
    await new Promise((resolve) => setTimeout(resolve, 580));
    advice.hidden = true;
    game.ui.openHome();
  } catch (error) {
    console.error(error);
    advice.setAttribute("aria-busy", "false");
    document.getElementById("launch-error").textContent = error.message.includes("WebGL") ? error.message :
      "游戏资源载入失败，请重新加载。";
    document.getElementById("launch-failure").hidden = false;
    document.getElementById("launch-retry").addEventListener("click", () => location.reload());
  }
}

startEcho();

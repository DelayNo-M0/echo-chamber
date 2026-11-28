"use strict";

const echoAchievementBadges = [
  {id: "clear", title: "通关", requirement: "完成一局"},
  {id: "untouched", title: "无伤", requirement: "未受击并通关"},
  {id: "speed", title: "速通", requirement: "30 秒内通关"},
  {id: "precision", title: "弹无虚发", requirement: "爆头击倒全部敌人"},
  {id: "peace", title: "和平使者", requirement: "未击倒敌人并通关"},
  {id: "melee", title: "跑刀", requirement: "仅以近战击倒敌人并通关"},
  {id: "walkman", title: "心情愉悦", requirement: "全程开启随身听并通关"},
  {id: "hard", title: "无人能敌", requirement: "在困难难度下通关"},
];
const echoDifficultyNames = {easy: "简单", standard: "标准", hard: "困难"};
const echoProgressKey = "echo-fps-progress-v1";
const echoBestRunCount = 10;
const echoFailureHintThreshold = 6;

class EchoProgress {
  constructor() {
    this.saved = this.read() ?? {unlocked: [], runs: [], tutorialCompleted: false, failureStreak: 0, failureHintShown: false};
    this.panel = document.getElementById("debrief");
    this.badges = document.getElementById("debrief-badges");
    this.ranks = document.getElementById("debrief-ranks");
    this.catalog = document.getElementById("achievement-list");
    this.catalogCount = document.getElementById("achievements-count");
  }

  read() {
    if (this.storageUnavailable) return null;
    try {
      const data = JSON.parse(localStorage.getItem(echoProgressKey));
      if (!data) return null;
      const runs = Array.isArray(data.runs) ? data.runs.filter((run) => run &&
        Number.isSafeInteger(run.milliseconds) && run.milliseconds >= 0 && Object.hasOwn(echoDifficultyNames, run.difficulty)) : [];
      const unlocked = new Set(Array.isArray(data.unlocked) ?
        data.unlocked.filter((id) => echoAchievementBadges.some((badge) => badge.id === id)) : []);
      if (runs.some(({difficulty}) => difficulty === "hard")) unlocked.add("hard");
      const failureStreak = Number.isSafeInteger(data.failureStreak) && data.failureStreak > 0 ? data.failureStreak : 0;
      return {
        tutorialCompleted: data.tutorialCompleted === true,
        unlocked: [...unlocked],
        runs,
        failureStreak,
        failureHintShown: data.failureHintShown === true && failureStreak >= echoFailureHintThreshold,
      };
    } catch {
      return null;
    }
  }

  get tutorialCompleted() {
    return (this.read() ?? this.saved).tutorialCompleted === true;
  }

  completeTutorial() {
    const saved = this.read() ?? this.saved;
    if (!saved.tutorialCompleted) this.save({...saved, tutorialCompleted: true});
  }

  save(data) {
    this.saved = data;
    try {
      localStorage.setItem(echoProgressKey, JSON.stringify(data));
      this.storageUnavailable = false;
    } catch {
      this.storageUnavailable = true;
    }
  }

  recordFailure() {
    const saved = this.read() ?? this.saved;
    const failureStreak = saved.failureStreak + 1;
    const showHint = failureStreak >= echoFailureHintThreshold && !saved.failureHintShown;
    this.save({...saved, failureStreak, failureHintShown: saved.failureHintShown || showHint});
    return showHint;
  }

  recordWin({time, playStart, hitsTaken, patrols, difficultyId, walkmanEligible = false}) {
    const elapsed = Math.max(0, time - playStart);
    const defeated = patrols.filter((patrol) => !patrol.alive);
    const allBy = (method) => defeated.length > 0 && defeated.every((patrol) => patrol.defeatMethod === method);
    const earned = {
      clear: true, untouched: hitsTaken === 0, speed: elapsed <= 30,
      precision: defeated.length === patrols.length && allBy("headshot"),
      peace: defeated.length === 0, melee: allBy("melee"), walkman: walkmanEligible,
      hard: difficultyId === "hard",
    };

    const saved = this.read() ?? this.saved;
    const newBadges = echoAchievementBadges.filter(({id}) => earned[id] && !saved.unlocked.includes(id));
    const run = {milliseconds: Math.round(elapsed * 1000), difficulty: difficultyId};
    const runs = [...saved.runs, run].sort((a, b) => a.milliseconds - b.milliseconds).slice(0, echoBestRunCount);
    this.save({...saved, unlocked: saved.unlocked.concat(newBadges.map(({id}) => id)), runs, failureStreak: 0, failureHintShown: false});
    return {newBadges, runs, run};
  }

  badgeItem({id, title, requirement}) {
    const item = document.createElement("li");
    const icon = document.createElement("img");
    icon.src = "assets/achievements/" + id + ".webp";
    icon.alt = "";
    icon.width = icon.height = 72;
    const label = document.createElement("strong");
    const detail = document.createElement("small");
    label.textContent = title;
    detail.textContent = requirement;
    item.append(icon, label, detail);
    return item;
  }

  showCatalog() {
    const {unlocked} = this.read() ?? this.saved;
    const earned = new Set(unlocked);
    this.catalogCount.textContent = "已解锁 " + earned.size + " / " + echoAchievementBadges.length;
    const items = echoAchievementBadges.map((badge) => {
      const item = this.badgeItem(badge);
      const isUnlocked = earned.has(badge.id);
      item.dataset.unlocked = String(isUnlocked);
      item.dataset.achievement = badge.id;
      const status = document.createElement("span");
      status.className = "achievement-status";
      status.textContent = isUnlocked ? "已解锁" : "未解锁";
      item.append(status);
      return item;
    });
    this.catalog.replaceChildren(...items);
  }

  show(result) {
    this.panel.hidden = !result;
    if (!result) return;
    this.badges.replaceChildren();
    for (const badge of result.newBadges) this.badges.append(this.badgeItem(badge));
    if (!result.newBadges.length) {
      const empty = document.createElement("li");
      empty.className = "debrief-empty";
      empty.textContent = "本轮没有新解锁的成就";
      this.badges.append(empty);
    }
    this.ranks.replaceChildren();
    result.runs.forEach((run, index) => {
      const row = this.ranks.insertRow();
      if (run === result.run) {
        row.className = "current-run";
        row.title = "本轮成绩";
      }
      row.insertCell().textContent = String(index + 1).padStart(2, "0");
      row.insertCell().textContent = (run.milliseconds / 1000).toFixed(3) + " 秒";
      row.insertCell().textContent = echoDifficultyNames[run.difficulty];
    });
  }
}

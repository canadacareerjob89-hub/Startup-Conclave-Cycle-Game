import { loadConfig, saveConfig } from "./config.js";
import { createSource } from "./data.js";
import { Lane, Confetti, THEMES } from "./scene.js";
import { RiderRenderer } from "./rider3d.js";

const cfg = loadConfig();

// Embed mode (?embed=1): the race runs inside the Cycling Power Challenge TV screen.
// No start/settings UI; progress and results are posted to the parent page.
const EMBED = new URLSearchParams(location.search).get("embed") === "1";
const SOLO = Number(new URLSearchParams(location.search).get("solo")) || 0;   // 1 or 2 when only one bike has a registered rider
if (EMBED) document.body.classList.add("embed");
if (cfg.source === "keys") document.body.classList.add("keys");
const tell = (type, extra = {}) => { if (EMBED && window.parent !== window) window.parent.postMessage({ cpc: "sprint", type, ...extra }, location.origin); };
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ------------------------------------------------------------------ state
const NAMES = [cfg.r1, cfg.r2];
const race = { phase: "idle", t0: 0, elapsed: 0, finalShown: false, countTimer: null };

const riders = [0, 1].map((i) => ({
  i,
  target: { power: 0, cadence: 0, speed: 0 },
  disp: { power: 0, cadence: 0, speed: 0 },
  lastSeen: 0,
  lost: false,
  energy: 0,   // joules accumulated during the race
  dist: 0,     // metres during the race
  peak: 0, sumP: 0, samples: 0,
  history: new Array(90).fill(0),
}));

const lanes = [new Lane(0), new Lane(1)];
const confetti = new Confetti();

// ------------------------------------------------------------------ data source
let sourceStatus = "demo";
const source = createSource(cfg, {
  onSample(i, s) {
    const r = riders[i];
    r.target = s;
    r.lastSeen = performance.now();
  },
  onControl(action) {
    if (EMBED) return;                       // the lobby decides when a race starts
    if (action === "start") startRace();
    else if (action === "reset") resetRace();
  },
  onStatus(st) { sourceStatus = st; renderSourcePill(); },
});
if (source.raceClock) {
  source.raceClock = () => (race.phase === "racing" ? race.elapsed : 0);
  source.active = () => race.phase === "racing";
}
source.start();

function renderSourcePill() {
  const pill = $("#source-pill");
  pill.classList.toggle("live", sourceStatus === "live");
  pill.classList.toggle("down", sourceStatus === "down");
  const label = { linked: "CONNECTED TO PROGRAM · NO BIKE DATA", keys: "TEST MODE · KEYBOARD RIDERS", demo: "DEMO DATA", waiting: "DEMO · WAITING FOR SENSORS", live: "LIVE · SENSORS CONNECTED", connecting: "CONNECTING…", down: "SENSOR LINK DOWN – RETRYING" }[sourceStatus];
  $("span", pill).textContent = label || sourceStatus;
}

// ------------------------------------------------------------------ canvas
const canvas = $("#scene");
const ctx = canvas.getContext("2d");
let riders3d = null;
try { riders3d = new RiderRenderer($("#stage"), $("#hud"), THEMES); }
catch (e) { console.error("3D riders unavailable (WebGL disabled?)", e); }
// ------------------------------------------------------------------ automatic quality
// The display measures its own frame rate while it runs and lowers resolution and effects until it is smooth, so it
// copes with weak graphics cards. The level is remembered for the next race. Force one with ?quality=0..3 (0 = best).
const QKEY = "neon-sprint-quality";
const QSCALE = [1, 0.85, 0.7, 0.5];            // render resolution multiplier per level
let qLevel = 0;
try {
  const forced = new URLSearchParams(location.search).get("quality");
  qLevel = forced !== null && forced !== "auto" ? Math.max(0, Math.min(3, Number(forced) || 0)) : Math.max(0, Math.min(3, Number(localStorage.getItem(QKEY)) || 0));
} catch { /* storage unavailable */ }
const qAuto = new URLSearchParams(location.search).get("quality") === null || new URLSearchParams(location.search).get("quality") === "auto";
{ // glow effects (canvas shadowBlur) are expensive: switch them off from level 2
  const d = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "shadowBlur");
  Object.defineProperty(CanvasRenderingContext2D.prototype, "shadowBlur", { configurable: true, get() { return d.get.call(this); }, set(v) { d.set.call(this, qLevel >= 2 ? 0 : v); } });
}

let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 1.5) * QSCALE[qLevel];
  W = canvas.clientWidth; H = canvas.clientHeight;
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  riders3d?.resize(W / 2, H, DPR);
  for (const c of $$(".meter-wave")) { c.width = c.clientWidth * DPR; c.height = c.clientHeight * DPR; }
}
window.addEventListener("resize", resize);
resize();
riders3d?.setQuality(qLevel);
const qWin = { n: 0, t: 0, skip: 2, drops: 0 };
function watchFrameRate(rawDt) {
  if (!qAuto || qLevel >= 3 || document.visibilityState !== "visible") return;
  qWin.n++; qWin.t += rawDt;
  if (qWin.t < 1.2) return;
  const fps = qWin.n / qWin.t; qWin.n = 0; qWin.t = 0;
  if (qWin.skip > 0) { qWin.skip--; return; }               // ignore the first windows (shaders compiling, page loading)
  if (fps < 42) {
    qLevel++; qWin.skip = 1;
    try { localStorage.setItem(QKEY, String(qLevel)); } catch { /* ignore */ }
    console.info(`[quality] ${fps.toFixed(0)} fps: lowering to level ${qLevel}`);
    resize(); riders3d?.setQuality(qLevel);
  }
}

// ------------------------------------------------------------------ audio (tiny synth beeps, no assets)
let audio;
function beep(freq, dur = 0.15, type = "square", vol = 0.08) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + dur);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + dur);
  } catch { /* audio not available */ }
}

// ------------------------------------------------------------------ race flow
function show(id, on) { $(id).classList.toggle("show", on); }

function resetRace() {
  clearTimeout(race.countTimer);
  race.phase = "idle"; race.elapsed = 0; race.finalShown = false;
  for (const r of riders) { r.energy = 0; r.dist = 0; r.peak = 0; r.sumP = 0; r.samples = 0; }
  show("#overlay-win", false); show("#overlay-count", false); show("#overlay-final", false);
  show("#overlay-idle", true);
}

function startRace() {
  if (race.phase === "countdown" || race.phase === "racing") return;
  resetRace();
  show("#overlay-idle", false);
  race.phase = "countdown";
  show("#overlay-count", true);
  const seq = ["3", "2", "1", "GO!"];
  let k = 0;
  const step = () => {
    const el = $("#count-num");
    el.textContent = seq[k];
    tell("count", { n: seq[k] });
    el.classList.remove("pop"); void el.offsetWidth; el.classList.add("pop");
    beep(k < 3 ? 440 : 880, k < 3 ? 0.18 : 0.45);
    if (k === 3) {
      race.phase = "racing"; race.t0 = performance.now(); race.elapsed = 0;
      tell("go", { duration: cfg.duration });
      race.countTimer = setTimeout(() => show("#overlay-count", false), 700);
      return;
    }
    k++;
    race.countTimer = setTimeout(step, 1000);
  };
  step();
}

function finishRace() {
  race.phase = "finished";
  race.elapsed = cfg.duration;
  beep(660, 0.2); setTimeout(() => beep(880, 0.2), 180); setTimeout(() => beep(1320, 0.6), 360);
  const [a, b] = riders;
  const tie = !SOLO && Math.abs(a.energy - b.energy) < 1;
  const w = SOLO ? SOLO - 1 : a.energy >= b.energy ? 0 : 1;
  const name = $("#win-name");
  name.classList.toggle("tie", tie);
  name.className = tie ? "tie" : `r${w + 1}`;
  name.textContent = tie ? "DEAD HEAT!" : SOLO ? `${NAMES[w]} FINISHED` : `${NAMES[w]} WINS`;
  $(".win-kicker").textContent = SOLO ? "RESULT" : "WINNER";
  for (const r of riders) {
    const box = $(`.ws.r${r.i + 1}`);
    $(".n", box).textContent = NAMES[r.i];
    $(".e", box).textContent = (r.energy / 1000).toFixed(2);
    $(".avg", box).textContent = Math.round(r.energy / cfg.duration);
    $(".max", box).textContent = Math.round(r.peak);
    $(".dist", box).textContent = Math.round(r.dist);
    box.classList.toggle("winner", !tie && r.i === w);
  }
  show("#overlay-win", true);
  tell("finish", {
    duration: cfg.duration, tie, winner: tie || SOLO ? -1 : w,
    riders: riders.map((r) => ({ energy: r.energy / 1000, avg: r.energy / cfg.duration, peak: r.peak, dist: r.dist })),
  });
  confetti.burst(W, H, tie ? ["#fff", "#ffe95a"] : [THEMES[w].main, THEMES[w].soft, "#ffffff", "#ffe95a"]);
}

// ------------------------------------------------------------------ HUD
const ui = riders.map((r) => {
  const panel = $(`.rider-panel[data-rider="${r.i}"]`);
  const meter = $(`.meter[data-rider="${r.i}"]`);
  return {
    panel, meter,
    name: $(".name", panel), speed: $(".speed", panel), power: $(".power", panel), energy: $(".energy", panel),
    fill: $(".meter-fill", meter), wave: $(".meter-wave", meter), cadence: $(".cadence", meter),
    gap: $(`.gap[data-rider="${r.i}"] span`),
    barFill: $(`.race-bar.r${r.i + 1} .fill`), barMark: $(`.race-bar.r${r.i + 1} .marker`),
  };
});
ui.forEach((u, i) => (u.name.textContent = NAMES[i]));
$("#heat-label").textContent = `${cfg.duration} SECOND ENERGY SPRINT`;
$("#overlay-idle .sub").textContent = `${cfg.duration} SECONDS · HIGHEST ENERGY WINS`;

const fmtTime = (s) => {
  s = Math.max(0, s);
  const m = Math.floor(s / 60), sec = Math.floor(s % 60), cs = Math.floor((s * 100) % 100);
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
};

let hudAcc = 0;
function updateHUD(dt) {
  const remaining = race.phase === "racing" ? cfg.duration - race.elapsed : race.phase === "finished" ? 0 : cfg.duration;
  const timer = $("#timer");
  timer.textContent = fmtTime(remaining);
  timer.classList.toggle("warn", race.phase === "racing" && remaining <= 10);

  // number text is throttled a little so it stays readable
  hudAcc += dt;
  const textTick = hudAcc > 0.08; if (textTick) hudAcc = 0;

  const goal = Math.max(cfg.pmax * 0.45 * cfg.duration, ...riders.map((r) => r.energy * 1.08));
  const racingish = race.phase === "racing" || race.phase === "finished";

  riders.forEach((r, i) => {
    const u = ui[i], o = riders[1 - i];
    if (textTick) {
      u.speed.textContent = r.disp.speed.toFixed(1);
      u.power.textContent = Math.round(r.disp.power);
      u.energy.textContent = (r.energy / 1000).toFixed(2);
      u.cadence.textContent = Math.round(r.disp.cadence);
      const gap = (r.energy - o.energy) / 1000;
      u.gap.textContent = `${gap >= 0 ? "+" : "−"}${Math.abs(gap).toFixed(2)} kJ`;
    }
    const pct = clamp(r.disp.power / cfg.pmax, 0, 1) * 100;
    u.fill.style.height = `${pct}%`;
    u.meter.classList.toggle("hot", pct > 80);
    u.panel.classList.toggle("lost", r.lost);
    u.panel.classList.toggle("leading", racingish && r.energy > o.energy + 50);

    const ep = clamp(r.energy / goal, 0, 1) * 100;
    u.barFill.style.width = `${ep}%`;
    u.barMark.style.left = `calc(${ep}% - .15rem)`;
    if (qLevel < 3) drawWave(u.wave, r, THEMES[i]);
  });
}

function drawWave(c, r, th) {
  const g = c.getContext("2d");
  const w = c.width, h = c.height;
  g.clearRect(0, 0, w, h);
  g.lineWidth = Math.max(1.5, w * 0.03);
  g.strokeStyle = "#ffffff";
  g.shadowColor = th.main; g.shadowBlur = 8;
  g.beginPath();
  const n = r.history.length;
  let lo = Infinity, hi = -Infinity;
  for (const v of r.history) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const mid = (lo + hi) / 2, span = Math.max(hi - lo, cfg.pmax * 0.15);
  for (let k = 0; k < n; k++) {
    const y = h - (k / (n - 1)) * h;          // newest sample at the bottom, scrolling up
    const p = r.history[n - 1 - k];
    const x = w / 2 + ((p - mid) / span) * w * 0.7 + Math.sin(k * 1.7) * w * 0.03;
    k ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.stroke();
}

// ------------------------------------------------------------------ main loop
let last = performance.now();
let histAcc = 0;
function frame(now) {
  // dt is capped to keep animation stable; scoring uses real race time (idt) so energy and
  // distance stay correct even if the display PC drops frames
  const rawDt = (now - last) / 1000;
  const dt = Math.min(0.05, rawDt); last = now;
  watchFrameRate(rawDt);
  let idt = 0;

  if (race.phase === "racing") {
    const prev = race.elapsed;
    race.elapsed = (now - race.t0) / 1000;
    idt = Math.max(0, Math.min(race.elapsed, cfg.duration) - prev);
    if (!race.finalShown && cfg.duration - race.elapsed <= 10 && cfg.duration > 15) {
      race.finalShown = true;
      show("#overlay-final", true);
      const el = $("#overlay-final .final-text"); el.style.animation = "none"; void el.offsetWidth; el.style.animation = "";
      setTimeout(() => show("#overlay-final", false), 1800);
    }
    if (race.elapsed >= 10 && cfg.duration - race.elapsed <= 3 && cfg.duration - race.elapsed > 0) {
      const sec = Math.ceil(cfg.duration - race.elapsed);
      if (sec !== race.lastBeep) { race.lastBeep = sec; beep(520, 0.1); }
    }
    if (race.elapsed >= cfg.duration) finishRace();
  }

  if (race.phase === "racing" && now - (race.lastTell || 0) > 200) {     // live numbers for the lobby leaderboard
    race.lastTell = now;
    tell("live", { t: race.elapsed, riders: riders.map((r) => ({ power: r.disp.power, speed: r.disp.speed, energy: r.energy / 1000, lost: r.lost })) });
  }

  histAcc += dt;
  const pushHist = histAcc > 1 / 30; if (pushHist) histAcc = 0;

  for (const r of riders) {
    const stale = sourceStatus !== "demo" && sourceStatus !== "keys" && sourceStatus !== "waiting" && now - r.lastSeen > cfg.staleMs;
    r.lost = stale && sourceStatus !== "connecting";
    if (stale) r.target = { power: 0, cadence: 0, speed: r.target.speed * 0.98 };
    const k = Math.min(1, dt * 6);
    r.disp.power += (r.target.power - r.disp.power) * k;
    r.disp.cadence += (r.target.cadence - r.disp.cadence) * k;
    r.disp.speed += (r.target.speed - r.disp.speed) * Math.min(1, dt * 2.5);
    if (idt > 0) {
      r.energy += r.disp.power * idt;
      r.dist += (r.disp.speed / 3.6) * idt;
      r.peak = Math.max(r.peak, r.disp.power);
      r.sumP += r.disp.power; r.samples++;
    }
    if (pushHist) { r.history.push(r.target.power); r.history.shift(); }
  }

  // visual state for each lane
  const gapJ = riders[0].energy - riders[1].energy;
  const lead0 = clamp(gapJ / 3000, -1, 1);
  const states = riders.map((r, i) => ({
    speed: r.disp.speed,
    cadence: r.disp.cadence,
    intensity: clamp(r.disp.power / cfg.pmax, 0, 1),
    lead: i === 0 ? lead0 : -lead0,
  }));
  lanes.forEach((l, i) => l.update(dt, states[i]));

  // draw
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const half = W / 2;
  const t = now / 1000;
  lanes.forEach((l, i) => {
    const o = 1 - i;
    const ghost = race.phase === "idle" ? null : { gapM: riders[o].dist - riders[i].dist, phase: lanes[o].phase, wheel: lanes[o].wheel };
    const lean = Math.sin(t * 0.6 + i) * 0.012 + Math.sin(t * 0.23 + i * 2) * 0.008; // tiny steering corrections
    const contact = riders3d
      ? riders3d.render(i, { phase: l.phase, lean, intensity: states[i].intensity, stand: l.stand, wheel: l.wheel, lead: states[i].lead, ghost })
      : { x: half / 2, y: H * 0.95, ppm: H * 0.3 };
    l.draw(ctx, i * half, half, H, states[i], t, contact);
  });
  drawDivider(half, H, t);
  confetti.update(dt, H); confetti.draw(ctx);

  updateHUD(dt);
  requestAnimationFrame(frame);
}

function drawDivider(x, h, t) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, THEMES[0].main); g.addColorStop(0.5, "#ffffff"); g.addColorStop(1, THEMES[1].main);
  ctx.save();
  ctx.shadowColor = "#ffffff"; ctx.shadowBlur = 16;
  ctx.fillStyle = g; ctx.fillRect(x - 1.5, 0, 3, h);
  // energy pulse travelling down the divider
  const py = ((t * 0.6) % 1) * h;
  const pg = ctx.createRadialGradient(x, py, 0, x, py, 18);
  pg.addColorStop(0, "rgba(255,255,255,0.8)"); pg.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = pg; ctx.fillRect(x - 18, py - 18, 36, 36);
  ctx.restore();
}

requestAnimationFrame(frame);

// ------------------------------------------------------------------ controls
$("#btn-start").addEventListener("click", startRace);
$("#btn-again").addEventListener("click", startRace);

window.addEventListener("keydown", (e) => {
  if (EMBED) return;
  if (e.target.closest && e.target.closest("#settings")) return;
  if (e.code === "Space") { e.preventDefault(); if (race.phase === "idle" || race.phase === "finished") startRace(); }
  else if (e.key === "r" || e.key === "R") resetRace();
  else if (e.key === "f" || e.key === "F") toggleFullscreen();
  else if (e.key === "s" || e.key === "S") toggleSettings();
});

function toggleFullscreen() {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.();
}

// settings panel
const set = $("#settings");
function toggleSettings(force) {
  const open = force ?? set.classList.contains("hidden");
  set.classList.toggle("hidden", !open);
  if (open) {
    $("#set-r1").value = cfg.r1; $("#set-r2").value = cfg.r2;
    $("#set-dur").value = cfg.duration; $("#set-src").value = cfg.source;
    $("#set-url").value = cfg.url; $("#set-pmax").value = cfg.pmax;
    syncUrlRow();
  }
}
function syncUrlRow() { $("#row-url").style.display = $("#set-src").value === "demo" ? "none" : ""; }
$("#set-src").addEventListener("change", syncUrlRow);
$("#set-close").addEventListener("click", () => toggleSettings(false));
$("#set-save").addEventListener("click", () => {
  saveConfig({
    r1: $("#set-r1").value.trim() || "RIDER 1",
    r2: $("#set-r2").value.trim() || "RIDER 2",
    duration: clamp(Number($("#set-dur").value) || 60, 10, 600),
    source: $("#set-src").value,
    url: $("#set-url").value.trim(),
    pmax: clamp(Number($("#set-pmax").value) || 800, 100, 2000),
  });
  location.href = location.pathname; // reload without query params so saved settings apply
});

if (cfg.autostart || EMBED) setTimeout(startRace, EMBED ? 300 : 800);
tell("ready");

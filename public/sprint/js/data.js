// Data sources. Every source calls:
//   onSample(riderIndex 0|1, { power, cadence, speed })   // W, rpm, km/h
//   onControl("start" | "reset")                          // optional remote control
//   onStatus("demo" | "live" | "connecting" | "down")
//
// Accepted live message shapes (JSON):
//   {"rider":1, "power":250, "cadence":90, "speed":38.2}
//   {"riders":[{"power":250,"cadence":90,"speed":38.2},{"power":230,...}]}
//   {"r1":{...}, "r2":{...}}   or   {"rider1":{...}, "rider2":{...}}
//   {"type":"control", "action":"start"}
// Any of power / cadence / speed may be missing – the others are estimated.

// Flat-road approximation: P ≈ k·v³ (v in m/s). 250 W ≈ 36 km/h, 700 W ≈ 51 km/h.
const K_AERO = 0.25;
export const speedFromPower = (p) => Math.cbrt(Math.max(0, p) / K_AERO) * 3.6;
export const powerFromSpeed = (kmh) => K_AERO * Math.pow(Math.max(0, kmh) / 3.6, 3);

const num = (v) => (v === undefined || v === null || v === "" || isNaN(+v) ? undefined : +v);

export function normalize(raw = {}) {
  let power = num(raw.power ?? raw.watts ?? raw.p);
  let cadence = num(raw.cadence ?? raw.rpm ?? raw.c);
  let speed = num(raw.speed ?? raw.kmh ?? raw.v);
  if (speed === undefined && raw.wheel_rpm !== undefined) {
    // 700c wheel ≈ 2.105 m circumference
    speed = (num(raw.wheel_rpm) || 0) * 2.105 * 60 / 1000;
  }
  if (power === undefined && speed !== undefined) power = powerFromSpeed(speed);
  if (power === undefined && cadence !== undefined) power = Math.max(0, (cadence - 20) * 3.2);
  if (speed === undefined) speed = speedFromPower(power || 0);
  if (cadence === undefined) cadence = power > 5 ? 55 + Math.min(power, 900) * 0.06 : 0;
  return { power: Math.max(0, power || 0), cadence: Math.max(0, cadence), speed: Math.max(0, speed) };
}

function dispatch(msg, h) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "control" || msg.action) { if (msg.action) h.onControl(String(msg.action)); return; }
  if (Array.isArray(msg.riders)) { msg.riders.slice(0, 2).forEach((r, i) => r && h.onSample(i, normalize(r))); return; }
  const a = msg.r1 || msg.rider1, b = msg.r2 || msg.rider2;   // {"rider1":{...},"rider2":{...}} from cycle.py
  if (a || b) {
    if (a) h.onSample(0, normalize(a));
    if (b) h.onSample(1, normalize(b));
    return;
  }
  const id = num(msg.rider ?? msg.id ?? msg.bike);
  if (id === 1 || id === 2) h.onSample(id - 1, normalize(msg));
}

// ---------------------------------------------------------------- demo
class DemoRider {
  constructor(seed, base) {
    this.t = seed * 13.7;
    this.base = base;           // cruising watts
    this.burst = 0;             // remaining seconds of current sprint
    this.burstPower = 0;
    this.p = 0;
  }
  step(dt, raceT) {
    this.t += dt;
    if (this.burst > 0) this.burst -= dt;
    else if (Math.random() < dt * 0.12) { this.burst = 1.5 + Math.random() * 3; this.burstPower = 180 + Math.random() * 380; }
    const fatigue = raceT > 0 ? Math.max(0.72, 1 - raceT / 220) : 1;
    const wave = Math.sin(this.t * 0.7) * 35 + Math.sin(this.t * 2.3) * 18;
    const noise = (Math.random() - 0.5) * 50;
    const target = (this.base + wave + (this.burst > 0 ? this.burstPower : 0)) * fatigue + noise;
    // riders "spin up" from zero when the race starts
    this.p += (Math.max(0, target) - this.p) * Math.min(1, dt * 3);
    const cadence = this.p > 5 ? 62 + this.p * 0.055 + Math.sin(this.t * 1.3) * 4 : 0;
    return { power: this.p, cadence, speed: speedFromPower(this.p) };
  }
}

export class DemoSource {
  constructor(h) { this.h = h; this.timer = null; this.raceClock = () => 0; this.active = () => true; }
  start() {
    this.riders = [new DemoRider(1, 240 + Math.random() * 40), new DemoRider(2, 240 + Math.random() * 40)];
    this.h.onStatus("demo");
    let last = performance.now();
    this.timer = setInterval(() => {
      const now = performance.now(), dt = (now - last) / 1000; last = now;
      const racing = this.active();
      this.riders.forEach((r, i) => {
        const s = r.step(dt, this.raceClock());
        // between races the demo riders soft-pedal so the scene still moves
        if (!racing) { s.power *= 0.35; s.speed = speedFromPower(s.power); s.cadence *= 0.75; }
        this.h.onSample(i, s);
      });
    }, 100);
  }
  stop() { clearInterval(this.timer); }
}

// ---------------------------------------------------------------- keyboard riders (test deployments)
// Rider 1: W pedal · Left Shift sprint · S brake.   Rider 2: Arrow Up pedal · Right Shift sprint · Arrow Down brake.
// Sprinting drains stamina (about 6 s of full sprint), it comes back while you are not sprinting.
// Keys also arrive as {cpc:"key"} messages from the lobby page when the race is embedded in it.
export const KEY_MAP = [
  { go: "KeyW", boost: "ShiftLeft", brake: "KeyS" },
  { go: "ArrowUp", boost: "ShiftRight", brake: "ArrowDown" },
];
export const GAME_KEYS = new Set(KEY_MAP.flatMap((m) => Object.values(m)));

export class KeysSource {
  constructor(h) {
    this.h = h; this.down = new Set(); this.timer = null;
    this.r = [0, 1].map(() => ({ p: 0, stamina: 1 }));
    this.raceClock = () => 0; this.active = () => true;
    this.onKey = (e) => { (e.type === "keydown" ? this.down.add(e.code) : this.down.delete(e.code)); if (GAME_KEYS.has(e.code)) e.preventDefault(); };
    this.onMsg = (e) => { const m = e.data; if (m && m.cpc === "key" && e.origin === location.origin) (m.type === "keydown" ? this.down.add(m.code) : this.down.delete(m.code)); };
    this.onBlur = () => this.down.clear();
  }
  start() {
    window.addEventListener("keydown", this.onKey); window.addEventListener("keyup", this.onKey);
    window.addEventListener("message", this.onMsg); window.addEventListener("blur", this.onBlur);
    this.h.onStatus("keys");
    let last = performance.now();
    this.timer = setInterval(() => {
      const now = performance.now(), dt = Math.min(0.2, (now - last) / 1000); last = now;
      const racing = this.active();
      this.r.forEach((r, i) => {
        const k = KEY_MAP[i], go = this.down.has(k.go), boost = this.down.has(k.boost) && r.stamina > 0.03 && go, brake = this.down.has(k.brake);
        const target = !racing ? (go ? 90 : 0) : brake ? 0 : go ? (boost ? 620 : 270) : 0;
        const rate = brake ? 4 : boost ? 3.2 : go ? 1.6 : 0.7;      // coasting loses power slowly, braking quickly
        r.p += (target - r.p) * Math.min(1, dt * rate);
        r.stamina = Math.max(0, Math.min(1, r.stamina + (boost ? -dt / 6 : dt / 9)));
        if (r.p < 1) r.p = 0;
        const cadence = r.p > 5 ? 55 + r.p * 0.07 : 0;
        this.h.onSample(i, { power: r.p, cadence, speed: speedFromPower(r.p) });
      });
    }, 50);
  }
  stop() {
    clearInterval(this.timer);
    window.removeEventListener("keydown", this.onKey); window.removeEventListener("keyup", this.onKey);
    window.removeEventListener("message", this.onMsg); window.removeEventListener("blur", this.onBlur);
  }
}

// ---------------------------------------------------------------- SSE (local server)
export class SSESource {
  constructor(h, url) { this.h = h; this.url = url || "/events"; this.last = 0; this.live = false; }
  start() {
    this.h.onStatus("connecting");
    this.es = new EventSource(this.url);
    this.es.onopen = () => this.h.onStatus("linked");     // reached the program; no bike data yet
    this.es.onerror = () => { this.live = false; this.h.onStatus("down"); }; // EventSource reconnects by itself
    this.es.onmessage = (e) => {
      try { dispatch(JSON.parse(e.data), this.h); } catch { /* ignore bad frame */ }
      this.last = performance.now();
      if (!this.live) { this.live = true; this.h.onStatus("live"); }   // "live" only once readings actually arrive
    };
    this.watch = setInterval(() => { if (this.live && performance.now() - this.last > 3000) { this.live = false; this.h.onStatus("linked"); } }, 1000);
  }
  stop() { this.es?.close(); clearInterval(this.watch); }
}

// ---------------------------------------------------------------- WebSocket (e.g. directly from the Pi)
export class WSSource {
  constructor(h, url) { this.h = h; this.url = url; this.closed = false; this.retry = 500; }
  start() { this.closed = false; this.connect(); }
  connect() {
    if (this.closed) return;
    this.h.onStatus("connecting");
    let ws;
    try { ws = new WebSocket(this.url); } catch { this.h.onStatus("down"); return this.schedule(); }
    this.ws = ws;
    ws.onopen = () => { this.retry = 500; this.h.onStatus("live"); };
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        (Array.isArray(msg) ? msg : [msg]).forEach((m) => dispatch(m, this.h));
      } catch { /* ignore bad frame */ }
    };
    ws.onclose = () => { this.h.onStatus("down"); this.schedule(); };
    ws.onerror = () => ws.close();
  }
  schedule() { if (!this.closed) { setTimeout(() => this.connect(), this.retry); this.retry = Math.min(this.retry * 2, 5000); } }
  stop() { this.closed = true; this.ws?.close(); }
}

// ---------------------------------------------------------------- auto: live sensors, demo while waiting
// Used by the local server / NeonSprint.exe. Shows demo riders until the Pi starts sending, then
// switches to live data; falls back to the demo if the sensors go quiet for a few seconds.
export class AutoSource {
  constructor(h, url) {
    this.h = h; this.lastLive = 0; this.status = "";
    this.sse = new SSESource({
      onSample: (i, s) => { this.lastLive = performance.now(); h.onSample(i, s); this.refresh(); },
      onControl: h.onControl,
      onStatus: () => this.refresh(),
    }, url || "/events");
    this.demo = new DemoSource({ onSample: (i, s) => { if (!this.isLive()) h.onSample(i, s); }, onControl() {}, onStatus() {} });
  }
  isLive() { return performance.now() - this.lastLive < 3000; }
  refresh() {
    const st = this.isLive() ? "live" : "waiting";
    if (st !== this.status) { this.status = st; this.h.onStatus(st); }
  }
  set raceClock(f) { this.demo.raceClock = f; } get raceClock() { return this.demo.raceClock; }
  set active(f) { this.demo.active = f; } get active() { return this.demo.active; }
  start() { this.sse.start(); this.demo.start(); this.timer = setInterval(() => this.refresh(), 500); this.refresh(); }
  stop() { this.sse.stop(); this.demo.stop(); clearInterval(this.timer); }
}

export function createSource(cfg, handlers) {
  if (cfg.source === "keys") return new KeysSource(handlers);
  if (cfg.source === "auto") return new AutoSource(handlers, cfg.url || "/events");
  if (cfg.source === "ws" && cfg.url) return new WSSource(handlers, cfg.url);
  if (cfg.source === "sse") return new SSESource(handlers, cfg.url || "/events");
  return new DemoSource(handlers);
}

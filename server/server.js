#!/usr/bin/env node
// Cycling Power Challenge — event server. Zero dependencies (Node 18+). Also builds into CyclingPowerChallenge.exe.
//
//   node server/server.js                      -> http://localhost:3000  (opens the TV screen)
//   node server/server.js --port 8080 --no-open
//   node server/server.js --kiosk              -> full-screen Microsoft Edge kiosk window (Windows)
//   node server/server.js --data D:\event-data -> where results are saved
//
//   node server/server.js --serial COM5        -> read a Raspberry Pi Pico plugged in over USB (Windows: COM port)
//   node server/server.js --serial             -> same, but find the Pico's COM port automatically
//
//   Central sign-in: put AUTH_BASE_URL, GAME_ID and GAME_SECRET (or CYCLING_GAME_ID / CYCLING_GAME_SECRET) in an "auth.env" file next to the program
//   (or in the environment). Players then sign in by scanning the on-screen QR with their registered event
//   pass, and every race is reported to the organisers' central system. --no-auth ignores the settings.
//
// What it does
//   * Serves the TV screen (/), the player phone app (/join.html) and the race display (/sprint/)
//   * Relays real-time messages between TV, phones and the race display   (/cpc/events, POST /cpc/send)
//   * Takes the Raspberry Pi sensor feed                                   (POST /api/data -> /events)
//   * Saves registrations, race results and the leaderboard to disk        (/api/register, /api/result, /api/board)
//   * Exports everything for the organisers                                (/api/export.csv)

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

// ---------------------------------------------------------------- options
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };
const PORT = Number(opt("port", process.env.PORT)) || 3000;
const OPEN = !flag("no-open") && process.env.NO_OPEN !== "1";
const KIOSK = flag("kiosk");
// USB serial input (Raspberry Pi Pico running pi/pico_main.py). "--serial" alone = find the port automatically.
const IS_EXE = (() => { try { return require("node:sea").isSea(); } catch { return false; } })();
// The packaged program on Windows searches for the Pico by itself (so a double-click is enough). --no-serial turns that off;
// --serial COM5 names a port. Running from source (node server/server.js) only reads USB when --serial is given.
const SERIAL = (() => { const i = argv.indexOf("--serial"); if (i < 0) return IS_EXE && process.platform === "win32" && !flag("no-serial") && !argv.includes("--serial-cmd") ? "auto" : null; const v = argv[i + 1]; return v && !v.startsWith("--") ? v : "auto"; })();
const SERIAL_CMD = opt("serial-cmd", null);   // test hook: run any command whose output lines are sensor JSON
const HOST = opt("host", process.env.CPC_HOST);   // venue address for the QR codes, e.g. --host 192.168.1.50
const lanIps = () => (HOST ? [HOST] : Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === "IPv4" && !n.internal).map((n) => n.address));

// ---------------------------------------------------------------- settings file "auth.env" (next to the exe, or the project folder)
(function loadAuthEnv() {
  const dir = (() => { try { const sea = require("node:sea"); if (sea.isSea()) return path.dirname(process.execPath); } catch { /* not an exe */ } return path.join(__dirname, ".."); })();
  try {
    for (const line of fs.readFileSync(path.join(dir, "auth.env"), "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && !line.trim().startsWith("#") && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch { /* no settings file: standalone mode */ }
})();

// ---------------------------------------------------------------- static files: embedded (exe) or disk
let sea = null;
try { sea = require("node:sea"); if (!sea.isSea()) sea = null; } catch { sea = null; }
const ROOT = path.join(__dirname, "..", "public");

function readStatic(rel) {
  if (sea) {
    try { return Buffer.from(sea.getAsset(rel)); } catch { return null; }
  }
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT)) return null;
  try { return fs.readFileSync(file); } catch { return null; }
}

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};

// ---------------------------------------------------------------- saved data (next to the exe, or ./data)
const DATA_DIR = path.resolve(opt("data", process.env.CPC_DATA || path.join(sea ? path.dirname(process.execPath) : path.join(__dirname, ".."), "data")));
const BOARD_FILE = path.join(DATA_DIR, "leaderboard.json");
const RACES_FILE = path.join(DATA_DIR, "races.jsonl");
const REG_FILE = path.join(DATA_DIR, "registrations.jsonl");
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { console.error(`  Cannot create data folder ${DATA_DIR}: ${e.message}`); }

let board = [];            // best result per participant: {id, name, energy(kJ), avg(W), peak(W), at, races}
try { board = JSON.parse(fs.readFileSync(BOARD_FILE, "utf8")); if (!Array.isArray(board)) board = []; } catch { board = []; }

function saveBoard() {
  try { fs.writeFileSync(BOARD_FILE + ".tmp", JSON.stringify(board, null, 1)); fs.renameSync(BOARD_FILE + ".tmp", BOARD_FILE); }
  catch (e) { console.error("  Could not save leaderboard:", e.message); }
}
function appendLine(file, obj) { try { fs.appendFileSync(file, JSON.stringify(obj) + "\n"); } catch (e) { console.error("  Could not write", path.basename(file), e.message); } }
function sortedBoard() { return board.slice().sort((a, b) => b.energy - a.energy || a.at - b.at); }
const clean = (s, n = 28) => String(s ?? "").replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const num = (v, d = 0) => (isFinite(+v) && v !== null && v !== "" ? +v : d);

function recordResult(r) {
  const id = clean(r.id, 40), name = clean(r.name) || "Rider";
  const energy = Math.max(0, Math.round(num(r.energy) * 100) / 100);
  if (!id) throw new Error("missing id");
  let row = board.find((x) => x.id === id);
  const best = !row || energy > row.energy;
  if (!row) { row = { id, name, energy, avg: 0, peak: 0, at: Date.now(), races: 0 }; board.push(row); }
  row.name = name; row.races = (row.races || 0) + 1;
  if (best) { row.energy = energy; row.avg = Math.round(num(r.avg)); row.peak = Math.round(num(r.peak)); row.at = Date.now(); }
  saveBoard();
  appendLine(RACES_FILE, { at: new Date().toISOString(), id, name, seat: num(r.seat), energy_kj: energy, avg_w: Math.round(num(r.avg)), peak_w: Math.round(num(r.peak)),
    dist_m: Math.round(num(r.dist)), duration_s: num(r.duration), winner: !!r.winner });
  const rank = sortedBoard().findIndex((x) => x.id === id) + 1;
  return { rank, best };
}

// ---------------------------------------------------------------- live data relay
const clients = new Set();     // race display: sensor frames (/events)
const bus = new Set();         // lobby: TV + phones + race display (/cpc/events)
const last = {};               // latest message per rider (replayed to newly opened displays)
const stats = { msgs: 0, lastAt: 0, r: [null, null] };

function broadcast(obj) {
  const frame = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of clients) res.write(frame);
}
function busSend(raw) { const frame = `data: ${raw}\n\n`; for (const res of bus) res.write(frame); }

function remember(m) {
  stats.msgs++; stats.lastAt = Date.now();
  if (m.rider1 || m.r1) stats.r[0] = m.rider1 || m.r1;
  if (m.rider2 || m.r2) stats.r[1] = m.rider2 || m.r2;
  if (Array.isArray(m.riders)) m.riders.slice(0, 2).forEach((r, i) => (stats.r[i] = r));
  if (m.rider === 1 || m.rider === 2) { stats.r[m.rider - 1] = m; last[m.rider] = m; }
  else last.all = m;
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
const isLocal = (req) => /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || "");

function sse(req, res, set, replay) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.write("retry: 1000\n\n");
  if (replay) replay(res);
  set.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => { clearInterval(ping); set.delete(res); });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Private-Network", "true");   // lets the hosted (Vercel) game page read this program on localhost
  const url = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  if (url.pathname === "/events") {
    return sse(req, res, clients, (r) => { for (const v of Object.values(last)) r.write(`data: ${JSON.stringify(v)}\n\n`); });
  }
  if (url.pathname === "/cpc/events") return sse(req, res, bus);

  if (req.method === "POST") {
    try {
      const raw = (await readBody(req)) || "{}";
      const body = JSON.parse(raw);

      if (url.pathname === "/cpc/send") {
        if (!body || typeof body.type !== "string") return json(res, 400, { ok: false });
        busSend(JSON.stringify(body));
        res.writeHead(204); return res.end();
      }
      if (url.pathname === "/api/data" || url.pathname === "/api/control") {
        for (const m of Array.isArray(body) ? body : [body]) {
          if (!m || typeof m !== "object") continue;
          if (url.pathname === "/api/control") { m.type = "control"; console.log(`  [control] ${m.action}`); busSend(JSON.stringify({ type: "control", data: m })); }
          else remember(m);
          broadcast(m);
        }
        return json(res, 200, { ok: true, viewers: clients.size });
      }
      if (url.pathname === "/api/auth/race") {
        if (!AUTH.on) return json(res, 200, { ok: true, auth: false });
        const done = await authRace(String(body.action || ""), body);
        return json(res, 200, { ok: true, bikes: done });
      }
      if (url.pathname === "/api/auth/leave") {            // a rider gives up their place at a bicycle: end their session, show a fresh QR
        const n = Number(body.seat);
        if (!AUTH.on || (n !== 1 && n !== 2)) return json(res, 200, { ok: true, auth: AUTH.on });
        const b = bikes[n];
        if (b && b.sid) { b.ending = true; try { await authApi("POST", `/v1/sessions/${b.sid}/end`, { endReason: "quit" }); } catch (e) { if (e.status !== 409) alog(`bicycle ${n}: leave failed (${e.message})`); } }
        reopen(n, "rider left");
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/register") {
        const id = clean(body.id, 40), name = clean(body.name);
        if (!id || name.length < 2) return json(res, 400, { ok: false, error: "id and name required" });
        appendLine(REG_FILE, { at: new Date().toISOString(), id, name, seat: num(body.seat) });
        console.log(`  [register] ${name} -> bicycle ${num(body.seat)}`);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/result") {
        const out = recordResult(body);
        console.log(`  [result] ${clean(body.name)}  ${num(body.energy).toFixed(2)} kJ  -> #${out.rank}${out.best ? " (personal best)" : ""}`);
        return json(res, 200, { ok: true, ...out, board: sortedBoard() });
      }
      if (url.pathname === "/api/admin/clear") {
        if (!isLocal(req)) return json(res, 403, { ok: false, error: "only from the server computer" });
        board = []; saveBoard();
        for (const f of [RACES_FILE, REG_FILE]) { try { fs.renameSync(f, f.replace(/\.jsonl$/, `-${Date.now()}.jsonl`)); } catch { /* nothing to archive */ } }
        busSend(JSON.stringify({ type: "board-cleared", data: {} }));
        return json(res, 200, { ok: true });
      }
    } catch (e) { return json(res, 400, { ok: false, error: String(e.message || e) }); }
    return json(res, 404, { ok: false });
  }

  if (url.pathname === "/api/board") return json(res, 200, { board: sortedBoard() });
  if (url.pathname === "/api/info") return json(res, 200, { ips: lanIps(), port: PORT, auth: AUTH.on });
  if (url.pathname === "/api/auth/state") return json(res, 200, AUTH.on ? authSnapshot() : { on: false });
  if (url.pathname === "/api/status") {
    return json(res, 200, { viewers: clients.size, lobby: bus.size, messages: stats.msgs, lastDataMsAgo: stats.lastAt ? Date.now() - stats.lastAt : null, riders: stats.r, data: DATA_DIR, serial: serialState, auth: AUTH.on ? { ok: authOk, message: authMsg, sessions: { 1: bikes[1] && bikes[1].sid, 2: bikes[2] && bikes[2].sid } } : null });
  }
  if (url.pathname === "/api/export.csv") {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["time", "participant_id", "name", "bicycle", "energy_kj", "avg_w", "peak_w", "distance_m", "duration_s", "winner"]];
    try {
      for (const line of fs.readFileSync(RACES_FILE, "utf8").split("\n").filter(Boolean)) {
        const r = JSON.parse(line); rows.push([r.at, r.id, r.name, r.seat, r.energy_kj, r.avg_w, r.peak_w, r.dist_m, r.duration_s, r.winner ? "yes" : ""]);
      }
    } catch { /* no races yet */ }
    res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="cycling-power-challenge-results.csv"' });
    return res.end("\ufeff" + rows.map((r) => r.map(esc).join(",")).join("\r\n"));
  }

  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }

  let rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  if (rel.includes("..")) { res.writeHead(403); return res.end(); }
  const data = readStatic(rel);
  if (!data) { res.writeHead(404); return res.end("Not found"); }
  res.writeHead(200, { "Content-Type": MIME[path.extname(rel)] || "application/octet-stream", "Cache-Control": "no-cache" });
  res.end(req.method === "HEAD" ? undefined : data);
});

// ---------------------------------------------------------------- central sign-in (auth service)
// Kiosk mode, one session per bicycle (1 slot each, so a lone rider can race):
//   create session -> create pairing (its qrUrl is the on-screen QR) -> an attendee scans it with their event pass
//   -> the session shows the confirmed player's name and userId -> start -> events -> end with the result.
// Only this server holds GAME_SECRET; browsers never talk to the auth service.
const AUTH = { base: (process.env.AUTH_BASE_URL || "").replace(/\/+$/, ""), gameId: process.env.GAME_ID || process.env.CYCLING_GAME_ID || "", secret: process.env.GAME_SECRET || process.env.CYCLING_GAME_SECRET || "" };   // CYCLING_* names also accepted (shared servers)
// SITE_URL (in auth.env or the environment) = the hosted game, e.g. https://your-project.vercel.app. Then this program is only the
// hardware bridge: it reads the Pico, the browser opens the hosted game, and the hosted game takes the sensor data from here.
// Start with --local to run the whole game from this program instead (it then needs auth.env for event-pass sign-in).
// The hosted game does the sign-in itself (its own secret), so this program must not also open sign-in sessions.
const DEFAULT_SITE = "https://startup-conclave-cycle-game.vercel.app";     // the hosted game this program feeds by default
const SITE = flag("local") ? "" : (process.env.SITE_URL || DEFAULT_SITE).replace(/\/+$/, "");   // --local = run the whole game here instead
AUTH.on = !!(AUTH.base && AUTH.gameId && AUTH.secret) && !flag("no-auth") && (!SITE || flag("auth"));
const bikes = { 1: null, 2: null };      // per bicycle: {sid, qr, expiresAt, status, user, racing, ...}
// The auth service keeps a session (and its players "in a game") open until it is ended, so the ids of our open sessions are
// saved. After a restart or crash the old ones are ended with "quit" before new ones are created.
const SESS_FILE = path.join(DATA_DIR, "auth-sessions.json");
function saveSessions() { try { fs.writeFileSync(SESS_FILE, JSON.stringify({ 1: bikes[1] && bikes[1].sid || null, 2: bikes[2] && bikes[2].sid || null })); } catch { /* not critical */ } }
async function endStale() {
  let old = {}; try { old = JSON.parse(fs.readFileSync(SESS_FILE, "utf8")); } catch { /* nothing saved */ }
  for (const sid of Object.values(old)) if (sid) {
    try { await authApi("POST", `/v1/sessions/${sid}/end`, { endReason: "quit" }); alog("closed a session left open by the previous run"); }
    catch { /* already ended or unknown */ }
  }
  try { fs.unlinkSync(SESS_FILE); } catch { /* none */ }
}
let closing = false;
async function endAllOnExit() {            // best effort when the window is closed; endStale() is the safety net
  if (closing || !AUTH.on) return; closing = true;
  await Promise.all([1, 2].map((n) => (bikes[n] && bikes[n].sid ? authApi("POST", `/v1/sessions/${bikes[n].sid}/end`, { endReason: "quit" }).catch(() => {}) : null)));
  try { fs.unlinkSync(SESS_FILE); } catch { /* none */ }
  process.exit(0);
}
for (const sig of ["SIGINT", "SIGHUP", "SIGBREAK", "SIGTERM"]) process.on(sig, endAllOnExit);
let authOk = true, authMsg = "";

async function authApi(method, p, body) {
  const r = await fetch(AUTH.base + p, {
    method, signal: AbortSignal.timeout(8000),
    headers: { "X-Game-Id": AUTH.gameId, Authorization: "Bearer " + AUTH.secret, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) { const e = new Error((j && (j.code || j.error || j.message)) || "HTTP " + r.status); e.status = r.status; e.code = j && (j.code || j.error); throw e; }
  return j;
}
const alog = (...a) => console.log("  [sign-in]", ...a);

function authSnapshot() {
  const seats = {}, qr = {};
  for (const n of [1, 2]) { const b = bikes[n]; seats[n] = b ? { status: b.status, user: b.user } : { status: "starting", user: null }; qr[n] = b ? b.qr : null; }
  return { on: true, ok: authOk, message: authMsg, seats, qr };
}
let lastSnap = "";
function publishAuth(force) {
  const snap = authSnapshot(), key = JSON.stringify(snap);
  if (!force && key === lastSnap) return;
  lastSnap = key; busSend(JSON.stringify({ type: "auth-state", data: snap }));
}

async function newPairing(n) {
  const b = bikes[n]; if (!b) return;
  clearTimeout(b.rot);
  const r = await authApi("POST", `/v1/sessions/${b.sid}/pairings`, { slot: 1 });
  b.qr = r.qrUrl; b.expiresAt = r.expiresAt; b.pairedAt = Date.now();
  const ms = Math.max(5000, Date.parse(r.expiresAt) - Date.now() - 8000);          // fresh QR shortly before this one expires
  b.rot = setTimeout(() => { if (bikes[n] === b && b.status === "unclaimed") newPairing(n).catch((e) => alog("QR refresh failed:", e.message)); }, isFinite(ms) ? ms : 60000);
  publishAuth();
}

function readPlayer(st) {
  const list = Array.isArray(st.players) ? st.players : [];
  const pl = list.find((x) => !x.leftAt && !x.left_at) || null;
  if (!pl) return null;
  return { userId: String(pl.userId || pl.user_id || pl.id || ""), displayName: String(pl.displayName || pl.display_name || pl.name || "").trim() };
}
async function refresh(n) {
  const b = bikes[n]; if (!b || b.refreshing) return;
  b.refreshing = true;
  try {
    const st = await authApi("GET", `/v1/sessions/${b.sid}`);
    authOk = true; authMsg = "";
    if (st.status === "ended" && !b.ending) { return reopen(n, "session ended by the service"); }
    const user = readPlayer(st);
    const pairs = Array.isArray(st.pairings) ? st.pairings : [];
    const claimed = pairs.some((x) => x.status === "claimed");
    const livePairing = pairs.some((x) => x.status === "unclaimed" || x.status === "claimed");
    const was = b.status;
    b.user = user && user.userId && user.displayName ? user : null;
    b.status = b.user ? "confirmed" : claimed ? "claimed" : "unclaimed";
    if (b.status === "unclaimed" && pairs.length && !livePairing && Date.now() - (b.pairedAt || 0) > 3000) newPairing(n).catch(() => {});   // QR expired, used or released: new one
    if (b.status === "confirmed" && was !== "confirmed") alog(`bicycle ${n}: ${b.user.displayName} signed in`);
    publishAuth();
  } catch (e) {
    if (e.status === 404) return reopen(n, "session expired");
    authOk = false; authMsg = e.message; publishAuth();
  } finally { b.refreshing = false; }
}

async function watch(n, b) {                  // the service pushes changes; we re-read the full state on every push
  while (bikes[n] === b && !b.closed) {
    try {
      const r = await fetch(`${AUTH.base}/v1/sessions/${b.sid}/events`, { headers: { "X-Game-Id": AUTH.gameId, Authorization: "Bearer " + AUTH.secret, Accept: "text/event-stream" }, signal: b.abort.signal });
      if (!r.ok || !r.body) throw new Error("HTTP " + r.status);
      for await (const _chunk of r.body) { refresh(n); if (bikes[n] !== b) return; }
    } catch (e) { if (b.closed) return; }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
}

async function openBike(n) {
  const old = bikes[n]; if (old) closeBike(old);
  try {
    const s = await authApi("POST", "/v1/sessions", { slots: 1 });
    const sid = s.sessionId || s.session_id || s.sid || s.id;
    if (!sid) throw new Error("the service did not return a session id");
    const b = bikes[n] = { n, sid, qr: null, expiresAt: null, status: "unclaimed", user: null, racing: false, abort: new AbortController() };
    await newPairing(n);
    saveSessions();
    watch(n, b);
    b.poll = setInterval(() => refresh(n), 4000);                      // safety net in case a push is missed
    authOk = true; authMsg = ""; publishAuth(true);
  } catch (e) {
    authOk = false; authMsg = e.message; bikes[n] = null; publishAuth(true);
    alog(`bicycle ${n}: cannot reach the sign-in service (${e.message}). Retrying in 5 s`);
    setTimeout(() => { if (!bikes[n]) openBike(n); }, 5000);
  }
}
function closeBike(b) { b.closed = true; clearTimeout(b.rot); clearInterval(b.poll); clearInterval(b.hb); try { b.abort.abort(); } catch { /* done */ } }
function reopen(n, why) { alog(`bicycle ${n}: new session (${why})`); const b = bikes[n]; if (b) closeBike(b); bikes[n] = null; saveSessions(); publishAuth(true); return openBike(n); }

// TV -> server: race milestones become the organisers' session records
async function authRace(action, body) {
  const out = [];
  for (const n of [1, 2]) {
    const b = bikes[n]; if (!b || b.status !== "confirmed" || !b.user) continue;
    try {
      if (action === "start" && !b.racing) {
        await authApi("POST", `/v1/sessions/${b.sid}/start`);
        b.racing = true; b.ending = false;
        authApi("POST", "/v1/events", { sessionId: b.sid, events: [{ type: "race_countdown", ts: new Date().toISOString(), payload: { bicycle: n } }] }).catch(() => {});
        b.hb = setInterval(() => authApi("POST", `/v1/sessions/${b.sid}/heartbeat`).catch(() => {}), 30000);
      } else if (action === "go" && b.racing) {
        await authApi("POST", "/v1/events", { sessionId: b.sid, events: [{ type: "race_start", ts: new Date().toISOString(), payload: { bicycle: n, duration_s: body.duration } }] });
      } else if (action === "end" && b.racing) {
        const r = body.results && body.results[n]; b.ending = true; clearInterval(b.hb);
        const payload = r ? { bicycle: n, energy_kj: r.energy, avg_w: r.avg, peak_w: r.peak, distance_m: r.dist, duration_s: r.duration, rank: r.rank, personal_best: !!r.best, winner: !!r.win } : { bicycle: n };
        await authApi("POST", "/v1/events", { sessionId: b.sid, events: [{ type: "race_end", ts: new Date().toISOString(), payload }] }).catch(() => {});
        const score = r ? Math.round(r.energy * 1000) : 0;                           // score = energy in joules
        try { await authApi("POST", `/v1/sessions/${b.sid}/end`, { endReason: "finished", score, result: r && r.win ? "win" : "finished", stats: payload, playerScores: [{ slot: 1, score }] }); }
        catch (e) {
          if (e.status === 409) { /* INVALID_STATE: already ended, nothing left to do */ }
          else if (e.status === 400) {                                               // detailed body refused: still close the session with the score
            alog(`bicycle ${n}: detailed result refused (${e.message}); sending score only`);
            await authApi("POST", `/v1/sessions/${b.sid}/end`, { endReason: "finished", score }).catch((e2) => { if (e2.status !== 409) throw e2; });
          } else throw e;
        }
        alog(`bicycle ${n}: ${b.user.displayName} finished, ${r ? r.energy : 0} kJ reported`);
      } else if (action === "abort") {
        b.ending = true; clearInterval(b.hb);
        await authApi("POST", `/v1/sessions/${b.sid}/end`, { endReason: "quit" }).catch((e) => { if (e.status !== 409) throw e; });   // valid reasons: finished, quit, timeout, player_left
      } else continue;
      out.push(n);
    } catch (e) { alog(`bicycle ${n}: ${action} failed (${e.message})`); }
    if (action === "end" || action === "abort") reopen(n, action === "end" ? "race finished" : "race stopped");
  }
  return out;
}

function startAuth() {
  if (!AUTH.on) return;
  alog(`using ${AUTH.base} as game "${AUTH.gameId}"`);
  endStale().then(() => { openBike(1); openBike(2); });
}

// ---------------------------------------------------------------- USB serial input (Pico)
// The Pico prints one JSON line about 10 times a second, e.g. {"rider1":{"speed":31.5},"rider2":{"speed":0.0}}.
// On Windows the port is read through PowerShell's built-in serial port class, so nothing extra is installed.
const serialState = { said: new Set(), port: null, lines: 0, lastAt: 0, status: SERIAL || SERIAL_CMD ? "starting" : "off" };

function psScript(port) {
  return `
$ErrorActionPreference = 'Stop'
$want = '${port}'
function Out-Line($t) { [Console]::Out.WriteLine($t); [Console]::Out.Flush() }
function Open-Sp($n) {
  $p = New-Object System.IO.Ports.SerialPort $n, 115200, 'None', 8, 'One'
  $p.ReadTimeout = 1500; $p.NewLine = "\`n"; $p.DtrEnable = $true; $p.RtsEnable = $true
  $p.Open(); return $p
}
$names = if ($want -eq 'auto') { [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object } else { @($want) }
if (-not $names) { Out-Line 'ERR:no serial ports found'; exit 2 }
$sp = $null
foreach ($n in $names) {
  try { $c = Open-Sp $n } catch { Out-Line ('BUSY:' + $n + ':' + $_.Exception.Message); continue }
  if ($want -ne 'auto') { $sp = $c; break }
  $t0 = Get-Date; $hit = $false
  while (((Get-Date) - $t0).TotalSeconds -lt 4) {
    try { $l = $c.ReadLine() } catch [System.TimeoutException] { continue } catch { break }
    if ($l -match '"rider1"') { $hit = $true; break }
  }
  if ($hit) { $sp = $c; break } else { $c.Close() }
}
if (-not $sp) { Out-Line ('ERR:no sensor board found on ' + ($names -join ', ')); exit 3 }
Out-Line ('PORT:' + $sp.PortName)
while ($true) {
  try { $l = $sp.ReadLine() } catch [System.TimeoutException] { continue }
  Out-Line $l
}
`;
}

let serialProc = null;
process.on("exit", () => { try { if (serialProc) serialProc.kill(); } catch { /* already gone */ } });
function startSerial() {
  if (!SERIAL && !SERIAL_CMD) return;
  let proc;
  if (SERIAL_CMD) proc = spawn(SERIAL_CMD, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
  else if (process.platform === "win32") {
    const enc = Buffer.from(psScript(SERIAL), "utf16le").toString("base64");
    proc = spawn("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  } else {
    const dev = SERIAL === "auto" ? (fs.readdirSync("/dev").filter((f) => /^(ttyACM|ttyUSB|cu\.usbmodem)/.test(f))[0] || "") : SERIAL;
    if (!dev) { console.error("  [serial] no Pico found in /dev (looked for ttyACM*, ttyUSB*)"); serialState.status = "no port"; return; }
    const file = dev.startsWith("/") ? dev : "/dev/" + dev;
    proc = spawn("sh", ["-c", `stty -F ${file} 115200 raw -echo 2>/dev/null || stty -f ${file} 115200 raw -echo; cat ${file}`], { stdio: ["ignore", "pipe", "pipe"] });
  }
  let buf = "";
  proc.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { onSerialLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
    if (buf.length > 4096) buf = "";
  });
  proc.stderr.on("data", (d) => { const t = String(d).trim(); if (t && !/CLIXML|<Objs|<\/Objs|Preparing modules|<AV>/.test(t)) console.error("  [serial] " + t); });
  proc.on("error", (e) => console.error("  [serial] could not start the reader:", e.message));
  proc.on("exit", (code) => {
    serialState.status = "disconnected";
    if (serialState.status === "connected") console.log(`  [serial] ${serialState.port || "reader"} stopped (code ${code}). Retrying every 2 s – is the Pico plugged in and Thonny closed?`);
    setTimeout(startSerial, 2000);
  });
  serialProc = proc;
}

function onSerialLine(line) {
  if (!line) return;
  if (line.startsWith("PORT:")) { serialState.port = line.slice(5); serialState.status = "connected"; console.log(`  [serial] reading the Pico on ${serialState.port}`); return; }
  if (/^(ERR|BUSY):/.test(line)) {
    serialState.status = "problem";
    let msg = line.replace(/^ERR:/, "");
    if (/^BUSY:/.test(line)) msg = /does not exist/i.test(line) ? "that COM port does not exist – check the number in Device Manager, or use --serial on its own to search" : /denied|in use|busy/i.test(line) ? "the port is in use – close Thonny or any serial monitor, then replug the Pico" : line.replace(/^BUSY:/, "could not open ");
    if (!serialState.said.has(msg)) { serialState.said.add(msg); console.log("  [serial] " + msg); }   // each problem is printed once, not on every retry
    return;
  }
  if (line[0] !== "{") return;                                 // boot messages such as NEON_SPRINT_READY
  let m; try { m = JSON.parse(line); } catch { return; }
  if (!m || typeof m !== "object") return;
  serialState.lines++; serialState.lastAt = Date.now(); serialState.status = "connected"; serialState.said.clear();
  remember(m); broadcast(m);                                   // exactly like a POST to /api/data
}

// ---------------------------------------------------------------- startup
function openBrowser(url) {
  try {
    if (process.platform === "win32") {
      const args = KIOSK
        ? ["/c", "start", "", "msedge", "--kiosk", url, "--edge-kiosk-type=fullscreen", "--no-first-run"]
        : ["/c", "start", "", url];
      spawn("cmd", args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    else spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  } catch { /* no browser available – the URL is printed anyway */ }
}

function waitAndExit(code) {
  // keep a double-clicked console window open so the message can be read
  if (sea && process.stdin.isTTY) {
    console.log("\n  Press Enter to close this window.");
    process.stdin.resume();
    process.stdin.once("data", () => process.exit(code));
  } else process.exit(code);
}

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`\n  Port ${PORT} is already in use – the challenge server (or another app) is probably already running.`);
    console.error(`  Close it, or start with a different port, e.g.:  CyclingPowerChallenge.exe --port 3001`);
  } else console.error("\n  Server error:", e.message);
  waitAndExit(1);
});

server.listen(PORT, "0.0.0.0", () => {
  const ips = lanIps();
  const tv = `http://localhost:${PORT}/`;
  console.log("");
  console.log("  ====================================================");
  console.log("   CYCLING POWER CHALLENGE  event server is running");
  console.log("  ====================================================");
  console.log(`   TV screen:        ${tv}`);
  if (ips.length) {
    if (!SITE && !AUTH.on) console.log(`   Players (QR):     phones must be on the same Wi-Fi as this computer`);   // only the old type-your-name mode needs this
    else console.log("   Players (QR):     phones can use ANY network (mobile data is fine); they sign in with their event pass over the internet");
    if (!SERIAL && !SERIAL_CMD) {
      console.log("   On the Raspberry Pi, run:");
      for (const ip of ips) console.log(`      python3 cycle.py --server http://${ip}:${PORT}`);
    }
    if (!SITE && !AUTH.on) console.log(`   Wrong address in the list? Start with  --host <the Wi-Fi address>  to choose it.`);
  }
  if (SERIAL || SERIAL_CMD) console.log(`   Sensors:          reading the Pico over USB (${SERIAL_CMD ? "test command" : SERIAL === "auto" ? "searching COM ports" : SERIAL})`);
  if (SITE && !AUTH.on) console.log("   Player sign-in:   done by the hosted game (nothing needed here)");
  if (!(SITE && !AUTH.on)) console.log(AUTH.on ? `   Player sign-in:   central service (${AUTH.base}), game "${AUTH.gameId}"` : "   Player sign-in:   standalone (players type a name on their phone). For event passes add auth.env");
  console.log(`   Results saved in: ${DATA_DIR}`);
  console.log(`   Download results: http://localhost:${PORT}/api/export.csv`);
  console.log("   Keep this window open. Close it to stop the server.\n");
  startSerial();
  startAuth();
  if (SITE && !flag("local-ui")) {
    const hosted = `${SITE}/?bridge=${encodeURIComponent("http://localhost:" + PORT)}`;
    console.log(`   Hosted game:      ${SITE}  (this program feeds it the bike data from here)`);
    if (OPEN) openBrowser(hosted);
  } else if (OPEN) openBrowser(ips.length ? `http://${ips[0]}:${PORT}/` : tv);
});

const brief = (r) => (r ? (r.cadence === undefined || r.cadence === null ? { speed: +r.speed || 0 } : { speed: +r.speed || 0, cadence: +r.cadence || 0 }) : null);
// sensor link status for the TV (is the Pi talking to us?) – twice a second
setInterval(() => {
  const age = stats.lastAt ? Date.now() - stats.lastAt : null;
  busSend(JSON.stringify({ type: "sensors", data: { link: age !== null && age < 3000, r1: brief(stats.r[0]), r2: brief(stats.r[1]) } }));
}, 500);

// live readout so you can see the Pi is talking to us
const fmt = (r) => (r ? `${(+r.speed || 0).toFixed(1).padStart(5)} km/h ${String(Math.round(+r.cadence || 0)).padStart(3)} rpm${r.power !== undefined ? ` ${Math.round(r.power)} W` : ""}` : "   no data   ");
let lastCount = 0, warnedNoSerial = false;
setInterval(() => {
  const n = stats.msgs - lastCount; lastCount = stats.msgs;
  if (!stats.lastAt && !SERIAL && !SERIAL_CMD && !warnedNoSerial && process.uptime() > 8) { warnedNoSerial = true; console.log("\n  ! No sensor data is arriving. If a Pico is plugged in, close this window and start the program with:  CyclingPowerChallenge.exe --serial\n"); }
  if (!stats.lastAt) return;
  const age = (Date.now() - stats.lastAt) / 1000;
  const state = age > 3 ? `NO DATA FOR ${age.toFixed(0)}s` : `${(n / 3).toFixed(1)} msg/s`;
  if (serialState.status === "connected" && Date.now() - serialState.lastAt > 3000) console.log("  [serial] connected but no data for 3 s – check the Pico is running pico_main.py");
  console.log(`  [sensors] R1 ${fmt(stats.r[0])} | R2 ${fmt(stats.r[1])} | ${state} | screens: ${clients.size}+${bus.size}`);
}, 3000);

process.on("uncaughtException", (e) => { console.error("\n  Unexpected error:", e); waitAndExit(1); });

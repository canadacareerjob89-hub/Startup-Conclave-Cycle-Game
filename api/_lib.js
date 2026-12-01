// Shared helpers for the Vercel functions (the hosted version of the event server's sign-in and storage).
// Environment variables (set in Vercel > Settings > Environment Variables, never in the code):
//   AUTH_BASE_URL, GAME_ID (or CYCLING_GAME_ID), GAME_SECRET (or CYCLING_GAME_SECRET)   central sign-in service
//   DATABASE_URL                                                                         Neon Postgres
// Without the auth variables these endpoints answer 404 and the site runs as the plain keyboard test version.

function cfg() {
  return {
    base: (process.env.AUTH_BASE_URL || "").replace(/\/+$/, ""),
    gameId: process.env.GAME_ID || process.env.CYCLING_GAME_ID || "",
    secret: process.env.GAME_SECRET || process.env.CYCLING_GAME_SECRET || "",
  };
}
const authOn = () => { const c = cfg(); return !!(c.base && c.gameId && c.secret); };

async function body(req) {
  if (req.body !== undefined && req.body !== null) {
    try { return typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body; } catch { return {}; }
  }
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 65536) throw new Error("too large"); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return {}; }
}
function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(obj === undefined ? "" : JSON.stringify(obj));
}

// ---- central sign-in service (server to server only; the secret never reaches a browser)
async function authApi(method, p, payload) {
  const c = cfg();
  const r = await fetch(c.base + p, {
    method, signal: AbortSignal.timeout(7000),
    headers: { "X-Game-Id": c.gameId, Authorization: "Bearer " + c.secret, "Content-Type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) {
    const code = (j && j.error && (j.error.code || j.error)) || (j && j.code);
    const e = new Error(String(code || (j && j.message) || "HTTP " + r.status)); e.status = r.status; throw e;
  }
  return j;
}

// ---- database (Neon Postgres). Tests inject a query function through globalThis.__CPC_QUERY.
const SCHEMA = [
  `create table if not exists cpc_bikes (n int primary key, sid text, qr text, expires_at timestamptz, status text not null default 'starting',
     user_id text, display_name text, racing boolean not null default false, hb_at timestamptz, checked_at timestamptz, lock_until timestamptz, err text)`,
  `alter table cpc_bikes add column if not exists paired_at timestamptz`,
  `insert into cpc_bikes (n) values (1), (2) on conflict do nothing`,        // both bicycle rows exist from the start: saves two writes per poll
  `create table if not exists cpc_board (id text primary key, name text not null, energy double precision not null, avg int, peak int,
     races int not null default 0, at timestamptz not null default now())`,
  `create table if not exists cpc_races (id bigserial primary key, at timestamptz not null default now(), user_id text not null, name text, seat int,
     energy double precision, avg int, peak int, dist int, duration int, winner boolean)`,
];
let run = null, ready = null;
function runner() {
  if (run) return run;
  if (globalThis.__CPC_QUERY) return (run = globalThis.__CPC_QUERY);
  if (!process.env.DATABASE_URL) { const e = new Error("DATABASE_URL is not set"); e.status = 503; throw e; }
  const { neon } = require("@neondatabase/serverless");
  const sql = neon(process.env.DATABASE_URL);
  return (run = (text, params) => sql.query(text, params));
}
async function q(text, params) {
  const exec = runner();
  if (!ready) ready = (async () => { for (const s of SCHEMA) await exec(s, []); })().catch((e) => { ready = null; throw e; });
  await ready;
  return exec(text, params || []);
}

const clean = (s, n = 28) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const num = (v, d = 0) => (isFinite(+v) && v !== null && v !== "" ? +v : d);

module.exports = { cfg, authOn, body, send, authApi, q, clean, num };

// Per-bicycle sign-in state for the hosted version. The same flow as server/server.js, but serverless:
// nothing stays in memory between requests, so each bicycle's session lives in the cpc_bikes table, and the
// TV page polls /api/auth/state about every 2 seconds, which also drives QR renewal and heartbeats.
const { authApi, q } = require("./_lib");
const log = (...a) => console.log("[sign-in]", ...a);

function readPlayer(st) {
  const list = Array.isArray(st.players) ? st.players : [];
  const pl = list.find((x) => !x.leftAt && !x.left_at);
  if (!pl) return null;
  return { userId: String(pl.userId || pl.user_id || pl.id || ""), displayName: String(pl.displayName || pl.display_name || pl.name || "").trim() };
}

// Only one request at a time works on a bicycle (so two open TV pages cannot create two sessions).
async function lock(n) {
  const r = await q("update cpc_bikes set lock_until = now() + interval '6 seconds' where n = $1 and (lock_until is null or lock_until < now()) returning *", [n]);
  return r[0] || null;
}
const unlock = (n) => q("update cpc_bikes set lock_until = null where n = $1", [n]);

async function openSession(n) {
  const s = await authApi("POST", "/v1/sessions", { slots: 1 });
  const sid = s.sessionId || s.session_id || s.sid || s.id;
  if (!sid) throw new Error("the service did not return a session id");
  const p = await authApi("POST", `/v1/sessions/${sid}/pairings`, { slot: 1 });
  await q("update cpc_bikes set sid=$2, qr=$3, expires_at=$4, paired_at=now(), status='unclaimed', user_id=null, display_name=null, racing=false, err=null, checked_at=now() where n=$1",
    [n, sid, p.qrUrl, p.expiresAt]);
}

async function tick(n) {
  const r = await lock(n);
  if (!r) return;                                         // someone else is already updating this bicycle
  try {
    if (!r.sid) { await openSession(n); return; }
    const age = r.checked_at ? Date.now() - new Date(r.checked_at).getTime() : 1e9;
    if (age < (r.status === "claimed" ? 600 : 2500)) return;   // several viewers polling: ask the service at most every 2.5 s (0.6 s while someone is signing in)
    let st;
    try { st = await authApi("GET", `/v1/sessions/${r.sid}`); }
    catch (e) { if (e.status === 404) { log(`bicycle ${n}: session expired, opening a new one`); await openSession(n); return; } throw e; }
    if (st.status === "ended") { log(`bicycle ${n}: session ended by the service, opening a new one`); await openSession(n); return; }
    const pl = readPlayer(st);
    const pairs = Array.isArray(st.pairings) ? st.pairings : [];
    const claimed = pairs.some((x) => x.status === "claimed");
    const livePairing = pairs.some((x) => x.status === "unclaimed" || x.status === "claimed");
    const status = pl && pl.userId && pl.displayName ? "confirmed" : claimed ? "claimed" : "unclaimed";
    await q("update cpc_bikes set status=$2, user_id=$3, display_name=$4, checked_at=now(), err=null where n=$1",
      [n, status, status === "confirmed" ? pl.userId : null, status === "confirmed" ? pl.displayName : null]);
    const expiring = r.expires_at && new Date(r.expires_at).getTime() - Date.now() < 20000;
    const dead = pairs.length > 0 && !livePairing && (!r.paired_at || Date.now() - new Date(r.paired_at).getTime() > 3000);   // expired, used or released
    if (status === "unclaimed" && (expiring || dead)) {                                                          // a fresh QR
      const p = await authApi("POST", `/v1/sessions/${r.sid}/pairings`, { slot: 1 });
      await q("update cpc_bikes set qr=$2, expires_at=$3, paired_at=now() where n=$1", [n, p.qrUrl, p.expiresAt]);
    }
    if (r.racing && (!r.hb_at || Date.now() - new Date(r.hb_at).getTime() > 30000)) {                          // keep a running race alive
      await authApi("POST", `/v1/sessions/${r.sid}/heartbeat`).catch(() => {});
      await q("update cpc_bikes set hb_at=now() where n=$1", [n]);
    }
  } catch (e) {
    await q("update cpc_bikes set err=$2 where n=$1", [n, String(e.message).slice(0, 200)]).catch(() => {});
  } finally { await unlock(n).catch(() => {}); }
}

async function snapshot() {
  const rows = await q("select * from cpc_bikes order by n", []);
  const seats = {}, qr = {}; let message = "";
  for (const n of [1, 2]) {
    const r = rows.find((x) => x.n === n);
    seats[n] = r && r.sid ? { status: r.status, user: r.status === "confirmed" ? { userId: r.user_id, displayName: r.display_name } : null } : { status: "starting", user: null };
    qr[n] = r && r.sid ? r.qr : null;
    if (r && r.err && !message) message = r.err;
  }
  return { on: true, ok: !message, message, seats, qr };
}

async function state() { await Promise.all([tick(1), tick(2)]); return snapshot(); }

// TV -> server: race milestones become the organisers' session records
async function race(action, b) {
  const rows = await q("select * from cpc_bikes order by n", []), done = [];
  for (const r of rows) {
    if (r.status !== "confirmed" || !r.user_id || !r.sid) continue;
    const n = r.n, ev = (type, payload) => authApi("POST", "/v1/events", { sessionId: r.sid, events: [{ type, ts: new Date().toISOString(), payload }] });
    try {
      if (action === "start" && !r.racing) {
        await authApi("POST", `/v1/sessions/${r.sid}/start`);
        await q("update cpc_bikes set racing=true, hb_at=now() where n=$1", [n]);
        ev("race_countdown", { bicycle: n }).catch(() => {});
      } else if (action === "go" && r.racing) {
        await ev("race_start", { bicycle: n, duration_s: b.duration });
      } else if (action === "end" && r.racing) {
        const x = b.results && b.results[n];
        const payload = x ? { bicycle: n, energy_kj: x.energy, avg_w: x.avg, peak_w: x.peak, distance_m: x.dist, duration_s: x.duration, rank: x.rank, personal_best: !!x.best, winner: !!x.win } : { bicycle: n };
        await ev("race_end", payload).catch(() => {});
        const score = x ? Math.round(x.energy * 1000) : 0;                         // score = energy in joules
        try { await authApi("POST", `/v1/sessions/${r.sid}/end`, { endReason: "finished", score, result: x && x.win ? "win" : "finished", stats: payload, playerScores: [{ slot: 1, score }] }); }
        catch (e) {
          if (e.status === 409) { /* INVALID_STATE: already ended, nothing left to do */ }
          else if (e.status === 400) {                                             // detailed body refused: still close with the score
            log(`bicycle ${n}: detailed result refused (${e.message}); sending score only`);
            await authApi("POST", `/v1/sessions/${r.sid}/end`, { endReason: "finished", score }).catch((e2) => { if (e2.status !== 409) throw e2; });
          } else throw e;
        }
        await q("update cpc_bikes set sid=null, qr=null, status='starting', user_id=null, display_name=null, racing=false where n=$1", [n]);
      } else if (action === "abort") {
        await authApi("POST", `/v1/sessions/${r.sid}/end`, { endReason: "quit" }).catch((e) => { if (e.status !== 409) throw e; });   // valid reasons: finished, quit, timeout, player_left
        await q("update cpc_bikes set sid=null, qr=null, status='starting', user_id=null, display_name=null, racing=false where n=$1", [n]);
      } else continue;
      done.push(n);
    } catch (e) { log(`bicycle ${n}: ${action} failed (${e.message})`); }
  }
  return done;
}

// A rider gives up their place: end their session and let the next poll open a fresh one with a new QR.
async function leave(n) {
  const r = (await q("select * from cpc_bikes where n=$1", [n]))[0];
  if (r && r.sid) {
    try { await authApi("POST", `/v1/sessions/${r.sid}/end`, { endReason: "quit" }); }
    catch (e) { if (e.status !== 409) log(`bicycle ${n}: leave failed (${e.message})`); }
  }
  await q("update cpc_bikes set sid=null, qr=null, status='starting', user_id=null, display_name=null, racing=false, lock_until=null where n=$1", [n]);
}

module.exports = { state, snapshot, race, leave };

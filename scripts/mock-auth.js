#!/usr/bin/env node
// Stand-in for the central auth service, following GAME_TEAM_ONBOARDING.md, for testing WITHOUT the real service.
//   node scripts/mock-auth.js [port]          (default 4010; game id "cycling-power-challenge", secret "test-secret")
// Test helpers (not part of the real API):
//   POST /mock/claim  {"pairingId":"...","userId":"...","displayName":"Riya Sharma"}   = an attendee scanning the QR
//   GET  /mock/dump                                                                   = sessions, players, events, end payloads
// The response shapes below are the guide's where it gives them and educated guesses where it does not.
const http = require("http");
const crypto = require("crypto");
const PORT = Number(process.argv[2]) || 4010, GAME_ID = "cycling-power-challenge", SECRET = "test-secret";
const sessions = {}, pairings = {}, events = [], watchers = {};
const id = () => crypto.randomUUID();
const send = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(obj === undefined ? "" : JSON.stringify(obj)); };
const err = (res, code, c) => send(res, code, { code: c, error: c });
const notify = (sid) => (watchers[sid] || []).forEach((r) => r.write(`data: ${JSON.stringify({ type: "session.updated", sessionId: sid })}\n\n`));
const state = (s) => ({ sessionId: s.sessionId, gameId: GAME_ID, status: s.status, slots: s.slots, players: s.players,
  pairings: Object.values(pairings).filter((p) => p.sessionId === s.sessionId).map((p) => ({ pairingId: p.pairingId, slot: p.slot, status: p.status, expiresAt: p.expiresAt })) });

http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { /* empty */ }
    const p = u.pathname;
    if (p === "/mock/dump") return send(res, 200, { sessions, events });
    if (p === "/mock/release" && req.method === "POST") { const pr = pairings[body.pairingId]; if (pr) pr.status = "released"; return send(res, 200, { ok: true }); }   // a claim that timed out
    if (p === "/mock/claim" && req.method === "POST") {
      const pr = pairings[body.pairingId];
      if (!pr) return err(res, 404, "PAIRING_NOT_FOUND");
      if (Date.parse(pr.expiresAt) < Date.now()) return err(res, 410, "PAIRING_EXPIRED");
      const s = sessions[pr.sessionId];
      if (Object.values(sessions).some((x) => x.status !== "ended" && x.players.some((pl) => pl.userId === body.userId))) return err(res, 409, "USER_ALREADY_IN_SESSION");
      pr.status = "confirmed"; s.players.push({ slot: pr.slot, userId: body.userId, displayName: body.displayName, joinedAt: new Date().toISOString() });
      notify(s.sessionId); return send(res, 200, { ok: true });
    }
    if (req.headers["x-game-id"] !== GAME_ID || req.headers.authorization !== "Bearer " + SECRET) return err(res, 401, "GAME_UNAUTHORIZED");
    let m;
    if (p === "/v1/sessions" && req.method === "POST") {
      const s = { sessionId: id(), status: "lobby", slots: body.slots ?? null, players: [], createdAt: new Date().toISOString() };
      sessions[s.sessionId] = s; return send(res, 201, state(s));
    }
    if (p === "/v1/events" && req.method === "POST") { (body.events || []).forEach((e) => events.push({ sessionId: body.sessionId, ...e })); return send(res, 204); }
    if ((m = p.match(/^\/v1\/sessions\/([^/]+)(\/.*)?$/))) {
      const s = sessions[m[1]], sub = m[2] || "";
      if (!s) return err(res, 404, "SESSION_NOT_FOUND");
      if (!sub && req.method === "GET") return send(res, 200, state(s));
      if (sub === "/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }); res.write(": ok\n\n");
        (watchers[s.sessionId] ||= []).push(res); req.on("close", () => { watchers[s.sessionId] = watchers[s.sessionId].filter((r) => r !== res); }); return;
      }
      if (sub === "/pairings" && req.method === "POST") {
        if (s.status !== "lobby") return err(res, 409, "INVALID_STATE");
        const pr = { pairingId: id(), sessionId: s.sessionId, slot: body.slot, status: "unclaimed", expiresAt: new Date(Date.now() + (Number(u.searchParams.get("ttl")) || 300) * 1000).toISOString() };
        Object.values(pairings).filter((x) => x.sessionId === s.sessionId && x.slot === pr.slot && x.status === "unclaimed").forEach((x) => (x.status = "expired"));
        pairings[pr.pairingId] = pr;
        return send(res, 201, { pairingId: pr.pairingId, qrUrl: `http://localhost:${PORT}/claim/${pr.pairingId}`, expiresAt: pr.expiresAt });
      }
      if (sub === "/start" && req.method === "POST") {
        if (s.status !== "lobby" || s.players.length < (s.slots || 1)) return err(res, 409, "INVALID_STATE");
        s.status = "active"; s.startedAt = new Date().toISOString(); notify(s.sessionId); return send(res, 200, state(s));
      }
      if (sub === "/heartbeat" && req.method === "POST") { s.lastHeartbeat = Date.now(); return send(res, 204); }
      if (sub === "/end" && req.method === "POST") {
        if (s.status === "ended") return err(res, 409, "INVALID_STATE");
        if (!["finished", "quit", "timeout", "player_left"].includes(body.endReason)) return err(res, 400, "INVALID_REQUEST");   // per the guide
        s.status = "ended"; s.endedAt = new Date().toISOString(); s.end = body; notify(s.sessionId); return send(res, 200, state(s));
      }
    }
    err(res, 404, "NOT_FOUND");
  });
}).listen(PORT, () => console.log(`mock auth service on http://localhost:${PORT}  (game id ${GAME_ID}, secret ${SECRET})`));

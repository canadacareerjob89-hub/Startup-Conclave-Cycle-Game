#!/usr/bin/env node
// Runs the site and the api/ functions locally the way Vercel would, for testing WITHOUT deploying.
//   node scripts/dev-vercel.js [port]
// Database: uses DATABASE_URL (Neon) if set, otherwise an in-process Postgres (PGlite; needs: npm i --no-save @electric-sql/pglite).
// Sign-in: reads AUTH_BASE_URL / GAME_ID / GAME_SECRET from the environment (point them at scripts/mock-auth.js to test offline).
const http = require("http");
const fs = require("fs");
const path = require("path");
const PORT = Number(process.argv[2]) || 5240;
const ROOT = path.join(__dirname, "..");

(async () => {
  if (!process.env.DATABASE_URL) {
    const { PGlite } = require("@electric-sql/pglite");
    const db = new PGlite();
    globalThis.__CPC_QUERY = async (text, params) => (await db.query(text, params || [])).rows;
    console.log("  database: in-process Postgres (PGlite), data is lost when this stops");
  } else console.log("  database: DATABASE_URL (Neon)");

  const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json" };
  http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://x");
    let p = decodeURIComponent(u.pathname);
    if (p === "/api/export.csv") p = "/api/export";
    if (p.startsWith("/api/")) {
      const file = path.join(ROOT, p + ".js");
      if (!file.startsWith(path.join(ROOT, "api")) || path.basename(file).startsWith("_") || !fs.existsSync(file)) { res.statusCode = 404; return res.end("Not found"); }
      try { return await require(file)(req, res); } catch (e) { console.error(e); res.statusCode = 500; return res.end(e.message); }
    }
    let rel = p.replace(/^\/+/, "");
    if (!rel || rel.endsWith("/")) rel += "index.html";
    if (!path.extname(rel) && fs.existsSync(path.join(ROOT, "public", rel + ".html"))) rel += ".html";     // cleanUrls
    const file = path.normalize(path.join(ROOT, "public", rel));
    if (!file.startsWith(path.join(ROOT, "public")) || !fs.existsSync(file)) { res.statusCode = 404; return res.end("Not found"); }
    res.setHeader("Content-Type", MIME[path.extname(file)] || "application/octet-stream"); res.setHeader("Cache-Control", "no-store");
    res.end(fs.readFileSync(file));
  }).listen(PORT, () => console.log(`  local Vercel stand-in on http://localhost:${PORT}`));
})();

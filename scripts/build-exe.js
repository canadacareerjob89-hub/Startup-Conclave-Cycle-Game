#!/usr/bin/env node
// Builds dist/CyclingPowerChallenge.exe – a single Windows executable containing the event server,
// the TV screen, the player phone app and the race display (HTML/CSS/JS/three.js). Uses Node's built-in Single Executable Application support.
//
//   npm install          (once, for the `postject` dev dependency)
//   npm run build:exe
//
// Works on Linux, macOS or Windows. Downloads the official Windows node.exe that matches the Node
// version running this script (cached in .cache/), so build with Node 22+.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const CACHE = path.join(ROOT, ".cache");
const VERSION = process.version; // e.g. v22.23.5 – the blob must match the runtime it is injected into
// --linux builds a Linux binary from the running node instead (used to smoke-test the bundle)
const LINUX = process.argv.includes("--linux");
const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;   // e.g. --out Test.exe when the normal file is in use
const EXE = path.join(DIST, OUT || (LINUX ? "cyclingpowerchallenge-linux" : "CyclingPowerChallenge.exe"));

// node.exe ships with Microsoft Authenticode signature; injecting our app would leave it
// "corrupted", which looks worse to antivirus than an unsigned file – so remove it cleanly first.
function stripAuthenticode(file) {
  const buf = fs.readFileSync(file);
  const pe = buf.readUInt32LE(0x3c);
  if (buf.toString("latin1", pe, pe + 4) !== "PE\0\0") throw new Error("not a PE file");
  const opt = pe + 24;
  const magic = buf.readUInt16LE(opt);
  const dirs = opt + (magic === 0x20b ? 112 : 96);
  const secEntry = dirs + 4 * 8;           // IMAGE_DIRECTORY_ENTRY_SECURITY
  const off = buf.readUInt32LE(secEntry), size = buf.readUInt32LE(secEntry + 4);
  if (!off || !size) return buf;
  buf.writeUInt32LE(0, secEntry); buf.writeUInt32LE(0, secEntry + 4);
  return off + size >= buf.length - 8 ? buf.subarray(0, off) : buf;
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out;
}

async function download(url, dest) {
  console.log(`Downloading ${url}`);
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  } catch (e) {
    // behind a proxy Node's fetch may fail; curl honours HTTPS_PROXY
    console.log(`  fetch failed (${e.message}), trying curl…`);
    execFileSync("curl", ["-fsSL", "-o", dest, url], { stdio: "inherit" });
  }
}

(async () => {
  const major = Number(VERSION.slice(1).split(".")[0]);
  if (major < 22) throw new Error(`Build with Node 22 or newer (found ${VERSION}).`);
  fs.mkdirSync(DIST, { recursive: true });
  fs.mkdirSync(CACHE, { recursive: true });

  // 1. Windows runtime
  const nodeExe = LINUX ? process.execPath : path.join(CACHE, `node-${VERSION}-win-x64.exe`);
  if (!fs.existsSync(nodeExe)) await download(`https://nodejs.org/dist/${VERSION}/win-x64/node.exe`, nodeExe);

  // 2. SEA blob: server + every file of the display as embedded assets
  const assets = {};
  for (const rel of walk(path.join(ROOT, "public"))) assets[rel] = path.join(ROOT, "public", rel);
  const cfgPath = path.join(DIST, "sea-config.json");
  const blob = path.join(DIST, "sea-prep.blob");
  fs.writeFileSync(cfgPath, JSON.stringify({
    main: path.join(ROOT, "server", "server.js"),
    output: blob,
    disableExperimentalSEAWarning: true,
    useCodeCache: LINUX,   // must be off when building for another OS
    useSnapshot: false,
    assets,
  }, null, 2));
  execFileSync(process.execPath, ["--experimental-sea-config", cfgPath], { stdio: "inherit" });
  console.log(`Embedded ${Object.keys(assets).length} files (TV screen, phone app, race display).`);

  // 3. Inject into a copy of node.exe
  if (LINUX) fs.copyFileSync(nodeExe, EXE);
  else fs.writeFileSync(EXE, stripAuthenticode(nodeExe));
  const { inject } = require("postject");
  await inject(EXE, "NODE_SEA_BLOB", fs.readFileSync(blob), {
    sentinelFuse: "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
  });
  fs.rmSync(blob); fs.rmSync(cfgPath);
  if (LINUX) fs.chmodSync(EXE, 0o755);
  console.log(`\nBuilt ${path.relative(ROOT, EXE)} (${(fs.statSync(EXE).size / 1e6).toFixed(1)} MB, Node ${VERSION})`);
})().catch((e) => { console.error(e); process.exit(1); });

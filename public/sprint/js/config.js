// Runtime configuration. Priority: URL query params > saved settings > defaults.
//   ?source=demo|sse|ws  &url=ws://raspberrypi.local:8765  &duration=60
//   &r1=Alice &r2=Bob  &pmax=800  &autostart=1
const DEFAULTS = {
  source: "demo",        // "demo" | "auto" (live, demo while waiting) | "sse" | "ws"
  url: "",               // SSE: defaults to /events ; WS: e.g. ws://raspberrypi.local:8765
  duration: 60,          // race length in seconds
  r1: "RIDER 1",
  r2: "RIDER 2",
  pmax: 800,             // watts that fill the power bar to 100%
  autostart: false,      // start the countdown as soon as the page loads
  staleMs: 2500,         // no data from a rider for this long => "SIGNAL LOST"
};

const KEY = "neon-sprint-settings";

function readSaved() {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; }
}

export function loadConfig() {
  const cfg = { ...DEFAULTS, ...readSaved() };
  const q = new URLSearchParams(location.search);
  for (const k of Object.keys(DEFAULTS)) {
    if (!q.has(k)) continue;
    const v = q.get(k);
    if (typeof DEFAULTS[k] === "number") cfg[k] = Number(v) || DEFAULTS[k];
    else if (typeof DEFAULTS[k] === "boolean") cfg[k] = v === "1" || v === "true";
    else cfg[k] = v;
  }
  return cfg;
}

export function saveConfig(partial) {
  try {
    const next = { ...readSaved(), ...partial };
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch { /* storage unavailable – settings still apply for this session */ }
}

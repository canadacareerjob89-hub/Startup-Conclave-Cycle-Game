// Canvas renderer: one synthwave "lane" per rider, drawn side by side.
// Everything is procedural (no image assets) so it runs offline on the local box.
import { M_TO_Z } from "./rider3d.js";

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

const Z_NEAR = 0.32;     // closest depth we draw
const Z_FAR = 60;
const DASH_GAP = 2.2;
const GRID_GAP = 1.6;

export const THEMES = [
  { main: "#ff2bd6", soft: "#ff8cec", deep: "#5a0a55", sky: "#2a0750", alt: "#8a2cff" },
  { main: "#19f5e0", soft: "#9dfff5", deep: "#063f4f", sky: "#081d4f", alt: "#2c7bff" },
];

export class Lane {
  constructor(index) {
    this.i = index;
    this.theme = THEMES[index];
    const r = rng(1234 + index * 977);
    this.scroll = 0;        // metres travelled (visual)
    this.phase = r() * TAU; // crank angle
    this.sparks = [];
    this.streaks = [];
    this.stars = Array.from({ length: 70 }, () => ({ x: r(), y: r() * 0.85, s: 0.4 + r() * 1.4, tw: r() * TAU }));
    this.farPeaks = this.makeRidge(r, 16, 0.07, 0.17);
    this.nearPeaks = this.makeRidge(r, 11, 0.04, 0.12);
    this.palms = [];
    for (let k = 0; k < 10; k++) this.palms.push(this.newPalm(r, 1.5 + k * 5.5));
    this.shake = 0;
    this.sparkAcc = 0;
    this.wheel = 0;         // wheel rotation angle
    this.stand = 0;         // 0 seated … 1 sprinting out of the saddle
    this.standTarget = 0;
  }

  makeRidge(r, n, minH, maxH) {
    const pts = [];
    for (let k = 0; k <= n; k++) {
      const x = k / n;
      // keep the valley around the sun lower so the sun reads clearly
      const centerDip = 1 - 0.75 * Math.exp(-Math.pow((x - 0.5) / 0.16, 2));
      pts.push({ x, h: (minH + r() * (maxH - minH)) * centerDip });
    }
    return pts;
  }

  newPalm(r, z) {
    return { z, side: r() < 0.5 ? -1 : 1, off: 0.35 + r() * 1.6, lean: (r() - 0.5) * 0.5, h: 0.9 + r() * 0.5, sway: r() * TAU };
  }

  // ------------------------------------------------------------------ update
  update(dt, st) {
    const ms = st.speed / 3.6;
    this.scroll += ms * dt;
    // crank angle follows cadence (rpm -> rad/s)
    this.phase = (this.phase + (st.cadence / 60) * TAU * dt) % TAU;
    this.wheel = (this.wheel - (ms / 0.34) * dt) % TAU;
    // get out of the saddle on big efforts (with hysteresis so it doesn't flicker)
    if (st.intensity > 0.8) this.standTarget = 1; else if (st.intensity < 0.66) this.standTarget = 0;
    this.stand += (this.standTarget - this.stand) * Math.min(1, dt * 3);

    const dz = ms * M_TO_Z * dt;
    for (const p of this.palms) {
      p.z -= dz;
      if (p.z < Z_NEAR) { Object.assign(p, this.newPalm(Math.random, p.z + 55)); }
    }
    this.palms.sort((a, b) => b.z - a.z);

    // sparks from the rear wheel – more when pushing hard
    const intensity = st.intensity;
    this.sparkAcc += dt * (ms > 0.5 ? 6 + Math.pow(intensity, 2) * 160 : 0);
    while (this.sparkAcc > 1) {
      this.sparkAcc -= 1;
      const side = Math.random() < 0.5 ? -1 : 1;
      this.sparks.push({
        x: side * (0.01 + Math.random() * 0.02), y: 0,
        vx: side * (0.2 + Math.random() * 0.9) * (0.5 + intensity),
        vy: -(0.3 + Math.random() * 1.1) * (0.6 + intensity),
        life: 0.35 + Math.random() * 0.45, age: 0,
        hot: Math.random() < 0.55,
      });
    }
    for (const s of this.sparks) { s.age += dt; s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 3.2 * dt; s.vx *= 0.985; }
    this.sparks = this.sparks.filter((s) => s.age < s.life);

    // speed streaks
    const want = Math.floor(clamp((st.speed - 15) / 40, 0, 1) * 40 + intensity * 25);
    while (this.streaks.length < want) this.streaks.push(this.newStreak());
    if (this.streaks.length > want) this.streaks.length = want;
    for (const s of this.streaks) {
      s.r += dt * (0.6 + ms * 0.12) * s.v;
      if (s.r > 1.6) Object.assign(s, this.newStreak(), { r: 0.15 });
    }

    this.shake = lerp(this.shake, intensity > 0.78 ? (intensity - 0.78) * 14 : 0, Math.min(1, dt * 6));
  }

  newStreak() {
    // avoid the road centre where the rider is
    let a;
    do { a = Math.random() * TAU; } while (Math.sin(a) > 0.25 && Math.abs(Math.cos(a)) < 0.55);
    return { a, r: 0.15 + Math.random() * 1.2, v: 0.6 + Math.random() * 0.9, len: 0.05 + Math.random() * 0.12 };
  }

  // ------------------------------------------------------------------ draw
  draw(ctx, x0, w, h, st, t, contact) {
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, 0, w, h); ctx.clip();

    const sx = (Math.random() - 0.5) * this.shake, sy = (Math.random() - 0.5) * this.shake;
    ctx.translate(sx, sy);

    const hy = h * 0.5;
    const vx = x0 + w / 2;
    const K = w * 0.42;                    // road half-width in px at z=1
    const proj = (z) => 1 / z;
    const Y = (z) => hy + (h - hy) * proj(z);
    const X = (xw, z) => vx + xw * K * proj(z);
    const th = this.theme;

    this.drawSky(ctx, x0, w, hy, t);
    this.drawSun(ctx, vx, hy, w, h, t);
    this.drawMountains(ctx, x0, w, hy, h, this.farPeaks, th.alt, 0.55, "#13063a");
    this.drawMountains(ctx, x0, w, hy, h, this.nearPeaks, th.main, 0.85, "#0c0326");

    // ground
    const g = ctx.createLinearGradient(0, hy, 0, h);
    g.addColorStop(0, "#1a0638"); g.addColorStop(0.35, "#0a0220"); g.addColorStop(1, "#050112");
    ctx.fillStyle = g; ctx.fillRect(x0, hy, w, h - hy);
    this.drawGrid(ctx, x0, w, h, hy, vx, K, Y);
    this.drawRoad(ctx, h, hy, vx, K, X, Y, st);
    this.drawStreaks(ctx, vx, hy, w, h);

    // palms (far to near)
    for (const p of this.palms) {
      if (p.z > 45 || p.z < Z_NEAR + 0.05) continue;
      const s = proj(p.z);
      const fade = clamp((45 - p.z) / 12, 0, 1) * clamp((p.z - 1.3) / 1.6, 0, 1);
      if (fade <= 0.01) continue;
      const xw = p.side * (1.25 + p.off);
      this.drawPalm(ctx, X(xw, p.z), Y(p.z), K * s * 0.95 * p.h, p.side * 0.12 + p.lean * 0.3 + Math.sin(t * 1.3 + p.sway) * 0.03, fade);
    }

    // horizon glow line
    const hg = ctx.createLinearGradient(x0, 0, x0 + w, 0);
    hg.addColorStop(0, hexA(th.main, 0)); hg.addColorStop(0.5, hexA(th.soft, 0.95)); hg.addColorStop(1, hexA(th.main, 0));
    ctx.fillStyle = hg; ctx.fillRect(x0, hy - 1.5, w, 3);

    // our rider is rendered in 3D on top of this canvas; `contact` is its rear-tyre contact point
    const groundY = contact.y, bx = x0 + contact.x;
    const scale = contact.ppm * 1.5; // ≈ rider height in px

    // floor glow under bike
    const fg = ctx.createRadialGradient(bx, groundY, 0, bx, groundY, scale * 0.6);
    fg.addColorStop(0, hexA(th.main, 0.45 + st.intensity * 0.3)); fg.addColorStop(1, hexA(th.main, 0));
    ctx.fillStyle = fg;
    ctx.beginPath(); ctx.ellipse(bx, groundY, scale * 0.6, scale * 0.14, 0, 0, TAU); ctx.fill();

    // light trail behind the wheel while boosting
    if (st.intensity > 0.6) {
      const a = (st.intensity - 0.6) / 0.4;
      const tg = ctx.createLinearGradient(0, groundY, 0, h);
      tg.addColorStop(0, hexA(th.soft, 0.7 * a)); tg.addColorStop(1, hexA(th.main, 0));
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.moveTo(bx - scale * 0.03, groundY - scale * 0.02); ctx.lineTo(bx + scale * 0.03, groundY - scale * 0.02);
      ctx.lineTo(bx + scale * 0.16, h + 5); ctx.lineTo(bx - scale * 0.16, h + 5); ctx.closePath(); ctx.fill();
    }

    this.drawSparks(ctx, bx, groundY, scale);

    ctx.restore();
  }

  drawSky(ctx, x0, w, hy, t) {
    const th = this.theme;
    const g = ctx.createLinearGradient(0, 0, 0, hy);
    g.addColorStop(0, "#05011a"); g.addColorStop(0.55, th.sky); g.addColorStop(1, hexA(th.main, 0.55));
    ctx.fillStyle = g; ctx.fillRect(x0, 0, w, hy + 1);
    for (const s of this.stars) {
      const a = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 2 + s.tw));
      ctx.fillStyle = `rgba(255,255,255,${a * 0.8})`;
      ctx.fillRect(x0 + s.x * w, s.y * hy, s.s, s.s);
    }
  }

  drawSun(ctx, vx, hy, w, h, t) {
    const R = Math.min(w * 0.2, h * 0.26);
    const cy = hy - R * 0.28;
    // halo
    const halo = ctx.createRadialGradient(vx, cy, R * 0.6, vx, cy, R * 2.1);
    halo.addColorStop(0, "rgba(255,80,200,0.35)"); halo.addColorStop(1, "rgba(255,80,200,0)");
    ctx.fillStyle = halo; ctx.fillRect(vx - R * 2.2, cy - R * 2.2, R * 4.4, hy - (cy - R * 2.2));

    ctx.save();
    ctx.beginPath(); ctx.rect(vx - R - 2, cy - R - 2, R * 2 + 4, hy - (cy - R) + 2); ctx.clip();
    const sg = ctx.createLinearGradient(0, cy - R, 0, cy + R);
    sg.addColorStop(0, "#ffe680"); sg.addColorStop(0.45, "#ff5fa8"); sg.addColorStop(1, "#8b2bff");
    ctx.fillStyle = sg;
    ctx.beginPath(); ctx.arc(vx, cy, R, 0, TAU); ctx.fill();
    // retro stripes, drifting downward
    ctx.globalCompositeOperation = "destination-out";
    const scrollS = (t * 0.25) % 1;
    for (let k = 0; k < 9; k++) {
      const f = (k + scrollS) / 9;
      const yy = cy - R * 0.1 + f * R * 1.2;
      const hh = 1 + f * R * 0.09;
      ctx.fillRect(vx - R, yy, R * 2, hh);
    }
    ctx.restore();
  }

  drawMountains(ctx, x0, w, hy, h, peaks, color, alpha, fill) {
    const H = h;
    ctx.beginPath();
    ctx.moveTo(x0, hy);
    for (const p of peaks) ctx.lineTo(x0 + p.x * w, hy - p.h * H);
    ctx.lineTo(x0 + w, hy); ctx.closePath();
    ctx.fillStyle = fill; ctx.fill();
    ctx.save();
    ctx.strokeStyle = hexA(color, alpha);
    ctx.lineWidth = 1.6;
    ctx.shadowColor = color; ctx.shadowBlur = 10;
    ctx.stroke();
    ctx.shadowBlur = 0;
    // wireframe facets
    ctx.strokeStyle = hexA(color, alpha * 0.35);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = 1; k < peaks.length - 1; k++) {
      const p = peaks[k], px = x0 + p.x * w, py = hy - p.h * H;
      const l = peaks[k - 1], r = peaks[k + 1];
      ctx.moveTo(px, py); ctx.lineTo(x0 + ((l.x + p.x) / 2) * w, hy);
      ctx.moveTo(px, py); ctx.lineTo(x0 + ((r.x + p.x) / 2) * w, hy);
      ctx.moveTo(px, py); ctx.lineTo(px + (r.x - p.x) * w * 0.2, py + (hy - py) * 0.55);
    }
    ctx.stroke();
    ctx.restore();
  }

  drawGrid(ctx, x0, w, h, hy, vx, K, Y) {
    const th = this.theme;
    ctx.save();
    ctx.lineWidth = 1.2;
    // receding horizontal lines
    const off = (this.scroll * M_TO_Z) % GRID_GAP;
    for (let z = GRID_GAP - off; z < 34; z += GRID_GAP) {
      if (z < Z_NEAR) continue;
      const y = Y(z);
      const a = clamp(1 - z / 34, 0, 1) * 0.7;
      ctx.strokeStyle = hexA(th.alt, a);
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + w, y); ctx.stroke();
    }
    // converging lines
    const lg = ctx.createLinearGradient(0, hy, 0, h);
    lg.addColorStop(0, hexA(th.alt, 0)); lg.addColorStop(1, hexA(th.alt, 0.75));
    ctx.strokeStyle = lg;
    for (let n = 0; n < 16; n++) {
      const xw = 1.35 + n * 0.75;
      for (const sgn of [-1, 1]) {
        ctx.beginPath(); ctx.moveTo(vx, hy);
        ctx.lineTo(vx + sgn * xw * K / Z_NEAR, Y(Z_NEAR)); ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawRoad(ctx, h, hy, vx, K, X, Y, st) {
    const th = this.theme;
    const zb = Z_NEAR;
    // asphalt
    const rg = ctx.createLinearGradient(0, hy, 0, h);
    rg.addColorStop(0, "#1b1030"); rg.addColorStop(1, "#0b0614");
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.moveTo(vx, hy); ctx.lineTo(X(1.12, zb), Y(zb)); ctx.lineTo(X(-1.12, zb), Y(zb)); ctx.closePath(); ctx.fill();

    // neon road edges
    ctx.save();
    ctx.shadowColor = th.main; ctx.shadowBlur = 18;
    ctx.fillStyle = th.main;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(vx, hy);
      ctx.lineTo(X(s * 1.0, zb), Y(zb));
      ctx.lineTo(X(s * 1.1, zb), Y(zb));
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();

    // scrolling lane dashes
    const off = (this.scroll * M_TO_Z) % DASH_GAP;
    const dashLen = DASH_GAP * 0.5;
    const lanes = [{ x: -0.42, w: 0.04, c: "#ffffff" }, { x: 0.42, w: 0.04, c: "#ffffff" }];
    ctx.save();
    ctx.shadowColor = th.soft; ctx.shadowBlur = 12;
    for (const ln of lanes) {
      ctx.fillStyle = ln.c;
      for (let z = -off; z < 36; z += DASH_GAP) {
        const z1 = Math.max(z, zb), z2 = z + dashLen;
        if (z2 <= zb) continue;
        const a = clamp(1 - z / 36, 0, 1);
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.moveTo(X(ln.x - ln.w, z1), Y(z1)); ctx.lineTo(X(ln.x + ln.w, z1), Y(z1));
        ctx.lineTo(X(ln.x + ln.w, z2), Y(z2)); ctx.lineTo(X(ln.x - ln.w, z2), Y(z2));
        ctx.closePath(); ctx.fill();
      }
    }
    ctx.restore();

    // sheen on the asphalt that pulses with power
    const sg = ctx.createRadialGradient(vx, h, 0, vx, h, K * 1.1);
    sg.addColorStop(0, hexA(th.main, 0.12 + st.intensity * 0.18)); sg.addColorStop(1, hexA(th.main, 0));
    ctx.fillStyle = sg;
    ctx.fillRect(vx - K * 1.2, hy, K * 2.4, h - hy);
  }

  drawStreaks(ctx, vx, hy, w, h) {
    if (!this.streaks.length) return;
    const th = this.theme;
    ctx.save();
    ctx.lineCap = "round";
    const R = Math.max(w, h) * 0.75;
    for (const s of this.streaks) {
      const c = Math.cos(s.a), sn = Math.sin(s.a);
      const r1 = s.r * R, r2 = (s.r + s.len * (1 + s.r)) * R;
      ctx.strokeStyle = hexA(Math.random() < 0.5 ? th.soft : "#ffffff", clamp(s.r * 0.6, 0, 0.55));
      ctx.lineWidth = 1 + s.r * 2.2;
      ctx.beginPath(); ctx.moveTo(vx + c * r1, hy + sn * r1 * 0.75); ctx.lineTo(vx + c * r2, hy + sn * r2 * 0.75); ctx.stroke();
    }
    ctx.restore();
  }

  drawPalm(ctx, x, y, s, lean, alpha) {
    const th = this.theme;
    const H = s * 1.9;
    const tx = x + lean * H, ty = y - H;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = th.main; ctx.shadowColor = th.main; ctx.shadowBlur = Math.min(14, s * 0.15);
    ctx.lineCap = "round";
    // trunk
    ctx.lineWidth = Math.max(1, s * 0.05);
    ctx.beginPath(); ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + lean * H * 0.2, y - H * 0.55, tx, ty); ctx.stroke();
    // trunk rings
    ctx.lineWidth = Math.max(0.6, s * 0.02);
    for (let k = 1; k < 7; k++) {
      const f = k / 7, px = lerp(x, tx, f * f * 0.6 + f * 0.4), py = lerp(y, ty, f);
      ctx.beginPath(); ctx.moveTo(px - s * 0.035, py); ctx.lineTo(px + s * 0.035, py - s * 0.02); ctx.stroke();
    }
    // fronds
    ctx.strokeStyle = th.soft; ctx.lineWidth = Math.max(1, s * 0.035);
    const fr = s * 0.75;
    for (let k = 0; k < 9; k++) {
      const side = k < 4.5 ? -1 : 1;
      const spread = (k % 4.5) / 4.5;                    // 0 = upright, 1 = hanging
      const reach = fr * (0.8 + 0.35 * (1 - Math.abs(spread - 0.5)));
      const ex = tx + side * reach * (0.55 + spread * 0.55);
      const ey = ty - fr * 0.15 + spread * fr * 0.95;
      const cx = tx + side * reach * 0.45, cy = ty - fr * (0.55 - spread * 0.25);
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.quadraticCurveTo(cx, cy, ex, ey); ctx.stroke();
    }
    ctx.fillStyle = th.soft;
    ctx.beginPath(); ctx.arc(tx, ty, Math.max(1, s * 0.04), 0, TAU); ctx.fill();
    ctx.restore();
  }

  drawSparks(ctx, x, y, S) {
    if (!this.sparks.length) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    for (const s of this.sparks) {
      const k = 1 - s.age / s.life;
      const px = x + s.x * S, py = y + s.y * S;
      ctx.strokeStyle = s.hot ? `rgba(255,${180 + 60 * k | 0},80,${k})` : hexA(this.theme.soft, k);
      ctx.lineWidth = 1 + k * 2;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - s.vx * S * 0.03, py - s.vy * S * 0.03); ctx.stroke();
    }
    ctx.restore();
  }
}

// ---------------------------------------------------------------- confetti for the win screen
export class Confetti {
  constructor() { this.p = []; }
  burst(w, h, colors) {
    for (let k = 0; k < 260; k++) {
      this.p.push({
        x: w / 2 + (Math.random() - 0.5) * w * 0.2, y: h * 0.45,
        vx: (Math.random() - 0.5) * w * 1.3, vy: -Math.random() * h * 1.4,
        r: Math.random() * TAU, vr: (Math.random() - 0.5) * 12,
        s: 4 + Math.random() * 8, c: colors[k % colors.length], life: 3 + Math.random() * 2,
      });
    }
  }
  update(dt, h) {
    for (const q of this.p) { q.vy += h * 1.1 * dt; q.vx *= 0.99; q.x += q.vx * dt; q.y += q.vy * dt; q.r += q.vr * dt; q.life -= dt; }
    this.p = this.p.filter((q) => q.life > 0 && q.y < h + 20);
  }
  draw(ctx) {
    for (const q of this.p) {
      ctx.save(); ctx.translate(q.x, q.y); ctx.rotate(q.r);
      ctx.fillStyle = q.c; ctx.globalAlpha = Math.min(1, q.life);
      ctx.fillRect(-q.s / 2, -q.s / 4, q.s, q.s / 2);
      ctx.restore();
    }
  }
}

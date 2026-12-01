// Real-time 3D riders (Three.js), drawn on transparent canvases over the 2D synthwave world.
//
// Each lane has its own scene + camera. The camera sits straight behind the rider at road
// level-ish with zero pitch, so its horizon and vanishing point coincide exactly with the 2D
// road (horizon at half height, vanishing point at lane centre) – riders run dead straight down
// their lane. Bodies are lathed/ellipsoid meshes driven by the IK skeleton in skeleton.js, lit
// with a pink "sunset" back light that casts a shadow toward the viewer, a soft key light on the
// rider's back and neon fill lights from the road edges.

import * as THREE from "../vendor/three.module.min.js";
import { pose, G, WHEEL_R, CRANK } from "./skeleton.js";

export const CAM = { fov: 46, height: 1.5, dist: 3.85 };
const TANH = Math.tan((CAM.fov * Math.PI) / 360);
// how many 2D road depth units correspond to one metre (keeps road scroll in sync with 3D)
export const M_TO_Z = TANH / CAM.height;

const SKIN = ["#c98d6c", "#8a5a3c"];

// skeleton (x right, y up, z forward) -> three (camera looks down -z)
const V = (a, out = new THREE.Vector3()) => out.set(a[0], a[1], -a[2]);

// ---------------------------------------------------------------- textures
function jerseyTexture(theme, number) {
  const c = document.createElement("canvas"); c.width = c.height = 512;
  const g = c.getContext("2d");
  g.fillStyle = theme.main; g.fillRect(0, 0, 512, 512);
  // side panels (u = .25 / .75 are the rider's flanks)
  for (const cx of [128, 384]) {
    const sg = g.createLinearGradient(cx - 90, 0, cx + 90, 0);
    sg.addColorStop(0, "rgba(0,0,0,0)"); sg.addColorStop(0.5, "rgba(10,0,25,0.78)"); sg.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = sg; g.fillRect(cx - 90, 0, 180, 512);
  }
  // shoulder yoke + chevrons
  const yg = g.createLinearGradient(0, 0, 0, 120);
  yg.addColorStop(0, "rgba(255,255,255,0.55)"); yg.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = yg; g.fillRect(0, 0, 512, 120);
  g.strokeStyle = "rgba(255,255,255,0.9)"; g.lineWidth = 7;
  for (const o of [0, 22]) { g.beginPath(); g.moveTo(150, 150 + o); g.lineTo(256, 205 + o); g.lineTo(362, 150 + o); g.stroke(); }
  // race number
  g.fillStyle = "#f8f8ff"; g.fillRect(196, 250, 120, 92);
  g.fillStyle = "#111"; g.font = "bold 76px Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(String(number), 256, 299);
  // rear pockets
  g.fillStyle = "rgba(0,0,0,0.28)"; g.fillRect(150, 420, 212, 92);
  g.strokeStyle = "rgba(0,0,0,0.6)"; g.lineWidth = 4;
  for (const x of [150, 220, 292, 362]) { g.beginPath(); g.moveTo(x, 420); g.lineTo(x, 512); g.stroke(); }
  g.beginPath(); g.moveTo(150, 420); g.lineTo(362, 420); g.stroke();
  // seam texture noise for fabric feel
  g.fillStyle = "rgba(255,255,255,0.04)";
  for (let y = 0; y < 512; y += 4) g.fillRect(0, y, 512, 1);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

function helmetTexture(theme) {
  const c = document.createElement("canvas"); c.width = 512; c.height = 256;
  const g = c.getContext("2d");
  const bg = g.createLinearGradient(0, 0, 0, 256);
  bg.addColorStop(0, "#ffffff"); bg.addColorStop(0.35, theme.soft); bg.addColorStop(1, theme.main);
  g.fillStyle = bg; g.fillRect(0, 0, 512, 256);
  // vents: long dark slots running front-to-back
  g.fillStyle = "#120a1c";
  for (let k = 0; k < 14; k++) {
    const x = (k + 0.5) * (512 / 14);
    g.beginPath(); g.ellipse(x, 120, 9, 70, 0, 0, Math.PI * 2); g.fill();
  }
  g.fillStyle = "#1a1a22"; g.fillRect(0, 226, 512, 30); // rim/retention band
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------- geometry helpers
const UNIT_CYL = new THREE.CylinderGeometry(1, 1, 1, 16, 1).translate(0, 0.5, 0);
const UNIT_SPH = new THREE.SphereGeometry(0.5, 24, 16).translate(0, 0.5, 0);
const BALL = new THREE.SphereGeometry(1, 20, 14);

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _m = new THREE.Matrix4();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _lat = new THREE.Vector3();

// orient a +Y-aligned mesh from a to b, using `lat` as its local +X
function orient(mesh, a, b, lat, sx, sz, lenScale = 1, offset = 0) {
  _y.subVectors(b, a); const L = _y.length() || 1e-4; _y.divideScalar(L);
  _x.copy(lat).addScaledVector(_y, -lat.dot(_y)).normalize();
  _z.crossVectors(_x, _y);
  _m.makeBasis(_x, _y, _z);
  mesh.quaternion.setFromRotationMatrix(_m);
  mesh.position.copy(a).addScaledVector(_y, offset * L);
  mesh.scale.set(sx, L * lenScale, sz);
}

// a limb is a lathe whose radius follows a muscle profile; split into material segments
function profile(pts) {
  return (t) => {
    for (let i = 1; i < pts.length; i++) {
      if (t <= pts[i][0]) { const [t0, r0] = pts[i - 1], [t1, r1] = pts[i]; return r0 + (r1 - r0) * ((t - t0) / (t1 - t0 || 1)); }
    }
    return pts[pts.length - 1][1];
  };
}
function latheSegment(prof, t0, t1, mat, phiStart = 0) {
  const pts = [];
  const n = 10;
  for (let i = 0; i <= n; i++) { const t = t0 + ((t1 - t0) * i) / n; pts.push(new THREE.Vector2(prof(t), i / n)); }
  const m = new THREE.Mesh(new THREE.LatheGeometry(pts, 28, phiStart), mat);
  m.castShadow = true;
  m.userData = { t0, t1 };
  return m;
}

// ---------------------------------------------------------------- one rider + bike
class RiderModel {
  constructor(theme, number, skin, ghost = false) {
    this.root = new THREE.Group();
    const opa = ghost ? { transparent: true, opacity: 0.32, depthWrite: false } : {};
    const std = (o) => new THREE.MeshStandardMaterial({ ...o, ...opa });
    const phy = (o) => new THREE.MeshPhysicalMaterial({ ...o, ...opa });
    const M = this.mats = {
      jersey: phy({ map: jerseyTexture(theme, number), roughness: 0.55, sheen: 0.7, sheenRoughness: 0.4, sheenColor: new THREE.Color(theme.soft) }),
      sleeve: phy({ color: theme.main, roughness: 0.55, sheen: 0.7, sheenColor: new THREE.Color(theme.soft) }),
      shorts: phy({ color: "#121218", roughness: 0.62, sheen: 0.5, sheenRoughness: 0.5, sheenColor: new THREE.Color("#8a8aa0") }),
      band: std({ color: theme.main, emissive: theme.main, emissiveIntensity: 0.9, roughness: 0.4 }),
      skin: std({ color: skin, roughness: 0.5 }),
      sock: std({ color: "#f3f3f8", roughness: 0.85 }),
      shoe: phy({ color: "#f5f5fb", roughness: 0.3, clearcoat: 0.8 }),
      sole: std({ color: "#0c0c10", roughness: 0.6 }),
      glove: std({ color: "#17171d", roughness: 0.7 }),
      helmet: phy({ map: helmetTexture(theme), roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.08, metalness: 0.05 }),
      hair: std({ color: "#1b120c", roughness: 0.9 }),
      carbon: phy({ color: "#15151c", roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.12, metalness: 0.2 }),
      decal: std({ color: theme.main, emissive: theme.main, emissiveIntensity: 1.6, roughness: 0.3 }),
      tyre: std({ color: "#0b0b0e", roughness: 0.92 }),
      rim: phy({ color: "#1b1b24", roughness: 0.25, clearcoat: 1, metalness: 0.3 }),
      metal: std({ color: "#c4c8d4", roughness: 0.28, metalness: 0.9 }),
      black: std({ color: "#202028", roughness: 0.5 }),
      tail: std({ color: "#ff2040", emissive: "#ff2040", emissiveIntensity: 3 }),
      bottle: phy({ color: theme.soft, roughness: 0.2, transmission: ghost ? 0 : 0.2, thickness: 0.02 }),
    };
    this.buildBike(M);
    this.buildBody(M);
    this.root.traverse((o) => { if (o.isMesh) { o.castShadow = !ghost; } });
  }

  // ----- bike: static meshes in bike space, the whole group rolls
  buildBike(M) {
    const bike = this.bike = new THREE.Group();
    this.root.add(bike);
    const tube = (a, b, r, mat) => {
      const m = new THREE.Mesh(UNIT_CYL, mat);
      orient(m, V(a, new THREE.Vector3()), V(b, new THREE.Vector3()), new THREE.Vector3(1, 0, 0), r, r);
      bike.add(m); return m;
    };
    const p = (x, y, z) => [x, y, z];
    const off = (a, dx, dy = 0, dz = 0) => [a[0] + dx, a[1] + dy, a[2] + dz];
    const mixp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

    for (const s of [-1, 1]) {
      tube(off(G.rearHub, s * 0.06), off(G.bb, s * 0.035), 0.011, M.carbon);         // chainstays
      tube(off(G.rearHub, s * 0.06), off(G.seatCluster, s * 0.015), 0.009, M.carbon);// seatstays
      tube(off(G.headBot, s * 0.02), off(G.frontHub, s * 0.05), 0.012, M.carbon);    // fork legs
    }
    tube(G.bb, G.seatCluster, 0.019, M.carbon);
    tube(G.seatCluster, G.headTop, 0.017, M.carbon);
    tube(G.bb, G.headBot, 0.025, M.carbon);
    tube(mixp(G.bb, G.headBot, 0.3), mixp(G.bb, G.headBot, 0.75), 0.0255, M.decal);  // neon down-tube decal
    tube(mixp(G.bb, G.seatCluster, 0.45), mixp(G.bb, G.seatCluster, 0.62), 0.0195, M.decal);
    tube(G.headBot, G.headTop, 0.021, M.carbon);
    tube(G.seatCluster, off(G.saddle, 0, -0.02), 0.0135, M.black);                  // seatpost
    tube(G.headTop, G.stem, 0.016, M.black);                                         // stem
    tube(p(-0.21, 0.9, 1.04), p(0.21, 0.9, 1.04), 0.012, M.black);                  // bar tops
    tube(mixp(G.bb, G.seatCluster, 0.2).map((v, i) => v + [0, 0, 0.055][i]), mixp(G.bb, G.seatCluster, 0.55).map((v, i) => v + [0, 0, 0.055][i]), 0.034, M.bottle);
    // drops
    for (const s of [-1, 1]) {
      const curve = new THREE.QuadraticBezierCurve3(V(p(s * 0.21, 0.9, 1.04)), V(p(s * 0.215, 0.88, 1.16)), V(p(s * 0.21, 0.76, 1.03)));
      const m = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.012, 8), M.black); bike.add(m);
      const hood = new THREE.Mesh(UNIT_SPH, M.black);
      orient(hood, V(p(s * 0.205, 0.9, 1.03)), V(p(s * 0.205, 0.93, 1.1)), new THREE.Vector3(1, 0, 0), 0.03, 0.035);
      bike.add(hood);
    }
    // saddle
    const sad = new THREE.Mesh(UNIT_SPH, M.black);
    orient(sad, V(off(G.saddle, 0, 0, -0.11)), V(off(G.saddle, 0, -0.01, 0.15)), new THREE.Vector3(1, 0, 0), 0.13, 0.045);
    bike.add(sad);
    // tail light
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.02), M.tail);
    tl.position.copy(V(off(mixp(G.seatCluster, G.saddle, 0.4), 0, 0, -0.03))); bike.add(tl);
    this.tailLight = tl;

    // wheels
    const wheel = (hub, rear) => {
      const g = new THREE.Group(); g.position.copy(V(hub));
      const spin = new THREE.Group(); g.add(spin);
      const tyre = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R - 0.014, 0.014, 12, 64).rotateY(Math.PI / 2), M.tyre);
      const outer = new THREE.Mesh(new THREE.CylinderGeometry(WHEEL_R - 0.026, WHEEL_R - 0.026, 0.022, 64, 1, true).rotateZ(Math.PI / 2), M.rim);
      spin.add(tyre, outer);
      for (const s of [-1, 1]) {
        const side = new THREE.Mesh(new THREE.RingGeometry(WHEEL_R - 0.075, WHEEL_R - 0.026, 64).rotateY(Math.PI / 2), M.rim);
        side.material.side = THREE.DoubleSide; side.position.x = s * 0.011; spin.add(side);
        const glow = new THREE.Mesh(new THREE.RingGeometry(WHEEL_R - 0.05, WHEEL_R - 0.043, 64).rotateY(Math.PI / 2), M.decal);
        glow.position.x = s * 0.0115; spin.add(glow);
      }
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2, s = i % 2 ? 1 : -1;
        const sp = new THREE.Mesh(UNIT_CYL, M.metal);
        orient(sp, new THREE.Vector3(s * 0.03, 0, 0), new THREE.Vector3(0, Math.cos(a) * (WHEEL_R - 0.07), Math.sin(a) * (WHEEL_R - 0.07)), new THREE.Vector3(1, 0, 0), 0.0012, 0.0012);
        spin.add(sp);
      }
      const hubM = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.1, 16).rotateZ(Math.PI / 2), M.metal); spin.add(hubM);
      if (rear) {
        const cas = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.03, 24).rotateZ(Math.PI / 2), M.metal);
        cas.position.x = 0.045; g.add(cas);
      }
      bike.add(g);
      return spin;
    };
    this.rearSpin = wheel(G.rearHub, true);
    this.frontSpin = wheel(G.frontHub, false);

    // crankset
    const crank = this.crank = new THREE.Group(); crank.position.copy(V(G.bb)); bike.add(crank);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.007, 8, 48).rotateY(Math.PI / 2), M.metal); ring.position.x = 0.07; crank.add(ring);
    const spider = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.01, 16).rotateZ(Math.PI / 2), M.black); spider.position.x = 0.07; crank.add(spider);
    this.pedals = [];
    for (const s of [1, -1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.014, CRANK, 0.026).translate(0, (s * CRANK) / 2, 0), M.black);
      arm.position.x = s * 0.085; crank.add(arm);
      const ped = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.014, 0.075), M.black);
      ped.position.set(s * 0.115, s * CRANK, 0); crank.add(ped); this.pedals.push(ped);
    }
    // chain (top run)
    tube(off(G.bb, 0.07, 0.1, 0), off(G.rearHub, 0.05, 0.05, 0), 0.004, M.metal);
    tube(off(G.bb, 0.07, -0.1, 0), off(G.rearHub, 0.05, -0.05, 0), 0.004, M.metal);
  }

  // ----- body: meshes re-oriented every frame from the IK skeleton
  buildBody(M) {
    const add = (m) => { this.root.add(m); return m; };
    const thigh = profile([[0, 0.09], [0.25, 0.086], [0.55, 0.076], [0.85, 0.06], [1, 0.053]]);
    const calf = profile([[0, 0.05], [0.15, 0.056], [0.33, 0.063], [0.6, 0.047], [0.82, 0.034], [1, 0.031]]);
    const upper = profile([[0, 0.058], [0.4, 0.052], [1, 0.042]]);
    const fore = profile([[0, 0.043], [0.3, 0.044], [0.8, 0.03], [1, 0.029]]);
    const segs = (prof, parts) => parts.map(([t0, t1, mat]) => add(latheSegment(prof, t0, t1, mat)));

    this.legs = [0, 1].map(() => ({
      thigh: segs(thigh, [[0, 0.8, M.shorts], [0.8, 0.85, M.band], [0.85, 1, M.skin]]),
      calf: segs(calf, [[0, 0.74, M.skin], [0.74, 1, M.sock]]),
      hip: add(new THREE.Mesh(BALL, M.shorts)),
      knee: add(new THREE.Mesh(BALL, M.skin)),
      ankle: add(new THREE.Mesh(BALL, M.sock)),
      shoe: add(new THREE.Mesh(UNIT_SPH, M.shoe)),
      sole: add(new THREE.Mesh(UNIT_SPH, M.sole)),
    }));
    this.arms = [0, 1].map(() => ({
      upper: segs(upper, [[0, 0.6, M.sleeve], [0.6, 1, M.skin]]),
      fore: segs(fore, [[0, 0.78, M.skin], [0.78, 1, M.glove]]),
      delt: add(new THREE.Mesh(BALL, M.sleeve)),
      elbow: add(new THREE.Mesh(BALL, M.skin)),
      hand: add(new THREE.Mesh(BALL, M.glove)),
    }));
    // torso: lathe with an elliptical cross-section, seam at the chest so the number sits on the back
    const torso = profile([[0, 0.1], [0.05, 0.142], [0.14, 0.152], [0.35, 0.152], [0.62, 0.176], [0.8, 0.19], [0.9, 0.18], [0.97, 0.13], [1, 0.07]]);
    this.torso = add(latheSegment(torso, 0, 1, M.jersey, Math.PI));
    this.glutes = add(new THREE.Mesh(BALL, M.shorts));
    this.neck = add(new THREE.Mesh(UNIT_CYL, M.skin));
    this.head = add(new THREE.Mesh(BALL, M.skin));
    this.hair = add(new THREE.Mesh(BALL, M.hair));
    this.helmet = add(new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24, 0, Math.PI * 2, 0, Math.PI * 0.56), M.helmet));
  }

  update(o) {
    const ps = pose(o);
    this.bike.rotation.z = ps.bikeRoll;
    this.crank.rotation.x = -o.phase;
    for (const p of this.pedals) p.rotation.x = o.phase;
    this.rearSpin.rotation.x = o.wheel;
    this.frontSpin.rotation.x = o.wheel;
    this.mats.tail.emissiveIntensity = 2 + 1.5 * Math.sin(o.phase * 3);

    _lat.set(Math.cos(ps.bodyRoll), Math.sin(ps.bodyRoll), 0);
    const T = (a) => V(a, new THREE.Vector3());
    const setSegs = (meshes, a, b) => { for (const m of meshes) orient(m, a, b, _lat, 1, 1, m.userData.t1 - m.userData.t0, m.userData.t0); };
    const ball = (m, p, r) => { m.position.copy(p); m.scale.setScalar(r); };

    [ps.legR, ps.legL].forEach((L, i) => {
      const parts = this.legs[i];
      const hip = T(L.hip), knee = T(L.knee), ank = T(L.ank), heel = T(L.heel), toe = T(L.toe);
      setSegs(parts.thigh, hip, knee);
      setSegs(parts.calf, knee, ank);
      ball(parts.hip, hip, 0.07); ball(parts.knee, knee, 0.054); ball(parts.ankle, ank, 0.033);
      orient(parts.shoe, heel.clone().add(_a.set(0, 0.01, 0)), toe, _lat, 0.085, 0.075, 1.15, -0.08);
      orient(parts.sole, heel.clone().add(_a.set(0, -0.012, 0)), toe.clone().add(_b.set(0, -0.012, 0)), _lat, 0.09, 0.03, 1.15, -0.08);
    });
    [ps.armR, ps.armL].forEach((A, i) => {
      const parts = this.arms[i];
      const sh = T(A.sh), el = T(A.elbow), hd = T(A.hand);
      setSegs(parts.upper, sh, el); setSegs(parts.fore, el, hd);
      ball(parts.delt, sh, 0.062); ball(parts.elbow, el, 0.043); ball(parts.hand, hd, 0.04);
    });

    const pel = T(ps.pelvisC);
    const shC = T(ps.shR).add(T(ps.shL)).multiplyScalar(0.5);
    // torso: from just below the pelvis up past the shoulders, flattened front-to-back
    const base = pel.clone().lerp(shC, -0.16);
    const top = pel.clone().lerp(shC, 1.1);
    orient(this.torso, base, top, _lat, 1.05, 0.68);
    // glutes / bib shorts seat
    // pelvis in bib shorts: one smooth ellipsoid aligned with the torso, covering both hip joints
    this.glutes.quaternion.copy(this.torso.quaternion);
    this.glutes.position.copy(pel).add(_a.set(0, -0.01, 0.03));
    this.glutes.scale.set(0.168, 0.13, 0.125);
    // neck, head, helmet
    const head = T(ps.head);
    orient(this.neck, shC.clone().lerp(top, 0.6), head, _lat, 0.05, 0.05);
    ball(this.head, head, 0.098);
    ball(this.hair, head.clone().add(_a.set(0, 0.01, 0.025)), 0.096);
    this.helmet.position.copy(head).add(_a.set(0, 0.018, 0.012));
    this.helmet.scale.set(0.132, 0.12, 0.16);
    this.helmet.rotation.set(-0.35, 0, ps.bodyRoll);
  }
}

// ---------------------------------------------------------------- per-lane renderer
class LaneView {
  constructor(index, theme, container, before) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = `rider3d r${index + 1}`;
    container.insertBefore(this.canvas, before);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(CAM.fov, 1, 0.1, 200);
    this.camera.position.set(0, CAM.height, CAM.dist);
    this.camera.lookAt(0, CAM.height, -100); // zero pitch: horizon at mid-height, like the 2D road

    scene.add(new THREE.HemisphereLight("#bfa8ff", "#2a0a3a", 1.0));
    const key = new THREE.DirectionalLight("#ffe6f4", 2.0); key.position.set(1.4, 3.4, 5); scene.add(key);
    const sun = this.sun = new THREE.DirectionalLight("#ff86cf", 3.2);
    sun.position.set(0.6, 1.6, -9); sun.target.position.set(0, 0.6, 0.5);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -1.6, right: 1.6, top: 2.2, bottom: -1.2, near: 2, far: 18 });
    sun.shadow.bias = -0.0005; sun.shadow.radius = 4;
    scene.add(sun, sun.target);
    for (const s of [-1, 1]) {
      const edge = new THREE.PointLight(theme.main, 5, 6, 2); edge.position.set(s * 1.1, 0.25, -0.6); scene.add(edge);
    }
    this.under = new THREE.PointLight(theme.main, 2, 3, 2); this.under.position.set(0, 0.08, 0.7); scene.add(this.under);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(8, 30).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ color: "#060010", opacity: 0.6 }));
    ground.position.z = -8; ground.receiveShadow = true; scene.add(ground);

    this.rider = new RiderModel(theme, index + 1, SKIN[index]);
    scene.add(this.rider.root);
    this.ghost = null;
  }

  setGhost(theme, number, skin) {
    this.ghost = new RiderModel(theme, number, skin, true);
    this.scene.add(this.ghost.root);
  }

  resize(w, h, dpr) {
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}

export class RiderRenderer {
  constructor(container, before, themes) {
    this.lanes = themes.map((th, i) => new LaneView(i, th, container, before));
    this.lanes[0].setGhost(themes[1], 2, SKIN[1]);
    this.lanes[1].setGhost(themes[0], 1, SKIN[0]);
    this._p = new THREE.Vector3();
  }

  resize(halfW, h, dpr) { for (const l of this.lanes) l.resize(halfW, h, dpr); this.w = halfW; this.h = h; }

  // quality 0 = full, 1 = smaller/cheaper shadows, 2+ = no real-time shadows (the biggest saving on weak graphics cards)
  setQuality(level) {
    for (const l of this.lanes) {
      const sh = l.sun.shadow;
      if (level >= 1) {
        sh.mapSize.set(1024, 1024);
        if (sh.map) { sh.map.dispose(); sh.map = null; }
        l.renderer.shadowMap.type = THREE.PCFShadowMap;
      }
      if (level >= 2 && l.renderer.shadowMap.enabled) {
        l.renderer.shadowMap.enabled = false;
        l.scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((m) => { m.needsUpdate = true; }); });
      }
    }
  }

  // o: { phase, lean, intensity, stand, wheel, lead (-1..1), ghost: null | { gapM, phase, wheel } }
  // returns the rear-tyre contact point in lane pixels + pixels-per-metre there (for 2D sparks etc.)
  render(i, o) {
    const L = this.lanes[i];
    const z = -o.lead * 0.8; // leader eases forward up the road
    L.rider.root.position.set(0, 0, z);
    L.rider.update(o);
    L.under.intensity = 1.5 + o.intensity * 5;

    const g = o.ghost;
    if (L.ghost) {
      const show = g && g.gapM > 1.5 && g.gapM < 90;
      L.ghost.root.visible = !!show;
      if (show) {
        L.ghost.root.position.set(0.32, 0, z - g.gapM);
        L.ghost.update({ phase: g.phase, lean: 0, intensity: 0.4, stand: 0, wheel: g.wheel });
      }
    }
    L.renderer.render(L.scene, L.camera);

    const p = this._p.set(0, 0, z).project(L.camera);
    const dist = CAM.dist - z;
    return { x: (p.x + 1) / 2 * this.w, y: (1 - p.y) / 2 * this.h, ppm: (this.h / 2) / (dist * TANH) };
  }
}

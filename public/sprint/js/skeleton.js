// Rider + road-bike skeleton in metres (x = right, y = up, z = forward, origin = rear tyre
// contact patch). Pedals follow the crank angle; knees and elbows are solved with two-bone IK.
// Above ~80% of max power the rider stands out of the saddle and rocks the bike like a sprinter.
// Pure maths – rendered in 3D by rider3d.js.

// ---------------------------------------------------------------- tiny vec3 helpers
const v = (x, y, z) => [x, y, z];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => mul(a, 1 / (len(a) || 1));
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// roll around the line where the tyres touch the road (the z axis)
const roll = (p, a) => {
  const c = Math.cos(a), s = Math.sin(a);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]];
};

// Two-bone IK: joint between `a` and `c`, bent toward `hint`.
function ik(a, c, l1, l2, hint) {
  const d = sub(c, a);
  const L = Math.min(Math.max(len(d), Math.abs(l1 - l2) + 1e-3), l1 + l2 - 1e-3);
  const dn = norm(d);
  const along = (l1 * l1 - l2 * l2 + L * L) / (2 * L);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const n = norm(sub(hint, mul(dn, dot(hint, dn))));
  return add(add(a, mul(dn, along)), mul(n, h));
}

// ---------------------------------------------------------------- bike geometry (metres)
export const WHEEL_R = 0.34;
export const G = {
  rearHub: v(0, WHEEL_R, 0),
  frontHub: v(0, WHEEL_R, 0.99),
  bb: v(0, 0.27, 0.41),
  seatCluster: v(0, 0.78, 0.27),
  saddle: v(0, 0.93, 0.22),
  headTop: v(0, 0.86, 0.9),
  headBot: v(0, 0.7, 0.93),
  stem: v(0, 0.9, 1.02),
};
export const CRANK = 0.17;
const THIGH = 0.44, SHIN = 0.45, UPPER_ARM = 0.29, FOREARM = 0.3;

// ---------------------------------------------------------------- pose
export function pose(o) {
  const st = o.stand;                       // 0 seated … 1 out of the saddle
  const th = o.phase;                       // right crank angle, 0 = top, + = forward
  // bike rocks under a standing sprinter, opposite to the pushing leg
  const bikeRoll = o.lean + Math.sin(th) * (0.025 + 0.13 * st);
  const bodyRoll = o.lean * 0.6 - Math.sin(th) * (0.012 + 0.05 * st);
  const B = (p) => roll(p, bikeRoll);
  const R = (p) => roll(p, bodyRoll);
  const effort = o.intensity;

  // pedals (attached to the bike)
  const pedal = (side) => {
    const a = th + (side > 0 ? 0 : Math.PI);
    return B(add(G.bb, v(side * 0.105, CRANK * Math.cos(a), CRANK * Math.sin(a))));
  };
  const pedR = pedal(1), pedL = pedal(-1);

  // pelvis: on the saddle, or up and forward over the cranks when sprinting
  const bob = Math.cos(th * 2) * 0.008 * (1 + 3 * st);
  const pelvisC = mix(v(0, 1.0, 0.2), v(0, 1.1, 0.42), st);
  pelvisC[1] += bob;
  const hipR = R(add(pelvisC, v(0.09, 0, 0))), hipL = R(add(pelvisC, v(-0.09, 0, 0)));

  // shoulders/head – lower and longer when pushing hard
  const crouch = effort * 0.05;
  const shoulderC = mix(v(0, 1.31 - crouch, 0.66 + crouch), v(0, 1.36, 0.8), st);
  shoulderC[1] += bob * 0.6;
  const shR = R(add(shoulderC, v(0.19, Math.sin(th) * 0.01, 0)));
  const shL = R(add(shoulderC, v(-0.19, -Math.sin(th) * 0.01, 0)));
  const head = R(add(shoulderC, v(0, 0.105 - effort * 0.025, 0.16)));

  // hands on the hoods
  const handR = B(v(0.2, 0.9, 1.05)), handL = B(v(-0.2, 0.9, 1.05));

  // legs: ankle slightly behind/above the pedal spindle, with a touch of "ankling"
  const leg = (hip, ped, side, a) => {
    const ank = add(ped, v(0, 0.075, -0.055 + Math.sin(a) * 0.015));
    const knee = ik(hip, ank, THIGH, SHIN, v(side * 0.18, 0.25, 1));
    const heel = add(ank, v(0, -0.06, -0.06));
    const toe = add(ped, v(0, -0.01, 0.11));
    return { hip, knee, ank, heel, toe, ped };
  };
  const legR = leg(hipR, pedR, 1, th), legL = leg(hipL, pedL, -1, th + Math.PI);

  const arm = (sh, hand, side) => ({ sh, hand, elbow: ik(sh, hand, UPPER_ARM, FOREARM, v(side * 0.4, -0.7, 0.35)) });

  return {
    B, bikeRoll, bodyRoll, legR, legL,
    armR: arm(shR, handR, 1), armL: arm(shL, handL, -1),
    pelvisC: R(pelvisC), hipR, hipL, shR, shL, head,
    bb: B(G.bb),
  };
}


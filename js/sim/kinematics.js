/* GENERATED from SimBot 5d0d09b by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/kinematics.js.
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  module.exports = S;
}

// Forward and inverse kinematics for FANUC six-axis arms.
//
// Link geometry comes from the ROS-Industrial descriptions (ros-industrial/
// fanuc, BSD-3-Clause; see models/LICENSE-ros-industrial). The built-in
// M-900iB/700 is fanuc_m900ib_support/urdf/m900ib700_macro.xacro, and it
// reproduces the published 2832 mm reach when measured from the J1 axis to
// the wrist centre, which is how FANUC specifies it. The rest arrive through
// loadLibrary from models/library.json.
//
// Two FANUC conventions matter and both are easy to get silently wrong:
//
//   1. J2/J3 coupling. The pendant reports J3 against world, not against the
//      upper arm, so the model's elbow angle is J3m = J3 + J2. (ROS-Industrial
//      calls this J23_factor = +1.) Sanity check: hold J3 at 0 on the pendant,
//      jog J2, and the forearm stays horizontal -- which is what the real arm
//      does.
//
//   2. W/P/R are fixed-axis angles composed Rz(R)*Ry(P)*Rx(W). Not Euler ZYX,
//      not moving-axis roll-pitch-yaw.
//
// All lengths are millimetres, all angles degrees at the public boundary.
// Internals use radians.

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

// The robots this file knows. The M-900iB/700 is built in; every other one
// comes from the robot library (models/library.json, made by
// tools/import_ros.mjs from the ROS-Industrial FANUC descriptions) once
// loadLibrary has been handed it.
//
// All the robots the solver takes share one kinematic layout -- J1 offset,
// upper arm, a short J3-to-J4 step, forearm, spherical wrist -- and the same
// axis directions and J2/J3 coupling, so only six numbers change:
//   d1 base plate up to the J2 axis   a1 J1 axis out to the J2 axis
//   a2 upper arm, J2 to J3            d4 J3 up to the J4 axis
//   a3 forearm, J4 to wrist centre    d6 wrist centre to faceplate
// Limits are travel in degrees; speeds are axis limits in degrees per second.
// Both are the model's datasheet values, and a backup's SYMOTN.VA replaces
// them with that controller's own (useControllerLimits).
const MODELS = {
  'M-900iB/700': {
    name: 'M-900iB/700',
    family: 'M-900iB',
    rated: 700,
    solver: 'ok',
    // ROS-Industrial fanuc_m900ib_support (m900ib700_macro.xacro). Measured
    // from the J1 axis to the wrist centre it gives the published 2832 mm.
    geom: { d1: 940, a1: 410, a2: 1120, d4: 250, a3: 1285, d6: 300 },
    // Totals match the datasheet (J1 360, J2 154, J3 160, J4 720, J5 244, J6 720).
    limits: [[-180, 180], [-64, 90], [-130, 30], [-360, 360], [-122, 122], [-360, 360]],
    // J2 + J3 (see j23Of), from $PARAM2_GRP[1].$J23LWLIM_DF / $J23UPLIM_DF in
    // two M-900iB/700 backups, which both say -70 to 70.
    j23: [-70, 70],
    speeds: [80, 80, 80, 100, 100, 160],
    urdf: null,
  },

  // Not from ROS-Industrial: that repository stops at the M-20iB and has no
  // M-20iD package at all, so this one is written out by hand. The numbers
  // are not off a datasheet either -- they are the robot's own, read from
  // $MRR_GRP[1].$DH_A and $DH_D in a controller backup, which beats a
  // datasheet because it is what the controller itself solves with.
  //
  //   $DH_A    = [75, 840, 215, 0, 0, 0]
  //   $DH_D    = [0, 0, 0, -890, 0, -90]
  //
  // FANUC's third link length is SimBot's d4 (the J3-to-J4 step) and its
  // fourth and sixth offsets are a3 and d6, sign dropped: this chain runs
  // out along +X where FANUC's runs back. Checked against that backup's
  // CURPOS -- joints 10/-10/-55/-90/90/-55 through UTOOL 1 land on the
  // recorded world position to under a hundredth of a millimetre.
  //
  // Reach to the wrist centre comes out at 1818 mm against a published
  // 1831 mm. The gap is the same kind the M-900iB above shows and is in how
  // FANUC measures the figure, not in the chain -- CURPOS settles that.
  //
  // The arm draws as plain shapes: there are no meshes for it anywhere, and
  // inventing some would misdraw the one thing a picture is good for.
  'M-20iD/25': {
    name: 'M-20iD/25',
    family: 'M-20iD',
    rated: 25,
    solver: 'ok',
    geom: { d1: 425, a1: 75, a2: 840, d4: 215, a3: 890, d6: 90 },
    // d1 is the only one of the six that no backup pins down: it cancels out
    // of fk, which works from FANUC world (the J1 axis at the J2 height), so
    // it moves the floor under the arm and nothing else. 425 mm is the
    // M-20iD/35's, which shares this arm bone for bone -- same a1, a2, d4
    // and a3 -- in rpiRobotics/Safe-Energetics' fanuc_m20id35_support.
    //
    // Travel and speed are the model defaults ($LOWERLIMSDF / $UPPERLIMSDF
    // and $PARAM_GROUP[1].$JNTVELLIM). A backup replaces both with its own
    // controller's, so a cell that has tightened an axis still reads right.
    limits: [[-170, 170], [-100, 160], [-190, 268.4], [-200, 200], [-140, 140], [-270, 270]],
    // J2 + J3, from $PARAM2_GRP[1].$J23LWLIM_DF / $J23UPLIM_DF: four
    // M-20iD/25 backups from three cells, all -90 to 220.
    j23: [-90, 220],
    speeds: [210, 210, 265, 420, 420, 720],
    urdf: null,
    // No URDF, so no second chain for the library test to check this one
    // against, and no ROS base height to agree with.
    world: null,
  },
};

const DEFAULT_MODEL = 'M-900iB/700';

// Library entries arrive with ROS's own idea of each robot. A limit or speed
// the description leaves out is filled with something that never binds,
// rather than a guess that might.
function loadLibrary(lib) {
  if (!lib || !lib.models) return 0;
  let n = 0;
  for (const [name, m] of Object.entries(lib.models)) {
    const builtin = MODELS[name];
    MODELS[name] = {
      name,
      family: builtin ? builtin.family : null,
      rated: builtin ? builtin.rated : null,
      solver: m.solver,
      geom: m.geom,
      // The built-in M-900iB keeps the datasheet totals it has always had.
      limits: builtin ? builtin.limits
        : m.limits.map((l) => (l ? l.slice() : [-360, 360])),
      // ROS has no J2/J3 interference limit, so a library robot has none until
      // its own controller's SYMOTN.VA supplies one. Not guessed.
      j23: builtin ? builtin.j23 : null,
      speeds: builtin ? builtin.speeds : m.speeds.map((v) => v || 360),
      world: m.world,
      urdf: { joints: m.joints, visuals: m.visuals },
      source: m.source,
    };
    n++;
  }
  if (MODEL.key && MODELS[MODEL.key]) MODEL.urdf = MODELS[MODEL.key].urdf;
  return n;
}

// The live values. Every module imports these objects once, so a model change
// rewrites them in place rather than replacing them.
const GEOM = { ...MODELS[DEFAULT_MODEL].geom };
const LIMITS = MODELS[DEFAULT_MODEL].limits.map((l) => l.slice());
const SPEEDS = MODELS[DEFAULT_MODEL].speeds.slice();

// The J2/J3 interference limit in force: [lo, hi] on J2 + J3, or null when
// this robot has none (or none is known). See j23Of.
const J23 = { range: MODELS[DEFAULT_MODEL].j23.slice() };

// What is being drawn right now. A backup can disagree with it, and says so.
// `scale` is the reach relative to the M-900iB, for sizing markers and axes.
// `limitsFrom` says whose limits are in force: the model's datasheet, or the
// controller's own from SYMOTN.VA.
const MODEL = {
  key: DEFAULT_MODEL,
  name: MODELS[DEFAULT_MODEL].name,
  family: MODELS[DEFAULT_MODEL].family,
  rated: MODELS[DEFAULT_MODEL].rated,
  urdf: null,
  scale: 1,
  limitsFrom: 'model',
};

// Names compared the way people write them: case, spaces and punctuation
// do not matter, so "LR Mate 200iD/7L" and "LRMATE200ID7L" agree.
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Which of MODELS a backup's SYMOTN.VA describes, or null when none does.
// By the full name: an LR Mate 200iD/7L is an LR Mate 200iD with a longer
// arm, and drawing it as the short one would be quietly wrong. A single
// trailing letter on the controller's name (M-900iB/700E) is the same arm.
// The key may name a robot the solver cannot take (MODELS[key].solver says
// why); it is still the right answer to "which robot is this".
function modelFor(spec) {
  if (!spec) return null;
  const name = norm(spec.robot);
  if (name) {
    // Exact first: "LR Mate 200iD" is a robot of its own, not an LR Mate 200i
    // with a letter on the end.
    for (const key of Object.keys(MODELS)) if (norm(key) === name) return key;
    for (const key of Object.keys(MODELS)) {
      const k = norm(key);
      if (name.length === k.length + 1 && name.startsWith(k) && /[a-z]$/.test(name)) return key;
    }
    return null;
  }
  // No name, only the family and rating: enough for the built-in robot.
  for (const [key, m] of Object.entries(MODELS)) {
    if (m.family && spec.model === m.family && (!spec.rated || spec.rated === m.rated)) return key;
  }
  return null;
}

const canSimulate = (key) => !!(MODELS[key] && MODELS[key].solver === 'ok' && MODELS[key].geom);

const reachOf = (g) => g.a1 + Math.hypot(g.a2 + g.a3, g.d4);

// Switch the live model. Returns true when it changed (or, with `force`,
// when it was reapplied -- which also puts back the model's own limits after
// a controller's). A robot the solver cannot take is refused: drawing it with
// another arm's maths would put every point in the wrong place while looking
// right.
function setModel(key, force = false) {
  const m = MODELS[key];
  if (!canSimulate(key) || (MODEL.key === key && !force)) return false;
  Object.assign(GEOM, m.geom);
  m.limits.forEach((l, i) => { LIMITS[i][0] = l[0]; LIMITS[i][1] = l[1]; });
  m.speeds.forEach((v, i) => { SPEEDS[i] = v; });
  J23.range = m.j23 ? m.j23.slice() : null;
  Object.assign(MODEL, {
    key, name: m.name, family: m.family, rated: m.rated, urdf: m.urdf,
    scale: reachOf(m.geom) / reachOf(MODELS[DEFAULT_MODEL].geom),
    limitsFrom: 'model',
  });
  A3_EFF = Math.hypot(GEOM.a3, GEOM.d4);
  THETA_OFF = Math.atan2(GEOM.a3, GEOM.d4);
  return true;
}

// The controller knows its own travel and speed better than any datasheet:
// a cell may have narrowed an axis, and ROS's J3 range is not always the
// pendant's (the LR Mate 200iD's description says -70..205, the controller
// -140.21..280). So when SYMOTN.VA names the robot being drawn, its limits
// are the ones in force. Returns true when anything was applied.
function useControllerLimits(spec) {
  if (!spec || modelFor(spec) !== MODEL.key) return false;
  const lim = spec.limits || spec.defaults;
  if (!lim || lim.length !== 6) return false;
  lim.forEach(([lo, hi], i) => { LIMITS[i][0] = lo; LIMITS[i][1] = hi; });
  if (Array.isArray(spec.speeds) && spec.speeds.length === 6 && spec.speeds.every((v) => v > 0)) {
    spec.speeds.forEach((v, i) => { SPEEDS[i] = v; });
  }
  // Only when the file printed the fields: an older or trimmed SYMOTN.VA
  // without them says nothing, which is not the same as saying "none".
  if (spec.j23 !== undefined) J23.range = spec.j23 ? spec.j23.slice() : null;
  MODEL.limitsFrom = 'controller';
  return true;
}

const AXIS = (i) => `J${i + 1}`;

// Compare a backup's own account of its robot with the one modelled here.
// `spec` is what parseSymotn returned.
//
// Problems are things that make what is drawn wrong. Notes are true and worth
// knowing but do not: a cell that has tightened an axis is still this robot.
function compareModel(spec) {
  const problems = [];
  const notes = [];
  if (!spec) return { ok: true, problems, notes };

  const key = modelFor(spec);
  const named = spec.robot || spec.model;
  if (key && key !== MODEL.key && !canSimulate(key)) {
    problems.push(`This backup is for a ${named}. It is in the robot library, but SimBot cannot simulate it: ${MODELS[key].solver}. Everything drawn here is a ${MODEL.name}.`);
  } else if (key && key !== MODEL.key) {
    problems.push(`This backup is for a ${named}. Everything drawn here is a ${MODEL.name}: the arm, its reach and its travel limits are all the wrong robot's.`);
  } else if (!key && spec.model && MODEL.family && spec.model === MODEL.family && spec.rated && spec.rated !== MODEL.rated) {
    // Same family, different variant -- the arm looks right and the reach is
    // wrong, which is harder to notice than a different robot entirely.
    problems.push(`This backup is for a ${named} rated ${spec.rated} kg, but this app models the ${MODEL.rated} kg variant. Same family, different reach.`);
  } else if (!key) {
    problems.push(`This backup is for a ${named}, which is not in the robot library. Everything drawn here is a ${MODEL.name}: the arm, its reach and its travel limits are all the wrong robot's.`);
  }

  // The limits decide every reachable / past-a-limit / out-of-reach answer the
  // app gives, so a disagreement is reported axis by axis rather than as a
  // single unhelpful "limits differ".
  const theirs = spec.defaults || spec.limits;
  if (theirs) {
    const off = [];
    theirs.forEach(([lo, hi], i) => {
      const [mlo, mhi] = LIMITS[i];
      if (Math.abs(lo - mlo) > 0.5 || Math.abs(hi - mhi) > 0.5) {
        off.push(`${AXIS(i)} ${lo} to ${hi} (modelled as ${mlo} to ${mhi})`);
      }
    });
    const mine = MODELS[MODEL.key] && MODELS[MODEL.key].j23;
    if (mine && spec.j23 && (Math.abs(spec.j23[0] - mine[0]) > 0.5 || Math.abs(spec.j23[1] - mine[1]) > 0.5)) {
      off.push(`J2+J3 ${spec.j23[0]} to ${spec.j23[1]} (modelled as ${mine[0]} to ${mine[1]})`);
    }
    if (off.length) {
      problems.push(`Travel limits differ from the model: ${off.join('; ')}.`);
    }
  }

  // A cell may restrict an axis below the model's default. That is a fact
  // about this installation rather than a disagreement, but it changes what
  // counts as reachable here and is not written down anywhere else.
  if (spec.limits && spec.defaults) {
    const tight = [];
    spec.limits.forEach(([lo, hi], i) => {
      const [dlo, dhi] = spec.defaults[i];
      if (lo - dlo > 0.5 || dhi - hi > 0.5) {
        tight.push(`${AXIS(i)} to ${lo}..${hi}`);
      }
    });
    if (tight.length) {
      notes.push(`This cell restricts ${tight.join(', ')}, tighter than the model allows. Reachability here is still judged against the model's full travel.`);
    }
  }

  return { ok: !problems.length, problems, notes };
}

const J23_FACTOR = 1;

// Wrist-centre offset inside the J3 frame: (a3, 0, d4). Precomputed because
// both FK and IK need its length and angle.
let A3_EFF = Math.hypot(GEOM.a3, GEOM.d4);
let THETA_OFF = Math.atan2(GEOM.a3, GEOM.d4);

// ---------------------------------------------------------------- matrices
// 4x4 homogeneous transforms as nested row-major arrays.

function identity() {
  return [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
}

function mul(A, B) {
  const C = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 1]];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += A[i][k] * B[k][j];
      C[i][j] = s;
    }
  }
  return C;
}

function mulAll(...ms) {
  return ms.reduce(mul, identity());
}

function trans(x, y, z) {
  return [[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z], [0, 0, 0, 1]];
}

function rotX(t) {
  const c = Math.cos(t), s = Math.sin(t);
  return [[1, 0, 0, 0], [0, c, -s, 0], [0, s, c, 0], [0, 0, 0, 1]];
}

function rotY(t) {
  const c = Math.cos(t), s = Math.sin(t);
  return [[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0], [0, 0, 0, 1]];
}

function rotZ(t) {
  const c = Math.cos(t), s = Math.sin(t);
  return [[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
}

// Inverse of a rigid transform: R' = Rt, p' = -Rt*p.
function invert(T) {
  const R = [[T[0][0], T[1][0], T[2][0]],
             [T[0][1], T[1][1], T[2][1]],
             [T[0][2], T[1][2], T[2][2]]];
  const p = [T[0][3], T[1][3], T[2][3]];
  const q = [
    -(R[0][0] * p[0] + R[0][1] * p[1] + R[0][2] * p[2]),
    -(R[1][0] * p[0] + R[1][1] * p[1] + R[1][2] * p[2]),
    -(R[2][0] * p[0] + R[2][1] * p[1] + R[2][2] * p[2]),
  ];
  return [[R[0][0], R[0][1], R[0][2], q[0]],
          [R[1][0], R[1][1], R[1][2], q[1]],
          [R[2][0], R[2][1], R[2][2], q[2]],
          [0, 0, 0, 1]];
}

function origin(T) {
  return [T[0][3], T[1][3], T[2][3]];
}

// Column `i` of the rotation part, i.e. the local axis in parent coordinates.
function axis(T, i) {
  return [T[0][i], T[1][i], T[2][i]];
}

// ---------------------------------------------------------- pose <-> W/P/R
// FANUC composes orientation as R = Rz(R)*Ry(P)*Rx(W).

function wprToPose({ x, y, z, w, p, r }) {
  return mulAll(trans(x, y, z), rotZ(r * DEG), rotY(p * DEG), rotX(w * DEG));
}

function poseToWpr(T) {
  const P = Math.atan2(-T[2][0], Math.hypot(T[0][0], T[1][0]));
  let R, W;
  if (Math.abs(Math.cos(P)) > 1e-9) {
    R = Math.atan2(T[1][0], T[0][0]);
    W = Math.atan2(T[2][1], T[2][2]);
  } else {
    // Gimbal lock at P = +-90: R and W are not separable, pin R to zero.
    R = 0;
    W = Math.atan2(-T[1][2], T[1][1]);
  }
  return {
    x: T[0][3], y: T[1][3], z: T[2][3],
    w: W * RAD, p: P * RAD, r: R * RAD,
  };
}

// ----------------------------------------------------------------- the arm

// Rotation taking the link_6 frame to the FANUC faceplate frame, where Z is
// the faceplate normal. From the URDF's tool0: rpy(pi, -pi/2, 0).
const R_FACEPLATE = [[0, 0, 1, 0], [0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 1]];

// Pendant J3 -> model elbow angle, and back.
const toModelJ3 = (j) => j[2] + J23_FACTOR * j[1];
const toPendantJ3 = (j3m, j2) => j3m - J23_FACTOR * j2;

// Every frame the renderer needs, expressed in base_link coordinates.
// `j` is the six pendant angles in degrees.
function fkFrames(j) {
  const q1 = j[0] * DEG, q2 = j[1] * DEG;
  const q3m = toModelJ3(j) * DEG;
  const q4 = j[3] * DEG, q5 = j[4] * DEG, q6 = j[5] * DEG;

  const base = identity();
  // Joint axes follow the URDF: J1 +Z, J2 +Y, J3 -Y, J4 -X, J5 -Y, J6 -X.
  const l1 = mulAll(base, trans(0, 0, GEOM.d1), rotZ(q1));
  const l2 = mulAll(l1, trans(GEOM.a1, 0, 0), rotY(q2));
  const l3 = mulAll(l2, trans(0, 0, GEOM.a2), rotY(-q3m));
  const l4 = mulAll(l3, trans(0, 0, GEOM.d4), rotX(-q4));
  const l5 = mulAll(l4, trans(GEOM.a3, 0, 0), rotY(-q5));
  const l6 = mulAll(l5, trans(GEOM.d6, 0, 0), rotX(-q6));

  // Decorative parallel linkage and gas balancers. These mimic the real
  // joints so the arm doesn't look broken while it moves.
  const counterweight = mulAll(l2, rotY(-q3m));
  const bar = mulAll(l3, trans(-750, 80, 0), rotY(q3m));
  const balancerL = mulAll(l2, trans(0, 0, GEOM.a2), rotY(0.18 * q2));
  const pistonL = mulAll(l1, trans(GEOM.a1, 0, 235), rotY(1.18 * q2));
  const balancerR = mulAll(balancerL, rotZ(Math.PI));
  const pistonR = mulAll(pistonL, rotZ(Math.PI));

  return {
    base_link: base,
    link_1: l1, link_2: l2, link_3: l3, link_4: l4, link_5: l5, link_6: l6,
    counterweight, bar,
    balancer_left: balancerL, balancer_right: balancerR,
    piston_left: pistonL, piston_right: pistonR,
    // FANUC world sits on the J1 axis at the J2 height, not on the floor.
    world: trans(0, 0, GEOM.d1),
    faceplate: mul(l6, R_FACEPLATE),
  };
}

// Rotation of `t` radians about a unit axis (Rodrigues).
function rotAxis([x, y, z], t) {
  const c = Math.cos(t), s = Math.sin(t), v = 1 - c;
  return [
    [c + x * x * v, x * y * v - z * s, x * z * v + y * s, 0],
    [y * x * v + z * s, c + y * y * v, y * z * v - x * s, 0],
    [z * x * v - y * s, z * y * v + x * s, c + z * z * v, 0],
    [0, 0, 0, 1],
  ];
}

// URDF rpy: fixed-axis roll, pitch, yaw, so R = Rz(yaw) Ry(pitch) Rx(roll).
const rpyMat = ([r, p, y]) => mulAll(rotZ(y), rotY(p), rotX(r));

// Every link of a library robot, in base_link coordinates (mm), for drawing
// its meshes. Walks the robot's own joint tree as ROS describes it, so the
// parts the solver never needs -- balancers, pistons, the parallel link of
// an M-900iA -- move as they should. `j` is the six pendant angles.
//
// The six main joints take the model angles: ROS's joint_3 is the elbow
// against the upper arm, which is the pendant's J3 plus J2. A mimic joint
// follows its master as multiplier * angle + offset.
function linkPoses(j, urdf = MODEL.urdf) {
  if (!urdf) return null;
  const q = {
    joint_1: j[0] * DEG, joint_2: j[1] * DEG, joint_3: toModelJ3(j) * DEG,
    joint_4: j[3] * DEG, joint_5: j[4] * DEG, joint_6: j[5] * DEG,
  };
  const value = (jt) => {
    if (jt.type === 'fixed') return 0;
    if (jt.mimic) return (q[jt.mimic.joint] ?? 0) * jt.mimic.multiplier + jt.mimic.offset;
    return q[jt.name] ?? 0;
  };
  const poses = { base_link: identity() };
  // Joints are listed parents first in every description so far; a few passes
  // cover any that are not.
  let pending = urdf.joints.slice();
  for (let pass = 0; pass < 8 && pending.length; pass++) {
    const left = [];
    for (const jt of pending) {
      const parent = poses[jt.parent];
      if (!parent) { left.push(jt); continue; }
      poses[jt.child] = mulAll(parent, trans(jt.xyz[0], jt.xyz[1], jt.xyz[2]), rpyMat(jt.rpy),
        rotAxis(jt.axis, value(jt)));
    }
    pending = left;
  }
  return poses;
}

// Faceplate pose in FANUC world coordinates, with an optional tool transform.
// `utool` is a 4x4 in faceplate coordinates; pass null for UTOOL 0.
function fk(j, utool = null) {
  const f = fkFrames(j);
  const worldToFaceplate = mul(invert(f.world), f.faceplate);
  return utool ? mul(worldToFaceplate, utool) : worldToFaceplate;
}

// ----------------------------------------------------------- quaternions
// Only needed so orientation can be interpolated along a linear move.

function matToQuat(T) {
  const m = T, tr = m[0][0] + m[1][1] + m[2][2];
  let q;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [0.25 * s, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s];
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
    q = [(m[2][1] - m[1][2]) / s, 0.25 * s, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s];
  } else if (m[1][1] > m[2][2]) {
    const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
    q = [(m[0][2] - m[2][0]) / s, (m[0][1] + m[1][0]) / s, 0.25 * s, (m[1][2] + m[2][1]) / s];
  } else {
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
    q = [(m[1][0] - m[0][1]) / s, (m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, 0.25 * s];
  }
  const n = Math.hypot(...q);
  return q.map((v) => v / n);          // [w, x, y, z]
}

function quatToMat([w, x, y, z]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0],
    [0, 0, 0, 1],
  ];
}

function slerp(a, b, t) {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bb = b;
  if (dot < 0) { bb = b.map((v) => -v); dot = -dot; }   // take the short way
  if (dot > 0.9995) {
    const out = a.map((v, i) => v + t * (bb[i] - v));
    const n = Math.hypot(...out);
    return out.map((v) => v / n);
  }
  const th0 = Math.acos(dot), th = th0 * t;
  const s0 = Math.sin(th0), s1 = Math.sin(th0 - th) / s0, s2 = Math.sin(th) / s0;
  return a.map((v, i) => v * s1 + bb[i] * s2);
}

// --------------------------------------------------------------------- IK
// Closed form. The wrist is spherical -- J4, J5 and J6 all pass through the
// J5 origin -- so position and orientation separate cleanly.

function wristAngles(M, flip) {
  // M = Rx(-q4)*Ry(-q5)*Rx(-q6). Solve for A=-q4, B=-q5, C=-q6.
  const cB = Math.min(1, Math.max(-1, M[0][0]));
  const B = flip ? -Math.acos(cB) : Math.acos(cB);
  const sB = Math.sin(B);
  let A, C;
  if (Math.abs(sB) > 1e-7) {
    A = Math.atan2(M[1][0] / sB, -M[2][0] / sB);
    C = Math.atan2(M[0][1] / sB, M[0][2] / sB);
  } else {
    // J5 at zero (or +-180): J4 and J6 are collinear. Put it all on J6.
    A = 0;
    C = Math.atan2(-M[1][2], M[1][1]);
  }
  return [-A * RAD, -B * RAD, -C * RAD];
}

// All eight branches for a faceplate pose given in FANUC world coordinates.
// Returns pendant-frame solutions, each tagged with the branch it came from.
function ikAll(worldPose, utool = null) {
  const target = utool ? mul(worldPose, invert(utool)) : worldPose;
  // Back into base_link coordinates and out of the faceplate frame.
  const T = mulAll(trans(0, 0, GEOM.d1), target, invert(R_FACEPLATE));

  const p = origin(T);
  const xAxis = axis(T, 0);           // link_6 +X, i.e. the faceplate normal
  const wc = [
    p[0] - GEOM.d6 * xAxis[0],
    p[1] - GEOM.d6 * xAxis[1],
    p[2] - GEOM.d6 * xAxis[2],
  ];

  const out = [];
  for (const back of [false, true]) {
    const q1 = Math.atan2(wc[1], wc[0]) + (back ? Math.PI : 0);
    // Project the wrist centre into the plane the arm swings in.
    const r = Math.cos(q1) * wc[0] + Math.sin(q1) * wc[1] - GEOM.a1;
    const h = wc[2] - GEOM.d1;
    const L2 = r * r + h * h;

    const D = (L2 - GEOM.a2 * GEOM.a2 - A3_EFF * A3_EFF) / (2 * GEOM.a2 * A3_EFF);
    if (D < -1 - 1e-9 || D > 1 + 1e-9) continue;   // out of reach
    const Dc = Math.min(1, Math.max(-1, D));

    for (const elbowDown of [false, true]) {
      const psi = elbowDown ? -Math.acos(Dc) : Math.acos(Dc);
      const alpha = Math.atan2(r, h);
      const gamma = Math.atan2(A3_EFF * Math.sin(psi),
                               GEOM.a2 + A3_EFF * Math.cos(psi));
      const q2 = alpha - gamma;
      const q3m = THETA_OFF - psi;

      // Orientation of link_3, then peel it off the target.
      const R03 = mulAll(rotZ(q1), rotY(q2 - q3m));
      const M = mul(invert(R03), T);

      for (const flip of [false, true]) {
        const [j4, j5, j6] = wristAngles(M, flip);
        out.push({
          j: [
            q1 * RAD,
            q2 * RAD,
            toPendantJ3(q3m * RAD, q2 * RAD),
            j4, j5, j6,
          ],
          branch: { back, elbowDown, flip },
        });
      }
    }
  }
  return out;
}

// --------------------------------------------------------------- config
// FANUC writes the arm's configuration as "N U T, 0, 0, 0": which of the
// solutions reaching a point the robot is actually using, plus how many whole
// turns J1, J4 and J6 have taken.
//
// It matters because a position is six numbers and up to eight arm shapes
// reach them. A point taught with the wrist flipped, drawn un-flipped, looks
// comfortable when on the robot it is a wrist flip away -- which is the kind
// of quiet wrongness worth removing from a tool used to judge whether a
// recovery move is safe.
//
// The three letters are exactly the three booleans ikAll already tags every
// solution with, so nothing new is computed here; the two were simply never
// connected.

// How many whole turns an axis has taken. Within +-180 that is none.
const turnOf = (deg) => Math.floor((deg + 180) / 360);

function formatConfig(cfg) {
  if (!cfg) return '';
  const t = cfg.turns || [0, 0, 0];
  return `${cfg.flip ? 'F' : 'N'} ${cfg.elbowDown ? 'D' : 'U'} ${cfg.back ? 'B' : 'T'}`
    + `, ${t[0]}, ${t[1]}, ${t[2]}`;
}

// "N U T, 0, 0, 0" as taught, in any order of the three letters, since the
// pendant and the backup files are not always consistent about it.
function parseConfig(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const body = text.replace(/^\s*CFG\s*:/i, '');
  const letters = (body.split(',')[0].match(/[A-Z]/gi) || []).map((c) => c.toUpperCase());
  if (!letters.length) return null;

  const has = (a, b) => (letters.includes(a) ? true : (letters.includes(b) ? false : null));
  const flip = has('F', 'N');
  const elbowDown = has('D', 'U');
  const back = has('B', 'T');
  if (flip === null && elbowDown === null && back === null) return null;

  const nums = (body.split(',').slice(1).join(',').match(/-?\d+/g) || []).map(Number);
  return {
    flip: !!flip, elbowDown: !!elbowDown, back: !!back,
    turns: [nums[0] || 0, nums[1] || 0, nums[2] || 0],
  };
}

function sameConfig(a, b) {
  if (!a || !b) return false;
  return !!a.flip === !!b.flip && !!a.elbowDown === !!b.elbowDown && !!a.back === !!b.back;
}

// The configuration a set of joint angles is already in.
//
// Worked out by asking the solver rather than by reading the signs off the
// angles: the branch flags are defined by ikAll, so deriving them any other
// way would be a second definition to keep in step with the first.
function configOf(j, utool = null) {
  const pose = fk(j, utool);
  let best = null, bestCost = Infinity;
  for (const sol of ikAll(pose, utool)) {
    let cost = 0;
    for (let i = 0; i < 6; i++) {
      // A solution a whole turn away is the same shape. Every axis can come
      // back that way, not only J4 and J6: the solver gives J2 = 281 for a
      // pose a pendant shows as J2 = -79, and comparing them raw picked the
      // wrong elbow for it.
      const d = Math.abs(sol.j[i] - j[i]);
      cost += Math.min(d, Math.abs(d - 360), Math.abs(d + 360));
    }
    if (cost < bestCost) { bestCost = cost; best = sol; }
  }
  if (!best) return null;
  return {
    ...best.branch,
    turns: [turnOf(j[0]), turnOf(j[3]), turnOf(j[5])],
  };
}

// The solution in a given configuration, or null when that shape cannot reach
// the pose -- which is itself worth knowing, since it means the point was
// taught on a robot standing differently from this one.
function ikForConfig(worldPose, cfg, seed, utool = null) {
  if (!cfg) return null;
  let best = null, bestCost = Infinity;
  for (const sol of ikAll(worldPose, utool)) {
    if (!sameConfig(sol.branch, cfg)) continue;
    const j = unwindToSeed(sol.j, seed || sol.j);
    if (!withinLimits(j)) continue;
    const cost = seed ? j.reduce((a, v, i) => a + Math.abs(v - seed[i]), 0) : 0;
    if (cost < bestCost) { bestCost = cost; best = { j, branch: sol.branch }; }
  }
  return best;
}

// The same point reached a different way: hold the tool still and step to
// another branch. `which` is 'flip', 'elbowDown' or 'back'.
// The solution JOINT motion drives a Cartesian target to, from the
// configuration a pendant writes beside the point: 'N U T, 0, 0, 1' is the
// three letters parseConfig reads (wrist flip, elbow, front/back), then the
// turn numbers of J1, J4 and J6. Joint motion goes to the configured
// solution: the letters pick the arm shape, and each turn number picks which
// of that axis's equivalent angles it stops at -- turn 1 is the base angle
// plus 360 -- so a point taught at J6 = 362 is reached by rolling J6 the
// whole turn, not at the J6 = 2 that is the same pose and the nearest
// solution. The axes without a turn number (J2, J3, J5) take the angle
// nearest the seed within travel. The same rule as the reach check, so the
// two agree on where the arm ends up.
//
// Null when no solution has the taught shape. A configured angle past the
// travel limit is handed back as it is: the controller would fault there,
// and drawing the limit it hits says more than a pose it would not go to.
function ikTaught(worldPose, cfg, seed, utool = null) {
  if (!cfg) return null;
  const turns = Array.isArray(cfg.turns) ? cfg.turns : [0, 0, 0];
  const base = (v) => ((((v + 180) % 360) + 360) % 360) - 180;
  let best = null, bestCost = Infinity;
  for (const sol of ikAll(worldPose, utool)) {
    if (!sameConfig(sol.branch, cfg)) continue;
    const j = unwindToSeed(sol.j, seed || sol.j);
    [[0, 0], [3, 1], [5, 2]].forEach(([axis, k]) => {
      j[axis] = base(sol.j[axis]) + 360 * (turns[k] || 0);
    });
    const cost = seed ? j.reduce((a, v, i) => a + Math.abs(v - seed[i]), 0) : 0;
    if (cost < bestCost) { bestCost = cost; best = { j, branch: sol.branch }; }
  }
  return best;
}

function flipConfig(j, which, utool = null) {
  const now = configOf(j, utool);
  if (!now) return null;
  const want = { ...now, [which]: !now[which] };
  return ikForConfig(fk(j, utool), want, j, utool);
}

// ------------------------------------------------- J2/J3 interference limit
// On some arms the upper arm and forearm meet before either axis reaches its
// own travel limit -- a parallel-link M-900iB most obviously -- so the
// controller limits the two together as well. It keeps the range in
// $PARAM2_GRP[1].$J23LWLIM_DF and $J23UPLIM_DF, in degrees, and prints 0 and
// 0 on an arm that has no such limit (an LR Mate 200iD, an R-2000iC).
//
// The limit is on J2 + J3 in pendant angles, which is the elbow angle the
// model works in (toModelJ3): the pendant reads J3 against world, so the
// angle between the two arms is the sum. Real poses settle which: an M-900iB
// standing at J2 -45, J3 29 is inside -70..70 as a sum (-16) and outside it
// as a difference (74), and taught M-20iD/25 points reach J3 - J2 = -129
// against that arm's -90..220 while their sums all sit inside it.
const j23Of = (j) => j[1] + J23_FACTOR * j[2];

const J23_LABEL = 'J2/J3';

// Every limit a pose breaks: 'J1' to 'J6' for an axis past its own travel,
// and 'J2/J3' for the interference limit. Empty when the arm can stand there.
function limitsBroken(j) {
  const out = [];
  j.forEach((v, i) => {
    if (v < LIMITS[i][0] - 1e-6 || v > LIMITS[i][1] + 1e-6) out.push(`J${i + 1}`);
  });
  if (J23.range) {
    const s = j23Of(j);
    if (s < J23.range[0] - 1e-6 || s > J23.range[1] + 1e-6) out.push(J23_LABEL);
  }
  return out;
}

// limitsBroken's answer as a clause: "J5 is past its travel limit", "J2 and
// J3 together are past their interference limit", or both joined.
function limitsText(broken) {
  const axes = broken.filter((b) => b !== J23_LABEL);
  const parts = [];
  if (axes.length === 1) parts.push(`${axes[0]} is past its travel limit`);
  else if (axes.length) parts.push(`${axes.slice(0, -1).join(', ')} and ${axes[axes.length - 1]} are past their travel limits`);
  if (broken.includes(J23_LABEL)) {
    parts.push(J23.range
      ? `J2 and J3 together are past their interference limit (J2+J3 must stay within ${J23.range[0]} to ${J23.range[1]})`
      : 'J2 and J3 together are past their interference limit');
  }
  return parts.join(', and ');
}

function withinLimits(j) {
  return limitsBroken(j).length === 0;
}

// Shift each axis by whole turns toward the seed, staying inside its travel.
// J4/J6 have +-360 on every robot, but J3 does on some as well: an LR Mate
// 200iD's runs -140 to 280, so a J3 of 182 is a real pose the solver returns
// as -178, and without the turn it would be judged out of range or swapped
// for another configuration. The nearest equivalent inside the limits is the
// one the controller would take.
function unwindToSeed(j, seed) {
  const out = j.slice();
  for (let i = 0; i < 6; i++) {
    let best = out[i], bestD = Infinity;
    for (let k = -2; k <= 2; k++) {
      const v = j[i] + 360 * k;
      if (v < LIMITS[i][0] - 1e-6 || v > LIMITS[i][1] + 1e-6) continue;
      const d = Math.abs(v - seed[i]);
      if (d < bestD) { bestD = d; best = v; }
    }
    out[i] = best;
  }
  return out;
}

// Pick the reachable solution closest to `seed`. This is what keeps the wrist
// from flipping halfway through a linear move.
function ikNearest(worldPose, seed, utool = null) {
  let best = null, bestCost = Infinity;
  for (const sol of ikAll(worldPose, utool)) {
    const j = unwindToSeed(sol.j, seed);
    if (!withinLimits(j)) continue;
    // Weight the main axes more heavily; a wrist roll is cheaper than
    // swinging the whole arm around.
    const w = [1, 1, 1, 0.4, 0.6, 0.3];
    let cost = 0;
    for (let i = 0; i < 6; i++) cost += w[i] * Math.abs(j[i] - seed[i]);
    if (cost < bestCost) { bestCost = cost; best = { j, branch: sol.branch }; }
  }
  return best;
}

Object.assign(S, { DEG, RAD, MODELS, DEFAULT_MODEL, loadLibrary, GEOM, LIMITS, SPEEDS, J23, MODEL, modelFor, canSimulate, setModel, useControllerLimits, compareModel, J23_FACTOR, identity, mul, mulAll, trans, rotX, rotY, rotZ, invert, origin, axis, wprToPose, poseToWpr, toModelJ3, toPendantJ3, fkFrames, rpyMat, linkPoses, fk, matToQuat, quatToMat, slerp, ikAll, formatConfig, parseConfig, sameConfig, configOf, ikForConfig, ikTaught, flipConfig, j23Of, J23_LABEL, limitsBroken, limitsText, withinLimits, ikNearest });
})(typeof window !== 'undefined' ? window : globalThis);

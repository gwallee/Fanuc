/* GENERATED from SimBot 5d0d09b by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/controller.js (in part: NUM, parseFrameDg, parseCurpos, parseSymotn).
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  module.exports = S;
}

// Parsers for the controller files that sit alongside a TP program in a
// backup. A .LS on its own is rarely enough to draw anything: this cell
// drives almost every move from a position register, takes some speeds from
// numeric registers, and keeps its tool and user frames in the controller.
//
//   POSREG.VA   PR[n]  -- motion targets
//   NUMREG.VA   R[n]   -- register speeds
//   FRAME.DG    UTOOL / UFRAME / jog frames
//
// Register values are a SNAPSHOT from when the backup was taken. Anything the
// program computes at runtime (stack heights, layer offsets) holds whatever it
// held that day, which is often zero. That is a property of the backup, not a
// parsing failure, so uninitialised and all-zero registers are flagged rather
// than hidden.

const NUM = String.raw`-?\d*\.?\d+`;

// FRAME.DG lists each frame table in row order, one row per frame number.
// Row n is UTOOL n / UFRAME n; frame 0 is always the identity and is not
// listed.
function parseFrameDg(text) {
  const frames = { utool: {}, uframe: {}, jog: {}, names: { utool: {}, uframe: {} } };
  const ROW = new RegExp(
    String.raw`^\s*(${NUM})\s+(${NUM})\s+(${NUM})\s+(${NUM})\s+(${NUM})\s+(${NUM})\s*(.*)$`);

  let table = null, row = 0;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (/^Tool Frame/i.test(t)) { table = 'utool'; row = 0; continue; }
    if (/^User Frame/i.test(t)) { table = 'uframe'; row = 0; continue; }
    if (/^Jog Frame/i.test(t)) { table = 'jog'; row = 0; continue; }
    if (!table) continue;
    const m = ROW.exec(line);
    if (!m) { if (t === '') continue; table = null; continue; }
    row++;
    const [x, y, z, w, p, r] = m.slice(1, 7).map(Number);
    frames[table][row] = { x, y, z, w, p, r };
    const name = (m[7] || '').trim();
    if (name && frames.names[table]) frames.names[table][row] = name;
  }

  // Frame 0 is the faceplate / world identity in both tables.
  const zero = { x: 0, y: 0, z: 0, w: 0, p: 0, r: 0 };
  frames.utool[0] = zero;
  frames.uframe[0] = zero;
  return frames;
}

// CURPOS.DG -- where the arm is standing right now. In a backup that is
// wherever it was when the backup was taken, which after a crash is exactly
// the position you want to look at; on a live controller the MD: device
// regenerates this file on every read.
//
// The same pose is reported three ways: joint angles, a position in the active
// user frame, and a position in world. The joints are the truth as far as this
// app is concerned, since they are what the model is drawn from. The world
// position is kept because it is an independent statement of the same thing,
// and checking our forward kinematics against it is the only cheap way to find
// out whether this app's robot is the robot that wrote the file.
function parseCurpos(text) {
  // Group 1 only; this app models a single motion group. Anything under a
  // later "Group #:" header is a positioner or a second arm.
  const heads = [...text.matchAll(/^\s*Group\s*#:\s*(\d+)/gm)];
  let body = text;
  if (heads.length) {
    const first = heads.find((h) => Number(h[1]) === 1);
    if (!first) return null;
    const next = heads.find((h) => h.index > first.index);
    body = text.slice(first.index, next ? next.index : text.length);
  }

  const joints = [];
  for (let k = 1; k <= 6; k++) {
    const m = new RegExp(String.raw`^\s*Joint\s*${k}\s*:\s*(${NUM})`, 'm').exec(body);
    if (!m) return null;
    joints.push(Number(m[1]));
  }

  // Each "CURRENT ... POSITION" block repeats X Y Z W P R, so every block is
  // read from its own slice. Taking the first X: in the file would quietly
  // report the user-frame position as the world one.
  const block = (title) => {
    const at = new RegExp(String.raw`CURRENT\s+${title}\s+POSITION`, 'i').exec(body);
    if (!at) return null;
    let slice = body.slice(at.index + at[0].length);
    const end = /CURRENT\s+\w+[\w\s]*POSITION/i.exec(slice);
    if (end) slice = slice.slice(0, end.index);
    const pose = {};
    for (const key of ['X', 'Y', 'Z', 'W', 'P', 'R']) {
      const m = new RegExp(String.raw`^\s*${key}\s*:\s*(${NUM})`, 'm').exec(slice);
      if (!m) return null;
      pose[key.toLowerCase()] = Number(m[1]);
    }
    return pose;
  };

  const frame = /Frame\s*#:\s*(\d+)/.exec(body);
  const tool = /Tool\s*#:\s*(\d+)/.exec(body);
  const when = /^DATE:\s*(.+?)\s*$/m.exec(text);
  return {
    joints,
    uframe: frame ? Number(frame[1]) : 0,
    utool: tool ? Number(tool[1]) : 0,
    user: block('USER FRAME'),
    world: block('WORLD'),
    taken: when ? when[1] : null,
  };
}

// SYMOTN.VA -- what the controller believes it is driving.
//
// A backup says, in one file, which robot this is, what it can carry, and how
// far each axis may turn. Nothing read that, so loading a backup from a
// different model drew an M-900iB regardless and reported its margins against
// the wrong travel limits. That is the kind of wrong worth being loud about,
// since the whole point of the app is judging whether a position is reachable.
//
// Two sets of limits are recorded and they mean different things. $LOWERLIMS
// and $UPPERLIMS are the limits this controller is configured with, in
// RADIANS. The ...DF pair are the model's defaults, in DEGREES. A cell that
// has tightened an axis shows up as a difference between them.
function parseSymotn(text) {
  // Fields are found by their whole qualified name, group included. There are
  // two $PAYLOAD fields and they mean opposite things: $MRR_GRP is what the
  // arm is rated for, $GROUP is what this cell has told it it is carrying.
  // Matching on the bare name picked whichever came first in the file.
  //
  // Plain text search rather than a regex: these names are full of brackets
  // and dollars, and escaping them into a pattern is how the wrong field gets
  // matched.
  const field = (qualified) => {
    const needle = '$' + qualified;
    // Keep looking until an occurrence actually assigns something. The name
    // can appear without a value -- in a comment, or in a list of fields --
    // and stopping at the first one found would report nothing for a field
    // that is there further down.
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
      const nl = text.indexOf('\n', at);
      const line = text.slice(at, nl < 0 ? text.length : nl);
      const eq = line.indexOf('=');
      if (eq >= 0) {
        const value = line.slice(eq + 1).trim();
        if (value) return value;
      }
    }
    return null;
  };

  const str = (q) => {
    const v = field(q);
    if (!v || v[0] !== "'") return null;
    const close = v.indexOf("'", 1);
    return close < 0 ? null : v.slice(1, close).trim();
  };

  // parseFloat reads 4.043900e+02 as 404.39; a number pattern without an
  // exponent reads it as 4.0439, which is a plausible-looking wrong answer.
  const num = (q) => {
    const v = field(q);
    if (!v) return null;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  };

  // "Field: $MRR_GRP[1].$LOWERLIMS  ARRAY[9] OF REAL" and the rows under it.
  // Only the first six are axes; 7 to 9 are extended axes this app ignores.
  const axes = (field) => {
    const at = new RegExp(String.raw`\$${field}\s+ARRAY\[\d+\][^\n]*\n`).exec(text);
    if (!at) return null;
    const body = text.slice(at.index + at[0].length);
    const out = [];
    const row = new RegExp(String.raw`^\s*\[(\d+)\]\s*=\s*(${NUM}(?:e[+-]?\d+)?)\s*$`, 'gim');
    let m;
    while ((m = row.exec(body)) !== null) {
      if (Number(m[1]) !== out.length + 1) break;
      out.push(Number(m[2]));
      if (out.length === 6) break;
    }
    return out.length === 6 ? out : null;
  };

  const pair = (lo, hi, toDegrees) => {
    const a = axes(lo), b = axes(hi);
    if (!a || !b) return null;
    const k = toDegrees ? 180 / Math.PI : 1;
    // Rounded because a limit stored in radians comes back as 179.99999999997
    // and a table full of that is unreadable and compares badly.
    return a.map((v, i) => [
      Math.round(v * k * 100) / 100,
      Math.round(b[i] * k * 100) / 100,
    ]);
  };

  const name = str('SCR_GRP[1].$ROBOT_NAME');
  const limits = pair('LOWERLIMS', 'UPPERLIMS', true);
  const defaults = pair('LOWERLIMSDF', 'UPPERLIMSDF', false);
  if (!name && !limits && !defaults) return null;

  // Axis speed limits, same trap as the travel limits: $PARAM_GROUP holds
  // the limits this controller runs with, in DEGREES per second, and
  // $MRR_GRP holds the machine rating in RADIANS per second. The active ones
  // win; the rating is converted when it is all the file has. Qualified
  // names, because a bare $JNTVELLIM matches whichever group prints first.
  const speeds = (() => {
    const deg = axes(String.raw`PARAM_GROUP\[1\]\.\$JNTVELLIM`);
    if (deg && deg.some((v) => v > 0)) return deg.map((v) => Math.round(v * 100) / 100);
    const rad = axes(String.raw`MRR_GRP\[1\]\.\$JNTVELLIM`);
    if (rad && rad.some((v) => v > 0)) {
      return rad.map((v) => Math.round((v * 180 / Math.PI) * 100) / 100);
    }
    return null;
  })();

  // The J2/J3 interference limit, on J2 + J3 in degrees (see j23Of in
  // kinematics.js). An arm without one prints 0 and 0, which is null here:
  // "no limit", as against the key being absent, which is "not said".
  const j23 = (() => {
    const lo = num('PARAM2_GRP[1].$J23LWLIM_DF') ?? num('MRR2_GRP[1].$J23LWLIM_DF');
    const hi = num('PARAM2_GRP[1].$J23UPLIM_DF') ?? num('MRR2_GRP[1].$J23UPLIM_DF');
    if (lo === null || hi === null) return undefined;
    return lo === 0 && hi === 0 ? null : [lo, hi];
  })();

  return {
    ...(j23 !== undefined ? { j23 } : {}),
    robot: name,
    model: str('SCR_GRP[1].$ROBOT_MODEL'),
    rated: num('MRR_GRP[1].$PAYLOAD'),
    payload: num('GROUP[1].$PAYLOAD'),
    limits,
    defaults,
    speeds,
    // The Cartesian caps: top TCP speed in mm/sec, top reorientation speed in
    // degrees per second. $PARAM_GROUP is already in those units.
    speedLim: num('PARAM_GROUP[1].$SPEEDLIM'),
    rotSpeedLim: num('PARAM_GROUP[1].$ROTSPEEDLIM'),
  };
}

Object.assign(S, { parseFrameDg, parseCurpos, parseSymotn });
})(typeof window !== 'undefined' ? window : globalThis);

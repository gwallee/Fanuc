/* GENERATED from SimBot 6ab8b6f by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/refpos.js.
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  module.exports = S;
}

// Reference positions -- the controller's own "is the arm parked?" check.
//
// A reference position is a set of joint angles, a tolerance on each axis,
// and a digital output. The controller drives that output ON for as long as
// every axis is within its tolerance of the recorded angle, and OFF the
// moment one is not. A position may additionally be flagged "At Perch", which
// puts it on UO[7] -- the signal a cell usually interlocks on. That is a flag
// per position rather than a property of being number 1: the cell this was
// built against has it on two of them.
//
// It is a JOINT-space test, not a Cartesian one, and that is the whole reason
// this is hard to reason about from the pendant. A tolerance of five degrees
// on J1 is half a metre at the end of this arm and nothing at all at the
// elbow, so "is the window big enough to let the move through, and still
// small enough to drop out over the fixture" is not a question anyone answers
// by looking at six numbers. It is a question about where the window sits
// along a path, which is what this file exists to answer.
//
// The central quantity is CLEARANCE, in degrees:
//
//     clearance = max over checked axes of ( |actual - reference| - tolerance )
//
// At or below zero every checked axis is inside its window and the signal is
// ON. Above zero the signal is OFF, and the number is how far the worst axis
// would have to move back for it to come ON. One number answers both of the
// questions worth asking -- "does the window let my move through" is asking
// for clearance to go below zero somewhere, and "does it stay off over the
// fixture" is asking for clearance to stay comfortably above it everywhere
// else. A near miss is a small positive clearance, and a small positive
// clearance is exactly what you cannot see on a pendant.

// ---------------------------------------------------------------- parsing
//
// SYSTEM.VA, the ASCII system variable dump -- not SYMOTN.VA. A backup folder
// has it, and a controller serves it on MD: as `md/system.va`, so the Live
// panel reads reference positions off a running robot the same way it reads
// its registers.
//
// The variable is $REFPOS<group>, one array per motion group, 64 slots each:
//
//   [*SYSTEM*]$REFPOS1  Storage: SHADOW  Access: RW : ARRAY[64] OF REFPOS11_T
//        Field: $REFPOS1[1].$COMMENT   STRING[32] = 'Home'
//        Field: $REFPOS1[1].$ENABLED   BOOLEAN = TRUE
//        Field: $REFPOS1[1].$ATPERCH   BOOLEAN = TRUE
//        Field: $REFPOS1[1].$DOUT_TYPE INTEGER = 2
//        Field: $REFPOS1[1].$DOUT_INDX INTEGER = 33
//        Field: $REFPOS1[1].$PERCHPOS  ARRAY[9] OF REAL     <- radians
//        Field: $REFPOS1[1].$PERCHTOL  ARRAY[9] OF REAL     <- radians
//        Field: $REFPOS1[1].$HOMEPOS   BOOLEAN = TRUE
//
// The group suffix is part of the name, so there is no $REFPOS[1]: the robot
// is $REFPOS1, and $REFPOS2 upwards are positioners and other groups. Only
// group 1 is read, the same single-group assumption parsePosReg and
// parseCurpos already make.
//
// THREE THINGS HERE WERE CHECKED AGAINST A REAL CONTROLLER rather than
// assumed, because all three are the kind of mistake that produces a
// confident wrong answer:
//
// RADIANS. $PERCHPOS and $PERCHTOL are in radians, like $LOWERLIMS and unlike
// the ...DF pair beside it -- 8.726646e-02 is the five degree window it looks
// nothing like. Everything this module hands out is degrees.
//
// PENDANT ANGLES, NOT COUPLED ONES. They compare directly against CURPOS.DG
// with no J2/J3 correction. Measured: the arm standing at pendant
// [0, -45, 29, 0, -28.5, 0] against a Home of [0, -45, 30, 0, -30, 0] with a
// five degree window had DO[33] "At Home" ON. Applying the J2/J3 coupling
// would put the reference J3 at 75 degrees against an actual 29, forty-six
// degrees outside a five degree window, and the signal would have been off.
//
// DOUT_TYPE 2 IS A DO. Confirmed from the same controller's IOSTATE.DG, where
// the ports $DOUT_INDX names carry exactly the comments the reference
// positions do -- 33 "At Home" through 42 "At Pal Stack". Any other type is
// reported rather than guessed at, since a reference position can equally
// drive a group or robot output and reading one of those as a DO would put
// the signal on the wrong wire.
//
// There is NO per-axis enable in this structure. The controller's own way of
// not checking an axis is a tolerance wide enough to cover its travel: the
// "Transit" position in the cell this was built against is a copy of "Home"
// with J1's window opened to 180 degrees. So every axis parses as checked,
// and `enabled` on an axis exists only for the app's own "what if I stopped
// checking J5" editing.

const RAD_TO_DEG = 180 / Math.PI;

// How many axes this app models. A dump carries nine; seven to nine are
// extended axes and are not this robot.
const AXES = 6;

// FANUC I/O port types. Only the one that has been seen is named; the rest
// are reported by number rather than guessed at.
const DOUT_TYPE_DO = 2;

const isTrue = (v) => /^\s*(TRUE|ON|1)\b/i.test(String(v));

// The value after "=" on a "Field: $NAME ... = value" line, within one
// entry's block.
function scalar(block, name) {
  const m = new RegExp(String.raw`\.\$${name}\b[^\n=]*=\s*([^\n]*)`).exec(block);
  return m ? m[1].trim() : null;
}

// The rows under a "Field: $NAME  ARRAY[9] OF REAL" header. Rows must run
// consecutively from 1, so a truncated or interleaved block stops rather than
// silently skipping an axis and shifting every one after it.
//
// SYSTEM.VA writes a row as `[1] = 2.363379e-05`; the controller's KCL
// `show var` writes it as `[1]  2.363379e-05`, with no '='. Both are read. (KCL
// also puts a STRING's value on the line after its field, which scalar()
// already handles: its pattern runs from the '=' across the line break.)
//
// The KCL header line also carries the access, which SYSTEM.VA's does not,
// as read off a real V9.40 controller (2026-12-01):
//   `  Field: $REFPOS1[1].$PERCHPOS  Access: RW  : ARRAY[9] OF REAL = `
// against SYSTEM.VA's `     Field: $REFPOS1[1].$PERCHPOS  ARRAY[9] OF REAL`.
function axisArray(block, name) {
  const head = new RegExp(String.raw`\.\$${name}\s+(?:Access:\s*\w+\s*:\s*)?ARRAY\[\d+\][^\n]*\n`).exec(block);
  if (!head) return null;
  const body = block.slice(head.index + head[0].length);
  const row = /^\s*\[(\d+)\]\s*(?:=\s*)?(\S+)\s*$/gm;
  const out = [];
  let m;
  while ((m = row.exec(body)) !== null) {
    if (Number(m[1]) !== out.length + 1) break;
    const v = parseFloat(m[2]);
    out.push(Number.isFinite(v) ? v : 0);
    if (out.length === AXES) break;
  }
  return out.length === AXES ? out : null;
}

// Does this text carry reference positions at all? The group suffix is part
// of the name, so $REFPOS on its own never appears.
function hasRefPos(text) {
  return /\$REFPOS\d+\s*\[\s*\d+\s*\]/i.test(text);
}

// Parse group 1's reference positions out of a system variable dump.
//
// Returns { positions: Map<number, RefPos>, slots, skipped, untaught,
// unreadable } or null when the text carries no $REFPOS at all.
//   slots       how many slots the text lists
//   untaught    slots that are switched off with no window on any axis (the
//               controller ships 64 of them; "nothing taught" is a state, not
//               a failure)
//   unreadable  the slot NUMBERS whose fields could not be read (no position
//               or tolerance rows): a different thing from untaught, which a
//               caller has to be able to tell apart
//   skipped     both of the above that were left out of `positions`
// Every position carries `unused` (untaught, the same test) and
// `commentUninit` (the controller's own "Uninitialized", a bare word, as
// against a comment that is quoted text or an empty string). A dump is a couple of megabytes, so the
// $REFPOS1 section is cut out once and each entry is read from its own slice
// rather than searching the whole file per field.
//
// opts.all keeps the untaught slots too (disabled, no window). The list a
// person looks at leaves them out; a caller that is about to compare or write
// ONE slot needs to see it whatever state it is in.
function parseRefPos(text, opts = {}) {
  if (!hasRefPos(text)) return null;

  // The section for group 1, up to whatever system variable follows it.
  const head = /\[\*SYSTEM\*\]\$REFPOS1\b[^\n]*\n/i.exec(text);
  let section;
  if (head) {
    const after = text.slice(head.index + head[0].length);
    const next = /^\[\*[A-Z]+\*\]/im.exec(after);
    section = next ? after.slice(0, next.index) : after;
  } else {
    // No section header: a pasted fragment rather than a whole dump. Taking
    // the whole text is right for that and harmless for a file that simply
    // formats its headers differently, since every field is matched by its
    // own qualified name anyway.
    section = text;
  }

  // Entries are delimited by their own first field. Splitting on that is what
  // keeps one slot's numbers out of the next slot's.
  const starts = [...section.matchAll(/\$REFPOS1\[(\d+)\]\.\$COMMENT/gi)];
  const positions = new Map();
  let skipped = 0, untaught = 0;
  const unreadable = [];

  for (let k = 0; k < starts.length; k++) {
    const id = Number(starts[k][1]);
    const block = section.slice(
      starts[k].index,
      k + 1 < starts.length ? starts[k + 1].index : section.length,
    );

    const pos = axisArray(block, 'PERCHPOS');
    const tol = axisArray(block, 'PERCHTOL');
    if (!pos || !tol) { skipped++; unreadable.push(id); continue; }

    const enabled = isTrue(scalar(block, 'ENABLED'));
    const rawComment = (scalar(block, 'COMMENT') || '').trim();
    const comment = rawComment.replace(/^'|'$/g, '').trim();

    // An untaught slot: switched off, no output, and no window on any axis.
    // Sixty-four of these ship with every controller and listing them would
    // bury the handful anyone taught.
    const anyTol = tol.some((v) => v !== 0);
    const unused = !enabled && !anyTol;
    if (unused) untaught++;
    if (unused && !opts.all) { skipped++; continue; }

    const dtype = Number(scalar(block, 'DOUT_TYPE'));
    const dindx = Math.trunc(Number(scalar(block, 'DOUT_INDX'))) || 0;

    positions.set(id, {
      id,
      comment,
      commentUninit: /^Uninitialized$/i.test(rawComment),
      enabled,
      unused,
      axes: pos.map((v, i) => ({
        // No per-axis enable exists in the file; this is here for editing.
        enabled: true,
        value: Math.round(v * RAD_TO_DEG * 1000) / 1000,
        tol: Math.round(Math.abs(tol[i]) * RAD_TO_DEG * 1000) / 1000,
      })),
      // The output it drives, when that output is a DO. Another port type is
      // carried through as-is so the panel can say what it is instead of
      // putting the signal on the wrong wire.
      signal: dtype === DOUT_TYPE_DO ? dindx : 0,
      signalType: Number.isFinite(dtype) ? dtype : null,
      signalIndex: dindx,
      // UO[7] "At Perch" is a per-position flag, not a property of being
      // number 1: this cell has it on both Home and Transit.
      uop: isTrue(scalar(block, 'ATPERCH')) ? 7 : null,
      home: isTrue(scalar(block, 'HOMEPOS')),
      source: 'backup',
    });
  }

  return { positions, slots: starts.length, skipped, untaught, unreadable };
}

// ------------------------------------------------------------- evaluating

// Is a reference position usable as a test? An axis checked with no recorded
// tolerance cannot be judged, and guessing a tolerance would be inventing the
// answer.
function refPosProblems(rp) {
  const out = [];
  if (!rp.axes.some((a) => a.enabled)) {
    out.push('no axes are checked, so this would be ON everywhere');
  }
  const missing = rp.axes
    .map((a, i) => (a.enabled && (a.tol === null || a.tol === undefined) ? `J${i + 1}` : null))
    .filter(Boolean);
  if (missing.length) {
    out.push(`no tolerance recorded for ${missing.join(', ')}`);
  }
  return out;
}

// The whole answer for one pose: per-axis deviation against its window, the
// clearance defined at the top of this file, and which axis set it.
//
// `at` is the signal: true when every checked axis is inside. A reference
// position that is switched off, or that has no checkable axes, reports
// at = false with a reason rather than a number, because the controller
// drives nothing from it.
function evalRefPos(rp, joints) {
  const axes = rp.axes.map((a, i) => {
    const actual = joints[i];
    const dev = actual - a.value;
    const tol = a.tol === null || a.tol === undefined ? null : a.tol;
    return {
      axis: i,
      enabled: !!a.enabled,
      actual,
      value: a.value,
      tol,
      dev,
      // How far outside its window, negative when inside. This is the axis's
      // own contribution to clearance.
      over: tol === null ? null : Math.abs(dev) - tol,
    };
  });

  const checked = axes.filter((a) => a.enabled && a.tol !== null);
  if (!rp.enabled || !checked.length) {
    return { id: rp.id, at: false, clearance: null, axes, worst: null, inert: true };
  }

  let worst = checked[0];
  for (const a of checked) if (a.over > worst.over) worst = a;

  return {
    id: rp.id,
    at: worst.over <= 0,
    clearance: worst.over,
    axes,
    worst,
    inert: false,
  };
}

// --------------------------------------------------------- along the path

// Walk the planned path and say where each reference position's output is ON.
//
// The shape is `dcsPathIssues()`'s -- sample every segment the planner already
// sampled -- but the result is a signal over time rather than a warning. Each
// sample carries a time, so the intervals line up with the transport and the
// trace, and the nearest approach is kept for the stretches where the signal
// is OFF. That near miss is the number worth having: an output that stays off
// by a tenth of a degree is off today and on tomorrow, after a tool change
// moves J5 by nothing anyone would notice.
//
// Samples carry joints when the planner recorded them; a segment without
// joint samples is skipped rather than guessed at, and reported as a gap so
// the answer never looks more complete than it is.
function watchRefPos(rp, segments) {
  const spans = [];
  let gaps = 0;
  let nearest = null;      // smallest positive clearance seen (nearest miss)
  let deepest = null;      // most negative clearance seen (most solidly ON)
  let cur = null;

  const close = (t) => { if (cur) { cur.t1 = t; spans.push(cur); cur = null; } };

  for (const seg of segments) {
    const samples = seg.samples || [];
    if (!samples.length || !samples[0].j) { gaps++; continue; }

    for (const s of samples) {
      if (!s.j) { gaps++; continue; }
      const res = evalRefPos(rp, s.j);
      if (res.inert) return { inert: true, spans: [], gaps, nearest: null, deepest: null };

      // Samples carry the fraction along their own move, which is what turns
      // a sample into a time on the transport.
      const t = seg.t0 + (seg.t1 - seg.t0) * (s.f ?? 0);

      if (res.at) {
        if (deepest === null || res.clearance < deepest.clearance) {
          deepest = { clearance: res.clearance, t, seg, worst: res.worst };
        }
      } else if (nearest === null || res.clearance < nearest.clearance) {
        nearest = { clearance: res.clearance, t, seg, worst: res.worst };
      }

      if (res.at && !cur) {
        cur = { t0: t, t1: t, from: seg };
      } else if (!res.at && cur) {
        close(t);
      }
    }
  }
  close(segments.length ? segments[segments.length - 1].t1 : 0);

  return { inert: false, spans, gaps, nearest, deepest };
}

// Where the program drives the same output itself. Two things writing one
// signal is not an error the controller reports -- it simply does both, and
// geometry wins the moment the arm moves -- so this has to be said loudly
// rather than left for someone to notice.
function signalConflicts(rp, trace) {
  if (!rp.signal || !trace) return [];

  // A real program never writes a bare "DO[38]". It writes
  // "DO[38:OFF:At Zone1P1]=OFF" -- the port comment lives inside the
  // brackets. Matching the bare form found nothing on an actual cell, which
  // is a quiet failure of exactly the kind this function exists to prevent.
  const ref = new RegExp(String.raw`^DO\[\s*${rp.signal}\s*(?::[^\]]*)?\]\s*=`, 'i');

  const out = [];
  for (const e of trace) {
    if (!e.raw) continue;
    // The trace keeps the pendant's line number on the front of the
    // statement.
    const stmt = e.raw.replace(/^\s*\d+\s*:/, '').trim();
    // Only a WRITE is a clash, and a write is the statement ITSELF rather
    // than a mention of the signal somewhere in one. A cell reads these
    // constantly and should: `IF (DO[38...]),JMP`, `WAIT (DO[37...])`, and
    // `F[33]=(DO[38...] OR ...)` are all correct uses of a signal the
    // controller owns, and calling any of them a conflict would make the
    // warning worthless.
    if (!ref.test(stmt)) continue;
    out.push({ where: `${e.prog || ''}:${e.line || ''}`, raw: stmt });
  }
  return out;
}

// ---------------------------------------------------------------- editing

// A reference position edited in the app. The edit is workspace state, never
// backup state: the point is trying a window before anyone teaches it, so the
// panel has to be able to say which numbers came off the controller and which
// are yours.
function withEdits(rp, edit) {
  if (!edit) return rp;
  const axes = rp.axes.map((a, i) => {
    const e = (edit.axes || [])[i] || {};
    return {
      enabled: e.enabled === undefined ? a.enabled : !!e.enabled,
      value: e.value === undefined ? a.value : Number(e.value),
      tol: e.tol === undefined ? a.tol : Math.abs(Number(e.tol)),
    };
  });
  return {
    ...rp,
    axes,
    enabled: edit.enabled === undefined ? rp.enabled : !!edit.enabled,
    signal: edit.signal === undefined ? rp.signal : Math.trunc(Number(edit.signal)),
    edited: true,
    // Kept so the panel can offer "put the backup's numbers back" without
    // having to reload the file.
    original: rp.original || rp,
  };
}

// Has anything actually been changed from what the backup said?
function isEdited(rp) {
  if (!rp.original) return false;
  const o = rp.original;
  if (rp.enabled !== o.enabled || rp.signal !== o.signal) return true;
  return rp.axes.some((a, i) => a.enabled !== o.axes[i].enabled
    || Math.abs(a.value - o.axes[i].value) > 1e-9
    || (a.tol ?? -1) !== (o.axes[i].tol ?? -1));
}

// A reference position taught from where the arm is standing, for trying a
// window that does not exist on the controller yet. The tolerance is the
// caller's to choose; there is no sensible default and inventing one would
// make up the answer the panel exists to find.
function teachFrom(joints, { id, tol, comment = '', signal = 0 }) {
  return {
    id,
    comment,
    enabled: true,
    axes: joints.slice(0, AXES).map((v) => ({ enabled: true, value: v, tol: Math.abs(tol) })),
    signal,
    // Not on UO[7]: At Perch is a flag the controller carries, and a position
    // invented in this app is on nothing at all until someone teaches it.
    uop: null,
    home: false,
    source: 'typed',
  };
}

const REFPOS_AXES = AXES;

// ------------------------------------------------------------------ building
//
// The other direction. Everything above takes a reference position and asks
// what it does; this takes the poses you want it to do something about and
// produces the position. "ON here, OFF there" is how anyone actually thinks
// about a parked-arm signal, and there are six tolerances to get right by
// hand against it.
//
// The fit is the smallest box. A reference position is a box in joint space
// (a centre and a half-width per axis), and the controller's output is ON
// exactly inside it. So the tightest window that holds every point that must
// be ON is, per axis, the span of those points: centre at the midpoint, half
// the span as the tolerance, plus a margin so the answer survives a tool
// change, a mastering touch-up or a warm gearbox. The same property makes the
// OFF points easy to judge. A point that must be OFF but is inside the
// tightest box is inside every box that holds the ON points, so NO window can
// separate them -- that is a finding about the poses, not about the fit, and
// it is said as one. For an OFF point outside the tightest box, its clearance
// is the largest margin that still leaves it outside, and the smallest of
// those over the OFF points is the most margin the whole answer can carry.
//
// Angles are used as given. They are pendant angles and the controller
// compares them without wrapping, so 350 and -10 are different places here.

// A point exactly on the edge of its window is ON (clearance 0 is inside), but
// the midpoint and half-span are two roundings away from the point that made
// them. This much keeps an ON point at the extreme from falling out by 1e-15.
const FIT_EPS = 1e-9;

// An axis whose points span more than this is probably two different
// situations rather than one parked pose; worth saying, not refusing.
const WIDE_SPAN_DEG = 90;

// How far a skipped axis' window must reach to cover its whole travel from
// where it is: the controller has no per-axis switch, so "do not check this
// axis" is a window nothing can get out of. Without travel limits, a turn.
const NO_LIMITS_TRAVEL = 360;

// points: [{ joints:[6 pendant degrees], must:'on'|'off', label }]
// opts:   { margin: degrees added to every checked axis, skip: [axis indices],
//           limits: [[lo, hi] x 6] travel, used for skipped axes }
// -> { ok, error, rp, points, findings, onCount, offCount, maxMargin, conflict }
//
// `points` echoes each usable point with its verdict against the window as
// built (inside, clearance, the axis that decides). A point whose joints are
// not six finite numbers is not usable and is left out, with a finding.
function fitRefPos(points, opts = {}) {
  const margin = Number.isFinite(opts.margin) && opts.margin > 0 ? opts.margin : 0;
  const skip = new Set((opts.skip || []).filter((i) => Number.isInteger(i) && i >= 0 && i < AXES));
  const limits = Array.isArray(opts.limits) && opts.limits.length >= AXES ? opts.limits : null;

  const findings = [];
  const usable = [];
  (points || []).forEach((p, index) => {
    const ok = p && Array.isArray(p.joints) && p.joints.length >= AXES
      && p.joints.slice(0, AXES).every((v) => Number.isFinite(v));
    if (!ok) {
      findings.push({ kind: 'unusable', index, label: (p && p.label) || `point ${index + 1}` });
      return;
    }
    usable.push({
      index, label: p.label || `point ${index + 1}`,
      joints: p.joints.slice(0, AXES), must: p.must === 'off' ? 'off' : 'on',
    });
  });
  const on = usable.filter((p) => p.must === 'on');
  const off = usable.filter((p) => p.must === 'off');
  const base = { rp: null, points: [], findings, onCount: on.length, offCount: off.length, maxMargin: null, conflict: false };
  if (!on.length) {
    return { ok: false, error: 'give at least one point that must be ON: the window is built around them', ...base };
  }

  const axes = [];
  const half = [];     // the tightest half-width per checked axis, before any margin
  for (let i = 0; i < AXES; i++) {
    if (skip.has(i)) {
      const value = on[0].joints[i];
      const reach = limits
        ? Math.max(Math.abs(limits[i][0] - value), Math.abs(limits[i][1] - value))
        : NO_LIMITS_TRAVEL;
      axes.push({ enabled: true, value, tol: Math.max(reach, 0.001) });
      half.push(null);
      continue;
    }
    const vs = on.map((p) => p.joints[i]);
    const lo = Math.min(...vs), hi = Math.max(...vs);
    const h = (hi - lo) / 2;
    if (hi - lo > WIDE_SPAN_DEG) findings.push({ kind: 'wide-axis', axis: i, span: hi - lo });
    axes.push({ enabled: true, value: (lo + hi) / 2, tol: h + margin + FIT_EPS });
    half.push(h);
  }
  const rp = { id: null, comment: '', enabled: true, axes, signal: 0, uop: null, home: false, source: 'typed' };

  // Each OFF point's clearance with NO margin: how much margin would be enough
  // to swallow it. The smallest is the ceiling on the margin for the lot.
  const room = (p) => {
    let c = -Infinity, at = null;
    for (let i = 0; i < AXES; i++) {
      if (half[i] === null) continue;                         // a skipped axis never decides
      const over = Math.abs(p.joints[i] - axes[i].value) - half[i];
      if (over > c) { c = over; at = i; }
    }
    return { c, at };
  };

  const verdicts = [];
  let maxMargin = null;
  for (const p of usable) {
    const res = evalRefPos(rp, p.joints);
    const v = {
      index: p.index, label: p.label, must: p.must, inside: res.at,
      clearance: res.clearance, axis: res.worst ? res.worst.axis : null,
    };
    if (p.must === 'off') {
      const r = room(p);
      v.room = r.c;
      v.roomAxis = r.at;
      if (maxMargin === null || r.c < maxMargin) maxMargin = r.c;
      if (r.c <= 0) findings.push({ kind: 'off-inside', index: p.index, label: p.label });
      else if (res.at) findings.push({ kind: 'margin-too-big', index: p.index, label: p.label, maxMargin: r.c });
    }
    verdicts.push(v);
  }
  const conflict = findings.some((f) => f.kind === 'off-inside');
  return {
    ok: true, error: null, rp, points: verdicts, findings, onCount: on.length, offCount: off.length,
    // null when nothing must be off: any margin is fine
    maxMargin: maxMargin === null ? null : Math.max(0, maxMargin),
    conflict,
  };
}

// Where the tool point can be while the output is ON: sample the joint box
// (low, middle and high of each axis' window, clamped to its travel) through
// forward kinematics. An axis that is not checked, or whose window is wider
// than `wide` degrees, is sampled across its travel with more points. The
// box is a corner-and-middle sample, not a proof, and says so in `samples`;
// it is the right size of answer for "does ON mean the arm is out of the way".
//
//   fk(joints)  -> 4x4 world pose of the tool point (the caller picks the tool)
//   frame       -> 4x4 user frame to express the extents in, or null for world
//   opts        { limits: [[lo, hi] x 6], wide: degrees, maxSamples }
// -> { samples, min, max, size, diagonal, centre, farthest, worldPoints }
function windowEnvelope(rp, fk, frame, opts = {}) {
  const limits = Array.isArray(opts.limits) && opts.limits.length >= AXES ? opts.limits : null;
  const wide = Number.isFinite(opts.wide) ? opts.wide : 90;
  const cap = Number.isFinite(opts.maxSamples) ? opts.maxSamples : 4000;

  const clampTo = (v, i) => (limits ? Math.min(limits[i][1], Math.max(limits[i][0], v)) : v);
  const range = rp.axes.map((a, i) => {
    if (!a.enabled || a.tol === null || a.tol === undefined) {
      return limits ? [limits[i][0], limits[i][1]] : [a.value - 180, a.value + 180];
    }
    return [clampTo(a.value - a.tol, i), clampTo(a.value + a.tol, i)];
  });
  const sampleAxis = (i, many) => {
    const [lo, hi] = range[i];
    if (hi - lo < 1e-9) return [lo];
    const n = many ? 5 : 3;
    return Array.from({ length: n }, (_, k) => lo + ((hi - lo) * k) / (n - 1));
  };
  let lists = range.map(([lo, hi], i) => sampleAxis(i, hi - lo > wide));
  // Five samples on every wide axis can be a lot of forward kinematics; fall
  // back to three before going over the budget.
  if (lists.reduce((n, l) => n * l.length, 1) > cap) lists = range.map((_, i) => sampleAxis(i, false));

  const toFrame = frame
    ? (p) => {
      const d = [p[0] - frame[0][3], p[1] - frame[1][3], p[2] - frame[2][3]];
      return [0, 1, 2].map((c) => frame[0][c] * d[0] + frame[1][c] * d[1] + frame[2][c] * d[2]);
    }
    : (p) => p;
  const at = (T) => [T[0][3], T[1][3], T[2][3]];

  const worldPoints = [];
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const j = new Array(AXES).fill(0);
  const walk = (i) => {
    if (i === AXES) {
      const w = at(fk(j.slice()));
      worldPoints.push(w);
      const f = toFrame(w);
      for (let k = 0; k < 3; k++) { if (f[k] < min[k]) min[k] = f[k]; if (f[k] > max[k]) max[k] = f[k]; }
      return;
    }
    for (const v of lists[i]) { j[i] = v; walk(i + 1); }
  };
  walk(0);

  const centreWorld = at(fk(rp.axes.map((a) => a.value)));
  let farthest = 0;
  for (const w of worldPoints) {
    farthest = Math.max(farthest, Math.hypot(w[0] - centreWorld[0], w[1] - centreWorld[1], w[2] - centreWorld[2]));
  }
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  return {
    samples: worldPoints.length, min, max, size, diagonal: Math.hypot(...size),
    centre: toFrame(centreWorld), farthest, worldPoints,
  };
}

// The shape of the zone, not just its bounding box. The tool point is inside a
// reference position's window only when the JOINTS are inside it, and the set
// of tool points that is -- the joint window pushed through forward
// kinematics -- is a curved solid. Its bounding box is much bigger than it and
// a tool point inside the box is very often ON in no sense at all: other
// joint combinations reach the same place. So the zone is drawn as its own
// surface: the three position axes' window as a cube (u, v, w from 0 to 1),
// its twelve edges and the twelve lines across the middle of its faces, each
// carried through fk as a polyline. The wrist stays at the window's centre
// here (windowEnvelope's cloud is what includes the wrist moving the tool).
function windowSurface(rp, fk, opts = {}) {
  const limits = Array.isArray(opts.limits) && opts.limits.length >= AXES ? opts.limits : null;
  const steps = Number.isInteger(opts.steps) && opts.steps >= 2 ? opts.steps : 16;
  const range = [0, 1, 2].map((i) => {
    const a = rp.axes[i];
    const lo = a.value - (a.tol || 0), hi = a.value + (a.tol || 0);
    return limits ? [Math.max(limits[i][0], lo), Math.min(limits[i][1], hi)] : [lo, hi];
  });
  const base = rp.axes.map((a) => a.value);
  const at = (u) => {
    const q = base.slice();
    for (let i = 0; i < 3; i++) q[i] = range[i][0] + (range[i][1] - range[i][0]) * u[i];
    const T = fk(q);
    return [T[0][3], T[1][3], T[2][3]];
  };
  const polylines = [];
  for (let axis = 0; axis < 3; axis++) {
    if (range[axis][1] - range[axis][0] < 1e-9) continue;
    const [b, c] = [0, 1, 2].filter((i) => i !== axis);
    // the other two at an end each (an edge) or one at its middle and one at an end (a face's middle line)
    const combos = [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]];
    for (const [vb, vc] of combos) {
      const pts = [];
      for (let k = 0; k <= steps; k++) {
        const u = [0, 0, 0];
        u[axis] = k / steps; u[b] = vb; u[c] = vc;
        pts.push(at(u));
      }
      polylines.push(pts);
    }
  }
  return { polylines };
}

Object.assign(S, { hasRefPos, parseRefPos, refPosProblems, evalRefPos, watchRefPos, signalConflicts, withEdits, isEdited, teachFrom, REFPOS_AXES, fitRefPos, windowEnvelope, windowSurface });
})(typeof window !== 'undefined' ? window : globalThis);

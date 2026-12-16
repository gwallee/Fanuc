/* GENERATED from SimBot 5d0d09b by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/motion.js.
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  require('./kinematics.js');
  require('./interp.js');
  require('./refpos.js');
  require('./blend.js');
  require('./pace.js');
  module.exports = S;
}
const { DEG, fk, ikNearest, ikTaught, parseConfig, formatConfig, wprToPose, matToQuat, quatToMat, slerp, origin, withinLimits, limitsBroken, limitsText, SPEEDS, invert, mul, runTP, stateAt, evalRefPos, blendCorners, annotatePace } = S;

// Turns an executed TP program into a sampled joint-space path.
//
// The sequence of moves comes from src/interp.js, which actually runs the
// program -- branches, registers, subprogram calls and offset conditions
// included. This module is only geometry: given a move and where the arm is,
// work out the path and where it ends up.
//
// Timings are indicative only -- enough to make slow approach moves look slow
// next to fast air moves. They are not cycle times: there is no acceleration
// model and no controller lookahead.
//
// CNT corners are rounded by src/blend.js, but only when asked, and the total
// does not change when they are (a corner can move time from one of its two
// moves to the other: the first ends where the arm is closest to its point).
// A blend genuinely saves time on the robot -- that is what it is for -- so
// the timings stay wrong either way, and a partly corrected number is harder
// to disbelieve than an honest "indicative".

// Datasheet maxima of the robot being drawn, degrees per second. The same
// array as SPEEDS in kinematics.js, so it follows a model change.
const MAX_JOINT_SPEED = SPEEDS;

const LINEAR_STEP_MM = 10;
const LINEAR_STEP_DEG = 2;
const JOINT_STEP_DEG = 2;

const ZERO = { x: 0, y: 0, z: 0, w: 0, p: 0, r: 0 };

// What a % speed is a percentage of when no backup said otherwise, mm/sec.
// The controller's own $SPEEDLIM replaces it whenever SYMOTN.VA is loaded.
// Named because two things now depend on it being the same number: how a
// percentage move is timed, and what the top of the speed colour scale means.
const DEFAULT_SPEEDLIM = 2000;

// Published reach, J1 axis to wrist centre. Used only to make the
// out-of-reach message useful: a target 4 m away is almost always a frame
// that was guessed wrong, not a robot that is too small.
const REACH_MM = 2832;

function frameOf(table, n) {
  return wprToPose((table && table[n]) || ZERO);
}

function reachNote(tcp) {
  const p = origin(tcp);
  const radius = Math.hypot(p[0], p[1]);
  return `it lands at X${p[0].toFixed(0)} Y${p[1].toFixed(0)} Z${p[2].toFixed(0)}, ` +
    `${radius.toFixed(0)} mm out from the J1 axis` +
    (radius > REACH_MM
      ? ` -- the arm reaches about ${REACH_MM} mm, so the active frame is probably not the one this register was written in`
      : ' -- within reach horizontally, so the height or the wrist angle is what puts it out');
}

function poseDistance(A, B) {
  const d = Math.hypot(A[0][3] - B[0][3], A[1][3] - B[1][3], A[2][3] - B[2][3]);
  const qa = matToQuat(A), qb = matToQuat(B);
  const dot = Math.min(1, Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]));
  return { mm: d, deg: 2 * Math.acos(dot) / DEG };
}

function lerpPose(A, B, t) {
  const M = quatToMat(slerp(matToQuat(A), matToQuat(B), t));
  for (let i = 0; i < 3; i++) M[i][3] = A[i][3] + (B[i][3] - A[i][3]) * t;
  return M;
}

// Circle through three points, used for C moves. Returns null if they are
// close to collinear, in which case the caller falls back to a straight line.
function arcThrough(p0, p1, p2) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);

  const v1 = sub(p1, p0), v2 = sub(p2, p0);
  const n = cross(v1, v2);
  const nn = dot(n, n);
  if (nn < 1e-9) return null;

  const centre = [0, 1, 2].map((i) =>
    p0[i] + (dot(v1, v1) * cross(v2, n)[i] + dot(v2, v2) * cross(n, v1)[i]) / (2 * nn));
  const radius = len(sub(p0, centre));
  const ex = sub(p0, centre).map((v) => v / radius);
  const ez = n.map((v) => v / Math.sqrt(nn));
  const ey = cross(ez, ex);

  const angleOf = (p) => {
    const d = sub(p, centre);
    return Math.atan2(dot(d, ey), dot(d, ex));
  };
  const norm = (x) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const aMid = norm(angleOf(p1)), aEnd = norm(angleOf(p2));
  const sweep = (aMid < aEnd) ? aEnd : aEnd - 2 * Math.PI;
  return { centre, radius, ex, ey, sweep };
}

function arcPoint(arc, t) {
  const th = arc.sweep * t;
  return [0, 1, 2].map((i) =>
    arc.centre[i] + arc.radius * (Math.cos(th) * arc.ex[i] + Math.sin(th) * arc.ey[i]));
}

function jointDuration(from, to, pct, axisSpeeds = MAX_JOINT_SPEED) {
  const scale = Math.max(1, pct) / 100;
  let worst = 0;
  for (let i = 0; i < 6; i++) {
    const cap = axisSpeeds[i] > 0 ? axisSpeeds[i] : MAX_JOINT_SPEED[i];
    worst = Math.max(worst, Math.abs(to[i] - from[i]) / (cap * scale));
  }
  return Math.max(worst, 0.05);
}

// speedLim is the controller's own Cartesian cap ($SPEEDLIM), when a backup
// supplied one: it is what a % speed is a percentage of, and what a commanded
// mm/sec is clamped to. Without one the old guess of 2000 for % stands, and
// nothing is clamped, so a bare .LS times the same as it always did.
function linearDuration(mm, speed, speedLim = null) {
  let mmPerSec = 500;
  if (speed) {
    if (speed.unit === 'mm/sec') mmPerSec = speed.value;
    else if (speed.unit === 'cm/min') mmPerSec = speed.value * 10 / 60;
    else if (speed.unit === 'inch/min') mmPerSec = speed.value * 25.4 / 60;
    else if (speed.unit === '%') mmPerSec = (speedLim || DEFAULT_SPEEDLIM) * speed.value / 100;
    else if (speed.unit === 'sec') return Math.max(speed.value, 0.05);
    else if (speed.unit === 'msec') return Math.max(speed.value / 1000, 0.05);
  }
  if (speedLim) mmPerSec = Math.min(mmPerSec, speedLim);
  return Math.max(mm / Math.max(mmPerSec, 1), 0.05);
}

// A recorded position is the UTOOL point expressed in its UFRAME. Offsets are
// applied the way the controller applies them: a frame offset adds
// component-wise in the user frame, a tool offset shifts in tool coordinates.
function targetPose(rec, utoolNum, uframeNum, frames, offset, toolOffset) {
  const utool = frameOf(frames.utool, utoolNum);
  const uframe = frameOf(frames.uframe, uframeNum);
  let tcp, joints = null;

  if (rec.kind === 'joint') {
    joints = rec.j;
    tcp = fk(rec.j, utool);
  } else {
    const shifted = offset
      ? {
        x: rec.x + offset.x, y: rec.y + offset.y, z: rec.z + offset.z,
        w: rec.w + offset.w, p: rec.p + offset.p, r: rec.r + offset.r,
      }
      : rec;
    tcp = mul(uframe, wprToPose(shifted));
  }
  if (toolOffset) {
    tcp = mul(tcp, wprToPose(toolOffset));
    joints = null;          // the offset moved it off the taught joints
  }
  return { tcp, joints, utool, uframe };
}

// Run the program and build the path. `program` is a parsed program, or a Map
// of them with opts.entry naming the one to start from. opts.programs adds
// further programs that CALL can reach.
// Reference positions put a DO ON while every checked axis is inside its
// window, whatever the program last wrote there. Returns (n, joints) -> true /
// false for a DO that is one of their outputs, undefined for any other.
// `forced` names the signals the caller has set a value for by hand. Those
// are handed back as undefined so the read falls through to the ordinary DO
// table and finds that value. It is a deliberate lie about the cell -- the
// controller would compute the signal from the joints no matter what any
// program wrote -- and the caller is expected to say so on screen. It is
// there because the window in the backup is not always the window on the
// robot, and because testing the far side of IF (DO[33:At Home]) should not
// require standing the arm at Home first.
function refSignalReader(list, forced) {
  const bySignal = new Map();
  for (const rp of list || []) {
    if (!rp || !rp.signal || !rp.enabled) continue;
    if (!bySignal.has(rp.signal)) bySignal.set(rp.signal, []);
    bySignal.get(rp.signal).push(rp);
  }
  if (!bySignal.size) return null;
  const held = forced instanceof Set ? forced : new Set(forced || []);
  return (n, joints) => {
    if (held.has(n)) return undefined;
    const rps = bySignal.get(n);
    if (!rps || !joints) return undefined;
    return rps.some((rp) => evalRefPos(rp, joints).at);
  };
}

function planProgram(program, baseFrames, startJoints, registers = {}, opts = {}) {
  const programs = new Map();
  if (opts.programs) for (const [k, v] of opts.programs) programs.set(k, v);
  let entry;
  if (program instanceof Map) {
    for (const [k, v] of program) programs.set(k, v);
    entry = opts.entry || [...programs.keys()][0];
  } else {
    programs.set(program.name, program);
    entry = opts.entry || program.name;
  }

  // The frame the controller already had selected when this program started.
  // The program is free to change it; this is only where it begins.
  const initial = {
    utool: Number.isInteger(opts.initialUtool) ? opts.initialUtool : 0,
    uframe: Number.isInteger(opts.initialUframe) ? opts.initialUframe : 0,
  };

  // Axis and Cartesian speed limits from the backup's SYMOTN.VA, when it was
  // loaded; the datasheet values otherwise. A cell that has slowed an axis
  // then times the way it actually runs.
  const axisSpeeds = (Array.isArray(opts.axisSpeeds) && opts.axisSpeeds.length === 6)
    ? opts.axisSpeeds : MAX_JOINT_SPEED;
  const speedLim = Number.isFinite(opts.speedLim) && opts.speedLim > 0 ? opts.speedLim : null;

  const segments = [];
  const warnings = [];
  let cur = startJoints.slice();
  let t = 0;

  const onMove = (spec) => {
    // A taught P[] carries the frame it was recorded in; a PR[] does not, so
    // it takes whatever the program had selected when the line ran.
    const utNum = spec.end.ut !== undefined ? spec.end.ut : spec.utool;
    const ufNum = spec.end.uf !== undefined ? spec.end.uf : spec.uframe;
    // The interpreter hands over its own frame tables, because the program
    // may have rewritten a frame since the run began (UFRAME[n]=PR[x]); the
    // tables given to planProgram are only how the run started.
    const frames = spec.frames || baseFrames;

    if (spec.offset && spec.end.kind === 'joint') {
      warnings.push(`${spec.program} line ${spec.lineNo}: an offset applies but ${spec.end.label} is a joint position, so it was drawn without the offset`);
    }

    const end = targetPose(spec.end, utNum, ufNum, frames, spec.offset, spec.toolOffset);
    const utool = end.utool;
    const startTcp = fk(cur, utool);

    const samples = [];
    let duration;
    let unreachable = false;

    const pushSample = (frac, joints) =>
      samples.push({ f: frac, j: joints, p: origin(fk(joints, utool)) });

    const jointMoveTo = (target, pct) => {
      const maxDelta = Math.max(...target.map((v, i) => Math.abs(v - cur[i])));
      const n = Math.max(2, Math.ceil(maxDelta / JOINT_STEP_DEG));
      for (let k = 0; k <= n; k++) {
        const f = k / n;
        pushSample(f, cur.map((v, i) => v + (target[i] - v) * f));
      }
      duration = jointDuration(cur, target, pct, axisSpeeds);
      cur = target;
    };

    if (spec.type === 'J') {
      let target = end.joints;
      if (!target) {
        // Joint motion goes to the configured solution. A Cartesian point
        // carries the configuration it was taught in -- CONFIG : 'N U T, 0,
        // 0, 1' in a .LS, the same string in POSREG.VA: the arm shape, then
        // the J1 / J4 / J6 turn numbers -- and that is the solution the
        // controller drives a J move to, a full turn of J6 included. The
        // nearest solution stands in only for a point with no configuration,
        // or one taught in a shape that cannot reach it. The reach check
        // picks its solution by the same rule, so the two agree.
        const cfg = parseConfig(spec.end.config);
        let sol = cfg ? ikTaught(end.tcp, cfg, cur, utool) : null;
        if (cfg && !sol) {
          warnings.push(`${spec.program} line ${spec.lineNo}: ${spec.end.label} is taught as ${formatConfig(cfg)} but cannot be reached in that shape, so it was drawn in the nearest one`);
        }
        if (!sol) sol = ikNearest(end.tcp, cur, utool);
        if (!sol) {
          return { warning: `${spec.program} line ${spec.lineNo}: ${spec.end.label} cannot be reached in UF${ufNum}/UT${utNum} -- ${reachNote(end.tcp)}` };
        }
        target = sol.j;
      }
      jointMoveTo(target, spec.speed ? spec.speed.value : 100);
    } else {
      const endTcp = end.tcp;
      let viaTcp = null, arc = null;
      if (spec.type === 'C' && spec.via) {
        viaTcp = targetPose(spec.via, utNum, ufNum, frames, spec.offset, spec.toolOffset).tcp;
        arc = arcThrough(origin(startTcp), origin(viaTcp), origin(endTcp));
        if (!arc) warnings.push(`${spec.program} line ${spec.lineNo}: circular points are collinear, drawn as a straight line`);
      }

      const d = poseDistance(startTcp, endTcp);
      const pathLen = arc ? Math.abs(arc.sweep) * arc.radius : d.mm;
      const n = Math.max(2, Math.ceil(pathLen / LINEAR_STEP_MM), Math.ceil(d.deg / LINEAR_STEP_DEG));

      let seed = cur.slice();
      const planned = [];
      // The solver keeps the nearest solution sample to sample, so a change
      // of branch means it had no continuous way through: the wrist flipped
      // mid-move. The real controller faults a linear move that needs one.
      let startBranch = null, flipAt = null;
      for (let k = 0; k <= n; k++) {
        const f = k / n;
        let pose;
        if (arc && viaTcp) {
          pose = (f <= 0.5) ? lerpPose(startTcp, viaTcp, f * 2) : lerpPose(viaTcp, endTcp, (f - 0.5) * 2);
          const pt = arcPoint(arc, f);
          for (let i = 0; i < 3; i++) pose[i][3] = pt[i];
        } else {
          pose = lerpPose(startTcp, endTcp, f);
        }
        const sol = ikNearest(pose, seed, utool);
        if (!sol) { unreachable = true; break; }
        if (startBranch === null) startBranch = String(sol.branch);
        else if (flipAt === null && String(sol.branch) !== startBranch) flipAt = f;
        planned.push({ f, j: sol.j });
        seed = sol.j;
      }
      if (flipAt !== null && !unreachable) {
        warnings.push(`${spec.program} line ${spec.lineNo}: the arm changes configuration ` +
          `${Math.round(flipAt * 100)}% of the way to ${spec.end.label} -- the wrist flips mid-move. ` +
          'The real controller would fault or slow this move; drawn as the nearest solutions anyway.');
      }

      if (unreachable) {
        const target = end.joints || (ikNearest(endTcp, cur, utool) || {}).j;
        if (!target) {
          return { warning: `${spec.program} line ${spec.lineNo}: ${spec.end.label} cannot be reached in UF${ufNum}/UT${utNum} -- ${reachNote(endTcp)}` };
        }
        warnings.push(`${spec.program} line ${spec.lineNo}: the straight path to ${spec.end.label} leaves the work envelope, shown as a joint move`);
        jointMoveTo(target, 100);
      } else {
        for (const s of planned) pushSample(s.f, s.j);
        duration = linearDuration(pathLen, spec.speed, speedLim);
        cur = planned[planned.length - 1].j;
      }
    }

    // 'J1'..'J6', and 'J2/J3' for the interference limit (limitsBroken).
    const limitHits = new Set();
    for (const s of samples) for (const b of limitsBroken(s.j)) limitHits.add(b);
    if (limitHits.size) {
      warnings.push(`${spec.program} line ${spec.lineNo}: on the way to ${spec.end.label}, ${limitsText([...limitHits])}`);
    }

    segments.push({
      lineNo: spec.lineNo, program: spec.program, type: spec.type, step: spec.step,
      // The termination and speed as they ran: CNT R[5] and R[] speeds
      // resolve per pass, so the step's own fields cannot say what this
      // particular move did.
      term: spec.term,
      speed: spec.speed,
      label: spec.end.label, utool: utNum, uframe: ufNum,
      offset: spec.offset || null, toolOffset: spec.toolOffset || null,
      t0: t, t1: t + duration, duration,
      samples, unreachable, limitHits: [...limitHits],
      // The point as taught, kept separately because blending moves the end
      // of the path off it. The marker belongs on the point you taught; the
      // path showing it missed is the thing worth seeing.
      taught: samples[samples.length - 1].p.slice(),
      // The tool the path was drawn through, so a later pass can put new
      // joint vectors back on the same TCP.
      utoolPose: utool,
      // And the frames as they stood for THIS move, because a program can
      // rewrite them (UTOOL[n]=PR[x], UFRAME[n]=PR[x]) and then the number
      // alone no longer says where the tool is. Whoever draws this segment
      // has only the table that was loaded, which is the taught value, not
      // the one the move ran with -- and the gap between the two is the arm
      // drawn beside its own path.
      uframePose: end.uframe,
    });
    t += duration;
    return { index: segments.length - 1 };
  };

  const run = runTP({
    programs, entry, registers, frames: baseFrames, io: opts.io || {}, initial,
    onMove, getJoints: () => cur,
    maxSteps: opts.maxSteps, maxMoves: opts.maxMoves,
    trace: !!opts.trace, maxTrace: opts.maxTrace,
    stopOnUnknownInput: !!opts.stopOnUnknownInput,
    collapse: opts.collapse || [],
    timeouts: opts.timeouts || {},
    askTimeouts: !!opts.askTimeouts,
    stopAtPause: !!opts.stopAtPause,
    faultLabels: opts.faultLabels || null,
    doSignal: refSignalReader(opts.refPositions, opts.forcedDo),
  });

  // Round the CNT corners, if asked. After the whole path exists, because a
  // corner is made of two moves and the second one is not known until the
  // program has run; before the trace is cross-referenced, because this only
  // reshapes samples and leaves the segment list the same length.
  if (opts.blend) blendCorners(segments, warnings, { seconds: opts.blendSeconds });

  // Speed, acceleration and axis load along the finished path. After blending,
  // because the corner is the part of a path most worth measuring and blending
  // is what makes it measurable: a corner taken as a corner has no finite
  // acceleration to report.
  annotatePace(segments, axisSpeeds);

  // Let a segment point back at the instruction that produced it, and vice
  // versa, so the debugger and the timeline can drive each other.
  if (run.trace) {
    run.trace.forEach((e, i) => {
      if (e.move !== null && segments[e.move]) segments[e.move].traceIndex = i;
    });
  }

  const seenUtool = [...new Set(segments.map((s) => s.utool))];
  const seenUframe = [...new Set(segments.map((s) => s.uframe))];

  // A subprogram that never selects a frame inherits one on the controller.
  // Running it on its own, that inherited state is a guess we have to make.
  // With the start set to "as the caller selects", the value came from the
  // callers and the warning says which line chose it instead.
  const inh = opts.inherited || {};
  const fromCaller = (x) => x && x.how === 'caller' && x.from && x.from.length;
  const where = (x) => {
    const f = x.from[0];
    return `${f.prog} line ${f.line}${f.via ? ` (before calling ${f.via})` : ''}`;
  };
  if (segments.length && !run.env.utoolSet) {
    if (fromCaller(inh.utool)) {
      warnings.unshift(`This program never sets UTOOL_NUM, so it ran with UTOOL ${initial.utool}, as its caller selects at ${where(inh.utool)}.`);
    } else if (initial.utool === 0) {
      warnings.unshift('This program never sets UTOOL_NUM, so it ran with tool 0 (the faceplate). On the controller it would inherit the tool its caller had selected -- set the starting tool if that is wrong.');
    }
  }
  if (segments.length && !run.env.uframeSet) {
    if (fromCaller(inh.uframe)) {
      warnings.unshift(`This program never sets UFRAME_NUM, so it ran in UFRAME ${initial.uframe}, as its caller selects at ${where(inh.uframe)}.`);
    } else if (initial.uframe === 0) {
      warnings.unshift('This program never sets UFRAME_NUM, so it ran in world coordinates. On the controller it would inherit the frame its caller had selected.');
    }
  }

  // The most common reason nothing draws: the registers were never loaded.
  // Say that once, up front, rather than once per line.
  const usesPr = [...programs.values()].some((p) => p.steps.some((s) =>
    s.kind === 'motion' && s.targets.some((tg) => tg.kind === 'PR')));
  if (usesPr && (!(registers.pr instanceof Map) || registers.pr.size === 0)) {
    warnings.unshift('This program targets position registers, but none are loaded -- open POSREG.VA from the same backup to draw those moves.');
  }

  // Unknown inputs decide which branch runs, so say which ones were read.
  // Only when we actually carried on past them, though: if the run stopped to
  // ask, nothing was assumed and saying otherwise would contradict the stop.
  if (!run.needsInput) {
    const unknownDI = [...(run.env.readUnknown.DI || [])].sort((a, b) => a - b);
    if (unknownDI.length) {
      warnings.unshift(`Read ${unknownDI.map((n) => `DI[${n}]`).join(', ')} with no value set, so ${unknownDI.length > 1 ? 'they were' : 'it was'} taken as OFF. Set ${unknownDI.length > 1 ? 'them' : 'it'} if the wrong branch ran.`);
    }
    const unknownGI = [...(run.env.readUnknown.GI || [])].sort((a, b) => a - b);
    if (unknownGI.length) {
      warnings.unshift(`Read ${unknownGI.map((n) => `GI[${n}]`).join(', ')} with no value set, so ${unknownGI.length > 1 ? 'they were' : 'it was'} taken as 0.`);
    }
  }
  const unknownR = [...(run.env.readUnknown.R || [])].sort((a, b) => a - b);
  if (unknownR.length) {
    warnings.unshift(`Read ${unknownR.map((n) => `R[${n}]`).join(', ')} with no value set, so they were taken as 0.`);
  }

  return {
    segments, duration: t,
    // The Cartesian cap these timings were built against, or null when no
    // backup supplied one. On the plan because the colour scale has to agree
    // with the timings about what the machine's top speed is.
    speedLim,
    seenUtool, seenUframe,
    env: run.env,
    trace: run.trace, initialState: run.initialState,
    needsInput: run.needsInput,
    paused: run.paused || null,
    executed: { steps: run.steps, moves: run.moves },
    // Where a paused run stopped is the first thing to read, ahead of the
    // notes about frames and unset inputs that explain it.
    warnings: (() => {
      const all = warnings.concat(run.warnings, (programs.get(entry) || {}).warnings || []);
      const i = run.paused ? all.findIndex((w) => /^(Paused at|Stuck in a loop) /.test(w)) : -1;
      return i > 0 ? [all[i], ...all.slice(0, i), ...all.slice(i + 1)] : all;
    })(),
  };
}

// Joint position at time `t` along the plan.
function sampleAt(plan, t) {
  if (!plan.segments.length) return null;
  const last = plan.segments[plan.segments.length - 1];
  if (t >= last.t1) {
    return { j: last.samples[last.samples.length - 1].j, segment: last, f: 1 };
  }
  let seg = plan.segments[0];
  for (const s of plan.segments) { if (t >= s.t0) seg = s; else break; }
  const f = seg.duration > 0 ? (t - seg.t0) / seg.duration : 0;

  const ss = seg.samples;
  let i = 0;
  while (i < ss.length - 2 && ss[i + 1].f < f) i++;
  const a = ss[i], b = ss[Math.min(i + 1, ss.length - 1)];
  const span = b.f - a.f;
  const local = span > 1e-9 ? (f - a.f) / span : 0;
  return { j: a.j.map((v, k) => v + (b.j[k] - v) * local), segment: seg, f };
}

// Polyline of TCP points for the on-screen trace, one entry per sample.
function tracePoints(plan) {
  const pts = [];
  for (const seg of plan.segments) {
    for (const s of seg.samples) {
      pts.push({
        p: s.p, type: seg.type, lineNo: seg.lineNo,
        // Carried through so the trace can be coloured by any of them without
        // walking the segments again on every redraw.
        v: s.v || 0, a: s.a || 0, axisPct: s.axisPct || 0,
      });
    }
  }
  return pts;
}

Object.assign(S, { MAX_JOINT_SPEED, DEFAULT_SPEEDLIM, planProgram, sampleAt, tracePoints });
})(typeof window !== 'undefined' ? window : globalThis);

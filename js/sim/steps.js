/* GENERATED from SimBot 14599f4+uncommitted by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/lsparse.js (in part: MOTION, TARGET, TARGET_VIA_R, SPEED, TERM, stripTerminator, topLevelColon, parseOptions, parseStep).
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  module.exports = S;
}

// Parser for FANUC TP programs saved as ASCII listings (.LS).
//
// Handles the parts that describe where the arm goes: J/L/C motion lines,
// P[] and PR[] targets, the /POS block in either Cartesian or joint form, and
// the UTOOL_NUM/UFRAME_NUM statements that change how positions are read.
// Everything else -- I/O, registers, calls, conditions -- is kept for display
// but not executed.
//
// Motion options are sorted into three buckets: ones that don't move the path
// (payload switching, accel, distance-before I/O), ones we can resolve
// (Offset with an explicit PR), and ones we can't (a bare Offset, which needs
// an OFFSET CONDITION executed at run time). Only the last kind earns a
// warning -- warning about the harmless ones just trains you to ignore them.

const MOTION = /^\s*(\d+)\s*:\s*(J|L|C|A)\s+(.*)$/;

const TARGET = /^(P|PR)\s*\[\s*(\d+)\s*(?::[^\]]*)?\]\s*(.*)$/;

// An indirect target: PR[R[20]], where a register says which point. The
// pendant allows a register in that slot and nothing else -- no arithmetic --
// so this matches exactly what can be typed rather than a general expression.
// Which point it means is not known until the register is read, so the id is
// left to the interpreter.
const TARGET_VIA_R = /^(P|PR)\s*\[\s*R\s*\[\s*(\d+)\s*(?::[^\]]*)?\]\s*\]\s*(.*)$/;

const SPEED = /^(?:(\d+(?:\.\d+)?)|R\s*\[\s*(\d+)\s*(?::[^\]]*)?\])\s*(%|mm\/sec|cm\/min|inch\/min|deg\/sec|sec|msec)\s*(.*)$/;

// CNT takes a number or a register: CNT100, CNT R[5]. The register form is
// resolved when the move runs, since that is when the register has its value.
const TERM = /^(FINE|CNT\s*(?:\d+|R\s*\[\s*\d+\s*(?::[^\]]*)?\]))\s*(.*)$/i;

// Only the statement terminator comes off. '!' is NOT a general comment
// marker: it starts a remark at the beginning of a statement, but inside an
// expression it is logical NOT, as in IF (!DI[1]),JMP LBL[9]. Stripping from
// the first '!' silently turns that line into nothing.
function stripTerminator(line) {
  return line.replace(/;\s*$/, '').trimEnd();
}

// Index of the first ':' not inside [...], or -1.
function topLevelColon(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '[') depth++;
    else if (c === ']') depth = Math.max(0, depth - 1);
    else if (c === ':' && depth === 0) return i;
  }
  return -1;
}

function parseOptions(raw) {
  const opt = { raw, offsetPr: null, bareOffset: false, toolOffset: false, skip: false };
  const withPr = /Offset\s*,\s*PR\s*\[\s*(\d+)\s*(?::[^\]]*)?\]/i.exec(raw);
  if (withPr) opt.offsetPr = Number(withPr[1]);
  else if (/\bOffset\b/i.test(raw)) opt.bareOffset = true;
  if (/\bTool_Offset\b/i.test(raw)) opt.toolOffset = true;
  if (/\bSkip\b/i.test(raw)) opt.skip = true;
  return opt;
}

// One statement of /MN -- a whole logical line, its terminator already off --
// as a step. On its own so that something which has split a listing into
// lines some other way can still classify them exactly as parseLS does.
// Warnings about the line are pushed onto `warnings`.
function parseStep(line, warnings = []) {
  const mm = MOTION.exec(line);
  if (!mm) {
    const n = (/^\s*(\d+)\s*:/.exec(line) || [, null])[1];
    const ut = /UTOOL_NUM\s*=\s*(\d+)/.exec(line);
    const uf = /UFRAME_NUM\s*=\s*(\d+)/.exec(line);
    if (ut) return { kind: 'utool', n: Number(n), value: Number(ut[1]), raw: line.trim() };
    if (uf) return { kind: 'uframe', n: Number(n), value: Number(uf[1]), raw: line.trim() };
    return { kind: 'other', n: n ? Number(n) : null, raw: line.trim() };
  }

  const [, nStr, motionType, restAll] = mm;
  const n = Number(nStr);

  // Circular moves carry two positions: the via point then the end point.
  const targets = [];
  let rest = restAll.trim();
  const wanted = (motionType === 'C') ? 2 : 1;
  let ok = true;
  let viaOptions = null;
  for (let k = 0; k < wanted; k++) {
    if (k === 1) {
      // On the pendant a circular move is two lines: the via point with its
      // own options, then ':' and the end point with speed and termination:
      //   C P[45] Offset,PR[46:OFFSET5]
      //     :  P[58] 30mm/sec CNT100 PTH Offset,PR[46:OFFSET5]
      // The ':' that splits them is the first one outside brackets (the
      // register comment in PR[46:OFFSET5] has one of its own). Older
      // listings and hand-written ones put the end point straight after
      // the via, with no ':' at all.
      const cut = topLevelColon(rest);
      if (cut >= 0) {
        const before = rest.slice(0, cut).trim();
        if (before) viaOptions = before;
        rest = rest.slice(cut + 1).trim();
      }
    }
    const tm = TARGET.exec(rest);
    if (tm) {
      targets.push({ kind: tm[1], id: Number(tm[2]) });
      rest = tm[3].trim();
      continue;
    }
    const im = TARGET_VIA_R.exec(rest);
    if (!im) { ok = false; break; }
    targets.push({ kind: im[1], register: Number(im[2]) });
    rest = im[3].trim();
  }
  if (!ok) {
    warnings.push(`Line ${n}: could not read the destination, skipped`);
    return { kind: 'other', n, raw: line.trim() };
  }

  const sm = SPEED.exec(rest);
  let speed = null;
  if (sm) {
    speed = sm[1] !== undefined
      ? { value: Number(sm[1]), unit: sm[3] }
      : { register: Number(sm[2]), unit: sm[3] };
    rest = sm[4].trim();
  } else {
    warnings.push(`Line ${n}: no speed found, using the default`);
  }

  const tm = TERM.exec(rest);
  let term = { type: 'FINE' };
  if (tm) {
    const t = tm[1].toUpperCase().replace(/\s+/g, '');
    if (t === 'FINE') term = { type: 'FINE' };
    else {
      const viaR = /^CNTR\[(\d+)/.exec(t);
      term = viaR
        ? { type: 'CNT', register: Number(viaR[1]) }
        : { type: 'CNT', value: Number(t.slice(3)) };
    }
    rest = tm[2].trim();
  }

  // A bare Offset / Tool_Offset is not a problem at parse time: the
  // interpreter resolves it from whatever OFFSET CONDITION has run, and
  // complains only if none has.
  const options = parseOptions(rest);
  if (options.skip) {
    warnings.push(`Line ${n}: has a Skip condition, so the real move may stop short of the point drawn`);
  }

  // The controller applies the via point's own Offset to the via point. The
  // run applies the end point's to both, which is the same thing whenever
  // they agree -- and on every arc seen so far they do. Say so when not.
  if (viaOptions) {
    const via = parseOptions(viaOptions);
    if (via.offsetPr !== options.offsetPr || via.bareOffset !== options.bareOffset
        || via.toolOffset !== options.toolOffset) {
      warnings.push(`Line ${n}: the via point's offset differs from the end point's; both are drawn with the end point's`);
    }
  }

  return { kind: 'motion', n, type: motionType, targets, speed, term, options, viaOptions, raw: line.trim() };
}

Object.assign(S, { parseStep });
})(typeof window !== 'undefined' ? window : globalThis);

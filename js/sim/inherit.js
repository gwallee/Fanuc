/* GENERATED from SimBot 14599f4+uncommitted by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/inherit.js.
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  module.exports = S;
}

// The tool and user frame a program starts with.
//
// UTOOL_NUM and UFRAME_NUM are controller state, not program state: a
// subprogram that never selects one runs with whatever its caller had
// selected at the CALL. _TOOL_MAINT is the example -- it never sets UTOOL_NUM,
// and run with tool 0 its moves are drawn at the faceplate instead of the
// gripper. On the robot it is only ever reached from _SAFE, which selects
// UTOOL 1 a few lines before the CALL.
//
// So the starting value is read from the callers: for every CALL of the
// program, the last <kind>_NUM=n above it in the caller's text; a caller that
// selects none inherits in turn, so its own callers are asked (a few levels
// up). Text order, not control flow -- the same rough answer a person gives by
// scrolling up from the CALL. When every caller agrees, that is the answer.
// When the program is never called (a main program, or one run from the
// pendant), the backup's own habit stands in: if nearly every selection in it
// is the same number, that number.

const INHERIT_MAX_DEPTH = 4;
const INHERIT_HABIT_SHARE = 0.75;

const inhBody = (raw) => String(raw || '').replace(/^\s*\d+\s*:\s*/, '').trim();
const inhEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// -> { n, how: 'caller' | 'backup', from: [{ prog, line, via? }] }, or
//    { n: null, conflict: [...] } when callers disagree, or null.
function inheritedFrame(programs, entry, kind) {
  if (!programs || !entry) return null;
  const setRe = new RegExp(`^${kind}_NUM\\s*=\\s*(\\d+)\\b`, 'i');
  const list = [...programs.values()].filter((p) => p && Array.isArray(p.steps));

  const callersOf = (name) => {
    const callRe = new RegExp(`\\bCALL\\s+${inhEscape(name)}(?![\\w$])`, 'i');
    const out = [];
    for (const p of list) {
      if (String(p.name).toUpperCase() === String(name).toUpperCase()) continue;
      p.steps.forEach((s, i) => {
        const body = inhBody(s.raw);
        if (body && !body.startsWith('!') && callRe.test(body)) out.push({ p, i });
      });
    }
    return out;
  };

  const resolve = (name, depth, seen) => {
    const found = [];
    for (const { p, i } of callersOf(name)) {
      let hit = null;
      for (let k = i - 1; k >= 0; k--) {
        const m = setRe.exec(inhBody(p.steps[k].raw));
        if (m) { hit = { n: Number(m[1]), prog: p.name, line: p.steps[k].n ?? k + 1 }; break; }
      }
      if (hit) { found.push(hit); continue; }
      if (depth >= INHERIT_MAX_DEPTH || seen.has(p.name)) continue;
      seen.add(p.name);
      for (const up of resolve(p.name, depth + 1, seen)) found.push({ ...up, via: p.name });
    }
    return found;
  };

  const from = resolve(entry, 0, new Set([entry]));
  const values = [...new Set(from.map((f) => f.n))];
  if (values.length === 1) return { n: values[0], how: 'caller', from };
  if (values.length > 1) return { n: null, conflict: from };

  const counts = new Map();
  let total = 0;
  for (const p of list) {
    for (const s of p.steps) {
      const m = setRe.exec(inhBody(s.raw));
      if (!m) continue;
      const n = Number(m[1]);
      counts.set(n, (counts.get(n) || 0) + 1);
      total++;
    }
  }
  if (!total) return null;
  let best = null;
  for (const [n, c] of counts) if (!best || c > best.c) best = { n, c };
  if (best.c / total < INHERIT_HABIT_SHARE) return null;
  return { n: best.n, how: 'backup', count: best.c, total, from: [] };
}

// One line saying where an inherited value came from.
function describeInherited(kind, inh) {
  if (!inh || inh.n === null || inh.n === undefined) return '';
  if (inh.how === 'caller') {
    const f = inh.from[0];
    const more = inh.from.length > 1 ? ` (and ${inh.from.length - 1} more call${inh.from.length > 2 ? 's' : ''})` : '';
    return `${kind} ${inh.n}, selected by ${f.prog} line ${f.line}${f.via ? ` before calling ${f.via}` : ''}${more}`;
  }
  return `${kind} ${inh.n}, which ${inh.count} of the backup's ${inh.total} ${kind}_NUM selections use`;
}

Object.assign(S, { inheritedFrame, describeInherited });
})(typeof window !== 'undefined' ? window : globalThis);

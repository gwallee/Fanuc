/* GENERATED from SimBot b2a76a1 by tools/sync-simbot.js — edit in SimBot.
 * Source: SimBot src/interp.js.
 * Never edit this file: change SimBot's src/, run its tests, then re-run the tool. */
(function (global) {
'use strict';
var S = global.FanucSim || (global.FanucSim = {});
if (typeof module !== 'undefined' && module.exports) {
  require('./kinematics.js');
  module.exports = S;
}
const { fk, poseToWpr, wprToPose, invert, mul } = S;

// A small interpreter for FANUC TP programs.
//
// Reading a .LS top to bottom is not enough on a real cell: the program picks
// its frame with IF/JMP, computes its target into a position register, and
// gets its offsets from a subprogram called with arguments. This executes the
// logic instead, so the moves that come out are the ones the controller would
// actually make for a given set of registers and inputs.
//
// It is an interpreter, not an emulator. Timing, I/O hardware and motion
// overlap do not exist here: WAIT always succeeds immediately, and digital
// inputs hold whatever you tell them to hold. Those assumptions are reported
// rather than hidden, because they are what decides which branch is taken.
//
// Supported: LBL / JMP / IF-JMP / IF-THEN-ELSE-ENDIF / SELECT, R[] and PR[]
// assignment including element and indirect forms, UTOOL_NUM / UFRAME_NUM,
// OFFSET CONDITION and TOOL_OFFSET CONDITION, CALL with AR[] arguments,
// DO/RO/F/GO writes, and DI/DO/F/GI reads.

const DEG_ = Math.PI / 180;

// Thrown when the program reads an input we have no value for. Rather than
// pretending it is 0 and drawing a path that was never chosen, execution
// stops and asks. Caught in runTP; never escapes this module.
const NEED_INPUT = Symbol('need-input');

// Inputs worth stopping for. A flag is the program's own scratch bit, so an
// unset one really is off. A numeric register is different: it is the cell's
// memory, not the program's -- a guard like IF R[50]>2 on a register the
// backup never gave a value is a guess, the same as an input, and deserves
// the same question rather than a silent zero.
//
// A DO is in the same position as a register, and for the same reason: the
// one being read is usually not this program's output at all. Reference
// position signals (DO[33] "At Home"), interlocks another task drives, a
// gripper's own feedback -- a program that tests one and has never written it
// is reading the cell, and calling that OFF decides its branch on nothing.
// Ones a reference position does drive never get here: doSignal answers them
// from the joints before the read reaches this table. See `num`, which asks
// only for a DO read through DO[] -- UO and RO share this table without
// sharing its numbering, so a question about them would name the wrong wire.
//
// A flag is the same argument once more. F[] is global to the controller, not
// local to a program, and background logic is where a cell keeps its
// interlocks -- F[181] through F[192] standing for "zone clear", maintained
// by a BG logic program nothing here runs. A flag a program sets before it
// reads never arrives here, because by then it has a value; one it reads
// first belongs to something else, and guessing OFF for it is the same silent
// wrong answer as for a DO.
const ASKABLE = new Set(['DI', 'GI', 'R', 'F']);

// ------------------------------------------------------------- tokeniser

const PUNCT2 = ['<=', '>=', '<>'];

// TP's built-in functions. Trig works in degrees, like everything else on the
// pendant. Leaving these unimplemented would be worse than refusing them:
// they carry the pallet-angle maths, and a silent 0 yields a plausible path
// that is wrong.
const FUNCS = new Set([
  'ABS', 'SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN', 'ATAN2',
  'SQRT', 'LN', 'EXP', 'TRUNC', 'INT', 'ROUND',
]);

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== "'") j++;
      out.push({ t: 'str', v: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      out.push({ t: 'num', v: Number(src.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$.]/.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (PUNCT2.includes(two)) { out.push({ t: 'p', v: two }); i += 2; continue; }
    // Anything else is punctuation. Being permissive here matters: the text
    // inside a [n:comment] can contain almost anything.
    out.push({ t: 'p', v: c });
    i++;
  }
  return out;
}

// --------------------------------------------------------------- parsing

class Parser {
  constructor(tokens) { this.ts = tokens; this.i = 0; }
  peek(k = 0) { return this.ts[this.i + k]; }
  next() { return this.ts[this.i++]; }
  atPunct(v) { const t = this.peek(); return t && t.t === 'p' && t.v === v; }
  atId(v) { const t = this.peek(); return t && t.t === 'id' && t.v.toUpperCase() === v; }
  eatPunct(v) { if (this.atPunct(v)) { this.i++; return true; } return false; }
  expectPunct(v) {
    if (!this.eatPunct(v)) throw new Error(`expected "${v}"`);
  }

  // [ expr ] or [ expr , expr ] with an optional ":comment" that is skipped.
  index() {
    this.expectPunct('[');
    const first = this.expr();
    let second = null;
    if (this.eatPunct(',')) second = this.expr();
    if (this.atPunct(':')) {
      // Skip the comment text to the matching close bracket.
      let depth = 0;
      while (this.peek()) {
        if (this.atPunct('[')) depth++;
        else if (this.atPunct(']')) { if (depth === 0) break; depth--; }
        this.i++;
      }
    }
    this.expectPunct(']');
    return [first, second];
  }

  primary() {
    const t = this.peek();
    if (!t) throw new Error('unexpected end of statement');

    if (t.t === 'num') { this.i++; return { k: 'num', v: t.v }; }
    if (t.t === 'str') { this.i++; return { k: 'str', v: t.v }; }

    if (this.eatPunct('(')) {
      const e = this.orExpr();
      this.expectPunct(')');
      return e;
    }
    if (this.eatPunct('-')) return { k: 'neg', a: this.primary() };
    if (this.eatPunct('!')) return { k: 'not', a: this.primary() };

    if (t.t === 'id') {
      const name = t.v.toUpperCase();
      this.i++;
      if (name === 'ON') return { k: 'num', v: 1 };
      if (name === 'OFF') return { k: 'num', v: 0 };
      if (FUNCS.has(name)) {
        const [a, b] = this.index();
        return { k: 'fn', fn: name, a, b };
      }
      if (this.atPunct('[')) {
        const [a, b] = this.index();
        return { k: 'ref', name, a, b };
      }
      return { k: 'sym', name };
    }
    throw new Error(`unexpected "${t.v}"`);
  }

  // TP evaluates arithmetic strictly left to right; there is no precedence.
  expr() {
    let left = this.primary();
    for (;;) {
      const t = this.peek();
      if (!t) break;
      let op = null;
      if (t.t === 'p' && ['+', '-', '*', '/'].includes(t.v)) op = t.v;
      else if (t.t === 'id' && ['DIV', 'MOD'].includes(t.v.toUpperCase())) op = t.v.toUpperCase();
      if (!op) break;
      this.i++;
      left = { k: 'bin', op, a: left, b: this.primary() };
    }
    return left;
  }

  comparison() {
    const left = this.expr();
    const t = this.peek();
    if (t && t.t === 'p' && ['=', '<', '>', '<=', '>=', '<>'].includes(t.v)) {
      this.i++;
      return { k: 'cmp', op: t.v, a: left, b: this.expr() };
    }
    return left;
  }

  andExpr() {
    let left = this.comparison();
    while (this.atId('AND')) { this.i++; left = { k: 'and', a: left, b: this.comparison() }; }
    return left;
  }

  orExpr() {
    let left = this.andExpr();
    while (this.atId('OR')) { this.i++; left = { k: 'or', a: left, b: this.andExpr() }; }
    return left;
  }
}

function parseExpr(src) {
  const p = new Parser(tokenize(src));
  const e = p.orExpr();
  return e;
}

// ------------------------------------------------------- instruction kinds

const RE = {
  label: /^LBL\s*\[\s*(\d+)[^\]]*\]\s*$/i,
  jmp: /^JMP\s+LBL\s*\[\s*(\d+)[^\]]*\]\s*$/i,
  ifThen: /^IF\s+(.*?)\s+THEN\s*$/i,
  ifAct: /^IF\s+(.*?)\s*,\s*(.+)$/i,
  else: /^ELSE\s*$/i,
  endif: /^ENDIF\s*$/i,
  select: /^SELECT\s+(.*)$/i,
  for: /^FOR\s+R\s*\[\s*(\d+)[^\]]*\]\s*=\s*(.+?)\s+(TO|DOWNTO)\s+(.+?)\s*$/i,
  endfor: /^ENDFOR\s*$/i,
  offsetCond: /^OFFSET\s+CONDITION\s+PR\s*\[\s*(\d+)[^\]]*\]\s*(.*)$/i,
  toolOffsetCond: /^TOOL_OFFSET\s+CONDITION\s+PR\s*\[\s*(\d+)[^\]]*\]\s*(.*)$/i,
  call: /^CALL\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\((.*)\))?\s*$/i,
  assign: /^([A-Za-z_$][A-Za-z0-9_$.]*)\s*(\[[^=]*\])?\s*=\s*(.+)$/,
  wait: /^WAIT\s+(.*)$/i,
  payload: /^PAYLOAD\s*\[/i,
  simple: /^(PAUSE|ABORT|END|RETURN|HOLD|RESUME|UNLOCK|LOCK)\b/i,
  comment: /^!/,
  // Statements that exist but cannot move the arm, plus lines the programmer
  // disabled with a leading //.
  ignorable: /^(\/\/|COL\s+GUARD|SKIP\s+CONDITION|MESSAGE\s*\[|UALM\s*\[|TIMER\s*\[|RSR\s*\[|MONITOR\b|STOP\s+MONITOR|JOINT_MAX_SPEED|LINEAR_MAX_SPEED|OVERRIDE\b|DIAG\b)/i,
};

// Split a call argument list on commas that are not inside brackets.
function splitArgs(src) {
  const out = [];
  let depth = 0, start = 0, inStr = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'") inStr = !inStr;
    if (inStr) continue;
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ',' && depth === 0) { out.push(src.slice(start, i)); start = i + 1; }
  }
  if (src.slice(start).trim()) out.push(src.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

// Turn one raw statement into something executable. Returns null for lines
// that have no effect on where the arm goes.
function parseInstruction(raw) {
  const body = raw.replace(/^\s*\d+\s*:\s*/, '').trim();
  if (!body || RE.comment.test(body) || RE.ignorable.test(body)) return { k: 'nop' };

  let m;
  if ((m = RE.label.exec(body))) return { k: 'label', n: Number(m[1]) };
  if ((m = RE.jmp.exec(body))) return { k: 'jmp', n: Number(m[1]) };
  if (RE.else.test(body)) return { k: 'else' };
  if (RE.endif.test(body)) return { k: 'endif' };

  if ((m = RE.ifThen.exec(body))) {
    return { k: 'ifThen', cond: safeParse(m[1]) };
  }
  if (/^IF\b/i.test(body) && (m = RE.ifAct.exec(body))) {
    return { k: 'ifAct', cond: safeParse(m[1]), act: parseInstruction(m[2]) };
  }
  if ((m = RE.for.exec(body))) {
    return {
      k: 'for', reg: Number(m[1]),
      from: safeParse(m[2]), to: safeParse(m[4]),
      dir: m[3].toUpperCase() === 'DOWNTO' ? -1 : 1,
    };
  }
  if (RE.endfor.test(body)) return { k: 'endfor' };
  if ((m = RE.offsetCond.exec(body))) return { k: 'offsetCond', pr: Number(m[1]) };
  if ((m = RE.toolOffsetCond.exec(body))) return { k: 'toolOffsetCond', pr: Number(m[1]) };
  if ((m = RE.call.exec(body))) {
    return { k: 'call', name: m[1].toUpperCase(), args: m[2] ? splitArgs(m[2]).map(safeParse) : [] };
  }
  if ((m = RE.select.exec(body))) return { k: 'select', raw: m[1] };
  if (RE.wait.test(body)) {
    const to = /TIMEOUT\s*,\s*LBL\s*\[\s*(\d+)/i.exec(body);
    return { k: 'wait', timeoutLabel: to ? Number(to[1]) : null };
  }
  if (RE.payload.test(body)) return { k: 'nop' };
  if ((m = RE.simple.exec(body))) {
    const w = m[1].toUpperCase();
    if (w === 'ABORT') return { k: 'abort' };
    if (w === 'PAUSE') return { k: 'pause' };
    return { k: (w === 'END' || w === 'RETURN') ? 'return' : 'nop' };
  }

  if ((m = RE.assign.exec(body))) {
    const name = m[1].toUpperCase();
    const idx = m[2] ? safeIndex(m[2]) : [null, null];
    const value = m[3].trim();
    if (name.startsWith('$')) {
      // The system variables behind the pendant's frame handling. Writing
      // $MNUFRAMENUM selects a frame, like UFRAME_NUM; writing $MNUFRAME
      // rewrites a frame's data. Their first index is the motion group.
      if (name === '$MNUFRAMENUM') return { k: 'assign', name: 'UFRAME_NUM', a: null, b: null, group: idx[0], value };
      if (name === '$MNUTOOLNUM') return { k: 'assign', name: 'UTOOL_NUM', a: null, b: null, group: idx[0], value };
      if (name === '$MNUFRAME') return { k: 'assign', name: 'UFRAME', a: idx[1], b: null, group: idx[0], value };
      if (name === '$MNUTOOL') return { k: 'assign', name: 'UTOOL', a: idx[1], b: null, group: idx[0], value };
      return { k: 'nop' };                                   // any other system variable
    }
    return { k: 'assign', name, a: idx[0], b: idx[1], value };
  }

  return { k: 'unknown', raw: body };
}

function safeParse(src) {
  try { return parseExpr(src); } catch (e) { return { k: 'bad', src, msg: e.message }; }
}

function safeIndex(src) {
  try {
    const p = new Parser(tokenize(src));
    return p.index();
  } catch { return [null, null]; }
}

// ------------------------------------------------------------- evaluation

const ELEMENTS = ['x', 'y', 'z', 'w', 'p', 'r'];

function emptyCartesian() {
  return { kind: 'cartesian', x: 0, y: 0, z: 0, w: 0, p: 0, r: 0 };
}

class Env {
  constructor({ registers = {}, io = {}, frames = {} } = {}) {
    this.R = new Map();
    if (registers.r) for (const [k, v] of registers.r) this.R.set(k, v.value ?? v);
    this.PR = new Map();
    if (registers.pr) for (const [k, v] of registers.pr) this.PR.set(k, { ...v });
    // The program may rewrite frame data (UFRAME[n]=PR[x]), and each run must
    // start from the taught table, not from what the last run wrote -- so the
    // tables are copied. Entries are replaced whole, never mutated, which is
    // why a shallow copy of each table is enough.
    this.frames = {
      ...frames,
      utool: { ...(frames.utool || {}) },
      uframe: { ...(frames.uframe || {}) },
    };
    this.DI = new Map(Object.entries(io.DI || {}).map(([k, v]) => [Number(k), v ? 1 : 0]));
    this.DO = new Map(Object.entries(io.DO || {}).map(([k, v]) => [Number(k), v ? 1 : 0]));
    this.F = new Map(Object.entries(io.F || {}).map(([k, v]) => [Number(k), v ? 1 : 0]));
    this.GI = new Map(Object.entries(io.GI || {}).map(([k, v]) => [Number(k), Number(v)]));
    this.GO = new Map();
    this.SR = new Map();
    this.utool = 0;
    this.uframe = 0;
    this.offsetPr = null;
    this.toolOffsetPr = null;
    this.readUnknown = { DI: new Set(), DO: new Set(), F: new Set(), R: new Set(), GI: new Set() };
    this.touched = { R: new Set(), PR: new Set(), DO: new Set(), DI: new Set(), F: new Set(), GI: new Set() };
    // Set to an array by the current instruction while tracing.
    this.pending = null;

    // Which registers hold a value that came, directly or indirectly, from an
    // input with no value. A guard built on one of those cannot be decided,
    // and a position computed from one is approximate.
    this.taint = new Set();
    this.taintPr = new Set();
    this.sawUnknown = false;

    // Position registers a move actually went to. Not the same as the ones
    // written in the program text: an indirect target is only ever known here.
    this.usedPr = new Set();
  }

  // `ask` overrides the ASKABLE table for one read: DO[] passes true and
  // UO[]/RO[] pass false, because all three land in this same map.
  num(map, kind, n, ask) {
    // Mark it touched either way. An input read without a value is the most
    // interesting one there is: it decided a branch on a guess.
    this.touched[kind]?.add(n);
    if (!map.has(n)) {
      this.readUnknown[kind]?.add(n);
      this.sawUnknown = true;
      // An input is always worth asking about. A register only when it is
      // deciding something -- a condition, a loop bound, a move's target --
      // because R[1]=R[1]+1 seeding a counter from nothing is normal TP and
      // an interrogation at every such line would teach you to turn asking
      // off.
      const askable = ask === undefined
        ? ASKABLE.has(kind) && (kind !== 'R' || this.askContext)
        : ask;
      if (this.stopOnUnknownInput && askable) {
        this.needInput = {
          kind, index: n,
          label: labelFor(this.currentSite && this.currentSite.raw, kind, n),
          site: this.currentSite,
        };
        throw NEED_INPUT;
      }
      return 0;
    }
    if (kind === 'R' && this.taint.has(n)) this.sawUnknown = true;
    return map.get(n);
  }

  // Evaluate something and report whether anything unknown fed into it.
  evalTracked(node, frame) {
    this.sawUnknown = false;
    const v = evalNode(node, this, frame);
    return { value: v, unknown: this.sawUnknown };
  }

  mapFor(kind) {
    switch (kind) {
      case 'R': return this.R;
      case 'PR': return this.PR;
      case 'DO': return this.DO;
      case 'DI': return this.DI;
      case 'F': return this.F;
      case 'GO': return this.GO;
      case 'SR': return this.SR;
      default: return null;
    }
  }

  peek(kind, key) {
    if (kind === 'UTOOL') return this.utool;
    if (kind === 'UFRAME') return this.uframe;
    if (kind === 'OFFSET') return this.offsetPr;
    if (kind === 'TOOLOFFSET') return this.toolOffsetPr;
    const m = this.mapFor(kind);
    if (!m) return undefined;
    const v = m.get(key);
    return kind === 'PR' ? snapPr(v) : v;
  }

  // Every state change goes through here so the trace can record it without
  // the writers having to think about it.
  write(kind, key, value) {
    const before = this.pending ? this.peek(kind, key) : undefined;
    if (kind === 'UTOOL') this.utool = value;
    else if (kind === 'UFRAME') this.uframe = value;
    else if (kind === 'OFFSET') this.offsetPr = value;
    else if (kind === 'TOOLOFFSET') this.toolOffsetPr = value;
    else {
      const m = this.mapFor(kind);
      if (!m) return;
      m.set(key, value);
      this.touched[kind]?.add(key);
    }
    if (this.pending) {
      this.pending.push({ k: kind, key, from: before, to: kind === 'PR' ? snapPr(value) : value });
    }
  }

  // Frame data, as opposed to frame selection: UFRAME[n]=PR[x] rewrites what
  // frame n is, where UFRAME_NUM=n picks which one is active.
  writeFrame(which, n, wpr) {
    const table = this.frames[which];
    const before = table[n];
    table[n] = wpr;
    if (this.pending) {
      this.pending.push({
        k: which === 'utool' ? 'UTOOLDATA' : 'UFRAMEDATA',
        key: n, from: before, to: { ...wpr },
      });
    }
  }
}

// TP writes the signal's comment into the statement, so the friendly name is
// right there in the line that read it.
function labelFor(raw, kind, n) {
  if (!raw) return '';
  const m = new RegExp(`${kind}\\s*\\[\\s*${n}\\s*:\\s*([^\\]]*)\\]`).exec(raw);
  return m ? m[1].trim() : '';
}

// Position registers are mutated in place by element writes, so the trace
// needs its own copy rather than a reference.
function snapPr(v) {
  if (!v) return v;
  return v.j ? { ...v, j: v.j.slice() } : { ...v };
}

function evalNode(node, env, frame) {
  if (!node) return 0;
  switch (node.k) {
    case 'num': return node.v;
    case 'str': return node.v;
    case 'neg': return -evalNode(node.a, env, frame);
    case 'not': return evalNode(node.a, env, frame) ? 0 : 1;
    case 'fn': {
      const x = evalNode(node.a, env, frame);
      const y = node.b !== null && node.b !== undefined ? evalNode(node.b, env, frame) : null;
      const clamp = (v) => Math.max(-1, Math.min(1, v));
      switch (node.fn) {
        case 'ABS': return Math.abs(x);
        case 'SIN': return Math.sin(x * DEG_);
        case 'COS': return Math.cos(x * DEG_);
        case 'TAN': return Math.tan(x * DEG_);
        case 'ASIN': return Math.asin(clamp(x)) / DEG_;
        case 'ACOS': return Math.acos(clamp(x)) / DEG_;
        case 'ATAN': return Math.atan(x) / DEG_;
        case 'ATAN2': return Math.atan2(x, y ?? 0) / DEG_;
        case 'SQRT': return x < 0 ? 0 : Math.sqrt(x);
        case 'LN': return x <= 0 ? 0 : Math.log(x);
        case 'EXP': return Math.exp(x);
        case 'TRUNC': case 'INT': return Math.trunc(x);
        case 'ROUND': return Math.round(x);
        default: return 0;
      }
    }
    case 'and': return (evalNode(node.a, env, frame) && evalNode(node.b, env, frame)) ? 1 : 0;
    case 'or': return (evalNode(node.a, env, frame) || evalNode(node.b, env, frame)) ? 1 : 0;
    case 'sym': {
      if (node.name === 'ON' || node.name === 'TRUE') return 1;
      if (node.name === 'OFF' || node.name === 'FALSE') return 0;
      return 0;
    }
    case 'bin': {
      const a = evalNode(node.a, env, frame), b = evalNode(node.b, env, frame);
      switch (node.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return b === 0 ? 0 : a / b;
        case 'DIV': return b === 0 ? 0 : Math.trunc(a / b);
        case 'MOD': return b === 0 ? 0 : a % b;
        default: return 0;
      }
    }
    case 'cmp': {
      const a = evalNode(node.a, env, frame), b = evalNode(node.b, env, frame);
      switch (node.op) {
        case '=': return a === b ? 1 : 0;
        case '<>': return a !== b ? 1 : 0;
        case '<': return a < b ? 1 : 0;
        case '>': return a > b ? 1 : 0;
        case '<=': return a <= b ? 1 : 0;
        case '>=': return a >= b ? 1 : 0;
        default: return 0;
      }
    }
    case 'ref': {
      const n = Math.round(evalNode(node.a, env, frame));
      switch (node.name) {
        case 'R': return env.num(env.R, 'R', n);
        case 'AR': return frame && frame.args ? (frame.args[n - 1] ?? 0) : 0;
        case 'DI': case 'UI': case 'RI': return env.num(env.DI, 'DI', n);
        case 'DO':
          if (env.doSignal) {
            const v = env.doSignal(n, env.getJoints ? env.getJoints() : null);
            if (v !== undefined) { env.touched.DO.add(n); return v ? 1 : 0; }
          }
          return env.num(env.DO, 'DO', n, true);
        case 'UO': case 'RO': return env.num(env.DO, 'DO', n, false);
        case 'F': return env.num(env.F, 'F', n);
        case 'GI': return env.num(env.GI, 'GI', n);
        case 'GO': return env.GO.get(n) ?? 0;
        case 'PR': {
          const pr = env.PR.get(n);
          const el = node.b ? Math.round(evalNode(node.b, env, frame)) : null;
          if (!pr || el === null) return 0;
          return prElement(pr, el);
        }
        case 'TIMER': return 0;
        default: return 0;
      }
    }
    case 'bad': return 0;
    default: return 0;
  }
}

function prElement(pr, el) {
  if (!pr || el < 1 || el > 6) return 0;
  if (pr.kind === 'joint') return pr.j[el - 1] ?? 0;
  if (pr.kind === 'cartesian') return pr[ELEMENTS[el - 1]] ?? 0;
  return 0;
}

function setPrElement(pr, el, value) {
  if (pr.kind === 'joint') pr.j[el - 1] = value;
  else pr[ELEMENTS[el - 1]] = value;
}

// ----------------------------------------------------------- the executor

// Production programs are usually written as endless cycles: the controller
// leaves them running and the loop ends only when an input changes. Nothing
// here can change an input, so execution is bounded instead. Hitting a bound
// is normal for such a program, not an error.
const MAX_STEPS = 60000;
const MAX_MOVES = 600;
const MAX_DEPTH = 24;
// Each traced instruction keeps its own change list, so the trace is capped
// well below MAX_STEPS. A looping program would otherwise fill memory with
// thousands of identical passes.
const MAX_TRACE = 20000;

// Index the labels and IF/ELSE/ENDIF structure of a program once.
function indexProgram(program) {
  if (program.__index) return program.__index;
  const insts = program.steps.map((s) =>
    s.kind === 'motion' ? { k: 'move', step: s } : parseInstruction(s.raw));
  const labels = new Map();
  insts.forEach((ins, i) => { if (ins.k === 'label') labels.set(ins.n, i); });

  // Match each IF-THEN with its ELSE and ENDIF.
  const elseOf = new Map(), endOf = new Map();
  const stack = [];
  insts.forEach((ins, i) => {
    if (ins.k === 'ifThen') stack.push(i);
    else if (ins.k === 'else') { const o = stack[stack.length - 1]; if (o !== undefined) elseOf.set(o, i); }
    else if (ins.k === 'endif') { const o = stack.pop(); if (o !== undefined) endOf.set(o, i); }
  });

  // ...and each FOR with its ENDFOR.
  const endForOf = new Map();
  const floop = [];
  insts.forEach((ins, i) => {
    if (ins.k === 'for') floop.push(i);
    else if (ins.k === 'endfor') { const o = floop.pop(); if (o !== undefined) endForOf.set(o, i); }
  });

  program.__index = { insts, labels, elseOf, endOf, endForOf };
  return program.__index;
}

function normaliseName(n) {
  return String(n).replace(/\.ls$/i, '').toUpperCase();
}

// Everything the entry program, and anything it can CALL, might read from the
// cell. This is a static scan, so it over-approximates: it lists signals on
// branches that may never run. That is the right bias for a form you fill in
// before starting -- better to offer a value that goes unused than to be
// stopped halfway by one you did not know about.
function collectInputs(programs, entry) {
  const byName = new Map();
  for (const [name, p] of programs) byName.set(normaliseName(name), p);

  // DO is in here because a program that READS one is reading the cell: a
  // reference position's signal, an interlock another task drives, a gripper
  // confirming itself. The ones this run sets are dropped below -- a DO the
  // program writes is its own output, and no starting value for it survives
  // the line that writes it.
  // F is here too: a flag a program branches on starts OFF unless it is set, and a run that
  // jumps away on F[1] never reaches the moves behind it. A flag the program writes is still
  // offered (unlike a DO): the value it starts with is what the lines before that write see.
  const REF = /\b(DI|GI|UI|RI|DO|RO|UO|F)\s*\[\s*(\d+)\s*(?::\s*([^\]]*))?\]/g;
  const found = new Map();
  const missingPrograms = new Set();
  const seen = new Set();
  const writtenDo = new Set();
  const queue = [normaliseName(entry)];

  // The target of DO[n]=..., including the one an IF carries after its comma.
  // Taken off the parse rather than off the text, because IF DO[5]=ON,JMP is
  // a comparison and IF DO[5],DO[7]=ON writes only the second of its two.
  const writesDo = (body, ins) => {
    let text = null;
    if (ins.k === 'assign') text = body;
    else if (ins.k === 'ifAct' && ins.act && ins.act.k === 'assign') {
      const m = /^IF\s+(.*?)\s*,\s*(.+)$/i.exec(body);
      text = m ? m[2] : null;
    }
    if (!text) return null;
    const m = /^\s*(?:DO|RO|UO)\s*\[\s*(\d+)/i.exec(text);
    return m ? Number(m[1]) : null;
  };

  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const prog = byName.get(name);
    if (!prog) { missingPrograms.add(name); continue; }

    const idx = indexProgram(prog);
    idx.insts.forEach((ins, i) => {
      if (ins.k === 'call') queue.push(normaliseName(ins.name));
      const step = prog.steps[i];
      if (!step) return;
      const body = step.raw.replace(/^\s*\d+\s*:\s*/, '').trim();
      // A remark can mention a signal without reading it.
      if (!body || body.startsWith('!')) return;

      const wrote = writesDo(body, ins);
      if (wrote !== null) writtenDo.add(wrote);

      REF.lastIndex = 0;
      let m;
      while ((m = REF.exec(body)) !== null) {
        // UI and RI are evaluated against the same table as DI, and RO and UO
        // against the same one as DO, so they are listed the way they will be
        // asked for.
        const kind = m[1] === 'GI' ? 'GI' : m[1] === 'F' ? 'F'
          : (m[1] === 'DO' || m[1] === 'RO' || m[1] === 'UO') ? 'DO' : 'DI';
        const index = Number(m[2]);
        const key = `${kind}:${index}`;
        if (!found.has(key)) found.set(key, { kind, index, label: '', uses: [] });
        const rec = found.get(key);
        if (!rec.label && m[3]) rec.label = m[3].trim();
        if (rec.uses.length < 6) rec.uses.push({ prog: prog.name, line: step.n, raw: body });
      }
    });
  }

  for (const n of writtenDo) found.delete(`DO:${n}`);

  const ORDER = { DI: 0, GI: 1, F: 2, DO: 3 };
  const inputs = [...found.values()].sort((a, b) =>
    a.kind === b.kind ? a.index - b.index : ORDER[a.kind] - ORDER[b.kind]);
  return { inputs, missingPrograms: [...missingPrograms], programsScanned: seen.size };
}

function runTP({
  programs, entry, registers = {}, frames = {}, io = {},
  initial = {}, onMove, getJoints,
  maxSteps = MAX_STEPS, maxMoves = MAX_MOVES,
  trace: wantTrace = false, maxTrace = MAX_TRACE,
  // Programs to run without stepping into: standard helpers whose internals
  // are not what you are looking at. They execute normally; what they changed
  // is folded onto the CALL line instead of filling the trace.
  collapse = [],
  // A WAIT with a TIMEOUT branch is a real fork: the condition was met, or it
  // ran out of time and jumped to the alarm. Keyed "PROG:line", true meaning
  // take the timeout. Unanswered ones are treated as satisfied, because that
  // is what happens on a working cell -- unless askTimeouts says to stop.
  timeouts = {},
  askTimeouts = false,
  // Off by default so the headless tools stay non-interactive; the viewer
  // turns it on, because there a question can actually be answered.
  stopOnUnknownInput = false,
  // Stop the run at a PAUSE, as the robot does. Off by default for the
  // headless tools; the viewer turns it on.
  stopAtPause = false,
  // Labels reserved for fault handling ({ from, to }, e.g. 700-799). A cell
  // that runs normally never goes there, so with this set a run takes the
  // working path on one set of signals: IF (...),JMP LBL[7xx] is never taken
  // (its condition is not even read), and a WAIT whose TIMEOUT goes there is
  // satisfied without asking. null tests every branch as written.
  faultLabels = null,
  // (n, joints) -> true/false for a DO the controller drives itself (a
  // reference position's output), undefined for an ordinary one.
  doSignal = null,
}) {
  const env = new Env({ registers, io, frames });
  // UTOOL_NUM and UFRAME_NUM persist in the controller across programs, so a
  // subprogram often never sets them -- it inherits whatever its caller had
  // selected. Running one on its own means choosing that starting state.
  env.utool = Number.isInteger(initial.utool) ? initial.utool : 0;
  env.uframe = Number.isInteger(initial.uframe) ? initial.uframe : 0;
  // PR[n]=LPOS needs the live position, and it needs it while the program is
  // running, not after.
  env.getJoints = getJoints;
  env.doSignal = doSignal;
  env.stopOnUnknownInput = stopOnUnknownInput;
  const warnings = [];
  const once = new Set();
  const warnOnce = (key, msg) => { if (!once.has(key)) { once.add(key); warnings.push(msg); } };

  const byName = new Map();
  for (const [name, p] of programs) byName.set(normaliseName(name), p);
  const collapseSet = new Set([...collapse].map(normaliseName));

  const entryProg = byName.get(normaliseName(entry));
  if (!entryProg) return { env, warnings: [`No program named ${entry} is loaded`], steps: 0, moves: 0 };

  const stack = [{
    prog: entryProg, pc: 0, args: [], loops: [],
    name: normaliseName(entry), collapseIdx: null,
  }];
  const trace = wantTrace ? [] : null;
  // The state the trace replays from.
  const initialState = {
    R: new Map(env.R),
    PR: new Map([...env.PR].map(([k, v]) => [k, snapPr(v)])),
    DI: new Map(env.DI), DO: new Map(env.DO), F: new Map(env.F),
    GI: new Map(env.GI), GO: new Map(env.GO), SR: new Map(env.SR),
    utool: env.utool, uframe: env.uframe, offsetPr: null, toolOffsetPr: null,
  };
  let steps = 0, moves = 0, stopped = null, needsInput = null, paused = null;
  // A label in the fault range is only treated as one when its block is an
  // alarm: running on from the label (past further labels, following a
  // forward JMP or two) reaches a PAUSE, ABORT or UALM before it leaves.
  // Not every program keeps to the convention -- _TOOL_MAINT has its zone 1
  // and zone 2 moves at LBL[710] and LBL[720] -- and skipping those would
  // drop working paths.
  const faultBlocks = new WeakMap();
  const inRange = (n) => !!faultLabels && Number.isFinite(n) &&
    n >= faultLabels.from && n <= faultLabels.to;
  const isFault = (n, prog) => {
    if (!inRange(n)) return false;
    if (!prog) return true;
    let known = faultBlocks.get(prog);
    if (!known) { known = new Map(); faultBlocks.set(prog, known); }
    if (known.has(n)) return known.get(n);
    const idx = indexProgram(prog);
    let i = idx.labels.get(n);
    let verdict = false;
    let hops = 0;
    for (let guard = 0; i !== undefined && i < idx.insts.length && guard < 200; guard++, i++) {
      const ins = idx.insts[i];
      const body = prog.steps[i] ? prog.steps[i].raw.replace(/^\s*\d+\s*:\s*/, '').trim() : '';
      if (ins.k === 'pause' || ins.k === 'abort' || /^UALM\s*\[/i.test(body)) { verdict = true; break; }
      if (ins.k === 'jmp') {
        const t = idx.labels.get(ins.n);
        if (t === undefined || t <= i || ++hops > 2) break;
        i = t - 1;
        continue;
      }
      if (ins.k === 'return' || ins.k === 'end') break;
    }
    known.set(n, verdict);
    return verdict;
  };
  let faultSkips = 0, firstFaultSkip = null, loopInfo = null;

  // A loop that comes back round with every register, flag and signal as it
  // was can never end: nothing it tests has changed. On the robot that is a
  // feedback loop -- re-centre until the side sensors agree -- whose sensors
  // change as the arm moves, but here an input keeps the one value it was
  // given. Positions are left out of the comparison because the loop's own
  // moves change them (PR[16]=LPOS); a loop that tests a position is never
  // called stuck. Returns true when it dealt with the jump.
  const snapState = () => JSON.stringify([
    [...env.R], [...env.DI], [...env.DO], [...env.F], [...env.GI], [...env.GO], [...env.SR],
    env.utool, env.uframe, env.offsetPr, env.toolOffsetPr,
  ]);
  const INPUT_REF = /\b(DI|GI|RI|UI)\s*\[\s*(\d+)/g;
  const stuckLoop = (fr, idx, from, to, lineNo) => {
    if (to > from) return false;                       // forward jump
    const key = `${to}:${from}`;
    const snap = snapState();
    fr.loopSnaps = fr.loopSnaps || new Map();
    const prev = fr.loopSnaps.get(key);
    fr.loopSnaps.set(key, snap);
    if (prev !== snap) return false;
    const steps = fr.prog.steps;
    const lineOf = (i) => (steps[i] ? steps[i].n : i);
    // The loop's own way out: an IF in the body jumping past its ends.
    let exit = null;
    const inputs = new Set();
    for (let i = to; i <= from; i++) {
      const raw = steps[i] ? steps[i].raw : '';
      if (/\bPR\s*\[/.test(raw) && /^(IF|WAIT)\b/i.test(raw.replace(/^\s*\d+\s*:\s*/, ''))) return false;
      for (const m of raw.matchAll(INPUT_REF)) inputs.add(`${m[1]}[${m[2]}]`);
      const ins = idx.insts[i];
      if (exit || !ins || ins.k !== 'ifAct' || !ins.act || ins.act.k !== 'jmp' || isFault(ins.act.n, fr.prog)) continue;
      const t = idx.labels.get(ins.act.n);
      if (t !== undefined && (t < to || t > from)) exit = { i, t, line: lineOf(i), raw: raw.replace(/^\s*\d+\s*:\s*/, '').replace(/\s*;\s*$/, '').trim() };
    }
    const where = fr.prog.name;
    const span = `${where} lines ${lineOf(to)}-${lineNo}`;
    const sig = inputs.size ? [...inputs].join(', ') : 'its inputs';
    if (faultLabels && exit) {
      fr.pc = exit.t;
      fr.loopSnaps.delete(key);
      loopInfo = { exit: exit.line };
      warnOnce(`loop${where}:${key}`, `${span}: the loop came back round with nothing changed but positions, so with fixed signals it never ends ` +
        `(on the robot ${sig} change as the arm moves). Taken as done at line ${exit.line}: ${exit.raw}`);
      return true;
    }
    paused = {
      prog: where, line: lineNo, depth: stack.length - 1, loop: true, from: lineOf(to),
      exit: exit ? exit.line : null,
      message: `loop at lines ${lineOf(to)}-${lineNo} never ends`,
    };
    stopped = `Stuck in a loop at ${span}: it came back round with nothing changed but positions, so with fixed signals it never ends. ` +
      (exit ? `Its exit is line ${exit.line}, ${exit.raw}; set ${sig} so it is met.`
        : `It has no exit of its own, so on the robot it idles here until something outside it changes (${sig}).`);
    stack.length = 0;
    loopInfo = { stuck: true };
    return true;
  };

  const resolveTarget = (ref, prog, lineNo) => {
    // PR[R[20]] names its destination through a register, so the point is not
    // known until the move runs -- and a palletiser deliberately sends the
    // same line somewhere different on every pass. The register goes in the
    // label because otherwise two moves that went to different places read
    // identically in the trace.
    let id = ref.id;
    let via = '';
    if (ref.register !== undefined) {
      const known = env.R.has(ref.register);
      // Through env.num even when it is about to be rejected, so an unset one
      // is recorded as read and turns up in the register editor like any
      // other -- which is where you would go to supply it. It decides where
      // the move goes, so with asking on it earns a question.
      env.askContext = true;
      try { id = Math.round(env.num(env.R, 'R', ref.register)); } finally { env.askContext = false; }
      if (!known) {
        warnOnce(`ind${prog.name}${lineNo}`,
          `${prog.name} line ${lineNo}: ${ref.kind}[R[${ref.register}]] -- R[${ref.register}] has no value, so there is no destination to draw`);
        return null;
      }
      via = ` via R[${ref.register}]`;
    }

    if (ref.kind === 'P') {
      const p = prog.positions.get(id);
      if (!p) { warnOnce(`p${prog.name}${id}`, `${prog.name} line ${lineNo}: P[${id}]${via} has no position data`); return null; }
      return { ...p, label: `P[${id}]${via}` };
    }
    const pr = env.PR.get(id);
    if (!pr || pr.kind === 'empty') {
      warnOnce(`pr${id}`, `PR[${id}]${pr && pr.comment ? ` "${pr.comment}"` : ''}${via} has no value when line ${lineNo} of ${prog.name} runs`);
      return null;
    }
    // Noted so the register editor can offer the ones the run actually landed
    // on. For an indirect target there is no other way to know, and it also
    // catches the registers used only inside a CALLed program.
    env.usedPr.add(id);
    return { ...pr, j: pr.j ? pr.j.slice() : undefined, label: `PR[${id}]${pr.comment ? ` "${pr.comment}"` : ''}${via}` };
  };

  // Evaluate something that decides where execution or the arm goes. Only
  // here does an unset numeric register earn a question; see Env.num.
  const evalAsking = (node, fr) => {
    env.askContext = true;
    try { return evalNode(node, env, fr); } finally { env.askContext = false; }
  };

  // Push a called program, from a bare CALL or an IF (...),CALL. Returns
  // whether this call opened a collapsed region, which belongs on the trace
  // entry of the line that made the call.
  const doCall = (cins, fr, wantEntry) => {
    const target = byName.get(normaliseName(cins.name));
    if (!target) {
      warnOnce(`call${cins.name}`, `CALL ${cins.name}: that program is not loaded, so the call was skipped`);
      return false;
    }
    if (stack.length >= MAX_DEPTH) {
      warnOnce('depth', `CALL nesting passed ${MAX_DEPTH} deep; stopped descending`);
      return false;
    }
    const args = cins.args.map((a) => evalNode(a, env, fr));
    // Once inside a collapsed program everything below stays collapsed;
    // otherwise this call may open one.
    let collapseIdx = fr.collapseIdx ?? null;
    let opened = false;
    if (collapseIdx === null && collapseSet.has(normaliseName(cins.name))) {
      // The CALL's own entry is the one the contents fold onto, and it is
      // about to be pushed at this index.
      collapseIdx = wantEntry ? trace.length : -1;
      opened = true;
    }
    stack.push({
      prog: target, pc: 0, args, loops: [],
      name: normaliseName(cins.name), collapseIdx,
    });
    return opened;
  };

  while (stack.length) {
    if (++steps > maxSteps) {
      stopped = `Still running after ${maxSteps} instructions, so execution was stopped. The program loops, and nothing here ends the loop: WAIT never blocks and the inputs hold the values you set.`;
      break;
    }
    const fr = stack[stack.length - 1];
    const idx = indexProgram(fr.prog);
    if (fr.pc >= idx.insts.length) { stack.pop(); continue; }

    const ins = idx.insts[fr.pc];
    const step = fr.prog.steps[fr.pc];
    const lineNo = step ? step.n : fr.pc;
    const progName = fr.prog.name;
    const depth = stack.length;
    fr.pc++;

    // Inside a collapsed program only the moves are worth a line of their
    // own; everything else is folded onto the CALL that got us here.
    const inCollapsed = fr.collapseIdx !== null && fr.collapseIdx !== undefined;
    const roomInTrace = trace !== null && trace.length < maxTrace;
    const wantEntry = roomInTrace && (!inCollapsed || ins.k === 'move');
    const folding = trace !== null && inCollapsed && fr.collapseIdx >= 0;

    env.pending = (wantEntry || folding) ? [] : null;
    env.currentSite = { prog: progName, line: lineNo, raw: step ? step.raw.trim() : '' };
    let moveIndex = null;
    let halted = false;
    let openedCollapse = false;
    let waitInfo = null;
    let faultInfo = null;
    let pauseInfo = null;
    loopInfo = null;

    // The switch is wrapped so that reading an input with no value can stop
    // the run from wherever it happens, however deep in an expression.
    try {
    switch (ins.k) {
      case 'nop': case 'label': case 'endif': break;

      case 'unknown':
        warnOnce(`u${ins.raw}`, `Not understood, ignored: "${ins.raw}"`);
        break;

      case 'jmp': {
        const t = idx.labels.get(ins.n);
        if (t === undefined) {
          warnOnce(`lbl${fr.name}${ins.n}`, `${fr.prog.name}: JMP to LBL[${ins.n}], which does not exist`);
          stack.pop();
        } else if (!stuckLoop(fr, idx, fr.pc - 1, t, lineNo)) fr.pc = t;
        break;
      }

      case 'ifThen': {
        if (evalAsking(ins.cond, fr)) break;                 // run the THEN body
        const open = fr.pc - 1;
        const target = idx.elseOf.get(open) ?? idx.endOf.get(open);
        fr.pc = target === undefined ? idx.insts.length : target + 1;
        break;
      }

      case 'else': {
        // Reached by falling out of a taken THEN branch: skip to the ENDIF.
        let depth = 0;
        let i = fr.pc;
        for (; i < idx.insts.length; i++) {
          const kk = idx.insts[i].k;
          if (kk === 'ifThen') depth++;
          else if (kk === 'endif') { if (depth === 0) break; depth--; }
        }
        fr.pc = i + 1;
        break;
      }

      case 'ifAct': {
        if (ins.act && ins.act.k === 'jmp' && isFault(ins.act.n, fr.prog)) {
          faultInfo = { label: ins.act.n };
          faultSkips++;
          if (!firstFaultSkip) firstFaultSkip = `${progName} line ${lineNo}`;
          break;
        }
        if (!evalAsking(ins.cond, fr)) break;
        const act = ins.act;
        if (act && act.k === 'jmp') {
          const t = idx.labels.get(act.n);
          if (t === undefined) {
            warnOnce(`lbl${fr.name}${act.n}`, `${fr.prog.name}: JMP to LBL[${act.n}], which does not exist`);
            stack.pop();
          } else if (!stuckLoop(fr, idx, fr.pc - 1, t, lineNo)) fr.pc = t;
        } else if (act && act.k === 'call') {
          // IF (...),CALL PROG is as real a call as a bare CALL: the moves
          // inside are part of the path.
          openedCollapse = doCall(act, fr, wantEntry) || openedCollapse;
        } else if (act) {
          applySimple(act, env, fr, warnOnce);
        }
        break;
      }

      case 'select': {
        // SELECT R[n]=v,JMP LBL[x] ... with the alternatives on the same line.
        warnOnce('select', 'SELECT is not executed; its branches were skipped');
        break;
      }

      case 'for': {
        const forIdx = fr.pc - 1;
        const from = evalAsking(ins.from, fr);
        const to = evalAsking(ins.to, fr);
        env.write('R', ins.reg, from);
        if ((ins.dir > 0 && from > to) || (ins.dir < 0 && from < to)) {
          // Zero iterations: jump past the matching ENDFOR.
          const end = idx.endForOf.get(forIdx);
          fr.pc = end === undefined ? idx.insts.length : end + 1;
        } else {
          fr.loops.push({ reg: ins.reg, to, dir: ins.dir, body: fr.pc });
        }
        break;
      }

      case 'endfor': {
        const loop = fr.loops[fr.loops.length - 1];
        if (!loop) break;
        const next = (env.R.get(loop.reg) ?? 0) + loop.dir;
        env.write('R', loop.reg, next);
        if ((loop.dir > 0 && next <= loop.to) || (loop.dir < 0 && next >= loop.to)) {
          fr.pc = loop.body;
        } else {
          fr.loops.pop();
        }
        break;
      }

      case 'offsetCond': env.write('OFFSET', null, ins.pr); break;
      case 'toolOffsetCond': env.write('TOOLOFFSET', null, ins.pr); break;

      case 'wait': {
        if (ins.timeoutLabel === null) {
          warnOnce('wait', 'WAIT instructions pass immediately; their conditions are never tested, so a rising edge or an on-off-on sequence costs nothing here');
          break;
        }
        const key = `${progName}:${lineNo}`;
        let takeTimeout;
        if (Object.prototype.hasOwnProperty.call(timeouts, key)) {
          takeTimeout = !!timeouts[key];
        } else if (isFault(ins.timeoutLabel, fr.prog)) {
          takeTimeout = false;
          faultInfo = { label: ins.timeoutLabel };
        } else if (askTimeouts) {
          env.needInput = {
            kind: 'TIMEOUT', index: lineNo, key,
            label: `LBL[${ins.timeoutLabel}]`,
            site: env.currentSite,
          };
          throw NEED_INPUT;
        } else {
          takeTimeout = false;
        }
        waitInfo = { key, timeoutLabel: ins.timeoutLabel, tookTimeout: takeTimeout };
        if (takeTimeout) {
          const t = idx.labels.get(ins.timeoutLabel);
          if (t === undefined) {
            warnOnce(`tlbl${key}`, `${progName} line ${lineNo}: TIMEOUT jumps to LBL[${ins.timeoutLabel}], which does not exist`);
          } else {
            fr.pc = t;
          }
        }
        break;
      }

      case 'abort':
        stopped = `execution reached ABORT at line ${lineNo} of ${fr.prog.name}`;
        stack.length = 0;
        break;

      case 'pause': {
        // On the robot a PAUSE holds until someone presses start, and nearly
        // every one sits in an alarm branch: raise the alarm, PAUSE, jump back
        // and try again. Running straight through turns that into a loop that
        // spins until the instruction cap, and "still running after 60000
        // instructions" says nothing about why. Stopping here does: the run
        // ends where the robot would, with the alarm it would be showing.
        if (!stopAtPause) break;
        const where = fr.prog.name;
        // With fault labels known, a PAUSE outside a fault block is a planned
        // operator stop ("wait for maintenance"): start continues it, so the
        // run goes on and only says so. One inside a block -- the last label
        // above it is a fault label -- is an alarm and stops the run.
        if (faultLabels) {
          let lbl = null;
          for (let i = fr.pc - 2; i >= 0; i--) {
            if (idx.insts[i].k === 'label') { lbl = idx.insts[i].n; break; }
          }
          if (!isFault(lbl, fr.prog)) {
            pauseInfo = { continued: true };
            warnOnce(`pause${where}:${lineNo}`, `${where} line ${lineNo}: PAUSE outside a fault block, so it was treated as an operator stop and the run continued as if start were pressed`);
            break;
          }
        }
        paused = { prog: where, line: lineNo, depth: stack.length - 1, message: fr.lastMessage || '' };
        stopped = `Paused at ${where} line ${lineNo}` +
          (paused.message ? `, alarm "${paused.message}"` : '') +
          '. The robot would stop here and wait for the operator; the condition that sent the run here is the one to look at.';
        stack.length = 0;
        break;
      }

      case 'return':
        stack.pop();
        break;

      case 'call': {
        // The text handed to the last alarm-style call, CALL
        // _SET_ALARM(2,'Hood Alignment - ','Large Hood not detecting'), is what
        // the pendant would be showing if a PAUSE follows. Kept per frame.
        const strs = [...((step && step.raw) || '').matchAll(/'([^']*)'/g)].map((m) => m[1]);
        if (strs.length) fr.lastMessage = strs.join('').trim();
        openedCollapse = doCall(ins, fr, wantEntry) || openedCollapse;
        break;
      }

      case 'assign':
        applySimple(ins, env, fr, warnOnce);
        break;

      case 'move': {
        if (++moves > maxMoves) {
          stopped = `The program was still moving after ${maxMoves} moves, so only the first ${maxMoves} are drawn. That is what a cyclic program does here.`;
          stack.length = 0;
          break;
        }
        const s = ins.step;
        const end = resolveTarget(s.targets[s.targets.length - 1], fr.prog, lineNo);
        if (!end) break;
        const via = s.type === 'C' && s.targets.length > 1
          ? resolveTarget(s.targets[0], fr.prog, lineNo) : null;

        // Work out which offsets apply. An explicit Offset,PR[n] wins; a bare
        // Offset uses whatever OFFSET CONDITION was last executed.
        let offset = null, toolOffset = null;
        if (s.options.offsetPr) offset = env.PR.get(s.options.offsetPr) || null;
        else if (s.options.bareOffset) {
          if (env.offsetPr === null) {
            warnOnce(`off${fr.name}${lineNo}`, `${fr.prog.name} line ${lineNo}: Offset is used but no OFFSET CONDITION has run yet`);
          } else offset = env.PR.get(env.offsetPr) || null;
        }
        if (s.options.toolOffset) {
          if (env.toolOffsetPr === null) {
            warnOnce(`toff${fr.name}${lineNo}`, `${fr.prog.name} line ${lineNo}: Tool_Offset is used but no TOOL_OFFSET CONDITION has run yet`);
          } else toolOffset = env.PR.get(env.toolOffsetPr) || null;
        }
        if (offset && offset.kind !== 'cartesian') offset = null;
        if (toolOffset && toolOffset.kind !== 'cartesian') toolOffset = null;

        // CNT R[5] names its smoothness through a register, so like an
        // indirect target it is only known now, and can differ on every pass.
        let term = s.term;
        if (term && term.type === 'CNT' && term.register !== undefined) {
          const known = env.R.has(term.register);
          env.askContext = true;
          let v;
          try { v = Math.round(env.num(env.R, 'R', term.register)); } finally { env.askContext = false; }
          if (!known) {
            warnOnce(`cntr${fr.prog.name}${lineNo}`,
              `${fr.prog.name} line ${lineNo}: CNT R[${term.register}] -- the register has no value, so the move ran as CNT0`);
          }
          term = { type: 'CNT', value: Math.max(0, Math.min(100, v)) };
        }

        const res = onMove({
          lineNo, program: fr.prog.name, type: s.type, step: s,
          end, via, speed: resolveSpeed(s.speed, env, warnOnce, fr.prog.name, lineNo),
          term, raw: s.raw,
          utool: env.utool, uframe: env.uframe,
          offset, toolOffset,
          // The frames as they stand now: the run may have rewritten one
          // (UFRAME[n]=PR[x]), and this move must use what the controller
          // would be using.
          frames: env.frames,
        });
        if (res && res.warning) warnings.push(res.warning);
        if (res && res.index !== undefined) moveIndex = res.index;
        break;
      }

      default: break;
    }
    } catch (err) {
      if (err !== NEED_INPUT) throw err;
      halted = true;
    }

    if (wantEntry) {
      trace.push({
        prog: progName, line: lineNo, kind: ins.k, depth,
        raw: step ? step.raw.trim() : '',
        changes: env.pending && env.pending.length ? env.pending : null,
        move: moveIndex,
        collapsed: openedCollapse || false,
        folded: 0,
        wait: waitInfo,
        fault: faultInfo,
        pause: pauseInfo,
        loop: loopInfo,
      });
    } else if (folding) {
      const host = trace[fr.collapseIdx];
      if (host) {
        for (const c of (env.pending || [])) {
          // Merge by target, so the CALL shows the net effect rather than
          // every intermediate write. _SET_OFFS touches all six elements of
          // a position register; what matters is where it ended up.
          host.changes = host.changes || [];
          const prev = host.changes.find((x) => x.k === c.k && x.key === c.key);
          if (prev) prev.to = c.to;
          else host.changes.push(c);
        }
        host.folded += 1;
      }
    }
    env.pending = null;
    if (halted) { needsInput = env.needInput; break; }
  }

  if (needsInput) {
    const n = needsInput;
    warnings.unshift(n.kind === 'TIMEOUT'
      ? `Stopped at ${n.site.prog} line ${n.site.line}: that WAIT can time out to ${n.label}. Say which way it went.`
      : `Stopped at ${n.site.prog} line ${n.site.line}: it reads ${n.kind}[${n.index}]` +
        `${n.label ? ` "${n.label}"` : ''}, which has no value. Give it one to carry on.`);
  }

  if (trace && trace.length >= maxTrace) {
    warnings.push(`The step-through trace stops at ${maxTrace} instructions; execution carried on past that point.`);
  }

  // A pause is where the run ended and why, so it leads the list.
  if (faultSkips) {
    warnings.push(`Fault branches skipped: ${faultSkips} IF ... JMP LBL[${faultLabels.from}-${faultLabels.to}] ` +
      `${faultSkips === 1 ? 'was' : 'were'} treated as not taken (first at ${firstFaultSkip}), so this is the run of a working cell. ` +
      'Clear "skip fault branches" in Run settings to test them.');
  }
  if (stopped) { if (paused) warnings.unshift(stopped); else warnings.push(stopped); }
  return { env, warnings, steps, moves, trace, initialState, needsInput, paused };
}

function applyChange(st, c) {
  switch (c.k) {
    case 'UTOOL': st.utool = c.to; break;
    case 'UFRAME': st.uframe = c.to; break;
    case 'OFFSET': st.offsetPr = c.to; break;
    case 'TOOLOFFSET': st.toolOffsetPr = c.to; break;
    default: {
      const m = st[c.k];
      if (m) m.set(c.key, c.to);
    }
  }
}

// Replay the trace up to and including `index` to get the state the program
// was in at that instruction. Replaying from the start keeps this honest:
// there is one source of truth for a value, the change that wrote it.
function stateAt(trace, index, initialState) {
  const st = {
    R: new Map(initialState.R), PR: new Map(initialState.PR),
    DI: new Map(initialState.DI), DO: new Map(initialState.DO),
    F: new Map(initialState.F), GI: new Map(initialState.GI || []),
    GO: new Map(initialState.GO), SR: new Map(initialState.SR),
    utool: initialState.utool, uframe: initialState.uframe,
    offsetPr: initialState.offsetPr, toolOffsetPr: initialState.toolOffsetPr,
  };
  const last = Math.min(index, trace.length - 1);
  for (let i = 0; i <= last; i++) {
    const e = trace[i];
    if (!e.changes) continue;
    for (const c of e.changes) applyChange(st, c);
  }
  return st;
}

function resolveSpeed(speed, env, warnOnce, progName, lineNo) {
  if (!speed) return null;
  if (speed.value !== undefined) return speed;
  if (!env.R.has(speed.register)) {
    warnOnce(`r${speed.register}`, `${progName} line ${lineNo}: speed comes from R[${speed.register}], which has no value`);
    return null;
  }
  return { value: env.R.get(speed.register), unit: speed.unit };
}

// Assignments and the handful of statements an IF can carry.
function applySimple(ins, env, frame, warnOnce) {
  if (!ins) return;
  if (ins.k === 'offsetCond') { env.write('OFFSET', null, ins.pr); return; }
  if (ins.k === 'toolOffsetCond') { env.write('TOOLOFFSET', null, ins.pr); return; }
  if (ins.k !== 'assign') return;

  const a = ins.a ? Math.round(evalNode(ins.a, env, frame)) : null;
  const b = ins.b ? Math.round(evalNode(ins.b, env, frame)) : null;
  const rhs = ins.value;

  // $MNUFRAME and friends carry a motion group; only group 1 is this arm.
  if (ins.group) {
    const g = Math.round(evalNode(ins.group, env, frame));
    if (g !== 1) {
      warnOnce(`grp${ins.name}${g}`, `Only motion group 1 is modelled; a write to group ${g}'s ${ins.name} was ignored`);
      return;
    }
  }

  switch (ins.name) {
    case 'UTOOL_NUM': env.write('UTOOL', null, Math.round(evalNode(safeParse(rhs), env, frame))); env.utoolSet = true; return;
    case 'UFRAME_NUM': env.write('UFRAME', null, Math.round(evalNode(safeParse(rhs), env, frame))); env.uframeSet = true; return;

    case 'UFRAME': case 'UTOOL': {
      // Frame data, not frame selection: UFRAME[n]=PR[x], or the system
      // variable spelling $MNUFRAME[1,n]=PR[x]. The pendant takes a Cartesian
      // PR here; every later move in frame n runs where the register put it.
      const which = ins.name === 'UTOOL' ? 'utool' : 'uframe';
      if (a === null) {
        warnOnce(`fw${ins.name}`, `${ins.name}=${rhs} names no frame number, so it was ignored`);
        return;
      }
      const pm = /^PR\s*\[\s*(\d+)\s*(?::[^\]]*)?\]\s*$/i.exec(rhs);
      if (!pm) {
        warnOnce(`fw${ins.name}${a}`, `${ins.name}[${a}] = ${rhs} is a form I do not evaluate; the frame was left alone`);
        return;
      }
      const pr = env.PR.get(Number(pm[1]));
      if (!pr || pr.kind !== 'cartesian') {
        warnOnce(`fw${ins.name}${a}`, `${ins.name}[${a}]=PR[${pm[1]}]: the register ` +
          (!pr || pr.kind === 'empty' ? 'has no value' : 'holds joint angles, not XYZWPR') +
          ', so the frame was left alone');
        return;
      }
      env.writeFrame(which, a, { x: pr.x, y: pr.y, z: pr.z, w: pr.w, p: pr.p, r: pr.r });
      return;
    }
    case 'R': env.write('R', a, evalNode(safeParse(rhs), env, frame)); return;
    case 'SR': env.write('SR', a, rhs.replace(/^'|'$/g, '')); return;
    case 'DO': case 'RO': case 'UO': env.write('DO', a, truthy(rhs, env, frame)); return;
    case 'F': env.write('F', a, truthy(rhs, env, frame)); return;
    case 'GO': env.write('GO', a, evalNode(safeParse(rhs), env, frame)); return;
    case 'DI': env.write('DI', a, truthy(rhs, env, frame)); return;
    case 'TIMER': return;
    case 'PR': {
      if (b !== null) {
        // Element assignment: PR[a,b] = expr
        const existing = env.PR.get(a);
        let pr;
        if (!existing || existing.kind === 'empty') {
          pr = emptyCartesian();
          pr.comment = (existing || {}).comment || '';
          warnOnce(`prnew${a}`, `PR[${a}] had no value, so writing element ${b} started it from zeros`);
        } else {
          pr = snapPr(existing);
        }
        setPrElement(pr, b, evalNode(safeParse(rhs), env, frame));
        env.write('PR', a, pr);
        return;
      }
      // Whole-register assignment.
      const src = rhs.trim();
      let mm;
      if ((mm = /^PR\s*\[\s*(.+?)\s*\]$/i.exec(src)) && !/,/.test(mm[1])) {
        const srcN = Math.round(evalNode(safeParse(mm[1]), env, frame));
        const v = env.PR.get(srcN);
        // The comment belongs to the register, not to the position in it. A
        // copy moves the position only, so PR[30] stays "Hood Pk Pl" even
        // after PR[30]=PR[34] -- which is what the pendant shows, and what
        // every later move onto it is labelled with.
        const keep = (env.PR.get(a) || {}).comment || '';
        env.write('PR', a, v ? { ...snapPr(v), comment: keep } : { kind: 'empty', comment: keep });
        return;
      }
      if (/^LPOS$/i.test(src) || /^JPOS$/i.test(src)) {
        const joints = env.getJoints ? env.getJoints() : null;
        if (!joints) { warnOnce('lpos', 'LPOS/JPOS used before the arm has a position'); return; }
        const keep = (env.PR.get(a) || {}).comment || '';
        if (/^JPOS$/i.test(src)) {
          env.write('PR', a, { kind: 'joint', j: joints.slice(), comment: keep });
        } else {
          const utool = wprToPose((env.frames.utool || {})[env.utool] || ZERO6);
          const uframe = wprToPose((env.frames.uframe || {})[env.uframe] || ZERO6);
          const w = poseToWpr(mul(invert(uframe), fk(joints, utool)));
          env.write('PR', a, { kind: 'cartesian', ...w, comment: keep });
        }
        return;
      }
      // Reading a frame into a register: PR[x]=UFRAME[n], or the system
      // variable spelling PR[x]=$MNUFRAME[1,n]. The usual prelude to editing
      // a frame element by element and writing it back.
      if ((mm = /^(\$MNUFRAME|\$MNUTOOL|UFRAME|UTOOL)\s*\[\s*(.+?)\s*\]$/i.exec(src))) {
        const name = mm[1].toUpperCase();
        const parts = mm[2].split(',').map((p) => Math.round(evalNode(safeParse(p), env, frame)));
        const sys = name.startsWith('$');
        const group = sys ? parts[0] : 1;
        const n = sys ? parts[1] : parts[0];
        if (group !== 1) {
          warnOnce(`grpread${name}`, `Only motion group 1 is modelled; PR[${a}]=${src} was ignored`);
          return;
        }
        const which = /TOOL/.test(name) ? 'utool' : 'uframe';
        const f = (env.frames[which] || {})[n];
        if (!f) {
          warnOnce(`fr${which}${n}`, `PR[${a}] = ${src}: ${which === 'utool' ? 'UTOOL' : 'UFRAME'}[${n}] is not taught, so the register was left alone`);
          return;
        }
        const keep = (env.PR.get(a) || {}).comment || '';
        env.write('PR', a, { kind: 'cartesian', x: f.x, y: f.y, z: f.z, w: f.w, p: f.p, r: f.r, comment: keep });
        return;
      }
      warnOnce(`pra${src}`, `PR[${a}] = ${src} is a form I do not evaluate; the register was left alone`);
      return;
    }
    default:
      return;
  }
}

const ZERO6 = { x: 0, y: 0, z: 0, w: 0, p: 0, r: 0 };

function truthy(rhs, env, frame) {
  const s = rhs.trim().toUpperCase();
  if (s === 'ON' || s === 'TRUE') return 1;
  if (s === 'OFF' || s === 'FALSE') return 0;
  if (/^PULSE/.test(s)) return 1;
  return evalNode(safeParse(rhs), env, frame) ? 1 : 0;
}

Object.assign(S, { parseInstruction, Env, collectInputs, runTP, stateAt });
})(typeof window !== 'undefined' ? window : globalThis);

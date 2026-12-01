/* Reference positions over the controller's KCL, through its web server.
 *
 * Read:   GET /KCL/show%20var%20$REFPOS1[n]        one slot   (~0.65 s)
 *         GET /KCL/show%20var%20$REFPOS1           all 64     (~64 KB)
 * Write:  GET /KCL/set%20var%20$REFPOS1[10].$PERCHTOL[1]%20%3D%200.0174533
 *
 * Proven on a real controller (V9.40, no HTTP login) on 2026-11-30: a write on
 * a disabled slot with no DO, restored afterwards. NOT proven: BOOLEAN fields,
 * an enabled position, a write while a program runs, other controllers (KCL
 * can be locked in the controller's HTTP setup, which shows as a failed read).
 * The reply is an HTML page titled "Homepage" whose text, after its scripts,
 * echoes the command and then prints the output; an unknown path is a 404, so
 * a 200 that does not echo the command is a failure, not an answer.
 *
 * A reference position moves a DO from where the arm is, so a window written
 * here changes what interlocks see. The rules below are therefore all enforced
 * HERE, where the bridge cannot route around them, and the bridge adds only the
 * parts that need the robot (the running-program check) and the disk:
 *
 *   - only $PERCHPOS[1..6], $PERCHTOL[1..6] and $ENABLED of $REFPOS1[1..64];
 *     the variable name is built from numbers, never from text a page sent;
 *     $DOUT_TYPE, $DOUT_INDX, $ATPERCH, $HOMEPOS and $COMMENT have no plan
 *     function at all
 *   - a `show var` probe first; if it fails, nothing is written
 *   - the slot is read and compared with the copy the page was editing; if it
 *     has changed, nothing is sent
 *   - the before-values are saved (by the caller) before the first set
 *   - each `set var` is sent once and never retried; a failure stops the rest
 *   - the answer comes from the reply (Value was / Value is) and a read-back
 *
 * $PERCHPOS and $PERCHTOL are RADIANS in pendant angles (no J2/J3 coupling);
 * everything this file takes and returns is degrees, like the page.
 *
 * Zero dependencies beyond the generated SimBot parser.
 */
'use strict';
const SIM = require('../js/sim/refpos.js');     // FanucSim.parseRefPos

const SLOTS = 64;
const AXES = 6;
const DEG_TOL_SAME = 0.0015;    // parseRefPos rounds to 0.001 degree
const DEG_TOL_EDIT = 0.0005;    // a change smaller than the file's own resolution is no change
const MAX_DEG = 720;            // a window or a pose is never this far out

const FIELDS = { PERCHPOS: 'array', PERCHTOL: 'array', ENABLED: 'bool' };

/* The only request lines that can ever leave. Built from numbers, then checked
 * against this as a last line of defence. */
const SAFE_SET = /^\/KCL\/set%20var%20\$REFPOS1\[(?:[1-9]|[1-5]\d|6[0-4])\]\.\$(?:(?:PERCHPOS|PERCHTOL)\[[1-6]\]%20%3D%20-?\d{1,4}\.\d{7}|ENABLED%20%3D%20(?:TRUE|FALSE))$/;
const SAFE_SHOW = /^\/KCL\/show%20var%20\$REFPOS1(?:\[(?:[1-9]|[1-5]\d|6[0-4])\])?$/;

const slotOk = (n) => Number.isInteger(n) && n >= 1 && n <= SLOTS;

// ---------------------------------------------------------------- reading

function showUrl(slot) {
  if (slot === null || slot === undefined) return '/KCL/show%20var%20$REFPOS1';
  if (!slotOk(slot)) throw new Error('slot must be a whole number from 1 to ' + SLOTS);
  return '/KCL/show%20var%20$REFPOS1[' + slot + ']';
}

/* The visible text of the reply page: scripts and styles gone, tags turned into
 * line breaks, entities decoded. */
function plainText(html) {
  return String(html == null ? '' : html)
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<br\s*\/?>|<\/(?:p|div|tr|pre|h\d)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/\r\n?/g, '\n');
}

/* The listing a `show var` reply carries, after its echoed command, or an
 * error when the reply is not the answer to that command. */
function parseShow(html, slot) {
  const text = plainText(html);
  const echo = slot === null || slot === undefined
    ? /SHOW\s+VAR\s+\$REFPOS1(?![\[\w])/i
    : new RegExp('SHOW\\s+VAR\\s+\\$REFPOS1\\[\\s*' + slot + '\\s*\\](?![.\\w])', 'i');
  const m = echo.exec(text);
  if (!m) return { error: 'the reply does not echo the command, so it is not an answer to it (KCL may be switched off in the controller\'s HTTP setup)' };
  const body = text.slice(m.index + m[0].length);
  if (!/\$REFPOS1\[\d+\]\.\$/i.test(body)) {
    return { error: 'the reply echoes the command but lists no reference position: ' + body.replace(/\s+/g, ' ').trim().slice(0, 120) };
  }
  return { text: body };
}

/* [{id, comment, enabled, axes:[{value,tol}], signal, ...}] in degrees, from
 * parseRefPos. `all` keeps untaught slots (what a single-slot read needs). */
function positionsOf(text, all) {
  const r = SIM.parseRefPos(text, { all: !!all });
  if (!r) return { positions: [], slots: 0 };
  return { positions: Array.from(r.positions.values()), slots: r.slots };
}

async function readAll(get) {
  const html = await get(showUrl(null));
  const p = parseShow(html, null);
  if (p.error) throw new Error(p.error);
  const r = positionsOf(p.text, false);
  if (!r.slots) throw new Error('the listing holds no reference position slots');
  return { positions: r.positions, slots: r.slots, raw: p.text };
}

async function readSlot(get, slot) {
  const html = await get(showUrl(slot));
  const p = parseShow(html, slot);
  if (p.error) throw new Error(p.error);
  const rp = positionsOf(p.text, true).positions.filter((x) => x.id === slot)[0];
  if (!rp) throw new Error('slot ' + slot + ' could not be read out of the listing');
  return { rp, raw: p.text };
}

// ---------------------------------------------------------------- writing

const toRad = (deg) => deg * Math.PI / 180;
const wireRad = (deg) => toRad(deg).toFixed(7);

/* The `set var` for ONE field. Returns { error } or
 *   { slot, field, index, name, wire, num|bool, url, echo }.
 * `value` is degrees for an array field, a boolean for $ENABLED. */
function setPlan(slot, field, index, value) {
  if (!slotOk(slot)) return { error: 'slot must be a whole number from 1 to ' + SLOTS };
  const kind = FIELDS[String(field)];
  if (!kind) return { error: String(field) + ' is not a field this app writes (only $PERCHPOS, $PERCHTOL and $ENABLED)' };
  let name, wire, num, bool, echo;
  if (kind === 'array') {
    if (!Number.isInteger(index) || index < 1 || index > AXES) return { error: field + ' takes an axis from 1 to ' + AXES };
    if (typeof value !== 'number' || !isFinite(value)) return { error: field + '[' + index + '] needs a number of degrees' };
    if (Math.abs(value) > MAX_DEG) return { error: field + '[' + index + '] is limited to +-' + MAX_DEG + ' degrees' };
    if (field === 'PERCHTOL' && value < 0) return { error: 'a tolerance cannot be negative' };
    name = '$REFPOS1[' + slot + '].$' + field + '[' + index + ']';
    wire = wireRad(value);
    num = Number(wire);
    echo = new RegExp('SET\\s+VAR\\s+\\$REFPOS1\\[\\s*' + slot + '\\s*\\]\\.\\$' + field + '\\[\\s*' + index + '\\s*\\]', 'i');
  } else {
    if (index !== null && index !== undefined) return { error: '$ENABLED has no index' };
    if (typeof value !== 'boolean') return { error: '$ENABLED is true or false' };
    name = '$REFPOS1[' + slot + '].$ENABLED';
    wire = value ? 'TRUE' : 'FALSE';
    bool = value;
    echo = new RegExp('SET\\s+VAR\\s+\\$REFPOS1\\[\\s*' + slot + '\\s*\\]\\.\\$ENABLED', 'i');
  }
  const url = '/KCL/set%20var%20' + name + '%20%3D%20' + wire;
  if (!SAFE_SET.test(url)) return { error: 'refused: ' + name + ' = ' + wire + ' is not a request this app sends' };
  return { slot, field, index: kind === 'array' ? index : null, name, wire, num, bool, url, echo, kind };
}

/* "1.745330e-02" / "TRUE" -> a number / boolean, or undefined */
function parseValue(tok, kind) {
  if (tok === undefined || tok === null) return undefined;
  if (kind === 'bool') {
    if (/^TRUE$/i.test(tok)) return true;
    if (/^FALSE$/i.test(tok)) return false;
    return undefined;
  }
  const v = parseFloat(tok);
  return isFinite(v) ? v : undefined;
}

/* The reply to one `set var`: did the controller echo OUR command, and what
 * does it say the value was and is now? */
function parseSet(html, p) {
  const text = plainText(html);
  const m = p.echo.exec(text);
  if (!m) return { error: 'the reply does not echo ' + p.name + ', so it is not an answer to the write' };
  const after = text.slice(m.index + m[0].length);
  const was = /Value was:\s*(\S+)/i.exec(after), is = /Value is:\s*(\S+)/i.exec(after);
  if (!is) return { error: 'the reply to ' + p.name + ' does not say what the value is now: ' + after.replace(/\s+/g, ' ').trim().slice(0, 120) };
  const isV = parseValue(is[1], p.kind === 'bool' ? 'bool' : 'num');
  const wasV = was ? parseValue(was[1], p.kind === 'bool' ? 'bool' : 'num') : undefined;
  if (isV === undefined) return { error: 'the reply to ' + p.name + ' gives a value that is not a ' + (p.kind === 'bool' ? 'boolean' : 'number') + ': ' + is[1] };
  const landed = p.kind === 'bool' ? isV === p.bool : Math.abs(isV - p.num) <= Math.max(2e-7, Math.abs(p.num) * 2e-6);
  return { was: wasV, is: isV, landed };
}

/* What the page sends: { enabled: bool, axes: [{ value, tol } x 6] }, degrees. */
function checkShape(x, label) {
  if (!x || typeof x !== 'object' || typeof x.enabled !== 'boolean' || !Array.isArray(x.axes) || x.axes.length !== AXES) {
    return label + ' must be { enabled, axes: [6 x { value, tol }] }';
  }
  for (let i = 0; i < AXES; i++) {
    const a = x.axes[i];
    if (!a || typeof a.value !== 'number' || typeof a.tol !== 'number' || !isFinite(a.value) || !isFinite(a.tol)) return label + ' J' + (i + 1) + ' needs a number for value and tol';
    if (Math.abs(a.value) > MAX_DEG || a.tol < 0 || a.tol > MAX_DEG) return label + ' J' + (i + 1) + ' is out of range';
  }
  return null;
}

/* The `set var`s that turn `before` into `after`, one per field that actually
 * changed. $ENABLED goes last when enabling (the window is right before it can
 * act) and first when disabling. */
function plan(slot, before, after) {
  const bad = checkShape(before, 'before') || checkShape(after, 'after');
  if (bad) return { error: bad };
  if (!slotOk(slot)) return { error: 'slot must be a whole number from 1 to ' + SLOTS };
  const sets = [];
  const add = (field, index, value) => {
    const p = setPlan(slot, field, index, value);
    if (p.error) return p;
    sets.push(p);
    return null;
  };
  for (let i = 0; i < AXES; i++) {
    const b = before.axes[i], a = after.axes[i];
    let e = null;
    if (Math.abs(a.value - b.value) > DEG_TOL_EDIT) e = add('PERCHPOS', i + 1, a.value);
    if (!e && Math.abs(a.tol - b.tol) > DEG_TOL_EDIT) e = add('PERCHTOL', i + 1, a.tol);
    if (e) return e;
  }
  if (after.enabled !== before.enabled) {
    const e = add('ENABLED', null, after.enabled);
    if (e) return e;
    if (!after.enabled) sets.unshift(sets.pop());
  }
  if (!sets.length) return { error: 'nothing changed' };
  return { sets };
}

/* Is what the robot holds the copy the page was editing? */
function sameAs(copy, rp) {
  if (!rp || copy.enabled !== !!rp.enabled) return false;
  return copy.axes.every((a, i) => rp.axes[i] && Math.abs(a.value - rp.axes[i].value) <= DEG_TOL_SAME && Math.abs(a.tol - rp.axes[i].tol) <= DEG_TOL_SAME);
}

/* Write one slot. `io` is how it reaches the world:
 *   get(path)      -> Promise<html>   (the robot's web server; one request)
 *   idle()         -> Promise<{ok, reason}>   no program running (PRGSTATE.DG)
 *   save(record)   -> Promise<string> where the before-values went; throws if it cannot
 * Resolves with a result and never throws for an expected failure. `status`
 * is the HTTP status the bridge should answer with. Nothing is retried. */
async function writeSlot(io, slot, before, after) {
  const out = { ok: false, status: 200, slot, sent: [], verified: false, snapshot: null, sentAny: false };
  const refuse = (status, msg, more) => Object.assign(out, { status, error: msg, refused: true }, more || {});

  const planned = plan(slot, before, after);
  if (planned.error) return refuse(400, planned.error);

  let cur;
  try { cur = await readSlot(io.get, slot); }
  catch (e) { return refuse(502, 'The controller\'s KCL did not answer a read of slot ' + slot + ', so nothing was sent: ' + e.message); }

  let idle;
  try { idle = await io.idle(); } catch (e) { idle = { ok: false, reason: 'the program state could not be read (' + e.message + ')' }; }
  if (!idle || !idle.ok) return refuse(409, 'Nothing was sent: ' + ((idle && idle.reason) || 'a program may be running') + '.', { running: true });
  if (idle.ignored && idle.ignored.length) out.ignoredTasks = idle.ignored;     // running, but named as not counting

  if (!sameAs(before, cur.rp)) {
    return refuse(409, 'Slot ' + slot + ' on the robot is not the copy you were editing, so nothing was sent.', { changed: true, current: cur.rp });
  }

  try {
    out.snapshot = await io.save({ slot, before: cur.rp, raw: cur.raw, after, sets: planned.sets.map((s) => s.name + ' = ' + s.wire) });
  } catch (e) {
    return refuse(500, 'The before-values could not be saved (' + e.message + '), so nothing was sent.');
  }

  out.sentAny = false;
  for (const s of planned.sets) {
    let html;
    out.sentAny = true;
    try { html = await io.get(s.url); }          // once; a timed-out GET may still have landed
    catch (e) {
      out.sent.push({ name: s.name, wire: s.wire, error: e.message });
      out.uncertain = s.name;
      out.error = 'Writing ' + s.name + ' failed: ' + e.message + ' — it may or may not have landed. The rest were not sent.';
      break;
    }
    const r = parseSet(html, s);
    if (r.error) {
      out.sent.push({ name: s.name, wire: s.wire, error: r.error });
      out.error = r.error + ' The rest were not sent.';
      break;
    }
    out.sent.push({ name: s.name, wire: s.wire, was: r.was, is: r.is, landed: r.landed });
    if (!r.landed) {
      out.error = 'The controller took the write but says ' + s.name + ' is ' + r.is + ', not ' + s.wire + '. The rest were not sent.';
      break;
    }
  }

  try {
    const rb = await readSlot(io.get, slot);
    out.stored = rb.rp;
    out.verified = sameAs(after, rb.rp);
  } catch (e) {
    out.verifyError = e.message;
  }
  if (!out.error && !out.verified) out.error = out.verifyError ? 'The writes went through; reading the slot back failed: ' + out.verifyError : 'The writes went through but the slot does not read back as asked.';
  out.ok = !out.error && out.verified;      // it was sent: the answer is the result, not an HTTP failure
  return out;
}

/* Is a program running? From PRGSTATE.DG's task list: any task in the RUNNING
 * state is one. A file that cannot be read says nothing, so it refuses too. */
function runningTasks(prgstateText, VA) {
  const text = String(prgstateText || '');
  if (!/^TASK STATES:\s*$/m.test(text)) return null;
  return VA.parsePrgState(text).tasks.filter((t) => t.state === 'RUNNING');
}

/* The same, split by a list of task names the shop has decided do not count
 * (a cell's own shell or background task is always RUNNING, and refusing every
 * write because of it would make writing impossible). The list is the bridge's,
 * never the page's. Returns null when the file is not a task list, else
 *   { running: tasks that stop a write, ignored: running tasks that were skipped }.
 * A task is matched by its own name, case-insensitively; nothing else is. */
function taskStates(prgstateText, VA, ignore) {
  const run = runningTasks(prgstateText, VA);
  if (run === null) return null;
  const skip = new Set((ignore || []).map((s) => String(s).toUpperCase()));
  const named = (t) => skip.has(String(t.name).toUpperCase());
  return { running: run.filter((t) => !named(t)), ignored: run.filter(named) };
}

module.exports = {
  SLOTS, AXES, FIELDS, SAFE_SET, SAFE_SHOW,
  showUrl, plainText, parseShow, positionsOf, readAll, readSlot,
  setPlan, parseSet, plan, sameAs, writeSlot, runningTasks, taskStates
};

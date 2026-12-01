/* Reference positions over the controller's KCL, through its web server.
 *
 * Read:   GET /KCL/show%20var%20$REFPOS1[n]        one slot   (~0.65 s)
 *         GET /KCL/show%20var%20$REFPOS1           all 64     (~64 KB)
 * Write:  GET /KCL/set%20var%20$REFPOS1[10].$PERCHTOL[1]%20%3D%200.0174533
 *
 * Proven on a real controller (V9.40, no HTTP login): a REAL ($PERCHTOL[1]) on
 * a disabled slot, written and restored. NOT proven, and every one of them is
 * marked so in the page's confirm box: BOOLEAN ($ENABLED), INTEGER ($DOUT_INDX),
 * STRING ($COMMENT; its quoting and reply are assumptions), an enabled position,
 * a write while a program runs, other controllers (KCL can be locked in the
 * controller's HTTP setup, which shows as a failed read).
 * The reply is an HTML page titled "Homepage" whose text, after its scripts,
 * echoes the command and then prints the output; an unknown path is a 404, so
 * a 200 that does not echo the command is a failure, not an answer.
 *
 * A reference position moves a DO from where the arm is, so a window written
 * here changes what interlocks see. The rules below are therefore all enforced
 * HERE, where the bridge cannot route around them, and the bridge adds only the
 * parts that need the robot (the running-program check) and the disk:
 *
 *   - only the fields in FIELDS (the one list of what is writable):
 *     $PERCHPOS[1..6], $PERCHTOL[1..6], $ENABLED, $DOUT_INDX and $COMMENT of
 *     $REFPOS1[1..64]; the variable name is built from numbers, and a comment
 *     only from a fixed safe set of characters, never from text a page sent;
 *     $DOUT_TYPE, $ATPERCH, $HOMEPOS and anything outside $REFPOS1 have no plan
 *     function at all
 *   - an ENABLED slot is taken offline ($ENABLED = FALSE first) before its
 *     angles or windows change and enabled again last, so the DO is never
 *     driven by a window that is neither the old one nor the new one; a failure
 *     part-way leaves it DISABLED, and the result says so
 *   - the DO number is changed only on a slot that is disabled on the robot, of
 *     output type 2 (a DO), to a DO no other reference position uses
 *   - a comment once written cannot be put back to "Uninitialized"
 *   - a `show var` probe first; if it fails, nothing is written
 *   - the slot is read and compared with the copy the page was editing; if it
 *     has changed, nothing is sent
 *   - the before-values are saved (by the caller) before the first set
 *   - each `set var` is sent once and never retried; a failure stops the rest
 *   - the answer comes from the reply (Value was / Value is) and a read-back; a
 *     "Value was" that is not what the baseline read gave stops the plan (the
 *     slot changed under us; what landed is not undone)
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

const MAX_DO = 9999;            // the bridge's own ceiling; the page also holds it to the DOs the library knows
const COMMENT_MAX = 32;         // STRING[32]
// letters, digits and - _ . # / ( ) + : , with SINGLE spaces between them: no quote of any kind, and no space at either end or two in a row
// (the listing the controller sends is read back trimmed, so an edge space could never read back as written)
const COMMENT_OK = /^(?=.{0,32}$)(?:[A-Za-z0-9_.#/()+:,-]+(?: [A-Za-z0-9_.#/()+:,-]+)*)?$/;

const FIELDS = { PERCHPOS: 'array', PERCHTOL: 'array', ENABLED: 'bool', DOUT_INDX: 'int', COMMENT: 'string' };

/* The only request lines that can ever leave. Built from numbers, then checked
 * against this as a last line of defence. */
const SAFE_SET = /^\/KCL\/set%20var%20\$REFPOS1\[(?:[1-9]|[1-5]\d|6[0-4])\]\.\$(?:(?:PERCHPOS|PERCHTOL)\[[1-6]\]%20%3D%20-?\d{1,4}\.\d{7}|ENABLED%20%3D%20(?:TRUE|FALSE)|DOUT_INDX%20%3D%20\d{1,4}|COMMENT%20%3D%20%27(?:[A-Za-z0-9_.()-]|%20|%23|%2F|%2B|%3A|%2C){0,32}%27)$/;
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
  if (!r) return { positions: [], slots: 0, untaught: 0, unreadable: [] };
  return { positions: Array.from(r.positions.values()), slots: r.slots, untaught: r.untaught, unreadable: r.unreadable };
}

/* Every slot, each marked `unused` (untaught) or not. `slots` listed,
 * `untaught`, and `unreadable` (the slot NUMBERS that could not be parsed,
 * with a bit of the listing for the first few): "nothing is taught" and "the
 * listing could not be read" are different answers. */
async function readAll(get) {
  const html = await get(showUrl(null));
  const p = parseShow(html, null);
  if (p.error) throw new Error(p.error);
  const r = positionsOf(p.text, true);
  if (!r.slots) throw new Error('the listing holds no reference position slots');
  const excerpts = {};
  r.unreadable.slice(0, 3).forEach((id) => {
    const at = p.text.search(new RegExp('\\$REFPOS1\\[' + id + '\\]\\.\\$COMMENT', 'i'));
    if (at >= 0) excerpts[id] = p.text.slice(at, at + 600);
  });
  return { positions: r.positions, slots: r.slots, untaught: r.untaught, unreadable: r.unreadable, excerpts, raw: p.text };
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
 * `value` is degrees for an array field, a boolean for $ENABLED, a whole number
 * for $DOUT_INDX, and text from COMMENT_OK for $COMMENT. */
function setPlan(slot, field, index, value) {
  if (!slotOk(slot)) return { error: 'slot must be a whole number from 1 to ' + SLOTS };
  const kind = FIELDS[String(field)];
  if (!kind) return { error: String(field) + ' is not a field this app writes (only $PERCHPOS, $PERCHTOL, $ENABLED, $DOUT_INDX and $COMMENT)' };
  let name, wire, num, bool, str, echo;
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
    if (index !== null && index !== undefined) return { error: '$' + field + ' has no index' };
    name = '$REFPOS1[' + slot + '].$' + field;
    echo = new RegExp('SET\\s+VAR\\s+\\$REFPOS1\\[\\s*' + slot + '\\s*\\]\\.\\$' + field + '(?![\\w\\[])', 'i');
    if (kind === 'bool') {
      if (typeof value !== 'boolean') return { error: '$ENABLED is true or false' };
      wire = value ? 'TRUE' : 'FALSE';
      bool = value;
    } else if (kind === 'int') {
      if (!Number.isInteger(value) || value < 0 || value > MAX_DO) return { error: 'a DO number is a whole number from 0 (none) to ' + MAX_DO };
      wire = String(value);
      num = value;
    } else {
      if (typeof value !== 'string' || !COMMENT_OK.test(value)) {
        return { error: 'a comment is at most ' + COMMENT_MAX + ' characters from letters, digits, single spaces and - _ . # / ( ) + : , (no quotes of any kind, no space at either end, no two spaces in a row)' };
      }
      str = value;
      wire = '%27' + encodeURIComponent(value) + '%27';
    }
  }
  const url = '/KCL/set%20var%20' + name + '%20%3D%20' + wire;
  if (!SAFE_SET.test(url)) return { error: 'refused: ' + name + ' = ' + wire + ' is not a request this app sends' };
  return { slot, field, index: kind === 'array' ? index : null, name, wire, num, bool, str, url, echo, kind };
}

/* "1.745330e-02" / "TRUE" / "205" / "'Home'" -> a number / boolean / integer /
 * { text } or { uninit } for a string, or undefined for anything else. A STRING
 * is read only if it is quoted (or the controller's bare word Uninitialized):
 * an unexpected shape is a refusal, not a guess. */
function parseValue(tok, kind) {
  if (tok === undefined || tok === null) return undefined;
  if (kind === 'bool') {
    if (/^TRUE$/i.test(tok)) return true;
    if (/^FALSE$/i.test(tok)) return false;
    return undefined;
  }
  if (kind === 'string') {
    const t = String(tok).trim();
    if (/^Uninitialized$/i.test(t)) return { uninit: true };
    const q = /^'([^']*)'$/.exec(t);
    return q ? { text: q[1] } : undefined;
  }
  if (kind === 'int') return /^-?\d+$/.test(tok) ? parseInt(tok, 10) : undefined;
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
  // a string runs to the end of its line (it may hold spaces); the rest is one token
  const rest = p.kind === 'string' ? '([^\\n]*)' : '(\\S+)';
  const was = new RegExp('Value was:[ \\t]*' + rest, 'i').exec(after), is = new RegExp('Value is:[ \\t]*' + rest, 'i').exec(after);
  const what = { array: 'number', bool: 'boolean', int: 'whole number', string: "quoted text (or Uninitialized)" }[p.kind];
  if (!is) return { error: 'the reply to ' + p.name + ' does not say what the value is now: ' + after.replace(/\s+/g, ' ').trim().slice(0, 120) };
  if (!was) return { error: 'the reply to ' + p.name + ' does not say what the value was, so it cannot be checked against the slot that was read' };
  const isV = parseValue(is[1], p.kind), wasV = parseValue(was[1], p.kind);
  if (isV === undefined) return { error: 'the reply to ' + p.name + ' gives a value that is not ' + what + ': ' + is[1].trim() };
  if (wasV === undefined) return { error: 'the reply to ' + p.name + ' gives a previous value that is not ' + what + ': ' + was[1].trim() };
  const landed = p.kind === 'bool' ? isV === p.bool
    : p.kind === 'int' ? isV === p.num
      : p.kind === 'string' ? isV.text === p.str
        : Math.abs(isV - p.num) <= Math.max(2e-7, Math.abs(p.num) * 2e-6);
  return { was: wasV, is: isV, landed };
}

/* What the baseline read says one field held, to hold the reply's "Value was"
 * against: if they differ the slot changed between the read and the write.
 * `enabledNow` follows this plan's own earlier $ENABLED set, which is why a slot
 * taken offline first reads FALSE the second time. */
function wasMatches(set, was, rp, enabledNow) {
  if (set.kind === 'array') {
    const a = rp.axes[set.index - 1];
    return Math.abs(was * 180 / Math.PI - (set.field === 'PERCHPOS' ? a.value : a.tol)) <= 0.002;
  }
  if (set.kind === 'bool') return was === enabledNow;                 // what the plan itself has made it by now
  if (set.kind === 'int') return was === rp.signalIndex;
  return rp.commentUninit ? !!was.uninit : !was.uninit && was.text.trim() === String(rp.comment).trim();   // the listing is read back trimmed
}

/* What the page sends: { enabled, axes: [{ value, tol } x 6] (degrees), signal
 * (the DO number, 0 = none), comment, commentUninit }. */
function checkShape(x, label) {
  if (!x || typeof x !== 'object' || typeof x.enabled !== 'boolean' || !Array.isArray(x.axes) || x.axes.length !== AXES) {
    return label + ' must be { enabled, axes: [6 x { value, tol }], signal, comment }';
  }
  if (!Number.isInteger(x.signal) || x.signal < 0 || x.signal > MAX_DO) return label + ' signal must be a DO number from 0 to ' + MAX_DO;
  if (typeof x.comment !== 'string' || x.comment.length > 64) return label + ' comment must be text';
  if (x.commentUninit !== undefined && typeof x.commentUninit !== 'boolean') return label + ' commentUninit must be true or false';
  for (let i = 0; i < AXES; i++) {
    const a = x.axes[i];
    if (!a || typeof a.value !== 'number' || typeof a.tol !== 'number' || !isFinite(a.value) || !isFinite(a.tol)) return label + ' J' + (i + 1) + ' needs a number for value and tol';
    if (Math.abs(a.value) > MAX_DEG || a.tol < 0 || a.tol > MAX_DEG) return label + ' J' + (i + 1) + ' is out of range';
  }
  return null;
}

/* The `set var`s that turn `before` into `after`, one per field that actually
 * changed, in this order: angles, windows, DO number, comment, then $ENABLED.
 * A slot that is ENABLED on the robot is taken offline first ($ENABLED = FALSE)
 * when its angles or windows change, and enabled again last: writing the fields
 * one at a time would otherwise pass through windows that are neither the old
 * one nor the new one while the DO is live. `offline` says the slot goes dark
 * for the length of the write. */
function plan(slot, before, after) {
  const bad = checkShape(before, 'before') || checkShape(after, 'after');
  if (bad) return { error: bad };
  if (!slotOk(slot)) return { error: 'slot must be a whole number from 1 to ' + SLOTS };
  const posAt = [], tolAt = [];
  for (let i = 0; i < AXES; i++) {
    if (Math.abs(after.axes[i].value - before.axes[i].value) > DEG_TOL_EDIT) posAt.push(i);
    if (Math.abs(after.axes[i].tol - before.axes[i].tol) > DEG_TOL_EDIT) tolAt.push(i);
  }
  const windowChanged = posAt.length > 0 || tolAt.length > 0;
  const doChanged = after.signal !== before.signal;
  const beforeUninit = !!before.commentUninit, afterUninit = !!after.commentUninit;
  if (afterUninit && !beforeUninit) return { error: 'a comment once written cannot be put back to Uninitialized' };
  const commentChanged = !afterUninit && (beforeUninit || after.comment !== before.comment);
  const enabledChanged = after.enabled !== before.enabled;
  if (after.enabled && after.axes.every((a) => a.tol === 0)) return { error: 'an enabled position needs a window on at least one axis: every tolerance is 0' };
  if (doChanged && before.enabled) return { error: 'the DO number cannot change while the position is enabled on the robot: disable it first (this app can write that), change the DO, then enable it' };

  const sets = [];
  const add = (field, index, value) => {
    const p = setPlan(slot, field, index, value);
    if (p.error) return p;
    sets.push(p);
    return null;
  };
  const offline = before.enabled && (!after.enabled || windowChanged);
  let e = offline ? add('ENABLED', null, false) : null;
  for (let k = 0; !e && k < posAt.length; k++) e = add('PERCHPOS', posAt[k] + 1, after.axes[posAt[k]].value);
  for (let k = 0; !e && k < tolAt.length; k++) e = add('PERCHTOL', tolAt[k] + 1, after.axes[tolAt[k]].tol);
  if (!e && doChanged) e = add('DOUT_INDX', null, after.signal);
  if (!e && commentChanged) e = add('COMMENT', null, after.comment);
  if (!e && after.enabled && (offline || enabledChanged)) e = add('ENABLED', null, true);
  if (e) return e;
  if (!sets.length) return { error: 'nothing changed' };
  return { sets, offline: offline && after.enabled ? 'goes dark for the write' : offline ? 'is switched off first' : null };
}

/* Is what the robot holds the copy the page was editing? */
function sameAs(copy, rp) {
  if (!rp || copy.enabled !== !!rp.enabled || copy.signal !== rp.signal) return false;
  // "Uninitialized" is its own state, never equal to a comment, even an empty one
  if (!!copy.commentUninit !== !!rp.commentUninit || (!copy.commentUninit && String(copy.comment).trim() !== String(rp.comment).trim())) return false;
  return copy.axes.every((a, i) => rp.axes[i] && Math.abs(a.value - rp.axes[i].value) <= DEG_TOL_SAME && Math.abs(a.tol - rp.axes[i].tol) <= DEG_TOL_SAME);
}

/* Write one slot. `io` is how it reaches the world:
 *   get(path)      -> Promise<html>   (the robot's web server; one request)
 *   idle()         -> Promise<{ok, reason, ignored}>   no program running (PRGSTATE.DG)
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

  // A DO number only on a slot that is a DO output, disabled, and to a DO nothing else uses
  if (planned.sets.some((x) => x.field === 'DOUT_INDX')) {
    if (cur.rp.signalType !== 2) return refuse(409, 'Slot ' + slot + ' drives an output of type ' + cur.rp.signalType + ', not a DO; this app does not change the type, so nothing was sent.');
    if (cur.rp.enabled) return refuse(409, 'Slot ' + slot + ' is enabled on the robot: disable it before changing its DO. Nothing was sent.');
    if (after.signal) {
      let all;
      try { all = await readAll(io.get); }
      catch (e) { return refuse(502, 'The other reference positions could not be read to check DO[' + after.signal + '] is free, so nothing was sent: ' + e.message); }
      if (all.unreadable.some((n) => n !== slot)) return refuse(409, 'Slot' + (all.unreadable.length === 1 ? ' ' : 's ') + all.unreadable.filter((n) => n !== slot).join(', ') + ' could not be read, so it cannot be checked that DO[' + after.signal + '] is free. Nothing was sent.');
      // any other slot holding the number, taught or not: an untaught, disabled one enabled later would put two positions on one DO
      const clash = all.positions.filter((x) => x.id !== slot && x.signal === after.signal)[0];
      if (clash) return refuse(409, 'DO[' + after.signal + '] is already held by reference position ' + clash.id + (clash.unused ? ' (an untaught slot)' : clash.comment && !clash.commentUninit ? ' "' + clash.comment + '"' : '') + ', so nothing was sent.', { conflict: clash.id });
    }
  }
  planned.sets.forEach((x) => { x.baseline = cur.rp; });

  try {
    out.snapshot = await io.save({ slot, before: cur.rp, raw: cur.raw, after, sets: planned.sets.map((s) => s.name + ' = ' + s.wire) });
  } catch (e) {
    return refuse(500, 'The before-values could not be saved (' + e.message + '), so nothing was sent.');
  }

  out.sentAny = false;
  let enabledNow = !!cur.rp.enabled;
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
    if (!wasMatches(s, r.was, cur.rp, enabledNow)) {
      out.changedUnderUs = s.name;
      out.error = 'The controller says ' + s.name + ' was not what the slot held when it was read, so the slot changed under this write. It was stopped here; what landed is not undone. The rest were not sent.';
      break;
    }
    if (s.field === 'ENABLED' && r.landed) enabledNow = s.bool;
    if (!r.landed) {
      out.error = 'The controller took the write but says ' + s.name + ' is ' + (typeof r.is === 'object' ? JSON.stringify(r.is) : r.is) + ', not ' + s.wire + '. The rest were not sent.';
      break;
    }
  }
  // exactly what did and did not go: landed, the one that may have, and never sent.
  // By position in the plan, not by name: $ENABLED can appear twice (off, then on).
  const landedAt = (i) => !!(out.sent[i] && out.sent[i].landed);
  out.landed = out.sent.filter((x) => x.landed).map((x) => x.name);
  out.notSent = planned.sets.slice(out.sent.length).map((x) => x.name);

  try {
    const rb = await readSlot(io.get, slot);
    out.stored = rb.rp;
    out.verified = sameAs(after, rb.rp);
  } catch (e) {
    out.verifyError = e.message;
  }
  // a slot taken offline for the write and not put back says so, in those words: by the slot as
  // read back when that worked, by the replies when it did not
  const last = planned.sets.length - 1;
  if (planned.offline && after.enabled && planned.sets[0].field === 'ENABLED' && landedAt(0)) {
    const enableLanded = last > 0 && landedAt(last);
    if (out.stored ? !out.stored.enabled : !enableLanded) {
      out.leftDisabled = true;
      out.error = (out.error || 'The slot was taken offline for the write and was not enabled again.') + ' The slot is left DISABLED. What its DO is doing is not known: whether the controller turns the DO OFF when $ENABLED goes FALSE, or leaves it as it was, has not been seen on a controller. Check the DO and the slot.';
    }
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
  SLOTS, AXES, FIELDS, MAX_DO, COMMENT_OK, SAFE_SET, SAFE_SHOW,
  showUrl, plainText, parseShow, positionsOf, readAll, readSlot,
  setPlan, parseSet, plan, sameAs, writeSlot, runningTasks, taskStates
};

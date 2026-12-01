/* A fake FANUC controller's web server: just enough of KCL (show var / set var
 * of $REFPOS1) and /MD/PRGSTATE.DG to test lib/kcl.js and the bridge's
 * reference-position endpoints without a robot.
 *
 * The SHOW listing is the shape captured from a real controller (V9.40, read-only,
 * 2026-12-01; test/fixtures holds two real replies). The SET reply is NOT captured: it is
 * rebuilt from what was seen (V9.40, 2026-11-30): an HTML page titled "Homepage", the command echoed after the
 * scripts, array rows with no '=', a STRING's value on the line after its
 * field, "Value was:" / "Value is:" for a set. It is NOT a captured reply, so
 * these tests prove the code against that description, not against hardware.
 */
'use strict';
const http = require('http');

const DEG = Math.PI / 180;
const rad = (arr) => arr.map((d) => Math.fround(d * DEG)).concat([0, 0, 0]);

function slot(over) {
  return Object.assign({ comment: null, enabled: false, atperch: false, dtype: 2, dindx: 0, pos: new Array(9).fill(0), tol: new Array(9).fill(0), home: false }, over || {});
}

/* 64 slots: 1 and 2 taught, 12 enabled on a DO, the rest untaught (10 included). A slot's comment is
 * null for the controller's bare "Uninitialized", or text (which may be empty). */
function freshSlots() {
  const s = {};
  for (let i = 1; i <= 64; i++) s[i] = slot({ dindx: 0 });
  s[1] = slot({ comment: 'Home', enabled: true, dindx: 33, home: true, pos: rad([0, -60, -20, 0, 20, 0]), tol: rad([2, 2, 2, 2, 2, 2]) });
  s[2] = slot({ comment: 'TL Maint', enabled: true, dindx: 34, pos: rad([35, 30, -90, -35, 90, 0]), tol: rad([3, 3, 3, 3, 3, 3]) });
  s[12] = slot({ comment: 'Live one', enabled: true, dindx: 205, pos: rad([10, 20, -30, 0, 40, 0]), tol: rad([4, 4, 4, 4, 4, 4]) });
  return s;
}

/* all 64 untaught, as a controller ships them */
function emptySlots() {
  const o = {};
  for (let i = 1; i <= 64; i++) o[i] = slot({});
  return o;
}

const sci = (v) => v.toExponential(6).replace(/e([+-])(\d)$/, 'e$10$2');

function listing(n, s) {
  const p = '$REFPOS1[' + n + '].';
  const rows = (arr) => arr.map((v, i) => '  [' + (i + 1) + ']  ' + sci(v)).join('\n');
  const bool = (v) => (v ? 'TRUE' : 'FALSE');
  // as a V9.40 controller printed it (captured read-only 2026-12-01): `Access: RW  :` on every field,
  // array header ends in '= ', array rows with no '=', a string on the next line, an untaught slot's
  // comment is the bare word Uninitialized
  return [
    '[*SYSTEM*] $REFPOS1[' + n + ']  Storage: SHADOW  Access: RW  : REFPOS11_T',
    '  Field: ' + p + '$COMMENT  Access: RW  : STRING[32] = ',
    s.comment === null ? 'Uninitialized' : "'" + s.comment + "'",
    '  Field: ' + p + '$ENABLED  Access: RW  : BOOLEAN = ' + bool(s.enabled),
    '  Field: ' + p + '$ATPERCH  Access: RW  : BOOLEAN = ' + bool(s.atperch),
    '  Field: ' + p + '$DOUT_TYPE  Access: RW  : INTEGER = ' + s.dtype,
    '  Field: ' + p + '$DOUT_INDX  Access: RW  : INTEGER = ' + s.dindx,
    '  Field: ' + p + '$PERCHPOS  Access: RW  : ARRAY[9] OF REAL = ',
    rows(s.pos),
    '  Field: ' + p + '$PERCHTOL  Access: RW  : ARRAY[9] OF REAL = ',
    s.noTolRows ? '' : rows(s.tol),            // a slot the listing cannot be read for
    '  Field: ' + p + '$HOMEPOS  Access: RW  : BOOLEAN = ' + bool(s.home),
    ''
  ].join('\n');
}

const page = (cmd, body) =>
  '<HTML><HEAD><TITLE> 317-079 (robot) Homepage</TITLE>\n<SCRIPT LANGUAGE="JavaScript">\nfunction nav(){ return "SHOW VAR is not here"; }\n</SCRIPT></HEAD>\n<BODY>\n<PRE>\n' +
  '   1 ' + cmd + '\n' + body + '\n</PRE></BODY></HTML>\n';

const PRG_IDLE = 'F Number: F000000\nVERSION : HandlingTool\n$VERSION: V9.40526     12/12/2025\nDATE:     27-AUG-26 13:14\n\nTASK STATES:\n\n1  ZDTMSGTYPES status = ABORTED\n\n2  PSCOLD status = ABORTED\n\nPROGRAM STATES:\n\n';
const PRG_RUNNING = 'F Number: F000000\nVERSION : HandlingTool\n$VERSION: V9.40526     12/12/2025\nDATE:     27-AUG-26 13:14\n\nTASK STATES:\n\n1     MAINPROG RUNNING @ 12 in MAIN of MAINPROG\n\n******  History Data  ******\nRoutine depth: 0  Routine: MAINPROG\nLine:    12       Program: MAINPROG   Type: PC\n\nPROGRAM STATES:\n\n';

const task = (n, name, state) => n + '     ' + name + ' ' + state + ' @ 12 in MAIN of ' + name + '\n\n******  History Data  ******\nRoutine depth: 0  Routine: ' + name + '\nLine:    12       Program: ' + name + '   Type: PC\n\n';
const PRG_HEAD = 'F Number: F000000\nVERSION : HandlingTool\n$VERSION: V9.40526     12/12/2025\nDATE:     27-AUG-26 13:14\n\nTASK STATES:\n\n';
// only the cell's own shell is RUNNING; and the shell plus a real program
const PRG_BG = PRG_HEAD + task(1, 'ATSHELL', 'RUNNING') + '2  ZDTMSGTYPES status = ABORTED\n\nPROGRAM STATES:\n\n';
const PRG_MIXED = PRG_HEAD + task(1, 'ATSHELL', 'RUNNING') + task(2, 'MAINPROG', 'RUNNING') + 'PROGRAM STATES:\n\n';

/* opts: nothing. Returns { port, close, slots, requests, mode, prgstate }.
 *   mode.locked   every /KCL path is a 404 (KCL switched off)
 *   mode.noEcho   show replies are 200 pages that do not echo the command
 *   mode.noEchoSet  set replies do not echo the command
 *   mode.dropSet  a set closes the connection without answering
 *   mode.badIs    a set answers "Value is:" with a different number
 *   mode.badIsAt  the Nth set of the run answers "Value is:" with a different value (1 = the first)
 *   mode.dropAt   the Nth set closes the connection without answering
 *   mode.wasOffset  every set reports a "Value was" that is not what the slot held
 *   mode.bareIs   a STRING set answers "Value is:" with the text unquoted
 *   mode.delaySet ms to wait before answering a set
 *   mode.delayShow  ms to wait before answering a show
 *   mode.prgstate 'idle' | 'running' | 'bgonly' (only ATSHELL) | 'mixed' (ATSHELL and MAINPROG) | 'missing' | 'garbage' */
function startMockKcl(port) {
  const state = { slots: freshSlots(), requests: [], mode: {}, port };
  const server = http.createServer((req, res) => {
    const url = req.url;
    state.requests.push(url);
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'text/html' }); res.end(body); };

    if (url === '/MD/PRGSTATE.DG') {
      const m = state.mode.prgstate || 'idle';
      if (m === 'missing') return send(404, 'not found');
      if (m === 'garbage') return send(200, 'hello');
      return send(200, m === 'running' ? PRG_RUNNING : m === 'bgonly' ? PRG_BG : m === 'mixed' ? PRG_MIXED : PRG_IDLE);
    }
    const m = /^\/KCL\/(show|set)%20var%20(.*)$/.exec(url);
    if (!m || state.mode.locked) return send(404, 'not found');

    if (m[1] === 'show') {
      const reply = () => {
        const t = /^\$REFPOS1(?:\[(\d+)\])?$/.exec(m[2]);
        if (!t) return send(200, page('SHOW VAR ' + m[2], 'no such variable'));
        const cmd = 'SHOW VAR ' + m[2];
        if (state.mode.noEcho) return send(200, page('', 'some other page'));
        if (t[1]) {
          const n = +t[1];
          if (!state.slots[n]) return send(200, page(cmd, 'error: index out of range'));
          return send(200, page(cmd, listing(n, state.slots[n])));
        }
        return send(200, page(cmd, Object.keys(state.slots).map((k) => listing(+k, state.slots[k])).join('\n')));
      };
      return state.mode.delayShow ? setTimeout(reply, state.mode.delayShow) : reply();
    }

    // set var $REFPOS1[n].$FIELD[i] = value
    const s = /^\$REFPOS1\[(\d+)\]\.\$([A-Z_]+)(?:\[(\d+)\])?%20%3D%20(.+)$/.exec(m[2]);
    if (!s || !state.slots[+s[1]]) return send(200, page('SET VAR ' + m[2], 'bad variable'));
    state.setCount = (state.setCount || 0) + 1;
    if (state.mode.dropSet || state.mode.dropAt === state.setCount) return req.socket.destroy();
    const slotObj = state.slots[+s[1]], field = s[2], idx = s[3] ? +s[3] - 1 : null, raw = s[4];
    let was, now;
    const bad = state.mode.badIs || state.mode.badIsAt === state.setCount;
    if (field === 'ENABLED') {
      was = slotObj.enabled ? 'TRUE' : 'FALSE';
      if (!bad) slotObj.enabled = raw === 'TRUE';          // a write the controller refuses leaves the slot as it was
      now = slotObj.enabled ? 'TRUE' : 'FALSE';
    } else if (field === 'PERCHPOS' || field === 'PERCHTOL') {
      const arr = field === 'PERCHPOS' ? slotObj.pos : slotObj.tol;
      was = sci(arr[idx]);
      arr[idx] = Math.fround(parseFloat(raw));
      now = sci(arr[idx]);
    } else if (field === 'DOUT_INDX') {
      was = String(slotObj.dindx);
      slotObj.dindx = parseInt(raw, 10);
      now = String(slotObj.dindx);
    } else if (field === 'COMMENT') {
      const text = decodeURIComponent(raw).replace(/^'|'$/g, '');
      was = slotObj.comment === null ? 'Uninitialized' : "'" + slotObj.comment + "'";
      slotObj.comment = text;
      now = state.mode.bareIs ? text : "'" + text + "'";
    } else {
      // anything else would change something this app never writes: the mock
      // takes it so a test can SEE that it was sent
      state.touched = (state.touched || []).concat([field]);
      was = 'x'; now = 'x';
    }
    if (bad && field !== 'ENABLED') now = field === 'DOUT_INDX' ? '999' : field === 'COMMENT' ? "'zzz'" : sci(0.5);
    if (state.mode.wasOffset) was = field === 'DOUT_INDX' ? '999' : field === 'ENABLED' ? (slotObj.enabled ? 'FALSE' : 'TRUE') : field === 'COMMENT' ? "'someone else'" : sci(0.4);
    const cmd = 'SET VAR $REFPOS1[' + s[1] + '].$' + field + (s[3] ? '[' + s[3] + ']' : '') + ' = ' + raw;
    const answer = () => send(200, page(state.mode.noEchoSet ? '' : cmd, 'Value was: ' + was + '\nValue is:  ' + now));
    return state.mode.delaySet ? setTimeout(answer, state.mode.delaySet) : answer();
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      state.close = () => server.close();
      state.server = server;
      resolve(state);
    });
  });
}

module.exports = { startMockKcl, freshSlots, emptySlots, PRG_IDLE, PRG_RUNNING, rad };

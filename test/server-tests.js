#!/usr/bin/env node
/* Integration tests for the bridge server's FTP features against a mock
 * FANUC controller. Run: node test/server-tests.js
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { startMockFtp } = require('./mock-ftp.js');

const APP_PORT = 8653;
const FTP_PORT = 2131;
const BASE = 'http://127.0.0.1:' + APP_PORT;
const ROBOT = '127.0.0.1:' + FTP_PORT;

let failures = 0;
function check(cond, msg) {
  if (cond) console.log('  ok  ' + msg);
  else { failures++; console.error('FAIL  ' + msg); }
}

async function post(route, body) {
  const r = await fetch(BASE + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return r.json();
}

/* ---- reference positions over KCL, against a fake controller ----
 * A second bridge whose "robot HTTP port" is the fake (FANUCSTUDIO_HTTP_PORT),
 * so the first bridge's expectation that 127.0.0.1:80 is a dead robot stays
 * true. What is proven: the exact requests, that nothing is sent unless every
 * rule holds, that a set goes out once, and that the guards keep other pages
 * and other machines out. The fake's replies are rebuilt from a description of
 * a real controller's, not captured from one. */
async function kclTests() {
  const http = require('http');
  const { startMockKcl, rad } = require('./mock-kcl.js');
  const K = require('../lib/kcl.js');
  const KCL_PORT = 2183, APP2 = 8655;
  const mock = await startMockKcl(KCL_PORT);
  const state2 = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-kcl-state-'));
  const srv2 = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), String(APP2)], {
    stdio: 'ignore', env: Object.assign({}, process.env, { FANUCSTUDIO_HTTP_PORT: String(KCL_PORT), FANUCSTUDIO_STATE: state2 })
  });
  await new Promise((r) => setTimeout(r, 700));
  const B2 = 'http://127.0.0.1:' + APP2;
  const write = async (body, headers) => {
    const r = await fetch(B2 + '/api/robot/refpos/write', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const reset = (mode) => { mock.slots = require('./mock-kcl.js').freshSlots(); mock.mode = mode || {}; mock.requests.length = 0; mock.setCount = 0; mock.touched = undefined; };
  const sets = () => mock.requests.filter((u) => /^\/KCL\/set/.test(u));
  const zero = { enabled: false, signal: 0, comment: '', commentUninit: true, axes: [0, 0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 0 })) };
  const withTol = (en, tol0) => ({ enabled: en, signal: 0, comment: '', commentUninit: true, axes: [0, 0, 0, 0, 0, 0].map((v, i) => ({ value: 0, tol: i === 0 ? tol0 : 0 })) });
  const PRE = path.join(__dirname, '..', 'backups', 'pre-refpos');
  const snaps = () => (fs.existsSync(PRE) ? fs.readdirSync(PRE) : []);
  const snapsAtStart = new Set(snaps());      // what this run adds, it removes again

  try {
    console.log('\n-- KCL: reading reference positions --');
    reset();
    let r = await fetch(B2 + '/api/robot/refpos?ip=127.0.0.1').then((x) => x.json());
    check(r.via === 'kcl' && r.slots === 64 && r.positions.length === 64 && r.positions.filter((x) => !x.unused).length === 3 && r.untaught === 61 && r.unreadable.length === 0, 'all 64 slots are read in one request, each marked, 3 taught and 61 unused (' + r.positions.length + ' listed, untaught ' + r.untaught + ')');
    check(mock.requests.length === 1 && mock.requests[0] === '/KCL/show%20var%20$REFPOS1', 'the request was exactly show var $REFPOS1');
    const home = r.positions && r.positions.find((p) => p.id === 1);
    check(home && home.comment === 'Home' && home.signal === 33 && home.axes[1].value === -60 && home.axes[0].tol === 2, 'Home reads as degrees from radians: J2 -60, tolerance 2, DO[33]');
    reset({ locked: true });
    let bad = await fetch(B2 + '/api/robot/refpos?ip=127.0.0.1');
    check(bad.status === 502, 'KCL switched off (404): the read fails with 502 (' + bad.status + ')');
    reset({ noEcho: true });
    bad = await fetch(B2 + '/api/robot/refpos?ip=127.0.0.1');
    check(bad.status === 502 && /echo/.test((await bad.json()).error), 'a 200 page that does not echo the command is a failure, not an answer');

    console.log('\n-- KCL: the write, once, and what it leaves behind --');
    reset();
    const before = snaps().length;
    let w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    check(w.status === 200 && w.body.ok === true && w.body.verified === true, 'a window on an untaught slot is written and read back (' + JSON.stringify(w.body.error || 'ok') + ')');
    check(sets().length === 1 && sets()[0] === '/KCL/set%20var%20$REFPOS1[10].$PERCHTOL[1]%20%3D%200.0174533', 'exactly one set went out, the request seen working on a controller');
    check(w.body.sent.length === 1 && w.body.sent[0].landed && /e-02$/.test(String(w.body.sent[0].is).replace('0.017', '1.7e-02') || '') !== null, 'the reply\'s Value was / is came back with it');
    check(Math.abs(mock.slots[10].tol[0] - 0.0174533) < 1e-6 && mock.slots[10].tol[1] === 0 && !mock.slots[10].enabled, 'the controller holds only that change');
    check(w.body.stored && Math.abs(w.body.stored.axes[0].tol - 1) < 0.001, 'the read-back says J1 tolerance is 1 degree');
    check(snaps().length === before + 1 && w.body.snapshot && fs.existsSync(w.body.snapshot), 'before-values were saved under pre-refpos');
    const snap = JSON.parse(fs.readFileSync(w.body.snapshot, 'utf8'));
    check(snap.slot === 10 && snap.before.enabled === false && snap.before.axes[0].tol === 0 && /\$REFPOS1\[10\]\.\$COMMENT/.test(snap.raw) && snap.sets[0].includes('PERCHTOL[1]'), 'the snapshot holds the slot as the controller listed it, and what was about to be sent');
    check(mock.requests.indexOf(mock.requests.find((u) => /^\/KCL\/set/.test(u))) > mock.requests.indexOf('/KCL/show%20var%20$REFPOS1[10]') && mock.requests[mock.requests.length - 1] === '/KCL/show%20var%20$REFPOS1[10]', 'it probed first and read back last');
    check(mock.requests.every((u) => K.SAFE_SHOW.test(u) || K.SAFE_SET.test(u) || u === '/MD/PRGSTATE.DG'), 'every request the controller saw is a KCL read, an allowed set or PRGSTATE.DG');

    reset();
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: true, signal: 0, comment: '', commentUninit: true, axes: [10, 20, 30, 40, 50, 60].map((v) => ({ value: v, tol: 2.5 })) } });
    check(w.body.ok === true && sets().length === 13 && /\$ENABLED%20%3D%20TRUE$/.test(sets()[12]), 'enabling a made-up position: 12 window fields then $ENABLED last (' + sets().length + ' sets)');
    check(!mock.touched && mock.requests.every((u) => !/DOUT|ATPERCH|HOMEPOS|COMMENT/.test(u)), 'no request names $DOUT_TYPE, $DOUT_INDX, $ATPERCH, $HOMEPOS or $COMMENT');
    check(mock.slots[10].enabled && mock.slots[10].dindx === 0 && mock.slots[10].comment === null && !mock.slots[10].home, 'the slot\'s DO, comment and flags are as they were');
    check(Math.abs(mock.slots[10].pos[2] - 30 * Math.PI / 180) < 1e-6 && Math.abs(mock.slots[10].tol[5] - 2.5 * Math.PI / 180) < 1e-6, 'angles and windows are radians on the controller');
    reset();
    mock.slots[12].enabled = true;
    w = await write({ ip: '127.0.0.1', slot: 12, before: { enabled: true, signal: 205, comment: 'Live one', commentUninit: false, axes: mock.slots[12].pos.slice(0, 6).map((p, i) => ({ value: Math.round(p * 180 / Math.PI * 1000) / 1000, tol: 4 })) }, after: { enabled: false, signal: 205, comment: 'Live one', commentUninit: false, axes: mock.slots[12].pos.slice(0, 6).map((p) => ({ value: Math.round(p * 180 / Math.PI * 1000) / 1000, tol: 4 })) } });
    check(w.body.ok === true && sets().length === 1 && /\$ENABLED%20%3D%20FALSE$/.test(sets()[0]) && !mock.slots[12].enabled, 'switching an enabled position off sends only $ENABLED = FALSE');

    console.log('\n-- KCL: nothing is sent unless every rule holds --');
    reset();
    mock.slots[10].tol[0] = Math.fround(0.5 * Math.PI / 180);          // someone changed the slot since the page read it
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    check(w.status === 409 && w.body.changed === true && sets().length === 0 && w.body.current.axes[0].tol === 0.5, 'a slot that is not the copy the page edited: 409, the current values returned, no set sent');
    reset({ prgstate: 'running' });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    check(w.status === 409 && w.body.running === true && /MAINPROG/.test(w.body.error) && sets().length === 0, 'a program running: refused, naming it, no set sent');
    reset({ prgstate: 'missing' });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    check(w.status === 409 && /cannot be told|could not be read/.test(w.body.error) && sets().length === 0, 'PRGSTATE.DG unreadable: refused (it cannot be told whether a program runs), no set sent');
    reset({ prgstate: 'garbage' });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    check(w.status === 409 && sets().length === 0, 'PRGSTATE.DG that is not a task list: refused, no set sent');
    reset({ locked: true });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    check(w.status === 502 && sets().length === 0 && /nothing was sent/.test(w.body.error), 'KCL does not answer the probe: refused, no set sent');
    reset({ noEcho: true });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    check(w.status === 502 && sets().length === 0, 'a probe reply that does not echo the command: refused, no set sent');
    const snapsBefore = snaps().length;
    const dir = PRE, saved = fs.existsSync(dir) ? null : 'absent';
    for (const [label, body] of [
      ['slot 0', { ip: '127.0.0.1', slot: 0, before: zero, after: withTol(false, 1) }],
      ['slot 65', { ip: '127.0.0.1', slot: 65, before: zero, after: withTol(false, 1) }],
      ['a string slot', { ip: '127.0.0.1', slot: '10', before: zero, after: withTol(false, 1) }],
      ['no change', { ip: '127.0.0.1', slot: 10, before: zero, after: zero }],
      ['a value of 1000 degrees', { ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, signal: 0, comment: '', commentUninit: true, axes: [1000, 0, 0, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) } }],
      ['a negative window', { ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, signal: 0, comment: '', commentUninit: true, axes: [0, 0, 0, 0, 0, 0].map((v, i) => ({ value: 0, tol: i ? 0 : -1 })) } }],
      ['five axes', { ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, signal: 0, comment: '', commentUninit: true, axes: [0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 1 })) } }],
      ['a bad ip', { ip: 'a b', slot: 10, before: zero, after: withTol(false, 1) }]
    ]) {
      reset();
      const x = await write(body);
      check((x.status === 400) && mock.requests.length === 0, label + ': 400 and the controller saw nothing at all');
    }
    check(snaps().length === snapsBefore, 'a refused write leaves no snapshot');
    // keys the page has no business sending are not a way to write anything else
    reset();
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: Object.assign({}, withTol(false, 1), { comment: 'hacked', dout: 5, atperch: true, home: true }), comment: 'hacked', field: 'DOUT_INDX' });
    check(w.status === 200 && sets().length === 1 && /PERCHTOL\[1\]/.test(sets()[0]) && mock.slots[10].comment === null && mock.slots[10].dindx === 0 && !mock.slots[10].atperch && !mock.slots[10].home && !mock.touched,
      'extra keys (comment, dout, atperch, home, field) in the body are ignored: only the window is written');

    console.log('\n-- KCL: sent once, never retried --');
    reset({ dropSet: true });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, signal: 0, comment: '', commentUninit: true, axes: [5, 6, 7, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) } });
    check(sets().length === 1 && w.body.ok === false && w.body.uncertain && /may or may not have landed/.test(w.body.error), 'the connection dies on the first set: it was sent once, flagged as uncertain, the other two never sent');
    check(w.body.sentAny === true && w.body.stored, 'it still reads the slot back and reports what the controller holds');
    reset({ noEchoSet: true });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, signal: 0, comment: '', commentUninit: true, axes: [5, 6, 7, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) } });
    check(sets().length === 1 && w.body.ok === false && /does not echo/.test(w.body.error), 'a set reply that does not echo the command stops the rest');
    reset({ badIs: true });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, signal: 0, comment: '', commentUninit: true, axes: [5, 6, 7, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) } });
    check(sets().length === 1 && w.body.ok === false && w.body.sent[0].landed === false && /not|but says/.test(w.body.error), 'a "Value is" that is not what was sent stops the rest and says so');

    console.log('\n-- KCL: who may write --');
    reset();
    const raw = (headers, body, remote) => new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port: APP2, path: '/api/robot/refpos/write', method: 'POST', headers }, (rs) => {
        let d = ''; rs.on('data', (c) => { d += c; }); rs.on('end', () => resolve({ status: rs.statusCode, body: d }));
      });
      q.on('error', reject); q.end(body);
    });
    const good = JSON.stringify({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    let g = await raw({ 'Content-Type': 'application/json', Origin: 'http://evil.example' }, good);
    check(g.status === 403 && sets().length === 0, 'a page from another origin is refused (403), nothing sent');
    g = await raw({ 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + APP2, 'Sec-Fetch-Site': 'cross-site' }, good);
    check(g.status === 403 && sets().length === 0, 'a cross-site request is refused');
    g = await raw({ 'Content-Type': 'text/plain' }, good);
    check(g.status === 403 && sets().length === 0, 'a body that is not JSON-typed (a cross-site form) is refused');
    g = await raw({ 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + APP2 }, good);
    check(g.status === 200 && sets().length === 1, 'this bridge\'s own page, on loopback, with JSON, is let in');

    console.log('\n-- KCL: tasks that are always running --');
    // the cell's own shell is RUNNING all the time; without a list it blocks every write
    reset({ prgstate: 'bgonly' });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
    check(w.status === 409 && /ATSHELL/.test(w.body.error) && /refposIgnoreTasks/.test(w.body.error) && sets().length === 0, 'no list: a running ATSHELL blocks the write, and the refusal says where to name it');
    // a request cannot supply its own list
    reset({ prgstate: 'running' });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1), ignoreTasks: ['MAINPROG'], ignore: ['MAINPROG'], refposIgnoreTasks: ['MAINPROG'] });
    check(w.status === 409 && sets().length === 0, 'a body carrying its own list of tasks to ignore changes nothing');

    // the person running the bridge names them: by environment ...
    const spawnBridge = (port, env, settings) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-kcl-state-'));
      if (settings) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
      const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), String(port)], {
        stdio: 'ignore', env: Object.assign({}, process.env, { FANUCSTUDIO_HTTP_PORT: String(KCL_PORT), FANUCSTUDIO_STATE: dir }, env || {})
      });
      return { child, dir, port };
    };
    const extra = [spawnBridge(8656, { FANUCSTUDIO_REFPOS_IGNORE_TASKS: 'atshell, bad name!, a;b' }), spawnBridge(8657, {}, { refposIgnoreTasks: ['ATSHELL', 'x y', 5] })];
    await new Promise((r) => setTimeout(r, 800));
    const writeTo = async (port, body) => {
      const r = await fetch('http://127.0.0.1:' + port + '/api/robot/refpos/write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    try {
      for (const [how, port] of [['the environment', 8656], ['settings.json', 8657]]) {
        const rd = await fetch('http://127.0.0.1:' + port + '/api/robot/refpos?ip=127.0.0.1').then((x) => x.json());
        check(JSON.stringify(rd.ignoreTasks) === '["ATSHELL"]', 'named in ' + how + ': the read reports the list for the confirm box, malformed names dropped (' + JSON.stringify(rd.ignoreTasks) + ')');
        reset({ prgstate: 'bgonly' });
        w = await writeTo(port, { ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
        check(w.status === 200 && w.body.ok === true && JSON.stringify(w.body.ignoredTasks) === '["ATSHELL"]' && sets().length === 1, 'named in ' + how + ': ATSHELL running alone no longer blocks, and the result says it was not counted');
        reset({ prgstate: 'mixed' });
        w = await writeTo(port, { ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
        check(w.status === 409 && /MAINPROG/.test(w.body.error) && !/\(ATSHELL/.test(w.body.error) && sets().length === 0, 'named in ' + how + ': a real program running beside it still blocks, naming that program only');
        reset({ prgstate: 'running' });
        w = await writeTo(port, { ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) });
        check(w.status === 409 && sets().length === 0, 'named in ' + how + ': other running programs still block');
      }
    } finally {
      for (const x of extra) { x.child.kill(); try { fs.rmSync(x.dir, { recursive: true, force: true }); } catch (e) { /* temp dir */ } }
    }

    console.log('\n-- KCL: the DO number and the comment --');
    // an untaught slot is Uninitialized with DO 0; a taught one carries its own text
    const U = (o) => Object.assign({ enabled: false, signal: 0, comment: '', commentUninit: true, axes: [0, 0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 0 })) }, o || {});
    const T = (o) => U(Object.assign({ commentUninit: false }, o));
    const win = (vals, tols) => vals.map((v, i) => ({ value: v, tol: tols[i] }));
    // each write starts the controller's request log and set counter afresh, so a check sees only that write
    const W = (slot, before, after) => { mock.requests.length = 0; mock.setCount = 0; return write({ ip: '127.0.0.1', slot, before, after }); };
    const setNames = () => sets().map((u) => decodeURIComponent(u.replace('/KCL/set%20var%20', '')).replace(/^\$REFPOS1\[\d+\]\./, ''));
    const snapOf = (r) => JSON.parse(fs.readFileSync(r.body.snapshot, 'utf8'));

    reset();
    w = await W(10, U(), T({ comment: 'Spray (A)' }));
    check(w.body.ok === true && setNames().join() === "$COMMENT = 'Spray (A)'" && mock.slots[10].comment === 'Spray (A)' && w.body.stored.comment === 'Spray (A)' && w.body.stored.commentUninit === false,
      'a comment is written to a slot that read Uninitialized, and read back (' + setNames().join() + ')');
    check(snapOf(w).before.commentUninit === true && snapOf(w).before.signalType === 2 && /Uninitialized/.test(snapOf(w).raw), 'the saved before-values record that it was Uninitialized, not an empty string');
    check(w.body.landed.length === 1 && w.body.notSent.length === 0 && !w.body.leftDisabled, 'the result says what landed and what did not (1 landed, none unsent)');
    w = await W(10, T({ comment: 'Spray (A)' }), T({ comment: 'Spray (A)', signal: 40 }));
    check(w.body.ok === true && mock.slots[10].dindx === 40 && w.body.stored.signal === 40 && setNames().length === 1, 'a DO number is written to a disabled slot of output type 2 and read back');
    w = await W(10, T({ comment: 'Spray (A)', signal: 40 }), T({ comment: 'Spray (A)', signal: 0 }));
    check(w.body.ok === true && mock.slots[10].dindx === 0, 'and set back to 0');
    w = await W(10, T({ comment: 'Spray (A)' }), T({ comment: 'Spray (A)', enabled: true, axes: win([0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0]) }));
    check(w.body.ok === true && mock.slots[10].enabled === true && mock.slots[10].dindx === 0, 'enabled with DO 0 (a window on J1 first, $ENABLED last)');
    w = await W(10, T({ comment: 'Spray (A)', enabled: true, axes: win([0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0]) }), T({ comment: 'Spray (A)', axes: win([0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0]) }));
    check(w.body.ok === true && mock.slots[10].enabled === false && setNames().join() === '$ENABLED = FALSE' && w.body.stored.comment === 'Spray (A)', 'and switched off again');

    reset();
    w = await W(10, U(), T({ enabled: true, signal: 41, comment: 'Pick', axes: win([5, 6, 0, 0, 0, 0], [2, 2, 0, 0, 0, 0]) }));
    check(setNames().map((x) => x.split(' ')[0]).join() === '$PERCHPOS[1],$PERCHPOS[2],$PERCHTOL[1],$PERCHTOL[2],$DOUT_INDX,$COMMENT,$ENABLED' && mock.slots[10].enabled && mock.slots[10].dindx === 41 && mock.slots[10].comment === 'Pick', 'in exactly that order, and the slot holds all of it');
    check(!mock.touched && mock.requests.every((u) => !/DOUT_TYPE|ATPERCH|HOMEPOS/.test(u)) && mock.slots[10].dtype === 2 && mock.slots[10].atperch === false && mock.slots[10].home === false, 'the output type, At Perch and the home flag were never named');

    console.log('\n-- KCL: what is refused, before anything is sent --');
    const refused = async (label, slot, before, after, status, re, setup) => {
      reset();
      if (setup) setup();
      const x = await W(slot, before, after);
      check(x.status === status && sets().length === 0 && (!re || re.test(x.body.error)), label + ' (' + x.status + ': ' + String(x.body.error).slice(0, 90) + ')');
      return x;
    };
    const live12 = T({ enabled: true, signal: 205, comment: 'Live one', axes: win([10, 20, -30, 0, 40, 0], [4, 4, 4, 4, 4, 4]) });
    await refused('a DO number does not change on a slot that is enabled on the robot', 12, live12, Object.assign({}, live12, { signal: 206 }), 400, /disable it first/);
    await refused('...nor in the same write that switches it off', 12, live12, Object.assign({}, live12, { signal: 206, enabled: false }), 400, /disable it first/);
    let x = await refused('a DO number on a slot whose output type is not a DO', 10, U(), U({ signal: 40 }), 409, /type 3, not a DO/, () => { mock.slots[10].dtype = 3; });
    check(mock.slots[10].dindx === 0, 'and the slot is untouched');
    x = await refused('a DO another reference position uses (slot 12 is on DO[205])', 10, U(), U({ signal: 205 }), 409, /already held by reference position 12 "Live one"/);
    check(x.body.conflict === 12, 'the conflicting position is named in the result');
    await refused('a DO a DISABLED taught position still holds', 10, U(), U({ signal: 34 }), 409, /already held by reference position 2/, () => { mock.slots[2].enabled = false; });
    x = await refused('a DO that only an untaught, disabled slot holds is NOT free (enabling it later would double up)', 10, U(), U({ signal: 77 }), 409, /already held by reference position 20 \(an untaught slot\)/, () => { mock.slots[20].dindx = 77; });
    check(x.body.conflict === 20 && mock.slots[10].dindx === 0, 'the slot is named and nothing was written');
    reset();
    w = await W(10, U(), U({ signal: 78 }));
    check(w.body.ok === true && mock.slots[10].dindx === 78, 'while a DO nothing holds is written');
    // comments: edge spaces and doubled spaces are refused; the robot's own edge spaces do not fool the baseline
    for (const c of ['Home ', ' Home', 'a  b', ' ']) {
      await refused('a comment of ' + JSON.stringify(c) + ' (edge or doubled space)', 10, U(), U({ commentUninit: false, comment: c }), 400, /single spaces|comment/);
    }
    reset(); mock.slots[10].comment = 'Old ';                          // the controller holds a trailing space; the listing reads back trimmed
    w = await W(10, T({ comment: 'Old' }), T({ comment: 'New name' }));
    check(w.body.ok === true && mock.slots[10].comment === 'New name' && w.body.stored.comment === 'New name', 'a robot comment with an edge space is not "changed under this write": Value was is compared trimmed');
    reset();
    w = await W(10, U(), T({ comment: 'Two words' }));
    check(w.body.ok === true && w.body.verified === true && mock.slots[10].comment === 'Two words', 'a single space inside a comment is fine and reads back');
    reset();
    await refused('an enabled position with every window at zero', 10, U(), U({ enabled: true }), 400, /every tolerance is 0/);
    for (const c of ["it's", 'say "hi"', 'x'.repeat(33), 'tab\there', 'a;b', '%27', 'café']) {
      await refused('a comment of ' + JSON.stringify(c).slice(0, 20), 10, U(), U({ commentUninit: false, comment: c }), 400, /at most 32 characters|comment/);
      check(mock.requests.length === 0, '...and the controller saw nothing at all');
    }
    await refused('a comment put back to Uninitialized', 12, live12, Object.assign({}, live12, { commentUninit: true }), 400, /cannot be put back to Uninitialized/);
    for (const d of [-1, 10000, 1.5, '5']) await refused('a DO number of ' + JSON.stringify(d), 10, U(), U({ signal: d }), 400, /DO number/);
    await refused('a body with no DO number or comment', 10, { enabled: false, axes: U().axes }, { enabled: false, axes: U().axes }, 400, /signal/);
    const stale = await refused('a DO change when the robot\'s copy has changed (it is enabled there)', 10, U(), U({ signal: 40 }), 409, /not the copy you were editing/, () => { mock.slots[10].enabled = true; mock.slots[10].tol[0] = Math.fround(0.1); });
    check(stale.body.changed === true, 'the baseline catches it before the DO rules do');

    console.log('\n-- KCL: an enabled position is taken offline for the write --');
    reset();
    w = await W(12, live12, Object.assign({}, live12, { axes: win([30, 20, -30, 0, 40, 0], [4, 4, 4, 4, 4, 4]) }));
    check(w.body.ok === true && setNames().map((x2) => x2.split(' ')[0]).join() === '$ENABLED,$PERCHPOS[1],$ENABLED' && /FALSE$/.test(setNames()[0]) && /TRUE$/.test(setNames()[2]), 'moving J1 of an enabled position: $ENABLED = FALSE, the angle, $ENABLED = TRUE (' + setNames().join(' | ') + ')');
    check(mock.slots[12].enabled === true && Math.abs(mock.slots[12].pos[0] - 30 * Math.PI / 180) < 1e-6 && w.body.landed.length === 3, 'it ends enabled with the new angle, and all three landed');
    reset();
    w = await W(12, live12, Object.assign({}, live12, { comment: 'Renamed' }));
    check(w.body.ok === true && setNames().length === 1 && mock.slots[12].enabled === true, 'a comment alone is written without taking the slot offline');

    reset({ badIsAt: 2 });
    w = await W(12, live12, Object.assign({}, live12, { axes: win([30, 20, -30, 0, 40, 0], [4, 4, 4, 4, 4, 4]) }));
    check(w.body.ok === false && w.body.leftDisabled === true && /left DISABLED/.test(w.body.error) && mock.slots[12].enabled === false, 'the angle does not take: the plan stops and the slot is left DISABLED, in those words (' + String(w.body.error).slice(-90) + ')');
    check(/not known/.test(w.body.error) && !/not driven/.test(w.body.error) && /turns the DO OFF/.test(w.body.error), 'and it says what the DO is doing is NOT KNOWN (whether $ENABLED = FALSE drops it is unverified on hardware), not that it is "not driven"');
    check(w.body.landed.join() === '$REFPOS1[12].$ENABLED' && w.body.notSent.join() === '$REFPOS1[12].$ENABLED' && w.body.sent.length === 2 && sets().length === 2, 'it says exactly what landed (the switch-off), what was sent and did not take (the angle), and what was never sent (the enable)');
    reset({ dropAt: 2 });
    w = await W(12, live12, Object.assign({}, live12, { axes: win([30, 20, -30, 0, 40, 0], [4, 4, 4, 4, 4, 4]) }));
    check(w.body.ok === false && w.body.leftDisabled === true && /\$PERCHPOS\[1\]/.test(w.body.uncertain) && w.body.notSent.length === 1 && sets().length === 2, 'the connection dies on the angle: one send, flagged uncertain, the enable never sent, slot left disabled');
    reset({ dropAt: 1 });
    w = await W(12, live12, Object.assign({}, live12, { axes: win([30, 20, -30, 0, 40, 0], [4, 4, 4, 4, 4, 4]) }));
    check(w.body.ok === false && /\$ENABLED/.test(w.body.uncertain) && !w.body.leftDisabled && sets().length === 1 && w.body.notSent.length === 2, 'the connection dies on the switch-off itself: nothing more is sent, and it is not claimed the slot is disabled');
    reset({ badIsAt: 3 });
    w = await W(12, live12, Object.assign({}, live12, { axes: win([30, 20, -30, 0, 40, 0], [4, 4, 4, 4, 4, 4]) }));
    check(w.body.ok === false && w.body.leftDisabled === true && w.body.landed.length === 2 && mock.slots[12].enabled === false && /left DISABLED/.test(w.body.error), 'the final enable does not take: the slot reads DISABLED back, and the result says it is left DISABLED');

    console.log('\n-- KCL: a mid-plan mismatch, and replies that cannot be trusted --');
    reset({ wasOffset: true });
    w = await W(10, U(), T({ enabled: true, signal: 41, comment: 'Pick', axes: win([5, 6, 0, 0, 0, 0], [2, 2, 0, 0, 0, 0]) }));
    check(w.body.ok === false && w.body.changedUnderUs === '$REFPOS1[10].$PERCHPOS[1]' && /changed under this write/.test(w.body.error) && sets().length === 1 && w.body.notSent.length === 6, 'a "Value was" that is not what was read: the plan stops after that one set (it landed; nothing is undone), six never sent');
    reset({ bareIs: true });
    w = await W(10, U(), T({ comment: 'Pick' }));
    check(w.body.ok === false && /quoted text/.test(w.body.error) && sets().length === 1, 'a STRING reply with the text unquoted is a refusal, not a guess');
    reset({ badIsAt: 2 });
    w = await W(10, U(), T({ signal: 41, comment: 'Pick', axes: win([5, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]) }));
    check(w.body.ok === false && sets().length === 2 && w.body.landed.length === 1 && w.body.notSent.length === 1 && !w.body.leftDisabled && /The rest were not sent/.test(w.body.error), 'a mismatch on the second of three sets stops there: one landed, one took wrongly, one never sent');

    console.log('\n-- KCL: two writes cannot pass the check together, and a write holds off a restart --');
    reset();
    const slow = http.request({ host: '127.0.0.1', port: APP2, path: '/api/robot/refpos/write', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 100000 } });
    slow.on('error', () => { /* closed at the end */ });
    slow.write('{"ip":"127.0.0.1"');                                       // headers and the start of a body: the handler is waiting for the rest
    await new Promise((r) => setTimeout(r, 250));
    w = await W(10, U(), T({ comment: 'x' }));
    check(w.status === 409 && /already running/.test(w.body.error) && sets().length === 0, 'a second write that arrives while the first is still sending its body is refused: the flag is taken before the body is read');
    slow.destroy();
    await new Promise((r) => setTimeout(r, 300));
    w = await W(10, U(), T({ comment: 'x' }));
    check(w.status === 200 && w.body.ok === true, 'and once that connection is gone the next write runs (the flag is released)');

    {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-kcl-data-'));
      const inst = spawnBridge(8658, { FANUCSTUDIO_LAUNCHER: path.join(dataDir, 'launcher.js'), FANUCSTUDIO_DATA: dataDir });
      await new Promise((r) => setTimeout(r, 900));
      try {
        reset({ delaySet: 900 });
        const slowWrite = fetch('http://127.0.0.1:8658/api/robot/refpos/write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ip: '127.0.0.1', slot: 10, before: U(), after: T({ comment: 'x' }) }) }).then((r) => r.json());
        await new Promise((r) => setTimeout(r, 400));
        const rs = await fetch('http://127.0.0.1:8658/api/bridge/restart', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const un = await fetch('http://127.0.0.1:8658/api/bridge/uninstall', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        check(rs.status === 409 && un.status === 409, 'a reference position write counts as a robot write: restart and uninstall answer 409 while it runs (' + rs.status + ', ' + un.status + ')');
        const done = await slowWrite;
        check(done.ok === true, 'and the write itself finishes and answers');
      } finally {
        inst.child.kill();
        try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* temp dir */ }
        try { fs.rmSync(inst.dir, { recursive: true, force: true }); } catch (e) { /* temp dir */ }
      }
    }

    // one write at a time
    reset({ delayShow: 400 });
    const [a, b] = await Promise.all([
      write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) }),
      write({ ip: '127.0.0.1', slot: 10, before: zero, after: withTol(false, 1) })
    ]);
    check([a.status, b.status].sort().join() === '200,409' && sets().length === 1, 'two writes at once: one runs, the other is refused (409), one set total');
  } finally {
    srv2.kill();
    mock.close();
    try { snaps().filter((f) => !snapsAtStart.has(f)).forEach((f) => fs.unlinkSync(path.join(PRE, f))); } catch (e) { /* tidy only */ }
    try { fs.rmSync(state2, { recursive: true, force: true }); } catch (e) { /* temp dir */ }
  }
}

/* ---- a bridge whose own files changed on disk since it started ---- */
async function staleTests() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-stale-app-'));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-stale-state-'));
  const root = path.join(__dirname, '..');
  fs.copyFileSync(path.join(root, 'server.js'), path.join(dir, 'server.js'));
  fs.cpSync(path.join(root, 'lib'), path.join(dir, 'lib'), { recursive: true });
  fs.cpSync(path.join(root, 'js'), path.join(dir, 'js'), { recursive: true });
  const port = 8665;
  const child = spawn(process.execPath, [path.join(dir, 'server.js'), String(port)], { stdio: 'ignore', env: Object.assign({}, process.env, { FANUCSTUDIO_STATE: state }) });
  await new Promise((r) => setTimeout(r, 900));
  const base = 'http://127.0.0.1:' + port;
  const post = async (url, body) => { const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    console.log('\n-- the bridge notices its own files changing on disk --');
    let ping = await fetch(base + '/api/ping').then((r) => r.json());
    check(ping.ok && !ping.stale && ping.staleFiles === undefined, 'untouched: ping says nothing about staleness');
    const w0 = await post('/api/robot/refpos/write', { ip: '127.0.0.1:1', slot: 1, before: {}, after: {} });
    check(!w0.body.stale, 'and a write is not refused for that reason (' + w0.status + ')');
    // an edit with no version bump, as a developer's would be
    const kcl = path.join(dir, 'lib', 'kcl.js');
    fs.appendFileSync(kcl, '\n// changed after the bridge started\n');
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(kcl, future, future);
    ping = await fetch(base + '/api/ping').then((r) => r.json());
    check(ping.stale === true && Array.isArray(ping.staleFiles) && ping.staleFiles.join() === 'lib/kcl.js', 'ping reports stale: true and names the file (' + JSON.stringify(ping.staleFiles) + ')');
    const ver = /FANUC_STUDIO_BUILD\s*=\s*'([^']*)'/.exec(fs.readFileSync(path.join(dir, 'js', 'version.js'), 'utf8'));
    check(ver && ping.build === ver[1] && !JSON.stringify(ping).includes(state), 'the build number alone still agrees (it would have said nothing was wrong), and no absolute path is named');
    for (const [url, body] of [['/api/robot/refpos/write', { ip: '127.0.0.1:1', slot: 1, before: {}, after: {} }], ['/api/robot/upload', { ip: '127.0.0.1:1', name: 'A.LS', content: 'x' }], ['/api/robot/delete', { ip: '127.0.0.1:1', name: 'A' }], ['/api/robot/comment', { ip: '127.0.0.1:1' }], ['/api/robot/regvalue', { ip: '127.0.0.1:1' }]]) {
      const r = await post(url, body);
      check(r.status === 409 && r.body.stale === true && r.body.sentAny === false && /own files changed on disk since it started/.test(r.body.error) && /restart it/.test(r.body.error), url + ' -> 409, nothing sent, "restart it"');
    }
    const rd = await fetch(base + '/api/robot/refpos?ip=127.0.0.1:1');
    check(rd.status !== 409, 'reads are not blocked (' + rd.status + ')');
    fs.unlinkSync(kcl);
    ping = await fetch(base + '/api/ping').then((r) => r.json());
    check(ping.stale === true && ping.staleFiles.includes('lib/kcl.js'), 'a loaded file that has gone is stale too');
  } finally {
    child.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(state, { recursive: true, force: true }); } catch (e) { /* temp dirs */ }
  }
}

/* ---- a library written out as a folder of .LS files ----
 * Its own bridge with a scratch state folder, so <state>\libraries is the
 * test's. `open` is never sent: no Explorer window from a test run. */
async function libraryFolderTests() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-libfolder-state-'));
  const port = 8667, base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), String(port)], { stdio: 'ignore', env: Object.assign({}, process.env, { FANUCSTUDIO_STATE: dir }) });
  await new Promise((r) => setTimeout(r, 900));
  const send = async (body, headers) => {
    const r = await fetch(base + '/api/library/folder', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const root = path.join(dir, 'libraries');
  const tree = () => fs.existsSync(root) ? fs.readdirSync(root, { recursive: true }).map(String).sort() : [];
  try {
    console.log('\n-- library folder: a library as .LS files --');
    const A = '/PROG  A_MAIN\r\n/MN\r\n   1:  CALL _SUB ;\r\n/END\r\n', B = '/PROG  _SUB\n/MN\n/END\n';
    let r = await send({ library: 'R1 (10.5.5.20)', files: [{ name: 'A_MAIN', content: A }, { name: '_SUB', content: B }, { name: '-BCKED8-', content: 'x' }], all: ['A_MAIN', '_SUB', '-BCKED8-'] });
    const lib = path.join(root, 'R1 (10.5.5.20)');
    check(r.status === 200 && r.body.dir === lib && r.body.written === 3 && r.body.extra.length === 0 && r.body.opened === false, 'three programs are written to <state>\\libraries\\<library>, and nothing is opened unless asked');
    check(fs.readFileSync(path.join(lib, 'A_MAIN.LS'), 'utf8') === A && fs.readFileSync(path.join(lib, '_SUB.LS'), 'utf8') === B, 'each file is the listing, byte for byte (line ends kept)');

    r = await send({ library: 'R1 (10.5.5.20)', files: [{ name: 'A_MAIN', content: A + '! edited\n' }], all: ['A_MAIN'] });
    check(r.status === 200 && r.body.written === 1 && r.body.extra.join() === '-BCKED8-.LS,_SUB.LS', 'written again: the copy is replaced, and files no longer in the library are named');
    check(fs.existsSync(path.join(lib, '_SUB.LS')) && /edited/.test(fs.readFileSync(path.join(lib, 'A_MAIN.LS'), 'utf8')), 'named, not deleted');

    r = await send({ library: 'R1 (10.5.5.20)', files: [{ name: 'A_TWO', content: B }] });
    check(r.status === 200 && r.body.extra.length === 0, 'a batch that is not the last (no `all`) reports no leftovers');

    const before = tree();
    r = await send({ library: 'x', files: [{ name: '..\\..\\evil', content: 'x' }, { name: '../evil', content: 'x' }, { name: 'a/b', content: 'x' }, { name: 'CON', content: 'x' }, { name: 'nul.txt', content: 'x' }, { name: '.hidden', content: 'x' }, { name: 'OK_1', content: 7 }, { name: 'GOOD', content: 'x' }] });
    check(r.status === 200 && r.body.written === 1 && r.body.skipped.length === 7, 'a name that is not a plain file name (a path, a device, a dot file) or a body that is not text is skipped and reported');
    check(tree().filter((f) => before.indexOf(f) === -1).join() === ['x', path.join('x', 'GOOD.LS')].join() && !fs.existsSync(path.join(dir, 'evil.LS')) && !fs.existsSync(path.join(root, 'evil.LS')), 'and nothing lands outside that library\'s folder');

    r = await send({ library: '..\\..\\out/of:it, really?', files: [{ name: 'P', content: 'x' }] });
    check(r.status === 200 && path.dirname(r.body.dir) === root && !/[,:?]/.test(path.basename(r.body.dir)), 'a library name with path parts is one folder under libraries (' + path.basename(r.body.dir || '') + ')');
    for (const bad of ['', '..', ' . ', '///', null]) {
      r = await send({ library: bad, files: [{ name: 'P', content: 'x' }] });
      check(r.status === 400, 'library name ' + JSON.stringify(bad) + ' is refused');
    }
    r = await send({ library: 'nul', files: [] });
    check(r.status === 200 && path.basename(r.body.dir) === '_nul', 'a device name gets an underscore');

    r = await send({ library: 'lan', files: [{ name: 'P', content: 'x' }] }, { 'Sec-Fetch-Site': 'cross-site' });
    check(r.status === 403 && !fs.existsSync(path.join(root, 'lan')), 'another site\'s page is refused, and nothing is written');
    r = await send({ library: 'lan', files: [{ name: 'P', content: 'x' }] }, { Origin: 'http://evil.example' });
    check(r.status === 403, 'so is another origin');
    const plain = await fetch(base + '/api/library/folder', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ library: 'lan', files: [] }) });
    check(plain.status === 403 && !fs.existsSync(path.join(root, 'lan')), 'and a body that is not JSON-typed (a cross-site form)');
  } finally {
    child.kill();
  }
}

/* ---- SimBot's page: one file, from where the bridge's owner says, nothing bundled ----
 * A bridge per case so the environment and settings.json can differ. */
async function simbotTests() {
  const http = require('http');
  const mk = (port, env, settings) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-simbot-state-'));
    if (settings) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), String(port)], { stdio: 'ignore', env: Object.assign({}, process.env, { FANUCSTUDIO_STATE: dir }, env || {}) });
    return { child, dir, port, base: 'http://127.0.0.1:' + port };
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-simbot-file-'));
  const page = path.join(tmp, 'SimBot.html'), other = path.join(tmp, 'Other.html'), sub = path.join(tmp, 'sub', 'SimBot.html');
  fs.writeFileSync(page, '<!doctype html><title>SimBot one</title>');
  fs.writeFileSync(other, 'x');
  fs.mkdirSync(path.dirname(sub));
  fs.mkdirSync(path.join(tmp, 'dir', 'SimBot.html'), { recursive: true });       // a directory with the right name
  const viaEnv = mk(8659, { FANUCSTUDIO_SIMBOT: page });
  const bare = mk(8660, { FANUCSTUDIO_SIMBOT: '' });                               // env set but empty: the sibling checkout, which this repo does not have beside it in a test tmp
  const noFile = mk(8661, { FANUCSTUDIO_SIMBOT: path.join(tmp, 'gone', 'SimBot.html') });
  const cfg = mk(8662, {}, { simbot: page });
  const set = mk(8663, { FANUCSTUDIO_SIMBOT: path.join(tmp, 'nothing', 'SimBot.html') });
  await new Promise((r) => setTimeout(r, 900));
  const req = (base, method, url, headers, body) => new Promise((resolve, reject) => {
    const u = new URL(base + url);
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: headers || {} }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: d }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
  const J = { 'Content-Type': 'application/json' };
  const post = (b, path2, headers, bodyObj) => req(b.base, 'POST', '/api/simbot/path', Object.assign({}, J, headers || {}), JSON.stringify(bodyObj));
  try {
    console.log('\n-- SimBot: served from where the owner says --');
    let r = await req(viaEnv.base, 'GET', '/simbot/SimBot.html');
    check(r.status === 200 && /SimBot one/.test(r.text) && /text\/html/.test(r.headers['content-type']) && /no-store/.test(r.headers['cache-control']), 'FANUCSTUDIO_SIMBOT names the file: it is served as HTML, not cached');
    fs.writeFileSync(page, '<!doctype html><title>SimBot two</title>');
    r = await req(viaEnv.base, 'GET', '/simbot/SimBot.html');
    check(/SimBot two/.test(r.text), 'it is read fresh each time: a rebuilt SimBot shows on the next open');
    r = await req(viaEnv.base, 'POST', '/simbot/SimBot.html', J, '{}');
    check(r.status === 405 && /GET/.test(r.headers.allow || ''), 'GET only: a POST is a 405');
    r = await req(viaEnv.base, 'GET', '/simbot/Other.html');
    check(r.status !== 200 || !/SimBot/.test(r.text), 'there is one route and one file: nothing else under /simbot/ is served');
    r = await req(viaEnv.base, 'GET', '/simbot/..%2FOther.html');
    check(!/^x$/.test(r.text), 'a path out of the folder serves nothing');
    const info = JSON.parse((await req(viaEnv.base, 'GET', '/api/simbot')).text);
    check(info.found === true && info.source === 'env' && info.path === path.resolve(page), '/api/simbot says where it looked and that it was found, by env');
    const lan = { 'Sec-Fetch-Site': 'cross-site' };
    const infoLan = JSON.parse((await req(viaEnv.base, 'GET', '/api/simbot', lan)).text);
    check(infoLan.found === true && infoLan.path === undefined && !JSON.stringify(infoLan).includes(tmp), '/api/simbot for a page that is not this PC\'s own: found or not, and no path (it carries the user name)');
    const missLan = await req(noFile.base, 'GET', '/simbot/SimBot.html', lan);
    check(missLan.status === 404 && !missLan.text.includes(tmp) && /not found on the PC running the bridge/.test(missLan.text), 'the 404 for such a page names no path either');
    r = await req(noFile.base, 'GET', '/simbot/SimBot.html');
    const miss = JSON.parse(r.text);
    check(r.status === 404 && miss.error.includes(path.join(tmp, 'gone', 'SimBot.html')), 'a missing file is a 404 that names the path it tried (' + r.status + ')');
    const infoGone = JSON.parse((await req(noFile.base, 'GET', '/api/simbot')).text);
    check(infoGone.found === false && infoGone.path === path.join(tmp, 'gone', 'SimBot.html'), 'and /api/simbot says not found, with that path');
    const infoCfg = JSON.parse((await req(cfg.base, 'GET', '/api/simbot')).text);
    check(infoCfg.found && infoCfg.source === 'settings' && /SimBot two/.test((await req(cfg.base, 'GET', '/simbot/SimBot.html')).text), 'settings.json "simbot" is used when the environment says nothing');
    const infoSib = JSON.parse((await req(bare.base, 'GET', '/api/simbot')).text);
    check(infoSib.source === 'sibling' && /SimBot[\\/]SimBot\.html$/i.test(infoSib.path) && path.dirname(path.dirname(infoSib.path)) === path.dirname(path.join(__dirname, '..')), 'with neither, the sibling checkout beside this folder is the only place tried');

    console.log('\n-- SimBot: saving the path (this PC, same origin, JSON, an existing SimBot.html) --');
    r = await post(set, null, null, { path: page });
    check(r.status === 200 && JSON.parse(r.text).found === false && JSON.parse(r.text).overriddenByEnv === true, 'a good path is saved, and the answer says the environment still wins (it names another file)');
    check(JSON.parse(fs.readFileSync(path.join(set.dir, 'settings.json'), 'utf8')).simbot === path.resolve(page), 'it is in settings.json as the full path');
    const none = mk(8664, {});
    await new Promise((x) => setTimeout(x, 600));
    try {
      const sib = JSON.parse((await req(none.base, 'GET', '/api/simbot')).text);
      r = await post(none, null, null, { path: page });
      const after = JSON.parse(r.text);
      check(r.status === 200 && after.ok && after.found && after.source === 'settings', 'with no environment the saved path is what is served next');
      check(/SimBot two/.test((await req(none.base, 'GET', '/simbot/SimBot.html')).text), 'and the page is there at once');
      const refuse = async (what, bodyObj, headers, st) => {
        const before = fs.readFileSync(path.join(none.dir, 'settings.json'), 'utf8');
        const x = await post(none, null, headers, bodyObj);
        const same = fs.readFileSync(path.join(none.dir, 'settings.json'), 'utf8') === before;
        check(x.status === st && same, what + ' (' + x.status + ', settings unchanged)');
      };
      await refuse('a foreign Origin is refused', { path: page }, { Origin: 'http://evil.example' }, 403);
      await refuse('a cross-site fetch is refused', { path: page }, { Origin: 'http://127.0.0.1:' + none.port, 'Sec-Fetch-Site': 'cross-site' }, 403);
      const form = await req(none.base, 'POST', '/api/simbot/path', { 'Content-Type': 'text/plain' }, JSON.stringify({ path: page }));
      check(form.status === 403, 'a non-JSON content type (a form post) is refused (' + form.status + ')');
      await refuse('a file not named SimBot.html is refused', { path: other }, null, 400);
      await refuse('a path that does not exist is refused', { path: path.join(tmp, 'nowhere', 'SimBot.html') }, null, 400);
      await refuse('a directory named SimBot.html is refused', { path: path.join(tmp, 'dir', 'SimBot.html') }, null, 400);
      await refuse('a relative path is refused', { path: 'SimBot.html' }, null, 400);
      await refuse('a path with a line break is refused', { path: page + '\n' + other }, null, 400);
      await refuse('no path, or one that is not text, is refused', { path: 5 }, null, 400);
      const q = await post(none, null, null, { path: '"' + sub + '"' });
      check(q.status === 400, 'a quoted path to a file that is not there is still refused (' + q.status + ')');
      fs.writeFileSync(sub, 'x');
      const q2 = await post(none, null, null, { path: '"' + sub + '"' });
      check(q2.status === 200 && JSON.parse(q2.text).path === path.resolve(sub), 'a path pasted with quotes (Copy as path) is taken once the file exists');
      void sib;
    } finally {
      none.child.kill();
      try { fs.rmSync(none.dir, { recursive: true, force: true }); } catch (e) { /* temp dir */ }
    }
    console.log('\n-- SimBot: not bundled --');
    const appFiles = fs.readFileSync(path.join(__dirname, '..', 'tools', 'build-release.js'), 'utf8');
    check(!/SimBot\.html/i.test(appFiles) && !fs.existsSync(path.join(__dirname, '..', 'SimBot.html')) && !fs.existsSync(path.join(__dirname, '..', 'js', 'SimBot.html')), 'SimBot.html is in no release whitelist and not in this folder');
    const sync = fs.readFileSync(path.join(__dirname, '..', 'tools', 'sync-simbot.js'), 'utf8');
    check(!/copyFileSync|SimBot\.html/.test(sync), 'tools/sync-simbot.js copies no SimBot.html');
    console.log('\n-- the bridge says which build it is --');
    const ping = JSON.parse((await req(viaEnv.base, 'GET', '/api/ping')).text);
    const ver = /FANUC_STUDIO_BUILD\s*=\s*'([^']*)'/.exec(fs.readFileSync(path.join(__dirname, '..', 'js', 'version.js'), 'utf8'));
    check(ping.ok && ver && ping.build === ver[1], 'ping carries the build it started with, the page\'s own (' + ping.build + ')');
  } finally {
    [viaEnv, bare, noFile, cfg, set].forEach((x) => { x.child.kill(); try { fs.rmSync(x.dir, { recursive: true, force: true }); } catch (e) { /* temp dir */ } });
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* temp dir */ }
  }
}

(async () => {
  const files = {
    'MAIN.LS': '/PROG MAIN\n/MN\n   1:  R[1]=1 ;\n/END\n',
    'PICK.LS': '/PROG PICK\n/MN\n   1:  R[2]=2 ;\n/END\n',
    'NUMREG.VA': "[1] = 0  'count'\n"
  };
  const brokenReads = [];   // names whose RETR fails on the transport, not with 550
  const refusedDeletes = [];  // programs the controller will not delete (selected / running)
  const ftpServer = await startMockFtp(FTP_PORT, files, { retrBroken: brokenReads, deleRefused: refusedDeletes });
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), String(APP_PORT)], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 600));

  try {
    console.log('\n-- robot list via FTP fallback --');
    let r = await fetch(BASE + '/api/robot/list?ip=' + ROBOT).then((x) => x.json());
    check(r.via === 'ftp', 'listing fell back to FTP (HTTP not available on mock)');
    check(r.files.includes('MAIN.LS') && r.files.includes('NUMREG.VA'), 'NLST names returned: ' + r.files.join(', '));

    console.log('\n-- robot file via FTP fallback --');
    r = await fetch(BASE + '/api/robot/file?ip=' + ROBOT + '&name=MAIN.LS').then((x) => x.json());
    check(r.via === 'ftp' && r.content.includes('R[1]=1'), 'RETR MAIN.LS content correct');

    console.log('\n-- safe upload: happy path --');
    const newSrc = '/PROG MAIN\n/MN\n   1:  R[1]=99 ;\n/END\n';
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'MAIN.LS', content: newSrc });
    check(r.ok === true && r.verified === true, 'upload verified ok');
    check(files['MAIN.LS'] === newSrc, 'robot now has the new content');
    check(r.snapshot && fs.existsSync(r.snapshot), 'pre-upload snapshot saved: ' + r.snapshot);
    check(r.snapshot && fs.readFileSync(r.snapshot, 'utf8').includes('R[1]=1'), 'snapshot holds the PREVIOUS version');

    console.log('\n-- safe upload: translation failure deletes program, we auto-restore --');
    files['ERRALL.LS'] = 'ERRALL.LS  Robot Name MOCK\n\n4697" 28-AUG-26 15:34:24 " ASBN-009 on line 3, column 8                     " " WARN   00000000"    "\n4698" 28-AUG-26 15:34:24 " ASBN-002 Error occurred during load              " " WARN   00000000"    "\n';
    const before = files['PICK.LS'];
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'PICK.LS', content: '/PROG PICK\n/MN\n   1:  BADSYNTAX ;\n/END\n' });
    check(r.ok === false, 'upload reported as failed');
    check(r.errlog && /ASBN-009 on line 3/.test(r.errlog), 'failure response carries the controller error log');
    check(/GONE|deleted|rejected/i.test(r.error || ''), 'error explains the program vanished: ' + r.error);
    check(r.restored === true, 'previous version auto-restored on the robot');
    check(files['PICK.LS'] === before, 'robot content is byte-identical to before the failed upload');

    console.log('\n-- safe upload: new program that fails has nothing to restore --');
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'NEWPROG.LS', content: '/PROG NEWPROG\n/MN\n   1:  BADSYNTAX ;\n/END\n' });
    check(r.ok === false && !r.restored && !r.snapshot, 'failure reported, no snapshot (program was new)');
    check(!('NEWPROG.LS' in files), 'nothing left behind on the robot');

    console.log('\n-- safe upload: a current version we cannot read aborts the upload --');
    /* Only a 550 means "not on the robot". Any other RETR failure leaves us
     * unable to snapshot, and sending anyway is how a translation failure
     * wipes a program with nothing to restore. */
    const keepPick = files['PICK.LS'];
    brokenReads.push('PICK.LS');
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'PICK.LS', content: '/PROG PICK\n/MN\n   1:  R[2]=5 ;\n/END\n' });
    brokenReads.length = 0;
    check(r.ok === false && r.aborted === true, 'upload refused when the version on the robot cannot be read');
    check(!r.snapshot, 'no snapshot claimed');
    check(/425|could not read/i.test(r.error || ''), 'error names the failed read: ' + r.error);
    check(files['PICK.LS'] === keepPick, 'robot still holds the previous version, byte-identical');
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'PICK.LS', content: keepPick });
    check(r.ok === true, 'and the same upload goes through once the read works again');

    console.log('\n-- safe upload: a current version that reads back empty aborts too --');
    /* The controller named the file and then handed over nothing: that is no
     * more an answer than a refused read, and no basis for a snapshot. */
    files['EMPTY.LS'] = '';
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'EMPTY.LS', content: '/PROG EMPTY\n/MN\n   1:  R[4]=4 ;\n/END\n' });
    check(r.ok === false && r.aborted === true, 'an empty read is not taken for "the program is not there"');
    check(files['EMPTY.LS'] === '', 'nothing was written over it');
    delete files['EMPTY.LS'];

    console.log('\n-- safe upload: a verify we cannot finish must not restore over a good upload --');
    /* The read-back is the only proof an upload survived translation. When it
     * fails on the transport we do not know, and the old auto-restore turned
     * that into a silent downgrade: snapshot sent back over a version that
     * was fine. */
    const mainNew = '/PROG MAIN\n/MN\n   1:  R[1]=42 ;\n/END\n';
    const mainOld = files['MAIN.LS'];
    brokenReads.push({ name: 'MAIN.LS', after: 1 });   // snapshot read works, read-back does not
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'MAIN.LS', content: mainNew });
    brokenReads.length = 0;
    check(r.ok === false && r.unconfirmed === true, 'reported as unconfirmed rather than failed');
    check(r.restored === false, 'no auto-restore was attempted');
    check(files['MAIN.LS'] === mainNew, 'the version that landed is still on the robot, not the snapshot');
    check(r.snapshot && fs.readFileSync(r.snapshot, 'utf8') === mainOld, 'the previous version is on disk for a hand-restore');
    check(/could not be confirmed/i.test(r.error || ''), 'error says so plainly: ' + r.error);

    console.log('\n-- change detection: the baseline must match the robot copy right before the STOR --');
    r = await fetch(BASE + '/api/robot/program?ip=' + ROBOT + '&name=MAIN.LS').then((x) => x.json());
    check(r.content === files['MAIN.LS'] && !r.absent, 'the baseline read returns the robot copy over FTP');
    r = await fetch(BASE + '/api/robot/program?ip=' + ROBOT + '&name=NOSUCH.LS').then((x) => x.json());
    check(r.absent === true && r.content === undefined, 'a program not on the robot reads as absent, not as an error');
    const baseMain = files['MAIN.LS'];
    const edited = '/PROG MAIN\n/MN\n   1:  R[1]=43 ;\n/END\n';
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'MAIN.LS', content: edited, baseline: { content: baseMain.replace(/\n/g, '\r\n') + '\r\n' } });
    check(r.ok === true && files['MAIN.LS'] === edited, 'a matching baseline (line endings aside) lets the upload through');
    files['MAIN.LS'] = '/PROG MAIN\n/MN\n   1:  R[1]=43 ;\n   2:  R[5]=1 ;\n/END\n';   // a pendant edit while the next draft is open
    const draft = '/PROG MAIN\n/MN\n   1:  R[1]=44 ;\n/END\n';
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'MAIN.LS', content: draft, baseline: { content: edited } });
    check(r.ok === false && r.changed === true && r.aborted === true, 'a changed robot copy stops the upload: ' + r.error);
    check(files['MAIN.LS'].includes('R[5]=1'), 'nothing was stored over the pendant edit');
    check(r.current === files['MAIN.LS'], 'the reply carries the robot copy for the diff');
    check(r.snapshot === null, 'no snapshot is written for an upload that did not happen');
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'MAIN.LS', content: draft, baseline: { content: files['MAIN.LS'] } });
    check(r.ok === true && files['MAIN.LS'] === draft, 'send anyway, with the current copy as the baseline, goes through');
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'MAIN.LS', content: edited, baseline: { absent: true } });
    check(r.ok === false && r.changed === true && /appeared/.test(r.error), 'a program that appeared since editing began is a change');
    check(files['MAIN.LS'] === draft, 'and the robot copy was left alone');
    const fresh = '/PROG NOSUCH\n/MN\n   1:  R[1]=1 ;\n/END\n';
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'NOSUCH.LS', content: fresh, baseline: { content: 'x' } });
    check(r.ok === false && r.changed === true && r.current === null && /no longer/.test(r.error), 'a program deleted since editing began is a change');
    check(!('NOSUCH.LS' in files), 'and it was not created');
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'NOSUCH.LS', content: fresh, baseline: { absent: true } });
    check(r.ok === true && files['NOSUCH.LS'] === fresh, 'absent baseline and still absent: a new program sends');
    delete files['NOSUCH.LS'];
    const malformed = await fetch(BASE + '/api/robot/upload', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: ROBOT, name: 'MAIN.LS', content: edited, baseline: 'yes' })
    });
    check(malformed.status === 400 && files['MAIN.LS'] === draft, 'a malformed baseline is refused before touching the robot');
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'MAIN.LS', content: edited });
    check(r.ok === true && files['MAIN.LS'] === edited, 'no baseline, no check — sends from outside the editor behave as before');

    console.log('\n-- change detection: a register/I-O rename is not a program change --');
    /* Renaming R[1] rewrites that line in every program that touches it, with
     * no instruction changed. Left as a change it stopped the next send of
     * each of them, showing a diff of nothing but the new name. */
    files['NAMED.LS'] = '/PROG NAMED\n/MN\n   1:  R[1:part count]=0 ;\n   2:  IF DI[3:ON :Run Task],JMP LBL[1:go] ;\n/END\n';
    const wasNamed = files['NAMED.LS'];
    // the rename lands on the robot while the draft is open
    files['NAMED.LS'] = '/PROG NAMED\n/MN\n   1:  R[1:Parts Made]=0 ;\n   2:  IF DI[3:OFF:Cycle Start],JMP LBL[1:go] ;\n/END\n';
    const namedDraft = '/PROG NAMED\n/MN\n   1:  R[1:part count]=1 ;\n   2:  IF DI[3:ON :Run Task],JMP LBL[1:go] ;\n/END\n';
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'NAMED.LS', content: namedDraft, baseline: { content: wasNamed } });
    check(r.ok === true && !r.changed, 'a rename alone does not stop the upload: ' + (r.error || 'sent'));
    check(files['NAMED.LS'] === namedDraft, 'the draft landed on the robot');
    // a real edit under the same rename still stops it
    files['NAMED.LS'] = '/PROG NAMED\n/MN\n   1:  R[1:Parts Made]=9 ;\n   2:  IF DI[3:OFF:Cycle Start],JMP LBL[1:go] ;\n/END\n';
    const heldNamed = files['NAMED.LS'];
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'NAMED.LS', content: namedDraft, baseline: { content: namedDraft } });
    check(r.ok === false && r.changed === true, 'a real edit under a rename is still caught: ' + r.error);
    check(files['NAMED.LS'] === heldNamed, 'and nothing was stored over it');
    // an LBL comment lives in the program, so editing one IS a change
    files['NAMED.LS'] = namedDraft.replace('LBL[1:go]', 'LBL[1:retry]');
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'NAMED.LS', content: namedDraft, baseline: { content: namedDraft } });
    check(r.ok === false && r.changed === true, 'an edited LBL comment is a change, not a rename');
    delete files['NAMED.LS'];

    console.log('\n-- change detection: the controller re-stamping is not a change --');
    /* A failed upload auto-restores the byte-identical snapshot, and the
     * controller stamps CREATE/MODIFIED on the way in. That made the RETRY
     * read as "changed on the robot" over a diff of nothing but two clocks —
     * at exactly the moment the retry has to work. */
    const stamped = (t, line) => '/PROG STAMPED\n/ATTR\nCOMMENT\t\t= "";\nPROG_SIZE\t= 2673;\n' +
      'CREATE\t\t= DATE 26-11-20  TIME ' + t + ';\nMODIFIED\t= DATE 26-11-20  TIME ' + t + ';\n' +
      '/MN\n   1:  R[1:Count]=' + line + ' ;\n/END\n';
    const beganAt = stamped('01:13:10', 0);
    files['STAMPED.LS'] = stamped('01:13:42', 0);       // the restore, same bytes, new clock
    const retry = stamped('01:13:10', 5);
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'STAMPED.LS', content: retry, baseline: { content: beganAt } });
    check(r.ok === true && !r.changed, 'the retry after a failed send goes through: ' + (r.error || 'sent'));
    check(files['STAMPED.LS'] === retry, 'and the retried draft landed');
    // a real edit while the clock moved is still caught
    files['STAMPED.LS'] = stamped('01:14:00', 9);
    const heldStamp = files['STAMPED.LS'];
    r = await post('/api/robot/upload', { ip: ROBOT, name: 'STAMPED.LS', content: retry, baseline: { content: beganAt } });
    check(r.ok === false && r.changed === true, 'a real edit under a re-stamp is still caught: ' + r.error);
    check(files['STAMPED.LS'] === heldStamp, 'and nothing was stored over it');
    delete files['STAMPED.LS'];

    console.log('\n-- delete on robot: snapshot, DELE, verified gone --');
    const tempSrc = '/PROG TEMP\n/MN\n   1:  R[9]=9 ;\n/END\n';
    files['TEMP.LS'] = tempSrc;
    r = await post('/api/robot/delete', { ip: ROBOT, name: 'TEMP' });
    check(r.ok === true && r.verified === true, 'delete verified: ' + JSON.stringify(r));
    check(!('TEMP.LS' in files), 'program is gone from the robot');
    check(r.snapshot && fs.readFileSync(r.snapshot, 'utf8') === tempSrc, 'pre-delete snapshot holds the exact listing');
    check(/pre-delete/.test(r.snapshot || ''), 'snapshot lives in backups/pre-delete');

    console.log('\n-- delete on robot: refusals leave the program alone --');
    r = await post('/api/robot/delete', { ip: ROBOT, name: 'TEMP' });
    check(r.ok === false && r.notFound === true, 'deleting a program not on the robot says so');
    refusedDeletes.push('PICK');
    const pickNow = files['PICK.LS'];
    r = await post('/api/robot/delete', { ip: ROBOT, name: 'PICK.LS' });
    check(r.ok === false && r.refused === true && /in use/i.test(r.error), 'controller refusal reported: ' + r.error);
    check(files['PICK.LS'] === pickNow, 'refused delete leaves the program on the robot');
    refusedDeletes.length = 0;
    brokenReads.push('PICK.LS');
    r = await post('/api/robot/delete', { ip: ROBOT, name: 'PICK' });
    brokenReads.length = 0;
    check(r.ok === false && r.aborted === true && !r.snapshot, 'delete aborted when the program cannot be snapshotted');
    check(files['PICK.LS'] === pickNow, 'and the program is still there');
    const bad = await fetch(BASE + '/api/robot/delete', { method: 'POST', body: JSON.stringify({ ip: ROBOT, name: '../X' }) });
    check(bad.status === 400, 'a name that is not a program name is refused');

    console.log('\n-- backup with date + incremental suffix --');
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'fanuc-bk-'));
    const b1 = await post('/api/robot/backup', { ip: ROBOT, dest });
    check(b1.ok && b1.files === Object.keys(files).length, 'backup pulled all ' + b1.files + ' files');
    const today = new Date().toISOString().slice(0, 10);
    check(path.basename(b1.folder) === ROBOT.replace(/[:.]/g, '-') + '_' + today + '_01', 'folder named <ip>_<date>_01: ' + path.basename(b1.folder));
    check(fs.readFileSync(path.join(b1.folder, 'MAIN.LS'), 'utf8') === files['MAIN.LS'], 'backup file content matches robot');
    const b2 = await post('/api/robot/backup', { ip: ROBOT, dest });
    check(path.basename(b2.folder).endsWith('_02'), 'second backup today increments to _02: ' + path.basename(b2.folder));

    /* The name prefix is a saved per-robot choice, so this needs a robots.json
     * of its own — a test must never write the developer's. Same mock robot,
     * its own bridge and its own state folder. */
    console.log('\n-- backup folder names: the robot-name prefix can be switched off --');
    const pfState = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-prefix-state-'));
    const pfPort = 8666;
    const pfSrv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), String(pfPort)], {
      stdio: 'ignore', env: Object.assign({}, process.env, { FANUCSTUDIO_STATE: pfState })
    });
    await new Promise((res2) => setTimeout(res2, 700));
    const pfBase = 'http://127.0.0.1:' + pfPort;
    const pfPost = async (route, body) => (await fetch(pfBase + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })).json();
    try {
      const pfDest = fs.mkdtempSync(path.join(os.tmpdir(), 'fanuc-bk-pfx-'));
      let p1 = await pfPost('/api/robot/backup', { ip: ROBOT, dest: pfDest });
      check(path.basename(p1.folder) === ROBOT.replace(/[:.]/g, '-') + '_' + today + '_01',
        'a robot nobody has configured is prefixed as before: ' + path.basename(p1.folder));
      let saved = await pfPost('/api/robots/prefix', { ip: ROBOT, prefix: false });
      check((saved.robots || []).some((r) => r.ip === ROBOT && r.namePrefix === false), 'the choice is saved against the robot');
      /* The _NN counter belongs to the folder name it is counting, so the
       * unprefixed folders start their own run. Two shapes in one folder is
       * the price of changing your mind; neither ever overwrites the other. */
      p1 = await pfPost('/api/robot/backup', { ip: ROBOT, dest: pfDest });
      check(path.basename(p1.folder) === today + '_01',
        'prefix off: the folder is the date alone: ' + path.basename(p1.folder));
      check(fs.existsSync(path.join(p1.folder, 'MAIN.LS')), 'and the files are in it');
      /* A reconnect rewrites the entry: the naming choice must survive it. */
      await pfPost('/api/robots/remember', { ip: ROBOT, name: 'CELL4' });
      p1 = await pfPost('/api/robot/backup', { ip: ROBOT, dest: pfDest });
      check(path.basename(p1.folder) === today + '_02', 'remembering the robot again does not turn the prefix back on');
      saved = await pfPost('/api/robots/prefix', { ip: ROBOT, prefix: true });
      check((saved.robots || []).every((r) => r.namePrefix === undefined), 'switching it back on leaves nothing behind in robots.json');
      p1 = await pfPost('/api/robot/backup', { ip: ROBOT, dest: pfDest });
      check(path.basename(p1.folder) === ROBOT.replace(/[:.]/g, '-') + '_' + today + '_02',
        'and the name is back in front, where its own count left off: ' + path.basename(p1.folder));
      const refused = await fetch(pfBase + '/api/robots/prefix', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ip: 'not an ip', prefix: false })
      });
      check(refused.status === 400, 'a call without a real address is refused');

      /* A robot that moved: same entry, new address, nothing else lost. */
      const ra = await pfPost('/api/robots/folder', { ip: ROBOT, folder: pfDest });
      check((ra.robots || []).some((r) => r.ip === ROBOT && r.folder), 'setup: the robot has a folder');
      await pfPost('/api/robots/prefix', { ip: ROBOT, prefix: false });
      const moved = await pfPost('/api/robots/readdress', { from: ROBOT, to: '10.254.104.102' });
      const mrow = (moved.robots || []).filter((r) => r.ip === '10.254.104.102')[0];
      check(moved.ip === '10.254.104.102' && mrow && mrow.name === 'CELL4' && mrow.folder === path.resolve(pfDest) && mrow.namePrefix === false,
        're-addressing keeps the name, folder and prefix choice');
      check(!(moved.robots || []).some((r) => r.ip === ROBOT), 'and the old address is gone, not duplicated');
      await pfPost('/api/robots/remember', { ip: ROBOT, name: 'OTHER' });
      const clash = await fetch(pfBase + '/api/robots/readdress', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: ROBOT, to: '10.254.104.102' })
      });
      check(clash.status === 409, 'moving onto an address that is already saved is refused');
      const nope = await fetch(pfBase + '/api/robots/readdress', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: '10.9.9.9', to: '10.9.9.10' })
      });
      check(nope.status === 404, 'and so is moving a robot that is not saved');

      /* The user's order: dragged, kept across reconnects, never lossy. */
      for (const n of [1, 2, 3]) await pfPost('/api/robots/remember', { ip: '10.7.7.' + n, name: 'R' + n });
      let ord = await pfPost('/api/robots/remember', { ip: '10.7.7.9', name: 'NEW' });
      check(ord.robots[ord.robots.length - 1].ip === '10.7.7.9', 'a new robot goes on the end of the list');
      const ips = ord.robots.map((r) => r.ip);
      const want = ['10.7.7.3'].concat(ips.filter((x) => x !== '10.7.7.3'));
      ord = await pfPost('/api/robots/order', { ips: want });
      check(JSON.stringify(ord.robots.map((r) => r.ip)) === JSON.stringify(want), 'the order is saved as given');
      ord = await pfPost('/api/robots/remember', { ip: '10.7.7.2', name: 'R2' });
      check(JSON.stringify(ord.robots.map((r) => r.ip)) === JSON.stringify(want), 'connecting to a robot does not move it');
      ord = await pfPost('/api/robots/order', { ips: ['10.7.7.1', '10.7.7.1', '9.9.9.9'] });
      check(ord.robots.length === want.length && ord.robots[0].ip === '10.7.7.1' && new Set(ord.robots.map((r) => r.ip)).size === want.length,
        'an order that repeats, or names a stranger, adds and drops nothing');
      const badOrd = await fetch(pfBase + '/api/robots/order', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ips: 'x' })
      });
      check(badOrd.status === 400, 'an order that is not a list is refused');
    } finally {
      pfSrv.kill();
      try { fs.rmSync(pfState, { recursive: true, force: true }); } catch (e) { /* temp dir */ }
    }

    console.log('\n-- device-root controller (real FANUC layout: fr:/mc:/md:...) --');
    const drFiles = { 'MAIN.LS': '/PROG MAIN\n/MN\n   1:  R[1]=7 ;\n/END\n', 'NUMREG.VA': "[1] = 7  'x'\n" };
    const drServer = await startMockFtp(FTP_PORT + 1, drFiles, { deviceRoot: true });
    const DR = '127.0.0.1:' + (FTP_PORT + 1);
    let dr = await fetch(BASE + '/api/robot/list?ip=' + DR).then((x) => x.json());
    check(dr.via === 'ftp' && dr.files.includes('MAIN.LS'), 'listing enters md: automatically: ' + dr.files.join(', '));
    check(!dr.files.some((f) => /^(FR|MC|RD|UD1|UT1):/.test(f)), 'device names not mistaken for files');
    dr = await fetch(BASE + '/api/robot/file?ip=' + DR + '&name=MAIN.LS').then((x) => x.json());
    check(dr.content && dr.content.includes('R[1]=7'), 'RETR works behind md:');
    dr = await post('/api/robot/upload', { ip: DR, name: 'MAIN.LS', content: '/PROG MAIN\n/MN\n   1:  R[1]=8 ;\n/END\n' });
    check(dr.ok === true && drFiles['MAIN.LS'].includes('R[1]=8'), 'safe upload works behind md:');
    drServer.close();

    console.log('\n-- pooled FTP recovers from a dropped connection --');
    r = await fetch(BASE + '/api/robot/file?ip=' + ROBOT + '&name=MAIN.LS').then((x) => x.json());
    check(r.content && r.content.length > 0, 'read works (connection now pooled)');
    ftpServer.destroyConnections(); // robot drops the idle control connection
    await new Promise((res2) => setTimeout(res2, 150));
    r = await fetch(BASE + '/api/robot/file?ip=' + ROBOT + '&name=MAIN.LS').then((x) => x.json());
    check(r.content && r.content.length > 0, 'next read reconnects and succeeds (stale retry)');

    console.log('\n-- quick backup (.LS + .VA only) --');
    files['SYSMAST.SV'] = 'binary-ish system file';
    files['MAIN.TP'] = 'binary tp';
    const b3 = await post('/api/robot/backup', { ip: ROBOT, dest, mode: 'quick' });
    check(b3.ok && b3.mode === 'quick', 'quick backup ran');
    check(path.basename(b3.folder).endsWith('_03_quick'), 'quick folder continues the counter with _quick suffix: ' + path.basename(b3.folder));
    const got = fs.readdirSync(b3.folder).sort();
    check(got.every((f) => /\.(LS|VA)$/i.test(f)) && got.includes('MAIN.LS') && got.includes('NUMREG.VA'),
      'quick backup contains only .LS/.VA: ' + got.join(', '));
    check(!got.includes('SYSMAST.SV') && !got.includes('MAIN.TP'), '.SV/.TP files skipped');

    console.log('\n-- FTP client: a dead or fast connection must not wedge a request --');
    const { Ftp } = require('../lib/ftp.js');

    /* Two bugs used to combine to hang /api/robot/list forever, past every
     * timeout in the stack:
     *
     *  1. A data command draws two replies (150 then 226). On a fast link the
     *     server sends both in one segment, so the 226 was parsed while only
     *     the 150 had a waiter queued -- and an unmatched reply was dropped.
     *     The next _expect() then waited for a reply that no longer existed.
     *  2. quit() issued QUIT on an already-dead socket, queueing a waiter that
     *     could never settle: no data would arrive and close/error/timeout had
     *     already fired. withFtp() awaits quit() in a finally, so the whole
     *     HTTP request hung with it.
     */
    const bounded = (p, ms, label) => Promise.race([
      Promise.resolve(p).then((v) => ({ ok: true, v })),
      new Promise((r) => setTimeout(() => r({ ok: false, v: label + ' did not settle within ' + ms + 'ms' }), ms))
    ]);

    // (1) a listing over one connection: both replies must be accounted for
    const f1 = await Ftp.connect('127.0.0.1', FTP_PORT, undefined, undefined, 3000);
    const t1 = Date.now();
    const listed = await bounded(f1.nlst(), 4000, 'nlst');
    check(listed.ok, 'nlst settles rather than waiting on a reply that was dropped (' +
      (listed.ok ? (Date.now() - t1) + 'ms' : listed.v) + ')');
    check(listed.ok && listed.v.includes('MAIN.LS'), 'nlst returned the file list');
    // and again on the same connection, to prove no reply was left buffered
    const listed2 = await bounded(f1.nlst(), 4000, 'second nlst');
    check(listed2.ok && listed2.v.includes('MAIN.LS'),
      'a second nlst on the same connection still works (no stale reply left behind)');
    const q1 = await bounded(f1.quit(), 3000, 'quit');
    check(q1.ok, 'quit on a live connection settles');

    // (2) quit() after the control connection has died must return at once
    const f2 = await Ftp.connect('127.0.0.1', FTP_PORT, undefined, undefined, 3000);
    f2.socket.destroy();                      // kill it under the client
    await new Promise((r) => setTimeout(r, 150));
    const t2 = Date.now();
    const q2 = await bounded(f2.quit(), 3000, 'quit after death');
    check(q2.ok, 'quit on a dead connection returns instead of hanging (' +
      (q2.ok ? (Date.now() - t2) + 'ms' : q2.v) + ')');
    const cmdAfter = await bounded(
      f2.nlst().then(() => 'resolved').catch((e) => 'rejected: ' + e.message), 3000, 'nlst after death');
    check(cmdAfter.ok && /^rejected/.test(cmdAfter.v),
      'a command on a dead connection rejects rather than queueing forever (' + cmdAfter.v + ')');

    // (3) the endpoint itself answers rather than hanging when nothing serves it
    const t3 = Date.now();
    const dead = await fetch(BASE + '/api/robot/list?ip=127.0.0.1:1').then((r) => r.status);
    check(dead === 502, 'an unreachable controller returns 502, not a hang (status ' + dead + ')');
    check(Date.now() - t3 < 30000, 'and it answers well inside 30s (' + (Date.now() - t3) + 'ms)');

    // R[n] value writes: a bad value is refused by the bridge, never sent
    // (the ComSet write itself is HTTP on port 80 — not fakeable here; its
    // URL is pinned in run-tests.js)
    for (const v of ['1e3', '', '12abc']) {
      const rv = await fetch(BASE + '/api/robot/regvalue', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: '127.0.0.1', index: 1, value: v })
      });
      check(rv.status === 400, 'regvalue refuses ' + JSON.stringify(v) + ' before touching the robot (status ' + rv.status + ')');
    }
    await kclTests();
    await simbotTests();
    await libraryFolderTests();
    await staleTests();
  } catch (e) {
    failures++;
    console.error('FAIL  unexpected error: ' + (e.stack || e.message));
  } finally {
    srv.kill();
    ftpServer.close();
  }

  console.log('');
  if (failures) { console.error(failures + ' server test(s) failed'); process.exit(1); }
  console.log('All server tests passed.');
  process.exit(0); // mock FTP data listeners would otherwise hold the loop open
})();

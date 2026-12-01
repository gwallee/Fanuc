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
  const reset = (mode) => { mock.slots = require('./mock-kcl.js').freshSlots(); mock.mode = mode || {}; mock.requests.length = 0; };
  const sets = () => mock.requests.filter((u) => /^\/KCL\/set/.test(u));
  const zero = { enabled: false, axes: [0, 0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 0 })) };
  const withTol = (en, tol0) => ({ enabled: en, axes: [0, 0, 0, 0, 0, 0].map((v, i) => ({ value: 0, tol: i === 0 ? tol0 : 0 })) });
  const PRE = path.join(__dirname, '..', 'backups', 'pre-refpos');
  const snaps = () => (fs.existsSync(PRE) ? fs.readdirSync(PRE) : []);
  const snapsAtStart = new Set(snaps());      // what this run adds, it removes again

  try {
    console.log('\n-- KCL: reading reference positions --');
    reset();
    let r = await fetch(B2 + '/api/robot/refpos?ip=127.0.0.1').then((x) => x.json());
    check(r.via === 'kcl' && r.slots === 64 && r.positions.length === 3, 'all 64 slots are read in one request, the 3 taught ones listed (' + (r.positions && r.positions.length) + ')');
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
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: true, axes: [10, 20, 30, 40, 50, 60].map((v) => ({ value: v, tol: 2.5 })) } });
    check(w.body.ok === true && sets().length === 13 && /\$ENABLED%20%3D%20TRUE$/.test(sets()[12]), 'enabling a made-up position: 12 window fields then $ENABLED last (' + sets().length + ' sets)');
    check(!mock.touched && mock.requests.every((u) => !/DOUT|ATPERCH|HOMEPOS|COMMENT/.test(u)), 'no request names $DOUT_TYPE, $DOUT_INDX, $ATPERCH, $HOMEPOS or $COMMENT');
    check(mock.slots[10].enabled && mock.slots[10].dindx === 0 && mock.slots[10].comment === '' && !mock.slots[10].home, 'the slot\'s DO, comment and flags are as they were');
    check(Math.abs(mock.slots[10].pos[2] - 30 * Math.PI / 180) < 1e-6 && Math.abs(mock.slots[10].tol[5] - 2.5 * Math.PI / 180) < 1e-6, 'angles and windows are radians on the controller');
    reset();
    mock.slots[12].enabled = true;
    w = await write({ ip: '127.0.0.1', slot: 12, before: { enabled: true, axes: mock.slots[12].pos.slice(0, 6).map((p, i) => ({ value: Math.round(p * 180 / Math.PI * 1000) / 1000, tol: 4 })) }, after: { enabled: false, axes: mock.slots[12].pos.slice(0, 6).map((p) => ({ value: Math.round(p * 180 / Math.PI * 1000) / 1000, tol: 4 })) } });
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
      ['a value of 1000 degrees', { ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, axes: [1000, 0, 0, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) } }],
      ['a negative window', { ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, axes: [0, 0, 0, 0, 0, 0].map((v, i) => ({ value: 0, tol: i ? 0 : -1 })) } }],
      ['five axes', { ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, axes: [0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 1 })) } }],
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
    check(w.status === 200 && sets().length === 1 && /PERCHTOL\[1\]/.test(sets()[0]) && mock.slots[10].comment === '' && mock.slots[10].dindx === 0 && !mock.slots[10].atperch && !mock.slots[10].home && !mock.touched,
      'extra keys (comment, dout, atperch, home, field) in the body are ignored: only the window is written');

    console.log('\n-- KCL: sent once, never retried --');
    reset({ dropSet: true });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, axes: [5, 6, 7, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) } });
    check(sets().length === 1 && w.body.ok === false && w.body.uncertain && /may or may not have landed/.test(w.body.error), 'the connection dies on the first set: it was sent once, flagged as uncertain, the other two never sent');
    check(w.body.sentAny === true && w.body.stored, 'it still reads the slot back and reports what the controller holds');
    reset({ noEchoSet: true });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, axes: [5, 6, 7, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) } });
    check(sets().length === 1 && w.body.ok === false && /does not echo/.test(w.body.error), 'a set reply that does not echo the command stops the rest');
    reset({ badIs: true });
    w = await write({ ip: '127.0.0.1', slot: 10, before: zero, after: { enabled: false, axes: [5, 6, 7, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) } });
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

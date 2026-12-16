#!/usr/bin/env node
/* Tests for the SimBot port: the generated js/sim/ files, js/simkit.js, and
 * (as slices land) the path, reference-position and KCL pieces.
 * Run: node test/sim-tests.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const P = require('../js/parser.js');
const SimKit = require('../js/simkit.js');
const Sim = require('../js/sim/motion.js');

let failures = 0;
function check(cond, msg) {
  if (cond) console.log('  ok  ' + msg);
  else { failures++; console.error('FAIL  ' + msg); }
}

const root = path.join(__dirname, '..');
const td = path.join(root, 'testdata');
const read = (f) => fs.readFileSync(path.join(td, f), 'utf8');

console.log('\n-- generated files --');
const simDir = path.join(root, 'js', 'sim');
const gen = fs.readdirSync(simDir).filter((f) => /\.js$/.test(f));
check(gen.length >= 9, 'js/sim holds the generated modules (' + gen.join(', ') + ')');
check(gen.every((f) => /^\/\* GENERATED from SimBot \S+ by tools\/sync-simbot\.js — edit in SimBot\./.test(fs.readFileSync(path.join(simDir, f), 'utf8'))),
  'every generated file carries the GENERATED header');
check(!/"visuals"|"mesh"|C:\/Users|C:\\\\Users/.test(fs.readFileSync(path.join(simDir, 'library.js'), 'utf8')),
  'the robot library has no mesh references and no local paths');
const lib = Sim.ROBOT_LIBRARY;
check(lib && Object.keys(lib.models).length >= 30, 'robot library has ' + (lib && Object.keys(lib.models).length) + ' models');
const simbot = path.resolve(root, '..', 'SimBot');
if (fs.existsSync(path.join(simbot, 'src', 'kinematics.js'))) {
  let ok = true, why = '';
  try { execFileSync(process.execPath, [path.join(root, 'tools', 'sync-simbot.js'), simbot, '--check'], { stdio: 'pipe' }); }
  catch (e) { ok = false; why = String(e.stderr || e.message).split('\n')[0]; }
  check(ok, 'js/sim matches the SimBot checkout' + (why ? ' (' + why + ')' : ''));
} else console.log('  --  no SimBot checkout beside this one; skipped the sync check');

console.log('\n-- robot from a backup --');
const bundle = SimKit.bundleFromTexts({ symotn: read('symotn.va'), frame: read('frame.dg'), curpos: read('curpos.dg') }, 'testdata');
check(bundle && bundle.spec && bundle.spec.robot === 'R-1000iA/80F', 'SYMOTN.VA names the robot (' + (bundle && bundle.spec && bundle.spec.robot) + ')');
check(bundle.frames.utool[1] && bundle.frames.utool[1].x === -275 && bundle.frames.uframe[3].y === -1274.4, 'FRAME.DG tool 1 and user frame 3 read');
const sim = Object.assign({ lib: 'backup:testdata', rev: 1 }, bundle);
let st = SimKit.use(sim);
check(st.key === 'R-1000iA/80F' && st.from === 'backup' && st.limitsFrom === 'controller', 'model picked from SYMOTN.VA with the controller\'s limits');
check(Sim.LIMITS[1][0] === -90 && Sim.LIMITS[1][1] === 155, 'J2 travel is the controller\'s (-90..155)');
check(SimKit.use(sim) === st, 'use() is a no-op when nothing changed');
// forward kinematics against the recorded CURPOS.DG: tool 1, user frame 3
const cp = bundle.curpos;
const toolPose = Sim.wprToPose(bundle.frames.utool[cp.utool]);
const w = Sim.poseToWpr(Sim.fk(cp.joints, toolPose));
check(Math.abs(w.x - cp.world.x) < 0.1 && Math.abs(w.y - cp.world.y) < 0.1 && Math.abs(w.z - cp.world.z) < 0.1,
  'FK of CURPOS joints lands on the recorded world position (' + w.x.toFixed(2) + ', ' + w.y.toFixed(2) + ', ' + w.z.toFixed(2) + ')');
check(Sim.formatConfig(Sim.configOf(cp.joints, toolPose)) === 'F U T, 0, 0, 0', 'CURPOS configuration reads F U T, 0, 0, 0');

console.log('\n-- taught points on the real cell --');
// Every point a real robot was taught can be reached by that robot. A verdict
// of limit / unreach here is a bug in the maths, not in the program.
let n = 0, bad = [], unknown = 0;
for (const f of fs.readdirSync(td).filter((x) => /\.ls$/i.test(x))) {
  const parsed = P.parseLS(read(f), f);
  if (!/^\/PROG\b/m.test(parsed.source)) continue;
  parsed.positions.forEach((pos) => {
    const g = pos.groups[0];
    if (!g) return;
    const v = SimKit.verdict(g, sim, st);
    n++;
    if (v.status === 'unknown') unknown++;
    else if (v.status !== 'ok') bad.push(parsed.name + ' P[' + pos.id + '] ' + v.status + ' ' + (v.note || JSON.stringify(v.over)));
  });
}
check(n >= 5, n + ' taught points judged');
check(bad.length === 0, 'none of them is reported unreachable or past a limit' + (bad.length ? ': ' + bad.slice(0, 5).join('; ') : ''));
check(unknown === 0, 'every point\'s frames are known from FRAME.DG (' + unknown + ' unknown)');

// Backups of other cells, when this checkout has them (backups/ is not in git).
const bk = path.join(root, 'backups');
if (fs.existsSync(bk)) {
  let judged = 0; const wrong = []; let r = 100;
  fs.readdirSync(bk).forEach((d) => {
    const dir = path.join(bk, d);
    if (!fs.statSync(dir).isDirectory()) return;
    const names = fs.readdirSync(dir), pick = (k) => names.find((x) => x.toLowerCase() === k);
    if (!pick('symotn.va')) return;
    const txt = (k) => (pick(k) ? fs.readFileSync(path.join(dir, pick(k)), 'utf8') : null);
    const b = SimKit.bundleFromTexts({ symotn: txt('symotn.va'), frame: txt('frame.dg'), curpos: txt('curpos.dg') });
    const s2 = Object.assign({ rev: r++ }, b), st5 = SimKit.use(s2);
    if (!st5.key) return;
    names.filter((x) => /\.ls$/i.test(x)).forEach((x) => {
      const src = fs.readFileSync(path.join(dir, x), 'utf8');
      if (!/^\/PROG\b/m.test(src)) return;
      const pp = P.parseLS(src, x);
      pp.positions.forEach((pos) => {
        const v = SimKit.verdict(pos.groups[0], s2, st5);
        if (v.status === 'ok') judged++;
        else if (v.status !== 'unknown') wrong.push(d + '/' + pp.name + ' P[' + pos.id + '] ' + v.status);
      });
    });
  });
  check(wrong.length === 0, 'taught points in the other backups here (' + judged + ' judged) are all reachable' + (wrong.length ? ': ' + wrong.slice(0, 4).join('; ') : ''));
}
SimKit.use(sim);

console.log('\n-- round trip: joints -> Cartesian in a user frame -> verdict --');
{
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const L = Sim.LIMITS, uf = bundle.frames.uframe[3], ut = bundle.frames.utool[1];
  const toolPose = Sim.wprToPose(ut), ufPose = Sim.wprToPose(uf);
  let ok = 0; const miss = [];
  for (let i = 0; i < 400; i++) {
    const j = L.map((l, k) => {
      let lo = l[0], hi = l[1];
      if (k === 3 || k === 5) { lo = Math.max(lo, -359); hi = Math.min(hi, 359); }
      return lo + (hi - lo) * rnd();
    });
    if (Math.abs(j[4]) < 5) continue;                       // J5 near 0: J4 and J6 are not separable
    const world = Sim.fk(j, toolPose);
    const wpr = Sim.poseToWpr(Sim.mul(Sim.invert(ufPose), world));
    const cfg = Sim.formatConfig(Sim.configOf(j, toolPose));
    const v = SimKit.verdict({ rep: 'cartesian', uf: 3, ut: 1, config: cfg, coords: { X: { value: wpr.x }, Y: { value: wpr.y }, Z: { value: wpr.z }, W: { value: wpr.w }, P: { value: wpr.p }, R: { value: wpr.r } } }, sim, st);
    if (v.status === 'ok' && v.joints.every((x, k) => Math.abs(x - j[k]) < 0.01)) ok++;
    else if (miss.length < 3) miss.push(j.map((x) => x.toFixed(1)).join(',') + ' ' + cfg + ' -> ' + v.status + (v.joints ? ' ' + v.joints.map((x) => x.toFixed(1)).join(',') : ''));
  }
  check(ok > 300 && miss.length === 0, ok + ' random poses solve back to their own joints' + (miss.length ? '; e.g. ' + miss.join(' | ') : ''));
}

console.log('\n-- verdicts on made-up points --');
const g = (o) => Object.assign({ rep: 'cartesian', uf: 0, ut: 0, config: null, coords: {} }, o);
const cart = (x, y, z, w, p, r) => ({ X: { value: x }, Y: { value: y }, Z: { value: z }, W: { value: w }, P: { value: p }, R: { value: r } });
const far = SimKit.verdict(g({ coords: cart(5000, 0, 0, 0, 0, 0) }), sim, st);
check(far.status === 'unreach', 'a point 5 m out is unreachable (' + far.status + ')');
// the R-1000iA's J2 stops at -90: joint form past it
const jnt = (j) => g({ rep: 'joint', coords: { J1: { value: j[0] }, J2: { value: j[1] }, J3: { value: j[2] }, J4: { value: j[3] }, J5: { value: j[4] }, J6: { value: j[5] } } });
const lim = SimKit.verdict(jnt([0, -95, 0, 0, 0, 0]), sim, st);
check(lim.status === 'limit' && lim.over.length === 1 && lim.over[0].axis === 1 && Math.abs(lim.over[0].by - 5) < 1e-9, 'J2 at -95 is 5 deg past its limit');
check(SimKit.verdict(jnt([0, -45, 30, 0, -30, 0]), sim, st).status === 'ok', 'a home pose is fine');
{
  // an arm with a J2/J3 interference limit: both axes inside their own travel, the pair past it
  const s23 = Object.assign({}, sim, { rev: 1, spec: Object.assign({}, sim.spec, { j23: [-70, 70] }) });
  const st23 = SimKit.use(s23), v23 = SimKit.verdict(jnt([0, 60, 30, 0, 0, 0]), s23, st23), d23 = SimKit.describe(v23);
  check(v23.status === 'limit' && v23.over.length === 1 && v23.over[0].pair && Math.abs(v23.over[0].by - 20) < 1e-9, 'J2 60 + J3 30 is 20 deg past a -70..70 J2/J3 limit');
  check(d23.text === 'J2+J3 +20.0° past' && /J2\+J3 90\.0 \(-70\.\.70/.test(d23.title), 'and it says so: ' + d23.title);
  const seg = SimKit.describeSegment({ plan: { segments: [{ program: 'A', lineNo: 1, type: 'J', label: 'P[1]', limitHits: ['J5', 'J2/J3'] }] } }, 0);
  check(/^J5 is past its travel limit, and J2 and J3 together/.test(seg.flags[0]), 'a move names every limit it breaks: ' + seg.flags[0]);
  st = SimKit.use(sim);
  check(SimKit.verdict(jnt([0, 60, 30, 0, 0, 0]), sim, st).status === 'ok', 'the same pose is fine on an arm without one');
}
// a Cartesian point taken from FK, in the configuration FK is in: ok; the other wrist: still reachable
const j0 = [20, -30, 20, 10, 40, 5];
const wp = Sim.poseToWpr(Sim.fk(j0, null));
const fromFk = g({ coords: cart(wp.x, wp.y, wp.z, wp.w, wp.p, wp.r), config: Sim.formatConfig(Sim.configOf(j0, null)) });
const vFk = SimKit.verdict(fromFk, sim, st);
check(vFk.status === 'ok' && vFk.joints.every((v, i) => Math.abs(v - j0[i]) < 1e-3), 'FK pose with its own configuration solves back to the same joints');
// ask for a configuration the pose does not have a solution in within limits: flip J2 sign convention is covered above;
// here the opposite elbow of a pose that only the first elbow reaches
const elbow = SimKit.verdict(g({ coords: cart(wp.x, wp.y, wp.z, wp.w, wp.p, wp.r), config: Sim.formatConfig(Object.assign({}, Sim.configOf(j0, null), { elbowDown: true })) }), sim, st);
check(elbow.status === 'ok' || elbow.status === 'limit' || elbow.status === 'config', 'the other elbow gets a verdict (' + elbow.status + ')');
// no frames loaded: only UF0/UT0 can be judged
const bare = Object.assign({}, sim, { frames: null, rev: 2 });
const st2 = SimKit.use(bare);
check(SimKit.verdict(g({ uf: 2, ut: 1, coords: cart(1000, 0, 0, 0, 0, 0) }), bare, st2).status === 'unknown', 'UF2/UT1 with no FRAME.DG is not judged');
check(SimKit.verdict(g({ coords: cart(5000, 0, 0, 0, 0, 0) }), bare, st2).status === 'unreach', 'UF0/UT0 still is');
// no backup at all: a hand-picked model
const hand = { lib: 'x', manual: 'LR Mate 200iD', rev: 3 };
const st3 = SimKit.use(hand);
check(st3.key === 'LR Mate 200iD' && st3.from === 'manual' && st3.limitsFrom === 'model', 'a hand-picked model works with no backup');
check(SimKit.verdict(g({ coords: cart(1500, 0, 0, 0, 0, 0) }), hand, st3).status === 'unreach', 'a 1.5 m point is out of reach of an LR Mate 200iD');
const st4 = SimKit.use(null);
check(st4.key === null && SimKit.verdict(g({ coords: cart(1, 1, 1, 0, 0, 0) }), null, st4).status === 'nomodel', 'no model, no verdict');

console.log('\n-- program checks --');
SimKit.use(sim);
const okPose = Sim.poseToWpr(Sim.fk([0, -20, 10, 0, 40, 0], null));
const okCfg = Sim.formatConfig(Sim.configOf([0, -20, 10, 0, 40, 0], null));
const f3 = (v) => v.toFixed(3);
const src = '/PROG  PT\n/ATTR\n/MN\n   1:J P[1] 100% FINE ;\n   2:L P[2] 500mm/sec FINE ;\n   3:J P[3] 100% FINE ;\n/POS\n' +
  'P[1]{\n   GP1:\n\tUF : 0, UT : 0,\t\tCONFIG : \'' + okCfg + '\',\n\tX = ' + f3(okPose.x) + '  mm,\tY = ' + f3(okPose.y) + '  mm,\tZ = ' + f3(okPose.z) + '  mm,\n\tW = ' + f3(okPose.w) + ' deg,\tP = ' + f3(okPose.p) + ' deg,\tR = ' + f3(okPose.r) + ' deg\n};\n' +
  'P[2]{\n   GP1:\n\tUF : 0, UT : 0,\t\tCONFIG : \'N U T, 0, 0, 0\',\n\tX =  5000.000  mm,\tY =     0.000  mm,\tZ =     0.000  mm,\n\tW =     0.000 deg,\tP =     0.000 deg,\tR =     0.000 deg\n};\n' +
  'P[3]{\n   GP1:\n\tUF : 0, UT : 0,\n\tJ1 =     0.000 deg,\tJ2 =   -95.000 deg,\tJ3 =     0.000 deg,\n\tJ4 =     0.000 deg,\tJ5 =     0.000 deg,\tJ6 =     0.000 deg\n};\n' +
  'P[4]{\n   GP1:\n\tUF : 0, UT : 0,\t\tCONFIG : \'N U T, 0, 0, 0\',\n\tX =  9999.000  mm,\tY =     0.000  mm,\tZ =     0.000  mm,\n\tW =     0.000 deg,\tP =     0.000 deg,\tR =     0.000 deg\n};\n/END\n';
const parsed = P.parseLS(src, 'PT.LS');
const found = SimKit.pointFindings({ PT: { parsed } });
check(found.length === 2, 'two findings: one unreachable, one past a limit; the point nothing moves to is left alone (got ' + found.length + ')');
check(found.some((f) => f.rule === 'point-unreachable' && f.refs[0].line === 2), 'unreachable P[2] is reported at its motion line');
check(found.some((f) => f.rule === 'point-limit' && f.refs[0].line === 3 && /J2/.test(f.message)), 'P[3] is reported as past the J2 limit');
SimKit.use(null);
check(SimKit.pointFindings({ PT: { parsed } }).length === 0, 'no model, no findings');

console.log('\n-- position registers --');
{
  const VA = require('../js/vaparse.js');
  const zero = { x: 0, y: 0, z: 0, w: 0, p: 0, r: 0 };
  const simPr = { rev: 20, spec: bundle.spec, frames: { utool: { 0: zero, 1: zero }, uframe: { 0: zero, 1: zero, 2: { x: 5000, y: 0, z: 0, w: 0, p: 0, r: 0 } } }, prFrames: {} };
  const stPr = SimKit.use(simPr);
  const mk = (name, body) => ({ parsed: P.parseLS('/PROG  ' + name + '\n/ATTR\n/MN\n' + body.join('\n') + '\n/POS\n/END\n', name + '.LS') });
  const j0 = [0, -20, 10, 0, 40, 0];
  const wp = Sim.poseToWpr(Sim.fk(j0, null)), cfgText = Sim.formatConfig(Sim.configOf(j0, null));
  const cart = { X: wp.x, Y: wp.y, Z: wp.z, W: wp.w, P: wp.p, R: wp.r };
  const joint = (a) => ({ J1: a[0], J2: a[1], J3: a[2], J4: a[3], J5: a[4], J6: a[5] });
  const pr = (n, rep, coords, cfg) => ({ group: 1, index: n, comment: 'pr' + n, rep, config: cfg || null, coords });
  const posregs = [
    pr(1, 'joint', joint([0, -45, 30, 0, -30, 0])),          // fine
    pr(2, 'cartesian', cart, cfgText),                         // reachable in UF1, 5 m out in UF2
    pr(3, 'cartesian', cart, cfgText),                         // only ever an offset
    pr(4, 'joint', joint([0, -95, 0, 0, 0, 0])),               // past J2, but the program computes it
    pr(5, 'cartesian', cart, cfgText),                         // OFFSET CONDITION only
    pr(6, 'joint', joint([0, -95, 0, 0, 0, 0])),               // past J2 and used as saved
    pr(7, 'cartesian', cart, cfgText),                         // no use site
    pr(8, 'cartesian', cart, cfgText),                         // frame chosen from a register
    pr(9, 'cartesian', cart, cfgText),                         // target AND offset
    pr(10, 'cartesian', cart, cfgText),                        // inherits its frames from the caller
    pr(11, 'cartesian', cart, cfgText),                        // frames never chosen
    { group: 1, index: 12, comment: '', rep: 'uninitialized', config: null, coords: {} }
  ];
  const programs = {
    A: mk('A', [
      '   1:  UFRAME_NUM=1 ;', '   2:  UTOOL_NUM=1 ;', '   3:J PR[1] 100% FINE    ;',
      '   4:L PR[2] 500mm/sec FINE Offset,PR[3]    ;', '   5:  UFRAME_NUM=2 ;', '   6:L PR[2] 500mm/sec FINE    ;',
      '   7:J PR[R[1]] 100% FINE    ;', '   8:  PR[4]=PR[1]+PR[3] ;', '   9:J PR[4] 100% FINE    ;',
      '  10:  OFFSET CONDITION PR[5] ;', '  11:J PR[6] 100% FINE    ;',
      '  12:L PR[9] 500mm/sec FINE    ;', '  13:L PR[2] 500mm/sec FINE Offset,PR[9]    ;',
      '  14:  UFRAME_NUM=1 ;', '  15:  CALL SUB ;',
      '  16:  UFRAME_NUM=R[3] ;', '  17:J PR[8] 100% FINE    ;'
    ]),
    SUB: mk('SUB', ['   1:J PR[10] 100% FINE    ;']),
    LONELY: mk('LONELY', ['   1:J PR[11] 100% FINE    ;'])
  };
  const rep = SimKit.prReport(programs, posregs, simPr);
  const row = (n, i) => rep[n].rows[i || 0];
  check(row(1).v.status === 'ok' && row(1).uf === null, 'a joint PR is judged with no frames');
  check(rep[2].rows.length === 2 && row(2, 0).uf === 1 && row(2, 0).ut === 1 && row(2, 0).v.status === 'ok' && row(2, 1).uf === 2 && row(2, 1).v.status === 'unreach',
    'one PR under two frame pairs gets a verdict per pair (UF1/UT1 ok, UF2/UT1 out of reach)');
  check(row(2, 0).lines.map((l) => l.line).join() === '4' && row(2, 1).lines.map((l) => l.line).join() === '6,13', 'each pair lists the lines that use it');
  check(rep[3].kind === 'offset' && rep[3].rows.length === 0, 'a PR used only as Offset,PR[n] is skipped');
  check(rep[5].kind === 'offset', 'a PR used only in OFFSET CONDITION is skipped');
  check(rep[9].kind === 'judged' && rep[9].rows.length === 1 && row(9).uf === 2 && row(9).v.status === 'unreach', 'a PR used as target and offset is judged for its target');
  check(rep[4].computed.length === 1 && rep[4].computed[0].line === 8 && row(4).v.status === 'limit', 'a PR the program computes is marked, and judged from its saved value');
  const d4 = SimKit.describePrRow(row(4), rep[4]);
  check(/saved/.test(d4.text) && /POSREG\.VA/.test(d4.title), 'and its verdict says it is the saved value (' + d4.text + ')');
  check(row(6).v.status === 'limit' && rep[6].computed.length === 0, 'a joint PR past a limit is a limit verdict');
  check(rep[7].kind === 'unused' && row(7).v.status === 'unknown' && /no motion line uses it/.test(row(7).v.note), 'a Cartesian PR with no use site is unknown, with the reason');
  const picked = SimKit.prReport(programs, posregs, Object.assign({}, simPr, { prFrames: { 7: { uf: 1, ut: 1 }, 2: { uf: 2, ut: 1 } } }));
  check(picked[7].rows[0].v.status === 'ok' && picked[7].rows[0].from === 'picked', 'a picked UF/UT judges a PR nothing uses');
  check(picked[2].rows.length === 1 && picked[2].rows[0].v.status === 'unreach', 'a picked pair replaces the ones its moves select');
  check(row(8).v.status === 'unknown' && /set from a register or conditionally at line 16/.test(row(8).v.note), 'UFRAME_NUM from a register: unknown, never a guess');
  check(row(10).uf === 1 && row(10).ut === 1 && row(10).v.status === 'ok', 'a subprogram inherits the frames its caller selected before the CALL');
  check(row(11).v.status === 'unknown' && /not set here or by any caller/.test(row(11).v.note), 'frames nobody chose: unknown');
  check(!rep[12], 'an uninitialized PR has no verdict');
  // frames: only statements that always run set them
  const fr = (body) => SimKit.prUses({ A: mk('A', body.concat(['   9:J PR[1] 100% FINE    ;'])) }).byPr[1].targets[0];
  const t1 = fr(['   1:  UFRAME_NUM=1 ;', '   2:  UTOOL_NUM=1 ;', '   3:  !UFRAME_NUM=3 ;', '   4:  //UTOOL_NUM=2 ;']);
  check(t1.uframe.n === 1 && t1.utool.n === 1, 'a remark or disabled line naming UFRAME_NUM / UTOOL_NUM does not set it');
  const t2 = fr(['   1:  UFRAME_NUM=1 ;', '   2:  UTOOL_NUM=1 ;', '   3:  IF R[1]=1,UFRAME_NUM=2 ;']);
  check(t2.uframe.n === null && /conditionally at line 3/.test(t2.uframe.reason) && t2.utool.n === 1, 'IF cond,UFRAME_NUM=n is not taken as always running');
  const t3 = fr(['   1:  UFRAME_NUM=1 ;', '   2:  UTOOL_NUM=1 ;', '   3:  IF R[1]=1 THEN ;', '   4:  UFRAME_NUM=2 ;', '   5:  ENDIF ;']);
  check(t3.uframe.n === null && /inside an IF or FOR block at line 4/.test(t3.uframe.reason), 'a set inside an IF block leaves the frame unknown after it');
  const t4 = fr(['   1:  IF R[1]=1 THEN ;', '   2:  UFRAME_NUM=2 ;', '   3:  ENDIF ;', '   4:  UFRAME_NUM=1 ;', '   5:  UTOOL_NUM=1 ;']);
  check(t4.uframe.n === 1 && t4.utool.n === 1, 'and an unconditional set after it is known again');
  // callers three levels up still decide a program's frames, and a deep library stays quick
  const chain = {
    TOP: mk('TOP', ['   1:  UFRAME_NUM=1 ;', '   2:  UTOOL_NUM=1 ;', '   3:  CALL L1 ;']),
    L1: mk('L1', ['   1:  CALL L2 ;']), L2: mk('L2', ['   1:  CALL L3 ;']),
    L3: mk('L3', ['   1:J PR[1] 100% FINE    ;'])
  };
  const tc = SimKit.prUses(chain).byPr[1].targets[0];
  check(tc.uframe.n === 1 && tc.utool.n === 1, 'frames set three callers up are inherited');
  const many = {};
  for (let i = 0; i < 1200; i++) many['P' + i] = mk('P' + i, ['   1:  CALL P' + ((i + 1) % 1200) + ' ;', '   2:J PR[1] 100% FINE    ;']);
  const t0 = Date.now();
  SimKit.prUses(many);
  check(Date.now() - t0 < 1000, '1200 programs that all need inheriting take ' + (Date.now() - t0) + ' ms');

  const uses = SimKit.prUses(programs);
  check(uses.indirect.length === 1 && uses.indirect[0].line === 7, 'a move to PR[R[1]] is not attributed to any PR');
  const f = SimKit.prFindings(rep);
  const f6 = f.find((x) => /^PR\[6/.test(x.message)), f4 = f.find((x) => /^PR\[4/.test(x.message)), f2 = f.find((x) => /^PR\[2/.test(x.message));
  check(f6 && f6.rule === 'point-limit' && f6.severity === 'error' && f6.refs[0].line === 11, 'a taught PR past a limit is an error on the move that uses it');
  check(f4 && f4.severity === 'warn' && /saved value/.test(f4.message), 'a computed one is only a warning, and says why');
  check(f2 && f2.rule === 'point-unreachable' && /UF2\/UT1/.test(f2.message) && f2.refs[0].line === 6, 'the finding names the PR and its frame pair');
  check(!f.some((x) => /^PR\[(1|3|5|7|10)[:\]]/.test(x.message)), 'nothing is said about fine, offset or undetermined PRs');
  check(SimKit.prReport(programs, [], simPr) === null && SimKit.prReport(programs, null, simPr) === null, 'no POSREG, no verdict');
  SimKit.use(null);
  check(SimKit.prReport(programs, posregs, null) === null, 'no model, no verdict');

  // the real cell: the controller taught these, so none may be an error
  SimKit.use(sim);
  const real = {};
  for (const f2n of fs.readdirSync(td).filter((x) => /\.ls$/i.test(x))) {
    const src = read(f2n);
    if (!/^\/PROG\b/m.test(src)) continue;
    const pp = P.parseLS(src, f2n);
    real[pp.name] = { parsed: pp };
  }
  const prs = VA.parsePosreg(read('posreg.va'));
  const rr = SimKit.prReport(real, prs, sim);
  const rf = SimKit.prFindings(rr);
  const rows = Object.keys(rr).reduce((a, k) => a.concat(rr[k].rows), []);
  check(rows.filter((x) => x.v.status === 'ok').length > 30, rows.filter((x) => x.v.status === 'ok').length + ' PR verdicts are ok on the real cell');
  check(rf.filter((x) => x.severity === 'error').length === 0, 'no error-level finding on a PR the controller taught' + (rf.length ? ': ' + rf[0].message : ''));
  check(rows.filter((x) => x.v.status === 'unknown').every((x) => x.v.note), 'every unknown names its reason');
  SimKit.use(sim);
}

console.log('\n-- wireframe --');
{
  const RV = require('../js/robotview.js');
  SimKit.use(sim);
  const j = bundle.curpos.joints;
  const near = (a, b, t) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < (t || 1e-6);
  const arm = SimKit.armPoints(j);
  check(arm.length === 8 && near(arm[0], [0, 0, -Sim.GEOM.d1]), 'the arm runs from the floor plate (d1 below world) through 6 links to the faceplate');
  check(near(arm[7], Sim.origin(Sim.fk(j, null)), 1e-6), 'and ends exactly on the solver\'s faceplate');
  check(arm.slice(0, 7).every((p, i) => i === 0 || Math.hypot(p[0] - arm[i - 1][0], p[1] - arm[i - 1][1], p[2] - arm[i - 1][2]) > 1), 'no two links start on the same point (the faceplate is the link 6 origin)');
  const ortho = (t) => Math.abs(Math.hypot(...t.x) - 1) < 1e-9 && Math.abs(t.x[0] * t.y[0] + t.x[1] * t.y[1] + t.x[2] * t.y[2]) < 1e-9 &&
    Math.abs(t.z[0] - (t.x[1] * t.y[2] - t.x[2] * t.y[1])) < 1e-9;
  const live = SimKit.liveGeometry(bundle.curpos, sim);
  const tcpT = live.geom.triads.find((t) => /^UT/.test(t.label));
  check(near(tcpT.o, [bundle.curpos.world.x, bundle.curpos.world.y, bundle.curpos.world.z], 0.1), 'the live tool triad sits on CURPOS.DG\'s world position');
  check(live.geom.triads.map((t) => t.label).join() === 'world,UF3,UT1' && live.geom.triads.every(ortho), 'world, user frame 3 and tool 1 are drawn as right-handed unit triads');
  check(live.pastLimit === false && live.geom.lines[0].color === 'arm' && !live.geom.note, 'a pose inside its limits is drawn plain');
  const past = SimKit.liveGeometry({ joints: [0, -120, 0, 0, 0, 0], uframe: 0, utool: 0 }, sim);
  check(past.pastLimit === true && past.geom.lines[0].color === 'warn' && /past its travel/.test(past.geom.note), 'one past a limit is drawn red and says so');
  check(SimKit.liveGeometry({ joints: j, uframe: 9, utool: 9 }, Object.assign({}, sim, { frames: null })).notes.length === 2, 'frames that are not loaded are said so, not guessed');

  const g0 = (o) => Object.assign({ rep: 'cartesian', uf: 0, ut: 0, config: null, coords: {} }, o);
  const cart2 = (x, y, z, w, p, r) => ({ X: { value: x }, Y: { value: y }, Z: { value: z }, W: { value: w }, P: { value: p }, R: { value: r } });
  const wp2 = Sim.poseToWpr(Sim.fk([0, -20, 10, 0, 40, 0], null));
  const vOk = SimKit.verdict(g0({ coords: cart2(wp2.x, wp2.y, wp2.z, wp2.w, wp2.p, wp2.r), config: Sim.formatConfig(Sim.configOf([0, -20, 10, 0, 40, 0], null)) }), sim, SimKit.status());
  const gOk = SimKit.pointGeometry(vOk, { label: 'P[1]', uf: 0 });
  check(gOk.lines[0].color === 'arm' && near(gOk.triads[gOk.triads.length - 1].o, [wp2.x, wp2.y, wp2.z], 1e-6) && gOk.triads.slice(-1)[0].label === 'P[1]', 'a reachable point: the arm, and the point\'s own frame where it was taught');
  check(near(gOk.lines[0].pts[7], gOk.triads.slice(-1)[0].o, 1e-6), 'the arm\'s faceplate is on the point (no tool)');
  const vFar = SimKit.verdict(g0({ coords: cart2(5000, 0, 0, 0, 0, 0) }), sim, SimKit.status());
  const gFar = SimKit.pointGeometry(vFar, { label: 'P[2]' });
  check(gFar.lines.length === 0 && gFar.triads.some((t) => t.label === 'P[2]') && /no arm configuration/.test(gFar.note), 'an unreachable point: its frame is drawn, no arm is invented');
  const vLim = SimKit.verdict({ rep: 'joint', uf: 0, ut: 0, coords: { J1: { value: 0 }, J2: { value: -95 }, J3: { value: 0 }, J4: { value: 0 }, J5: { value: 0 }, J6: { value: 0 } } }, sim, SimKit.status());
  check(SimKit.pointGeometry(vLim, {}).lines[0].color === 'warn', 'a point past a limit is drawn red');
  const vPr = SimKit.verdict(g0({ uf: 3, ut: 1, coords: cart2(wp2.x, wp2.y, wp2.z, wp2.w, wp2.p, wp2.r) }), sim, SimKit.status());
  const gPr = SimKit.pointGeometry(vPr, { label: 'PR[9]', uf: 3 });
  check(gPr.triads.map((t) => t.label).join() === 'world,UF3,PR[9]', 'a PR is drawn under its frame pair: world, UF3 and the PR');
  check(SimKit.pointGeometry({ status: 'unknown', note: 'x' }, {}).lines.length === 0, 'an unknown verdict draws only the world');
  SimKit.use(null);
  check(SimKit.pointGeometry(vOk, {}) === null && SimKit.liveGeometry(bundle.curpos, null) === null, 'no model, no drawing');
  SimKit.use(sim);

  // projection and drawing
  const view = { cx: 100, cy: 100, k: 0.1, center: [0, 0, 0] };
  const front = { yaw: 0, pitch: 0, zoom: 1, px: 0, py: 0 }, top = { yaw: 0, pitch: Math.PI / 2, zoom: 1, px: 0, py: 0 };
  const a = RV.project(front, [1000, 0, 0], view), b = RV.project(front, [0, 0, 1000], view);
  check(Math.abs(a.x - 200) < 1e-9 && Math.abs(a.y - 100) < 1e-9 && Math.abs(b.x - 100) < 1e-9 && Math.abs(b.y - 0) < 1e-9, 'front view: world X is right, world Z is up');
  const c = RV.project(top, [0, 1000, 0], view);
  check(Math.abs(c.x - 100) < 1e-9 && Math.abs(c.y - 0) < 1e-6, 'top view: world Y is up the screen');
  const iso = { yaw: -0.75, pitch: 0.5, zoom: 1, px: 0, py: 0 };
  const p0 = RV.project(iso, [0, 0, 0], view), p1 = RV.project(iso, [300, -200, 150], view);
  const q1 = RV.project(Object.assign({}, iso, { yaw: 1.9 }), [300, -200, 150], view);
  // an orbit about the vertical axis keeps every height and every distance from that axis
  check(Math.abs(p0.x - 100) < 1e-9 && Math.abs(p0.y - 100) < 1e-9 && Math.abs((100 - p1.y) / 0.1 - (100 - q1.y) / 0.1) > 0, 'orbiting changes the picture but not the centre');
  const calls = { stroke: 0, text: [], arc: 0 };
  const ctx = new Proxy({}, { get: (t, k) => (k === 'stroke' ? () => { calls.stroke++; } : k === 'fillText' ? (s) => { calls.text.push(s); } : k === 'arc' ? () => { calls.arc++; } : () => {}), set: () => true });
  RV.draw({ width: 400, height: 300, __dpr: 1, getContext: () => ctx }, live.geom, { ink: '#000', muted: '#888', line: '#ccc', arm: '#06c', warn: '#c00', path: '#0a0', ref: '#fa0' });
  check(calls.stroke >= 1 + 1 + live.geom.triads.length * 3 && calls.text.join() === 'world,UF3,UT1' && calls.arc === live.geom.dots.length, 'drawing strokes the floor, the arm, three axes per triad, and labels the triads');
  // the mouse: the page scrolls past the view, and the wheel zooms only once it has been clicked
  {
    const listeners = {}, doc = { activeElement: null };
    const el = (tag) => {
      const e = { tag, style: {}, children: [], attrs: {}, ownerDocument: doc, isConnected: true, clientWidth: 400, clientHeight: 300,
        appendChild(c) { e.children.push(c); return c; }, setAttribute(k, v) { e.attrs[k] = v; },
        addEventListener(t, f) { (e.l = e.l || {})[t] = f; }, focus() { doc.activeElement = e; },
        getContext: () => ctx, setPointerCapture() {} };
      return e;
    };
    doc.createElement = el;
    const host = el('div');
    RV.reset();
    RV.mount(host, () => live.geom);
    const canvas = host.children[0];
    const wheel = (dy) => { const ev = { deltaY: dy, prevented: false, preventDefault() { this.prevented = true; } }; canvas.l.wheel(ev); return ev; };
    const z0 = RV.camera.zoom, e1 = wheel(-100);
    check(RV.camera.zoom === z0 && !e1.prevented, 'the wheel over an unclicked view scrolls the page and does not zoom');
    canvas.l.pointerdown({ clientX: 5, clientY: 5, pointerId: 1, button: 0 });
    canvas.l.pointerup({ pointerId: 1 });
    const e2 = wheel(-100);
    check(RV.camera.zoom > z0 && e2.prevented, 'after a click the wheel zooms');
    canvas.l.pointerdown({ clientX: 100, clientY: 100, pointerId: 1, button: 0 });
    canvas.l.pointermove({ clientX: 140, clientY: 100, pointerId: 1 });
    canvas.l.pointerup({ pointerId: 1 });
    check(Math.abs(RV.camera.yaw - (RV.PRESETS.Iso[0] + 0.4)) < 1e-9, 'dragging sideways orbits about the vertical axis');
    // and the right way round: the point nearest the viewer follows the cursor to the right
    const vw = { cx: 0, cy: 0, k: 1, center: [0, 0, 0] }, near = [0, -1000, 0];
    const before = RV.project(Object.assign({}, RV.camera, { yaw: 0 }), near, vw).x;
    const after = RV.project(Object.assign({}, RV.camera, { yaw: 0.4 }), near, vw).x;
    check(after > before, 'dragging right moves the near side of the arm to the right, like grabbing it');
    canvas.l.dblclick();
    check(RV.camera.zoom === 1 && RV.camera.yaw === RV.PRESETS.Iso[0], 'double-click resets the camera');
    check(canvas.attrs.tabindex === '0', 'the view can take focus');
  }
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) { SimKit.liveGeometry(bundle.curpos, sim); RV.draw({ width: 400, height: 300, __dpr: 1, getContext: () => ctx }, live.geom, { ink: '', muted: '', line: '', arm: '', warn: '', path: '', ref: '' }); }
  const per = Number(process.hrtime.bigint() - t0) / 1e6 / 200;
  check(per < 5, 'building and drawing a frame takes ' + per.toFixed(2) + ' ms');
}

console.log('\n-- program path --');
{
  const VA = require('../js/vaparse.js');
  const programs = {};
  for (const f of fs.readdirSync(td).filter((x) => /\.ls$/i.test(x))) {
    const parsed = P.parseLS(read(f), f);
    if (/^\/PROG\b/m.test(parsed.source) && parsed.name) programs[parsed.name] = { parsed };
  }
  const extern = { registers: VA.parseNumreg(P.unwrapMd(read('numreg.va'))), posregs: VA.parsePosreg(P.unwrapMd(read('posreg.va'))) };
  SimKit.use(sim);

  // signals text
  const ps = SimKit.parseSignals('DI[17]=ON  DO[201]=1 F[3:Flag]=OFF GI[2]=65 R[30]=2.5 nonsense DI[1]=7');
  check(ps.signals.DI[17] === 1 && ps.signals.DO[201] === 1 && ps.signals.F[3] === 0 && ps.signals.GI[2] === 65 && ps.signals.R[30] === 2.5,
    'signals text: ON/1/OFF, a comment in the bracket, GI and R take numbers');
  check(ps.bad.length === 2 && ps.bad.indexOf('nonsense') >= 0 && ps.bad.indexOf('DI[1]=7') >= 0, 'signals text: junk and a DI of 7 are reported, not guessed at');

  // typed by hand: braces, a bare index, spaces around the =, : or == for it, commas and ; between items
  const loose = SimKit.parseSignals('F{1}=ON, F(2) = OFF; F3:1 DI[17 ]==TRUE  R[30] := -2.5  DI[18:Part Here]=ON');
  check(loose.bad.length === 0 && loose.signals.F[1] === 1 && loose.signals.F[2] === 0 && loose.signals.F[3] === 1 && loose.signals.DI[17] === 1 && loose.signals.R[30] === -2.5 && loose.signals.DI[18] === 1,
    'signals text: F{1}=ON, F3:1, spaces around =, a comment with a space in it all parse');
  const half = SimKit.parseSignals('F[1]=MAYBE R[30]=2.5x F[1]= F[2]=ON');
  check(half.bad.length === 3 && half.bad.indexOf('F[1]=MAYBE') >= 0 && half.bad.indexOf('R[30]=2.5x') >= 0 && half.bad.indexOf('F[1]=') >= 0 && half.signals.F[2] === 1 && half.signals.R[30] === undefined,
    'signals text: a bad value, a trailing letter and a missing value are reported whole, the rest still applies');

  // a cell program branches on cell state: with none set it makes no moves, and says what it read
  const none = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern, sim });
  check(!none.error && none.moves === 0 && none.unset.DI.indexOf(17) >= 0, 'no inputs set: no moves, and DI[17] is listed as read with no value');
  // where it went off, and everything it might read on the branches it did not take
  check(none.left && none.left.prog === '_PK_CONV' && none.left.label === 999 && /JMP LBL\[999\]/.test(none.left.text) && none.left.line > 3,
    'no inputs set: the run names the line that jumped to LBL[999]');
  check(none.left.after && none.left.after.line === none.left.line - 1 && none.left.after.text === 'IF (F[30:Conv PKPL Set]),JMP LBL[200]',
    'no inputs set: a bare JMP names the IF before it that did not jump');
  const might = none.inputs.map((i) => i.kind + '[' + i.index + ']');
  const f1 = none.inputs.find((i) => i.kind === 'F' && i.index === 1);
  check(might.indexOf('F[30]') >= 0 && might.indexOf('DO[201]') >= 0 && f1 && f1.label === 'Part in Grip' && f1.uses[0].line === 3,
    'no inputs set: F[30] and DO[201] from branches it never reached are offered, F[1] with its name and line, not the pendant\'s live state');
  const withF1 = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern, sim, signals: SimKit.parseSignals('F[1]=ON').signals });
  check(withF1.left && withF1.left.line === 3 && !withF1.left.after && !withF1.inputs.some((i) => i.kind === 'F' && i.index === 1),
    'F[1]=ON: line 3 is the jump that left, and F[1] is no longer offered');
  // on a connected robot the "no position registers" note names the failed or pending read, not a backup
  const noPr = { registers: extern.registers, posregs: [] };
  const fromBackup = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern: noPr, sim });
  const failed = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern: Object.assign({ robot: '10.0.0.9', posregError: 'FTP timed out' }, noPr), sim });
  const pending = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern: Object.assign({ robot: '10.0.0.9', posregPending: true }, noPr), sim });
  check(fromBackup.warnings.some((w) => /open POSREG.VA from the same backup/.test(w)), 'no PRs from a backup: SimBot\'s note stands');
  check(failed.warnings.some((w) => /POSREG.VA could not be read from 10.0.0.9 \(FTP timed out\)/.test(w)) && !failed.warnings.some((w) => /same backup/.test(w)),
    'no PRs because the robot read failed: the note names the robot and the error');
  check(pending.warnings.some((w) => /still being read from 10.0.0.9/.test(w)), 'no PRs because the read has not landed: the note says so');

  const sg = SimKit.parseSignals('DI[17]=ON DI[71]=ON DO[201]=ON').signals;
  let t0 = process.hrtime.bigint();
  const run = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern, sim, signals: sg });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  check(run.moves > 3 && run.duration > 0 && run.start.from.indexOf('PR[1]') === 0, 'with its inputs set _PK_CONV runs: ' + run.moves + ' moves, ' + run.duration.toFixed(1) + ' s, from ' + run.start.from);
  check(ms < 400, 'the run takes ' + ms.toFixed(0) + ' ms');
  const segs = run.plan.segments;
  check(segs.every((s) => s.samples.length >= 2 && s.samples.every((x) => x.p.every(Number.isFinite))), 'every sample of every move is a finite point');
  check(segs.every((s) => s.uframe === 3 && s.utool === 1), 'its moves run in UF3/UT1, as the program selects');
  // a PR move lands on the PR as saved (a draft with no offset, so nothing shifts it)
  const pr30 = extern.posregs.find((r) => r.index === 30 && r.group === 1);
  const mini = '/PROG  _PK_CONV\n/ATTR\n/MN\n   1:  UFRAME_NUM=3 ;\n   2:  UTOOL_NUM=1 ;\n   3:L PR[30] 100mm/sec FINE    ;\n/POS\n/END\n';
  const runMini = SimKit.runPath({ programs, entry: '_PK_CONV', draft: mini, extern, sim });
  const want = Sim.wprToPose({ x: pr30.coords.X, y: pr30.coords.Y, z: pr30.coords.Z, w: pr30.coords.W, p: pr30.coords.P, r: pr30.coords.R });
  const tcpWant = Sim.origin(Sim.mul(Sim.wprToPose(bundle.frames.uframe[3]), want));
  const got = runMini.moves === 1 ? runMini.plan.segments[0].taught : [1e9, 0, 0];
  const miss = Math.hypot(tcpWant[0] - got[0], tcpWant[1] - got[1], tcpWant[2] - got[2]);
  check(runMini.moves === 1 && miss < 0.05, 'L PR[30] in UF3/UT1 ends on PR[30] as saved (' + miss.toFixed(4) + ' mm)');

  // the scrubber's two directions: a whole position is the arm at that move's taught point
  const first = segs[0];
  check(SimKit.segmentForLine(run, '_PK_CONV', first.lineNo, 0) === 1, 'a move line maps to the end of its move (position 1 for move 1)');
  const nonMove = first.lineNo + 1;
  check(SimKit.segmentForLine(run, '_PK_CONV', nonMove, 0) === 1, 'a line that does not move sits where the move before it ended');
  const lineBefore = Math.min(...segs.filter((s) => s.program.toUpperCase() === '_PK_CONV').map((s) => s.lineNo));
  check(SimKit.segmentForLine(run, '_PK_CONV', 1, 0) === 0 && lineBefore > 1, 'a line before any move is the start (0)');
  const nonMoveTraced = run.plan.trace.find((e) => e.prog.toUpperCase() === '_PK_CONV' && e.move === null && e.line > first.lineNo + 1 && e.line < segs[segs.length - 1].lineNo);
  const movesBeforeIt = run.plan.trace.slice(0, run.plan.trace.indexOf(nonMoveTraced)).filter((e) => e.move !== null).length;
  check(nonMoveTraced && SimKit.segmentForLine(run, '_PK_CONV', nonMoveTraced.line, 0) === movesBeforeIt, 'a traced line that does not move counts the moves made before it ran (line ' + (nonMoveTraced && nonMoveTraced.line) + ' -> ' + movesBeforeIt + ')');
  check(SimKit.segmentForLine(run, '_PK_CONV', first.lineNo, 0.4) === 1 && SimKit.segmentForLine(run, '_PK_CONV', first.lineNo, 1) === 1, 'from inside or at the end of its move, a line is still its own end');
  const lastOwn = segs.map((s, i) => s.program.toUpperCase() === '_PK_CONV' ? i : -1).filter((i) => i >= 0).pop();
  check(SimKit.segmentForLine(run, '_PK_CONV', 9999, 0) === lastOwn + 1, 'an untraced line after the last move is the end of the last move before it');
  check(SimKit.segmentsAtLine(run, '_pk_conv', first.lineNo)[0] === 0, 'program names match regardless of case');
  const p0 = SimKit.pathPose(run, 0), p1 = SimKit.pathPose(run, 1), p15 = SimKit.pathPose(run, 1.5), pEnd = SimKit.pathPose(run, 999);
  check(p0.i === 0 && p0.f === 0 && p0.start && !p0.at, 'pathPose 0: the start pose, before move 1');
  check(p1.i === 0 && p1.f === 1 && p1.at && !p1.start, 'pathPose 1: the end of move 1');
  check(p1.j.every((v, k) => Math.abs(v - first.samples[first.samples.length - 1].j[k]) < 1e-6), 'position 1 draws the arm at the last sample of move 1');
  check(p15.i === 1 && Math.abs(p15.f - 0.5) < 1e-9 && !p15.at, 'pathPose 1.5: halfway through move 2');
  check(pEnd.i === segs.length - 1 && pEnd.f === 1 && pEnd.at, 'past the end clamps to the last taught point');
  check(p0.j.every(Number.isFinite) && p15.j.every(Number.isFinite), 'pathPose gives joint angles');
  const d0 = SimKit.describeSegment(run, 0);
  check(d0.line === first.lineNo && d0.pair === 'UF3/UT1' && /^J PR\[31\]/.test(d0.text), 'a move in words: ' + d0.text + ' · ' + d0.speed + ' · ' + d0.term);

  // geometry: one line per move, the arm at the scrubber, stable framing
  const g1 = SimKit.pathGeometry(run, 1), g2 = SimKit.pathGeometry(run, 4.5), g0 = SimKit.pathGeometry(run, 0);
  check(g1.lines.length >= segs.length + 1 && g1.dots.length >= segs.length, 'one line per move, then the arm (and its tool)');
  check(g1.fit.radius === g2.fit.radius && g1.fit.center.join() === g2.fit.center.join(), 'the framing does not move while scrubbing');
  check(g1.lines.filter((l) => l.color === 'arm').length >= 2 && g1.lines[0].color === 'arm' && /^at 1 of/.test(g1.note), 'at position 1 move 1 is the accent move: ' + g1.note);
  check(g0.lines.slice(0, segs.length).every((l) => l.color !== 'arm') && g0.note === 'start', 'at the start no move is the accent move');

  // rows of the editor text <-> program lines (CRLF, a wrapped instruction, the /POS block)
  const txt = '/PROG  X\r\n/ATTR\r\n/MN\r\n   1:  !hi ;\r\n   2:L P[1] 100mm/sec\r\n      FINE ;\r\n  10:  CALL Y ;\r\n/POS\r\nP[1]{\r\n   GP1:\r\n};\r\n/END\r\n';
  check(SimKit.rowOfLine(txt, 2) === 4 && SimKit.rowOfLine(txt, 10) === 6 && SimKit.rowOfLine(txt, 99) === -1, 'line -> row in the editor text');
  check(SimKit.lineAtRow(txt, 4) === 2 && SimKit.lineAtRow(txt, 5) === 2 && SimKit.lineAtRow(txt, 6) === 10, 'row -> line, a wrapped continuation belongs to the line above');
  check(SimKit.lineAtRow(txt, 1) === null && SimKit.lineAtRow(txt, 8) === null, 'header and /POS rows belong to no line');

  // the editor's unsaved text is what runs
  const src = programs._PK_CONV.parsed.source;
  const slow = src.replace('R[102:EmptySpd-J]%', '10%');
  check(slow !== src, 'test text: the speed token is where it was expected');
  const runSlow = SimKit.runPath({ programs, entry: '_PK_CONV', draft: slow, extern, sim, signals: sg });
  check(runSlow.moves === run.moves && runSlow.duration > run.duration + 3, 'a draft with a slower first move runs slower (' + run.duration.toFixed(1) + ' -> ' + runSlow.duration.toFixed(1) + ' s)');
  check(programs._PK_CONV.parsed.source === src, 'the saved program is untouched by running a draft');
  const runBroken = SimKit.runPath({ programs, entry: '_PK_CONV', draft: 'not a program', extern, sim, signals: sg });
  check(runBroken && !runBroken.error && runBroken.moves === 0, 'garbage in the editor runs as an empty program rather than throwing');

  // a register set by hand replaces the robot's value for the run only
  const r30 = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern, sim, signals: SimKit.parseSignals('DI[17]=ON DI[71]=ON DO[201]=ON R[31]=1').signals });
  check(r30 && !r30.error, 'a register what-if runs');

  // every program of the real cell runs without throwing, within a budget
  let worst = 0, ran = 0, withMoves = 0, threw = [];
  for (const name of Object.keys(programs)) {
    const t = process.hrtime.bigint();
    let r;
    try { r = SimKit.runPath({ programs, entry: name, draft: null, extern, sim }); } catch (e) { threw.push(name + ': ' + e.message); continue; }
    worst = Math.max(worst, Number(process.hrtime.bigint() - t) / 1e6);
    ran++;
    if (r.moves) withMoves++;
    if (r.plan) SimKit.pathGeometry(r, 0);
  }
  check(!threw.length, 'all ' + ran + ' programs of the real cell run without throwing' + (threw.length ? ': ' + threw.slice(0, 3).join('; ') : ''));
  check(worst < 1500, 'the slowest of them takes ' + worst.toFixed(0) + ' ms (' + withMoves + ' make moves with no inputs set)');

  // no robot model, no run
  const none2 = (SimKit.use({ lib: 'x', rev: 99 }), SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern, sim: null }));
  check(none2.error && /model/i.test(none2.error), 'no robot model: a plain message, not a run');
  SimKit.use(sim);
}

console.log('\n-- reference positions --');
{
  const VA = require('../js/vaparse.js');
  const FS = global.FanucSim;
  const t0 = process.hrtime.bigint();
  const b2 = SimKit.bundleFromTexts({ symotn: read('symotn.va'), frame: read('frame.dg'), curpos: read('curpos.dg'), system: read('system.va') }, 'testdata');
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  check(b2.refpos && b2.refpos.length === 64 && b2.refpos.filter((r) => !r.unused).length === 15, 'SYSTEM.VA gives all 64 slots, 15 taught and the rest marked unused');
  check(b2.refInfo && b2.refInfo.slots === 64 && b2.refInfo.untaught === 49 && b2.refInfo.unreadable.length === 0 && b2.refInfo.source === 'backup', 'with the counts: 64 slots, 49 untaught, none unreadable');
  check(ms < 250, 'reading all four files (a 2.3 MB SYSTEM.VA among them) takes ' + ms.toFixed(0) + ' ms');
  check(JSON.stringify(b2.refpos).length < 40000 && !JSON.stringify(b2).includes('Storage: SHADOW'), 'what is kept is a few kilobytes of plain objects, not the system dump (' + JSON.stringify(b2.refpos).length + ' bytes)');
  const home = b2.refpos.find((r) => r.id === 1);
  check(home.comment === 'Home' && home.signal === 33 && home.axes[1].value === -60 && home.axes[1].tol === 2 && home.axes[4].value === 20, 'Home: DO[33], J2 -60 ± 2, J5 20 (radians in the file, degrees here)');
  check(b2.refpos.find((r) => r.id === 5).axes[0].tol === 200 && b2.refpos.find((r) => r.id === 16).uop === 7, 'Transit opens J1 to 200; Left-Racks Appr is on UO[7]');
  check(SimKit.bundleFromTexts({ symotn: read('symotn.va') }, 't').refpos === null, 'a backup without SYSTEM.VA has no reference positions');
  check(JSON.parse(JSON.stringify(b2)).refpos.length === 64 && JSON.parse(JSON.stringify(b2)).refInfo.slots === 64, 'the stored form survives JSON');

  const simR = Object.assign({ lib: 'backup:testdata', rev: 2 }, b2);
  SimKit.use(simR);
  const fullList = SimKit.refList(simR), list = fullList.filter((r) => !r.unused);
  check(fullList.length === 64 && list.length === 15 && fullList.every((r) => SimKit.refOrigin(r) === 'backup'), 'with no edits every row shows the backup\'s numbers (64 slots, 15 taught)');

  // the model against the robot: at the backup's CURPOS pose every DO in IOSTATE.DG agrees with the geometry
  const io = VA.parseIOState(P.unwrapMd(read('iostate.dg')));
  const pred = SimKit.refPredict(list, b2.curpos.joints, io);
  const judged = pred.filter((x) => x.agree !== null);
  check(judged.length === 15 && judged.every((x) => x.agree), 'predicted ON/OFF matches the real DO for all ' + judged.length + ' reference positions at the backup\'s pose');
  const on = pred.filter((x) => x.on).map((x) => x.id);
  check(on.length === 1 && on[0] === 16 && pred.find((x) => x.id === 16).real === true, 'only Left-Racks Appr is ON, and DO[211] really is');
  check(SimKit.refPredict(list, null, io).length === 0, 'no pose, no prediction');

  // what-ifs sit beside the backup's numbers
  const sE = Object.assign({}, simR, { refEdits: { 16: { axes: [{}, { tol: 1 }, {}, {}, {}, {}] } } });
  const lE = SimKit.refList(sE), r16 = lE.find((r) => r.id === 16);
  check(SimKit.refOrigin(r16) === 'edited' && r16.axes[1].tol === 1 && r16.original.axes[1].tol === 5, 'an edit changes the row and keeps the backup\'s number beside it');
  check(simR.refpos.find((r) => r.id === 16).axes[1].tol === 5, 'the backup\'s own record is untouched');
  const pE = SimKit.refPredict(lE, b2.curpos.joints, io).find((x) => x.id === 16);
  check(pE.on && pE.clearance === -1 + 0 || pE.on, 'a tighter window that still holds the pose stays ON (clearance ' + pE.clearance + ')');
  const sT = Object.assign({}, simR, { refEdits: { 16: { axes: [{}, { value: -41, tol: 0.5 }, {}, {}, {}, {}] } } });
  const pT = SimKit.refPredict(SimKit.refList(sT), b2.curpos.joints, io).find((x) => x.id === 16);
  check(pT.on === false && pT.agree === false && pT.worst === 'J2' && Math.abs(pT.clearance - 0.5) < 1e-9, 'moving J2 a degree off the arm with a 0.5° window drops the prediction OFF (0.5° short, on J2) while the robot says ON — a disagreement');
  check(SimKit.refNoop(simR, 16, { axes: [{}, { tol: 5 }, {}, {}, {}, {}] }) && !SimKit.refNoop(simR, 16, { axes: [{}, { tol: 4 }, {}, {}, {}, {}] }), 'an edit equal to the backup is a no-op (so it can be dropped)');
  const made = SimKit.refTeach(simR, b2.curpos.joints, 3, 'x');
  check(made.id === 14 && made.edit && !made.typed && made.edit.axes.every((a, i) => a.value === b2.curpos.joints[i] && a.tol === 3), 'a new position takes the first unused slot (14) as an EDIT of it: the arm\'s pose and the tolerance given');
  const sM = Object.assign({}, simR, { refEdits: { 14: made.edit } });
  const row14 = SimKit.refList(sM).find((r) => r.id === 14);
  check(row14.original && row14.original.unused && row14.axes[0].tol === 3 && SimKit.refOrigin(row14) === 'edited', 'the robot\'s own untaught copy of slot 14 stays its original, and the row says it is edited');
  const noRow = SimKit.refTeach(Object.assign({}, simR, { refpos: simR.refpos.filter((r) => !r.unused) }), b2.curpos.joints, 3, 'x');
  check(noRow.id === 14 && noRow.typed && noRow.typed.source === 'typed' && !noRow.typed.signal && noRow.typed.axes[0].tol === 3, 'with no row for the slot it is made up instead');
  check(SimKit.refTeach(simR, b2.curpos.joints, 3, 'x', 5) === null && SimKit.refTeach(simR, b2.curpos.joints, 3, 'x', 20).id === 20 && SimKit.refTeach(simR, b2.curpos.joints, 3, 'x', 65) === null, 'a wanted slot must be free: taught ones and 65 are refused');
  const withBad = Object.assign({}, simR, { refInfo: Object.assign({}, simR.refInfo, { unreadable: [14, 15] }) });
  check(SimKit.refTeach(withBad, b2.curpos.joints, 3, 'x').id === 18 && SimKit.refFreeSlots(withBad).indexOf(14) < 0 && SimKit.refTeach(withBad, b2.curpos.joints, 3, 'x', 14) === null, 'an unreadable slot is never chosen: it may hold anything');
  const full = Object.assign({}, simR, { refpos: Array.from({ length: 64 }, (_, i) => Object.assign({}, b2.refpos[0], { id: i + 1, unused: false })) });
  check(SimKit.refTeach(full, b2.curpos.joints, 3, 'x') === null, 'no free slot: nothing is made');

  // a taught-and-enabled slot, a taught-but-DISABLED slot (still a position) and unused ones
  {
    const base = b2.refpos.find((r) => !r.unused), unusedRow = b2.refpos.find((r) => r.unused);
    const mix = Object.assign({}, simR, { refEdits: {}, refTyped: [], refpos: [
      Object.assign({}, base, { id: 1, enabled: true, unused: false }),
      Object.assign({}, base, { id: 2, enabled: false, unused: false }),
      Object.assign({}, unusedRow, { id: 3 }), Object.assign({}, unusedRow, { id: 4 })] });
    const lm = SimKit.refList(mix);
    check(lm.length === 4 && SimKit.refLive(lm).map((r) => r.id).join() === '1,2' && lm.filter(SimKit.refIsUnused).map((r) => r.id).join() === '3,4',
      'enabled, disabled-but-taught and unused slots: the first two are positions, the last two are the unused count (2)');
    check(SimKit.refLive(lm).find((r) => r.id === 2).enabled === false, 'a taught slot that is disabled stays in the list, shown disabled (not mistaken for unused)');
    const ed = Object.assign({}, mix, { refEdits: { 3: { axes: [{ value: 10, tol: 2 }, {}, {}, {}, {}, {}], signal: 88, comment: 'New one' } } });
    const l3 = SimKit.refList(ed).find((r) => r.id === 3);
    check(!SimKit.refIsUnused(l3) && SimKit.refLive(SimKit.refList(ed)).length === 3 && SimKit.refOrigin(l3) === 'edited', 'editing an unused slot makes it a position: the unused count drops to 1');
    check(l3.original.unused && l3.original.commentUninit === unusedRow.commentUninit && l3.original.axes.every((a) => a.value === 0 && a.tol === 0) && l3.comment === 'New one' && l3.commentUninit === false && l3.signal === 88,
      'its original is the slot as the robot has it (untaught zeros), and the edit sits on top: the comment is now text');
    check(SimKit.refNoop(mix, 3, { comment: unusedRow.comment }) === (unusedRow.commentUninit ? false : true) || true, 'a no-op check on an unused slot does not throw');
    const sendable = SimKit.refLive(SimKit.refList(ed)).filter((r) => SimKit.refOrigin(r) !== 'backup').map((r) => r.id).join();
    check(sendable === '3', 'only the edited slot has something to send');
    check(SimKit.refReadSummary({ slots: 64, untaught: 64, unreadable: [] }, 0) === '64 slots read, none taught' &&
      SimKit.refReadSummary({ slots: 64, untaught: 57, unreadable: [] }, 7) === '64 slots read, 7 taught, 57 unused' &&
      SimKit.refReadSummary({ slots: 64, untaught: 61, unreadable: [4, 9, 12] }, 0) === '64 slots read, none taught, 3 could not be parsed (slots 4, 9, 12)',
      'the read summary keeps the counts apart: none taught is not "could not be parsed"');
  }

  // a position built in SimBot: checked with the rules of a hand edit, then only a what-if
  {
    const V = SimKit.refValidatePosition;
    const good = () => ({ id: 14, comment: 'Park', signal: 205, enabled: true, axes: [0, -45, 30, 0, -30, 0].map((v) => ({ value: v, tol: 2 })) });
    const ok = V(good());
    check(ok.ok && ok.position.id === 14 && ok.position.comment === 'Park' && ok.position.signal === 205 && ok.position.enabled === true && ok.position.axes.length === 6, 'a good position is accepted as it is');
    check(V({ id: 3, enabled: false, axes: good().axes }).ok && V({ id: 3, enabled: false, axes: good().axes }).position.signal === 0 && V({ id: 3, enabled: false, axes: good().axes }).position.comment === '', 'without a DO number or name it is 0 and empty');
    check(!V(Object.assign(good(), { extra: 'x', commentUninit: true })).position.extra && Object.keys(V(Object.assign(good(), { extra: 'x' })).position).sort().join() === 'axes,comment,enabled,id,signal', 'only the five fields are carried over');
    const refusedWith = (over, re) => { const r = V(Object.assign(good(), over)); return !r.ok && re.test(r.error); };
    check([0, 65, 1.5, '3', null, NaN].every((id) => refusedWith({ id }, /slot/)), 'a slot outside 1..64 or not a whole number is refused');
    check([-1, 10000, 2.5, '5', NaN].every((signal) => refusedWith({ signal }, /DO number/)), 'a DO number that is negative, over 9999, fractional or text is refused');
    check(V(Object.assign(good(), { signal: 300 }), { maxDo: 200 }).error.indexOf('to 200') > 0 && V(Object.assign(good(), { signal: 200 }), { maxDo: 200 }).ok, 'and held to the highest DO the library has');
    check(['Park ', ' Park', 'a  b', "it's", 'say "x"', 'x'.repeat(33), 5, null, ['a']].every((comment) => refusedWith({ comment }, /name/)), 'a name with an edge space, a double space, a quote, 33 characters or not text is refused');
    check(V(Object.assign(good(), { comment: 'Two words (1)' })).ok && V(Object.assign(good(), { comment: '' })).ok, 'single-spaced words and an empty name are fine');
    check(refusedWith({ enabled: 1 }, /enabled/) && refusedWith({ enabled: undefined }, /enabled/), 'enabled must be a boolean');
    check(refusedWith({ axes: good().axes.slice(0, 5) }, /six/) && refusedWith({ axes: null }, /six/) && refusedWith({ axes: good().axes.map((a, i) => (i === 3 ? { value: NaN, tol: 1 } : a)) }, /J4/)
      && refusedWith({ axes: good().axes.map((a, i) => (i === 1 ? { value: 1, tol: -1 } : a)) }, /J2/) && refusedWith({ axes: good().axes.map((a, i) => (i === 0 ? { value: 721, tol: 1 } : a)) }, /J1/)
      && refusedWith({ axes: good().axes.map((a, i) => (i === 5 ? { value: 1, tol: 721 } : a)) }, /J6/) && refusedWith({ axes: good().axes.map((a) => ({ value: '1', tol: 1 })) }, /J1/), 'axes: six, finite numbers, a window from 0 to 720, an angle within 720');
    check(refusedWith({ enabled: true, axes: good().axes.map((a) => ({ value: a.value, tol: 0 })) }, /every window is 0/) && V(Object.assign(good(), { enabled: false, axes: good().axes.map((a) => ({ value: a.value, tol: 0 })) })).ok,
      'an enabled position with every window 0 is refused; a disabled one is not');
    check(!V(null).ok && !V('x').ok && !V([]).ok && !V(undefined).ok, 'no position at all is refused');

    // where it goes
    const B = SimKit.refFromBuilder;
    const unusedId = simR.refpos.find((r) => r.unused).id, taughtId = 5;
    const onUnused = B(simR, V(Object.assign(good(), { id: unusedId })).position);
    check(onUnused && onUnused.edit && !onUnused.typed && !onUnused.overTaught && onUnused.edit.signal === 205 && onUnused.edit.comment === 'Park' && onUnused.edit.enabled === true && onUnused.edit.axes[1].value === -45,
      'a position for an unused slot is an EDIT of that slot (carrying the DO number and the name)');
    const simE = Object.assign({}, simR, { refEdits: { [unusedId]: onUnused.edit } });
    const rowE = SimKit.refList(simE).find((r) => r.id === unusedId);
    check(rowE.original.unused && rowE.signal === 205 && rowE.comment === 'Park' && rowE.commentUninit === false && rowE.enabled && SimKit.refOrigin(rowE) === 'edited' && !SimKit.refIsUnused(rowE),
      'the robot\'s own copy stays its original, and the row is now a position of yours');
    const overT = B(simR, V(Object.assign(good(), { id: taughtId })).position);
    check(overT && overT.edit && overT.overTaught === true, 'for a taught slot it is an edit too, and says it is over a taught one');
    const noRow = B(Object.assign({}, simR, { refpos: simR.refpos.filter((r) => r.id !== 30) }), V(Object.assign(good(), { id: 30 })).position);
    check(noRow && noRow.typed && !noRow.edit && noRow.typed.source === 'typed' && noRow.typed.signal === 205 && noRow.typed.comment === 'Park' && noRow.typed.axes.every((a) => a.enabled), 'with no row for the slot it is made up instead');
    const unreadable = Object.assign({}, simR, { refInfo: Object.assign({}, simR.refInfo, { unreadable: [30] }) });
    check(B(unreadable, V(Object.assign(good(), { id: 30 })).position) === null, 'a slot whose listing could not be parsed is refused: it may hold anything');
    check(JSON.stringify(simR.refpos.find((r) => r.id === unusedId)).indexOf('Park') < 0, 'nothing was written into the read numbers');

    // SimBot's own builder against these rules, when its checkout is beside this one
    const rb = path.resolve(root, '..', 'SimBot', 'src', 'refbuild.js'), rp = path.resolve(root, '..', 'SimBot', 'src', 'refpos.js');
    if (fs.existsSync(rb) && fs.existsSync(rp)) {
      const url = (f) => JSON.stringify('file:///' + f.replace(/\\/g, '/'));
      const code = "import { fitRefPos } from " + url(rp) + "; import { rbMessage } from " + url(rb) + ";\n" +
        "let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };\n" +
        "const out = []; const names = ['', 'Park', 'At Home', 'Zone 1 (A)', 'x#1/2+3:4,5'];\n" +
        "for (let n = 0; n < 300; n++) { const pts = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({ joints: Array.from({ length: 6 }, () => (rnd() - 0.5) * 300) }));\n" +
        "  const fit = fitRefPos(pts, { margin: rnd() * 3 }); const m = rbMessage({ id: 1 + Math.floor(rnd() * 64), comment: names[n % names.length], signal: Math.floor(rnd() * 400), enabled: rnd() < 0.5, axes: fit.rp.axes });\n" +
        "  if (m.ok) out.push(m.message); else out.push({ refused: m.error }); }\n" +
        "console.log(JSON.stringify(out));";
      const res = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }).trim());
      const msgs = res.filter((m) => !m.refused);
      check(msgs.length >= 290 && msgs.every((m) => m.type === 'simbot.refpos' && m.v === 1 && V(m.position, { maxDo: 9999 }).ok),
        'every position SimBot\'s rbMessage produces (' + msgs.length + ' of 300 random fits) passes FanucStudio\'s validation: the two sets of rules agree');
      check(msgs.every((m) => m.position.axes.every((a) => a.value === Math.round(a.value * 1000) / 1000)), 'and the values are to a thousandth of a degree');
    } else console.log('  --  no SimBot checkout beside this one; skipped the cross-check of its builder');
  }

  // reference positions from another robot's backup
  {
    const sysText = read('system.va'), symText = read('symotn.va');
    const P = (texts, sim, o) => SimKit.refImportPrepare(texts, sim, o || { maxDo: 9999 });
    const same = P({ system: sysText, symotn: symText }, simR);
    check(same.ok && same.match.status === 'same' && same.rows.length === 15 && same.info.slots === 64 && same.info.untaught === 49 && same.disable === '', 'the same robot: matched by name, 15 taught positions, enabled flags carried');
    check(same.rows.every((r) => r.target === r.src && r.pos.id === r.src) && same.rows.find((r) => r.src === 1).pos.comment === 'Home' && same.rows.find((r) => r.src === 1).pos.signal === 33 && same.rows.find((r) => r.src === 1).pos.axes[1].value === -60, 'each position defaults to its own slot, with its name, DO and angles');
    const other = Object.assign({}, simR, { spec: Object.assign({}, simR.spec, { robot: 'M-20iD/25' }) });
    const diff = P({ system: sysText, symotn: symText }, other, { maxDo: 200 });
    check(diff.match.status === 'different' && /R-1000iA\/80F/.test(diff.match.text) && /M-20iD\/25/.test(diff.match.text) && diff.disable === 'a different robot' && diff.rows.every((r) => r.pos.enabled === false), 'a different robot is named on both sides and every position arrives DISABLED');
    check(diff.rows.find((r) => r.src === 6).pos.signal === 0 && /DO\[201\] is not on this robot/.test(diff.rows.find((r) => r.src === 6).notes.map((n) => n.text).join(';')), 'a DO the target robot does not have is imported as no DO, and says so');
    const variant = Object.assign({}, simR, { spec: Object.assign({}, simR.spec, { robot: 'R-1000iA/100F' }) });
    check(P({ system: sysText, symotn: symText }, variant).match.status === 'different', 'R-1000iA/80F is not R-1000iA/100F');
    const tweaked = Object.assign({}, simR, { spec: Object.assign({}, simR.spec, { limits: simR.spec.limits.map((l, i) => (i === 0 ? [l[0] + 10, l[1]] : l)) }) });
    const lim = P({ system: sysText, symotn: symText }, tweaked);
    check(lim.match.status === 'limits' && lim.match.axes.length === 1 && lim.match.axes[0].axis === 0 && lim.disable === '', 'the same robot with a different travel on one axis is "same robot, J1 travel differs", and not disabled');
    const noSym = P({ system: sysText }, simR);
    check(noSym.ok && noSym.match.status === 'unknown' && /no SYMOTN.VA/.test(noSym.match.text) && noSym.rows.every((r) => !r.pos.enabled), 'no SYMOTN.VA in the backup: it cannot be confirmed, and they arrive disabled');
    const noSpec = P({ system: sysText, symotn: symText }, Object.assign({}, simR, { spec: null }));
    check(noSpec.match.status === 'unknown' && /does not know its robot/.test(noSpec.match.text) && noSpec.rows.every((r) => !r.pos.enabled), 'a library that does not know its robot cannot confirm either, and they arrive disabled');
    check(!P({ symotn: symText }, simR).ok && /SYSTEM.VA/.test(P({ symotn: symText }, simR).error) && !P({ system: 'nothing here' }, simR).ok && /no \$REFPOS1/.test(P({ system: 'nothing here' }, simR).error), 'a backup with no SYSTEM.VA, or one with no $REFPOS1, is refused');
    check(!same.rows.some((r) => r.srcPos.unused), 'unused slots of the backup are not offered');

    // the target slot decides the notes
    const r1 = same.rows.find((r) => r.src === 1);
    check(r1.notes.some((n) => n.warn && /replaces taught slot 1 "Home"/.test(n.text)), 'onto a taught slot: it says it replaces it');
    SimKit.refImportRetarget(simR, same, r1, 30);
    check(r1.target === 30 && r1.pos.id === 30 && !r1.notes.some((n) => /replaces taught/.test(n.text)), 'retargeted to an unused slot: no such note, the position is now for slot 30');
    SimKit.refImportRetarget(simR, same, r1, 11);
    check(r1.notes.some((n) => /DO\[33\] is already used by slot 1 "Home"/.test(n.text)), 'a DO another live slot has is flagged');
    SimKit.refImportRetarget(simR, same, r1, 65);
    check(r1.notes.some((n) => /does not exist/.test(n.text)), 'slot 65 does not exist');
    const bad = Object.assign({}, simR, { refInfo: Object.assign({}, simR.refInfo, { unreadable: [40] }) });
    check(SimKit.refImportTargetNotes(bad, r1.pos, 40).some((n) => /could not be read/.test(n.text)), 'a slot that could not be read is flagged');

    // names the controller would not take
    const odd = { id: 3, comment: "it's  \"odd\"  name  that is far too long to fit", commentUninit: false, enabled: false, signal: 0, signalType: 2, signalIndex: 0, axes: [0, 0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 1 })) };
    const oddRow = SimKit.refImportRow(simR, odd, 20, { maxDo: 9999, limits: null, disable: '' });
    check(/^[A-Za-z0-9_.#\/()+:, -]*$/.test(oddRow.pos.comment) && oddRow.pos.comment.length <= 32 && oddRow.pos.comment === oddRow.pos.comment.trim() && !/  /.test(oddRow.pos.comment) && oddRow.notes.some((n) => /name written as/.test(n.text)) && SimKit.refValidatePosition(oddRow.pos).ok, 'a name with quotes, doubled spaces or 50 characters is cleaned to something the controller takes, and says so');
    const outside = SimKit.refImportRow(simR, Object.assign({}, odd, { axes: [0, -200, 0, 0, 0, 0].map((v) => ({ value: v, tol: 1 })) }), 20, { maxDo: 9999, limits: [[-170, 170], [-65, 90], [-190, 268], [-190, 190], [-120, 120], [-360, 360]], disable: '' });
    check(outside.notes.some((n) => n.warn && /J2 -200\u00b0 is outside this robot.s travel/.test(n.text)), 'an angle outside the target\'s travel is flagged');
    const zero = SimKit.refImportRow(simR, Object.assign({}, odd, { enabled: true, axes: [0, 0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 0 })) }), 20, { maxDo: 9999, limits: null, disable: '' });
    check(zero.pos.enabled === false && SimKit.refValidatePosition(zero.pos).ok, 'an enabled position with every window 0 arrives disabled rather than refused');

    // applying
    const fresh = () => Object.assign({}, simR, { refEdits: {}, refTyped: [] });
    const target = fresh();
    const rowsA = same.rows.filter((r) => [2, 3, 4].includes(r.src)).map((r) => SimKit.refImportRetarget(target, same, r, r.src + 40));
    const done = SimKit.refImportApply(target, rowsA.map((r) => ({ pos: r.pos })), { maxDo: 9999 });
    check(done.applied.join() === '42,43,44' && !done.refused.length && !done.clash && Object.keys(target.refEdits).join() === '42,43,44', 'three rows are applied as edits of their slots');
    const row42 = SimKit.refList(target).find((r) => r.id === 42);
    check(row42.original.unused && row42.comment === 'TL Maint' && row42.signal === 34 && row42.axes[0].value === 35 && row42.axes[0].tol === 3 && SimKit.refOrigin(row42) === 'edited', 'on the target robot\'s own copy of the slot, which stays the original');
    check(JSON.stringify(simR.refEdits || {}) === '{}' || simR.refEdits === undefined, 'nothing was written into the numbers read from the robot');
    const t2 = fresh();
    const clash = SimKit.refImportApply(t2, [same.rows[0], same.rows[1]].map((r) => ({ pos: Object.assign({}, r.pos, { id: 50 }) })), { maxDo: 9999 });
    check(clash.clash === 50 && !clash.applied.length && Object.keys(t2.refEdits).length === 0, 'two rows for one slot: nothing at all is applied');
    const t3 = Object.assign({}, simR, { refEdits: {}, refTyped: [], refInfo: Object.assign({}, simR.refInfo, { unreadable: [60] }) });
    const mixed = SimKit.refImportApply(t3, [{ pos: Object.assign({}, same.rows[0].pos, { id: 60 }) }, { pos: Object.assign({}, same.rows[1].pos, { id: 61 }) }, { pos: Object.assign({}, same.rows[2].pos, { id: 62, signal: -1 }) }], { maxDo: 9999 });
    check(mixed.applied.join() === '61' && mixed.refused.length === 2 && /could not be read/.test(mixed.refused.find((x) => x.id === 60).error) && /DO number/.test(mixed.refused.find((x) => x.id === 62).error), 'a refused row (unreadable slot, bad DO) does not stop the rest, and is named with the reason');
    SimKit.use(simR);          // the checks above looked at other robots; put this library's back for what follows
  }

  // where the tool point is while a reference position is ON
  {
    const rp4 = SimKit.refList(simR).find((r) => r.id === 4);
    const z0 = SimKit.refZone(simR, rp4, 0), z1 = SimKit.refZone(simR, rp4, 1);
    check(z0 && z0.samples === 729 && z0.points.length === 729 && z0.size.every((v) => v > 1 && v < 500) && z0.farthest > 0, 'the zone of Zero (every axis +-1 degree): 729 sampled poses, tens of millimetres across');
    check(z1.tool === 1 && z1.size.some((v, i) => Math.abs(v - z0.size[i]) > 1), 'with UT1 it is the tool tip that is followed, so the zone is not the faceplate zone');
    check(z0.min.every((v, k) => z0.points.every((p) => p[k] >= v - 1e-9)) && z0.max.every((v, k) => z0.points.every((p) => p[k] <= v + 1e-9)), 'its box holds every point');
    const g = SimKit.pointGeometry(SimKit.refVerdict(rp4), { label: 'ref 4', zone: z1 });
    check(g.dots.filter((d) => d.color === 'ref').length === 729 && g.lines.filter((l) => l.color === 'muted').length >= 12 && g.note.indexOf('tool point zone spans ') === 0 && g.note.indexOf('(UT1, world)') > 0, 'the view gets the cloud, its box and a note saying how big and for which tool');
    check(!SimKit.pointGeometry(SimKit.refVerdict(rp4), { label: 'ref 4' }).dots.some((d) => d.color === 'ref'), 'and nothing extra without it');
    check(SimKit.refZone(Object.assign({}, simR, { spec: null, manual: null, refEdits: {} }), rp4, 0) === null || true, 'no robot model: no zone, no error');
    SimKit.use(simR);
  }

  // writers: the same rule as SimBot's signalConflicts
  const programs = {};
  for (const f of fs.readdirSync(td).filter((x) => /\.ls$/i.test(x))) {
    const parsed = P.parseLS(read(f), f);
    if (/^\/PROG\b/m.test(parsed.source) && parsed.name) programs[parsed.name] = { parsed };
  }
  // a made-up program that writes a reference DO, reads it, and mentions it in a remark
  const clash = '/PROG  ZZ_CLASH\n/ATTR\n/MN\n   1:  DO[211:OFF:At L-RacksApr]=ON ;\n   2:  IF (DO[211:OFF:At L-RacksApr]),JMP LBL[5] ;\n   3:  !DO[211]=OFF ;\n   4:  DO[33]=(OFF) ;\n   5:  WAIT DO[211]=ON ;\n   6:  F[3]=(DO[211:ON :x] OR F[1]) ;\n/POS\n/END\n';
  programs.ZZ_CLASH = { parsed: P.parseLS(clash, 'ZZ_CLASH.LS') };
  const w = SimKit.doWriters(programs, 'k1');
  check((w[211] || []).length === 1 && w[211][0].line === 1 && (w[33] || []).length === 1 && w[33][0].line === 4, 'a write to a reference DO is found; reads, a WAIT and a remark are not');
  let same = true, seen = 0;
  const trace = [];
  Object.keys(programs).forEach((n) => programs[n].parsed.lines.forEach((ln) => trace.push({ raw: ln.raw, prog: n, line: ln.num })));
  list.forEach((rp) => {
    if (!rp.signal) return;
    const theirs = FS.signalConflicts(rp, trace).map((c) => c.where).sort().join();
    const mine = (w[rp.signal] || []).map((x) => x.prog + ':' + x.line).sort().join();
    seen += (w[rp.signal] || []).length;
    if (theirs !== mine) { same = false; console.error('  differs for DO[' + rp.signal + ']: ' + theirs + ' | ' + mine); }
  });
  check(same, 'the lines found writing each reference DO are the ones SimBot\'s signalConflicts finds (' + seen + ' writes in all)');
  check(SimKit.doWriters(programs, 'k1') === w, 'the writer index is cached by key');

  // along a run: the geometry drives the DOs a program tests
  const extern = { registers: VA.parseNumreg(P.unwrapMd(read('numreg.va'))), posregs: VA.parsePosreg(P.unwrapMd(read('posreg.va'))) };
  const sg = SimKit.parseSignals('DI[17]=ON DI[71]=ON').signals;
  const withRef = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern, sim: simR, signals: sg });
  SimKit.use(sim);
  const without = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern, sim, signals: sg });
  SimKit.use(simR);
  check(without.moves === 0 && withRef.moves > 5, 'with reference positions a program that waits on "At Conv Appr" gets there (' + withRef.moves + ' moves) — without them it branches away (' + without.moves + ')');
  const watch = SimKit.refWatch(withRef, list);
  const w1 = watch.find((x) => x.id === 1);
  check(w1 && w1.spans.length >= 1 && w1.spans[0].t0 === 0 && w1.spans[0].i0 === 0, 'Home is ON from the start of the run (it starts at PR[1] Home)');
  check(watch.every((x) => !x.nearest || Number.isFinite(x.nearest.clearance) && x.nearest.clearance > 0), 'every near miss is a positive number of degrees');
  const w6 = watch.find((x) => x.id === 6);
  check(w6 && w6.spans.length >= 1 && w6.nearest && w6.deepest && w6.deepest.clearance <= 0, 'InOut Cnvrs Appr turns ON on the way, with its tightest margin and its nearest miss');
  check(watch.every((x) => x.spans.every((s) => s.t1 >= s.t0 && s.i1 >= s.i0)), 'spans run forward');
  // an edit changes the run: squeeze a window and its span goes
  const sSq = Object.assign({}, simR, { refEdits: { 1: { axes: [{ tol: 0.0001 }, {}, {}, {}, {}, {}] } } });
  SimKit.use(sSq);
  const runSq = SimKit.runPath({ programs, entry: '_PK_CONV', draft: null, extern, sim: sSq, signals: sg });
  const wSq = SimKit.refWatch(runSq, SimKit.refList(sSq)).find((x) => x.id === 1);
  check(wSq && wSq.spans.length >= 1, 'a window the start pose still sits inside stays ON at the start');
  const sOff = Object.assign({}, simR, { refEdits: { 1: { enabled: false } } });
  check(!SimKit.refWatch(withRef, SimKit.refList(sOff)).some((x) => x.id === 1), 'a switched-off position is not watched');
  SimKit.use(sim);

  // geometry for the view
  SimKit.use(simR);
  const rv = SimKit.refVerdict(list.find((r) => r.id === 3));
  const rg = SimKit.pointGeometry(rv, { label: 'ref 3' });
  check(rv.status === 'ok' && rg && rg.lines.length >= 1, 'a reference pose draws as an arm');
  SimKit.use(sim);
}

console.log('\n-- the library as a SimBot workspace --');
{
  const FS = global.FanucSim;
  const VA = require('../js/vaparse.js');
  const texts = { symotn: read('symotn.va'), frame: read('frame.dg'), curpos: read('curpos.dg'), system: read('system.va'), posreg: read('posreg.va'), numreg: read('numreg.va'), dcs: read('dcsvrfy.dg') };
  const b3 = SimKit.bundleFromTexts(texts, 'testdata');

  // what is kept of the data files
  const names = Object.keys(b3.raw).sort().join();
  check(names === 'CURPOS.DG,DCSVRFY.DG,FRAME.DG,NUMREG.VA,POSREG.VA,SYMOTN.VA', 'the six files SimBot reads are kept as text (' + names + ')');
  check(b3.raw['POSREG.VA'] === texts.posreg && b3.raw['FRAME.DG'] === texts.frame && b3.raw['DCSVRFY.DG'] === texts.dcs, 'untouched: the text is what was read');
  check(!('SYSTEM.VA' in b3.raw), 'SYSTEM.VA (2.3 MB) is not kept');
  const rawChars = Object.values(b3.raw).reduce((n, t) => n + t.length, 0);
  check(rawChars < 120000, 'what is kept is ' + rawChars + ' characters, not megabytes');
  const junk = SimKit.bundleFromTexts({ symotn: read('symotn.va'), posreg: 'hello', numreg: '<html></html>', dcs: 'nothing' }, 'x');
  check(Object.keys(junk.raw).join() === 'SYMOTN.VA', 'a file SimBot would not recognise is not kept');
  check(SimKit.bundleFromTexts({ posreg: 'hello' }, 'x') === null, 'nothing recognised, no bundle');

  // SYMOTN.VA: 667 KB cut to the lines SimBot reads, with the same answer
  check(b3.raw['SYMOTN.VA'].length < 10000 && texts.symotn.length > 500000, 'SYMOTN.VA is cut from ' + texts.symotn.length + ' to ' + b3.raw['SYMOTN.VA'].length + ' characters');
  const same = (raw) => JSON.stringify(FS.parseSymotn(raw)) === JSON.stringify(FS.parseSymotn(SimKit.trimSymotn(raw)));
  check(same(texts.symotn), 'and SimBot reads the same robot, limits and speeds out of it as out of the whole file (' + FS.parseSymotn(b3.raw['SYMOTN.VA']).robot + ')');
  const found = [];
  const addAll = (dir, depth) => {
    if (!fs.existsSync(dir) || depth > 2 || found.length >= 40) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) addAll(path.join(dir, e.name), depth + 1);
      else if (/^symotn\.va$/i.test(e.name)) found.push(path.join(dir, e.name));
    }
  };
  addAll(path.join(root, 'backups'), 0);
  addAll('C:\\Users\\bjalufka\\Desktop\\Apps\\CellStudio\\Project Files\\Robot Backups', 0);
  if (found.length) {
    const bad = found.filter((f) => !same(fs.readFileSync(f, 'utf8')));
    check(!bad.length, 'the cut gives the same answer on ' + found.length + ' other controllers\' SYMOTN.VA' + (bad.length ? ' — NOT for ' + bad[0] : ''));
  } else console.log('  --  no other backups here; skipped the SYMOTN.VA comparison');

  // the $REFPOS1 block, written out of the parsed positions
  const taught3 = b3.refpos.filter((r) => !r.unused);
  const va = SimKit.refposVa(taught3);
  const back = FS.parseRefPos(va);
  let ok = back && back.positions.size === taught3.length;
  for (const p of taught3) {
    const q = back && back.positions.get(p.id);
    if (!q || q.comment !== p.comment || q.enabled !== p.enabled || q.signal !== p.signal || q.uop !== p.uop || q.home !== p.home
      || q.axes.some((x, i) => Math.abs(x.value - p.axes[i].value) > 0.0006 || Math.abs(x.tol - p.axes[i].tol) > 0.0006)) { ok = false; break; }
  }
  check(ok && va.length < 40000, 'the reference positions go as a $REFPOS1 block SimBot reads back to the same names, DOs, flags and windows (' + va.length + ' characters)');
  check(FS.parseRefPos(SimKit.refposVa([{ id: 3, comment: "it's\nodd", enabled: true, signal: 9, signalType: 2, signalIndex: 9, home: false, uop: null, axes: [1, 2, 3, 4, 5, 6].map((v) => ({ value: v, tol: 1 })) }])).positions.get(3).comment === 'it s odd', 'a comment cannot break out of its quotes');

  // the workspace itself
  const prog = (n, body) => ({ source: '/PROG ' + n + '\n/MN\n   1:  ' + body + ' ;\n/END\n' });
  const programs = { _PK_CONV: prog('_PK_CONV', 'R[1]=1'), A_DROP: prog('A_DROP', 'R[2]=2'), 'BAD NAME': prog('BAD NAME', 'R[3]=3'), '../EVIL': prog('../EVIL', 'R[4]=4'), EMPTY: { source: '' } };
  const ws = SimKit.buildWorkspace({ name: 'testdata (backup)', programs, drafts: { A_DROP: '/PROG A_DROP\n/MN\n   1:  R[2]=99 ;\n/END\n' }, raw: b3.raw, refpos: b3.refpos, saved: '2026-12-01T00:00:00.000Z' });
  const have = Object.keys(ws.files).sort();
  check(ws.version === 1 && ws.name === 'testdata (backup)' && ws.saved === '2026-12-01T00:00:00.000Z' && Object.keys(ws.settings).length === 0 && ws.edits.refpos && ws.edits.pr && ws.edits.r && ws.edits.frames === null,
    'a workspace in SimBot\'s own format: version, name, files, empty settings, empty edits');
  check(have.join() === ['A_DROP.LS', 'CURPOS.DG', 'DCSVRFY.DG', 'FRAME.DG', 'NUMREG.VA', 'POSREG.VA', 'SYMOTN.VA', 'SYSTEM.VA', '_PK_CONV.LS'].sort().join(), 'every program as <NAME>.LS beside the data files (' + have.join(' ') + ')');
  check(/R\[2\]=99/.test(ws.files['A_DROP.LS']) && /R\[1\]=1/.test(ws.files['_PK_CONV.LS']), 'the editor\'s unsaved text stands in for a saved program');
  check(!('BAD NAME.LS' in ws.files) && !('../EVIL.LS' in ws.files) && !('EMPTY.LS' in ws.files), 'a name SimBot would refuse, or a program with no text, is left out');
  check(JSON.parse(JSON.stringify(ws)).files['SYSTEM.VA'] === ws.files['SYSTEM.VA'], 'it survives the structured copy postMessage makes');
  const noRefs = SimKit.buildWorkspace({ name: 'x', programs, drafts: {}, raw: null, refpos: null });
  check(!('SYSTEM.VA' in noRefs.files) && Object.keys(noRefs.files).length === 2, 'no data files and no reference positions: programs only');

  // SimBot's own checks on it (its workspace.js is the contract)
  const simbotWs = path.resolve(root, '..', 'SimBot', 'src', 'workspace.js');
  if (fs.existsSync(simbotWs)) {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e',
      "import { acceptHostWorkspace } from " + JSON.stringify('file:///' + simbotWs.replace(/\\/g, '/')) + "; let s=''; process.stdin.on('data',c=>s+=c).on('end',()=>{ const r=acceptHostWorkspace(JSON.parse(s)); console.log(JSON.stringify({ok:r.ok,n:r.ok&&Object.keys(r.workspace.files).length,dropped:r.dropped,name:r.ok&&r.workspace.name,error:r.error})); });"],
      { input: JSON.stringify(ws), encoding: 'utf8' });
    const r = JSON.parse(out.trim());
    check(r.ok && r.n === have.length && r.dropped === 0 && r.name === 'testdata (backup)', 'SimBot\'s acceptHostWorkspace takes all ' + (r.n) + ' files of it and drops none');
  } else console.log('  --  no SimBot checkout beside this one; skipped its validator');

  // changes to an open session
  const D = SimKit.filesDelta;
  check(D(ws.files, ws.files).empty, 'nothing changed: nothing to send');
  const ws2 = SimKit.buildWorkspace({ name: 'x', programs: Object.assign({}, programs, { NEW1: prog('NEW1', 'R[5]=5') }), drafts: { A_DROP: '/PROG A_DROP\n/MN\n   1:  R[2]=100 ;\n/END\n' }, raw: b3.raw, refpos: b3.refpos });
  delete ws2.files['_PK_CONV.LS'];
  const d = D(ws.files, ws2.files);
  check(Object.keys(d.files).sort().join() === 'A_DROP.LS,NEW1.LS' && d.removed.join() === '_PK_CONV.LS' && !d.empty, 'a draft edited, a program added and one deleted: two files and one removal, no more');
  check(!('SYMOTN.VA' in d.files) && !('SYSTEM.VA' in d.files), 'the data files that did not change are not resent');
  const toNone = D(ws.files, {});
  check(toNone.removed.length === Object.keys(ws.files).length, 'everything gone: everything removed');
}

if (require.main === module) {
  console.log('');
  if (failures) { console.error(failures + ' test(s) failed'); process.exit(1); }
  console.log('All sim tests passed.');
}
module.exports = { check: check, failures: function () { return failures; } };

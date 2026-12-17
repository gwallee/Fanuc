#!/usr/bin/env node
/* Sanity tests for the parser, analyzer, and explainer over the sample programs.
 * Run: node test/run-tests.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const P = require('../js/parser.js');
const A = require('../js/analyzer.js');
const X = require('../js/explain.js');
const L = require('../js/linter.js');
const FL = require('../js/flow.js');
const VA = require('../js/vaparse.js');
const AL = require('../js/alarms.js');

let failures = 0;
function check(cond, msg) {
  if (cond) console.log('  ok  ' + msg);
  else { failures++; console.error('FAIL  ' + msg); }
}

const samplesDir = path.join(__dirname, '..', 'samples');
const programs = {};
for (const f of fs.readdirSync(samplesDir).sort()) {
  if (!/\.ls$/i.test(f)) continue;
  const src = fs.readFileSync(path.join(samplesDir, f), 'utf8');
  const parsed = P.parseLS(src, f);
  programs[parsed.name] = { parsed, analysis: A.analyzeProgram(parsed), source: src };
}

console.log('\n-- parser --');
check(Object.keys(programs).length === 5, 'parsed 5 sample programs (' + Object.keys(programs).join(', ') + ')');
const main = programs.MAIN;
check(main && main.parsed.name === 'MAIN', 'MAIN /PROG header read');
check(main.parsed.attrs.COMMENT === 'Cell main - pick & place cycle', 'MAIN COMMENT attribute read');
check(main.parsed.lines.length === 34, 'MAIN has 34 body lines (got ' + main.parsed.lines.length + ')');
const l15 = main.parsed.lines.find(l => l.num === 15);
check(l15 && l15.motion === 'J' && /P\[1:home\]/.test(l15.text), 'line 15 recognized as J motion to P[1:home]');
check(main.parsed.positions.length === 1 && main.parsed.positions[0].name === 'home', 'MAIN /POS parsed: P[1:"home"]');
const homeG = main.parsed.positions[0].groups[0];
check(homeG.uf === 1 && homeG.ut === 1 && homeG.coords.X.value === 785.0, 'home position UF/UT/X parsed');
check(programs.PICK.parsed.positions.length === 2, 'PICK has 2 positions');

// fileLine + applyLineEdits: the find/replace path writes edited rows back
// into the listing by the file line each parsed line started on.
const flSrc = '/PROG FL\r\n/MN\r\n   1:L P[1] R[30:Spd]mm/sec FINE ;\r\n   2:  R[30:Spd]=R[31] ;\r\n   3:  CALL VERY_LONG_PROGRAM_NAME(1,2,\r\n    :  3,4) ;\r\n   4:  !end ;\r\n/POS\r\n/END';
const fl = P.parseLS(flSrc, 'FL.LS');
check(fl.lines.map(l => l.fileLine).join(',') === '3,4,5,7', 'body lines record their file line (got ' + fl.lines.map(l => l.fileLine).join(',') + ')');
check(fl.lines[2].raw.split('\n').length === 2, 'a wrapped instruction keeps both raw rows');
const flOut = P.applyLineEdits(flSrc, [
  { fileLine: 3, count: 1, text: '   1:L P[1] 1500mm/sec FINE ;' },
  { fileLine: 5, count: 2, text: '   3:  CALL SHORT ;' }
]);
check(flOut.split('\r\n').length === 8 && /\r\n/.test(flOut), 'edits keep CRLF endings and shrink the wrapped row (got ' + flOut.split('\r\n').length + ' rows)');
const flP = P.parseLS(flOut, 'FL.LS');
check(flP.lines[0].text === 'P[1] 1500mm/sec FINE' && flP.lines[2].text === 'CALL SHORT' && flP.lines[3].fileLine === 6, 'edited listing re-parses with the rows below shifted up');
check(programs.GRIPPER.parsed.positions.length === 0, 'GRIPPER has no /POS section');

console.log('\n-- analyzer --');
const ma = main.analysis;
check(ma.calls.length === 4, 'MAIN makes 4 calls (GRIPPER, PICK, PLACE, PALLET) (got ' + ma.calls.length + ')');
check(ma.calls.filter(c => c.target === 'GRIPPER').length === 1, 'MAIN calls GRIPPER once');
check(ma.registers[1] && ma.registers[1].label === 'part count', 'R[1] label captured ("part count")');
check(ma.registers[1].writes.length >= 2 && ma.registers[1].reads.length >= 1, 'R[1] has both writes and reads');
check(ma.io['DO[104]'] && ma.io['DO[104]'].writes.length === 2, 'DO[104] written twice (ON/OFF)');
check(ma.io['DI[101]'] && ma.io['DI[101]'].reads.length === 1, 'DI[101] read once (WAIT)');
check(ma.io['GI[1]'] && ma.io['GI[1]'].reads.length === 1, 'GI[1] read (not counted as write)');
check(ma.labels[10] && ma.labels[10].defLine === 17 && ma.labels[10].jumps.includes(24), 'LBL[10] def line 17, jumped from 24');
check(ma.loops.length === 1 && ma.loops[0].label === 10, 'main cycle loop detected (JMP back to LBL[10])');
check(ma.motions.J === 2, 'MAIN has 2 joint moves');
check(ma.timers[1] && ma.timers[1].writes.length >= 2, 'TIMER[1] START/STOP/RESET counted as writes');

// write/read classification on PLACE line 8: PR[20,1]=R[11:col]*90
const pa = programs.PLACE.analysis;
check(pa.posRegs[20] && pa.posRegs[20].writes.length >= 3, 'PR[20] written (incl. component writes)');
check(pa.registers[11] && pa.registers[11].reads.length >= 1, 'R[11] read on right-hand side');

// A motion line's trailing TB/DB trigger or Skip,LBL,PR=LPOS has the only '='
// on the line; the speed register and the destination PR left of it are reads.
const wrSrc = [
  '/PROG WR', '/MN',
  '   1:L PR[55:Meas] R[207:ScanSpd]mm/sec FINE Tool_Offset Skip,LBL[217],PR[49:Edge]=LPOS ;',
  '   2:J P[1] R[31:Speed-J]% CNT50 TB 0.5sec,DO[101]=ON ;',
  '   3:  IF R[31:Speed-J]=75,JMP LBL[1] ;',
  '   4:  SELECT R[31]=1,CALL A ;',
  '   5:  R[31:Speed-J]=R[31:Speed-J]+1 ;',
  '   6:  GO[1]=R[31] ;',
  '   7:  IF (R[31:Speed-J]<10),R[31:Speed-J]=(10) ;',
  '   8:  IF ((R[31]=1) AND (DI[1]=ON)),DO[102]=(ON) ;',
  '   9:  IF (R[31]=1),JMP LBL[1] ;',
  '/POS', '/END'
].join('\n');
const wrA = A.analyzeProgram(P.parseLS(wrSrc, 'WR.LS'));
check(wrA.registers[207].writes.length === 0 && wrA.registers[207].reads.length === 1, 'speed register on a Skip,PR=LPOS line is a read');
check(wrA.posRegs[55].writes.length === 0 && wrA.posRegs[49].writes.length === 1, 'Skip line: destination PR read, PR=LPOS written');
check(wrA.registers[31].writes.join(',') === '5,7', 'R[31]: written by R[31]=... and by the IF (...),R[31]=(10) action (got ' + wrA.registers[31].writes.join(',') + ')');
check(wrA.registers[31].reads.length === 8, 'R[31]: TB, IF, SELECT, RHS, GO[1]= and IF-condition uses are reads (got ' + wrA.registers[31].reads.length + ')');
check(wrA.io['DO[101]'].writes.length === 1 && wrA.io['GO[1]'].writes.length === 1, 'DO[101] in TB trigger and GO[1] target are writes');
check(wrA.io['DO[102]'].writes.length === 1 && wrA.io['DI[1]'].reads.length === 1, 'IF (nested cond),DO[102]=(ON): DO written, DI read');

console.log('\n-- call graph --');
const graph = A.buildCallGraph(programs);
check(graph.calledBy.PICK.includes('MAIN'), 'PICK calledBy MAIN');
check(graph.calledBy.GRIPPER.sort().join(',') === 'MAIN,PICK,PLACE', 'GRIPPER called by MAIN, PICK, PLACE');
check(A.roots(graph).join(',') === 'MAIN', 'MAIN is the only root');
check(Object.keys(graph.unresolved).length === 0, 'no unresolved calls in sample cell');

console.log('\n-- global xref --');
const xref = A.buildGlobalXref(programs);
check(xref.registers[10] && xref.registers[10].refs.some(r => r.prog === 'MAIN') && xref.registers[10].refs.some(r => r.prog === 'PALLET'),
  'R[10] cross-referenced in MAIN and PALLET');
check(xref.io['RO[1]'] && xref.io['RO[1]'].label === 'gripper close', 'RO[1] label propagated to global xref');

console.log('\n-- explainer --');
const ex = n => X.explainLine(main.parsed.lines.find(l => l.num === n));
check(/Joint move .*P\[1\].*100% of max joint speed.*stop exactly/.test(ex(15)), 'motion line explained: ' + ex(15));
check(/Call subprogram PICK/.test(ex(19)), 'CALL explained: ' + ex(19));
check(/If R\[1\].*less than.*R\[2\].*jump to label 10/.test(ex(24)), 'IF/JMP explained: ' + ex(24));
check(/Turn digital output DO\[104\].*ON/.test(ex(16)), 'DO=ON explained: ' + ex(16));
check(/Pulse DO\[105\].*1\.0 s/.test(ex(29)), 'PULSE explained: ' + ex(29));
check(/Wait here until digital input DI\[101\].*timeout.*label 900/i.test(ex(18)), 'WAIT+TIMEOUT explained: ' + ex(18));
check(/Comment:/.test(ex(2)), 'comment line explained');
const offLine = programs.PLACE.parsed.lines.find(l => l.num === 11);
check(/Linear move .*300 mm\/sec.*offset by PR\[20\]/.test(X.explainLine(offLine)), 'Offset,PR explained: ' + X.explainLine(offLine));

console.log('\n-- jump reference forms --');
check(main.analysis.labels[900] && main.analysis.labels[900].jumps.includes(18),
  'TIMEOUT,LBL[900] counted as a jump reference to LBL[900]');

console.log('\n-- linter --');
// Broken fixture: jump to missing label, duplicate label, unlabeled R/DO on
// active lines, a commented-out use that must NOT count, unreachable code.
const badSrc = `/PROG BAD
/MN
   1:  R[50]=1 ;
   2:  !R[60]=1 ;
   3:  DO[999]=ON ;
   4:  JMP LBL[77] ;
   5:  R[50]=2 ;
   6:  LBL[5] ;
   7:  CALL NOWHERE ;
   8:  LBL[5] ;
   9:  END ;
/END
`;
const badParsed = P.parseLS(badSrc, 'BAD.LS');
const lib2 = Object.assign({}, programs, { BAD: { parsed: badParsed, analysis: A.analyzeProgram(badParsed), source: badSrc } });
const g2 = A.buildCallGraph(lib2);
const x2 = A.buildGlobalXref(lib2);
const findings = L.lint(lib2, g2, x2);
const byRule = r => findings.filter(f => f.rule === r);
check(byRule('jump-to-missing-label').some(f => f.refs.some(r => r.prog === 'BAD' && r.line === 4)),
  'error: JMP LBL[77] with no LBL[77] defined');
check(byRule('duplicate-label').some(f => f.message.includes('LBL[5]')), 'error: LBL[5] defined twice');
check(byRule('unlabeled-register').some(f => f.message.startsWith('R[50]')), 'warn: R[50] used without a label');
check(!byRule('unlabeled-register').some(f => f.message.startsWith('R[60]')),
  'commented-out !R[60] is NOT reported (comment lines ignored)');
check(byRule('unlabeled-io').some(f => f.message.startsWith('DO[999]')), 'warn: DO[999] used without an I/O comment');
{
  const px = A.buildProgramXref(lib2, g2);
  check(px.PICK.inLibrary && px.PICK.refs.some(r => r.prog === 'MAIN' && r.line === 19 && r.kind === 'CALL'), 'program xref: PICK called at MAIN:19');
  check(px.GRIPPER.refs.length > new Set(px.GRIPPER.refs.map(r => r.prog)).size, 'program xref: every call site kept, not one per caller');
  check(px.MAIN.inLibrary && px.MAIN.refs.length === 0, 'program xref: MAIN listed with no callers');
  check(!px.NOWHERE.inLibrary && px.NOWHERE.refs[0].prog === 'BAD' && px.NOWHERE.refs[0].line === 7, 'program xref: missing NOWHERE listed with its call site');
}
check(byRule('call-missing-program').some(f => f.message.includes('NOWHERE')), 'warn: CALL NOWHERE not in library');
// A missing callee only the controller's own programs call is marked, so the
// page can leave it out: SV_ADJST (a FANUC macro in testdata) calls ACSET,
// KAREL with no .LS to import. One own caller and the mark is gone.
{
  const own = n => /^(?:A_|_)/i.test(n);
  const svSrc = fs.readFileSync(path.join(__dirname, '..', 'testdata', 'sv_adjst.ls'), 'latin1');
  const mk = src => { const p = P.parseLS(src, 'X.LS'); return { parsed: p, analysis: A.analyzeProgram(p), source: src }; };
  const lintOf = lib => L.lint(lib, A.buildCallGraph(lib), A.buildGlobalXref(lib), null, { isOwn: own })
    .filter(f => f.rule === 'call-missing-program');
  const furn = { SV_ADJST: mk(svSrc), BAD: lib2.BAD };
  const f1 = lintOf(furn);
  check(f1.length === 2 && f1.every(f => f.furnitureOnly === true), 'missing callees of controller programs only (ACSET, NOWHERE) are marked furnitureOnly');
  const mixed = Object.assign({}, furn, {
    _MINE: mk('/PROG _MINE\n/MN\n   1:  CALL ACSET(1,2) ;\n   2:  CALL _GONE ;\n/END\n')
  });
  const f2 = lintOf(mixed);
  const acset = f2.find(f => f.message.includes('ACSET')), gone = f2.find(f => f.message.includes('_GONE'));
  check(acset && !acset.furnitureOnly && acset.refs.length === 2, 'an own program calling ACSET too keeps the warning, with both callers');
  check(gone && !gone.furnitureOnly, 'a missing callee of an own program is never marked');
  check(!byRule('call-missing-program').some(f => 'furnitureOnly' in f), 'without opts.isOwn nothing is marked');
}
check(byRule('unreachable-code').some(f => f.refs.some(r => r.prog === 'BAD' && r.line === 5)),
  'warn: line 5 unreachable after unconditional JMP');
const cleanFindings = L.lint(programs, A.buildCallGraph(programs), A.buildGlobalXref(programs));
check(!cleanFindings.some(f => f.severity === 'error'), 'sample cell has no errors');

console.log('\n-- handshake without motion --');
const hsSrc = `/PROG HS
/MN
   1:  DO[20:station start]=ON ;
   2:  WAIT DI[21:station done]=ON ;
   3:  DO[20:station start]=ON ;
   4:J P[1:over there] 100% FINE ;
   5:  WAIT DI[21:station done]=ON ;
   6:  DO[22:next]=ON ;
   7:  CALL GRIPPER(1) ;
   8:  WAIT DI[23:ready]=ON ;
   9:  DO[24:sig]=ON ;
  10:  LBL[5] ;
  11:  WAIT DI[25:in]=ON ;
  12:  RO[1:clamp]=ON ;
  13:  WAIT RI[1:clamped]=ON ;
/END
`;
const hsParsed = P.parseLS(hsSrc, 'HS.LS');
const hsLib = Object.assign({}, programs, { HS: { parsed: hsParsed, analysis: A.analyzeProgram(hsParsed), source: hsSrc } });
const hsFindings = L.lint(hsLib, A.buildCallGraph(hsLib), A.buildGlobalXref(hsLib)).filter(f => f.rule === 'handshake-without-motion');
const hsAt = line => hsFindings.some(f => f.refs.some(r => r.prog === 'HS' && r.line === line));
check(hsAt(2), 'flagged: DO=ON at 1 → WAIT DI at 2 with nothing between');
check(!hsAt(5), 'NOT flagged: motion between DO=ON (3) and WAIT (5)');
check(!hsAt(8), 'NOT flagged: CALL between DO=ON (6) and WAIT (8) — the call may move');
check(!hsAt(11), 'NOT flagged: LBL between DO=ON (9) and WAIT (11) — merge point');
check(!hsAt(13), 'NOT flagged: RO (gripper valve) is exempt, only DO handshakes checked');
check(hsFindings.some(f => f.refs.some(r => r.prog === 'PALLET')),
  'sample PALLET flagged: DO[120]=ON → WAIT DI[121] with only a MESSAGE between');

console.log('\n-- flow --');
const flow = FL.buildFlow(main.parsed);
check(flow.blocks.length >= 5, 'MAIN splits into blocks (' + flow.blocks.length + ')');
const lbl10Block = flow.blocks.find(b => b.labelNum === 10);
check(!!lbl10Block, 'LBL[10] starts its own block');
const backEdge = flow.edges.find(e => e.kind === 'cond' && e.to === lbl10Block.idx && e.fromLine === 24);
check(!!backEdge, 'conditional back-edge from line 24 to the LBL[10] block (the cycle loop)');
const endBlock = flow.blocks.find(b => b.lastActive && /^END/.test(b.lastActive.text));
check(endBlock && !flow.edges.some(e => e.kind === 'fall' && e.from === endBlock.idx),
  'no fallthrough out of the END block');
const order = FL.callOrder(programs, A.buildCallGraph(programs), 'MAIN');
check(order[0].name === 'MAIN' && order[1].name === 'GRIPPER' && order[2].name === 'PICK',
  'call order: MAIN → GRIPPER → PICK … (' + order.slice(0, 4).map(r => r.name).join(' → ') + ')');
check(order.find(r => r.name === 'PICK').seq === '1.2', 'PICK is sequence 1.2');

console.log('\n-- real-backup constructs --');
const rbSrc = `/PROG RB
/MN
   1:  DO[60:OFF:Jogged]=($MOR_GRP[1].$JOGGED) ;
   2:  F[8:OFF:Task Rdy]=(OFF) ;
   3:  IF (F[8:OFF:Task Rdy]),JMP LBL[R[8]] ;
   4:  PR[6,1:*Transit]=(-93) ;
   5:  UFRAME_NUM=R[20:*RackNum] ;
   6:  R[R[199]]=0 ;
   7:  COL GUARD ADJUST 100 ;
   8:  OFFSET CONDITION PR[60:User Offset] ;
   9:  PAYLOAD[R[6]] ;
  10:  JMP LBL[100] ;
  11:   ;
  12:  LBL[100] ;
  13:  END ;
/END
`;
const rbParsed = P.parseLS(rbSrc, 'RB.LS');
const rbA = A.analyzeProgram(rbParsed);
check(rbA.io['DO[60]'].label === 'Jogged', 'IO label strips live-state prefix ("OFF:") → "' + rbA.io['DO[60]'].label + '"');
const rbEx = n => X.explainLine(rbParsed.lines.find(l => l.num === n));
const rbChecks = [
  [1, /Set digital output DO\[60\].*mixed logic/],
  [2, /Turn flag F\[8\] \("Task Rdy"\) OFF/],
  [3, /jump to the label whose number is in R\[8\]/],
  [4, /X component of PR\[6\] \("\*Transit"\)/],
  [5, /user frame whose number is R\[20\]/],
  [6, /register whose number is in R\[199\]/],
  [7, /collision-guard sensitivity to 100%/],
  [8, /offset condition.*PR\[60\]/],
  [9, /payload schedule whose number is in R\[6\]/]
];
rbChecks.forEach(([n, re]) => check(re.test(rbEx(n)), 'line ' + n + ' explained: ' + rbEx(n)));
const rbLib = { RB: { parsed: rbParsed, analysis: rbA, source: rbSrc } };
const rbFind = L.lint(rbLib, A.buildCallGraph(rbLib), A.buildGlobalXref(rbLib));
check(!rbFind.some(f => f.rule === 'unreachable-code'), 'blank line + LBL after JMP not flagged unreachable');

console.log('\n-- VERSION.DG robot info and options --');
const versionText = fs.readFileSync(path.join(__dirname, '..', 'testdata', 'version.dg'), 'utf8');
const robotVersion = VA.parseVersion(versionText);
check(robotVersion.model === 'R-1000iA/80F' && robotVersion.robotNumber === 'F333543' &&
  robotVersion.software === 'HandlingTool' && robotVersion.version === 'V9.40526',
  'real backup reports model, robot number, application and software version');
check(robotVersion.fields.some(f => f.name === 'Controller ID' && f.value === '6733557') &&
  robotVersion.fields.some(f => f.name === 'S/W Serial No.' && f.value === '7579620001') &&
  robotVersion.fields.some(f => f.name === 'DCS' && f.value === 'V4.5.15'),
  'controller identifiers and firmware details retain the report values');
check(robotVersion.options.length === 164 && robotVersion.options.some(o => o.code === 'R784' && o.name === 'Ethernet/IP Adapter') &&
  robotVersion.options.some(o => o.code === 'OPCU' && o.name === 'OPC-UA'),
  'all 164 installed features include numeric and alphabetic order codes');
const summaryVersion = VA.parseVersion(P.unwrapMd(fs.readFileSync(path.join(__dirname, '..', 'testdata', 'summary.dg'), 'utf8')));
check(JSON.stringify(summaryVersion) === JSON.stringify(robotVersion), 'HTML SUMMARY.DG yields the same robot info as VERSION.DG');
const demoVersion = VA.parseVersion('F Number: F123\r\nCONFIG::\r\nFEATURE: ORD NO:\r\nKAREL Run-Time Env J539\r\nKAREL Run-Time Env J539\r\nCONFIG2::\r\nDEMO. FEATURE: ORD NO:\r\nMath Function J593\r\nMOTOR::\r\nMotor diagnostic ABCD\r\nSERVO::\r\nServo diagnostic R999\r\n');
check(demoVersion.options.length === 1 && demoVersion.options[0].code === 'J539' &&
  demoVersion.demoOptions.length === 1 && demoVersion.demoOptions[0].code === 'J593',
  'demo features and later diagnostic sections never enter installed options; duplicate codes collapse');
check(VA.parseVersion('F Number: F123').options === null && VA.parseVersion('CONFIG::\nFEATURE: ORD NO:\nCONFIG2::').options.length === 0,
  'missing options report differs from a reported empty list');
check(VA.parseVersion('not a version report').fields.length === 0 && VA.parseVersion('').robotNumber === '',
  'unrecognized reports invent no robot info');
check(VA.parseVersion('VERSION INFORMATION::\nSOFTWARE: ID:\nHandlingTool 7DF5/83\nRobot No.: F123\n').software === 'HandlingTool',
  'application is available from the software table when the report preamble is absent');

console.log('\n-- ERRALL.LS parser --');
const errText = fs.readFileSync(path.join(__dirname, '..', 'testdata', 'errall.ls'), 'latin1');
const errs = VA.parseErrall(errText);
check(errs.length === 100, '100 error entries parsed (got ' + errs.length + ')');
check(errs[0].seq === 4428 && errs[0].code === 'SRVO-003' && errs[0].severity === 'SERVO' && errs[0].active === true,
  'first (newest) entry: ' + errs[0].code + ' "' + errs[0].text + '" [' + errs[0].severity + '] active=' + errs[0].active);
const reset = errs.find(e => e.code === null);
check(reset && /R E S E T/.test(reset.text), 'RESET rows (no alarm code) parsed');
const lidpickStyle = VA.parseErrall('4697\" 28-AUG-26 15:34:24 \" ASBN-009 on line 76, column 12                    \" \" ASBN-092 Undefined instruction   \" WARN   00000000\"    \"');
check(lidpickStyle.length === 1 && lidpickStyle[0].code === 'ASBN-009' && /line 76/.test(lidpickStyle[0].text), 'ASBN load-error row parsed');

console.log('\n-- file line → program line mapping --');
const mapSrc = ['/PROG X', '/ATTR', 'COMMENT = "t";', '/MN', '   1:  LBL[1] ;', '   2:  J MP LBL[620] ;', '   3:  END ;', '/END', ''].join('\n');
check(P.mapFileLine(mapSrc, 6).progLine === 2 && /J MP/.test(P.mapFileLine(mapSrc, 6).raw), 'file line 6 → program line 2 (the broken JMP)');
check(P.mapFileLine(mapSrc, 3).progLine === null, 'file line 3 is header — no program line');
check(P.mapFileLine(mapSrc, 999) === null, 'out-of-range file line → null');

console.log('\n-- padded label indices: LBL[ 610 ] --');
const padSrc = `/PROG PAD
/MN
   1:  IF (GI[3:1030:Meas Dist]>(R[222:Lsr2BtmTL Offs]+25)),JMP LBL[610] ;
   2:  JMP LBL[620] ;
   3:  LBL[ 610] ;
   4:  JMP LBL[999] ;
   5:  LBL[620] ;
   6:  JMP LBL[  999 ] ;
   7:  LBL[999] ;
/END
`;
const padParsed = P.parseLS(padSrc, 'PAD.LS');
const padA = A.analyzeProgram(padParsed);
check(padA.labels[610] && padA.labels[610].defLine === 3, 'LBL[ 610] with padding recognized as a definition');
check(padA.labels[999] && padA.labels[999].jumps.length === 2, 'JMP LBL[  999 ] padded reference counted');
const padLib = { PAD: { parsed: padParsed, analysis: padA, source: padSrc } };
const padFindings = L.lint(padLib, A.buildCallGraph(padLib), A.buildGlobalXref(padLib));
check(!padFindings.some(f => f.rule === 'jump-to-missing-label'),
  'no false "jump to missing label" for padded definitions');
const padFlow = FL.buildFlow(padParsed);
check(padFlow.blocks.some(b => b.labelNum === 610), 'flow block created for the padded label');
check(!padFlow.edges.some(e => e.missing), 'no missing-label edges in flow');
check(/Label 610/.test(X.explainLine(padParsed.lines.find(l => l.num === 3))), 'padded label explained');

console.log('\n-- iPendant HTML-wrapped programs (HTTP fetch) --');
const wrapped = `<html>
<head>
<meta http-equiv="Cache-Control" content="no-cache">
<title> LIDPICK (robot) Homepage </title>
<script language=javascript>
var appConf = [{page: "vsfrmn.stm", width: 1070, height: 960}];
</script>
</head>
<BODY bgcolor= #FFF9e3>
<strong>Hostname: LIDPICK<br>File Name: /MD/_PL_TRASH.LS<br></strong>
<A HREF="../">Home Page</A>
<PRE>
<XMP>
/PROG  _PL_TRASH
/ATTR
COMMENT\t\t= "Place Box Lid";
/MN
   1:  !*******PLACE LID AT TRASH******* ;
   2:  LBL[100] ;
   3:  IF (F[101:OFF:Sys Checks]),CALL _SYS_CHECKS ;
   4:J PR[51:Trash Appr] R[204:LidSpd-J]% CNT100    ;
/POS
/END

</XMP></PRE>
</BODY>
</HTML>`;
const unwrapped = P.unwrapMd(wrapped);
check(unwrapped.trim().startsWith('/PROG') && unwrapped.includes('/END'), 'HTML wrapper stripped to the bare listing');
check(!/[<>]/.test(unwrapped.replace(/<>/g, '')), 'no HTML tags left in the source');
const wp = P.parseLS(wrapped, '_PL_TRASH.LS');
check(wp.name === '_PL_TRASH' && wp.lines.length === 4, 'wrapped program parses (' + wp.lines.length + ' lines)');
check(wp.source.trim().startsWith('/PROG'), 'parsed.source is the CLEAN listing — safe to edit and send back');
check(P.unwrapMd('/PROG X\n/MN\n   1:  END ;\n/END\n').startsWith('/PROG'), 'clean listings pass through untouched');
check(P.unwrapMd("[1] = 5  'x'\n") === "[1] = 5  'x'\n", 'non-program VA content passes through untouched');

/* .VA / .DG pages carry no inner <XMP> — the content sits in <PRE> alone, and
 * <PRE> escapes what <XMP> keeps literal. */
const preOnly = `<html>
<BODY>
<strong>File Name: /MD/NUMREG.VA<br></strong>
<A HREF="../">Home Page</A>
<PRE>
[*NUMREG*]$NUMREG  Storage: CMOS  Access: RW  : ARRAY[200] OF Register
  [1] = 25  'count &lt; max'
  [2] = 0  'R&amp;D'
</PRE>
</BODY>
</HTML>`;
const preUn = P.unwrapMd(preOnly);
check(preUn.trim().startsWith('[*NUMREG*]'), 'PRE-wrapped variable page stripped to the bare listing');
check(!/<\/?(html|body|strong|a|pre)\b/i.test(preUn), 'no HTML tags left in a PRE-wrapped page');
check(preUn.includes("'count < max'") && preUn.includes("'R&D'"), 'PRE entities decoded back to the controller\'s own text');

console.log('\n-- comments must never read as instructions --');
const cmSrc = `/PROG CM
/MN
   1:  WAIT DI[5:OFF:Run Task]=OFF ;
   2:  IF ((DI[5:OFF:Run Task] AND GI[1:0:Manual Task ID]>0) OR DI[4:OFF:Request to Enter]),JMP LBL[150] ;
   3:  DO[6:call the operator]=ON ;
   4:  LBL[150] ;
   5:  IF (R[2:Manual Task ID]=10),CALL _RECOVER ;
   6:  RUN _BGLOGIC ;
/END
`;
const cmParsed = P.parseLS(cmSrc, 'CM.LS');
const cmA = A.analyzeProgram(cmParsed);
check(cmA.calls.length === 2, 'only the real CALL and RUN found (got ' + cmA.calls.map(c => c.kind + ' ' + c.target).join(', ') + ')');
check(!cmA.calls.some(c => c.target === 'TASK'), '"Run Task" I/O comment not read as RUN TASK');
check(!cmA.calls.some(c => c.target === 'THE'), '"call the operator" comment not read as CALL');
check(cmA.calls.some(c => c.target === '_RECOVER') && cmA.calls.some(c => c.target === '_BGLOGIC'), 'real targets kept');
const cmFlow = FL.buildFlow(cmParsed);
check(!cmFlow.blocks.some(b => b.calls.includes('TASK')), 'flow blocks also ignore comment text');

console.log('\n-- IOSTATE.DG parser --');
const ios = VA.parseIOState('IO STATUS::\n\nDIN[   1]  ON  Auto Mode\nDIN[   2] OFF  Start\nDOUT[ 104] OFF  \nFLG[   8] OFF  Task Rdy                  FLG[ 520] OFF                          \nGIN[   1]  0  Task ID\n');
check(ios.length === 6, '6 points parsed (got ' + ios.length + ')');
check(ios[0].type === 'DI' && ios[0].index === 1 && ios[0].state === 'ON' && ios[0].comment === 'Auto Mode', 'DIN[1] → DI[1] ON "Auto Mode"');
check(ios[2].type === 'DO' && ios[2].comment === '', 'uncommented DOUT parsed with empty comment');
const flg = ios.filter(p => p.type === 'F');
check(flg.length === 2 && flg[0].comment === 'Task Rdy' && flg[1].comment === '', 'two-column FLG line split correctly');
check(ios[5].type === 'GI' && ios[5].state === '0' && ios[5].comment === 'Task ID', 'group input with numeric value parsed');

console.log('\n-- POSREG.VA parser --');
const prText = fs.readFileSync(path.join(__dirname, '..', 'testdata', 'posreg.va'), 'latin1');
const prsAll = VA.parsePosreg(prText);
const prHome = prsAll.find(r => r.index === 1 && r.group === 1);
check(prHome && prHome.comment === 'Home' && prHome.rep === 'joint' && prHome.coords.J2 === -60, 'PR[1] "Home" joint form parsed (J2=' + (prHome && prHome.coords.J2) + ')');
const pr20 = prsAll.find(r => r.index === 20 && r.group === 1);
check(pr20 && pr20.rep === 'cartesian' && pr20.coords.X === 17.764 && pr20.config === 'F U T, 0, 0, 0', 'PR[20] cartesian form with Config on its own line parsed');
const pr7 = prsAll.find(r => r.index === 7 && r.group === 1);
check(pr7 && pr7.rep === 'uninitialized', 'uninitialized PR[7] recognized');
check(VA.posregValueStr(prHome).startsWith('J1 '), 'compact value string: ' + VA.posregValueStr(prHome));

// the Code tab's hover text for PR[n] / R[n] tokens, from the same entries
const pr30 = prsAll.find(r => r.index === 30 && r.group === 1);
check(VA.posregHover(pr30) === 'PR[30] *Conv PKPL · X 1755.5  Y -1241.1  Z -794.9  W 0.7  P -1.1  R -60.4 · F U T, 0, 0, 0',
  'PR hover: index, name, xyzwpr, config (' + VA.posregHover(pr30) + ')');
check(VA.posregHover(pr30, ['UF7/UT1 ok', '']) === VA.posregHover(pr30) + ' · UF7/UT1 ok', 'PR hover appends each reach verdict, skipping empty ones');
check(VA.posregHover(prHome) === 'PR[1] Home · ' + VA.posregValueStr(prHome), 'a joint PR hover shows J1..J6 and no config');
check(VA.posregHover(pr7) === 'PR[7] · uninitialized', 'an uninitialized PR says so (' + VA.posregHover(pr7) + ')');
check(VA.posregHover({ group: 2, index: 3, comment: 'rail', rep: 'joint', coords: { J1: 100 } }) === 'PR[3] GP2 rail · J1 100.0', 'a group >1 PR is marked GP');
check(VA.numregHover({ index: 122, value: 48, comment: 'Grease Diameter' }) === 'R[122] = 48 Grease Diameter' && VA.numregHover({ index: 5, value: 1.5, comment: '' }) === 'R[5] = 1.5',
  'R hover: "R[122] = 48 Grease Diameter", no trailing space without a comment');
console.log('  (' + prsAll.length + ' entries parsed from the real backup, ' + prsAll.filter(r => r.rep !== 'uninitialized').length + ' initialized)');

/* How many PRs a controller has is set at cold start ($MAXPREGNUM), so the
 * same robot reads 100 one week and 300 the next. Every one of them has to
 * come out — and the comment array the file ends with ($EXPPREGCMT, printed
 * as single-index [n] rows) must not be read as position registers of its
 * own, or a 300-PR table would come back 600 rows long. */
const big = ['<html><BODY><A HREF="../">Home Page</A>', '<PRE>',
  '[*POSREG*]$POSREG  Storage: SHADOW  Access: RW  : ARRAY[1,300] OF Position Reg'];
for (let i = 1; i <= 300; i++) {
  big.push(i === 1
    ? "    [1,1] =   'Home'   Group: 1\n  J1 =     0.000 deg   J2 =   -45.000 deg   J3 =    30.000 deg"
    : "    [1," + i + "] =   '' Uninitialized");
}
big.push('', '[*POSREG*]$MAXPREGNUM  Storage: CMOS  Access: RW  : INTEGER = 300', '',
  '[*POSREG*]$EXPPREGCMT  Storage: SHADOW  Access: RW  : ARRAY[300] OF STRING[16]');
for (let i = 1; i <= 300; i++) big.push('  [' + i + '] = Uninitialized');
big.push('</PRE>', '</BODY></HTML>');
const grown = VA.parsePosreg(P.unwrapMd(big.join('\n')));
check(grown.length === 300, 'a grown PR table lists every register (' + grown.length + ' of 300)');
check(grown[grown.length - 1].index === 300, 'the last PR is PR[300], not PR[100] (' + grown[grown.length - 1].index + ')');
check(grown.filter(r => r.group !== 1).length === 0, 'the trailing comment array is not read as position registers');

console.log('\n-- labeled but never used: posregs --');
const prExtern = { source: 'test', registers: [], io: [], posregs: [
  { group: 1, index: 199, comment: 'spare path', rep: 'joint', coords: {} },
  { group: 1, index: 20, comment: 'used one', rep: 'joint', coords: {} }
] };
// PR[20] is used by PLACE in the samples; PR[199] is not
const prFindings = L.lint(programs, A.buildCallGraph(programs), A.buildGlobalXref(programs), prExtern);
check(prFindings.some(f => f.rule === 'labeled-never-used-posreg' && f.message.includes('PR[199]')), 'PR[199] "spare path" flagged');
check(!prFindings.some(f => f.rule === 'labeled-never-used-posreg' && f.message.includes('PR[20]')), 'PR[20] not flagged (used in PLACE)');

console.log('\n-- VA parser --');
const regs = VA.parseNumreg("  [1] = 25  'part count'\n  [2] = 1.5  ''\n  [3] = -4  'offset'\n");
check(regs.length === 3 && regs[0].value === 25 && regs[0].comment === 'part count', 'NUMREG.VA lines parsed');
check(regs[1].value === 1.5 && regs[1].comment === '', 'real value with empty comment parsed');
const ioc = VA.parseIOComments("DI[  1]  'door closed'\nDO[ 12]  ''\nRO[2] STATUS: ON 'gripper open'\njunk line\n");
check(ioc.length === 2 && ioc[0].type === 'DI' && ioc[0].comment === 'door closed', 'I/O comments parsed from config lines');
check(ioc[1].type === 'RO' && ioc[1].index === 2, 'unlabeled DO[12] skipped, RO[2] captured');

console.log('\n-- labeled but never used --');
const extern = {
  source: 'test',
  registers: [{ index: 1, comment: 'part count' }, { index: 77, comment: 'spare counter' }, { index: 78, comment: '' }],
  io: [{ type: 'DO', index: 104, comment: 'cell running' }, { type: 'DI', index: 555, comment: 'spare input' }]
};
const externFindings = L.lint(programs, A.buildCallGraph(programs), A.buildGlobalXref(programs), extern);
check(externFindings.some(f => f.rule === 'labeled-never-used-register' && f.message.includes('R[77]')),
  'R[77] "spare counter" flagged: labeled but never used');
check(!externFindings.some(f => f.rule === 'labeled-never-used-register' && f.message.includes('R[1]')),
  'R[1] not flagged (it is used)');
check(!externFindings.some(f => f.message.includes('R[78]')), 'unlabeled R[78] not flagged');
check(externFindings.some(f => f.rule === 'labeled-never-used-io' && f.message.includes('DI[555]')),
  'DI[555] "spare input" flagged: labeled but never used');
// UI/UO/SI/SO carry factory labels and belong to the PLC and the operator
// panel: never "labeled but unused", while DI/DO/GI/GO/F beside them still are.
{
  const panel = {
    source: 'test', registers: [],
    io: [{ type: 'UI', index: 1, comment: '*IMSTP' }, { type: 'UO', index: 1, comment: 'Cmd enabled' },
      { type: 'SI', index: 2, comment: 'Fault reset' }, { type: 'SO', index: 1, comment: 'Remote LED' },
      { type: 'GO', index: 9, comment: 'spare group' }, { type: 'F', index: 9, comment: 'spare flag' }]
  };
  const pf = L.lint(programs, A.buildCallGraph(programs), A.buildGlobalXref(programs), panel)
    .filter(f => f.rule === 'labeled-never-used-io').map(f => f.message.split(' ')[0]).sort().join(',');
  check(pf === 'F[9],GO[9]', 'labeled UI/UO/SI/SO are not reported as never used; GO/F still are (got ' + pf + ')');
}

console.log('\n-- flow ignore + handshake pass-through --');
const ignored = { GRIPPER: true };
const orderIg = FL.callOrder(programs, A.buildCallGraph(programs), 'MAIN', ignored);
check(!orderIg.some(r => r.name === 'GRIPPER'), 'GRIPPER hidden from call order when ignored');
check(orderIg.some(r => r.name === 'PICK') && orderIg.some(r => r.name === 'PALLET'), 'other programs still shown');
const ptSrc = `/PROG PT
/MN
   1:  DO[30:go]=ON ;
   2:  CALL _SET_OFFS ;
   3:  WAIT DI[31:done]=ON ;
/END
`;
const ptParsed = P.parseLS(ptSrc, 'PT.LS');
const ptLib = { PT: { parsed: ptParsed, analysis: A.analyzeProgram(ptParsed), source: ptSrc } };
const without = L.lint(ptLib, A.buildCallGraph(ptLib), A.buildGlobalXref(ptLib)).filter(f => f.rule === 'handshake-without-motion');
const withPT = L.lint(ptLib, A.buildCallGraph(ptLib), A.buildGlobalXref(ptLib), null, { passThroughCalls: { _SET_OFFS: true } }).filter(f => f.rule === 'handshake-without-motion');
check(without.length === 0, 'normally: CALL clears the handshake window (call may move)');
check(withPT.length === 1, 'with _SET_OFFS marked utility: handshake still flagged through the call');

console.log('\n-- call-order collapse --');
const allRows = FL.callOrder(programs, A.buildCallGraph(programs), 'MAIN');
const vis1 = FL.visibleRows(allRows, { '1.2': true });
check(vis1.some(r => r.seq === '1.2') && !vis1.some(r => r.seq === '1.2.1'),
  'collapsing 1.2 keeps the row but hides 1.2.x (' + allRows.length + ' → ' + vis1.length + ' rows)');
check(vis1.some(r => r.seq === '1.3'), 'sibling 1.3 stays visible');
check(vis1.find(r => r.seq === '1.2').hasChildren === true && vis1.find(r => r.seq === '1.1').hasChildren === false,
  'hasChildren computed (PICK yes, GRIPPER leaf no)');
const depth1 = FL.visibleRows(allRows, FL.collapseToDepth(allRows, 2));
check(depth1.every(r => r.depth <= 1), 'collapseToDepth(2) shows root + direct calls only');
check(FL.visibleRows(allRows, FL.collapseToDepth(allRows, 1)).length === 1, 'collapseToDepth(1) shows just the root');

console.log('\n-- side-by-side pairing --');
const D0 = require('../js/diff.js');
const sbs = D0.sideBySide(D0.diffLines('a\nb\nc', 'a\nX\nc\nd'));
check(sbs.length === 4, '4 rows (got ' + sbs.length + ')');
check(sbs[1].t === 'change' && sbs[1].a.text === 'b' && sbs[1].b.text === 'X', 'changed line paired b|X');
check(sbs[3].t === 'add' && sbs[3].a === null && sbs[3].b.text === 'd', 'added line has empty left cell');

console.log('\n-- diff --');
const D = require('../js/diff.js');
const ops = D.diffLines('a\nb\nc\nd', 'a\nX\nc\nd\ne');
check(ops.filter(o => o.t === '-').map(o => o.text).join() === 'b', 'diff: "b" removed');
check(ops.filter(o => o.t === '+').map(o => o.text).join() === 'X,e', 'diff: "X" and "e" added');
check(ops.filter(o => o.t === '=').length === 3, 'diff: 3 unchanged lines');
const oldMain = main.parsed && programs.MAIN.source;
const headerTouched = oldMain.replace(/MODIFIED\t= DATE [^;]*/, 'MODIFIED\t= DATE 26-08-28  TIME 01:02:03');
const bodyTouched = oldMain.replace('R[1:part count]=0', 'R[1:part count]=5');
const cmp = D.comparePrograms(
  { MAIN: oldMain, GONE: '/PROG GONE\n/MN\n   1:  END ;\n/END\n' },
  { MAIN: headerTouched, EXTRA: '/PROG EXTRA\n/MN\n   1:  END ;\n/END\n' }
);
check(cmp.headerOnly.includes('MAIN'), 'header-only change classified separately');
check(cmp.added.includes('EXTRA') && cmp.removed.includes('GONE'), 'added/removed programs detected');
const cmp2 = D.comparePrograms({ MAIN: oldMain }, { MAIN: bodyTouched });
check(cmp2.changed.length === 1 && cmp2.changed[0].adds === 1 && cmp2.changed[0].dels === 1,
  'real body change: 1 added + 1 removed line');

console.log('\n-- diff: ignore line numbers --');
check(D.stripLineNums('   1:  UTOOL_NUM=1 ;') === '  UTOOL_NUM=1 ;', 'line number prefix stripped, indentation kept');
check(D.stripLineNums('  10:  UTOOL_NUM=1 ;') === D.stripLineNums('   9:  UTOOL_NUM=1 ;'),
  'padding shift from 9 -> 10 normalizes away');
check(D.stripLineNums('/MN') === '/MN' && D.stripLineNums('P[1]{') === 'P[1]{',
  'section markers and /POS payload untouched');
// One line inserted at the top renumbers everything below it.
const before = '/MN\n   1:  A ;\n   2:  B ;\n   3:  C ;\n/END\n';
const after  = '/MN\n   1:  NEW ;\n   2:  A ;\n   3:  B ;\n   4:  C ;\n/END\n';
const naive = D.diffLines(before, after);
check(naive.filter(o => o.t === '+').length === 4 && naive.filter(o => o.t === '-').length === 3,
  'without the option a 1-line insert reports the whole program changed');
const renum = D.diffLines(before, after, { ignoreLineNums: true });
check(renum.filter(o => o.t === '+').length === 1 && renum.filter(o => o.t === '-').length === 0,
  'with the option the same insert reports exactly 1 added line');
check(renum.filter(o => o.t === '+')[0].text === '   1:  NEW ;',
  'the added op still carries the line as actually written');
// A pure renumber (no content change) is not a change at all.
const pureRenum = D.comparePrograms(
  { P: '/PROG P\n/MN\n   1:  A ;\n   2:  B ;\n/END\n' },
  { P: '/PROG P\n/MN\n   9:  A ;\n  10:  B ;\n/END\n' },
  { ignoreLineNums: true }
);
check(pureRenum.headerOnly.includes('P') && !pureRenum.changed.length,
  'pure renumber classified as no code change');

console.log('\n-- diff: ignore register / I-O names --');
check(D.stripNames('   1:  R[1:part count]=0 ;') === '   1:  R[1]=0 ;', 'register name dropped');
check(D.stripNames('R[1:part count]=0') === D.stripNames('R[1:Parts Made]=0'),
  'a rename normalizes away');
check(D.stripNames('PR[3,1:Pick Appr]=LPOS') === 'PR[3,1]=LPOS', 'PR[n,k:name] keeps both indices');
check(D.stripNames('DI[3:ON :Run Task]') === 'DI[3]' && D.stripNames('DI[3:OFF:Start]') === 'DI[3]',
  'inline I/O state goes with the name');
check(D.stripNames('GI[2:65456:Tote ID]') === 'GI[2]', 'injected GI value goes too');
check(D.stripNames('DO[65: * ]') === 'DO[65]', 'an unnamed DO normalizes to the same thing');
check(D.stripNames('F[20:Box Pk Rdy]=(ON)') === 'F[20]=(ON)', 'flags covered');
/* LBL and position comments are stored IN the program: editing one is a real
 * edit, so they must survive. */
check(D.stripNames('   4:  LBL[610:retry pick] ;') === '   4:  LBL[610:retry pick] ;',
  'LBL comment untouched — it lives in the program');
check(D.stripNames('J P[3:home] 100% FINE') === 'J P[3:home] 100% FINE',
  'position comment untouched');
check(D.stripNames('R[R[1]]=2') === 'R[R[1]]=2', 'indirect R[R[n]] untouched');
// The case that bit us: one rename, 77 programs, every one "changed".
const namedA = '/PROG P\n/MN\n   1:  R[1:part count]=0 ;\n   2:  IF DI[3:ON :Run Task], JMP LBL[1:go] ;\n/END\n';
const namedB = '/PROG P\n/MN\n   1:  R[1:Parts Made]=0 ;\n   2:  IF DI[3:OFF:Cycle Start], JMP LBL[1:go] ;\n/END\n';
const renamed = D.comparePrograms({ P: namedA }, { P: namedB }, { ignoreNames: true });
check(renamed.headerOnly.includes('P') && !renamed.changed.length,
  'a pure rename is no code change');
check(D.comparePrograms({ P: namedA }, { P: namedB }).changed.length === 1,
  'and without the option it still reads as a change');
const namedC = namedB.replace('R[1:Parts Made]=0', 'R[1:Parts Made]=5');
const realEdit = D.comparePrograms({ P: namedA }, { P: namedC }, { ignoreNames: true });
check(realEdit.changed.length === 1 && realEdit.changed[0].adds === 1,
  'a real edit alongside a rename is still caught');
// Over every real program in testdata, renaming nothing must change nothing.
let nameSafe = 0;
Object.keys(programs).forEach((n) => {
  if (D.stripNames(programs[n].source) === programs[n].source) nameSafe++;
});
check(nameSafe < Object.keys(programs).length, 'the normalizer does fire on real listings');
Object.keys(programs).forEach((n) => {
  const once = D.stripNames(programs[n].source);
  if (D.stripNames(once) !== once) check(false, n + ': stripNames is not idempotent');
});
check(true, 'stripNames is idempotent over every testdata program');

console.log('\n-- diff: ignore the controller\'s CREATE / MODIFIED stamps --');
const hdr = (t) => ['/PROG  _SPRAY_P', '/ATTR', 'OWNER\t\t= MNEDITOR;', 'COMMENT\t\t= "";',
  'PROG_SIZE\t= 2673;', 'CREATE\t\t= DATE 26-11-20  TIME ' + t + ';',
  'MODIFIED\t= DATE 26-11-20  TIME ' + t + ';', 'PROTECT\t\t= READ_WRITE;',
  '/MN', '   1:  R[1:Count]=0 ;', '/END'].join('\r\n');
check(D.stripStamps(hdr('01:13:10')) === D.stripStamps(hdr('01:13:42')),
  'a re-stamp alone normalizes away');
check(/DATE \* TIME \*/.test(D.stripStamps(hdr('01:13:10'))), 'the stamp value is what goes');
check(D.stripStamps(hdr('01:13:10')).indexOf('PROG_SIZE\t= 2673;') !== -1,
  'PROG_SIZE is untouched — it is what catches a real edit');
check(D.stripStamps(hdr('01:13:10')).indexOf('OWNER\t\t= MNEDITOR;') !== -1,
  'the rest of the header is untouched');
// the cases that must STILL read as changed
check(D.stripStamps(hdr('01:13:10')) !== D.stripStamps(hdr('01:13:42').replace('R[1:Count]=0', 'R[1:Count]=1')),
  'a real edit under a re-stamp is still a change');
check(D.stripStamps(hdr('01:13:10')) !== D.stripStamps(hdr('01:13:42').replace('COMMENT\t\t= "";', 'COMMENT\t\t= "new";')),
  'a program COMMENT changed on the pendant is still a change');
check(D.stripStamps(hdr('01:13:10')) !== D.stripStamps(hdr('01:13:42').replace('PROG_SIZE\t= 2673;', 'PROG_SIZE\t= 2700;')),
  'a PROG_SIZE change is still a change');
check(D.stripStamps(D.stripStamps(hdr('01:13:10'))) === D.stripStamps(hdr('01:13:10')),
  'stripStamps is idempotent');
Object.keys(programs).forEach((n) => {
  const once = D.stripStamps(programs[n].source);
  if (D.stripStamps(once) !== once) check(false, n + ': stripStamps is not idempotent');
});
check(Object.keys(programs).some((n) => D.stripStamps(programs[n].source) !== programs[n].source),
  'the stamp normalizer does fire on real listings');

console.log('\n-- PRGSTATE.DG (program / task state) --');
const psRaw = fs.readFileSync(path.join(__dirname, '..', 'testdata', 'prgstate.dg'), 'utf8');
const psr = VA.parsePrgState(psRaw);
check(psr.header.fNumber === 'F333543', 'header F number read (' + psr.header.fNumber + ')');
check(psr.tasks.length === 7, 'all 7 tasks parsed (got ' + psr.tasks.length + ')');
const runningTasks = psr.tasks.filter(t => t.state === 'RUNNING');
check(runningTasks.length === 2, '2 tasks RUNNING (got ' + runningTasks.length + ')');
const atcellio = psr.tasks.find(t => t.name === 'ATCELLIO');
check(atcellio && atcellio.line === 477 && atcellio.routine === 'MAIN' && atcellio.program === 'ATCELLIO',
  'RUNNING header parsed: line/routine/program');
check(atcellio && atcellio.stack.length === 2 &&
      atcellio.stack[0].program === 'ATCELLIO' && atcellio.stack[0].line === 477 &&
      atcellio.stack[1].line === 603,
  'routine stack parsed with a frame per depth');
check(psr.tasks.filter(t => t.state === 'ABORTED').length === 5, '5 tasks ABORTED');

// only live tasks pin their programs
check(Object.keys(psr.locked).sort().join(',') === 'ATCELLIO,ATSHELL',
  'locked = programs held by live tasks only (' + Object.keys(psr.locked).sort().join(',') + ')');

check(psr.programs.length === 85, '85 program blocks parsed (got ' + psr.programs.length + ')');
const gh = psr.programs.find(p => p.name === 'GET_HOME');
check(gh && gh.type === 'PC' && gh.task === 'no' && gh.comment === 'Get Home Pos' && gh.protection === 'OFF',
  'program block fields read (type/task/comment/protection)');
check(psr.programs.every(p => p.name && p.type), 'every program block has a name and type');

/* A PAUSED task still holds its programs — this is the case that actually
 * bites, and the sample backup has no paused task in it, so synthesise one. */
const pausedDump = [
  'F Number: F1',
  'DATE:     01-JAN-26 00:00',
  '',
  'TASK STATES:',
  '',
  '1     _PL_RACK PAUSED @ 42 in _PL_RACK of __AUTO',
  '',
  '******  History Data  ******',
  'Routine depth: 1  Routine: _PL_RACK',
  'Line:    42       Program: _PL_RACK      Type: TP',
  '',
  'Routine depth: 0  Routine: __AUTO',
  'Line:   118       Program: __AUTO        Type: TP',
  '',
  'PROGRAM STATES:',
  '_PL_RACK      TP',
  'Task: yes',
  'Lines:   90',
  'Protection:      OFF',
  '',
  '_IDLE_PROG      TP',
  'Task: no',
  'Lines:   10',
  'Protection:      ON',
  ''
].join('\n');
const pp = VA.parsePrgState(pausedDump);
check(pp.tasks.length === 1 && pp.tasks[0].state === 'PAUSED', 'PAUSED task recognised as a state');
check(pp.tasks[0].program === '__AUTO' && pp.tasks[0].line === 42, 'PAUSED header line/program read');
check(Object.keys(pp.locked).sort().join(',') === '_PL_RACK,__AUTO',
  'a PAUSED task holds every program on its stack, not just the current one (' +
  Object.keys(pp.locked).sort().join(',') + ')');
check(pp.programs.length === 2, 'both program blocks parsed');
check(pp.programs[0].task === 'yes' && pp.programs[1].protection === 'ON',
  'Task: yes and Protection: ON read');
check(!Object.prototype.hasOwnProperty.call(pp.locked, '_IDLE_PROG'),
  'an idle, write-protected program is not reported as held by a task');
const pausedAt = VA.taskPosition(pp.tasks[0]);
check(pausedAt.live && pausedAt.program === '_PL_RACK' && pausedAt.line === 42 && pausedAt.type === 'TP',
  'Live cursor is the deepest frame: line 42 of _PL_RACK, not of the task program __AUTO');
check(pausedAt.callers.length === 1 && pausedAt.callers[0].program === '__AUTO' && pausedAt.callers[0].line === 118,
  'Live call stack lists the caller __AUTO:118');
const cellioAt = VA.taskPosition(atcellio);
check(cellioAt.live && cellioAt.type === 'PC' && cellioAt.line === 477 && cellioAt.callers[0].line === 603,
  'Live cursor on the real KAREL task: line 477, type PC, caller at 603');
const deadAt = VA.taskPosition(psr.tasks.find(t => t.state === 'ABORTED'));
check(!deadAt.live && deadAt.line !== null, 'an ABORTED task is not live but keeps its last line');
const heldAssessment = VA.assessProgramState(pausedDump, '_pl_rack');
check(heldAssessment && heldAssessment.held && heldAssessment.task.state === 'PAUSED',
  'edit check finds a paused task holding the target');
const protectedAssessment = VA.assessProgramState(pausedDump, '_IDLE_PROG');
check(protectedAssessment && !protectedAssessment.held && protectedAssessment.protection === 'ON',
  'edit check reports protection independently of task state');
check(VA.assessProgramState('not a diagnostic', '_PL_RACK') === null &&
      VA.assessProgramState(pausedDump, 'MISSING') === null &&
      VA.assessProgramState(pausedDump.replace('Protection:      OFF', ''), '_PL_RACK') === null,
  'missing, malformed and incomplete reports remain unknown');
const systemVars = fs.readFileSync(path.join(__dirname, '..', 'testdata', 'system.va'), 'utf8');
check(VA.parseTpDefaultProgram(systemVars) === 'RSR0001', 'pendant selection read from real SYSTEM.VA listing');
check(VA.parseTpDefaultProgram("$TP_DEFPROG : STRING[37] = ' main '") === 'MAIN' &&
      VA.parseTpDefaultProgram("$TP_DEFPROG : STRING = ''") === '' &&
      VA.parseTpDefaultProgram('bad report') === null,
  'pendant selection distinguishes empty from an unreadable listing');

console.log('\n-- flow: expanded calls --');
{
  const mk = (name, body) => {
    const src = '/PROG ' + name + '\n/MN\n' + body.map((t, i) => '   ' + (i + 1) + ':  ' + t + ' ;').join('\n') + '\n/END\n';
    const parsed = P.parseLS(src, name + '.LS');
    return { parsed: parsed };
  };
  const lib = {
    W: mk('W', ['CALL A', '', 'CALL A', 'RUN BG', 'CALL UTIL', 'CALL GONE', 'DO[1:CALL A]=ON']),
    A: mk('A', ['J P[1] 100% FINE', '!approach', 'CALL B']),
    B: mk('B', ['L P[2] 500mm/sec FINE', 'CALL A']),
    BG: mk('BG', ['J P[9] 100% FINE']),
    UTIL: mk('UTIL', ['R[1]=0'])
  };
  check(FL.callTarget(lib.W.parsed.lines[0]) === 'A', 'callTarget reads CALL A');
  check(FL.callTarget(lib.W.parsed.lines[3]) === null, 'callTarget does not follow RUN');
  check(FL.callTarget(lib.W.parsed.lines[6]) === null, 'callTarget ignores CALL inside a bracketed name');

  const a = FL.expandCall(lib, 'A', { stack: ['W'] });
  check(a.prog === 'A' && a.note === null && a.lines.length === 3, 'A expands to its three non-blank lines (comment kept)');
  const b = a.lines[2].call;
  check(b && b.prog === 'B' && b.lines.length === 2, 'A\'s CALL B expands one level down');
  check(b.lines[1].call && b.lines[1].call.note === 'recursion', 'B calling A back stops at recursion');
  check(FL.expandCall(lib, 'GONE', { stack: ['W'] }).note === 'missing', 'a program missing from the library is noted');
  const self = FL.expandCall(lib, 'W', { stack: ['W'] });
  check(self.note === 'recursion' && !self.lines.length, 'a program calling itself directly is caught at once');

  const ig = FL.expandCall({ X: mk('X', ['CALL UTIL']), UTIL: lib.UTIL }, 'X', { ignore: { UTIL: true } });
  check(ig.lines[0].call === null, 'an ignored program is not entered');
  const deep = FL.expandCall(lib, 'A', { stack: ['W'], maxDepth: 1 });
  check(deep.lines[2].call && deep.lines[2].call.note === 'depth', 'maxDepth stops the walk with a depth note');
  const budget = { left: 4 };
  const t1 = FL.expandCall(lib, 'A', { stack: ['W'], budget: budget });
  const t2 = FL.expandCall(lib, 'A', { stack: ['W'], budget: budget });
  check(budget.left === 0 && t2.note === 'truncated' && t2.lines.length === 0,
    'a shared budget truncates later expansions (' + t1.lines.length + ' then ' + t2.lines.length + ')');
}

console.log('\n-- flow blocks: blanks, captions, inbound --');
/* The shape that made the Flow view hard to read: a JMP, then a blank run,
 * then a header comment captioning the label that follows it. */
const fbSrc = `/PROG FB
/MN
   1:  LBL[400] ;
   2:  IF (DI[18:Reject]),JMP LBL[420] ;
   3:  JMP LBL[410] ;
   4:  !**Normal Box ;
   5:  LBL[410] ;
   6:  R[101]=10 ;
   7:  JMP LBL[500] ;
   8:  !**Reject Box ;
   9:  LBL[420] ;
  10:  R[101]=70 ;
  11:  JMP LBL[500] ;
  12:   ;
  13:   ;
  14:  !***Pick Up Box*** ;
  15:  LBL[500] ;
  16:  CALL _SET_OFFS(0,0,250,61) ;
  17:  END ;
/END
`;
const fbParsed = P.parseLS(fbSrc, 'FB.LS');
const fb = FL.buildFlow(fbParsed);

// no block may consist only of blanks and comments
const inert = fb.blocks.filter(b => b.activeCount === 0);
check(inert.length === 0, 'no block is made only of blank/comment lines (got ' + inert.length + ')');

const b500 = fb.blocks.find(b => b.labelNum === 500);
check(!!b500, 'LBL[500] block exists');
check(b500.startNum === 12 && b500.endNum === 17,
  'the blank run and its header comment attach to the block below (lines ' + b500.startNum + '-' + b500.endNum + ')');
check(b500.leadIn === 3, '3 lead-in lines recorded (blank, blank, comment) — got ' + b500.leadIn);
check(b500.lines.some(l => l.num === 14 && l.comment !== null),
  'line 14 "!***Pick Up Box***" belongs to LBL[500], not to the run above it');

const b410 = fb.blocks.find(b => b.labelNum === 410);
check(b410.startNum === 4 && b410.leadIn === 1, 'LBL[410] takes its own one-line caption');

// how control reaches LBL[500]: the two JMPs, and nothing else
const into500 = b500.inbound.map(e => e.kind + '@' + (e.fromLine || '')).sort();
check(into500.join(',') === 'jump@11,jump@7',
  'inbound edges are exactly the two jumps (' + into500.join(',') + ')');
check(!b500.inbound.some(e => e.kind === 'fall'),
  'no phantom fall-through from a comment-only block');

// a comment in the middle of a block stays put rather than being hoisted
const midSrc = `/PROG MID
/MN
   1:  LBL[10] ;
   2:  R[1]=1 ;
   3:  !mid comment ;
   4:  R[2]=2 ;
   5:  END ;
/END
`;
const mid = FL.buildFlow(P.parseLS(midSrc, 'MID.LS'));
check(mid.blocks.length === 1, 'straight-line block stays one block');
check(mid.blocks[0].leadIn === undefined, 'an interior comment is not treated as a lead-in caption');
check(mid.blocks[0].lines.length === 5, 'all 5 lines kept in order');

// trailing blanks/comments must not vanish
const tailSrc = `/PROG TAIL
/MN
   1:  LBL[10] ;
   2:  R[1]=1 ;
   3:   ;
   4:  !trailing note ;
/END
`;
const tail = FL.buildFlow(P.parseLS(tailSrc, 'TAIL.LS'));
check(tail.blocks.length === 1, 'trailing inert lines do not create a block');
check(tail.blocks[tail.blocks.length - 1].endNum === 4,
  'trailing blank/comment stay with the last block (endNum ' + tail.blocks[tail.blocks.length - 1].endNum + ')');

// preview no longer counts blank lines as content
const prevBlanks = fb.blocks.every(b => b.preview.every(t => t.trim() !== ''));
check(prevBlanks, 'no preview entry is an empty string');

/* -- QR encoder --
 * The symbols this produces were checked once against a real decoder (jsQR)
 * across every version 1-10, all 8 masks, and each version's exact byte
 * limit — that is what says the encoder is *correct*. These tests are the
 * regression net around it: the published capacity table, the structure any
 * scanner looks for first, and a fingerprint of one fixed symbol, so a change
 * to the Reed-Solomon or the placement cannot pass unnoticed. */
console.log('\n-- qr --');
const QR = require('../js/qr.js');

// The byte-mode capacities at level M, straight out of the standard's table.
const CAPACITIES = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
check(CAPACITIES.every((n, i) => QR.capacity(i + 1) === n),
  'byte-mode level-M capacities match the standard for versions 1-10');
check(QR.maxBytes === 213, 'the encoder tops out at 213 bytes');

const url = 'http://192.168.0.50:8642';
const sym = QR.encode(url);
check(sym.version === 2 && sym.size === 25, 'a LAN URL fits version 2 (25x25), got v' + sym.version);
check(QR.encode('a'.repeat(14)).version === 1 && QR.encode('a'.repeat(15)).version === 2,
  'version steps up exactly at the capacity boundary');

// Structure: three finders, their separators, the timing rows, the dark module.
const m = sym.modules;
const finderOK = [[0, 0], [0, sym.size - 7], [sym.size - 7, 0]].every(([r0, c0]) => {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const d = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      if (m[r0 + r][c0 + c] !== (d !== 2 ? 1 : 0)) return false;
    }
  }
  return true;
});
check(finderOK, 'all three finder patterns are drawn correctly');
let timingOK = true;
for (let i = 8; i < sym.size - 8; i++) {
  if (m[6][i] !== (i % 2 === 0 ? 1 : 0) || m[i][6] !== (i % 2 === 0 ? 1 : 0)) timingOK = false;
}
check(timingOK, 'both timing patterns alternate');
check(m[sym.size - 8][8] === 1, 'the always-dark module is dark');
let quietOK = true;
for (let i = 0; i < 8; i++) { if (m[7][i] || m[i][7]) quietOK = false; }
check(quietOK, 'the separator around the top-left finder is clear');

// A fingerprint of the whole symbol: any change to the encoder moves it.
const fingerprint = m.reduce((h, row) =>
  row.reduce((a, v) => (a * 31 + v) >>> 0, h), 7);
check(fingerprint === 2679924875,
  'the symbol for ' + url + ' is bit-for-bit unchanged (got ' + fingerprint + ')');

check(QR.svg(url).indexOf('viewBox="0 0 33 33"') > 0,
  'the SVG carries the 4-module quiet zone a scanner needs');
let tooLong = false;
try { QR.encode('x'.repeat(214)); } catch (e) { tooLong = true; }
check(tooLong, 'text past the last version is refused rather than truncated');


console.log('\n-- STRREG.VA parser --');
const srSample = [
  "[*STRREG*]$STRREG  Storage: SHADOW  Access: RW  : ARRAY[25] OF String Reg",
  "  [1] = Error setting SR Alarm text.  '*Active Alarm' ",
  "  [2] =   '' ",
  "  [6] = Status ID not 0 with no Box in Grip. Reset R[101] Sts ID to 0.  'PrevAlarm-2' ",
  "  [7] = value with no comment field at all"
].join('\n');
const srs = VA.parseStrreg(srSample);
check(srs.length === 4, 'the ARRAY[25] header line is not read as a register (got ' + srs.length + ')');
check(srs[0].index === 1 && srs[0].comment === '*Active Alarm' && srs[0].value === 'Error setting SR Alarm text.',
  'value and comment split on the LAST quoted run');
check(srs[1].value === '' && srs[1].comment === '', 'an empty string register parses as empty, not skipped');
check(srs[2].index === 6 && srs[2].comment === 'PrevAlarm-2',
  'a stored string containing R[101] does not read as a second register');
check(srs[3].index === 7 && srs[3].comment === '' && srs[3].value === 'value with no comment field at all',
  'a line with no quoted comment still yields its value');

console.log('\n-- renaming on the controller (ComSet) --');
const CS = require('../lib/comset.js');
// The codes are the controller's own, read off its /KAREL/COMMAIN page's
// klserver.js handlers. If one of these ever changes, a rename silently writes
// the wrong table on a live robot — so they are pinned here.
check(CS.CODES.R.fc === 1 && CS.CODES.PR.fc === 3 && CS.CODES.SR.fc === 14,
  'register comment codes pinned: R=1, PR=3, SR=14');
check(CS.CODES.DI.fc === 8 && CS.CODES.DO.fc === 9 && CS.CODES.F.fc === 19,
  'I/O comment codes pinned: DI=8, DO=9, F=19');
check(CS.CODES.R.max === 16 && CS.CODES.DO.max === 24,
  "length caps match the controller's own maxlength: 16 for registers, 24 for I/O");
['UI', 'UO', 'SI', 'SO', 'WI', 'WO', 'M'].forEach((t) => {
  check(!!CS.plan(t, 1, 'x').error, t + ' has no comment write on the controller, so a rename is refused');
});

const good = CS.plan('r', 1, 'Task ID');
check(good.url === '/karel/ComSet?sComment=Task%20ID&sIndx=1&sFc=1',
  'the ComSet URL matches what the robot page sends: ' + good.url);
check(good.key === 'R[1]' && good.kind === 'R', 'a lowercase type still resolves to R[1]');
check(CS.plan('R', 1, '').error === undefined && CS.plan('R', 1, '').comment === '',
  'clearing a name is allowed — that is how a register goes back to unnamed');
check(!!CS.plan('R', 1, 'x'.repeat(17)).error, '17 characters is refused for a 16-character register comment');
check(!CS.plan('DO', 1, 'x'.repeat(24)).error, '24 characters is accepted for an I/O point');
check(!!CS.plan('R', 1, "it's").error, "an apostrophe is refused — NUMREG.VA quotes the comment");
check(!!CS.plan('R', 1, 'a[1]').error, 'a square bracket is refused — listings bracket the comment');
check(!!CS.plan('R', 1, 'café').error, 'non-ASCII is refused rather than encoded and hoped for');
check(!!CS.plan('R', 0, 'x').error && !!CS.plan('R', 1.5, 'x').error && !!CS.plan('R', 10000, 'x').error,
  'index 0, a fraction, and past the cap are all refused');

// Verification reads the item back out of the file it lives in.
check(CS.storedComment('NUMREG.VA', "  [1] = 92  'Task ID'\n", 'R', 1) === 'Task ID',
  'a register rename is verified against NUMREG.VA');
check(CS.storedComment('NUMREG.VA', "  [1] = 92  'Task ID'\n", 'R', 2) === null,
  'an index missing from the file reads as null, not as an empty name');
check(CS.storedComment('IOSTATE.DG', 'DOUT[  65] OFF  Vac-1 ON\n', 'DO', 65) === 'Vac-1 ON',
  'an I/O rename is verified against IOSTATE.DG');
check(CS.storedComment('IOSTATE.DG', 'DIN[   1]  ON  Auto Mode\n', 'DO', 1) === null,
  'DI[1] and DO[1] are not confused when verifying');

console.log('\n-- setting R[n] values on the controller (ComSet sFc=2) --');
// Read off the controller's Numeric Registers page (ComGet?sFc=28): each value
// box calls sendRegValue(v, 'iValN', 2), and klserver.js turns that into
// sValue / sIndx / sRealFlag=v.indexOf('.') / sFc. Pinned: a wrong code
// writes some other table on a live robot.
check(CS.REG_VALUE_FC === 2, 'register value write code pinned: sFc=2');
const iv = CS.planRegValue(8, '5');
check(iv.url === '/karel/ComSet?sValue=5&sIndx=8&sRealFlag=-1&sFc=2',
  'an integer goes with sRealFlag=-1, as the robot page sends it: ' + iv.url);
const rv = CS.planRegValue(12, '-1.25');
check(rv.real && rv.url === '/karel/ComSet?sValue=-1.25&sIndx=12&sRealFlag=2&sFc=2',
  'a real carries the decimal point position as sRealFlag: ' + rv.url);
['', ' ', '1e3', '.5', '5.', '0x10', '1,5', '12abc', '--1', '1'.repeat(17)].forEach((bad) => {
  check(!!CS.planRegValue(1, bad).error, JSON.stringify(bad) + ' is refused as a register value');
});
check(!!CS.planRegValue(1, '2147483648').error && !CS.planRegValue(1, '-2147483648').error,
  'integers stop at the 32-bit range');
check(!!CS.planRegValue(0, '1').error && !!CS.planRegValue(10000, '1').error,
  'index 0 and past the cap are refused');
check(CS.storedRegValue("  [8] = 5  'Task-JMP LBL'\n  [12] = -1.250000e+00  ''\n", 12) === -1.25,
  'the read-back finds the value in NUMREG.VA');
check(CS.regValueMatches(0.10000000149011612, 0.1) && CS.regValueMatches(5, 5) &&
  !CS.regValueMatches(4, 5) && !CS.regValueMatches(null, 5),
  'a real is matched at float32 precision; anything else must be equal');
console.log('\n-- TP syntax: shapes, grammar, snippets --');
const S = require('../js/tpsyntax.js');
const SH = require('../js/tpshapes.js');
check(S.normalize('IF (R[93:*tempZ]<225),R[93:*tempZ]=(225) ;') === 'IF (R[n]<N),R[n]=(N)', 'normalize blanks indices, comments and numbers');
check(S.normalize('L PR[55:*PalStk Meas] R[207:*ScanSpd]mm/sec FINE Tool_Offset Skip,LBL[217],PR[49:*EdgeFind-LPOS]=LPOS') === 'L PR[n] R[n]mm/sec FINE Tool_Offset Skip,LBL[n],PR[n]=LPOS', 'normalize keeps the motion option structure');
check(S.normalize("CALL _SET_ALARM(2,'Status ID not 0',' Grip.')") === "CALL PROG(N,'s','s')", 'normalize blanks program names and strings');
check(SH.shapes && SH.shapes['JMP LBL[n]'] && SH.shapes['JMP LBL[n]'][0] > 100, 'the mined dictionary holds JMP LBL[n] with a count');
check(SH.lines > 10000 && SH.programs > 100, 'dictionary built from a real-sized sample (' + SH.programs + ' programs)');
const ok = (t) => S.check(t, SH).level === 'ok';
const err = (t) => S.check(t, SH).level === 'error';
const unk = (t) => S.check(t, SH).level === 'unknown';
check(ok('R[8:Task-JMP LBL]=0 ;') && ok('J PR[1:Home] R[202:Speed-J]% CNT50') && ok('IF (DO[33:At Home]),JMP LBL[200]'), 'controller-written lines are known shapes');
check(S.check('J PR[1] R[202]% CNT50', SH).count > 100, 'a known shape reports how often the robots use it');
check(err('IF (R[1]=1,JMP LBL[1]'), 'unclosed parenthesis is an error');
check(err('R[1]=(R[2]+1'), 'unbalanced parenthesis in an assignment is an error');
check(err("SR[1]='abc"), 'unterminated string is an error');
check(err('1500=R[2]'), 'a number on the left of = is an error');
check(err('R[1]=-1') && ok('R[1]=(-1)'), 'a bare negative literal is an error, in parentheses it is fine');
check(err('F[1]=ON') && ok('F[1]=(ON)'), 'a flag written without parentheses is an error');
check(err('J P[1] FINE') && err('J P[1] 100%') && err('J P[1] 500mm/sec FINE') && err('L P[1] 100% FINE'), 'motion lines: missing speed, missing termination, wrong unit for J and L');
check(err('L P[1] 500 mm/sec FINE'), 'a space before the speed unit is an error');
check(ok('L PR[20] 500mm/sec CNT50 Offset') && !err('L P[1] 200mm/sec CNT100 TB 0.5sec,DO[1]=ON') && ok('J PR[R[20]] 75% CNT100 Offset'), 'motion options and an indirect PR pass');
check(err('IF R[1]>5 JMP LBL[1]') && ok('IF R[1]>5,JMP LBL[1]'), 'plain IF needs the comma before its action');
check(err('IF !DI[1],JMP LBL[1]') && ok('IF (!DI[1]),JMP LBL[1]'), '"!" needs the mixed-logic parentheses');
check(err('IF (R[1]=1) THEN R[2]=0') && ok('IF (R[1]=1) THEN'), 'nothing may follow THEN');
check(err('WAIT 0.5sec') && ok('WAIT    .10(sec)') && ok('WAIT (DI[17:Conv Pk Rdy])'), 'timed wait needs (sec); mixed-logic wait passes');
check(err('CALL _TRANSIT(-90)') && ok('CALL _TRANSIT((-90))'), 'a negative call argument needs its own parentheses');
check(err('SELECT R[1]=1,R[2]=0') && ok('SELECT R[1]=1,JMP LBL[1]') && ok('=20,JMP LBL[921]') && ok('ELSE,CALL _RECOVER'), 'SELECT rows take JMP or CALL only');
check(unk('L P[1] 500mm/sec FINE Wobble'), 'an unknown motion option is "unknown", not an error');
check(ok('C P[124] Offset,PR[50:OFFSET] P[125] 30mm/sec CNT100 PTH Offset,PR[50:OFFSET]') &&
      ok('A P[1] Tool_Offset P[2] 30mm/sec FINE') && ok('C P[1] P[2] 30mm/sec CNT100') &&
      unk('C P[1] Wobble P[2] 30mm/sec CNT100') && err('C P[1] Offset P[2] CNT100'),
  'a C/A via point may carry its own Offset options before the end point');
check(S.check('R[1]=R[2] XOR R[3]', SH).nearest.length > 0, 'an unknown form offers nearest known shapes');
// family matching: scalar types are interchangeable, repeats collapse to two
check(S.family('F[n]=((GI[n]>N OR GI[n]<N) AND (GI[n]>N OR GI[n]<N) AND (GI[n]>N OR GI[n]<N))') ===
      'V[n]=(C)', 'family collapses types, repeats and boolean expressions');
check(S.family('IF (!DI[n]),R[n]=N') === 'IF (C),V[n]=N' && S.family('IF R[n]>N,JMP LBL[n]') === 'IF (C),JMP LBL[n]',
  'IF conditions collapse to (C), parenthesized or plain');
check(S.family('L PR[n] Nmm/sec FINE Offset RT_LDN') === S.family('L PR[n] Nmm/sec CNTN Offset RT_LDN'),
  'FINE and CNTn are one family — a termination never makes a form novel');
check(ok('IF ((R[51:Pal At Zn 1]=1) AND (R[52:Pal At Zn 2]=1)) JMP LBL[112]') &&
      ok('IF (DI[1]) CALL _RECOVER') &&
      err('IF (DI[1]) R[1]=0'),
  'mixed IF accepts a spaced JMP/CALL action (controller-written), not a spaced assignment');
check(S.family('DO[n]=(F[n] OR F[n] OR F[n] OR F[n])') === S.family('GO[n]=(DI[n] OR DI[n])'),
  'OR-chains of any scalar type and length share one family');
{
  // DO[n]=(F[n] OR F[n]) is in the dictionary, so any scalar OR-chain
  // assignment is a known family — even one no listing contains verbatim
  const famHit = S.check('F[55]=(GI[3] OR GI[4] OR GI[5])', SH);
  check(famHit.level === 'ok' && famHit.family === true && famHit.example,
    'family match reports ok with the representative example (' + famHit.example + ')');
  check(S.check('PAYLOAD[1] AND PR[1]', SH).level !== 'ok', 'a genuinely novel structure still reads as unknown');
}
/* Brackets and operator text are not novelty. The controller writes
 * R[n]=R[n]*(-N) and R[n]=((N*R[n])*(-N)) for the one gesture, and a message
 * says whatever the shop wants it to say — every one of these was reading as
 * "a form no robot uses" against a dictionary that holds the plain form. */
const fam = (t) => S.family(S.normalize(t));
check(fam('R[1]=((90*R[2])*(-1))') === fam('R[1]=R[2]*(-1)') &&
      fam('R[1]=(90*R[2])') === fam('R[1]=90*R[2]'),
  'how arithmetic is parenthesized never makes a form novel');
check(fam('PR[6,1]=(R[1])') === fam('PR[6,1]=R[1]'),
  'spare brackets round a single value fall away');
check(ok('R[38:Rotation Spec]=((90*R[39:Rot Curr])*(-1))') &&
      ok('PR[61,6:Tool Offs]=(R[38:Rotation Spec])') &&
      ok('CALL _SET_OFFS(R[34:Spray Offset-X],0,(-3),61)'),
  'controller-written parenthesized arithmetic reads as known');
check(S.normalize('MESSAGE[Pallet done]') === S.normalize('MESSAGE[WAIT FOR PART]'),
  'what a MESSAGE says is not part of its shape');
check(ok('MESSAGE[Pallet done]') && ok('MESSAGE[WAIT FOR PART]'),
  'a message is never novel for its wording');
// PR/SR/P stay distinct — the collapse must not erase what the dictionary is for
check(fam('PR[1]=PR[2]') !== fam('R[1]=R[2]'),
  'positions are still a different form from registers');
check(ok('! a remark') && ok('//PAUSE') && ok(''), 'comments, disabled lines and blanks are never flagged');
// row-level checks over a listing, plus renumber and formatRow
const rowSrc = '/PROG RS\r\n/MN\r\n   1:  R[1]=0 ;\r\n   2:  R[2]=1\r\n   3:J P[1] 100% FINE ;\r\n  R[3]=2 ;\r\n   5:  CALL VERY_LONG(1,\r\n    :  2) ;\r\n/POS\r\n/END';
const rowIssues = S.checkSource(rowSrc, SH);
check(rowIssues.length === 3 && rowIssues[0].row === 3 && /end with " ;"/.test(rowIssues[0].message), 'a row without " ;" is flagged (got ' + rowIssues.length + ')');
check(rowIssues[1].row === 5 && /line number/.test(rowIssues[1].message), 'a row without a line number is flagged');
check(rowIssues[2].level === 'unknown' && rowIssues[2].rows.length === 2 && rowIssues[2].shape === 'CALL PROG(N,N)', 'a wrapped CALL is checked as one instruction spanning two rows (shape ' + rowIssues[2].shape + ')');
// a row typed below /END is outside the program, and nothing else walks past /END
{
  const endSrc = '/PROG RS\r\n/MN\r\n   1:  R[1]=0 ;\r\n/POS\r\nP[1]{\r\n   X = 1.0 mm\r\n};\r\n/END\r\n   2:  R[2]=1 ;\r\n   3:  R[3]=2 ;\r\n';
  const endIssues = S.checkSource(endSrc, SH);
  check(endIssues.length === 1 && endIssues[0].level === 'error' && endIssues[0].row === 8 && /\/END closes/.test(endIssues[0].message),
    'a row below /END is one error on the first stray row (got ' + JSON.stringify(endIssues.map((i) => i.row)) + ')');
  check(S.checkSource('/PROG RS\r\n/MN\r\n   1:  R[1]=0 ;\r\n/POS\r\nP[1]{\r\n   X = 1.0 mm\r\n};\r\n/END\r\n', SH).length === 0,
    'whitespace below /END is how every controller listing ends, so it is never flagged');
}
const renumbered = S.renumber(rowSrc);
check(/\r\n   4:  R\[3\]/.test(renumbered) === false && /\r\n   3:J P\[1\]/.test(renumbered) && /   4:  CALL VERY_LONG\(1,\r\n    :  2\) ;/.test(renumbered), 'renumber counts only numbered rows and keeps continuation rows (CRLF kept)');
check(S.formatRow(12, 'R[1]=0') === '  12:  R[1]=0 ;' && S.formatRow(3, 'J P[1] 100% FINE') === '   3:J P[1] 100% FINE ;', 'formatRow writes rows the way the controller does');
check(S.snippets(SH).some((s) => s.name === 'Joint move' && s.count > 0) && S.snippets(SH).some((s) => s.group === 'Most used on your robots'), 'snippets carry dictionary counts and the most-used group');
// every line the controller wrote must pass the grammar
{
  let bad = 0, scanned = 0;
  const dirs = [path.join(__dirname, '..', 'testdata'), path.join(__dirname, '..', 'samples')];
  dirs.forEach((d) => fs.readdirSync(d).filter((f) => /\.ls$/i.test(f)).forEach((f) => {
    const src = fs.readFileSync(path.join(d, f), 'latin1');
    if (!/^\/PROG\b/m.test(src)) return;
    scanned++;
    bad += S.checkSource(src, null).filter((i) => i.level === 'error').length;
  }));
  check(scanned > 20 && bad === 0, 'no controller-written line in testdata/samples is called an error (' + bad + ' in ' + scanned + ' programs)');
}

console.log('\n-- column selection --');
const CSL = require('../js/colsel.js');
const colSrc = '   1:  DO[1]=ON ;\n   2:  DO[2]=ON ;\n   3:  DO[3]=ON ;\n   4:  ;';
check(CSL.extract(colSrc, { r0: 0, c0: 7, r1: 2, c1: 12 }) === 'DO[1]\nDO[2]\nDO[3]', 'extract reads the block one row per line');
check(CSL.extract(colSrc, { r0: 2, c0: 12, r1: 0, c1: 7 }) === 'DO[1]\nDO[2]\nDO[3]', 'a rect dragged up/left is normalised');
let cr = CSL.replace(colSrc, { r0: 0, c0: 7, r1: 2, c1: 9 }, 'R');
check(cr.text.split('\n').slice(0, 3).join('|') === '   1:  R[1]=ON ;|   2:  R[2]=ON ;|   3:  R[3]=ON ;' && cr.rect.c0 === 8 && cr.rect.c1 === 8, 'replace writes the typed text into every row and collapses after it');
cr = CSL.replace(colSrc, { r0: 0, c0: 16, r1: 3, c1: 16 }, '!');
check(cr.text.split('\n')[3] === '   4:  ;' + ' '.repeat(8) + '!', 'typing in virtual space pads the short row with spaces');
cr = CSL.replace(colSrc, { r0: 0, c0: 16, r1: 3, c1: 17 }, '');
check(cr.text.split('\n')[3] === '   4:  ;' && cr.text.split('\n')[0] === '   1:  DO[1]=ON ', 'deleting in virtual space leaves the short row alone');
cr = CSL.erase(colSrc, { r0: 0, c0: 7, r1: 2, c1: 7 }, -1);
check(cr.text.split('\n')[0] === '   1: DO[1]=ON ;' && cr.rect.c0 === 6, 'Backspace on a collapsed rect removes the character before it in every row');
cr = CSL.erase(colSrc, { r0: 0, c0: 7, r1: 2, c1: 7 }, 1);
check(cr.text.split('\n')[1] === '   2:  O[2]=ON ;' && cr.rect.c0 === 7, 'Delete on a collapsed rect removes the character under it in every row');
check(CSL.erase(colSrc, { r0: 0, c0: 0, r1: 2, c1: 0 }, -1).text === colSrc, 'Backspace at column 0 does nothing');
cr = CSL.paste(colSrc, { r0: 0, c0: 7, r1: 2, c1: 7 }, 'X');
check(cr.text.split('\n')[2] === '   3:  XDO[3]=ON ;' && cr.rect.r1 === 2, 'a one-line clip is pasted into every row of the rect');
cr = CSL.paste(colSrc, { r0: 1, c0: 7, r1: 1, c1: 7 }, 'A\r\nBB\r\nCCC\r\nDDDD');
const pl = cr.text.split('\n');
check(pl[1] === '   2:  ADO[2]=ON ;' && pl[3] === '   4:  CCC;' && pl[4] === '       DDDD' && pl.length === 5 && cr.rect.r1 === 4 && cr.rect.c0 === 11, 'a multi-line clip goes one line per row, growing the document past its end (CRLF clip ok)');
cr = CSL.paste(colSrc, { r0: 0, c0: 7, r1: 1, c1: 9 }, 'R\nR\n');
check(cr.text.split('\n')[0] === '   1:  R[1]=ON ;' && cr.rect.r1 === 1, 'a pasted block replaces the rect contents; a trailing newline is not a row');
check(JSON.stringify(CSL.toRowCol('ab\ncd', 4)) === '{"row":1,"col":1}' && CSL.toPos('ab\ncd', 1, 9) === 5 && CSL.toPos('ab\ncd', 7, 0) === 5, 'row/col <-> offset conversion clamps to the text');

console.log('\n-- name completion --');
const CMP = require('../js/complete.js');
const cmpNames = { r: { 1: 'Task ID', 2: 'Manual TaskID', 20: 'Count' }, pr: { 1: 'Home' }, io: { 'DI[1]': 'Auto Mode', 'DI[2]': 'Start', 'DI[21]': 'Part Present', 'DO[1]': 'Clamp' } };
const cmpIdx = CMP.index(cmpNames);
const cmpTxt = (t) => CMP.context(t, t.length);
check(cmpTxt('   1:  WAIT DI[') && cmpTxt('   1:  WAIT DI[').type === 'DI', 'DI[ at the caret opens completion');
check(CMP.matches(cmpIdx, cmpTxt('   1:  WAIT DI[')).length === 3, 'an empty prefix lists every named point of the type');
check(CMP.matches(cmpIdx, cmpTxt('   1:  WAIT DI[2')).map(i => i.index).join() === '2,21', 'digits narrow by index prefix');
check(CMP.matches(cmpIdx, cmpTxt('   1:  WAIT DI[part')).map(i => i.index).join() === '21', 'letters narrow by name, case-insensitively');
check(CMP.matches(cmpIdx, cmpTxt('   1:  R[')).length === 3 && CMP.matches(cmpIdx, cmpTxt('   1:  PR[')).length === 1, 'R[ and PR[ are separate lists');
check(!cmpTxt('   1:  WAIT DI[1]') && !cmpTxt('   1:  WAIT DI[1:') && !cmpTxt('   1:  WAIT DI') && !cmpTxt('   1:  ODI['), 'no completion past ] or :, before [, or inside a longer word');
check(!cmpTxt('   1:  !check DI['), 'no completion inside a comment row');
check(!cmpTxt('   1:  LBL[') && !cmpTxt('   1:  P['), 'labels and position indices do not open name completion');
const cmpMid = '   1:  WAIT DI[2]=ON ;';
const cmpC = CMP.context(cmpMid, cmpMid.indexOf('2]') + 1);
check(cmpC && cmpC.start === cmpMid.indexOf('2]') && cmpC.end === cmpMid.indexOf(']=') + 1, 'editing an existing index replaces through its ]');
check(!CMP.context(cmpMid, cmpMid.indexOf('2]')), 'a caret before the digit (inside the token) does not open');
check(CMP.insertion({ index: 21, name: 'Part Present' }) === '21:Part Present]', 'the chosen item is written the pendant way');
check(Object.keys(CMP.index(null)).length === 0, 'no names, no lists');

console.log('\n-- program name completion --');
const cmpPrograms = {
  MAIN: { parsed: { attrs: { COMMENT: 'Main cycle' } } },
  _PICK: { parsed: { attrs: { COMMENT: 'Pick a part' } } },
  _PICK_PART: { parsed: { attrs: { COMMENT: 'Pick with offset' } } },
  PLACE: { parsed: { attrs: {} } },
  '-BCKED9-': { parsed: { attrs: {} } }
};
const cmpProgs = CMP.index(null, cmpPrograms);
check(cmpTxt('   1:  CALL ').kind === 'program' && cmpTxt('   1:  RUN _P').type === 'RUN', 'CALL and RUN open program completion');
check(CMP.matches(cmpProgs, cmpTxt('   1:  CALL ')).map(i => i.name).join() === 'MAIN,PLACE,_PICK,_PICK_PART', 'offline library supplies program names, excluding uncallable backup names');
check(CMP.matches(cmpProgs, cmpTxt('   1:  CALL pick')).map(i => i.name).join() === '_PICK,_PICK_PART', 'program names match case-insensitively, including past an underscore');
check(CMP.matches(CMP.index(null, { GRIPPER: {}, PICK: {}, PLACE: {} }), cmpTxt('CALL P')).map(i => i.name).join() === 'PICK,PLACE,GRIPPER', 'program-name prefix matches come before matches inside a name');
check(CMP.matches(cmpProgs, cmpTxt('   1:  run _pi'))[0].comment === 'Pick a part', 'lowercase instructions complete and program comments are available');
check(CMP.matches(cmpProgs, cmpTxt('   1:  CALL missing')).length === 0 && CMP.matches(CMP.index(null, {}), cmpTxt('CALL ')).length === 0, 'unknown names and an empty library have no suggestions');
check(CMP.matches(CMP.index(null, { OTHER_ROBOT: {} }), cmpTxt('CALL pick')).length === 0, 'a different library does not retain program suggestions from the previous one');
check(CMP.matches(cmpProgs, cmpTxt('CALL '), 2).length === 2, 'program suggestions obey the menu limit');
for (const instruction of [
  'IF R[1]=1,CALL _P', 'IF (!DI[1]),CALL _P', 'IF (DI[1]) CALL _P',
  'SELECT R[1]=1,CALL _P', '=2,CALL _P', 'ELSE,CALL _P',
  'J P[1] 100% CNT50 TA 0.2sec,CALL _P', 'IF (DI[1:Part\'s ready]),RUN _P'
]) check(cmpTxt('   1:  ' + instruction)?.kind === 'program', 'program completion in ' + instruction);
for (const instruction of [
  '!CALL _P', '// RUN _P', 'MESSAGE[CALL _P', 'R[1:RUN _P',
  'SR[1]="CALL _P', "SR[1]='RUN _P", 'CALL _PICK(', 'CALL SR[', 'MYCALL _P', 'RUNNING _P'
]) check(!cmpTxt('   1:  ' + instruction), 'no program completion in comments, literals or non-target text: ' + instruction);
const cmpCall = '/PROG MAIN\r\n/MN\r\n   1:  IF R[1]=1,CALL _PICK(1,R[2]) ;\r\n/END';
const cmpCallCaret = cmpCall.indexOf('_PICK') + 3;
const cmpCallCtx = CMP.context(cmpCall, cmpCallCaret);
const cmpPick = CMP.matches(cmpProgs, cmpCallCtx).find(i => i.name === '_PICK_PART');
check(cmpCallCtx.start === cmpCall.indexOf('_PICK') && cmpCallCtx.end === cmpCall.indexOf('(1,R[2])'), 'program replacement covers the whole target when editing inside its name');
check(cmpCall.slice(0, cmpCallCtx.start) + CMP.insertion(cmpPick) + cmpCall.slice(cmpCallCtx.end) === cmpCall.replace('_PICK(', '_PICK_PART('), 'accepting a program preserves arguments, surrounding instructions and CRLF endings');
check(CMP.insertion(cmpPick) === '_PICK_PART', 'program completion inserts just the program name');
check(CMP.matches(CMP.index(cmpNames, cmpPrograms), cmpTxt('   1:  CALL _PICK(1,DI[')).length === 3, 'register/I-O completion still works inside call arguments');

console.log('\n-- alarms --');
/* Code parsing is pure, so it is checked unconditionally. The lookups need
 * js/alarms/ present; a slim checkout skips them rather than failing. */
check(AL.parse('SRVO-063').code === 'SRVO-063', 'a canonical code parses');
check(AL.parse('srvo 63').code === 'SRVO-063', 'the pendant spelling "srvo 63" normalises and zero-pads');
check(AL.parse('IB-S-001').code === 'IB-S-001' && AL.parse('IB-S-001').fclt === 'IB-S', 'a hyphenated facility is not mistaken for a shorter prefix');
check(AL.parse('FOO-001') === null && AL.parse('SRVO-1234') === null && AL.parse('') === null, 'a non-facility, an over-long number and an empty string are all rejected');
check(AL.facilities.indexOf('SRVO') !== -1 && AL.facilities.length > 90, 'the facility index is populated');

const sp = AL.split('SRVO-063 RCAL alarm\nCause:  Counter is bad.\nRemedy:\n1. Replace it.');
check(sp.title === 'SRVO-063 RCAL alarm' && /Counter is bad\./.test(sp.cause) && /Replace it\./.test(sp.remedy), 'detail text splits into title, cause and remedy');
const sp2 = AL.split('ODD-001 no sections here');
check(sp2.cause === '' && sp2.remedy === '' && sp2.detail === 'ODD-001 no sections here', 'an unrecognised shape keeps the whole text in .detail');

if (fs.existsSync(path.join(__dirname, '..', 'js', 'alarms', 'SRVO.js'))) {
  let hit = 'pending', hitSt, miss = 'pending', missSt;
  AL.lookup('SRVO-063', (e, s) => { hit = e; hitSt = s; });
  AL.lookup('SRVO-999', (e, s) => { miss = e; missSt = s; });
  check(hit && /Pulsecoder/.test(hit.cause) && hitSt === 'ok', 'SRVO-063 resolves to its real cause text');
  check(hit && hit.remedy.length > 0 && hit.code === 'SRVO-063', 'the resolved entry carries a remedy and its canonical code');
  check(miss === null && missSt === 'no-code', 'a code its facility does not define reports no-code');
  check(AL.ready('SRVO-063') && AL.peek('SRVO-063').entry.code === 'SRVO-063', 'a loaded facility answers synchronously on re-render');

  /* The distinction that keeps a half-built dictionary honest: an uninstalled
   * facility must not be reported as a non-existent code. */
  let absent = 'pending', absentSt;
  AL.lookup('ZZZZ-001', (e, s) => { absent = e; absentSt = s; });
  check(absent === null && absentSt === 'bad-code', 'a non-facility reports bad-code');
  const unbuilt = AL.facilities.find((f) => !fs.existsSync(path.join(__dirname, '..', 'js', 'alarms', f + '.js')));
  if (unbuilt) {
    let nd = 'pending', ndSt;
    AL.lookup(unbuilt + '-001', (e, s) => { nd = e; ndSt = s; });
    check(nd === null && ndSt === 'no-data', 'a real facility with no data file reports no-data, not no-code (' + unbuilt + ')');
  }
} else {
  console.log('  --  js/alarms/ not installed; run `node tools/fetch-alarms.js` for lookup coverage');
}

/* ---- reference positions over KCL (lib/kcl.js): what may ever be sent ---- */
console.log('\n-- KCL: the requests this app can build --');
{
  const K = require('../lib/kcl.js');
  const urlOf = (slot, field, idx, v) => K.setPlan(slot, field, idx, v).url;
  check(urlOf(10, 'PERCHTOL', 1, 1) === '/KCL/set%20var%20$REFPOS1[10].$PERCHTOL[1]%20%3D%200.0174533',
    'one degree on $REFPOS1[10].$PERCHTOL[1] is the request seen working on a controller');
  check(urlOf(3, 'PERCHPOS', 2, -60) === '/KCL/set%20var%20$REFPOS1[3].$PERCHPOS[2]%20%3D%20-1.0471976', 'a negative pose goes out in radians with a minus sign');
  check(urlOf(64, 'ENABLED', null, true) === '/KCL/set%20var%20$REFPOS1[64].$ENABLED%20%3D%20TRUE' && urlOf(1, 'ENABLED', null, false).endsWith('%20%3D%20FALSE'), '$ENABLED is TRUE or FALSE');
  check(K.showUrl(null) === '/KCL/show%20var%20$REFPOS1' && K.showUrl(7) === '/KCL/show%20var%20$REFPOS1[7]', 'show var URLs');
  check(['0', 65, 1.5, -1, NaN].every((s) => { try { K.showUrl(s); return false; } catch (e) { return true; } }), 'a slot outside 1-64 has no show URL');

  const never = ['DOUT_TYPE', 'ATPERCH', 'DOUT_TYPE ', 'dout_indx', 'COMMENT ', 'DOUT_INDX[1]', 'HOMEPOS', 'HOMEPOS ', 'perchtol', 'PERCHTOL[1]', 'PERCHTOL;', '', null, undefined, 'PERCHPOS%20%3D%200', '__proto__', 'constructor'];
  check(never.every((f) => !!K.setPlan(10, f, 1, 1).error), 'only the fields in FIELDS have a plan: $DOUT_TYPE, $ATPERCH, $HOMEPOS and anything else are refused (the type, At Perch and the home flag are still not written)');
  check([0, 65, '10', 10.5, -1, null, undefined, NaN, Infinity].every((s) => !!K.setPlan(s, 'ENABLED', null, true).error), 'the slot must be an integer from 1 to 64 (a string "10" is not one)');
  check([0, 7, 1.5, '1', null, undefined, -1].every((i) => !!K.setPlan(10, 'PERCHTOL', i, 1).error), 'an axis is an integer from 1 to 6');
  check([NaN, Infinity, '5', null, undefined, 721, -721, {}].every((v) => !!K.setPlan(10, 'PERCHPOS', 1, v).error) && !!K.setPlan(10, 'PERCHTOL', 1, -0.5).error, 'a value is a finite number of degrees within 720; a tolerance is not negative');
  check(!!K.setPlan(10, 'ENABLED', null, 1).error && !!K.setPlan(10, 'ENABLED', null, 'TRUE').error && !!K.setPlan(10, 'ENABLED', 1, true).error, '$ENABLED takes a real boolean and no index');

  // nothing the fuzz can build is outside the allowed shape
  let built = 0, bad = null;
  const fields = ['PERCHPOS', 'PERCHTOL', 'ENABLED', 'COMMENT', 'DOUT_INDX', 'x'];
  const odd = [0, 1, 10, 64, 65, -1, 1.5, '1', null, undefined, NaN, 5, 6, 7, 90, -90, 719.9999, 720, 721, 0.00001, true, false, 'TRUE', 1e308];
  for (const sl of odd) for (const f of fields) for (const ix of odd) for (const v of odd) {
    const p = K.setPlan(sl, f, ix, v);
    if (p.error) continue;
    built++;
    if (!K.SAFE_SET.test(p.url) || !/^\$REFPOS1\[\d+\]\.\$(PERCHPOS|PERCHTOL|ENABLED|DOUT_INDX|COMMENT)/.test(p.name) || /[^A-Za-z0-9$\[\]._()%\-]/.test(p.url.replace('/KCL/', ''))) { bad = p.url; break; }
  }
  check(built > 50 && bad === null, 'of ' + (odd.length * odd.length * odd.length * fields.length) + ' odd combinations, ' + built + ' build a request and every one is inside the allowed shape' + (bad ? ' (NOT: ' + bad + ')' : ''));
  check(!K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$DOUT_TYPE%20%3D%2033') && !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[65].$ENABLED%20%3D%20TRUE') &&
    !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$PERCHTOL[1]%20%3D%200.0174533;x') && !K.SAFE_SET.test('/KCL/set%20var%20$PARAM_GROUP[1].$SPEEDLIM%20%3D%201') &&
    !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$PERCHTOL[7]%20%3D%200.0174533'), 'the last-line filter refuses other fields, slots, axes and trailing text');
  check(K.SAFE_SHOW.test('/KCL/show%20var%20$REFPOS1') && K.SAFE_SHOW.test('/KCL/show%20var%20$REFPOS1[64]') && !K.SAFE_SHOW.test('/KCL/show%20var%20$SPEEDLIM') && !K.SAFE_SHOW.test('/KCL/show%20var%20$REFPOS1[65]'), 'and the read filter allows only $REFPOS1');

  // a diff: one set per changed field, enabling last, disabling first
  const mk = (en, vals, tols) => ({ enabled: en, signal: 0, comment: '', commentUninit: true, axes: vals.map((v, i) => ({ value: v, tol: tols[i] })) });
  const z = [0, 0, 0, 0, 0, 0];
  const b0 = mk(false, z, z);
  check(K.plan(5, b0, b0).error === 'nothing changed' && K.plan(5, b0, mk(false, [0.0004, 0, 0, 0, 0, 0], z)).error === 'nothing changed', 'no change, or one below the file\'s own resolution, is "nothing changed"');
  const en = K.plan(5, b0, mk(true, [10, 0, 0, 0, 0, 0], [2, 0, 0, 0, 0, 3])).sets.map((s) => s.name + '=' + s.wire);
  check(en.length === 4 && en[0].startsWith('$REFPOS1[5].$PERCHPOS[1]') && en[3] === '$REFPOS1[5].$ENABLED=TRUE', 'enabling a position writes its window first and $ENABLED last (' + en.join(' ') + ')');
  const dis = K.plan(5, mk(true, z, [2, 2, 2, 2, 2, 2]), mk(false, z, [2, 2, 2, 2, 2, 9])).sets.map((s) => s.name + '=' + s.wire);
  check(dis[0] === '$REFPOS1[5].$ENABLED=FALSE' && dis.length === 2, 'disabling one switches it off before anything else (' + dis.join(' ') + ')');
  check(!!K.plan(5, { enabled: true, axes: [] }, b0).error && !!K.plan(5, b0, mk(true, [NaN, 0, 0, 0, 0, 0], z)).error && !!K.plan(5, b0, mk(true, [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, -1])).error && !!K.plan(0, b0, mk(true, z, z)).error, 'a malformed copy, a NaN, a negative window or slot 0 is refused');

  // replies: only an echo of OUR command is an answer
  const pg = (cmd, body) => '<HTML><HEAD><TITLE>Homepage</TITLE><SCRIPT>var a="SHOW VAR $REFPOS1[1]";</SCRIPT></HEAD><BODY><PRE>\n   1 ' + cmd + '\n' + body + '\n</PRE></BODY></HTML>';
  const slotText = "     Field: $REFPOS1[1].$COMMENT Access: RW: STRING[32] =\n'Home'\n     Field: $REFPOS1[1].$ENABLED Access: RW: BOOLEAN = TRUE\n     Field: $REFPOS1[1].$DOUT_TYPE Access: RW: INTEGER = 2\n     Field: $REFPOS1[1].$DOUT_INDX Access: RW: INTEGER = 33\n     Field: $REFPOS1[1].$PERCHPOS  ARRAY[9] OF REAL\n      [1]  0.000000e+00\n      [2]  -1.047198e+00\n      [3]  0.000000e+00\n      [4]  0.000000e+00\n      [5]  0.000000e+00\n      [6]  0.000000e+00\n      [7]  0.000000e+00\n      [8]  0.000000e+00\n      [9]  0.000000e+00\n     Field: $REFPOS1[1].$PERCHTOL  ARRAY[9] OF REAL\n      [1]  3.490658e-02\n      [2]  3.490658e-02\n      [3]  3.490658e-02\n      [4]  3.490658e-02\n      [5]  3.490658e-02\n      [6]  3.490658e-02\n      [7]  0.000000e+00\n      [8]  0.000000e+00\n      [9]  0.000000e+00\n";
  check(K.parseShow(pg('SHOW VAR $REFPOS1[1]', slotText), 1).text.includes('$COMMENT'), 'a show reply that echoes the command is read');
  check(!!K.parseShow('<HTML><SCRIPT>var a="SHOW VAR $REFPOS1[1]";</SCRIPT><BODY>' + slotText + '</BODY></HTML>', 1).error, 'the command only inside a script is not an echo');
  check(!!K.parseShow(pg('SHOW VAR $REFPOS1[2]', slotText), 1).error && !!K.parseShow(pg('SHOW VAR $REFPOS1[1]', 'error: nothing here'), 1).error && !!K.parseShow('', 1).error, 'an echo of another slot, an echo with no listing and an empty page are all failures');
  const sl = K.positionsOf(K.parseShow(pg('SHOW VAR $REFPOS1[1]', slotText), 1).text, true).positions[0];
  check(sl && sl.comment === 'Home' && sl.enabled && sl.signal === 33 && sl.axes[1].value === -60 && sl.axes[0].tol === 2, 'the KCL listing (no "=" on rows, the string on the next line) reads as degrees');
  const sp = K.setPlan(10, 'PERCHTOL', 1, 1);
  const setPg = (c, was, is) => pg(c, 'Value was: ' + was + '\nValue is:  ' + is);
  const ok = K.parseSet(setPg('SET VAR $REFPOS1[10].$PERCHTOL[1] = 0.0174533', '0.000000e+00', '1.745330e-02'), sp);
  check(ok.landed && ok.was === 0 && Math.abs(ok.is - 0.0174533) < 1e-9, 'a set reply gives Value was / Value is');
  check(!!K.parseSet(setPg('SET VAR $REFPOS1[11].$PERCHTOL[1] = 0.0174533', '0', '1.745330e-02'), sp).error && !!K.parseSet(pg('', 'Value was: 0\nValue is: 1.745330e-02'), sp).error, 'a reply that echoes another variable, or nothing, is not an answer');
  check(K.parseSet(setPg('SET VAR $REFPOS1[10].$PERCHTOL[1] = 0.0174533', '0', '5.000000e-01'), sp).landed === false && !!K.parseSet(pg('SET VAR $REFPOS1[10].$PERCHTOL[1] = 0.0174533', 'no values here'), sp).error, 'a different "Value is" is reported as not landed; none at all is an error');
  const bp = K.setPlan(10, 'ENABLED', null, true);
  check(K.parseSet(setPg('SET VAR $REFPOS1[10].$ENABLED = TRUE', 'FALSE', 'TRUE'), bp).landed === true && K.parseSet(setPg('SET VAR $REFPOS1[10].$ENABLED = TRUE', 'FALSE', 'FALSE'), bp).landed === false, 'a BOOLEAN reply is read as TRUE / FALSE');
  check(K.sameAs(mk(true, [0, -60, 0, 0, 0, 0], [2, 2, 2, 2, 2, 2]), { enabled: true, signal: 0, comment: '', commentUninit: true, axes: [0, -60.001, 0, 0, 0, 0].map((v) => ({ value: v, tol: 2.0004 })) }) && !K.sameAs(mk(true, [0, -60, 0, 0, 0, 0], [2, 2, 2, 2, 2, 2]), { enabled: true, signal: 0, comment: '', commentUninit: true, axes: [0, -59.9, 0, 0, 0, 0].map((v) => ({ value: v, tol: 2 })) }) && !K.sameAs(mk(true, z, z), { enabled: false, signal: 0, comment: '', commentUninit: true, axes: z.map(() => ({ value: 0, tol: 0 })) }), 'a slot is "the same copy" within the file\'s rounding, not beyond it');
  // two REAL replies from a V9.40 controller (read-only capture, 2026-12-01)
  const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
  const r1 = K.parseShow(fx('kcl-show-refpos1-slot1.html'), 1), r10 = K.parseShow(fx('kcl-show-refpos1-slot10.html'), 10);
  check(!r1.error && !r10.error, 'real show var replies carry the echo and a listing');
  check(!!K.parseShow(fx('kcl-show-refpos1-slot1.html'), 10).error && !!K.parseShow(fx('kcl-show-refpos1-slot10.html'), 1).error, 'and a real reply is not taken for another slot\'s');
  const home = K.positionsOf(r1.text, true).positions[0], blank = K.positionsOf(r10.text, true).positions[0];
  check(home && home.id === 1 && home.comment === 'Home' && home.enabled && home.signal === 33 && home.uop === 7 && home.home && Math.abs(home.axes[4].value + 87.409) < 0.01 && Math.abs(home.axes[5].tol - 370) < 0.05,
    'a real taught slot reads: Home, DO[33], at perch, J5 -87.409, J6 window 370');
  check(blank && blank.id === 10 && !blank.enabled && blank.axes.every((a) => a.value === 0 && a.tol === 0) && K.positionsOf(r10.text, false).positions.length === 0,
    'a real untaught slot reads with all and is left out without it');
  check(K.sameAs({ enabled: true, signal: home.signal, comment: home.comment, commentUninit: !!home.commentUninit, axes: home.axes.map((a) => ({ value: a.value, tol: a.tol })) }, home) && K.plan(1, { enabled: true, signal: home.signal, comment: home.comment, commentUninit: !!home.commentUninit, axes: home.axes.map((a) => ({ value: a.value, tol: a.tol })) }, { enabled: true, signal: home.signal, comment: home.comment, commentUninit: !!home.commentUninit, axes: home.axes.map((a, i) => ({ value: a.value, tol: i === 0 ? 4 : a.tol })) }).sets.length === 3,
    'the real slot is its own baseline, and widening J1 of an enabled slot by a degree plans three sets: off, the window, on');
  // the WHOLE listing, as the controller sent it (63 KB, all 64 slots)
  const fullHtml = fx('kcl-show-refpos1-all.html');
  const readAllOn = (html) => K.readAll(async (u) => { if (!/show%20var%20\$REFPOS1$/.test(u)) throw new Error('unexpected ' + u); return html; });
  (global.__async = global.__async || []).push((async () => {
    const r = await readAllOn(fullHtml);
    const taught = r.positions.filter((x) => !x.unused);
    check(r.slots === 64 && r.positions.length === 64 && r.unreadable.length === 0 && r.untaught === 64 - taught.length && taught.length > 0 && taught.length < 64,
      'the real 64-slot listing: 64 slots, ' + taught.length + ' taught, ' + r.untaught + ' untaught, none unreadable');
    const h1 = r.positions.filter((x) => x.id === 1)[0], h12 = r.positions.filter((x) => x.id === 12)[0];
    check(h1 && !h1.unused && h1.comment === 'Home' && h1.signal === 33 && h12 && h12.unused && h12.commentUninit && h12.signal === 0 && !h12.enabled && h12.axes.every((a) => a.value === 0 && a.tol === 0), 'slot 1 is Home on DO[33]; slot 12 is untaught, Uninitialized, zeros, disabled');
    check(r.positions.every((x, i) => x.id === i + 1), 'every slot 1..64 comes back once, in order');
    // an untaught slot of the full listing is the same copy the single-slot read sees
    const one = await K.readSlot(async () => fx('kcl-show-refpos1-slot10.html'), 10);
    const in10 = r.positions.filter((x) => x.id === 10)[0];
    check(K.sameAs({ enabled: in10.enabled, signal: in10.signal, comment: in10.comment, commentUninit: !!in10.commentUninit, axes: in10.axes.map((a) => ({ value: a.value, tol: a.tol })) }, one.rp), 'slot 10 in the full listing equals the single-slot read of it');
    // every slot untaught: 64 slots seen, 64 untaught, nothing taught, nothing unreadable
    const body10 = K.parseShow(fx('kcl-show-refpos1-slot10.html'), 10).text;
    const block = body10.slice(body10.search(/\$REFPOS1\[10\]\.\$COMMENT/));
    const blockEnd = block.search(/\$HOMEPOS[^\n]*\n/);
    const oneSlot = block.slice(0, blockEnd + block.slice(blockEnd).indexOf('\n') + 1);
    let all0 = '<html><body><pre>\n   1 SHOW VAR $REFPOS1\n\n[*SYSTEM*] $REFPOS1  Storage: SHADOW  Access: RW  : ARRAY[64] OF REFPOS11_T\n';
    for (let n = 1; n <= 64; n++) all0 += '  Field: ' + oneSlot.replace(/\[10\]/g, '[' + n + ']');
    all0 += '</pre></body></html>';
    const z = await readAllOn(all0);
    check(z.slots === 64 && z.untaught === 64 && z.unreadable.length === 0 && z.positions.length === 64 && z.positions.every((x) => x.unused), 'a listing with all 64 slots untaught reads as 64 slots, 64 untaught, none unreadable (not as "nothing")');
    // one slot without its tolerance rows: unreadable, by number, and the others still read
    const cut = fullHtml.replace(/Field: \$REFPOS1\[5\]\.\$PERCHTOL[\s\S]*?(?=Field: \$REFPOS1\[5\]\.\$HOMEPOS)/, '');
    check(cut !== fullHtml, 'the cut was made (test of the test)');
    const c = await readAllOn(cut);
    check(c.slots === 64 && c.unreadable.length === 1 && c.unreadable[0] === 5 && c.positions.filter((x) => x.id !== 5).length === 63 && !!c.excerpts[5], 'a slot missing its tolerance rows is unreadable by number, with an excerpt, and the rest still read');
    check(!c.positions.some((x) => x.id === 5), 'an unreadable slot is not guessed at: it is absent, not zero');
  })());
  // ---- $DOUT_INDX and $COMMENT: what may be written, how it is built, and every refusal ----
  const slotShape = (o) => Object.assign({ enabled: false, signal: 0, comment: '', commentUninit: true, axes: [0, 0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 0 })) }, o || {});
  check(K.FIELDS.DOUT_INDX === 'int' && K.FIELDS.COMMENT === 'string' && Object.keys(K.FIELDS).sort().join() === 'COMMENT,DOUT_INDX,ENABLED,PERCHPOS,PERCHTOL', 'FIELDS is the one list of what is writable: windows, $ENABLED, $DOUT_INDX, $COMMENT');
  check(urlOf(10, 'DOUT_INDX', null, 205) === '/KCL/set%20var%20$REFPOS1[10].$DOUT_INDX%20%3D%20205' && urlOf(10, 'DOUT_INDX', null, 0).endsWith('%3D%200'), '$DOUT_INDX is a whole number, 0 meaning none');
  check([-1, 1.5, '5', null, undefined, NaN, 10000, true].every((v) => !!K.setPlan(10, 'DOUT_INDX', null, v).error) && !!K.setPlan(10, 'DOUT_INDX', 1, 5).error, 'a DO number is refused if negative, fractional, text, huge or given an index');
  check(urlOf(10, 'COMMENT', null, 'Home') === '/KCL/set%20var%20$REFPOS1[10].$COMMENT%20%3D%20%27Home%27', 'a comment goes out in single quotes, URL-encoded by the bridge');
  check(urlOf(10, 'COMMENT', null, 'A-1 (b)_c.d#e/f+g:h,i') === "/KCL/set%20var%20$REFPOS1[10].$COMMENT%20%3D%20%27A-1%20(b)_c.d%23e%2Ff%2Bg%3Ah%2Ci%27", 'every character of the safe set encodes to what the last-line filter allows');
  const badComments = ["it's", 'say "hi"', 'a`b', "a'b'c", '\\', 'tab\there', 'line\nbreak', 'nul\0', 'x'.repeat(33), 'café', 'a;b', 'a=b', 'a&b', 'a%b', 'a<b>', 'a[1]', 'a{b}', 'a$b', 'a*b', 'a?b', 'a|b', 'a~b', 'a@b', 'a!b', 'a^b', 12, null, undefined, {}, ['a']];
  check(badComments.every((c) => !!K.setPlan(10, 'COMMENT', null, c).error), 'a comment with a quote of any kind, a control character, another character, 33 characters, or not text is refused before anything is built (' + badComments.length + ' cases)');
  check(!!K.setPlan(10, 'COMMENT', null, 'x'.repeat(32)).url && K.setPlan(10, 'COMMENT', null, '').url === '/KCL/set%20var%20$REFPOS1[10].$COMMENT%20%3D%20%27%27', '32 characters and the empty string are allowed');
  check(!K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$COMMENT%20%3D%20%27a%27b%27') && !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$COMMENT%20%3D%20%27' + 'a'.repeat(33) + '%27') && !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$COMMENT%20%3D%20%27a%22b%27') && !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$COMMENT%20%3D%20a') && !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$DOUT_TYPE%20%3D%202') && !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$ATPERCH%20%3D%20TRUE') && !K.SAFE_SET.test('/KCL/set%20var%20$REFPOS1[10].$HOMEPOS%20%3D%20TRUE'),
    'the last-line filter refuses an encoded quote inside a comment, 33 characters, an unquoted comment, and $DOUT_TYPE, $ATPERCH, $HOMEPOS');
  const fz = ['a', 'Home', 'x y', '%27', "'", '%22', 'a%27b', '../x', 'a;b'];
  check(fz.every((c) => { const q = K.setPlan(10, 'COMMENT', null, c); return q.error || (K.SAFE_SET.test(q.url) && !/%22|%5C|%0A|%00/i.test(q.url) && (q.url.match(/%27/g) || []).length === 2); }), 'a built comment URL has exactly its two quotes, whatever was given');

  // the order and the offline rule
  const names = (pl) => pl.sets.map((x) => x.name.replace('$REFPOS1[5].$', '') + '=' + x.wire);
  const live = slotShape({ enabled: true, signal: 33, comment: 'Home', commentUninit: false, axes: [0, 0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 5 })) });
  const moved = (f) => { const a = JSON.parse(JSON.stringify(live)); f(a); return a; };
  const p1 = K.plan(5, live, moved((a) => { a.axes[0].value = 20; a.axes[1].value = 20; }));
  check(names(p1)[0] === 'ENABLED=FALSE' && names(p1)[names(p1).length - 1] === 'ENABLED=TRUE' && names(p1).length === 4 && p1.offline === 'goes dark for the write', 'an ENABLED slot whose angles change is taken offline first and enabled last, never driven by a window in between (' + names(p1).join(' ') + ')');
  const p2 = K.plan(5, live, moved((a) => { a.axes[2].tol = 9; }));
  check(names(p2).join() === 'ENABLED=FALSE,PERCHTOL[3]=0.1570796,ENABLED=TRUE', 'the same for a window change alone');
  const p3 = K.plan(5, live, moved((a) => { a.comment = 'Spare'; }));
  check(names(p3).join() === 'COMMENT=%27Spare%27' && p3.offline === null, 'a comment alone does not take a live slot offline: it cannot move the signal');
  const p4 = K.plan(5, live, moved((a) => { a.enabled = false; a.axes[0].value = 7; }));
  check(names(p4).join() === 'ENABLED=FALSE,PERCHPOS[1]=0.1221730' && p4.offline === 'is switched off first', 'switching off first, then the changes, and no enable at the end');
  const off = slotShape({ comment: 'x', commentUninit: false });
  const p5 = K.plan(5, off, slotShape({ enabled: true, signal: 40, comment: 'Pick', commentUninit: false, axes: [10, 0, 0, 0, 0, 0].map((v, i) => ({ value: v, tol: i < 2 ? 3 : 0 })) }));
  check(names(p5).join() === 'PERCHPOS[1]=0.1745329,PERCHTOL[1]=0.0523599,PERCHTOL[2]=0.0523599,DOUT_INDX=40,COMMENT=%27Pick%27,ENABLED=TRUE', 'turning a slot on: angles, windows, DO number, comment, then $ENABLED last (' + names(p5).join(' ') + ')');
  check(p5.offline === null, 'and nothing was live, so nothing goes dark');
  const ordA = K.plan(5, off, slotShape({ comment: 'x', commentUninit: false, axes: [5, 6, 0, 0, 0, 0].map((v, i) => ({ value: v, tol: i < 2 ? 1 : 0 })) }));
  check(names(ordA).slice(0, 2).every((x) => /^PERCHPOS/.test(x)) && names(ordA).slice(2).every((x) => /^PERCHTOL/.test(x)), 'all the angles come before all the windows');

  // refusals in the plan
  check(/cannot change while the position is enabled/.test(K.plan(5, live, moved((a) => { a.signal = 34; })).error) && /cannot change while the position is enabled/.test(K.plan(5, live, moved((a) => { a.signal = 34; a.enabled = false; })).error), 'a DO number does not change on a slot that is enabled on the robot, even in the same write that switches it off: the message says to disable first');
  check(/at least one axis/.test(K.plan(5, slotShape(), slotShape({ enabled: true })).error), 'an enabled position with every window at zero is refused');
  check(/Uninitialized/.test(K.plan(5, off, slotShape({ commentUninit: true })).error) && K.plan(5, slotShape(), slotShape({ axes: [1, 0, 0, 0, 0, 0].map((v) => ({ value: v, tol: 0 })) })).sets.length === 1, 'a comment cannot be put back to Uninitialized; an Uninitialized one left alone is not a change');
  check(K.plan(5, slotShape(), slotShape({ commentUninit: false, comment: '' })).sets[0].name.endsWith('$COMMENT'), 'writing an empty comment to an Uninitialized slot IS a change (they are different states)');
  check(!!K.plan(5, slotShape({ signal: 5 }), slotShape({ signal: 'x' })).error && !!K.plan(5, slotShape(), slotShape({ comment: 5 })).error && !!K.plan(5, slotShape(), slotShape({ signal: 10000 })).error && !!K.plan(5, slotShape(), Object.assign(slotShape(), { commentUninit: 'no' })).error, 'a malformed DO number, comment or flag is refused');

  // the baseline: Uninitialized is not the empty string
  const rpU = { enabled: false, signal: 0, comment: 'Uninitialized', commentUninit: true, axes: [0, 0, 0, 0, 0, 0].map(() => ({ value: 0, tol: 0 })) };
  check(K.sameAs(slotShape(), rpU) && !K.sameAs(slotShape({ commentUninit: false, comment: '' }), rpU) && !K.sameAs(slotShape(), Object.assign({}, rpU, { commentUninit: false, comment: '' })), 'baseline: Uninitialized matches only Uninitialized, not an empty comment either way');
  check(!K.sameAs(slotShape({ signal: 5 }), rpU) && !K.sameAs(slotShape(), Object.assign({}, rpU, { signal: 5 })) && K.sameAs(slotShape({ comment: 'a', commentUninit: false }), Object.assign({}, rpU, { comment: 'a', commentUninit: false })) && !K.sameAs(slotShape({ comment: 'a', commentUninit: false }), Object.assign({}, rpU, { comment: 'b', commentUninit: false })), 'baseline covers the DO number and the comment text');

  // replies: INTEGER and STRING read strictly
  const dIp = K.setPlan(10, 'DOUT_INDX', null, 205), cSp = K.setPlan(10, 'COMMENT', null, 'Home');
  const rpl = (cmd, was, is) => pg(cmd, 'Value was: ' + was + '\nValue is:  ' + is);
  const okI = K.parseSet(rpl('SET VAR $REFPOS1[10].$DOUT_INDX = 205', '0', '205'), dIp);
  check(okI.landed && okI.was === 0 && okI.is === 205 && !K.parseSet(rpl('SET VAR $REFPOS1[10].$DOUT_INDX = 205', '0', '204'), dIp).landed, 'an INTEGER reply: was and is as whole numbers; a different value is not landed');
  check(['0.5', 'x', '', '2e2'].every((v) => !!K.parseSet(rpl('SET VAR $REFPOS1[10].$DOUT_INDX = 205', '0', v), dIp).error) && !!K.parseSet(rpl('SET VAR $REFPOS1[10].$DOUT_INDX = 205', 'x', '205'), dIp).error, 'an INTEGER reply that is not a whole number is a refusal, not a guess');
  const okS = K.parseSet(rpl("SET VAR $REFPOS1[10].$COMMENT = 'Home'", 'Uninitialized', "'Home'"), cSp);
  check(okS.landed && okS.was.uninit === true && okS.is.text === 'Home', 'a STRING reply: quoted text, and the bare word Uninitialized for a slot never written');
  check(K.parseSet(rpl("SET VAR $REFPOS1[10].$COMMENT = 'Home'", "'Old name'", "'Home'"), cSp).was.text === 'Old name' && !K.parseSet(rpl("SET VAR $REFPOS1[10].$COMMENT = 'Home'", "''", "'Hom'"), cSp).landed, 'a previous comment with spaces reads whole; a different one is not landed');
  check(['Home', '"Home"', '', "'Home", "Home'"].every((v) => !!K.parseSet(rpl("SET VAR $REFPOS1[10].$COMMENT = 'Home'", "''", v), cSp).error), 'a STRING reply that is unquoted, double-quoted, empty or half-quoted is a refusal');
  check(!!K.parseSet(pg('SET VAR $REFPOS1[10].$COMMENT = x', 'Value is: \'Home\''), cSp).error && !!K.parseSet(pg('SET VAR $REFPOS1[10].$DOUT_INDX = 205', 'Value is: 205'), dIp).error, 'a reply with no "Value was" is refused: it cannot be checked against what was read');
  check(!!K.parseSet(rpl('SET VAR $REFPOS1[10].$DOUT_TYPE = 2', '2', '2'), dIp).error && !!K.parseSet(rpl('SET VAR $REFPOS1[10].$DOUT_INDX[1] = 205', '0', '205'), dIp).error, 'a reply that echoes another field of the same slot is not an answer');
  const two = 'TASK STATES:\n\n1     ATSHELL RUNNING @ 3 in MAIN of ATSHELL\n\n2     MAINPROG RUNNING @ 12 in MAIN of MAINPROG\n\n3  X status = ABORTED\n\nPROGRAM STATES:\n';
  const vaK = require('../js/vaparse.js');
  const ts0 = K.taskStates(two, vaK), ts1 = K.taskStates(two, vaK, ['atshell']), ts2 = K.taskStates(two, vaK, ['ATSHELL', 'MAINPROG']);
  check(ts0.running.length === 2 && ts0.ignored.length === 0, 'with no list every RUNNING task stops a write');
  check(ts1.running.length === 1 && ts1.running[0].name === 'MAINPROG' && ts1.ignored.length === 1 && ts1.ignored[0].name === 'ATSHELL', 'a task named in the list (any case) does not count; the others still do');
  check(ts2.running.length === 0 && ts2.ignored.length === 2, 'naming every running task lets the write through, and says which were skipped');
  check(K.taskStates(two, vaK, ['ATSHEL']).running.length === 2 && K.taskStates(two, vaK, ['SHELL']).running.length === 2 && K.taskStates(two, vaK, ['*']).running.length === 2 && K.taskStates(two, vaK, [' ']).running.length === 2, 'a name is matched whole: a prefix, a part or a wildcard skips nothing');
  check(K.taskStates('hello', vaK, ['ATSHELL']) === null, 'a file that is not a task list still says nothing, whatever is ignored');
  const rt = K.runningTasks('TASK STATES:\n\n1     MAINPROG RUNNING @ 12 in MAIN of MAINPROG\n\n2  X status = ABORTED\n\nPROGRAM STATES:\n', require('../js/vaparse.js'));
  check(rt.length === 1 && rt[0].name === 'MAINPROG' && K.runningTasks('TASK STATES:\n\n1  X status = ABORTED\n\nPROGRAM STATES:\n', require('../js/vaparse.js')).length === 0 && K.runningTasks('hello', require('../js/vaparse.js')) === null, 'a RUNNING task is a running program; a file that is not a task list says nothing');
}

require('./dac-tests.js').run(check);

// ---- library store: carry-over, failed writes, fallback ----
{
  const LS = require('../js/libstore.js');
  const PRE = 'p.';
  const fakeLs = (init) => {
    const m = new Map(Object.entries(init || {}));
    return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i], getItem: (k) => m.has(k) ? m.get(k) : null,
      setItem: (k, v) => { if (fakeLs.full) throw new Error('quota'); m.set(k, v); }, removeItem: (k) => m.delete(k) };
  };
  // just enough IndexedDB: one table, transactions that commit or abort whole
  const fakeIdb = (init) => {
    const f = { rows: new Map(Object.entries(init || {})), fail: null, dead: false, opens: 0, writes: 0 };
    f.open = () => {
      const req = {};
      setTimeout(() => {
        f.opens++; f.dead = false;
        req.result = { createObjectStore() {}, close() {}, transaction(_t, mode) {
          if (f.dead) { const e = new Error('closing'); e.name = 'InvalidStateError'; throw e; }
          const ops = [], tx = { error: null, objectStore: () => ({
            getAllKeys: () => ({ result: [...f.rows.keys()] }), getAll: () => ({ result: [...f.rows.values()] }),
            put: (v, k) => ops.push(() => f.rows.set(k, v)), delete: (k) => ops.push(() => f.rows.delete(k)) }) };
          setTimeout(() => {
            if (mode === 'readwrite' && f.fail) { tx.error = f.fail; tx.onabort(); return; }
            if (mode === 'readwrite') f.writes++;
            ops.forEach((o) => o()); tx.oncomplete();
          });
          return tx;
        } };
        req.onsuccess();
      });
      return req;
    };
    return f;
  };
  const lib = (o) => JSON.stringify(o);
  (global.__async = global.__async || []).push((async () => {
    const ls = fakeLs({ 'p.10.0.0.1': lib({ A: 1, B: 2 }), 'p.local': lib({}), 'p.bad': '{oops', other: 'x' });
    const idb = fakeIdb({ '10.0.0.1': lib({ A: 0, C: 3 }), local: lib({ L: 1 }) });
    const status = [];
    const s = await LS.open({ prefix: PRE, indexedDB: idb, localStorage: ls, onStatus: (e) => status.push(e) });
    check(idb.rows.get('10.0.0.1') === lib({ A: 1, C: 3, B: 2 }), 'libstore: an older build\'s library is merged in, its copy of a program winning');
    check(idb.rows.get('local') === lib({ L: 1 }), 'libstore: an empty older library erases nothing');
    check([...ls.m.keys()].sort().join() === 'other,p.bad', 'libstore: carried-over keys leave localStorage; an unreadable one and other keys stay');
    const w = idb.writes;
    await s.put('local', { L: 1 });
    check(idb.writes === w, 'libstore: an unchanged library is not written again');
    idb.fail = new Error('quota');
    await s.put('r2', { X: 1 });
    check(status.length === 1 && status[0].message === 'quota' && s.get('r2').X === 1, 'libstore: a failed write is reported and the library stays in memory');
    idb.fail = null;
    await s.put('r2', { X: 1 });
    check(status[1] === null && idb.rows.get('r2') === lib({ X: 1 }), 'libstore: the same content is retried after a failure, and the warning clears');
    idb.dead = true;
    s.put('r2', { X: 2 }); s.put('r2', { X: 3 });
    await s.flush();
    check(idb.opens === 2 && idb.rows.get('r2') === lib({ X: 3 }), 'libstore: a dropped connection is reopened once and the newest copy lands');
    await s.move('r2', 'r3'); await s.remove('local');
    check([...idb.rows.keys()].sort().join() === '10.0.0.1,r3' && s.ids().sort().join() === '10.0.0.1,r3', 'libstore: move and remove');

    const ls2 = fakeLs({ 'p.r': lib({ A: 1 }) }), idb2 = fakeIdb(); idb2.fail = new Error('quota');
    const s2 = await LS.open({ prefix: PRE, indexedDB: idb2, localStorage: ls2, onStatus() {} });
    check(s2.get('r').A === 1 && ls2.m.has('p.r'), 'libstore: a failed carry-over keeps the old copy');

    const ls3 = fakeLs({ 'p.r': lib({ A: 1 }) }), st3 = [];
    const s3 = await LS.open({ prefix: PRE, indexedDB: null, localStorage: ls3, onStatus: (e) => st3.push(e) });
    await s3.put('r', { A: 2 });
    check(s3.mode === 'local' && ls3.m.get('p.r') === lib({ A: 2 }), 'libstore: without IndexedDB it works from localStorage');
    fakeLs.full = true; await s3.put('r', { A: 3 }); fakeLs.full = false;
    check(st3.length === 1 && st3[0].message === 'quota', 'libstore: a full localStorage is reported too');
  })());
}

// ---- whose register and I/O values stand beside a library ----
{
  const { valuesFor } = require('../js/libstore.js');
  const A = { ip: '10.0.0.1', registers: [{ index: 1, value: 1 }], ioState: [{ type: 'DI', index: 1, state: 'ON' }], posregs: null, readAt: { io: 5 } };
  const dx = { lib: 'backup:B', source: 'backup C:\\B', registers: [{ index: 1, value: 2 }], io: [{ type: 'DI', index: 1, state: 'OFF' }] };
  const kept = { io: { at: 3, from: 'robot 10.0.0.2', rows: [{ type: 'DI', index: 1, state: 'OFF' }] } };
  let v = valuesFor('io', '10.0.0.1', A, null, kept);
  check(v.live && v.rows === A.ioState && v.source === 'robot 10.0.0.1' && v.at === 5, 'values: the connected robot speaks for its own library');
  v = valuesFor('io', 'backup:B', A, dx, {});
  check(!v.live && v.rows === dx.io && v.source === dx.source && !v.loading && !v.error, 'values: a backup library shows its folder, not the connected robot');
  v = valuesFor('io', '10.0.0.2', A, dx, kept);
  check(!v.live && v.rows === kept.io.rows && v.at === 3 && v.source === 'robot 10.0.0.2', 'values: another robot\'s library shows what was last read from it');
  v = valuesFor('registers', '10.0.0.2', A, dx, kept);
  check(v.rows === null && v.source === null && !v.live, 'values: nothing kept shows nothing, never the connected robot\'s');
  v = valuesFor('posregs', '10.0.0.1', A, null, {});
  check(v.loading && !v.rows, 'values: a read still out is loading');
  v = valuesFor('io', '10.0.0.1', { ip: '10.0.0.1', error: 'no route', ioState: null }, null, kept);
  check(!v.live && v.error === 'no route' && v.rows === kept.io.rows, 'values: an unreachable robot falls back to the kept copy, not live');
  v = valuesFor('io', '10.0.0.1', Object.assign({}, A, { rawIO: { error: 'timeout' } }), null, kept);
  check(v.live && v.error === 'timeout' && v.rows === A.ioState, 'values: a failed re-read keeps the rows and says so');
}

// ---- sidebar: a program's source shows only when it is not the library's own ----
{
  const { foreignSources } = require('../js/libstore.js');
  const set = (o) => Object.fromEntries(Object.entries(o).map(([n, origin]) => [n, { origin }]));
  const rob = (ip) => ({ type: 'robot', ip }), dir = (p) => ({ type: 'dir', path: p });
  let f = foreignSources(set({ A: rob('10.0.0.1'), B: rob('10.0.0.2'), C: { type: 'upload' }, D: { type: 'new', copyOf: 'A' } }), 'robot', '10.0.0.1');
  check(JSON.stringify(f) === JSON.stringify({ B: 'from 10.0.0.2', C: 'imported file', D: 'copy of A' }), 'source: a robot library marks only what came from elsewhere');
  f = foreignSources(set({ A: dir('C:\\bk\\CELL\\MD\\A.LS'), B: dir('C:\\bk\\CELL\\MD\\B.LS'), C: dir('D:/loose/C.LS') }), 'backup');
  check(JSON.stringify(f) === JSON.stringify({ C: 'from loose' }), 'source: a backup library takes most of its programs as its own');
  f = foreignSources(set({ A: rob('10.0.0.1'), B: rob('10.0.0.1') }), 'local');
  check(!Object.keys(f).length, 'source: one source throughout Local files is not repeated');
  f = foreignSources(set({ A: rob('10.0.0.1'), B: { type: 'upload' } }), 'local');
  check(JSON.stringify(f) === JSON.stringify({ A: 'from 10.0.0.1' }), 'source: mixed Local files say which came from a robot');
  check(!Object.keys(foreignSources({}, 'backup')).length, 'source: an empty library is fine');
}

// checks that need an await (KCL reads) were queued as promises
Promise.all(global.__async || []).catch((e) => { check(false, 'async check threw: ' + (e && e.stack || e)); }).then(() => {
  console.log('');
  if (failures) {
    console.error(failures + ' test(s) failed');
    process.exit(1);
  }
  console.log('All tests passed.');
});

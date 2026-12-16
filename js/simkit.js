/* SimKit — FanucStudio's side of the SimBot port. No DOM.
 *
 * js/sim/*.js (GENERATED from SimBot, see tools/sync-simbot.js) is the maths:
 * kinematics, interpreter, motion planning, reference positions. This file is
 * what only FanucStudio knows: which robot a library is, where its frames and
 * start pose come from, and what a taught point means for that robot. Nothing
 * here runs at load; every function is called on demand.
 *
 * SimBot's kinematics holds ONE active model in module state, so use() must
 * run whenever the library (or its sim data) changes. app.js calls it from
 * rebuildDerived(), which every library switch already goes through.
 */
(function (global) {
  'use strict';

  var F = function () { return global.FanucSim || null; };

  /* What the active library says about its robot. `sim` is
   *   { lib, manual: modelKey|null, spec, frames, curpos, taken, source, rev }
   * spec / frames / curpos are SimBot's parseSymotn / parseFrameDg /
   * parseCurpos of a backup's SYMOTN.VA / FRAME.DG / CURPOS.DG. A library with
   * no backup has none of them: then only a hand-picked model, zero frames. */
  var cur = { sim: null, rev: -1, st: emptyStatus() };

  function emptyStatus() {
    return { ready: false, key: null, from: 'none', limitsFrom: null, problems: [], notes: [], framesKnown: false, rev: 0 };
  }

  function unwrap(t) {
    var P = global.FanucParser;
    return P && P.unwrapMd ? P.unwrapMd(String(t || '')) : String(t || '');
  }

  /* Texts of the backup files that matter, as { symotn, frame, curpos }, into
   * a sim bundle; null when none of them yields anything. */
  function bundleFromTexts(texts, source) {
    var sim = F();
    if (!sim) return null;
    var out = { spec: null, frames: null, curpos: null, taken: null, refpos: null, source: source || null };
    try { if (texts.symotn) out.spec = sim.parseSymotn(unwrap(texts.symotn)); } catch (e) { /* unreadable */ }
    try { if (texts.frame) out.frames = sim.parseFrameDg(unwrap(texts.frame)); } catch (e) { /* unreadable */ }
    try { if (texts.curpos) out.curpos = sim.parseCurpos(unwrap(texts.curpos)); } catch (e) { /* unreadable */ }
    /* SYSTEM.VA is 2+ MB and only its $REFPOS1 block is wanted: parse it here and
     * let the text go, so what is kept (and stored) is a few kilobytes. */
    try {
      var rp = texts.system ? sim.parseRefPos(unwrap(texts.system), { all: true }) : null;
      if (rp) {
        out.refpos = Array.from(rp.positions.values());          // every slot, each marked unused or not
        out.refInfo = { source: 'backup', slots: rp.slots, untaught: rp.untaught, unreadable: rp.unreadable };
      }
    } catch (e) { /* unreadable */ }
    if (out.curpos && out.curpos.taken) out.taken = out.curpos.taken;
    out.raw = rawFiles(texts, out);
    return (out.spec || out.frames || out.curpos || out.refpos || out.raw) ? out : null;
  }

  /* The text of the data files SimBot reads, kept beside the parsed forms so
   * the SimBot window can be sent the library as files (slice 6). Only what
   * SimBot's identify() would recognise is kept, under the names a backup
   * gives them; SYMOTN.VA is cut down to the lines SimBot's parseSymotn reads
   * (the file is 600+ KB and almost none of it is wanted); SYSTEM.VA is not
   * kept at all, its $REFPOS1 block is written out of the parsed positions
   * when a workspace is built. null when there is nothing. */
  var RAW_MARKERS = {
    'FRAME.DG': function (t) { return /^\s*Tool Frame\s*$/m.test(t) && /^\s*User Frame\s*$/m.test(t); },
    'CURPOS.DG': function (t) { return /CURRENT\s+ROBOT\s+POSITION/i.test(t); },
    'POSREG.VA': function (t) { return /\[\*POSREG\*\]/.test(t); },
    'NUMREG.VA': function (t) { return /\[\*NUMREG\*\]/.test(t); },
    'DCSVRFY.DG': function (t) { return /^DCS Version:/m.test(t); }
  };

  function rawFiles(texts, parsed) {
    var raw = {}, any = false;
    var keep = function (name, text) { raw[name] = text; any = true; };
    if (texts.symotn && parsed.spec) keep('SYMOTN.VA', trimSymotn(unwrap(texts.symotn)));
    [['frame', 'FRAME.DG'], ['curpos', 'CURPOS.DG'], ['posreg', 'POSREG.VA'], ['numreg', 'NUMREG.VA'], ['dcs', 'DCSVRFY.DG']].forEach(function (p) {
      if (!texts[p[0]]) return;
      var t = unwrap(texts[p[0]]);
      if (RAW_MARKERS[p[1]](t)) keep(p[1], t);
    });
    return any ? raw : null;
  }

  /* The lines of SYMOTN.VA that SimBot's parseSymotn can use, nothing else.
   * It looks a field up by its qualified name anywhere in the text, so every
   * line holding one of those names is kept; an array is found by its header
   * line and read from the rows under it, so those come with it. The sim
   * tests hold this to giving the same answer as the whole file. */
  var SYMOTN_NAMES = ['$SCR_GRP[1].$ROBOT_NAME', '$SCR_GRP[1].$ROBOT_MODEL', '$MRR_GRP[1].$PAYLOAD', '$GROUP[1].$PAYLOAD', '$PARAM_GROUP[1].$SPEEDLIM', '$PARAM_GROUP[1].$ROTSPEEDLIM',
    '$PARAM2_GRP[1].$J23LWLIM_DF', '$PARAM2_GRP[1].$J23UPLIM_DF', '$MRR2_GRP[1].$J23LWLIM_DF', '$MRR2_GRP[1].$J23UPLIM_DF'];
  var SYMOTN_ROBOT = /\$SCR_GRP\[\d+\]\.\$ROBOT_NAME/;
  var SYMOTN_ARRAY = /\$(?:LOWERLIMS|UPPERLIMS|LOWERLIMSDF|UPPERLIMSDF)\s+ARRAY\[\d+\]|(?:PARAM_GROUP|MRR_GRP)\[1\]\.\$JNTVELLIM\s+ARRAY\[\d+\]/;

  function trimSymotn(text) {
    var lines = String(text).split(/\r\n|\r|\n/), out = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i], hit = SYMOTN_ROBOT.test(ln);
      for (var k = 0; !hit && k < SYMOTN_NAMES.length; k++) hit = ln.indexOf(SYMOTN_NAMES[k]) >= 0;
      if (hit) { out.push(ln); continue; }
      if (SYMOTN_ARRAY.test(ln)) {
        out.push(ln);
        while (i + 1 < lines.length && /^\s*\[\d+\]/.test(lines[i + 1])) out.push(lines[++i]);
      }
    }
    return out.join('\n') + '\n';
  }

  /* Names of the backup files read for the sim, whatever case they come in. */
  var SIM_FILES = {
    'symotn.va': 'symotn', 'frame.dg': 'frame', 'curpos.dg': 'curpos', 'system.va': 'system',
    'posreg.va': 'posreg', 'numreg.va': 'numreg', 'dcsvrfy.dg': 'dcs'
  };

  /* files: [{name, ...}], read(file) -> Promise<string>. Resolves to a bundle
   * or null. A file that fails to read is simply absent. */
  function readBundle(files, read, source) {
    var want = {}, jobs = [];
    (files || []).forEach(function (f) {
      var k = SIM_FILES[String(f.name).toLowerCase()];
      if (k && !want[k]) want[k] = f;
    });
    var texts = {};
    Object.keys(want).forEach(function (k) {
      jobs.push(Promise.resolve().then(function () { return read(want[k]); })
        .then(function (t) { texts[k] = t; }, function () { /* absent */ }));
    });
    if (!jobs.length) return Promise.resolve(null);
    return Promise.all(jobs).then(function () { return bundleFromTexts(texts, source); });
  }

  /* ---- the active model ---- */

  /* The robot library is handed to SimBot's loadLibrary once, on first need. */
  function ensureLibrary(lib) {
    if (lib.ROBOT_LIBRARY && !lib.__libraryLoaded) { lib.loadLibrary(lib.ROBOT_LIBRARY); lib.__libraryLoaded = true; }
  }

  function models() {
    var sim = F();
    if (!sim) return [];
    ensureLibrary(sim);
    return Object.keys(sim.MODELS).filter(function (k) { return sim.canSimulate(k); }).sort();
  }

  /* Point the maths at this library's robot. Cheap when nothing changed. */
  function use(sim) {
    var lib = F();
    if (!lib) { cur = { sim: sim, rev: -1, st: emptyStatus() }; return cur.st; }
    if (cur.sim === sim && cur.rev === (sim ? sim.rev || 0 : -1) && cur.st.ready) return cur.st;
    var st = emptyStatus();
    st.ready = true;
    ensureLibrary(lib);
    var spec = sim && sim.spec, key = null;
    if (sim && sim.manual && lib.canSimulate(sim.manual)) { key = sim.manual; st.from = 'manual'; }
    else if (spec) {
      var k = lib.modelFor(spec);
      if (k && lib.canSimulate(k)) { key = k; st.from = 'backup'; }
      else if (k) st.problems.push('This backup is for a ' + (spec.robot || spec.model) + ', which is in the robot library but cannot be simulated: ' + lib.MODELS[k].solver + '.');
      else st.problems.push('This backup is for a ' + (spec.robot || spec.model || 'robot') + ', which is not in the robot library. Pick the nearest model by hand.');
    }
    if (key) {
      lib.setModel(key, true);                    // force: puts the model's own limits back
      if (spec && lib.modelFor(spec) === key && lib.useControllerLimits(spec)) st.limitsFrom = 'controller';
      else st.limitsFrom = 'model';
      st.key = key;
      if (spec && st.from === 'manual') st.problems = st.problems.concat(lib.compareModel(spec).problems.slice(0, 1));
      else if (spec) st.notes = st.notes.concat(lib.compareModel(spec).notes);
    }
    st.framesKnown = !!(sim && sim.frames);
    st.rev = ++rev;
    cur = { sim: sim, rev: sim ? sim.rev || 0 : -1, st: st };
    return st;
  }
  var rev = 0;

  function status() { return cur.st; }

  /* ---- what a taught point means for this robot ---- */

  var AX = ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'];
  var TOL = 0.01;                                 // degrees past a limit that still counts as inside

  var verdicts = typeof WeakMap === 'function' ? new WeakMap() : null;

  function num(g, k) { var c = g.coords[k]; return c && isFinite(c.value) ? c.value : null; }

  /* The best of the equivalent angles v + 360k for an axis: the one nearest
   * its travel, and by how much it misses it (0 = inside). */
  function fitAxis(v, lo, hi) {
    var best = v, miss = Infinity;
    for (var k = -2; k <= 2; k++) {
      var w = v + 360 * k, d = w < lo ? lo - w : w > hi ? w - hi : 0;
      if (d < miss - 1e-9) { miss = d; best = w; }
    }
    return { v: best, miss: miss };
  }

  function frameRec(table, n) {
    if (n === 0) return { x: 0, y: 0, z: 0, w: 0, p: 0, r: 0 };
    return table && table[n] ? table[n] : null;
  }

  /* Check joint angles against the active limits: each axis' travel, and J2+J3
   * against the interference limit of an arm that has one ({ pair: true }). */
  function limitCheck(sim, j) {
    var L = sim.LIMITS, over = [], margin = Infinity;
    for (var i = 0; i < 6; i++) {
      var lo = L[i][0], hi = L[i][1];
      if (j[i] < lo - TOL) over.push({ axis: i, by: lo - j[i] });
      else if (j[i] > hi + TOL) over.push({ axis: i, by: j[i] - hi });
      else margin = Math.min(margin, j[i] - lo, hi - j[i]);
    }
    var r = sim.J23.range;
    if (r) {
      var s = sim.j23Of(j);
      if (s < r[0] - TOL) over.push({ pair: true, by: r[0] - s });
      else if (s > r[1] + TOL) over.push({ pair: true, by: s - r[1] });
      else margin = Math.min(margin, s - r[0], r[1] - s);
    }
    return { over: over, margin: margin === Infinity ? 0 : margin };
  }

  function configText(sim, branch, turns) {
    return sim.formatConfig({ flip: branch.flip, elbowDown: branch.elbowDown, back: branch.back, turns: turns });
  }

  /* Verdict for one position group (parser.js: {rep, uf, ut, config, coords}).
   *   status: ok | limit | unreach | config | unknown | nomodel
   * limit   - the arm gets there but an axis is past its travel (over[])
   * unreach - no arm configuration reaches the point
   * config  - reachable, but not in the configuration the point was taught in
   * unknown - cannot be judged from what is loaded (note says why)
   * `joints` is the solution judged, `margin` the closest any axis comes to a
   * limit (degrees), `config` the configuration text of that solution. */
  function verdict(g, sim, st) {
    sim = sim || cur.sim; st = st || cur.st;
    var lib = F();
    if (!lib || !st.key) return { status: 'nomodel' };
    var hit = verdicts && verdicts.get(g);
    if (hit && hit.rev === st.rev) return hit.v;
    var v = judge(g, sim, st, lib);
    if (verdicts) verdicts.set(g, { rev: st.rev, v: v });
    return v;
  }

  function judge(g, sim, st, lib) {
    var res;
    if (g.rep === 'joint') {
      var j = AX.map(function (k) { return num(g, k); });
      if (j.some(function (x) { return x === null; })) return { status: 'unknown', note: 'incomplete joint position' };
      res = limitCheck(lib, j);
      // the tool a taught joint position names, when FRAME.DG has it; else the faceplate
      var jt = g.ut ? frameRec(sim && sim.frames && sim.frames.utool, g.ut) : null;
      return { status: res.over.length ? 'limit' : 'ok', joints: j, over: res.over, margin: res.margin,
        at: { tool: jt ? lib.wprToPose(jt) : null, uframe: null, tcp: lib.fk(j, jt ? lib.wprToPose(jt) : null) } };
    }
    var x = num(g, 'X'), y = num(g, 'Y'), z = num(g, 'Z');
    if (x === null || y === null || z === null) return { status: 'unknown', note: 'incomplete position' };
    var pose = { x: x, y: y, z: z, w: num(g, 'W') || 0, p: num(g, 'P') || 0, r: num(g, 'R') || 0 };
    var uf = g.uf == null ? 0 : g.uf, ut = g.ut == null ? 0 : g.ut;
    var frames = sim && sim.frames;
    var uframe = frameRec(frames && frames.uframe, uf), utool = frameRec(frames && frames.utool, ut);
    if (!uframe || !utool) {
      return { status: 'unknown', note: !frames
        ? 'no FRAME.DG loaded, so UF' + uf + '/UT' + ut + ' are not known'
        : (!uframe ? 'UF' + uf : 'UT' + ut) + ' is not in FRAME.DG' };
    }
    var tcp = lib.mul(lib.wprToPose(uframe), lib.wprToPose(pose));
    var tool = ut === 0 ? null : lib.wprToPose(utool);
    var sols = lib.ikAll(tcp, tool);
    // where the point is, for drawing it even when no arm can take it
    var at = { tcp: tcp, tool: tool, uframe: uf === 0 ? null : lib.wprToPose(uframe) };
    if (!sols.length) return { status: 'unreach', at: at, note: 'out of reach in UF' + uf + '/UT' + ut };
    var cfg = g.config ? lib.parseConfig(g.config) : null;
    var pool = cfg ? sols.filter(function (s) { return lib.sameConfig(s.branch, cfg); }) : sols;
    if (!pool.length) {
      return { status: 'config', at: at, note: 'not reachable as ' + g.config + '; reachable as ' +
        sols.map(function (s) { return configText(lib, s.branch, [0, 0, 0]).split(',')[0]; })
          .filter(function (c, i, a) { return a.indexOf(c) === i; }).join(', ') };
    }
    var L = lib.LIMITS, best = null;
    pool.forEach(function (s) {
      var jj = s.j.slice(), miss = 0, turns = [0, 0, 0];
      for (var i = 0; i < 6; i++) {
        var w = jj[i], d;
        if (cfg && (i === 0 || i === 3 || i === 5)) {
          // the taught turn count says which of the equivalent angles it is
          var t = cfg.turns[i === 0 ? 0 : i === 3 ? 1 : 2];
          w = (((w + 180) % 360) + 360) % 360 - 180 + 360 * t;
          d = w < L[i][0] ? L[i][0] - w : w > L[i][1] ? w - L[i][1] : 0;
        } else {
          var f = fitAxis(w, L[i][0], L[i][1]);
          w = f.v; d = f.miss;
        }
        jj[i] = w; miss += d;
      }
      var r23 = lib.J23.range, s23 = r23 ? lib.j23Of(jj) : 0;
      if (r23) miss += Math.max(0, r23[0] - s23, s23 - r23[1]);
      turns = [Math.floor((jj[0] + 180) / 360), Math.floor((jj[3] + 180) / 360), Math.floor((jj[5] + 180) / 360)];
      if (!best || miss < best.miss - 1e-9) best = { j: jj, miss: miss, branch: s.branch, turns: turns };
    });
    res = limitCheck(lib, best.j);
    return {
      status: res.over.length ? 'limit' : 'ok',
      joints: best.j, over: res.over, margin: res.margin, at: at,
      config: configText(lib, best.branch, best.turns)
    };
  }

  /* A verdict as words. cls: '' (fine) | 'ok' | 'warn' | 'info'. */
  function describe(v) {
    var lib = F();
    switch (v && v.status) {
      case 'ok': return { text: 'ok', cls: 'ok', title: 'Reachable' + (v.config ? ' as ' + v.config : '') +
        (v.margin !== undefined ? ' — closest limit is ' + v.margin.toFixed(1) + '° away' : '') };
      case 'limit': return {
        text: v.over.map(function (o) { return (o.pair ? 'J2+J3' : AX[o.axis]) + ' +' + o.by.toFixed(1) + '° past'; }).join(', '),
        cls: 'warn', title: 'Reached, but past the travel limit' + (lib ? ': ' + v.over.map(function (o) {
          if (o.pair) return 'J2+J3 ' + lib.j23Of(v.joints).toFixed(1) + (lib.J23.range ? ' (' + lib.J23.range[0] + '..' + lib.J23.range[1] + ', the two arms meet)' : '');
          return AX[o.axis] + ' ' + v.joints[o.axis].toFixed(1) + ' (' + lib.LIMITS[o.axis][0] + '..' + lib.LIMITS[o.axis][1] + ')';
        }).join(', ') : '') };
      case 'unreach': return { text: 'out of reach', cls: 'warn', title: v.note };
      case 'config': return { text: 'wrong config', cls: 'warn', title: v.note };
      case 'unknown': return { text: '—', cls: '', title: 'Not checked: ' + v.note };
      default: return { text: '', cls: '', title: 'No robot model' };
    }
  }

  /* ---- Program checks ----
   * One finding per taught point a program actually moves to and the robot
   * cannot take. `programs` is state.programs-shaped ({NAME: {parsed}}). */
  function pointFindings(programs) {
    var out = [], st = cur.st;
    if (!F() || !st.key) return out;
    Object.keys(programs).forEach(function (name) {
      var parsed = programs[name].parsed;
      if (!parsed.positions.length) return;
      var firstUse = {};
      parsed.lines.forEach(function (ln) {
        if (!ln.motion) return;
        var re = /\bP\[\s*(\d+)/g, m;
        while ((m = re.exec(ln.text)) !== null) if (firstUse[m[1]] === undefined) firstUse[m[1]] = ln.num;
      });
      parsed.positions.forEach(function (pos) {
        var g = pos.groups[0];
        if (!g || firstUse[pos.id] === undefined) return;       // taught but never moved to
        var v = verdict(g);
        if (v.status !== 'limit' && v.status !== 'unreach' && v.status !== 'config') return;
        var label = 'P[' + pos.id + (pos.name ? ':' + pos.name : '') + ']';
        var where = (g.rep === 'joint' ? '' : ' in UF' + (g.uf == null ? 0 : g.uf) + '/UT' + (g.ut == null ? 0 : g.ut));
        out.push({
          severity: 'error',
          rule: v.status === 'limit' ? 'point-limit' : 'point-unreachable',
          message: name + ' ' + label + where + ': ' + (v.status === 'limit' ? describe(v).title.replace(/^Reached, but p/, 'P') : v.note) +
            ' (' + st.key + ', limits from ' + st.limitsFrom + ')',
          refs: [{ prog: name, line: firstUse[pos.id] }]
        });
      });
    });
    return out;
  }

  /* ---- position registers ----
   * A cell teaches almost everything into PR[n], so P[n] alone covers little.
   * A PR is judged like a taught point, with two differences:
   *  - a Cartesian PR has no frame of its own: it is read in whichever
   *    UFRAME / UTOOL the program has selected at the move, so the verdict is
   *    per (UF, UT) pair of the lines that use it, or of a pair picked by hand;
   *  - its value is the one SAVED in POSREG.VA. A program that computes the PR
   *    at run time moves somewhere else, which only slice 3's run can say.
   * Only PRs a move goes TO are places. One used as Offset,PR[n], in an OFFSET
   * CONDITION or to set a frame is a delta and is left alone; one used both
   * ways is judged for its target uses. */

  var simProgs = typeof WeakMap === 'function' ? new WeakMap() : null;

  /* js/parser.js's program in SimBot's shape: steps from SimBot's own
   * classifier, run over each logical line (a wrapped instruction's rows
   * joined, as SimBot joins them). */
  function simProgram(parsed) {
    var hit = simProgs && simProgs.get(parsed);
    if (hit) return hit;
    var lib = F(), warnings = [];
    var steps = parsed.lines.map(function (ln) {
      var logical = String(ln.raw).split('\n').map(function (t) { return t.trim(); }).filter(Boolean).join(' ').replace(/;\s*$/, '');
      return lib.parseStep(logical, warnings);
    });
    var prog = { name: parsed.name, steps: steps, warnings: warnings };
    if (simProgs) simProgs.set(parsed, prog);
    return prog;
  }

  var bodyOf = function (raw) { return String(raw || '').replace(/^\s*\d+\s*:\s*/, '').trim(); };

  /* Where every PR is used, over programs ({NAME: {parsed}}):
   *   byPr[n] = { targets: [{prog, line, utool, uframe}], offsets, frames, computed: [{prog, line}] }
   * utool / uframe are { n } or { n: null, reason }. `indirect` lists moves to
   * PR[R[k]], whose place is not known until the register is read. */
  /* inheritedFrame reads every program's steps once per question, which is
   * what made a 1000-program library cost over a second. Its answer only
   * depends on the program's callers, and theirs up to four levels, so it is
   * handed just those: the same result, from a few programs instead of all.
   * (Its "backup habit" fallback is not used here, so it needs no more.)
   * progs: Map name -> SimBot-shape program. Returns name -> {values()}. */
  function callerFinder(progs) {
    var callers = null;
    var callerIndex = function () {
      if (callers) return callers;
      callers = {};
      progs.forEach(function (p, pname) {
        p.steps.forEach(function (s) {
          var body = bodyOf(s.raw), m = /\bCALL\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(body);
          if (!m || body.charAt(0) === '!') return;
          var k = m[1].toUpperCase();
          (callers[k] = callers[k] || {})[pname] = true;
        });
      });
      return callers;
    };
    return function (name) {
      var idx = callerIndex(), seen = {}, level = [String(name).toUpperCase()], out = [];
      for (var depth = 0; depth <= 5 && level.length; depth++) {
        var next = [];
        level.forEach(function (n) {
          Object.keys(idx[n] || {}).forEach(function (c) {
            if (seen[c]) return;
            seen[c] = true;
            out.push(progs.get(c));
            next.push(c.toUpperCase());
          });
        });
        level = next;
      }
      return { values: function () { return out; } };
    };
  }

  function prUses(programs) {
    var lib = F();
    var progs = new Map(), byPr = {}, indirect = [];
    Object.keys(programs).forEach(function (name) { progs.set(name, simProgram(programs[name].parsed)); });
    var callerClosure = callerFinder(progs);
    var get = function (n) { return byPr[n] || (byPr[n] = { targets: [], offsets: 0, frames: 0, computed: [] }); };

    progs.forEach(function (p, name) {
      var inherited = {};
      var initial = function (kind) {
        if (inherited[kind]) return inherited[kind];
        var inh = lib.inheritedFrame(callerClosure(name), name, kind), r;
        if (inh && inh.how === 'caller' && inh.n !== null) r = { n: inh.n, how: 'caller' };
        else if (inh && inh.n === null && inh.conflict) r = { n: null, reason: 'its callers disagree on ' + kind + '_NUM' };
        else r = { n: null, reason: kind + '_NUM is not set here or by any caller' };
        return (inherited[kind] = r);
      };
      var cur2 = { UTOOL: null, UFRAME: null };       // null = still the inherited one
      var now = function (kind) { return cur2[kind] || initial(kind); };

      var depth = 0;                                   // inside an IF-THEN / FOR block
      p.steps.forEach(function (s) {
        if (s.kind !== 'motion') {
          var b0 = bodyOf(s.raw), fm;
          // a remark or a line the programmer disabled does nothing, whatever it says
          if (!b0 || b0.charAt(0) === '!' || b0.slice(0, 2) === '//') return;
          if (/^IF\b.*\bTHEN$/i.test(b0) || /^FOR\b/i.test(b0)) { depth++; return; }
          if (/^(ENDIF|ENDFOR)\b/i.test(b0)) { depth = Math.max(0, depth - 1); return; }
          if ((fm = /^(UTOOL|UFRAME)_NUM\s*=\s*(\d+)\s*$/i.exec(b0))) {
            var which = fm[1].toUpperCase();
            // text order is only an answer for a statement that always runs
            cur2[which] = depth
              ? { n: null, reason: which + '_NUM is set inside an IF or FOR block at line ' + s.n }
              : { n: +fm[2], how: 'set' };
            return;
          }
          if ((fm = /\b(UTOOL|UFRAME)_NUM\s*=/i.exec(b0))) {
            cur2[fm[1].toUpperCase()] = { n: null, reason: fm[1].toUpperCase() + '_NUM is set from a register or conditionally at line ' + s.n };
            return;
          }
        }
        if (s.kind === 'motion') {
          s.targets.forEach(function (t) {
            if (t.kind !== 'PR') return;
            if (t.register !== undefined) { indirect.push({ prog: name, line: s.n }); return; }
            get(t.id).targets.push({ prog: name, line: s.n, utool: now('UTOOL'), uframe: now('UFRAME') });
          });
          if (s.options && s.options.offsetPr !== null && s.options.offsetPr !== undefined) get(s.options.offsetPr).offsets++;
          return;
        }
        var body = bodyOf(s.raw), m;
        if ((m = /^(?:TOOL_)?OFFSET\s+CONDITION\s+PR\s*\[\s*(\d+)/i.exec(body))) get(+m[1]).offsets++;
        else if ((m = /^(?:UFRAME|UTOOL)\s*\[[^\]]*\]\s*=\s*PR\s*\[\s*(\d+)/i.exec(body))) get(+m[1]).frames++;
        else if ((m = /^PR\s*\[\s*(\d+)[^\]]*\]\s*=/i.exec(body))) get(+m[1]).computed.push({ prog: name, line: s.n });
      });
    });
    return { byPr: byPr, indirect: indirect };
  }

  /* A PR as the position group judge() reads. */
  function prGroup(r, uf, ut) {
    var coords = {};
    Object.keys(r.coords || {}).forEach(function (k) { coords[k] = { value: r.coords[k] }; });
    return { rep: r.rep === 'joint' ? 'joint' : 'cartesian', uf: uf, ut: ut, config: r.config || null, coords: coords };
  }

  var pairText = function (uf, ut) { return 'UF' + uf + '/UT' + ut; };

  /* The answer for every taught PR of group 1:
   *   report[n] = { n, comment, rep, kind, computed, uses, rows }
   * kind: judged | offset (a delta, not a place) | unused (Cartesian, no use,
   *       no pair picked).
   * rows: [{ uf, ut, from: 'use'|'picked'|null, lines: [{prog, line}], v }]
   * `posregs` is the ACTIVE library's POSREG (state.extern.posregs): a
   * connected robot speaks only for its own library, a backup for its own.
   * `sim.prFrames` = { n: {uf, ut} } holds the pairs picked by hand. null when
   * there is no model or no POSREG, because then there is nothing to say. */
  function prReport(programs, posregs, sim) {
    var st = cur.st, lib = F();
    if (!lib || !st.key || !posregs || !posregs.length) return null;
    var uses = prUses(programs), picked = (sim && sim.prFrames) || {}, out = {};
    posregs.forEach(function (r) {
      if (r.group !== 1 || r.rep === 'uninitialized') return;
      var u = uses.byPr[r.index] || { targets: [], offsets: 0, frames: 0, computed: [] };
      var rep = { n: r.index, comment: r.comment, rep: r.rep, kind: 'judged', computed: u.computed, uses: u.targets.length, rows: [] };
      var lines = u.targets.map(function (t) { return { prog: t.prog, line: t.line }; });
      var pick = picked[r.index];
      if (!u.targets.length && (u.offsets || u.frames) && !pick) { rep.kind = 'offset'; out[r.index] = rep; return; }

      var vOf = function (uf, ut) { return judge(prGroup(r, uf, ut), sim, st, lib); };
      if (r.rep === 'joint') {
        rep.rows.push({ uf: null, ut: null, from: null, lines: lines, v: vOf(null, null) });
      } else if (pick && isFinite(pick.uf) && isFinite(pick.ut)) {
        rep.rows.push({ uf: pick.uf, ut: pick.ut, from: 'picked', lines: lines, v: vOf(pick.uf, pick.ut) });
      } else if (!u.targets.length) {
        rep.kind = 'unused';
        rep.rows.push({ uf: null, ut: null, from: null, lines: [], v: { status: 'unknown', note: 'no motion line uses it, so its frames are not known — pick a UF/UT' } });
      } else {
        var groups = {}, order = [];
        u.targets.forEach(function (t) {
          var k = t.uframe.n !== null && t.utool.n !== null ? t.uframe.n + '/' + t.utool.n : 'x:' + (t.uframe.n === null ? t.uframe.reason : t.utool.reason);
          if (!groups[k]) { groups[k] = { uf: t.uframe.n, ut: t.utool.n, reason: k.slice(0, 2) === 'x:' ? k.slice(2) : null, lines: [] }; order.push(k); }
          groups[k].lines.push({ prog: t.prog, line: t.line });
        });
        order.forEach(function (k) {
          var g = groups[k];
          rep.rows.push({
            uf: g.uf, ut: g.ut, from: g.reason ? null : 'use', lines: g.lines,
            v: g.reason ? { status: 'unknown', note: g.reason + ' — pick a UF/UT' } : vOf(g.uf, g.ut)
          });
        });
      }
      out[r.index] = rep;
    });
    return out;
  }

  /* One row of a PR report as words. */
  function describePrRow(row, rep) {
    var d = describe(row.v);
    var pair = row.uf === null || row.ut === null ? '' : pairText(row.uf, row.ut) + (row.from === 'picked' ? ' (picked)' : '');
    var saved = rep.computed.length;
    var title = (pair ? pair + ': ' : '') + d.title +
      (saved ? '. From the value saved in POSREG.VA: the program writes PR[' + rep.n + '] at ' +
        rep.computed.slice(0, 3).map(function (c) { return c.prog + ' line ' + c.line; }).join(', ') + ', so the move may not go here.' : '');
    return { text: d.text && saved && row.v.status !== 'unknown' ? d.text + ' · saved' : d.text, pair: pair, cls: d.cls, title: title };
  }

  /* Program checks for the PRs a move goes to. A verdict is 'warn' instead of
   * 'error' when the program also computes the PR: the saved value is then not
   * what the move uses. */
  function prFindings(report) {
    var out = [], st = cur.st;
    if (!report || !st.key) return out;
    Object.keys(report).forEach(function (n) {
      var rep = report[n];
      rep.rows.forEach(function (row) {
        var v = row.v;
        if (!row.lines.length || (v.status !== 'limit' && v.status !== 'unreach' && v.status !== 'config')) return;
        var saved = rep.computed.length;
        var label = 'PR[' + n + (rep.comment ? ':' + rep.comment : '') + ']';
        var pair = row.uf === null || row.ut === null ? '' : ' in ' + pairText(row.uf, row.ut) + (row.from === 'picked' ? ' (picked)' : '');
        out.push({
          severity: saved ? 'warn' : 'error',
          rule: v.status === 'limit' ? 'point-limit' : 'point-unreachable',
          message: label + pair + ': ' + (v.status === 'limit' ? describe(v).title.replace(/^Reached, but p/, 'P') : v.note) +
            (saved ? ' — from the saved value; the program writes it at ' + rep.computed[0].prog + ' line ' + rep.computed[0].line : '') +
            ' (' + st.key + ', limits from ' + st.limitsFrom + ')',
          refs: row.lines.slice(0, 40)
        });
      });
    });
    return out;
  }

  /* ---- geometry for js/robotview.js ----
   * Everything is in FANUC WORLD coordinates (origin on the J1 axis at the J2
   * height), the frame the positions are written against; SimBot's base_link
   * sits d1 below it. Pure functions, no DOM: robotview.js only draws what
   * these return. */

  var LINKS = ['base_link', 'link_1', 'link_2', 'link_3', 'link_4', 'link_5', 'link_6'];

  /* The arm as one polyline from the floor plate out to the faceplate:
   * through every link origin of the model's own joint tree when the library
   * has one (it is what the pendant's arm is made of), through the solver's
   * frames when it has not. */
  function armPoints(j) {
    var lib = F(), d1 = lib.GEOM.d1;
    var frames = lib.fkFrames(j), poses = null;
    try { poses = lib.linkPoses(j); } catch (e) { poses = null; }
    if (!poses || !LINKS.every(function (n) { return poses[n]; })) poses = frames;
    var pts = LINKS.map(function (n) { var o = lib.origin(poses[n]); return [o[0], o[1], o[2] - d1]; });
    var fp = lib.origin(frames.faceplate);
    pts.push([fp[0], fp[1], fp[2] - d1]);
    return pts;
  }

  function triadOf(lib, T, len, label, dim) {
    return { o: lib.origin(T), x: lib.axis(T, 0), y: lib.axis(T, 1), z: lib.axis(T, 2), len: len, label: label || '', dim: !!dim };
  }

  function reachOf(lib) { var g = lib.GEOM; return g.a1 + Math.hypot(g.a2 + g.a3, g.d4); }

  function baseGeometry(lib) {
    var r = reachOf(lib);
    return {
      fit: { center: [0, 0, 0], radius: r * 1.05 },
      floor: { z: -lib.GEOM.d1 },
      lines: [], dots: [],
      triads: [triadOf(lib, lib.identity(), r * 0.12, 'world', true)],
      note: ''
    };
  }

  /* One taught point or PR: the arm that takes it (red when an axis is past
   * its travel), the point's own frame, and the user frame it is read in.
   * `v` is a verdict (verdict() / a prReport row's v). */
  function pointGeometry(v, o) {
    var lib = F(), st = cur.st;
    if (!lib || !st.key) return null;
    o = o || {};
    var g = baseGeometry(lib), r = reachOf(lib);
    if (!v || (!v.at && !v.joints)) {
      g.note = '';                       // the reason is written under the view
      return g;
    }
    if (v.at && v.at.uframe) g.triads.push(triadOf(lib, v.at.uframe, r * 0.12, o.uf !== undefined && o.uf !== null ? 'UF' + o.uf : 'UF', true));
    if (v.joints) {
      var pts = armPoints(v.joints);
      g.lines.push({ pts: pts, color: v.status === 'limit' ? 'warn' : 'arm', w: 3 });
      var fp = lib.origin(lib.fk(v.joints, null));
      if (v.at && v.at.tool) g.lines.push({ pts: [fp, lib.origin(v.at.tcp)], color: 'muted', w: 1.5, dash: [4, 3] });
      pts.forEach(function (p, i) { if (i < pts.length - 1) g.dots.push({ p: p, color: v.status === 'limit' ? 'warn' : 'arm', r: 2.5 }); });
    }
    if (o.zone && o.zone.points) {
      // where the tool point can be while the output is ON: the sampled cloud and its box
      o.zone.points.forEach(function (p) { g.dots.push({ p: p, color: 'ref', r: 1.3 }); });
      var a = o.zone.min, b = o.zone.max;
      (o.zone.surface || []).forEach(function (line) { g.lines.push({ pts: line, color: 'muted', w: 1 }); });
      // close in on it: a zone a few centimetres across is a dot at the scale of the whole arm
      g.fit = { center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], radius: Math.max(150, Math.max.apply(null, o.zone.size) * 1.6) };
      g.note = 'tool point zone spans ' + o.zone.size.map(function (v) { return v.toFixed(0); }).join(' \u00d7 ') + ' mm (' + (o.zone.tool ? 'UT' + o.zone.tool : 'faceplate') + ', world)';
    }
    if (v.at) g.triads.push(triadOf(lib, v.at.tcp, r * 0.07, o.label || 'point', false));
    if (v.status === 'unreach') g.note = 'no arm configuration reaches this point';
    else if (v.status === 'config') g.note = 'reachable, but not in the taught configuration';
    else if (v.status === 'limit') g.note = 'drawn in the closest solution; red = past a limit';
    return g;
  }

  /* CURPOS.DG: where the arm stands. `cp` is parseCurpos's {joints, uframe,
   * utool}; frames come from the library's FRAME.DG when it has them. */
  function parseCurpos(text) {
    var lib = F();
    if (!lib) return null;
    try { return lib.parseCurpos(unwrap(text)); } catch (e) { return null; }
  }

  function liveGeometry(cp, sim) {
    var lib = F(), st = cur.st;
    if (!lib || !st.key || !cp || !cp.joints) return null;
    var fr = (sim && sim.frames) || null, r = reachOf(lib), notes = [];
    var toolRec = cp.utool ? frameRec(fr && fr.utool, cp.utool) : null;
    var ufRec = cp.uframe ? frameRec(fr && fr.uframe, cp.uframe) : null;
    if (cp.utool && !toolRec) notes.push('UT' + cp.utool + ' is not in FRAME.DG: the tip is drawn at the faceplate');
    if (cp.uframe && !ufRec) notes.push('UF' + cp.uframe + ' is not in FRAME.DG: its frame is not drawn');
    var tool = toolRec ? lib.wprToPose(toolRec) : null;
    var g = baseGeometry(lib);
    var pts = armPoints(cp.joints);
    var past = !lib.withinLimits(cp.joints);
    g.lines.push({ pts: pts, color: past ? 'warn' : 'arm', w: 3 });
    pts.forEach(function (p, i) { if (i < pts.length - 1) g.dots.push({ p: p, color: past ? 'warn' : 'arm', r: 2.5 }); });
    if (ufRec) g.triads.push(triadOf(lib, lib.wprToPose(ufRec), r * 0.12, 'UF' + cp.uframe, true));
    var tcp = lib.fk(cp.joints, tool);
    if (tool) g.lines.push({ pts: [lib.origin(lib.fk(cp.joints, null)), lib.origin(tcp)], color: 'muted', w: 1.5, dash: [4, 3] });
    g.triads.push(triadOf(lib, tcp, r * 0.07, cp.utool ? 'UT' + cp.utool : 'faceplate', false));
    g.note = past ? lib.limitsText(lib.limitsBroken(cp.joints)) : '';
    return { geom: g, tcp: lib.poseToWpr(tcp), joints: cp.joints, config: lib.formatConfig(lib.configOf(cp.joints, tool)), notes: notes, pastLimit: past };
  }

  /* ---- running a program (slice 3) ----
   * SimBot's interpreter walks the program the way the controller would —
   * branches, registers, CALLs — and its planner turns each move into a path
   * of joint samples. This is the adapter between that and what the page has:
   *   programs   state.programs ({NAME: {parsed}})
   *   entry      the program to start from
   *   draft      the editor's unsaved text for the entry, or null for the saved one
   *   extern     state.extern ({registers, posregs}): R[] values and PR[] positions
   *   sim        the library's sim data (frames, controller speed limits)
   * Inputs stay unknown: the interpreter takes an unread DI as OFF and says so
   * in the warnings, rather than a backup's snapshot of them deciding a branch.
   * Timings are indicative, not cycle times (SimBot's own caveat). */

  var runProgs = typeof WeakMap === 'function' ? new WeakMap() : null;

  /* js/parser.js positions as SimBot's /POS map (group 1 only). */
  function positionMap(parsed) {
    var m = new Map();
    (parsed.positions || []).forEach(function (pos) {
      var g = null;
      pos.groups.forEach(function (x) { if (!g && x.group === 1) g = x; });
      if (!g) return;
      var c = g.coords, uf = g.uf == null ? 0 : g.uf, ut = g.ut == null ? 0 : g.ut;
      var v = function (k) { return c[k] ? c[k].value : 0; };
      if (g.rep === 'joint') {
        m.set(pos.id, { id: pos.id, kind: 'joint', uf: uf, ut: ut, j: [v('J1'), v('J2'), v('J3'), v('J4'), v('J5'), v('J6')] });
      } else if (c.X && c.Y && c.Z) {
        m.set(pos.id, { id: pos.id, kind: 'cartesian', uf: uf, ut: ut, x: v('X'), y: v('Y'), z: v('Z'), w: v('W'), p: v('P'), r: v('R'), config: g.config || null });
      }
    });
    return m;
  }

  /* simProgram plus what the interpreter needs: the program's own /POS. */
  function runProgram(parsed, fallbackName) {
    var hit = runProgs && runProgs.get(parsed);
    if (hit) return hit;
    var base = simProgram(parsed);
    var prog = { name: parsed.name || fallbackName, steps: base.steps, warnings: base.warnings.slice(), positions: positionMap(parsed) };
    if (runProgs) runProgs.set(parsed, prog);
    return prog;
  }

  function registersOf(ext) {
    var regs = { r: new Map(), pr: new Map() };
    ((ext && ext.registers) || []).forEach(function (r) { if (isFinite(r.value)) regs.r.set(r.index, r.value); });
    ((ext && ext.posregs) || []).forEach(function (r) {
      if (r.group !== 1 || r.rep === 'uninitialized') return;
      var c = r.coords || {}, v = function (k) { return isFinite(c[k]) ? c[k] : 0; };
      if (r.rep === 'joint') regs.pr.set(r.index, { kind: 'joint', j: [v('J1'), v('J2'), v('J3'), v('J4'), v('J5'), v('J6')], comment: r.comment || '' });
      else regs.pr.set(r.index, { kind: 'cartesian', x: v('X'), y: v('Y'), z: v('Z'), w: v('W'), p: v('P'), r: v('R'), config: r.config || null, comment: r.comment || '' });
    });
    return regs;
  }

  /* Where the arm stands before the first line: the first joint PR of 1-3 (a
   * home), else a joint point the program teaches, else every axis at zero. */
  function startPose(regs, entryProg) {
    for (var id = 1; id <= 3; id++) {
      var rec = regs.pr.get(id);
      if (rec && rec.kind === 'joint') return { j: rec.j.slice(), from: 'PR[' + id + ']' + (rec.comment ? ' ' + rec.comment : '') };
    }
    var found = null;
    if (entryProg) entryProg.positions.forEach(function (p) { if (!found && p.kind === 'joint') found = p; });
    if (found) return { j: found.j.slice(), from: 'a taught joint position' };
    return { j: [0, 0, 0, 0, 0, 0], from: 'all axes at zero' };
  }

  function runPath(o) {
    var lib = F(), st = cur.st, P = global.FanucParser;
    if (!lib) return { error: 'Simulation files are not loaded.' };
    if (!st.key) return { error: 'No robot model for this library.' };
    var entry = o.entry, progs = new Map(), notes = [];
    if (!o.programs[entry]) return { error: 'No such program.' };
    Object.keys(o.programs).forEach(function (name) {
      var parsed = o.programs[name].parsed;
      if (name === entry && o.draft !== null && o.draft !== undefined && P) {
        try { parsed = P.parseLS(o.draft, ''); } catch (e) { notes.push('The draft could not be read, so the saved program ran.'); }
      }
      progs.set(name, runProgram(parsed, name));
    });
    var entryProg = progs.get(entry), regs = registersOf(o.extern);
    var sg = o.signals || { DI: {}, DO: {}, F: {}, GI: {}, R: {} };
    Object.keys(sg.R || {}).forEach(function (n) { regs.r.set(+n, sg.R[n]); });   // a what-if, not the robot's value
    var start = startPose(regs, entryProg);
    var sim = o.sim, spec = sim && sim.spec;
    var close = callerFinder(progs)(entry);
    var inh = { utool: lib.inheritedFrame(close, entry, 'UTOOL'), uframe: lib.inheritedFrame(close, entry, 'UFRAME') };
    var plan;
    try {
      plan = lib.planProgram(progs, (sim && sim.frames) || { utool: {}, uframe: {} }, start.j, regs, {
        entry: entry,
        initialUtool: inh.utool && Number.isInteger(inh.utool.n) ? inh.utool.n : 0,
        initialUframe: inh.uframe && Number.isInteger(inh.uframe.n) ? inh.uframe.n : 0,
        inherited: inh,
        io: { DI: sg.DI || {}, DO: sg.DO || {}, F: sg.F || {}, GI: sg.GI || {} },
        // the controller drives these DOs from where the arm is, so a program
        // that waits on "At Home" reads the geometry (edits included)
        refPositions: refList(sim).filter(function (r) { return r.enabled && r.signal; }),
        blend: true, stopAtPause: true, trace: true,
        axisSpeeds: spec && spec.speeds ? spec.speeds : null,
        speedLim: spec && spec.speedLim ? spec.speedLim : null
      });
    } catch (e) {
      return { error: 'The run failed: ' + (e && e.message || e) };
    }
    if (!(sim && sim.frames)) notes.unshift('No FRAME.DG: every frame is zero, so only moves in UF0/UT0 are placed correctly.');
    // SimBot's note assumes a backup; on a connected robot the registers come
    // from a read that can fail or still be on its way, and that is the fix
    var ex = o.extern || {};
    if (ex.robot && (ex.posregError || ex.posregPending)) {
      plan.warnings = plan.warnings.map(function (w) {
        if (!/targets position registers, but none are loaded/.test(w)) return w;
        return ex.posregError
          ? 'POSREG.VA could not be read from ' + ex.robot + ' (' + ex.posregError + '), so its moves to PR[] are not drawn. Refresh on Registers & I/O, then press Enter in "Run with".'
          : 'POSREG.VA is still being read from ' + ex.robot + ', so its moves to PR[] are not drawn yet. Press Enter in "Run with" once it lands.';
      });
    }
    var env = plan.env, unread = function (s) { return s ? Array.from(s).sort(function (a, b) { return a - b; }) : []; };
    // every input the program and its callees might read (a static scan, so
    // it lists branches this run never took): the ones not set in "Run with",
    // and not a DO the simulation drives itself from a reference position
    var driven = {};
    refList(sim).forEach(function (r) { if (r.enabled && r.signal) driven[r.signal] = true; });
    var inputs = [];
    try {
      inputs = lib.collectInputs(progs, entry).inputs.filter(function (i) {
        return !(sg[i.kind] && sg[i.kind][i.index] !== undefined) && !(i.kind === 'DO' && driven[i.index]);
      }).map(function (i) { return { kind: i.kind, index: i.index, label: (i.label || '').replace(/^(?:ON|OFF|-?\d+)\s*:\s*/i, ''), uses: i.uses }; });
    } catch (e) { inputs = []; }
    return {
      plan: plan, entry: entry, entryName: entryProg.name, model: st.key, start: start, notes: notes,
      warnings: plan.warnings, moves: plan.segments.length, duration: plan.duration,
      steps: plan.executed ? plan.executed.steps : 0,
      inputs: inputs,
      // the last IF ... JMP the run took: where it left when it made no moves
      left: lastJump(plan.trace),
      // inputs the run read with no value: the ones worth setting by hand
      unset: env ? { DI: unread(env.readUnknown.DI), F: unread(env.readUnknown.F), GI: unread(env.readUnknown.GI), R: unread(env.readUnknown.R) } : null
    };
  }

  /* The last jump a traced run took: {prog, line, label, text, after}. The trace has
   * one entry per executed line, so a jump was taken when the entry after a
   * (IF ...,) JMP LBL[n] is not the next line of the same program
   * (a jump to a missing label ends the program instead; a fault-label jump
   * is marked as skipped and never taken). A bare JMP says nothing by itself,
   * so `after` is the IF ... JMP right before it that did not jump, if any. */
  function lastJump(trace) {
    var found = null;
    if (!trace) return null;
    // the line number, the trailing ; and the pendant's live state in comments (F[30:OFF:Set]) go
    var text = function (e) { return e.raw.replace(/^\s*\d+\s*:\s*/, '').replace(/\s*;\s*$/, '').replace(/\[(\d+):(?:ON|OFF|-?\d+)\s*:/gi, '[$1:'); };
    var isJump = function (e) { return (e.kind === 'ifAct' || e.kind === 'jmp') && !e.fault ? /JMP\s+LBL\s*\[\s*(\d+)/i.exec(e.raw) : null; };
    for (var i = 0; i + 1 < trace.length; i++) {
      var e = trace[i], n = trace[i + 1], m = isJump(e);
      if (!m) continue;
      if (n.prog !== e.prog || n.depth !== e.depth || n.line === e.line + 1) continue;
      found = { prog: e.prog, line: e.line, label: +m[1], text: text(e), after: null };
      var p = i > 0 ? trace[i - 1] : null;
      if (e.kind === 'jmp' && p && p.kind === 'ifAct' && isJump(p) && p.prog === e.prog && p.depth === e.depth && p.line === e.line - 1) found.after = { line: p.line, text: text(p) };
    }
    return found;
  }

  /* "DI[17]=ON  F[1]=1  R[30]=2" -> {DI:{17:1}, F:{1:1}, R:{30:2}, ...} and the
   * words that did not parse. Typed by hand, so it is forgiving: ON/OFF/TRUE/
   * FALSE or a number; DO, DI and F take 0/1, GI and R any number; the index
   * in [ ], { } or ( ) or bare (F1=ON), a comment after it ([17:Part Here]),
   * spaces around the =, and : or == for it. Items apart by space, comma or ;. */
  var SIG_ITEM = /(^|[\s,;])(DI|DO|F|GI|R)\s*(?:[\[({]\s*(\d+)\s*(?::[^\])}]*)?[\])}]|(\d+))\s*(?:==|:=|=|:)\s*([-+]?\d*\.?\d+|ON|OFF|TRUE|FALSE)(?=$|[\s,;])/gi;
  function parseSignals(text) {
    var out = { DI: {}, DO: {}, F: {}, GI: {}, R: {} }, bad = [];
    var src = String(text || ''), rest = '', last = 0, m;
    SIG_ITEM.lastIndex = 0;
    while ((m = SIG_ITEM.exec(src))) {
      rest += src.slice(last, m.index + m[1].length) + ' ';
      last = m.index + m[0].length;
      var k = m[2].toUpperCase(), v = m[5].toUpperCase(), w = m[0].slice(m[1].length);
      var num = v === 'ON' || v === 'TRUE' ? 1 : v === 'OFF' || v === 'FALSE' ? 0 : parseFloat(v);
      if (!isFinite(num) || ((k === 'DI' || k === 'DO' || k === 'F') && num !== 0 && num !== 1)) { bad.push(w); continue; }
      out[k][+(m[3] || m[4])] = num;
    }
    rest += src.slice(last);
    rest.split(/[\s,;]+/).filter(Boolean).forEach(function (w) { bad.push(w); });
    return { signals: out, bad: bad };
  }

  /* A position along the run, as the pendant counts: a whole number k is the
   * arm at the end of move k (its taught point; 0 is the start pose), and a
   * fraction between k-1 and k is that far through move k. `i` is the move's
   * index, `f` how far through it, `at` true at a taught point, `start` at 0.
   * Returns null for a run with no moves. */
  function pathPose(run, pos) {
    var lib = F(), segs = run && run.plan ? run.plan.segments : [];
    if (!lib || !segs.length) return null;
    var p = Math.max(0, Math.min(segs.length, +pos || 0));
    var i = Math.max(0, Math.ceil(p) - 1), f = p - i;
    var s = segs[i], at = lib.sampleAt(run.plan, s.t0 + f * s.duration);
    return { i: i, f: f, seg: s, j: at ? at.j : s.samples[0].j, start: p === 0, at: f === 1 };
  }

  /* How many moves a traced run had made when trace entry t ran. */
  function movesBefore(trace, t) {
    var n = 0;
    for (var k = 0; k < t; k++) if (trace[k].move !== null && trace[k].move !== undefined) n = trace[k].move + 1;
    return n;
  }

  /* Indices of the moves that execute a program line (a loop runs it many times). */
  function segmentsAtLine(run, prog, line) {
    var out = [], segs = run && run.plan ? run.plan.segments : [];
    var want = String(prog).toUpperCase();
    segs.forEach(function (s, i) { if (s.lineNo === line && String(s.program).toUpperCase() === want) out.push(i); });
    return out;
  }

  /* The scrubber position a program line stands for, so the arm is drawn
   * where that line leaves it: a move line is the end of its move; a line
   * that does not move is wherever the last move before it (in any program,
   * CALLs included) ended, else the start. A line that runs more than once
   * (a loop) gives its first run at or after position `from`, else its first.
   * From the trace, which has one entry per executed line; past where the
   * trace stops, the program's own line numbers decide. -1 for no moves. */
  function segmentForLine(run, prog, line, from) {
    var segs = run && run.plan ? run.plan.segments : [];
    if (!segs.length) return -1;
    var want = String(prog).toUpperCase(), at = [], tr = run.plan.trace || [];
    tr.forEach(function (e, t) {
      if (e.line !== line || String(e.prog).toUpperCase() !== want) return;
      at.push(e.move !== null && e.move !== undefined ? e.move + 1 : movesBefore(tr, t));
    });
    if (!at.length) {
      // not traced: the moves of this line, else the move before it, else the first after
      segmentsAtLine(run, prog, line).forEach(function (i) { at.push(i + 1); });
      if (!at.length) {
        var before = -1, after = -1;
        segs.forEach(function (s, i) {
          if (String(s.program).toUpperCase() !== want) return;
          if (s.lineNo < line) before = i;
          else if (after < 0) after = i;
        });
        at.push(before >= 0 ? before + 1 : after);
      }
    }
    for (var k = 0; k < at.length; k++) if (at[k] >= (from || 0)) return at[k];
    return at[0];
  }

  /* The program line number a text row belongs to (a wrapped instruction's
   * continuation rows belong to the line above it), and the row a line starts
   * on. Both over the listing text, so an editor's unsaved text works. */
  function lineAtRow(text, row) {
    var rows = String(text).split('\n');
    for (var i = Math.min(row, rows.length - 1); i >= 0; i--) {
      var m = /^\s*(\d+)\s*:/.exec(rows[i]);
      if (m) return +m[1];
      if (/^\/(MN|PROG|POS|END)\b/.test(rows[i].trim())) return null;
    }
    return null;
  }

  function rowOfLine(text, num) {
    var rows = String(text).split('\n'), mn = false;
    for (var i = 0; i < rows.length; i++) {
      var t = rows[i].trim();
      if (/^\/MN\b/.test(t)) { mn = true; continue; }
      if (/^\/(POS|END)\b/.test(t)) mn = false;
      var m = mn && /^\s*(\d+)\s*:/.exec(rows[i]);
      if (m && +m[1] === num) return i;
    }
    return -1;
  }

  /* A move in words. */
  function describeSegment(run, i) {
    var s = run && run.plan ? run.plan.segments[i] : null;
    if (!s) return null;
    var speed = s.speed ? (s.speed.register !== undefined ? 'R[' + s.speed.register + ']' : s.speed.value) + (s.speed.unit === '%' ? '%' : ' ' + s.speed.unit) : '';
    var term = s.term ? (s.term.type === 'FINE' ? 'FINE' : 'CNT' + (s.term.register !== undefined ? ' R[' + s.term.register + ']' : s.term.value)) : '';
    var flags = [];
    if (s.unreachable) flags.push('the straight path leaves the work envelope');
    if (s.limitHits && s.limitHits.length) flags.push(F().limitsText(s.limitHits));
    return {
      program: s.program, line: s.lineNo, type: s.type, label: s.label,
      text: s.type + ' ' + s.label, speed: speed, term: term, pair: 'UF' + s.uframe + '/UT' + s.utool,
      seconds: s.duration, flags: flags
    };
  }

  /* The wireframe of a run: every move as a line (the entry program's green,
   * a called program's amber, a joint move dashed, a move that goes wrong
   * red), the move at `pos` in the accent colour, and the arm where it is. */
  var MAX_PATH_POINTS = 24000;

  function pathGeometry(run, pos) {
    var lib = F(), st = cur.st;
    if (!lib || !st.key || !run || !run.plan) return null;
    var g = baseGeometry(lib), r = reachOf(lib);
    var segs = run.plan.segments, pose = pathPose(run, pos);
    var total = 0;
    segs.forEach(function (s) { total += s.samples.length; });
    var stride = Math.max(1, Math.ceil(total / MAX_PATH_POINTS));
    var own = String(run.entryName).toUpperCase();
    var on = pose && !pose.start ? pose.i : -1;         // the move the arm is on or has just finished
    segs.forEach(function (s, i) {
      var bad = s.unreachable || (s.limitHits && s.limitHits.length);
      var color = i === on ? 'arm' : bad ? 'warn' : String(s.program).toUpperCase() === own ? 'path' : 'ref';
      var pts = [];
      s.samples.forEach(function (x, k) { if (k % stride === 0 || k === s.samples.length - 1) pts.push(x.p); });
      g.lines.push({ pts: pts, color: color, w: i === on ? 3.5 : 2, dash: s.type === 'J' ? [6, 4] : null });
      if (segs.length <= 400) g.dots.push({ p: s.taught, color: color, r: i === on ? 3.5 : 2 });
    });
    if (pose) {
      var s2 = pose.seg, past = !lib.withinLimits(pose.j);
      var pts2 = armPoints(pose.j);
      g.lines.push({ pts: pts2, color: past ? 'warn' : 'arm', w: 3 });
      if (s2.uframePose && s2.uframe) g.triads.push(triadOf(lib, s2.uframePose, r * 0.12, 'UF' + s2.uframe, true));
      var tcp = lib.fk(pose.j, s2.utoolPose || null);
      if (s2.utoolPose) g.lines.push({ pts: [lib.origin(lib.fk(pose.j, null)), lib.origin(tcp)], color: 'muted', w: 1.5, dash: [4, 3] });
      g.triads.push(triadOf(lib, tcp, r * 0.07, s2.utool ? 'UT' + s2.utool : 'faceplate', false));
      g.note = (pose.start ? 'start' : (pose.at ? 'at ' : 'move ') + (pose.i + 1) + ' of ' + segs.length) + (past ? ' · ' + lib.limitsBroken(pose.j).join(', ') + ' past its limit' : '') + (stride > 1 ? ' · path thinned' : '');
    } else g.note = 'this run has no moves';
    return g;
  }

  /* ---- reference positions (slice 4) ----
   * The controller drives a DO ON while every axis is inside its window around
   * a recorded joint pose (SimBot's refpos.js has the maths and the long
   * comment). From a backup's SYSTEM.VA ($REFPOS1, kept as plain objects in
   * sim.refpos), with the user's what-if edits (sim.refEdits, by id) and
   * positions made up here (sim.refTyped) laid over them. Edits are workspace
   * state: they never reach a robot, and every row says whose numbers it shows. */

  var AXN = ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'];

  /* The list to use: the backup's positions with edits applied, then typed ones. */
  function refList(sim) {
    var lib = F();
    if (!lib || !sim) return [];
    var edits = sim.refEdits || {}, out = [];
    (sim.refpos || []).forEach(function (rp) { out.push(edits[rp.id] ? refApply(lib, rp, edits[rp.id]) : rp); });
    (sim.refTyped || []).forEach(function (rp) { out.push(edits[rp.id] ? refApply(lib, rp, edits[rp.id]) : rp); });
    return out.sort(function (a, b) { return a.id - b.id; });
  }

  /* SimBot's withEdits covers angles, windows, enabled and the DO; a comment is
   * FanucStudio's own addition. Once edited a comment is text, never
   * "Uninitialized" again (the controller cannot put it back either). */
  function refApply(lib, rp, edit) {
    /* The controller has no per-axis switch, so an axis is always checked: an "unchecked"
     * axis left in a what-if stored by an earlier build is ignored (a wide window is how an
     * axis is skipped). */
    if (edit && edit.axes) edit = Object.assign({}, edit, { axes: edit.axes.map(function (a) { return a ? { value: a.value, tol: a.tol } : a; }) });
    var r = lib.withEdits(rp, edit);
    if (edit && edit.comment !== undefined) { r.comment = String(edit.comment); r.commentUninit = false; }
    return r;
  }

  /* Does this row differ from the numbers it came from? */
  function refDiffers(lib, rp) {
    if (!rp.original) return false;
    return lib.isEdited(rp) || rp.comment !== rp.original.comment || !!rp.commentUninit !== !!rp.original.commentUninit;
  }

  /* Whose numbers a row shows: 'backup', 'edited' (backup's, changed here) or 'typed'. */
  function refOrigin(rp) {
    var lib = F();
    if (rp.source === 'typed') return 'typed';
    return lib && refDiffers(lib, rp) ? 'edited' : 'backup';
  }

  /* The travel of each axis for this library's robot, [[lo, hi] x 6] in degrees, or null when there is no model. */
  function refAxisLimits(sim) {
    var st = use(sim), lib = F();
    if (!lib || !st.key || !lib.LIMITS) return null;
    return lib.LIMITS.slice(0, 6).map(function (l) { return [l[0], l[1]]; });
  }

  /* Where the tool point is while a reference position's output is ON: the whole window through
   * forward kinematics (low, middle and high of each axis' window, clamped to travel; a sample, not a
   * proof) with the tool `toolNum` of the library's FRAME.DG (0 = the faceplate). World coordinates.
   * null with no robot model or no window to speak of. */
  function refZone(sim, rp, toolNum) {
    var lib = F(), st = use(sim);
    if (!lib || !st.key || !rp || !lib.windowEnvelope) return null;
    var rec = toolNum ? frameRec(sim && sim.frames && sim.frames.utool, toolNum) : null;
    var tool = rec ? lib.wprToPose(rec) : null;
    var fkf = function (j) { return lib.fk(j, tool); };
    var e = lib.windowEnvelope(rp, fkf, null, { limits: lib.LIMITS, maxSamples: 1500 });
    // the zone is a curved solid: its own surface is drawn, the bounding box (min/max) is only its size
    var surface = lib.windowSurface(rp, fkf, { limits: lib.LIMITS }).polylines;
    return { surface: surface, points: e.worldPoints, min: e.min, max: e.max, size: e.size, farthest: e.farthest, samples: e.samples, tool: toolNum || 0 };
  }

  /* An unused slot until someone edits it: then it is a position like any other. */
  function refIsUnused(rp) { return !!rp.unused && refOrigin(rp) === 'backup'; }
  function refLive(list) { return list.filter(function (r) { return !refIsUnused(r); }); }

  /* Would this edit change nothing against the backup's own numbers? */
  function refNoop(sim, id, edit) {
    var lib = F(), base = null;
    (sim.refpos || []).forEach(function (r) { if (r.id === id) base = r; });
    return !!(lib && base && !refDiffers(lib, refApply(lib, base, edit)));
  }

  /* The slots a new position can go to: not taught, and not unreadable (a slot
   * whose listing could not be parsed may hold anything). */
  function refFreeSlots(sim) {
    var bad = {}, taught = {}, free = [];
    ((sim && sim.refInfo && sim.refInfo.unreadable) || []).forEach(function (id) { bad[id] = true; });
    refList(sim).forEach(function (r) { if (!r.unused) taught[r.id] = true; });
    for (var id = 1; id <= 64; id++) if (!taught[id] && !bad[id]) free.push(id);
    return free;
  }

  /* A new position taught from joint angles (the backup's CURPOS, say), onto
   * slot `wantId` or the first free one. Where the slot is on the list as unused
   * it becomes an EDIT of it ({id, edit}): the robot's own untaught copy stays its
   * original, so what is sent is checked against a real read of that slot. With
   * no such row (a library that never listed it) it is made up ({id, typed}).
   * null when there is no free slot. */
  function refTeach(sim, joints, tol, comment, wantId) {
    var lib = F(), free = refFreeSlots(sim);
    var id = wantId ? (free.indexOf(wantId) >= 0 ? wantId : null) : free[0];
    if (!id) return null;
    var row = null;
    refList(sim).forEach(function (r) { if (r.id === id) row = r; });
    if (row && row.unused) {
      return { id: id, edit: { axes: joints.slice(0, 6).map(function (v) { return { value: v, tol: Math.abs(tol) }; }) } };
    }
    return { id: id, typed: lib.teachFrom(joints, { id: id, tol: tol, comment: comment || 'new' }) };
  }

  /* ---- a position built in SimBot ----
   * SimBot's builder sends {type:'simbot.refpos', v:1, position:{id, comment,
   * signal, enabled, axes:[{value, tol} x6]}}. It is text from another window:
   * it is checked here, with the rules a hand edit lives by (the DO number is a
   * whole number up to the highest DO the library knows, the name is up to 32
   * characters from letters, digits and - _ . # / ( ) + : , with single spaces,
   * an enabled position needs a window on some axis), and then it is only ever a
   * what-if. Returns {ok, position} with the checked values, or {ok:false, error}. */
  var COMMENT_OK = /^(?=.{0,32}$)(?:[A-Za-z0-9_.#\/()+:,-]+(?: [A-Za-z0-9_.#\/()+:,-]+)*)?$/;

  function refValidatePosition(pos, opts) {
    var maxDo = (opts && opts.maxDo) || 9999;
    function bad(error) { return { ok: false, error: error }; }
    if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return bad('no position in it');
    if (typeof pos.id !== 'number' || !isFinite(pos.id) || Math.floor(pos.id) !== pos.id || pos.id < 1 || pos.id > 64) return bad('the slot is a whole number from 1 to 64');
    if (!Array.isArray(pos.axes) || pos.axes.length !== 6) return bad('a position has six axes');
    var axes = [];
    for (var i = 0; i < 6; i++) {
      var a = pos.axes[i];
      if (!a || typeof a !== 'object' || typeof a.value !== 'number' || typeof a.tol !== 'number' || !isFinite(a.value) || !isFinite(a.tol)) return bad('J' + (i + 1) + ' needs a number for the angle and for the window');
      if (Math.abs(a.value) > 720 || a.tol < 0 || a.tol > 720) return bad('J' + (i + 1) + ' is out of range (angle within 720\u00b0, window 0 to 720\u00b0)');
      axes.push({ value: a.value, tol: a.tol });
    }
    if (typeof pos.enabled !== 'boolean') return bad('enabled is true or false');
    var signal = pos.signal === undefined ? 0 : pos.signal;
    if (typeof signal !== 'number' || !isFinite(signal) || Math.floor(signal) !== signal || signal < 0 || signal > maxDo) {
      return bad('the DO number is a whole number from 0 (none) to ' + maxDo + (maxDo === 9999 ? '' : ' (the DOs this robot has)'));
    }
    var comment = pos.comment === undefined ? '' : pos.comment;
    if (typeof comment !== 'string' || !COMMENT_OK.test(comment)) return bad('the name is up to 32 characters from letters, digits and - _ . # / ( ) + : , with single spaces between words');
    if (pos.enabled && axes.every(function (x) { return x.tol === 0; })) return bad('an enabled position needs a window on at least one axis: every window is 0');
    return { ok: true, position: { id: pos.id, comment: comment, signal: signal, enabled: pos.enabled, axes: axes } };
  }

  /* Where a checked position goes in a library: an EDIT of the slot when the
   * list has a row for it (taught or unused: the row stays the original, so what
   * is sent later is checked against a real read of the slot), else a position
   * made up here. {id, edit, overTaught} | {id, typed}. null for a slot whose
   * listing could not be parsed (it may hold anything). */
  function refFromBuilder(sim, pos) {
    var bad = (sim && sim.refInfo && sim.refInfo.unreadable) || [];
    if (bad.indexOf(pos.id) >= 0) return null;
    var row = null;
    refList(sim).forEach(function (r) { if (r.id === pos.id) row = r; });
    var axes = pos.axes.map(function (a) { return { value: a.value, tol: a.tol }; });
    if (row && row.source !== 'typed') {
      return { id: pos.id, overTaught: !row.unused, edit: { axes: axes, enabled: pos.enabled, signal: pos.signal, comment: pos.comment } };
    }
    return {
      id: pos.id,
      typed: {
        id: pos.id, comment: pos.comment, enabled: pos.enabled, signal: pos.signal, uop: null, home: false, source: 'typed', commentUninit: false,
        axes: axes.map(function (a) { return { enabled: true, value: a.value, tol: a.tol }; })
      }
    };
  }

  /* Where a checked position goes in the library's what-ifs (a built one from SimBot, an imported one). */
  function refStore(sim, made) {
    if (made.edit) {
      (sim.refEdits = sim.refEdits || {})[made.id] = made.edit;
      sim.refTyped = (sim.refTyped || []).filter(function (x) { return x.id !== made.id; });
    } else {
      sim.refTyped = (sim.refTyped || []).filter(function (x) { return x.id !== made.id; }).concat([made.typed]);
      if (sim.refEdits) delete sim.refEdits[made.id];
    }
  }

  /* ---- reference positions from another robot's backup ----
   * texts = { system, symotn } of that backup (SYSTEM.VA holds $REFPOS1, SYMOTN.VA says
   * which robot it was). Nothing is written anywhere: this says what the backup holds, whether
   * its robot is this library's robot, and what each position would become here. A position
   * arrives as a what-if, on this library's own copy of the slot, like any other edit.
   *
   * Does the robot match? Compared by name (R-1000iA/80F is not R-1000iA/100F), then by each
   * axis' travel. Unless it does, every position arrives DISABLED: angles are pendant angles
   * and copy across, but a window cut for another arm can mean something else on this one.
   * status: 'same' | 'limits' (same robot, a cell has set different travel) | 'different' | 'unknown'. */
  function normName(x) { return String(x || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

  function refImportMatch(src, tgt, tgtLimits) {
    var sName = normName(src && src.robot), tName = normName(tgt && tgt.robot);
    var sLim = src && (src.limits || src.defaults), tLim = (tgt && (tgt.limits || tgt.defaults)) || tgtLimits || null;
    var m = { status: 'unknown', text: '', axes: [], source: src ? (src.robot || src.model || null) : null, target: tgt ? (tgt.robot || tgt.model || null) : null };
    if (!src || (!sName && !src.model)) { m.text = 'The backup has no SYMOTN.VA that names its robot, so it cannot be told whether it is the same robot.'; return m; }
    if (!tgt || (!tName && !tgt.model)) {
      m.text = 'This library does not know its robot yet (no SYMOTN.VA), so it cannot be checked against ' + (m.source || 'the backup\u2019s robot') + '. On a connected robot use Read model from robot first.';
      return m;
    }
    if (sName && tName ? sName !== tName : normName(src.model) !== normName(tgt.model)) {
      m.status = 'different';
      m.text = 'The backup is a ' + m.source + ', this library is a ' + m.target + '. The angles copy across but are not meant for this arm.';
      return m;
    }
    if (sLim && tLim && sLim.length === 6 && tLim.length === 6) {
      for (var i = 0; i < 6; i++) {
        if (Math.abs(sLim[i][0] - tLim[i][0]) > 0.5 || Math.abs(sLim[i][1] - tLim[i][1]) > 0.5) m.axes.push({ axis: i, source: sLim[i], target: tLim[i] });
      }
    }
    if (m.axes.length) {
      m.status = 'limits';
      m.text = 'Same robot (' + m.target + '), but the travel of ' + m.axes.map(function (a) { return 'J' + (a.axis + 1); }).join(', ') + ' is set differently.';
    } else {
      m.status = 'same';
      m.text = 'Same robot (' + m.target + ').';
    }
    return m;
  }

  var IMPORT_NAME_BAD = /[^A-Za-z0-9_.#\/()+:, -]/g;

  function refImportName(c) {
    return String(c || '').replace(IMPORT_NAME_BAD, '-').replace(/ +/g, ' ').trim().slice(0, 32).trim();
  }

  /* What one source position becomes at slot `target` here: {pos, notes:[{warn, text}]}. Pure; the
   * notes about the target slot are recomputed when the target changes. */
  function refImportRow(sim, srcPos, target, ctx) {
    var notes = [], enabled = !!srcPos.enabled, signal = srcPos.signal || 0;
    var name = srcPos.commentUninit ? '' : refImportName(srcPos.comment);
    if (!srcPos.commentUninit && name !== srcPos.comment) notes.push({ warn: false, text: 'name written as "' + name + '"' });
    if (srcPos.signalType !== null && srcPos.signalType !== undefined && srcPos.signalType !== 2 && srcPos.signalIndex) notes.push({ warn: true, text: 'its output is port type ' + srcPos.signalType + ', not a DO: no DO is imported' });
    if (signal > ctx.maxDo) { notes.push({ warn: true, text: 'DO[' + signal + '] is not on this robot: imported with no DO' }); signal = 0; }
    if (enabled && ctx.disable) { enabled = false; notes.push({ warn: false, text: 'arrives disabled (' + ctx.disable + ')' }); }
    if (enabled && srcPos.axes.every(function (a) { return a.tol === 0; })) { enabled = false; notes.push({ warn: true, text: 'every window is 0: arrives disabled' }); }
    var lim = ctx.limits;
    if (lim) {
      srcPos.axes.forEach(function (a, i) {
        if (a.value < lim[i][0] - 0.01 || a.value > lim[i][1] + 0.01) notes.push({ warn: true, text: 'J' + (i + 1) + ' ' + a.value + '\u00b0 is outside this robot\u2019s travel (' + lim[i][0] + ' to ' + lim[i][1] + '\u00b0)' });
      });
    }
    var pos = { id: target, comment: name, signal: signal, enabled: enabled, axes: srcPos.axes.map(function (a) { return { value: a.value, tol: a.tol }; }) };
    return { pos: pos, notes: notes.concat(refImportTargetNotes(sim, pos, target)) };
  }

  /* What is at the target slot now, and who else has the DO. */
  function refImportTargetNotes(sim, pos, target) {
    var notes = [], row = null, list = refList(sim);
    list.forEach(function (r) { if (r.id === target) row = r; });
    var bad = (sim && sim.refInfo && sim.refInfo.unreadable) || [];
    if (target < 1 || target > 64 || Math.floor(target) !== target) return [{ warn: true, text: 'slot ' + target + ' does not exist (1 to 64)' }];
    if (bad.indexOf(target) >= 0) return [{ warn: true, text: 'slot ' + target + ' could not be read from the robot: cannot import onto it' }];
    if (row && !row.unused) notes.push({ warn: true, text: 'replaces taught slot ' + target + (row.comment ? ' "' + row.comment + '"' : '') + ' (as an edit you can undo)' });
    if (pos.signal) {
      var clash = list.filter(function (r) { return r.id !== target && !refIsUnused(r) && r.signal === pos.signal; })[0];
      if (clash) notes.push({ warn: true, text: 'DO[' + pos.signal + '] is already used by slot ' + clash.id + (clash.comment ? ' "' + clash.comment + '"' : '') + ': sending will refuse' });
    }
    return notes;
  }

  function refImportPrepare(texts, sim, opts) {
    var lib = F();
    if (!lib) return { ok: false, error: 'the simulation is not loaded' };
    if (!texts || !texts.system) return { ok: false, error: 'no SYSTEM.VA in that backup: reference positions are kept in it' };
    var parsed = null;
    try { parsed = lib.parseRefPos(unwrap(texts.system), { all: true }); } catch (e) { parsed = null; }
    if (!parsed || !parsed.slots) return { ok: false, error: 'that SYSTEM.VA holds no $REFPOS1 block' };
    var spec = null;
    try { spec = texts.symotn ? lib.parseSymotn(unwrap(texts.symotn)) : null; } catch (e) { spec = null; }
    var limits = refAxisLimits(sim);
    var match = refImportMatch(spec, sim && sim.spec, limits);
    var disable = match.status === 'same' || match.status === 'limits' ? '' : (match.status === 'different' ? 'a different robot' : 'robot not confirmed');
    var maxDo = (opts && opts.maxDo) || 9999;
    var rows = [];
    Array.from(parsed.positions.values()).forEach(function (sp) {
      if (sp.unused) return;
      var r = refImportRow(sim, sp, sp.id, { maxDo: maxDo, limits: limits, disable: disable });
      rows.push({ src: sp.id, srcName: sp.commentUninit ? '' : sp.comment, srcEnabled: !!sp.enabled, srcSignal: sp.signal || 0, srcPos: sp, target: sp.id, pos: r.pos, notes: r.notes });
    });
    return { ok: true, match: match, info: { slots: parsed.slots, untaught: parsed.untaught, unreadable: parsed.unreadable }, rows: rows, disable: disable, maxDo: maxDo, limits: limits };
  }

  /* Re-derive one row for a new target slot (the notes depend on it). */
  function refImportRetarget(sim, prep, row, target) {
    var r = refImportRow(sim, row.srcPos, target, { maxDo: prep.maxDo, limits: prep.limits, disable: prep.disable });
    row.target = target;
    row.pos = r.pos;
    row.notes = r.notes;
    return row;
  }

  /* Apply the chosen rows as what-ifs. rows = [{pos}] with pos.id the target. Nothing is applied if two rows
   * share a target. Each is checked like any hand edit; one that is refused does not stop the rest.
   * -> { applied: [id], refused: [{id, error}], clash: id|null } */
  function refImportApply(sim, rows, opts) {
    var seen = {}, out = { applied: [], refused: [], clash: null };
    for (var i = 0; i < rows.length; i++) {
      var id = rows[i].pos.id;
      if (seen[id]) { out.clash = id; return out; }
      seen[id] = true;
    }
    rows.forEach(function (r) {
      var v = refValidatePosition(r.pos, { maxDo: opts && opts.maxDo });
      if (!v.ok) { out.refused.push({ id: r.pos.id, error: v.error }); return; }
      var made = refFromBuilder(sim, v.position);
      if (!made) { out.refused.push({ id: r.pos.id, error: 'slot ' + r.pos.id + ' could not be read from the robot, so it may hold anything' }); return; }
      refStore(sim, made);
      out.applied.push(r.pos.id);
    });
    return out;
  }

  /* One line on what a read of the reference positions found: "64 slots read,
   * none taught", "64 slots read, 3 taught, 61 unused", "64 slots read, 3 could
   * not be parsed (slots 4, 9, 12)". info = {slots, untaught, unreadable[]},
   * taught = how many came back taught. A read with no counts (an older one)
   * says what it can. */
  function refReadSummary(info, taught) {
    if (!info || !info.slots) return taught + ' position' + (taught === 1 ? '' : 's') + ' read';
    var bits = [taught ? taught + ' taught' : 'none taught'];
    if (taught && info.untaught) bits.push(info.untaught + ' unused');
    var bad = info.unreadable || [];
    if (bad.length) bits.push(bad.length + ' could not be parsed (slot' + (bad.length === 1 ? ' ' : 's ') + bad.slice(0, 8).join(', ') + (bad.length > 8 ? ', …' : '') + ')');
    return info.slots + ' slots read, ' + bits.join(', ');
  }

  /* The arm at a reference pose, as a verdict pointGeometry draws. */
  function refVerdict(rp) {
    var lib = F();
    if (!lib || !cur.st.key) return null;
    var j = rp.axes.map(function (a) { return a.value; });
    return { status: lib.withinLimits(j) ? 'ok' : 'limit', joints: j, at: { tcp: lib.fk(j, null) }, note: '' };
  }

  /* Is the arm at each reference position, at these joint angles, and does the
   * robot's own DO agree? `io` is state.extern.io (entries with a state).
   *   [{ id, rp, on, clearance, worst, real: true|false|null, agree: true|false|null }] */
  function refPredict(list, joints, io) {
    var lib = F();
    if (!lib || !joints) return [];
    var real = {};
    (io || []).forEach(function (e) { if (e.type === 'DO' && (e.state === 'ON' || e.state === 'OFF')) real[e.index] = e.state === 'ON'; });
    return list.map(function (rp) {
      var ev = lib.evalRefPos(rp, joints);
      var r = rp.signal && real[rp.signal] !== undefined ? real[rp.signal] : null;
      return {
        id: rp.id, rp: rp, inert: !!ev.inert, on: ev.at, clearance: ev.clearance,
        worst: ev.worst ? AXN[ev.worst.axis] : null, real: r, agree: r === null || ev.inert ? null : r === ev.at
      };
    });
  }

  /* Where along a run each position's output is ON. Per position:
   *   { id, spans: [{t0, t1, i0, i1}], nearest, deepest, gaps, inert }
   * i0/i1 are the move indices the span starts and ends in; nearest is the
   * closest it comes to turning ON while OFF ({clearance, axis, i, line, prog}),
   * deepest the most solidly ON ({clearance, ...}). Clearance is in degrees. */
  function refWatch(run, list) {
    var lib = F();
    if (!lib || !run || !run.plan || !run.plan.segments.length) return [];
    var segs = run.plan.segments;
    var idx = function (s) { return segs.indexOf(s); };
    var at = function (hit) {
      if (!hit) return null;
      var i = idx(hit.seg);
      return { clearance: hit.clearance, axis: AXN[hit.worst.axis], i: i, line: hit.seg.lineNo, prog: hit.seg.program, t: hit.t };
    };
    return list.filter(function (rp) { return rp.enabled; }).map(function (rp) {
      var w = lib.watchRefPos(rp, segs);
      return {
        id: rp.id, inert: !!w.inert, gaps: w.gaps, nearest: at(w.nearest), deepest: at(w.deepest),
        spans: w.spans.map(function (s) {
          var i1 = Math.max(0, segs.findIndex(function (g) { return g.t1 >= s.t1 - 1e-9; }));
          return { t0: s.t0, t1: s.t1, i0: Math.max(0, idx(s.from)), i1: i1 };
        })
      };
    });
  }

  /* Every statement of every program that writes a DO: byDo[n] = [{prog, line, raw}].
   * The same rule as SimBot's signalConflicts (the statement itself, with the
   * port comment inside the brackets; a read is not a write), in one pass. */
  var writeCache = { key: null, map: null };

  function doWriters(programs, key) {
    if (key !== undefined && writeCache.key === key && writeCache.map) return writeCache.map;
    var map = {}, re = /^DO\[\s*(\d+)\s*(?::[^\]]*)?\]\s*=/i;
    Object.keys(programs).forEach(function (name) {
      var parsed = programs[name].parsed;
      if (!parsed || !parsed.lines) return;
      parsed.lines.forEach(function (ln) {
        if (ln.comment !== null && ln.comment !== undefined) return;
        var stmt = String(ln.text || '').trim(), m = re.exec(stmt);
        if (m) (map[+m[1]] = map[+m[1]] || []).push({ prog: parsed.name || name, line: ln.num, raw: stmt });
      });
    });
    writeCache = { key: key === undefined ? null : key, map: map };
    return map;
  }

  /* ---- the library as a SimBot workspace (slice 6) ----
   * SimBot's own screen is opened from FanucStudio with the library already in
   * it. What it is sent is SimBot's workspace format (its src/workspace.js:
   * version, name, files {NAME: text}, settings, edits), built here and nowhere
   * else so it can be tested without a browser. Programs go as <NAME>.LS (the
   * editor's unsaved text where there is some); the data files go as the text
   * they were read as; the reference positions go as a $REFPOS1 block written
   * from the parsed numbers, the same degrees this page shows. FanucStudio's
   * own what-ifs are NOT sent (they are not the robot's numbers, and SimBot has
   * its own). */

  var FILE_NAME = /^[A-Za-z0-9_.$-]{1,64}\.(?:ls|va|dg)$/i;       // SimBot's HOST_NAME

  /* A $REFPOS1 block in SYSTEM.VA's own layout out of parsed positions
   * (degrees). SimBot's parseRefPos reads it back to the same numbers. */
  function refposVa(list) {
    var rad = function (d) { return (d * Math.PI / 180).toExponential(7).replace(/e([+-])(\d)$/, 'e$10$2'); };
    var bool = function (b) { return b ? 'TRUE' : 'FALSE'; };
    var rows = function (vals) {
      var out = [];
      for (var i = 0; i < 9; i++) out.push('      [' + (i + 1) + '] = ' + rad(vals[i] || 0));
      return out.join('\n');
    };
    var out = ['[*SYSTEM*]$REFPOS1  Storage: SHADOW  Access: RW  : ARRAY[64] OF REFPOS11_T'];
    (list || []).forEach(function (rp) {
      var p = '$REFPOS1[' + rp.id + '].';
      out.push(
        '     Field: ' + p + "$COMMENT Access: RW: STRING[32] = '" + String(rp.comment || '').replace(/['\r\n]/g, ' ') + "'",
        '     Field: ' + p + '$ENABLED Access: RW: BOOLEAN = ' + bool(rp.enabled),
        '     Field: ' + p + '$ATPERCH Access: RW: BOOLEAN = ' + bool(rp.uop === 7),
        '     Field: ' + p + '$DOUT_TYPE Access: RW: INTEGER = ' + (rp.signalType === null || rp.signalType === undefined ? 2 : rp.signalType),
        '     Field: ' + p + '$DOUT_INDX Access: RW: INTEGER = ' + (rp.signalIndex === undefined ? rp.signal || 0 : rp.signalIndex),
        '     Field: ' + p + '$PERCHPOS  ARRAY[9] OF REAL',
        rows(rp.axes.map(function (a) { return a.value; })),
        '     Field: ' + p + '$PERCHTOL  ARRAY[9] OF REAL',
        rows(rp.axes.map(function (a) { return a.tol; })),
        '     Field: ' + p + '$HOMEPOS Access: RW: BOOLEAN = ' + bool(rp.home)
      );
    });
    return out.join('\n') + '\n';
  }

  /* o = { name, programs: {NAME: {source}}, drafts: {NAME: text}, raw: {FILE: text}, refpos: [positions], saved }
   * -> SimBot's workspace. Names SimBot would refuse are left out here too. */
  function buildWorkspace(o) {
    var files = {}, progs = o.programs || {}, drafts = o.drafts || {};
    Object.keys(progs).forEach(function (n) {
      var d = drafts[n];
      var text = typeof d === 'string' ? d : progs[n] && progs[n].source;
      var file = n + '.LS';
      if (FILE_NAME.test(file) && typeof text === 'string' && text) files[file] = text;
    });
    var raw = o.raw || {};
    Object.keys(raw).forEach(function (n) {
      if (FILE_NAME.test(n) && typeof raw[n] === 'string' && raw[n]) files[n] = raw[n];
    });
    var taughtRefs = (o.refpos || []).filter(function (r) { return !r.unused; });
    if (taughtRefs.length) files['SYSTEM.VA'] = refposVa(taughtRefs);
    return {
      version: 1,
      saved: o.saved || new Date().toISOString(),
      name: String(o.name || ''),
      files: files,
      settings: {},
      edits: { pr: {}, r: {}, frames: null, refpos: {} }
    };
  }

  /* What changed between two file sets: { files: {changed or new}, removed: [names], empty }. */
  function filesDelta(prev, next) {
    var changed = {}, removed = [], n = 0;
    Object.keys(next).forEach(function (k) { if (prev[k] !== next[k]) { changed[k] = next[k]; n++; } });
    Object.keys(prev).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(next, k)) removed.push(k); });
    return { files: changed, removed: removed, empty: !n && !removed.length };
  }

  /* ---- one-line account of the inputs, for the tab that uses them ---- */
  function summary(sim) {
    var st = cur.st, bits = [];
    if (!F()) return { text: 'Simulation files are not loaded.', problems: [] };
    if (!st.key) bits.push('no robot model');
    if (st.key) {
      bits.push(st.key + (st.from === 'manual' ? ' (picked by hand)' : ' (from SYMOTN.VA)'));
      bits.push(st.limitsFrom === 'controller' ? 'limits from the controller' : 'datasheet limits');
    }
    if (sim && sim.frames) bits.push('frames from FRAME.DG');
    else bits.push('frames zero — only points in UF0/UT0 can be judged');
    if (sim && sim.taken) bits.push('backup of ' + sim.taken);
    return { text: bits.join(' · '), problems: st.problems, notes: st.notes };
  }

  var api = {
    bundleFromTexts: bundleFromTexts, readBundle: readBundle, SIM_FILES: SIM_FILES,
    models: models, use: use, status: status,
    verdict: verdict, describe: describe, pointFindings: pointFindings, summary: summary,
    armPoints: armPoints, pointGeometry: pointGeometry, liveGeometry: liveGeometry, parseCurpos: parseCurpos,
    simProgram: simProgram, prUses: prUses, prReport: prReport, describePrRow: describePrRow, prFindings: prFindings,
    runPath: runPath, parseSignals: parseSignals, pathPose: pathPose, pathGeometry: pathGeometry, segmentsAtLine: segmentsAtLine,
    buildWorkspace: buildWorkspace, filesDelta: filesDelta, refposVa: refposVa, trimSymotn: trimSymotn,
    refList: refList, refOrigin: refOrigin, refIsUnused: refIsUnused, refAxisLimits: refAxisLimits, refZone: refZone, refValidatePosition: refValidatePosition, refFromBuilder: refFromBuilder, refStore: refStore, refImportPrepare: refImportPrepare, refImportRetarget: refImportRetarget, refImportRow: refImportRow, refImportTargetNotes: refImportTargetNotes, refImportApply: refImportApply, refImportMatch: refImportMatch, refLive: refLive, refNoop: refNoop, refTeach: refTeach, refFreeSlots: refFreeSlots, refReadSummary: refReadSummary, refVerdict: refVerdict, refPredict: refPredict,
    refWatch: refWatch, doWriters: doWriters,
    segmentForLine: segmentForLine, describeSegment: describeSegment, lineAtRow: lineAtRow, rowOfLine: rowOfLine
  };
  if (typeof module !== 'undefined' && module.exports) {
    // Under Node the generated files are required here; in the page they are scripts.
    require('./sim/library.js');
    require('./sim/motion.js');
    require('./sim/steps.js');
    require('./sim/inherit.js');
    require('./sim/controller.js');
    module.exports = api;
  }
  global.SimKit = api;
})(typeof window !== 'undefined' ? window : globalThis);

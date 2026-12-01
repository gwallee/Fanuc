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
      var rp = texts.system ? sim.parseRefPos(unwrap(texts.system)) : null;
      if (rp) out.refpos = Array.from(rp.positions.values());
    } catch (e) { /* unreadable */ }
    if (out.curpos && out.curpos.taken) out.taken = out.curpos.taken;
    return (out.spec || out.frames || out.curpos || out.refpos) ? out : null;
  }

  /* Names of the backup files read for the sim, whatever case they come in. */
  var SIM_FILES = { 'symotn.va': 'symotn', 'frame.dg': 'frame', 'curpos.dg': 'curpos', 'system.va': 'system' };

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

  /* Check joint angles against the active limits. */
  function limitCheck(sim, j) {
    var L = sim.LIMITS, over = [], margin = Infinity;
    for (var i = 0; i < 6; i++) {
      var lo = L[i][0], hi = L[i][1];
      if (j[i] < lo - TOL) over.push({ axis: i, by: lo - j[i] });
      else if (j[i] > hi + TOL) over.push({ axis: i, by: j[i] - hi });
      else margin = Math.min(margin, j[i] - lo, hi - j[i]);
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
        (v.margin !== undefined ? ' — closest axis is ' + v.margin.toFixed(1) + '° from its limit' : '') };
      case 'limit': return {
        text: v.over.map(function (o) { return AX[o.axis] + ' +' + o.by.toFixed(1) + '° past'; }).join(', '),
        cls: 'warn', title: 'Reached, but past the travel limit' + (lib ? ': ' + v.over.map(function (o) {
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
    g.note = past ? 'an axis is past its travel limit' : '';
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
        blend: true, stopAtPause: true,
        axisSpeeds: spec && spec.speeds ? spec.speeds : null,
        speedLim: spec && spec.speedLim ? spec.speedLim : null
      });
    } catch (e) {
      return { error: 'The run failed: ' + (e && e.message || e) };
    }
    if (!(sim && sim.frames)) notes.unshift('No FRAME.DG: every frame is zero, so only moves in UF0/UT0 are placed correctly.');
    var env = plan.env, unread = function (s) { return s ? Array.from(s).sort(function (a, b) { return a - b; }) : []; };
    return {
      plan: plan, entry: entry, entryName: entryProg.name, model: st.key, start: start, notes: notes,
      warnings: plan.warnings, moves: plan.segments.length, duration: plan.duration,
      steps: plan.executed ? plan.executed.steps : 0,
      // inputs the run read with no value: the ones worth setting by hand
      unset: env ? { DI: unread(env.readUnknown.DI), F: unread(env.readUnknown.F), GI: unread(env.readUnknown.GI), R: unread(env.readUnknown.R) } : null
    };
  }

  /* "DI[17]=ON  F[1]=1  R[30]=2" -> {DI:{17:1}, F:{1:1}, R:{30:2}, ...} and the
   * words that did not parse. ON/OFF/TRUE/FALSE or a number; DO and DI and F take
   * 0/1, GI and R any number. */
  function parseSignals(text) {
    var out = { DI: {}, DO: {}, F: {}, GI: {}, R: {} }, bad = [];
    String(text || '').split(/[\s,;]+/).filter(Boolean).forEach(function (w) {
      var m = /^(DI|DO|F|GI|R)\[(\d+)(?::[^\]]*)?\]=(-?[\d.]+|ON|OFF|TRUE|FALSE)$/i.exec(w);
      if (!m) { bad.push(w); return; }
      var k = m[1].toUpperCase(), v = m[3].toUpperCase();
      var num = v === 'ON' || v === 'TRUE' ? 1 : v === 'OFF' || v === 'FALSE' ? 0 : parseFloat(v);
      if (!isFinite(num) || ((k === 'DI' || k === 'DO' || k === 'F') && num !== 0 && num !== 1)) { bad.push(w); return; }
      out[k][+m[2]] = num;
    });
    return { signals: out, bad: bad };
  }

  /* A position along the run: whole numbers are the start of that move, the
   * fraction is how far through it. Returns null for a run with no moves. */
  function pathPose(run, pos) {
    var lib = F(), segs = run && run.plan ? run.plan.segments : [];
    if (!lib || !segs.length) return null;
    var i = Math.max(0, Math.min(segs.length - 1, Math.floor(pos)));
    var f = pos >= segs.length ? 1 : Math.max(0, pos - i);
    var s = segs[i], at = lib.sampleAt(run.plan, s.t0 + f * s.duration);
    return { i: i, f: f, seg: s, j: at ? at.j : s.samples[0].j };
  }

  /* Indices of the moves that execute a program line (a loop runs it many times). */
  function segmentsAtLine(run, prog, line) {
    var out = [], segs = run && run.plan ? run.plan.segments : [];
    var want = String(prog).toUpperCase();
    segs.forEach(function (s, i) { if (s.lineNo === line && String(s.program).toUpperCase() === want) out.push(i); });
    return out;
  }

  /* The move a program line belongs to: the first time it runs at or after
   * `from`, else its first run; a line that does not move belongs to the move
   * before it (where the arm is while it executes), else the first one after. */
  function segmentForLine(run, prog, line, from) {
    var segs = run && run.plan ? run.plan.segments : [];
    if (!segs.length) return -1;
    var hits = segmentsAtLine(run, prog, line);
    if (hits.length) {
      for (var k = 0; k < hits.length; k++) if (hits[k] >= (from || 0)) return hits[k];
      return hits[0];
    }
    var want = String(prog).toUpperCase(), before = -1, after = -1;
    segs.forEach(function (s, i) {
      if (String(s.program).toUpperCase() !== want) return;
      if (s.lineNo < line) before = i;
      else if (after < 0) after = i;
    });
    return before >= 0 ? before : after;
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
    if (s.limitHits && s.limitHits.length) flags.push('J' + s.limitHits.join(', J') + ' past its travel limit');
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
    segs.forEach(function (s, i) {
      var bad = s.unreachable || (s.limitHits && s.limitHits.length);
      var color = pose && i === pose.i ? 'arm' : bad ? 'warn' : String(s.program).toUpperCase() === own ? 'path' : 'ref';
      var pts = [];
      s.samples.forEach(function (x, k) { if (k % stride === 0 || k === s.samples.length - 1) pts.push(x.p); });
      g.lines.push({ pts: pts, color: color, w: pose && i === pose.i ? 3.5 : 2, dash: s.type === 'J' ? [6, 4] : null });
      if (segs.length <= 400) g.dots.push({ p: s.taught, color: color, r: pose && i === pose.i ? 3.5 : 2 });
    });
    if (pose) {
      var s2 = pose.seg, past = !lib.withinLimits(pose.j);
      var pts2 = armPoints(pose.j);
      g.lines.push({ pts: pts2, color: past ? 'warn' : 'arm', w: 3 });
      if (s2.uframePose && s2.uframe) g.triads.push(triadOf(lib, s2.uframePose, r * 0.12, 'UF' + s2.uframe, true));
      var tcp = lib.fk(pose.j, s2.utoolPose || null);
      if (s2.utoolPose) g.lines.push({ pts: [lib.origin(lib.fk(pose.j, null)), lib.origin(tcp)], color: 'muted', w: 1.5, dash: [4, 3] });
      g.triads.push(triadOf(lib, tcp, r * 0.07, s2.utool ? 'UT' + s2.utool : 'faceplate', false));
      g.note = 'move ' + (pose.i + 1) + ' of ' + segs.length + (past ? ' · an axis is past its limit' : '') + (stride > 1 ? ' · path thinned' : '');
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
    (sim.refpos || []).forEach(function (rp) { out.push(edits[rp.id] ? lib.withEdits(rp, edits[rp.id]) : rp); });
    (sim.refTyped || []).forEach(function (rp) { out.push(edits[rp.id] ? lib.withEdits(rp, edits[rp.id]) : rp); });
    return out.sort(function (a, b) { return a.id - b.id; });
  }

  /* Whose numbers a row shows: 'backup', 'edited' (backup's, changed here) or 'typed'. */
  function refOrigin(rp) {
    var lib = F();
    if (rp.source === 'typed') return 'typed';
    return lib && rp.original && lib.isEdited(rp) ? 'edited' : 'backup';
  }

  /* Would this edit change nothing against the backup's own numbers? */
  function refNoop(sim, id, edit) {
    var lib = F(), base = null;
    (sim.refpos || []).forEach(function (r) { if (r.id === id) base = r; });
    return !!(lib && base && !lib.isEdited(lib.withEdits(base, edit)));
  }

  /* A new position taught from joint angles (the backup's CURPOS, say). */
  function refTeach(sim, joints, tol, comment) {
    var lib = F(), used = {};
    refList(sim).forEach(function (r) { used[r.id] = true; });
    var id = 1;
    while (used[id] && id < 64) id++;
    if (used[id]) return null;
    var rp = lib.teachFrom(joints, { id: id, tol: tol, comment: comment || 'new' });
    return rp;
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
    refList: refList, refOrigin: refOrigin, refNoop: refNoop, refTeach: refTeach, refVerdict: refVerdict, refPredict: refPredict,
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

/* Parsers for FANUC variable/system ASCII files fetched from the controller
 * (MD: device over HTTP) or from a backup directory.
 */
(function (global) {
  'use strict';

  // NUMREG.VA lines look like:   [1] = 25  'part count'
  // (integer or real values; comment may be empty)
  function parseNumreg(text) {
    var out = [], m;
    var re = /\[(\d+)\]\s*=\s*(-?[0-9.eE+]+)\s*(?:'([^']*)')?/g;
    while ((m = re.exec(text)) !== null) {
      out.push({
        index: parseInt(m[1], 10),
        value: parseFloat(m[2]),
        comment: (m[3] || '').trim()
      });
    }
    return out;
  }

  // Generic line filter for raw diagnostic/IO files (DIOCFGSV.IO, *.DG):
  // returns trimmed, non-empty lines for display.
  function rawLines(text) {
    return text.split(/\r\n|\r|\n/)
      .map(function (l) { return l.replace(/\s+$/, ''); })
      .filter(function (l) { return l.trim().length > 0; });
  }

  /* VERSION.DG (also the first section of SUMMARY.DG). CONFIG is the
   * installed feature list; CONFIG2 contains demo features, not installed
   * options. null means a section was absent, [] means it was present/empty.
   * Keep the controller's names and order codes rather than a local catalog. */
  function parseVersion(text) {
    var out = { robotNumber: '', software: '', version: '', softwareDate: '',
      reportDate: '', model: '', fields: [], options: null, demoOptions: null };
    var section = '', seen = {}, demoSeen = {};
    String(text || '').split(/\r\n|\r|\n/).forEach(function (line) {
      line = line.trim();
      var m = line.match(/^([A-Z][A-Z0-9 ._\/-]*)::\s*$/i);
      if (m) {
        section = m[1].toUpperCase();
        if (section === 'CONFIG') out.options = out.options || [];
        if (section === 'CONFIG2') out.demoOptions = out.demoOptions || [];
        return;
      }
      if (section === 'CONFIG' || section === 'CONFIG2') {
        m = line.match(/^(.+?)\s+([A-Z0-9]{4})$/i);
        if (!m) return;
        var list = section === 'CONFIG' ? out.options : out.demoOptions;
        var codes = section === 'CONFIG' ? seen : demoSeen;
        if (!codes[m[2]]) { list.push({ name: m[1].trim(), code: m[2] }); codes[m[2]] = true; }
        return;
      }
      if (!section) {
        m = line.match(/^(F Number|VERSION|\$VERSION|DATE)\s*:\s*(.*)$/i);
        if (!m) return;
        var key = m[1].toUpperCase(), value = m[2].trim();
        if (key === 'F NUMBER') out.robotNumber = value;
        if (key === 'VERSION') out.software = value;
        if (key === 'DATE') out.reportDate = value;
        if (key === '$VERSION') {
          var v = value.match(/^(\S+)(?:\s+(.+))?$/);
          if (v) { out.version = v[1]; out.softwareDate = v[2] || ''; }
        }
      } else if (section === 'VERSION INFORMATION') {
        m = line.match(/^([^:]+?)\s*:\s*(.*)$/);
        if (m) {
          var name = m[1].trim(), val = m[2].trim();
          if (name.toUpperCase() === 'SOFTWARE') return; // column headings
          if (/^Robot No\.$/i.test(name) && val) out.robotNumber = val;
          if (val) out.fields.push({ name: name, value: val });
        } else {
          // The model/version row has no colon: R-1000iA/80F  V9.40P/83.
          m = line.match(/^(.+?)\s+(V\d\S*)$/i);
          if (m) {
            out.model = m[1].trim();
            out.fields.push({ name: 'Robot software', value: m[2] });
          } else {
            m = line.match(/^(.+?)\s+([A-Z0-9]+\/\S+)$/i);
            if (m) {
              if (!out.software) out.software = m[1].trim();
              out.fields.push({ name: 'Software ID', value: m[2] });
            }
          }
        }
      }
    });
    return out;
  }

  // Pull I/O comments out of DIOCFGSV.IO / similar config dumps: any line that
  // mentions TYPE[ n ] and carries a 'quoted comment'.
  function parseIOComments(text) {
    var out = [], seen = {};
    text.split(/\r\n|\r|\n/).forEach(function (line) {
      var m = line.match(/\b(DI|DO|RI|RO|GI|GO|UI|UO|SI|SO|AI|AO|F|M)\s*\[\s*(\d+)\s*\]/);
      if (!m) return;
      var c = line.match(/'([^']*)'/);
      if (!c || !c[1].trim()) return;
      var key = m[1] + '[' + m[2] + ']';
      if (seen[key]) return;
      seen[key] = true;
      out.push({ type: m[1], index: parseInt(m[2], 10), comment: c[1].trim() });
    });
    return out;
  }

  // IOSTATE.DG: live I/O dump with comments. Lines look like
  //   DIN[   1]  ON  Auto Mode
  //   FLG[   8] OFF  Task Rdy                  FLG[ 520] OFF
  // (flags print two columns per line, so parse by match position, not line).
  var IOSTATE_TYPES = {
    DIN: 'DI', DOUT: 'DO', RIN: 'RI', ROUT: 'RO', RI: 'RI', RO: 'RO',
    GIN: 'GI', GOUT: 'GO', UIN: 'UI', UOUT: 'UO', UI: 'UI', UO: 'UO',
    SIN: 'SI', SOUT: 'SO', SI: 'SI', SO: 'SO', AIN: 'AI', AOUT: 'AO',
    FLG: 'F', WI: 'WI', WO: 'WO'
  };

  function parseIOState(text) {
    var out = [];
    var headRe = /\b(DIN|DOUT|RIN|ROUT|GIN|GOUT|UIN|UOUT|SIN|SOUT|AIN|AOUT|FLG|RI|RO|UI|UO|SI|SO|WI|WO)\[\s*(\d+)\]\s+(ON|OFF|-?[\d.]+)/g;
    var colRe = /\s{2,}(?:DIN|DOUT|RIN|ROUT|GIN|GOUT|UIN|UOUT|SIN|SOUT|AIN|AOUT|FLG|RI|RO|UI|UO|SI|SO|WI|WO)\[/;
    var m;
    while ((m = headRe.exec(text)) !== null) {
      var end = m.index + m[0].length;
      var nl = text.indexOf('\n', end);
      if (nl === -1) nl = text.length;
      var seg = text.slice(end, nl);
      var cut = seg.search(colRe);   // flags print two columns per line
      if (cut !== -1) seg = seg.slice(0, cut);
      out.push({ type: IOSTATE_TYPES[m[1]], index: parseInt(m[2], 10), state: m[3], comment: seg.trim() });
    }
    /* The controller prints flags in TWO columns per line (F[1] beside
     * F[513]), so reading in file order interleaves them 1, 513, 2, 514…
     * Sort per type by index; types keep their first-seen file order. */
    var typeOrder = {};
    out.forEach(function (p, i) { if (!(p.type in typeOrder)) typeOrder[p.type] = i; });
    out.sort(function (a, b) {
      return a.type === b.type ? a.index - b.index : typeOrder[a.type] - typeOrder[b.type];
    });
    return out;
  }

  /* STRREG.VA — string registers. Value first, comment last:
   *   [1] = Error setting SR Alarm text.  '*Active Alarm'
   *   [2] =   ''
   * Parsed a line at a time rather than with a global regex, because a stored
   * string can itself contain a bracketed reference — the [101] in
   * "Reset R[101] Sts ID to 0" would otherwise read as a register of its own.
   * The comment is the LAST quoted run on the line, so a value carrying an
   * apostrophe cannot swallow it either. */
  function parseStrreg(text) {
    var out = [];
    text.split(/\r\n|\r|\n/).forEach(function (line) {
      var m = line.match(/^\s*\[(\d+)\]\s*=\s*(.*)$/);
      if (!m) return;                    // the header line is [*STRREG*]$STRREG …
      var rest = m[2], comment = '';
      var q = rest.match(/^(.*)'([^']*)'\s*$/);
      if (q) { rest = q[1]; comment = q[2]; }
      out.push({ index: parseInt(m[1], 10), value: rest.trim(), comment: comment.trim() });
    });
    return out;
  }

  /* POSREG.VA — position registers with comments and values.
   *   [1,1] =   'Home'   Group: 1
   *   J1 = -.000 deg  J2 = -60.000 deg ...
   * or Cartesian:
   *   [1,20] =  '*Rack PKPL'
   *   Group: 1   Config: F U T, 0, 0, 0
   *   X: 17.764  Y: -30.473  Z: -784.647 ...
   * or:  [1,7] = '' Uninitialized
   * First bracket number is the motion group, second is the PR index. */
  function parsePosreg(text) {
    var out = [];
    var headRe = /^\s*\[(\d+)\s*,\s*(\d+)\]\s*=\s*'([^']*)'(\s*Uninitialized)?/gm;
    var heads = [];
    var m;
    while ((m = headRe.exec(text)) !== null) {
      heads.push({ group: parseInt(m[1], 10), index: parseInt(m[2], 10), comment: m[3].trim(), uninit: !!m[4], start: m.index, bodyStart: m.index + m[0].length });
    }
    heads.forEach(function (hd, i) {
      var body = text.slice(hd.bodyStart, i + 1 < heads.length ? heads[i + 1].start : text.length);
      var e = { group: hd.group, index: hd.index, comment: hd.comment, rep: 'uninitialized', config: null, coords: {} };
      if (!hd.uninit) {
        var c = body.match(/Config:\s*([^\n]*?)\s*$/m);
        if (c) e.config = c[1].trim();
        var jRe = /\bJ(\d)\s*=\s*(-?[.\d]+)/g, j, any = false;
        while ((j = jRe.exec(body)) !== null) { e.coords['J' + j[1]] = parseFloat(j[2]); any = true; }
        if (any) e.rep = 'joint';
        else {
          var cRe = /\b([XYZWPR]):\s*(-?[.\d]+)/g;
          while ((j = cRe.exec(body)) !== null) { e.coords[j[1]] = parseFloat(j[2]); any = true; }
          if (any) e.rep = 'cartesian';
        }
      }
      out.push(e);
    });
    return out;
  }

  // Compact one-line value for display: "J1 -95.0  J2 -60.0 …" / "X 17.8  Y -30.5 …"
  function posregValueStr(e) {
    if (e.rep === 'uninitialized') return 'uninitialized';
    var keys = e.rep === 'joint' ? ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'] : ['X', 'Y', 'Z', 'W', 'P', 'R'];
    return keys.filter(function (k) { return e.coords[k] !== undefined; })
      .map(function (k) { return k + ' ' + e.coords[k].toFixed(1); }).join('  ');
  }

  /* Tooltip for a PR[n] token in a listing: the register as the active
   * library's POSREG.VA holds it, in the Registers & I/O tab's words. `reach`
   * is the PR report's verdicts for it ("UF7/UT1 ok"), when a model is loaded.
   *   PR[25] Spray-Orig · X 0.0  Y 0.0  Z 0.0  W 180.0  P 49.5  R 180.0 · N U T, 0, 0, 1 · UF7/UT1 ok
   *   PR[7] · uninitialized */
  function posregHover(e, reach) {
    var s = 'PR[' + e.index + ']' + (e.group > 1 ? ' GP' + e.group : '') + (e.comment ? ' ' + e.comment : '');
    if (e.rep === 'uninitialized') return s + ' · uninitialized';
    s += ' · ' + posregValueStr(e);
    if (e.config) s += ' · ' + e.config;
    (reach || []).forEach(function (r) { if (r) s += ' · ' + r; });
    return s;
  }

  // Tooltip for an R[n] token: "R[122] = 48 Grease Diameter"
  function numregHover(e) {
    return 'R[' + e.index + '] = ' + e.value + (e.comment ? ' ' + e.comment : '');
  }

  /* ERRALL.LS / ERRACT.LS — controller error history, NEWEST FIRST:
   *   4695" 28-AUG-26 15:34:24 " ASBN-002 Error occurred during load  " " WARN   00000000" act"
   * "R E S E T" rows have no alarm code; a trailing "act" marks active alarms. */
  function parseErrall(text) {
    var out = [];
    text.split(/\r\n|\r|\n/).forEach(function (line) {
      var m = line.match(/^\s*(\d+)"\s*([^"]*?)\s*"\s*([^"]*?)\s*"(.*)$/);
      if (!m) return;
      var msg = m[3];
      var cm = msg.match(/^([A-Z]{2,5}-\d+)\s*(.*)$/);
      var rest = m[4];
      var sev = (rest.match(/([A-Z][A-Z.,G]*(?:\s[A-Z.,G]+)*)\s+[01]{8}"/) || [])[1] || '';
      out.push({
        seq: parseInt(m[1], 10),
        time: m[2],
        code: cm ? cm[1] : null,
        text: cm ? cm[2].trim() : msg.replace(/\s+/g, ' ').trim(),
        severity: sev.trim(),
        active: /"\s*act\s*"?\s*$/.test(line)
      });
    });
    return out;
  }


  /* PRGSTATE.DG — the controller's own program/task state dump. Two sections:
   *
   *   TASK STATES:
   *   1     ATCELLIO RUNNING @ 477 in MAIN of ATCELLIO
   *   2  ZDTMSGTYPES status = ABORTED
   *   ****** History Data ******            <- the routine stack for that task
   *   Routine depth: 1  Routine: MAIN
   *   Line:   477       Program: ATCELLIO   Type: PC
   *
   *   PROGRAM STATES:
   *   _PK_RACK      TP
   *   Task: no                              <- a task is attached to it
   *   Protection: OFF                       <- write protected
   *
   * This is what answers "why will the controller not let me overwrite this".
   * A controller refuses to overwrite a program that has a live task, and a
   * PAUSED task is still live — only ABORT releases it. Everything on the
   * routine stack is pinned too, not just the program the cursor sits in.
   */
  function parsePrgState(text) {
    var src = String(text || '').replace(/\r\n?|\r/g, '\n');
    var out = { header: {}, tasks: [], programs: [] };

    var hdr = {
      fNumber: /^F Number:\s*(\S+)/m,
      version: /^VERSION *:\s*(.+?)\s*$/m,
      sysVersion: /^\$VERSION:\s*(.+?)\s*$/m,
      date: /^DATE:\s*(.+?)\s*$/m
    };
    Object.keys(hdr).forEach(function (k) {
      var m = src.match(hdr[k]);
      if (m) out.header[k] = m[1].trim();
    });

    /* ---- TASK STATES ---- */
    var taskSec = src.split(/^TASK STATES:\s*$/m)[1];
    if (taskSec) taskSec = taskSec.split(/^PROGRAM STATES:\s*$/m)[0];
    if (taskSec) {
      /* Two header shapes, hence the alternation: a live task reports where it
       * is, a dead one only reports how it ended. */
      var running = /^\s*(\d+)\s+(\S+)\s+([A-Z]+)\D*(\d+)\s+in\s+(\S+)\s+of\s+(\S+)/;
      var stopped = /^\s*(\d+)\s+(\S+)\s+status\s*=\s*(\S+)/;
      var depth = /^Routine depth:\s*(\d+)\s+Routine:\s*(\S+)/;
      var lineOf = /^Line:\s*(\d+)\s+Program:\s*(\S+)(?:\s+Type:\s*(\S+))?/;
      var cur = null;
      taskSec.split('\n').forEach(function (raw) {
        var line = raw.replace(/\s+$/, '');
        var m = line.match(running);
        if (m) {
          cur = { n: +m[1], name: m[2], state: m[3].toUpperCase(), line: +m[4], routine: m[5], program: m[6], stack: [] };
          out.tasks.push(cur);
          return;
        }
        m = line.match(stopped);
        if (m) {
          cur = { n: +m[1], name: m[2], state: m[3].toUpperCase(), line: null, routine: null, program: null, stack: [] };
          out.tasks.push(cur);
          return;
        }
        if (!cur) return;
        m = line.match(depth);
        if (m) { cur.stack.push({ depth: +m[1], routine: m[2], line: null, program: null, type: null }); return; }
        m = line.match(lineOf);
        if (m && cur.stack.length) {
          var top = cur.stack[cur.stack.length - 1];
          top.line = +m[1]; top.program = m[2]; top.type = m[3] || null;
        }
      });
    }

    /* ---- PROGRAM STATES ---- */
    var progSec = src.split(/^PROGRAM STATES:\s*$/m)[1];
    if (progSec) {
      var head = /^(\S+)\s+(TP|PC|VR|MN|KL)\s*$/;
      var field = /^([A-Za-z][A-Za-z ]*?):\s+(.*?)\s*$/;
      var p = null;
      progSec.split('\n').forEach(function (raw) {
        var line = raw.replace(/\s+$/, '');
        var m = line.match(head);
        if (m) { p = { name: m[1], type: m[2] }; out.programs.push(p); return; }
        if (!p) return;
        m = line.match(field);
        if (!m) return;
        var key = m[1].trim().toLowerCase();
        var val = m[2].trim();
        if (key === 'task') p.task = val;
        else if (key === 'lines') p.lines = parseInt(val, 10);
        else if (key === 'comment') p.comment = val;
        else if (key === 'protection') p.protection = val;
        else if (key === 'last modified') p.modified = val;
        else if (key === 'program size') p.size = parseInt(val, 10);
        else if (key === 'ignore abort') p.ignoreAbort = val;
        else if (key === 'ignore pause') p.ignorePause = val;
      });
    }

    /* Which programs a controller will refuse to overwrite. A task only holds
     * its programs while it is alive, so ABORTED tasks are not counted — but
     * anything on a live task's routine stack is, not just its current
     * program. `Task:` is read as attached unless it explicitly says "no",
     * so an unfamiliar value errs toward warning rather than silence. */
    var LIVE = { RUNNING: 1, PAUSED: 1, HELD: 1 };
    var locked = {};
    out.tasks.forEach(function (t) {
      if (!LIVE[t.state]) return;
      if (t.program) locked[t.program.toUpperCase()] = t;
      t.stack.forEach(function (f) { if (f.program) locked[f.program.toUpperCase()] = t; });
    });
    out.programs.forEach(function (p) {
      if (p.task && p.task.toLowerCase() !== 'no') locked[p.name.toUpperCase()] = locked[p.name.toUpperCase()] || null;
    });
    out.locked = locked;
    return out;
  }

  /* Where a task's cursor is, for the Live tab. The deepest routine frame is
   * the current one (the dump lists it first, but its depth is what says so)
   * and its Program is the file that line belongs to. The header's "of X"
   * names the task's top program, which after a TP CALL is NOT where the
   * line is — "PAUSED @ 42 in _PL_RACK of __AUTO" is line 42 of _PL_RACK. */
  function taskPosition(t) {
    var frames = (t.stack || []).slice().sort(function (a, b) { return b.depth - a.depth; });
    var cur = frames[0] || null;
    return {
      live: t.state === 'RUNNING' || t.state === 'PAUSED' || t.state === 'HELD',
      program: (cur && cur.program) || t.routine || t.program || null,
      line: cur && cur.line !== null ? cur.line : t.line,
      type: cur ? cur.type : null,
      callers: frames.slice(1)
    };
  }

  /* A missing or unrecognised value is unknown, not an empty selection. */
  function parseTpDefaultProgram(text) {
    var m = String(text || '').match(/^\s*(?:\[\*SYSTEM\*\])?\$TP_DEFPROG\b[^\r\n=]*=\s*'([^'\r\n]*)'/im);
    return m ? m[1].trim().toUpperCase() : null;
  }

  /* Require both sections and a complete entry for the target before calling
   * it clear. A changed/truncated diagnostic must not silently look safe. */
  function assessProgramState(text, name) {
    var src = String(text || '');
    if (!/^TASK STATES:\s*$/m.test(src) || !/^PROGRAM STATES:\s*$/m.test(src)) return null;
    var parsed = parsePrgState(src);
    var key = String(name || '').toUpperCase();
    var program = parsed.programs.filter(function (p) { return p.name.toUpperCase() === key; })[0];
    if (!program || !program.task || !program.protection) return null;
    return { task: Object.prototype.hasOwnProperty.call(parsed.locked, key) ? parsed.locked[key] : undefined,
      held: Object.prototype.hasOwnProperty.call(parsed.locked, key), protection: program.protection };
  }

  var api = { parseVersion: parseVersion, parseNumreg: parseNumreg, parseStrreg: parseStrreg, rawLines: rawLines, parseIOComments: parseIOComments, parseIOState: parseIOState, parsePosreg: parsePosreg, posregValueStr: posregValueStr, posregHover: posregHover, numregHover: numregHover, parseErrall: parseErrall, parsePrgState: parsePrgState, parseTpDefaultProgram: parseTpDefaultProgram, assessProgramState: assessProgramState, taskPosition: taskPosition };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.FanucVA = api;
})(typeof window !== 'undefined' ? window : globalThis);

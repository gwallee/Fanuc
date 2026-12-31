/* FANUC TP Program Studio — UI layer. */
(function () {
  'use strict';

  var P = window.FanucParser, A = window.FanucAnalyzer;
  var L = window.FanucLinter, FL = window.FanucFlow, VA = window.FanucVA, D = window.FanucDiff;
  // TP syntax: the grammar, and the shape dictionary mined from real listings
  // (absent only if js/tpshapes.js was never built — the grammar still runs)
  var TPS = window.FanucSyntax || null, TP_DICT = window.TP_SHAPES || null;
  var CMP = window.Complete || null;
  // The SimBot port: js/sim/*.js (generated) behind js/simkit.js. Plain scripts, no work at load.
  var SK = window.SimKit || null;
  var STORE_KEY_V1 = 'fanuc-tp-studio.programs.v1';
  var STORE_KEY_V2 = 'fanuc-tp-studio.programs.v2';
  /* v3: one library per robot. Each robot's programs live under their own
   * key (suffix = the robot's IP; 'local' holds uploads and folder loads made
   * with no robot connected), so switching robots swaps libraries instead of
   * forcing a clear + re-import. The active library id is remembered too.
   * Since build 187 the programs live in IndexedDB (js/libstore.js, keyed by
   * the id alone); this prefix is what older builds wrote and what the store
   * carries over. View, sim and folder keys stay in localStorage. */
  var STORE_PREFIX = 'fanuc-tp-studio.programs.v3.';
  var ACTIVE_LIB_KEY = 'fanuc-tp-studio.library.v1';
  var LOCAL_LIB = 'local';
  /* A robot you only have a backup of has no IP to key a library by, so it
   * gets a named one: id 'backup:<name>', the name taken from the folder it
   * was opened from. The name IS the id — renaming moves the stored keys —
   * which keeps the whole scheme to one string and no name table. */
  var BACKUP_PREFIX = 'backup:';
  /* backup library id -> the folder it was opened from, so switching back to
   * it can re-read that backup's NUMREG/IOSTATE for register and I/O names
   * (cheap over the bridge; far smaller than persisting the parsed tables). */
  var LIB_DIR_KEY = 'fanuc-tp-studio.libdir.v1';
  /* Per library: the robot's model, frames and start pose out of its backup
   * (parsed down to a few KB), or the model picked by hand when there is no
   * backup. Kept so a refresh, or a browser-picked folder with no path to
   * re-read, still knows the robot. */
  var SIM_PREFIX = 'fanuc-tp-studio.sim.v1.';
  /* The text of the data files SimBot reads (js/simkit.js rawFiles), ~60 KB a
   * library, in a key of its own: if the browser is out of room, this is what
   * is lost, never the parsed sim data beside it. */
  var SIM_RAW_PREFIX = 'fanuc-tp-studio.simraw.v1.';
  var SIM_FIELDS = ['manual', 'spec', 'frames', 'curpos', 'taken', 'source', 'prFrames', 'runSig', 'refpos', 'refEdits', 'refTyped', 'refFrom', 'refInfo'];

  var state = {
    programs: {},          // NAME -> { parsed, analysis, source, origin }
    library: LOCAL_LIB,    // whose library is loaded: a robot IP, 'backup:<name>', or 'local'
    selected: null,
    tab: 'code',
    editing: false,
    graph: null,
    xref: null,
    findings: [],
    server: false,         // bridge server reachable?
    robotImport: null,     // {total, done, added, skipped, failed, inFlight, cancel} while a bulk import runs
    robot: { ip: '', ftpUser: '', ftpPass: '', files: [], registers: null, strregs: null, rawIO: null, ioComments: null, error: null, loadedAt: null, backup: null, notPrograms: {}, prgState: undefined },
    knownRobots: [],       // saved robots, served by the bridge (never a password)
    robotProbe: {},        // ip -> 'checking' | 'up' | 'down'
    scan: null,            // subnet sweep in progress / its last result
    backupHome: null,      // {backupRoot, isDefault, error} — the bridge's saved home folder
    backupPick: {},        // ip -> bool, which saved robots the next sweep covers
    backupAll: null,       // multi-robot backup in progress / its last result
    subnets: null,         // the bridge PC's own networks, for the default CIDR
    dirExtern: null,       // {lib, source, registers, io, posregs, info} — label data + VERSION.DG report from an opened folder
    sim: null,             // {lib, manual, spec, frames, curpos, taken, source, rev} — what the simulation knows of this library's robot
    simReading: false,     // Positions tab: reading the model off the connected robot
    prReport: null,        // {n: {kind, rows, computed}} reach verdicts of the PRs, from the active library's POSREG
    itemHover: null,       // {r: {n: text}, pr: {n: text}} hover text of R[n] / PR[n] tokens in listings, from the active library
    prPickOpen: {},        // {n: true} PR rows showing their UF/UT picker
    posSel: null,          // the point the wireframe draws: {kind:'P', prog, id} | {kind:'PR', n, row}
    pathOpen: false,       // the Code tab's Path panel (the program's TCP path, scrubbed against the listing); persisted
    pathPos: 0,            // where the scrubber is: move index + fraction through it
    pathFor: null,         // the program that position belongs to
    dirStatus: null,
    compare: null,         // { label, programs: {NAME: source}, results, open: name|null }
    pair: null,            // { a, b } two-program comparison
    split: null,           // program name shown in the right half of the Code view
    syncSplit: false,      // side-by-side: scroll both halves together (persisted)
    upload: null,          // last robot-upload result banner
    flowIgnore: {},        // {NAME: true} utility programs hidden from Flow (persisted)
    hiddenRules: {},       // {rule: true} check rules the user muted (persisted)
    checksOpen: {},        // {rule: bool} transient expand state in the Checks tab
    xrefOpen: {},          // {itemKey: true} expanded items in Cross-reference
    xrefFolded: {},        // {sectionId: true} sections collapsed in Cross-reference (saved)
    refZone: false,       // Positions tab: draw the tool point's zone for the selected reference position (saved)
    refShowUnused: false, // Positions tab: list the reference position slots nobody has taught (saved)
    xrefHideUnused: false,// Cross-reference: leave out items no program touches (saved)
    xrefFilter: '',
    checksProg: null,      // Checks tab: show only findings touching this program
    checksMode: 'lint',    // Checks tab: 'lint' (program checks) | 'dac' (DAC template checks)
    dacStandard: null,     // parsed dac-standard.json (fetched at start; null = not loaded)
    dacStandardError: null,
    dacFindings: [],       // DacCheck results for the current library
    dacGeneration: null,   // template generation the library was recognized as
    dacPrefix: '',         // Checks tab (DAC mode): rule-prefix filter '' | 'O' | 'P' | 'N' | 'S' | 'H'
    scratch: {},           // {NAME: true} test / backup-edit programs kept out of graph, xref and checks (H2 lists them)
    noteOpen: {},          // {NAME:line -> bool} gutter notes the reader has toggled
    flowFocus: null,       // block idx isolated in the control-flow graph
    flowLayout: 'chart',   // control-flow canvas: 'column' | 'chart' (persisted)
    flowGaps: 'normal',    // 'tight' | 'normal' | 'wide' (persisted)
    flowDetail: 'auto',    // 'auto' | 'full' | 'compact' | 'map' (persisted)
    flowShow: 'all',       // which lines the blocks list: a CFG_SHOW key (persisted)
    flowStructure: false,  // a filtered view also lists labels and jumps (persisted)
    flowExpand: false,     // list each CALLed program's lines under its CALL (persisted)
    flowLine: null,        // line number pinned in the control-flow graph
    flowMini: true,        // show the overview strip (persisted)
    flowHideNav: false,    // hide the library while the Flow tab is open (persisted)
    hideNav: false,        // hide the library on every tab — the ☰ button in the header (persisted)
    codeSize: 13,          // code font size in px (persisted)
    liveEvery: 5000,       // Live tab poll interval in ms, 0 = paused (persisted)
    live: null,            // Live tab: last PRGSTATE/ERRALL read + cached listings
    ignoreIoState: true,   // Compare: skip the controller's inline I/O state (persisted)
    ignoreLineNums: true,  // Compare: skip the leading /MN line number (persisted)
    ignoreNames: true,     // Compare: skip register / I-O names (persisted)
    robotCheck: null,      // last "check robot for changes" run — manual, never polled
    /* Studio-5000-style document tabs in the Code view: each doc is a
     * program ('P:NAME'). Live registers and I/O are the data sidebar. */
    docs: { left: [], right: [] },   // the two tab strips of the Code view
    active: { left: null, right: null },  // each strip's shown doc; right null = no split
    editSides: { left: false, right: false },   // which split halves are editors
    editDrafts: {},        // NAME -> unsaved editor text, survives tab switches and renders
    editRobotChecks: {},   // NAME -> live task / pendant checks for this edit session
    editBaselines: {},     // NAME -> the robot's copy when this edit session began
    splitPct: 50,          // side-by-side: left half's share of the width (persisted)
    showAllProgs: false,   // sidebar: also list programs not prefixed A_/_ (persisted)
    dataFilter: {},        // data-sidebar filter text — survives re-renders
    showData: true,        // Code tab: the registers/I/O sidebar on the right (persisted)
    dataSeg: 'used',       // its view: 'used' | 'r' | 'pr' | 'io' (persisted)
    dataTab: 'r',          // Registers & I/O tab: 'r' | 'pr' | 'sr' | 'f' | 'g' | 'io' (persisted)
    dataUsedOnly: false,   // that tab: list only what the programs touch (persisted)
    dataHideView: false,   // that tab: never open the 3D view of a selected PR (persisted)
    dataHideUsage: false,  // that tab: drop the "Used at" column for a compact list (persisted)
    dataOpen: {},          // that tab: keys whose full "used at" list is expanded
    theme: 'auto'          // 'auto' (follow the system) | 'light' | 'dark' (persisted)
  };

  var PREFS_KEY = 'fanuc-tp-studio.prefs.v1';
  var PICKS_KEY = 'fanuc-tp-studio.backupPick.v1';

  /* ---- code text size ----
   * Only the code surfaces scale: the viewer, the side-by-side/unified diffs
   * and the editor all take their font-size from --code-size. This replaced
   * an interface zoom that scaled the whole shell, which was never the point
   * — the thing worth enlarging on a phone, or across a shop-floor desk, is
   * the program text, not the chrome around it. The gutters are sized in em
   * so they stay proportional as the text grows. */
  var CODE_SIZES = [11, 12, 13, 14, 16, 18, 21];
  var CODE_SIZE_DEFAULT = 13;

  /* ---- theme ----
   * 'auto' leaves the choice to prefers-color-scheme; forcing it just sets
   * data-theme on <html>, which the stylesheet already honors. */
  var THEME_ORDER = ['auto', 'dark', 'light'];
  var THEME_FACE = { auto: '◐ Auto', dark: '🌙 Dark', light: '☀ Light' };

  function paintTheme() {
    var root = document.documentElement;
    if (state.theme === 'light' || state.theme === 'dark') root.setAttribute('data-theme', state.theme);
    else root.removeAttribute('data-theme');
    var btn = document.getElementById('btn-theme');
    if (btn) {
      btn.textContent = THEME_FACE[state.theme] || THEME_FACE.auto;
      btn.title = state.theme === 'auto'
        ? 'Theme follows Windows/browser dark mode — click for always dark'
        : 'Theme: always ' + state.theme + ' — click to switch';
    }
    paintTitleBar();
  }
  /* The installed app's window-controls block takes the theme-color; keep it
   * equal to the header background so the title bar reads as one surface. */
  function paintTitleBar() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    var c = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim();
    if (c) meta.setAttribute('content', c);
  }
  try {
    var darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
    if (darkQuery.addEventListener) darkQuery.addEventListener('change', paintTitleBar);
    else if (darkQuery.addListener) darkQuery.addListener(paintTitleBar);
  } catch (e) { /* no matchMedia */ }

  function paintCodeSize() {
    var app = document.querySelector('.app');
    if (app) app.style.setProperty('--code-size', state.codeSize + 'px');
  }

  /* The − / size / + group for the Code tab's toolbar. It repaints its own
   * label and sets the CSS variable directly rather than calling render(),
   * because the editor shares this toolbar and a re-render would rebuild the
   * textarea and drop unsaved text. */
  function codeSizeControl() {
    var minus = h('button', { class: 'btn subtle', text: '−', 'aria-label': 'Smaller code text', title: 'Smaller code text' });
    var plus = h('button', { class: 'btn subtle', text: '+', 'aria-label': 'Larger code text', title: 'Larger code text' });
    var level = h('button', {
      class: 'btn subtle code-size-level',
      title: 'Code text size — click to reset to ' + CODE_SIZE_DEFAULT + 'px'
    });

    function paint() {
      level.textContent = state.codeSize + 'px';
      minus.disabled = state.codeSize === CODE_SIZES[0];
      plus.disabled = state.codeSize === CODE_SIZES[CODE_SIZES.length - 1];
    }

    function step(d) {
      var i = CODE_SIZES.indexOf(state.codeSize);
      if (i === -1) i = CODE_SIZES.indexOf(CODE_SIZE_DEFAULT);
      state.codeSize = d === 0
        ? CODE_SIZE_DEFAULT
        : CODE_SIZES[Math.max(0, Math.min(CODE_SIZES.length - 1, i + d))];
      paintCodeSize();
      paint();
      savePrefs();
    }

    minus.addEventListener('click', function () { step(-1); });
    plus.addEventListener('click', function () { step(1); });
    level.addEventListener('click', function () { step(0); });
    paint();
    return h('div', { class: 'code-size', role: 'group', 'aria-label': 'Code text size' }, [minus, level, plus]);
  }

  function loadPrefs() {
    try {
      var p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      state.flowIgnore = p.flowIgnore || {};
      state.hiddenRules = p.hiddenRules || {};
      if (CODE_SIZES.indexOf(p.codeSize) !== -1) state.codeSize = p.codeSize;
      if (typeof p.ignoreIoState === 'boolean') state.ignoreIoState = p.ignoreIoState;
      if (p.lastRobot && p.lastRobot.ip) state.lastRobot = p.lastRobot; // {ip, ftpUser}
      // the ticks lived in here up to build 192: carry them over once
      if (localStorage.getItem(PICKS_KEY) === null && p.backupPick) {
        localStorage.setItem(PICKS_KEY, JSON.stringify(p.backupPick));
      }
      if (p.theme === 'light' || p.theme === 'dark' || p.theme === 'auto') state.theme = p.theme;
      if (typeof p.splitPct === 'number' && p.splitPct >= 20 && p.splitPct <= 80) state.splitPct = p.splitPct;
      if (typeof p.showAllProgs === 'boolean') state.showAllProgs = p.showAllProgs;
      if (typeof p.showData === 'boolean') state.showData = p.showData;
      if (typeof p.pathOpen === 'boolean') state.pathOpen = p.pathOpen;
      if (['used', 'r', 'pr', 'io'].indexOf(p.dataSeg) !== -1) state.dataSeg = p.dataSeg;
      if (['r', 'pr', 'sr', 'f', 'g', 'io'].indexOf(p.dataTab) !== -1) state.dataTab = p.dataTab;
      if (typeof p.dataUsedOnly === 'boolean') state.dataUsedOnly = p.dataUsedOnly;
      if (typeof p.dataHideUsage === 'boolean') state.dataHideUsage = p.dataHideUsage;
      if (typeof p.dataHideView === 'boolean') state.dataHideView = p.dataHideView;
      if (typeof p.ignoreLineNums === 'boolean') state.ignoreLineNums = p.ignoreLineNums;
      if (typeof p.ignoreNames === 'boolean') state.ignoreNames = p.ignoreNames;
      if (typeof p.syncSplit === 'boolean') state.syncSplit = p.syncSplit;
      if (p.flowLayout === 'column' || p.flowLayout === 'chart') state.flowLayout = p.flowLayout;
      if (CFG_GAPS[p.flowGaps]) state.flowGaps = p.flowGaps;
      if (p.flowDetail === 'auto' || CFG_TIER_MAX[p.flowDetail]) state.flowDetail = p.flowDetail;
      if (CFG_SHOW[p.flowShow]) state.flowShow = p.flowShow;
      if (typeof p.flowStructure === 'boolean') state.flowStructure = p.flowStructure;
      if (typeof p.flowExpand === 'boolean') state.flowExpand = p.flowExpand;
      if (typeof p.flowMini === 'boolean') state.flowMini = p.flowMini;
      if (typeof p.flowHideNav === 'boolean') state.flowHideNav = p.flowHideNav;
      if (typeof p.hideNav === 'boolean') state.hideNav = p.hideNav;
      if (p.xrefFolded && typeof p.xrefFolded === 'object') state.xrefFolded = p.xrefFolded;
      if (typeof p.xrefHideUnused === 'boolean') state.xrefHideUnused = p.xrefHideUnused;
      if (typeof p.refShowUnused === 'boolean') state.refShowUnused = p.refShowUnused;
      if (typeof p.refZone === 'boolean') state.refZone = p.refZone;
      if ([5000, 15000, 60000, 0].indexOf(p.liveEvery) !== -1) state.liveEvery = p.liveEvery;
    } catch (e) { /* defaults */ }
    state.backupPick = readPicks();
    try {
      // the password never touches disk — it lives for this tab only
      state.sessionFtpPass = sessionStorage.getItem('fanuc-tp-studio.ftpPass') || '';
    } catch (e) { /* no session storage — re-enter it after a refresh */ }
  }

  /* Which robots the backup sweep covers. A key of its own, because savePrefs
   * writes every setting this window holds: a second window opened earlier
   * would put its old ticks back the next time it saved anything at all.
   * Only real booleans come in — a corrupt entry must not read as "ticked". */
  function readPicks() {
    var out = {};
    try {
      var p = JSON.parse(localStorage.getItem(PICKS_KEY) || '{}') || {};
      Object.keys(p).forEach(function (ip) { if (typeof p[ip] === 'boolean') out[ip] = p[ip]; });
    } catch (e) { /* none */ }
    return out;
  }

  /* change(picks) edits the stored copy, not this window's idea of it. */
  function editPicks(change) {
    var picks = readPicks();
    change(picks);
    state.backupPick = picks;
    try { localStorage.setItem(PICKS_KEY, JSON.stringify(picks)); } catch (e) { /* session-only */ }
  }

  window.addEventListener('storage', function (e) {
    if (e.key !== PICKS_KEY) return;
    state.backupPick = readPicks();
    if (state.tab === 'robot') render();
  });

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        flowIgnore: state.flowIgnore, hiddenRules: state.hiddenRules, codeSize: state.codeSize,
        ignoreIoState: state.ignoreIoState, ignoreLineNums: state.ignoreLineNums,
        ignoreNames: state.ignoreNames, syncSplit: state.syncSplit,
        flowLayout: state.flowLayout, flowGaps: state.flowGaps, flowDetail: state.flowDetail,
        flowShow: state.flowShow, flowStructure: state.flowStructure, flowExpand: state.flowExpand,
        flowMini: state.flowMini, flowHideNav: state.flowHideNav, hideNav: state.hideNav,
        xrefFolded: state.xrefFolded, xrefHideUnused: state.xrefHideUnused, refShowUnused: state.refShowUnused, refZone: state.refZone, liveEvery: state.liveEvery,
        lastRobot: state.lastRobot || null,
        theme: state.theme, splitPct: state.splitPct,
        showAllProgs: state.showAllProgs, showData: state.showData, pathOpen: state.pathOpen, dataSeg: state.dataSeg,
        dataTab: state.dataTab, dataUsedOnly: state.dataUsedOnly,
        dataHideUsage: state.dataHideUsage, dataHideView: state.dataHideView
      }));
    } catch (e) { /* session-only */ }
  }

  function toast(msg, ms) {
    var t = document.getElementById('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { t.classList.remove('show'); }, ms || 4000);
  }

  /* ================= library ================= */

  /* Register and I/O names shown against the loaded programs. They must come
   * from the library being looked at and nowhere else: a connected robot's
   * R[] names on a backup's programs are plausible, wrong, and silent — and
   * the checks run against them too. So the live robot only speaks for its
   * own library, and a folder's data only for the library it was read into. */
  function buildExtern() {
    var regs = null, io = null, posregs = null, source = null;
    if (state.robot.ip && state.library === state.robot.ip) {
      if (state.robot.registers && !state.robot.registers.error) {
        regs = state.robot.registers;
        source = 'robot ' + state.robot.ip;
      }
      if (state.robot.ioComments) { io = state.robot.ioComments; source = 'robot ' + state.robot.ip; }
      if (state.robot.posregs && !state.robot.posregs.error) { posregs = state.robot.posregs; source = 'robot ' + state.robot.ip; }
    }
    var dx = (state.dirExtern && state.dirExtern.lib === state.library) ? state.dirExtern : null;
    if (!regs && dx && dx.registers) { regs = dx.registers; source = dx.source; }
    if (!io && dx && dx.io) { io = dx.io; source = source || dx.source; }
    if (!posregs && dx && dx.posregs) { posregs = dx.posregs; source = source || dx.source; }
    /* With neither, the last values kept for this library. Not while its own
     * robot is answering: a read still on its way must not be stood in for. */
    if (!robotLib() || state.robot.error) {
      var kept = savedVals();
      if (!regs && kept.registers) { regs = kept.registers.rows; source = source || kept.registers.from; }
      if (!io && kept.io) { io = kept.io.rows.filter(function (p) { return p.comment; }); source = source || kept.io.from; }
      if (!posregs && kept.posregs) { posregs = kept.posregs.rows; source = source || kept.posregs.from; }
    }
    if (!regs && !io && !posregs) return null;
    return { registers: regs || [], io: io || [], posregs: posregs || [], source: source };
  }

  /* Leftover -BCKED / TEST / TST_ programs (names from dac-standard.json)
   * stay in the library but out of the call graph, cross-reference and
   * checks: they would otherwise mark every flag they touch as used and
   * every standard program they call as called. H2 lists them. */
  function activePrograms() {
    state.scratch = {};
    var DC = window.DacCheck;
    if (!DC || !state.dacStandard) return state.programs;
    var active = {};
    Object.keys(state.programs).forEach(function (n) {
      if (DC.isScratch(n, state.dacStandard)) state.scratch[n] = true; else active[n] = state.programs[n];
    });
    return active;
  }

  function lintOpts() {
    var hs = state.dacStandard && state.dacStandard.handSet;
    return {
      passThroughCalls: state.flowIgnore,
      isOwn: isOwnProgram,
      handSet: hs ? { registers: hs.registers || [], labelPatterns: (hs.registerLabels || []).map(function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }) } : null
    };
  }

  function runDacChecks() {
    var DC = window.DacCheck;
    state.dacFindings = [];
    state.dacGeneration = null;
    if (!DC || !state.dacStandard || !Object.keys(state.programs).length) return;
    try {
      state.dacFindings = DC.check(state.programs, state.graph, state.xref, state.extern, state.dacStandard);
      state.dacGeneration = state.dacFindings.generation;
    } catch (e) {
      state.dacFindings = [{ severity: 'error', rule: 'X0', title: 'DAC checks failed', message: String(e && e.message || e), refs: [] }];
    }
  }

  function rebuildDerived() {
    // the maths holds one robot at a time: point it at this library's
    if (SK) SK.use(state.sim);
    var active = activePrograms();
    state.graph = A.buildCallGraph(active);
    state.xref = A.buildGlobalXref(active);
    state.extern = buildExtern();
    state.findings = L.lint(active, state.graph, state.xref, state.extern, lintOpts());
    runDacChecks();
    // lines the controller's translator will refuse — the same grammar the
    // editor underlines, so Save + send can warn before the upload
    if (TPS) Object.keys(state.programs).forEach(function (name) {
      TPS.checkProgram(state.programs[name].parsed, TP_DICT).forEach(function (e) {
        state.findings.push({
          severity: 'error', rule: 'syntax-error',
          message: name + ' line ' + e.line + ': ' + e.message,
          refs: [{ prog: name, line: e.line }]
        });
      });
    });
    // taught points the robot cannot reach or can only reach past a limit
    if (SK) SK.pointFindings(active).forEach(function (f) { state.findings.push(f); });
    // and the same for position registers, from the active library's POSREG only
    state.prReport = SK ? SK.prReport(active, state.extern && state.extern.posregs, state.sim) : null;
    if (SK) SK.prFindings(state.prReport).forEach(function (f) { state.findings.push(f); });
    // live names: the controller's CURRENT register/PR/IO comments, shown in
    // place of whatever stale comment the program text was exported with
    state.liveNames = null;
    if (state.extern) {
      var ln = { r: {}, pr: {}, io: {} };
      var any = false;
      (state.extern.registers || []).forEach(function (r2) { if (r2.comment) { ln.r[r2.index] = r2.comment; any = true; } });
      (state.extern.posregs || []).forEach(function (r2) { if (r2.group === 1 && r2.comment) { ln.pr[r2.index] = r2.comment; any = true; } });
      (state.extern.io || []).forEach(function (p2) { if (p2.comment) { ln.io[p2.type + '[' + p2.index + ']'] = p2.comment; any = true; } });
      if (any) state.liveNames = ln;
    }
    // hover text for the R[n] / PR[n] tokens of every listing: the value the
    // active library holds, with a PR's reach verdicts when a model is loaded.
    // Built once here, not per token: the listings re-render often.
    state.itemHover = null;
    if (state.extern) {
      var hv = { r: {}, pr: {} }, anyHv = false;
      (state.extern.registers || []).forEach(function (r2) { hv.r[r2.index] = VA.numregHover(r2); anyHv = true; });
      (state.extern.posregs || []).forEach(function (r2) {
        if (r2.group !== 1) return;
        var rep = state.prReport && state.prReport[r2.index], reach = [];
        if (rep && rep.kind === 'offset') reach.push('offset');
        else if (rep) rep.rows.forEach(function (row) {
          var d = SK.describePrRow(row, rep);
          if (d.text && d.text !== '—') reach.push((d.pair ? d.pair + ' ' : '') + d.text);
        });
        hv.pr[r2.index] = VA.posregHover(r2, reach);
        anyHv = true;
      });
      if (anyHv) state.itemHover = hv;
    }
    state.namesRev = (state.namesRev || 0) + 1; // invalidates highlight caches
    refreshCompare();
  }

  /* A loaded baseline is compared against the library as it stood at that
   * moment. Every later import, edit or removal changes the library, so the
   * stored verdicts have to be recomputed alongside it. Otherwise the changed
   * list could name a program the library no longer holds, and opening that
   * row threw on a missing .source — which aborted the rest of the render
   * and looked like a row that simply would not open. */
  function refreshCompare() {
    var c = state.compare;
    if (!c) return;
    c.results = D.comparePrograms(c.programs, librarySources(), diffOpts());
    if (c.open && !state.programs[c.open]) c.open = null;
  }

  // Controllers export logs and diagnostics (ERRALL.LS, HIST.LS, LOGBOOK.LS,
  // UPDTLOG.LS, VTRNDIAG.LS…) with a .ls extension too — only files with a
  // /PROG header are actual programs.
  function isProgramSource(src) { return /^\/PROG\b/m.test(src); }

  /* A controller's file list gives names only, so the /PROG test above needs
   * the file fetched first. These are the log and diagnostic exports by name,
   * which lets the Robot tab keep them out of the program list before anything
   * is read. Any other file that turns out to have no /PROG header is
   * remembered in state.robot.notPrograms once a fetch has proved it.
   *
   * Matched as whole names, not a suffix pattern: a real program can easily be
   * called something like _BGL_TASKLOG.LS, so /LOG\.LS$/ would hide code. */
  var LOG_EXPORT_RE = /^(ERR[A-Z]*|HIST|LOGBOOK|UPDTLOG|VTRNDIAG)\.LS$/i;

  function isKnownNonProgram(filename) {
    return LOG_EXPORT_RE.test(filename) || !!state.robot.notPrograms[filename.toUpperCase()];
  }

  function addProgram(source, filename, origin) {
    var parsed = P.parseLS(source, filename);
    state.programs[parsed.name] = {
      parsed: parsed,
      analysis: A.analyzeProgram(parsed),
      // parsed.source is the cleaned listing — HTTP fetches from a controller
      // arrive wrapped in the iPendant HTML page, which parseLS strips
      source: parsed.source,
      origin: origin || { type: 'upload' }
    };
    return parsed.name;
  }

  function removeProgram(name) {
    delete state.programs[name];
    delete state.editDrafts[name];
    closeDoc('P:' + name);
    if (state.selected === name) state.selected = Object.keys(state.programs)[0] || null;
    rebuildDerived();
    persist();
    render();
  }

  /* ---- the robot the simulation runs on ---- */
  function loadSimStore(id) {
    var sim = { lib: id, rev: 1 };
    SIM_FIELDS.forEach(function (k) { sim[k] = null; });
    try {
      var rawStored = JSON.parse(localStorage.getItem(SIM_RAW_PREFIX + id) || 'null');
      if (rawStored && typeof rawStored === 'object') sim.raw = rawStored;
      var d = JSON.parse(localStorage.getItem(SIM_PREFIX + id) || 'null');
      if (d) SIM_FIELDS.forEach(function (k) { if (d[k] !== undefined) sim[k] = d[k]; });
    } catch (e) { /* corrupt or unavailable — start empty */ }
    state.sim = sim;
  }

  function saveSimStore() {
    var sim = state.sim;
    if (!sim) return;
    try {
      var out = {};
      SIM_FIELDS.forEach(function (k) { out[k] = sim[k]; });
      localStorage.setItem(SIM_PREFIX + sim.lib, JSON.stringify(out));
    } catch (e) { /* storage unavailable — session-only */ }
    try {
      if (sim.raw) localStorage.setItem(SIM_RAW_PREFIX + sim.lib, JSON.stringify(sim.raw));
    } catch (e) { /* no room for the raw files: SimBot gets them for this session only */ }
  }

  /* Take what a backup read found for the library it was read into. Only what
   * that read found: a re-read that lacks FRAME.DG keeps the frames it had.
   * Returns false when the library has moved on. */
  function adoptSim(lib, bundle) {
    if (!bundle || lib !== state.library) return false;
    if (!state.sim || state.sim.lib !== lib) loadSimStore(lib);
    ['spec', 'frames', 'curpos', 'taken', 'source', 'refpos', 'refInfo'].forEach(function (k) { if (bundle[k]) state.sim[k] = bundle[k]; });
    // numbers from a file are no longer a KCL read of the robot: the write needs a fresh read
    if (bundle.refpos) state.sim.refFrom = null;
    // what this read found of the data files, over what an earlier read left
    if (bundle.raw) state.sim.raw = Object.assign({}, state.sim.raw || {}, bundle.raw);
    state.sim.rev++;
    saveSimStore();
    return true;
  }

  /* Judge a Cartesian PR in this UF/UT instead of the ones its moves select;
   * null clears it. Remembered per library with the rest of the sim data. */
  function setPrFrame(n, uf, ut) {
    if (!state.sim) loadSimStore(state.library);
    var m = state.sim.prFrames = state.sim.prFrames || {};
    if (uf === null || ut === null) delete m[n]; else m[n] = { uf: uf, ut: ut };
    state.sim.rev++;
    saveSimStore();
    rebuildDerived();
    render();
  }

  /* ---- reference position what-ifs ----
   * The robot's (or backup's) numbers are never overwritten: an edit is kept
   * beside them (sim.refEdits, by id) and laid over them; a position made up
   * here lives in sim.refTyped. Neither reaches a robot until "Send to robot".
   * refRev tells the Path panel to run again; it is not stored. */
  function refChanged() {
    state.sim.refRev = (state.sim.refRev || 0) + 1;
    saveSimStore();
    render();
  }

  /* patch: {axis, field: 'value'|'tol'|'enabled', v} or {key: 'enabled'|'signal'|'comment', v} */
  function patchRef(rp, p) {
    if (!state.sim) loadSimStore(state.library);
    var sim = state.sim;
    if (rp.source === 'typed') {
      var t = (sim.refTyped || []).filter(function (x) { return x.id === rp.id; })[0];
      if (!t) return;
      if (p.axis !== undefined) t.axes[p.axis][p.field] = p.v; else t[p.key] = p.v;
      if (p.key === 'comment') t.commentUninit = false;
    } else {
      var all = sim.refEdits = sim.refEdits || {};
      var e = all[rp.id] = all[rp.id] || { axes: [{}, {}, {}, {}, {}, {}] };
      if (p.axis !== undefined) e.axes[p.axis][p.field] = p.v; else e[p.key] = p.v;
      if (SK.refNoop(sim, rp.id, e)) delete all[rp.id];   // back to the robot's / backup's numbers
    }
    refChanged();
  }

  /* Back to a slot's default: every angle and window 0, disabled, no DO, empty name. A what-if like
   * any other edit; Write sends it. (A name once written cannot go back to Uninitialized, and the DO
   * cannot change while the robot's copy is enabled: the bridge says so.) */
  function clearRef(rp) {
    if (state.refBusy) return;
    if (!state.sim) loadSimStore(state.library);
    var zero = function () { return [0, 1, 2, 3, 4, 5].map(function () { return { value: 0, tol: 0 }; }); };
    if (rp.source === 'typed') {
      var t = (state.sim.refTyped || []).filter(function (x) { return x.id === rp.id; })[0];
      if (!t) return;
      t.axes = zero().map(function (a) { a.enabled = true; return a; });
      t.enabled = false; t.signal = 0; t.comment = ''; t.commentUninit = false;
    } else {
      var all = state.sim.refEdits = state.sim.refEdits || {};
      all[rp.id] = { axes: zero(), enabled: false, signal: 0, comment: '' };
      if (SK.refNoop(state.sim, rp.id, all[rp.id])) delete all[rp.id];
    }
    refChanged();
    /* On a robot, Clear goes on to write it. A slot that is enabled there cannot have its DO changed,
     * so it is switched off first (that write alone), the robot is read again, then the rest is written. */
    var row = SK.refList(state.sim).filter(function (x) { return x.id === rp.id; })[0];
    if (!row || !canWriteRef(row)) return;
    var rest = function () {
      var r2 = SK.refList(state.sim).filter(function (x) { return x.id === rp.id; })[0];
      if (r2 && canWriteRef(r2)) writeRef(r2);
    };
    if (row.original && row.original.enabled) {
      var was = refShape(row.original), off = refShape(row.original);
      off.enabled = false;
      writeRef(row, { before: was, after: off, keepEdit: true, next: rest });
    } else writeRef(row);
  }

  function resetRef(rp) {
    var sim = state.sim;
    if (!sim) return;
    if (rp.source === 'typed') sim.refTyped = (sim.refTyped || []).filter(function (x) { return x.id !== rp.id; });
    else if (sim.refEdits) delete sim.refEdits[rp.id];
    if (state.posSel && state.posSel.kind === 'REF' && state.posSel.id === rp.id && rp.source === 'typed') state.posSel = null;
    refChanged();
  }

  /* ---- reference positions on a robot, over KCL ----
   * Read: all 64 slots in one GET through the bridge, into this robot's own
   * library (sim.refFrom says where and when, sim.refInfo what was found). Write:
   * one position, from a copy read that way; the bridge refuses unless the
   * controller answers, no program is running and the slot is still that copy,
   * saves the before-values, sends each field once and reads the slot back. The
   * page asks first and keeps the result on the position until dismissed.
   * The read is automatic as well: on connect, with "Import all", and with the
   * register refreshes, so the Path panel judges the slots the pendant has now
   * (a window re-taught on the pendant used to disagree with the page until
   * someone pressed Read). One GET of ~64 KB; a quiet read toasts only a failure. */
  function kclLibrary() { return !!(state.server && robotLib()); }

  function robotLabel() {
    var n = (state.knownRobots || []).filter(function (x) { return x.ip === state.robot.ip; }).map(function (x) { return x.name; })[0];
    return n ? n + ' (' + state.robot.ip + ')' : state.robot.ip;
  }

  function readRefFromRobot(then, opts) {
    if (!kclLibrary() || state.refBusy) return;
    var ip = state.robot.ip, quiet = !!(opts && opts.quiet);
    state.refBusy = true;
    render();
    api('/api/robot/refpos?ip=' + encodeURIComponent(ip)).then(function (b) {
      if (state.library !== ip) return;
      if (!state.sim) loadSimStore(ip);
      state.sim.refpos = b.positions;
      state.sim.refInfo = { source: 'KCL', slots: b.slots, untaught: b.untaught, unreadable: b.unreadable || [] };
      state.sim.refFrom = { ip: ip, at: new Date().toISOString(), via: 'KCL' };
      state.refExcerpts = b.excerpts || {};      // what the controller said for a slot that would not parse
      state.refIgnore = b.ignoreTasks || [];     // the bridge's list, shown in the write's confirm box
      if (then) then();
      if (!quiet) toast(SK.refReadSummary(state.sim.refInfo, b.positions.filter(function (r) { return !r.unused; }).length) + ' — ' + robotLabel() + '.', 4000);
    }).catch(function (e) {
      toast('Could not read reference positions: ' + e.message, 8000);
    }).then(function () {
      state.refBusy = false;
      refChanged();
    });
  }

  function canWriteRef(rp) {
    var f = state.sim && state.sim.refFrom;
    return kclLibrary() && !!f && f.ip === state.robot.ip && f.via === 'KCL' && (SK.refOrigin(rp) !== 'backup');
  }

  /* The DO numbers the library knows (IOSTATE.DG lists every point the robot has). */
  var REF_MAX_DO = 9999;       // lib/kcl.js MAX_DO: the bridge's own ceiling
  function maxDo() {
    var m = 0;
    ((state.extern && state.extern.io) || []).forEach(function (p) { if (p.type === 'DO' && p.index > m) m = p.index; });
    return m || REF_MAX_DO;
  }
  var REF_COMMENT_OK = /^(?=.{0,32}$)(?:[A-Za-z0-9_.#\/()+:,-]+(?: [A-Za-z0-9_.#\/()+:,-]+)*)?$/;      // lib/kcl.js COMMENT_OK

  /* What the page sends and shows for one position: the robot's untaught copy when there is no row. */
  function refShape(x) {
    return {
      enabled: !!x.enabled,
      axes: x.axes.map(function (a) { return { value: a.value, tol: a.tol === null || a.tol === undefined ? 0 : a.tol }; }),
      signal: x.signal || 0, comment: x.comment || '', commentUninit: !!x.commentUninit
    };
  }
  var REF_UNTAUGHT = { enabled: false, axes: [0, 1, 2, 3, 4, 5].map(function () { return { value: 0, tol: 0 }; }), signal: 0, comment: '', commentUninit: true };

  /* What the page will not send, said before anything is asked. null when fine. */
  function refRefusal(rp, before, after) {
    if (rp.axes.some(function (a) { return a.enabled === false; })) return '"checked" off is a what-if only: the controller has no per-axis switch. Widen the window instead.';
    if (after.signal !== before.signal) {
      if (!Number.isInteger(after.signal) || after.signal < 0 || after.signal > maxDo()) return 'DO number: a whole number from 0 (none) to ' + maxDo() + (maxDo() === REF_MAX_DO ? '' : ' (the DOs this robot has)') + '.';
      if (rp.signalType !== undefined && rp.signalType !== null && rp.signalType !== 2) return 'This slot’s output port type is ' + rp.signalType + ', not DO (2). That is not changed from here.';
      if (before.enabled) return 'The DO cannot change while the position is enabled on the robot. Send it disabled first, then change the DO.';
      var other = SK.refList(state.sim).filter(function (r) { return r.id !== rp.id && !SK.refIsUnused(r) && r.signal === after.signal && after.signal > 0; })[0];
      if (other) return 'Reference position ' + other.id + ' already uses DO[' + after.signal + ']. Two positions on one DO fight over it.';
    }
    if (!after.commentUninit && after.comment !== before.comment && !REF_COMMENT_OK.test(after.comment)) return 'Name: up to 32 characters from letters, digits, single spaces and - _ . # / ( ) + : , — no quotes, no space at either end, no two spaces in a row. Nothing is stripped for you.';
    if (after.enabled && after.axes.every(function (a) { return a.tol === 0; })) return 'Every window is 0: an enabled position needs a window on at least one axis.';
    var lim = after.enabled ? SK.refAxisLimits(state.sim) : null;
    if (lim) {
      for (var i = 0; i < 6; i++) {
        if (after.axes[i].value < lim[i][0] - 0.01 || after.axes[i].value > lim[i][1] + 0.01) {
          return 'J' + (i + 1) + ' angle ' + fmtDeg(after.axes[i].value) + '° is outside the axis travel (' + fmtDeg(lim[i][0]) + ' to ' + fmtDeg(lim[i][1]) + '°): the window could never be met. Fix it or leave the position disabled.';
        }
      }
    }
    return null;
  }

  /* The slot's result stays where it was made until dismissed: a partial one is
   * the one a toast would lose. */
  function refResultOf(id) { return state.refResult && state.refResult.slot === id ? state.refResult : null; }

  function writeRef(rp, over) {
    if (!canWriteRef(rp) || state.refBusy) return;
    state.refBusy = true;                      // no second click while the bridge is asked
    bridgeNow().then(function () { return null; }, function () { return 'The bridge did not answer, so nothing was sent.'; }).then(function (down) {
      state.refBusy = false;
      var staleNow = down || staleRefusal('/api/robot/refpos/write');
      if (staleNow) { state.refResult = { slot: rp.id, kind: 'refused', text: staleNow }; render(); return; }   // before asking, not after
      writeRefAsk(rp, over);
    });
  }

  /* over (Clear on an enabled slot): {before, after} to send instead of the row's own, keepEdit so the
   * what-if survives, and next(), run after the robot has been read again if this step went through. */
  function writeRefAsk(rp, over) {
    var base = rp.original || null;
    var before = over ? over.before : refShape(base || REF_UNTAUGHT), after = over ? over.after : refShape(rp);
    var stepOk = false;
    var bad = refRefusal(rp, before, after);
    if (bad) { state.refResult = { slot: rp.id, kind: 'refused', text: bad }; render(); return; }

    /* No confirm box (Brian, 2026-12-01: the write is tested and works). What stands in its place:
     * every refusal above and in the bridge, the saved before-values, each field sent once, and the
     * result panel listing exactly what was written, with was/is, until it is dismissed. */
    var changed = after.axes.some(function (a, i) { return Math.abs(a.value - before.axes[i].value) > 0.0005 || Math.abs(a.tol - before.axes[i].tol) > 0.0005; }) ||
      after.signal !== before.signal || after.enabled !== before.enabled ||
      (!after.commentUninit && (after.comment !== before.comment || before.commentUninit));
    if (!changed) { toast('Nothing differs from the robot’s copy.'); return; }

    state.refBusy = true;
    state.refResult = null;
    render();
    var failed = staleRefusal('/api/robot/refpos/write');
    var send = failed ? Promise.reject(new Error(failed)) : fetch('/api/robot/refpos/write', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: state.robot.ip, slot: rp.id, before: before, after: after, user: state.robot.ftpUser || undefined, pass: state.robot.ftpPass || undefined })
    }).then(function (r) {
      return bridgeJSON(r).then(function (b) {
        // an answer with neither a verdict nor a reason is not an answer: what reached the robot is unknown
        if (b.ok === undefined && !b.error) throw Object.assign(new Error('the bridge answered with HTTP ' + r.status + ' and no result'), { unknown: true });
        return b;
      });
    }, function (e) { throw Object.assign(new Error('the bridge did not answer: ' + (e && e.message || 'the connection failed')), { unknown: true }); });
    send.then(function (b) {
      var res = { slot: rp.id, kind: b.ok ? 'ok' : (b.sentAny ? 'partial' : 'refused'), body: b, before: before, after: after, at: new Date().toISOString() };
      res.text = b.error || (b.ok ? 'written and read back' : 'the controller did not take the change');
      state.refResult = res;
      stepOk = !!b.ok;
      if (b.ok && !(over && over.keepEdit)) {
        // the robot now holds it: the edit is no longer a what-if
        if (state.sim.refEdits) delete state.sim.refEdits[rp.id];
        state.sim.refTyped = (state.sim.refTyped || []).filter(function (x) { return x.id !== rp.id; });
      }
      return !!b.sentAny || !!b.ok;
    }).catch(function (e) {
      if (e && e.unknown) {
        // the request went out and nothing came back: some set vars may have reached the robot
        state.refResult = { slot: rp.id, kind: 'unknown', at: new Date().toISOString(),
          text: 'Outcome unknown: ' + e.message + '. The request may have reached the robot, so some fields may already have been written. If it did, the before-values were saved first, in the pre-refpos folder of the bridge\'s data folder (backups\\pre-refpos, file ' + String(state.robot.ip).replace(/[:.]/g, '-') + '_slot' + String(rp.id).padStart(2, '0') + '_<time>.json). The robot\'s reference positions are being read again: check slot ' + rp.id + ' before sending anything else.' };
        return true;                             // read it back: the page must not go on believing its old copy
      }
      state.refResult = { slot: rp.id, kind: 'refused', text: e.message };
      return false;
    }).then(function (reread) {
      state.refBusy = false;
      if (reread) readRefFromRobot(stepOk && over && over.next ? function () { setTimeout(over.next, 0); } : undefined); else refChanged();
    });
  }

  /* ---- the SimBot window (slice 6) ----
   * SimBot is its own app, kept elsewhere (it is not shipped here); this opens its
   * screen (SimBot.html) in a window of its own, loaded with the active library
   * and kept in step with it. Under the bridge the file is served at
   * /simbot/SimBot.html from wherever the bridge finds it (settings.json "simbot",
   * env FANUCSTUDIO_SIMBOT, else the sibling checkout); off the bridge it is opened
   * as a file URL from the path kept in this browser. Window to window, so it works from file:// and from
   * the bridge alike, with no request to any robot:
   *   SimBot  -> {type:'simbot.ready', v:1}                  once it has loaded
   *   here    -> {type:'simbot.workspace', v:1, workspace}   the whole library
   *   here    -> {type:'simbot.files', v:1, files, removed}   only what changed
   * Messages are acted on only when their source is the window opened here. A
   * second click on the button focuses it; nothing is sent while it is closed. */
  var SIMBOT_NAME = 'fanucstudio-simbot', SIMBOT_PATH_KEY = 'fanuc-tp-studio.simbotpath.v1', SIMBOT_WAIT_MS = 6000;
  var simbot = { win: null, ready: false, lib: null, sent: {}, timer: 0, wait: 0 };
  var simbotWhere = { found: null, path: '', source: '' };      // what the bridge says (under the bridge only)

  function simbotTarget() { return location.protocol === 'file:' ? '*' : location.origin; }

  function simbotOpen() {
    if (simbot.win && simbot.win.closed) { simbot.win = null; simbot.ready = false; clearTimeout(simbot.timer); clearTimeout(simbot.wait); }
    return !!simbot.win;
  }

  /* The active library as SimBot's workspace: every program (the editor's unsaved
   * text where there is some) and the data files kept for it. */
  function simbotWorkspace() {
    var sim = state.sim && state.sim.lib === state.library ? state.sim : null;
    return SK.buildWorkspace({
      name: libLabel(state.library), programs: state.programs, drafts: state.editDrafts,
      raw: sim && sim.raw, refpos: sim && sim.refpos
    });
  }

  function simbotSendFull() {
    if (!simbotOpen() || !simbot.ready) return;
    var ws = simbotWorkspace(), prev = simbot.sent;
    simbot.lib = state.library;
    simbot.sent = ws.files;
    if (!Object.keys(ws.files).length) {
      // SimBot refuses a workspace with no files, so an empty library is sent as
      // the removal of everything it was last sent
      var gone = Object.keys(prev);
      if (gone.length) simbot.win.postMessage({ type: 'simbot.files', v: 1, files: {}, removed: gone }, simbotTarget());
      return;
    }
    simbot.win.postMessage({ type: 'simbot.workspace', v: 1, workspace: ws }, simbotTarget());
  }

  /* A different library is sent whole; the same one, only the files that differ
   * from what SimBot was last sent. */
  function simbotSyncNow() {
    simbot.timer = 0;
    if (!simbotOpen() || !simbot.ready) return;
    if (simbot.lib !== state.library) { simbotSendFull(); return; }
    var ws = simbotWorkspace(), d = SK.filesDelta(simbot.sent, ws.files);
    if (d.empty) return;
    simbot.sent = ws.files;
    simbot.win.postMessage({ type: 'simbot.files', v: 1, files: d.files, removed: d.removed }, simbotTarget());
  }

  /* Debounced: typing in the editor must not send a message per key. */
  function simbotSchedule() {
    if (!SK || !simbotOpen() || !simbot.ready) return;
    clearTimeout(simbot.timer);
    simbot.timer = setTimeout(simbotSyncNow, 800);
  }

  /* A Windows path as a file URL (off the bridge, a page can only open a file by its URL). */
  function simbotFileUrl(pth) {
    var t = String(pth).replace(/\\/g, '/');
    if (/^\/\//.test(t)) return 'file:' + encodeURI(t);                      // \\server\share
    return 'file:///' + t.replace(/^\/+/, '').split('/').map(function (seg, i) { return i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg); }).join('/');
  }

  function simbotStoredPath() { try { return localStorage.getItem(SIMBOT_PATH_KEY) || ''; } catch (e) { return ''; } }

  /* Ask the bridge where SimBot is (so the click can open it at once: a window
   * opened after an async wait is a popup a browser may block). */
  function simbotRefresh() {
    if (!state.server) return Promise.resolve();
    return api('/api/simbot').then(function (b) { simbotWhere = b; }, function () { /* an older bridge has no such route */ });
  }

  /* Not found: say where it was looked for and ask for the real path. Under the
   * bridge the answer is saved by the bridge (which checks it); off the bridge it
   * is kept in this browser. Nothing else is tried or fetched. */
  function simbotAsk(tried) {
    var ans = window.prompt('SimBot was not found at\n' + (tried || '(unknown)') + '\n\nFull path to SimBot.html (the file SimBot\u2019s build writes):', '');
    if (ans === null) return;
    ans = ans.trim().replace(/^"(.*)"$/, '$1');
    if (!ans) return;
    if (state.server) {
      postJSON('/api/simbot/path', { path: ans }).then(function (b) {
        simbotWhere = b;
        toast('SimBot found at ' + b.path + (b.overriddenByEnv ? ' (saved, but FANUCSTUDIO_SIMBOT overrides it)' : ' and remembered') + ' — click SimBot again.', 7000);
      }).catch(function (e) { toast('Not saved: ' + e.message, 8000); });
    } else if (!/SimBot\.html$/i.test(ans) || !/^([A-Za-z]:[\\/]|\\\\|\/)/.test(ans)) {
      toast('Give the full path, ending in SimBot.html.', 6000);
    } else {
      try { localStorage.setItem(SIMBOT_PATH_KEY, ans); toast('Remembered in this browser — click SimBot again.', 5000); } catch (e) { toast('This browser would not remember it.'); }
    }
  }

  /* The window opened but never said "ready": either there is no SimBot at that
   * address, or it is an older build without the listener, which would otherwise
   * be an empty window with no explanation. */
  function simbotNoAnswer(w, url) {
    if (simbot.win !== w || simbot.ready || !simbotOpen()) return;
    var tooOld = 'This SimBot is too old to load the library automatically: it never said ready. Rebuild it (node tools/build.mjs in the SimBot folder), then click SimBot again.';
    if (state.server) {
      simbotRefresh().then(function () {
        if (simbotWhere.found === false) { toast('SimBot.html is not at ' + simbotWhere.path + '.', 6000); simbotAsk(simbotWhere.path); }
        else toast(tooOld, 12000);
      });
    } else {
      toast('SimBot did not answer from ' + url + '. If that window shows an error, the file is not there; if it is an older build: rebuild it (node tools/build.mjs in the SimBot folder).', 12000);
      if (window.confirm('SimBot did not answer from\n' + url + '\n\nIf that is not where SimBot.html is, enter its real path now?')) simbotAsk(url);
    }
  }

  function simbotLaunch() {
    if (!SK || !Object.keys(state.programs).length) return;
    if (simbotOpen()) {
      try { simbot.win.focus(); } catch (e) { /* a window we cannot focus is still open */ }
      simbotSchedule();
      return;
    }
    var url;
    if (state.server) {
      simbotRefresh();                                              // for the next click; this one uses what is known
      if (simbotWhere.found === false) { simbotAsk(simbotWhere.path); return; }
      url = '/simbot/SimBot.html';
    } else {
      var kept = simbotStoredPath();
      url = kept ? simbotFileUrl(kept) : new URL('../SimBot/SimBot.html', location.href).href;    // the sibling checkout, unverifiable off the bridge
    }
    var w = window.open(url, SIMBOT_NAME);
    if (!w) { toast('The browser blocked the SimBot window — allow pop-ups for this page and click again.', 7000); return; }
    simbot = { win: w, ready: false, lib: null, sent: {}, timer: 0, wait: setTimeout(function () { simbotNoAnswer(w, url); }, SIMBOT_WAIT_MS) };
    var raw = (state.sim && state.sim.lib === state.library && state.sim.raw) || {};
    var missing = ['SYMOTN.VA', 'FRAME.DG', 'POSREG.VA', 'NUMREG.VA'].filter(function (n) { return !raw[n]; });
    if (missing.length) toast('SimBot opens with this library\u2019s programs, but this library has no ' + missing.join(', ') + (kclLibrary() ? ' yet — Live tab, “Read model from robot”.' : ' — open a backup folder that has them.'), 8000);
  }

  function updateSimbotButton() {
    var b = document.getElementById('btn-simbot');
    if (!b) return;
    var ok = !!SK && Object.keys(state.programs).length > 0;
    b.disabled = !ok;
    b.title = ok ? 'Open SimBot with this library loaded, and keep it in step' : 'Open SimBot with this library loaded (needs a program in it)';
  }

  window.addEventListener('message', function (e) {
    if (!simbot.win || e.source !== simbot.win) return;                       // only the window opened here
    if (location.protocol !== 'file:' && e.origin !== location.origin) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || d.v !== 1 || typeof d.type !== 'string') return;
    if (d.type === 'simbot.ready') { simbot.ready = true; clearTimeout(simbot.wait); simbotSendFull(); }
    else if (d.type === 'simbot.refpos') simbotRefpos(d);
  });

  /* A reference position built in SimBot. Text from another window: checked with
   * the rules of a hand edit, and then only ever a what-if here (an edit of its
   * slot, or a made-up position), selected on the Positions tab. Nothing reaches
   * a robot: sending it is the same "Send to robot…" with every check. */
  function simbotRefpos(d) {
    var why = null;
    if (!SK || !state.library) why = 'no library is open';
    var v = why ? null : SK.refValidatePosition(d.position, { maxDo: maxDo() });
    if (v && !v.ok) why = v.error;
    var made = null;
    if (!why) {
      if (!state.sim || state.sim.lib !== state.library) loadSimStore(state.library);
      made = SK.refFromBuilder(state.sim, v.position);
      if (!made) why = 'slot ' + v.position.id + ' could not be read from the robot, so it may hold anything';
    }
    if (why) { toast('SimBot sent a reference position that was refused: ' + why + '. Nothing was changed.', 9000); return; }
    var sim = state.sim, pos = v.position;
    SK.refStore(sim, made);
    state.tab = 'positions';
    state.posSel = { kind: 'REF', id: pos.id };
    state.refResult = null;
    refChanged();
    try { window.focus(); } catch (e) { /* the browser decides */ }
    toast('Reference position ' + pos.id + ' from SimBot: a what-if here' + (made.overTaught ? ' (it changes taught slot ' + pos.id + '’s numbers, shown as edited)' : '') +
      '. Nothing was sent to a robot; Send to robot… in its editor does that, with every check.', 9000);
  }

  function setSimModel(key) {
    if (!state.sim) loadSimStore(state.library);
    state.sim.manual = key || null;
    state.sim.rev++;
    saveSimStore();
    rebuildDerived();
    render();
  }

  function libStoreKey(id) { return STORE_PREFIX + id; }

  function isBackupLib(id) { return String(id).indexOf(BACKUP_PREFIX) === 0; }
  function backupLibName(id) { return String(id).slice(BACKUP_PREFIX.length); }

  function libLabel(id) {
    if (id === LOCAL_LIB) return 'Local files';
    if (isBackupLib(id)) return backupLibName(id) + ' (backup)';
    var r = state.knownRobots.filter(function (x) { return x.ip === id; })[0];
    return r && r.name ? r.name + ' — ' + id : id;
  }

  /* Every library that has ever been stored, plus the active one (which may
   * not have been written yet) and 'local' (always offered). Robots first,
   * then backups: on a bench day the list is mostly backups, and the robot
   * you can actually reach should not be buried among them. */
  function listLibraries() {
    var ids = libs.ids();
    if (ids.indexOf(state.library) === -1) ids.push(state.library);
    if (ids.indexOf(LOCAL_LIB) === -1) ids.push(LOCAL_LIB);
    ids.sort(function (a, b) {
      if (a === LOCAL_LIB) return -1;
      if (b === LOCAL_LIB) return 1;
      if (isBackupLib(a) !== isBackupLib(b)) return isBackupLib(a) ? 1 : -1;
      return libLabel(a).localeCompare(libLabel(b));
    });
    return ids;
  }

  /* ---- backup libraries ----
   * The folder a backup library was read from, remembered so that coming
   * back to it can re-read its register and I/O names. */
  function libDirs() {
    try { return JSON.parse(localStorage.getItem(LIB_DIR_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }

  function setLibDir(id, dirPath) {
    try {
      var m = libDirs();
      if (dirPath) m[id] = dirPath; else delete m[id];
      localStorage.setItem(LIB_DIR_KEY, JSON.stringify(m));
    } catch (e) { /* storage unavailable */ }
  }

  /* A backup library id from a folder name. Device directories are no name
   * at all (every backup has an MD), and two backups of different cells must
   * not collide, so an existing name is offered with a number. */
  function newBackupLibId(name) {
    var base = String(name || '').replace(/[\\/]+/g, ' ').trim() || 'Backup';
    if (DEVICE_DIR_RE.test(base)) base = 'Backup';
    var taken = listLibraries();
    var id = BACKUP_PREFIX + base, n = 2;
    while (taken.indexOf(id) !== -1) id = BACKUP_PREFIX + base + ' ' + (n++);
    return id;
  }

  /* Rename = move the stored keys, because the name is the id. */
  function renameBackupLib(id, name) {
    var next = BACKUP_PREFIX + String(name || '').replace(/[\\/]+/g, ' ').trim();
    if (!isBackupLib(id) || next === BACKUP_PREFIX || next === id) return id;
    if (listLibraries().indexOf(next) !== -1) { toast('There is already a ' + libLabel(next) + ' library.'); return id; }
    moveLibKeys(id, next);
    return next;
  }

  /* Every stored key of one library under a new id, and the live state that
   * points at it. */
  function moveLibKeys(id, next) {
    libs.move(id, next);
    vals.move(id, next);
    try {
      var view = localStorage.getItem(viewKey(id));
      if (view !== null) localStorage.setItem(viewKey(next), view);
      localStorage.removeItem(viewKey(id));
      var dir = libDirs()[id];
      if (dir) { setLibDir(next, dir); setLibDir(id, null); }
    } catch (e) { /* storage unavailable — the rename is session-only */ }
    try {
      var simStored = localStorage.getItem(SIM_PREFIX + id);
      if (simStored !== null) localStorage.setItem(SIM_PREFIX + next, simStored);
      localStorage.removeItem(SIM_PREFIX + id);
      var rawKept = localStorage.getItem(SIM_RAW_PREFIX + id);
      if (rawKept !== null) localStorage.setItem(SIM_RAW_PREFIX + next, rawKept);
      localStorage.removeItem(SIM_RAW_PREFIX + id);
    } catch (e) { /* storage unavailable */ }
    if (state.library === id) {
      state.library = next;
      if (state.sim && state.sim.lib === id) state.sim.lib = next;
      if (state.dirExtern && state.dirExtern.lib === id) state.dirExtern.lib = next;
      persist();
    }
  }

  /* Forget a backup library outright: its programs only ever came from a
   * folder that is still on disk, so this throws away nothing original. */
  function forgetBackupLib(id) {
    if (!isBackupLib(id)) return;
    // switch away first — setLibrary persists the outgoing library, which
    // would write the very keys we are about to remove straight back
    if (state.library === id) setLibrary(LOCAL_LIB, { force: true });
    libs.remove(id);
    vals.remove(id);
    try {
      localStorage.removeItem(viewKey(id));
      localStorage.removeItem(SIM_PREFIX + id);
      localStorage.removeItem(SIM_RAW_PREFIX + id);
    } catch (e) { /* storage unavailable */ }
    setLibDir(id, null);
  }

  var libs = null;   // the program libraries (js/libstore.js), open before init()

  function openLibs() {
    var ls = null, idb = null, channel = null;
    try { ls = window.localStorage; } catch (e) { /* blocked */ }
    try { idb = window.indexedDB; } catch (e) { /* blocked */ }
    try { channel = new BroadcastChannel('fanuc-tp-studio.libraries'); } catch (e) { /* other tabs catch up on reload */ }
    splitOldLibrary();
    return window.LibStore.open({ prefix: STORE_PREFIX, indexedDB: idb, localStorage: ls, channel: channel, onStatus: paintUnsaved })
      .then(function (s) { libs = s; return openVals(idb); });
  }

  /* ---- last-read values ----
   * The registers, PRs, SRs and I/O last read for each library, from its robot
   * or its backup folder, so a switch shows that library's own values without a
   * read. A database of its own: libs.ids() is the list of libraries. Without
   * IndexedDB they last only as long as the page — never localStorage, which
   * the programs need. */
  var vals = null, savedCache = null;

  function openVals(idb) {
    var none = { length: 0, key: function () { return null; }, getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} };
    var channel = null, warned = false;
    try { channel = new BroadcastChannel('fanuc-tp-studio.values'); } catch (e) { /* other tabs catch up on reload */ }
    return window.LibStore.open({ db: 'fanuc-tp-studio-values', prefix: 'fanuc-tp-studio.values.v1.', indexedDB: idb, localStorage: none, channel: channel,
      onStatus: function (e) {
        if (e && !warned) toast('This browser could not save the last-read values: ' + (e.message || e.name || e), 7000);
        warned = !!e;
      } }).then(function (s) { vals = s; });
  }

  /* Parsed once per library: this is asked on every repaint. */
  function savedVals() {
    if (!savedCache || savedCache.lib !== state.library) savedCache = { lib: state.library, v: (vals && vals.get(state.library)) || {} };
    return savedCache.v;
  }

  function saveVals(lib, kinds) {
    var v = vals.get(lib) || {};
    Object.keys(kinds).forEach(function (k) { v[k] = kinds[k]; });
    vals.put(lib, v);
    if (savedCache && savedCache.lib === lib) savedCache = null;
  }

  /* What the robot object holds for one kind, kept for its library: after a
   * read (at = now), or after a rename or R[n] write changed a row of it. */
  function keepRobotVals(robot, kind, at) {
    var rows = kind === 'io' ? robot.ioState : robot[kind];
    if (!rows || rows.error) return;
    if (!robot.readAt) robot.readAt = {};
    if (at) robot.readAt[kind] = at;
    var one = {};
    one[kind] = { at: robot.readAt[kind] || Date.now(), from: 'robot ' + robot.ip, rows: rows };
    saveVals(robot.ip, one);
  }

  function valKind(type) { return type === 'R' ? 'registers' : type === 'PR' ? 'posregs' : type === 'SR' ? 'strregs' : 'io'; }

  /* The library on screen is the connected robot's own: the only one its
   * values may be shown in, or written from. */
  function robotLib() { return !!state.robot.ip && state.library === state.robot.ip; }

  function valuesOf(kind) { return window.LibStore.valuesFor(kind, state.library, state.robot, state.dirExtern, savedVals()); }

  /* "robot 10.5.6.123 · read 14:03:22", or "last read from robot … · 12/16/2026 14:03" */
  function valSource(v) {
    if (!v.source) return 'no controller data';
    var robot = /^robot /.test(v.source), when = '';
    if (v.at && robot) {
      var d = new Date(v.at), today = d.toDateString() === new Date().toDateString();
      when = ' · ' + (v.live ? 'read ' : '') + (today ? '' : d.toLocaleDateString() + ' ') + d.toLocaleTimeString();
    }
    return (robot && !v.live ? 'last read from ' : 'from ') + v.source + when;
  }

  /* A library that could not be written is gone at the next switch or reload,
   * so this stays in the sidebar until a write succeeds. */
  function paintUnsaved(err) {
    var el = document.getElementById('lib-unsaved');
    if (!el) return;
    el.hidden = !err;
    el.title = err ? String(err.message || err.name || err) : '';
    if (err) toast('This browser could not save the library: ' + el.title, 9000);
  }

  function persist() {
    var out = {};
    Object.keys(state.programs).forEach(function (n) {
      out[n] = { source: state.programs[n].source, origin: state.programs[n].origin };
    });
    libs.put(state.library, out);
    try { localStorage.setItem(ACTIVE_LIB_KEY, state.library); } catch (e) { /* opens on the last one it could record */ }
  }

  function loadLibraryStore(id) {
    try {
      var data = libs.get(id);
      if (!data) return;
      Object.keys(data).forEach(function (n) { addProgram(data[n].source, n + '.LS', data[n].origin); });
    } catch (e) { /* ignore corrupt store */ }
  }

  /* Bumped whenever the loaded library is swapped out. Slow importers (robot
   * pulls, folder reads, FileReader) capture it when they start and drop any
   * file that lands after a switch, so one robot's programs can never bleed
   * into another robot's library. */
  var libGen = 0;

  /* Swap the loaded library. Everything derived from the program set —
   * selection, split view, pair diff, per-program filters — goes with it;
   * a loaded Compare baseline keeps its own sources and is simply re-run
   * against the new set by rebuildDerived(). Returns false if the user
   * chose to stay (unsaved editor text). */
  function setLibrary(id, opts) {
    if (id === state.library) return true;
    if (!(opts && opts.force) && (state.editing || anyEditSide()) && editorDirty() &&
        !confirm('Switch libraries? Unsaved editor changes will be lost.')) return false;
    if (state.robotImport) state.robotImport.cancel = true;
    persist();                      // save the outgoing library
    libGen++;
    state.library = id;
    state.programs = {};
    state.selected = null;
    state.editing = false;
    state.editSides = { left: false, right: false };
    state.editDrafts = {};
    state.editRobotChecks = {};
    state.editBaselines = {};
    state.docs = { left: [], right: [] };
    state.active = { left: null, right: null };
    state.pair = null;
    state.checksProg = null;
    state.dirExtern = null;         // register/IO names belong to the library they came from
    loadSimStore(id);               // and so does the robot model the simulation runs on
    loadLibraryStore(id);
    state.selected = Object.keys(state.programs)[0] || null;
    loadViewState();                // each library remembers its own tabs
    rebuildDerived();
    persist();                      // records the new active library
    if (!(opts && opts.keepExtern)) loadLibExtern(id);
    return true;
  }

  /* Re-read a backup library's register and I/O names from the folder it was
   * opened from. Needs the bridge; without one (file://, or the bridge shut
   * down) the programs simply show bare R[n] — the same as before the folder
   * was ever opened, and no worse than the names of some other robot. */
  function loadLibExtern(id) {
    if (!isBackupLib(id) || !state.server) return;
    var dir = libDirs()[id];
    if (!dir) return;
    readExtern(dir, id).then(function (ex) {
      if (!ex || state.library !== id) return;
      state.dirExtern = ex;
      adoptSim(id, ex.sim);
      rebuildDerived();
      render();
    });
  }

  function splitOldLibrary() {
    try {
      /* One-time migration of the single shared library: each program goes
       * to the library of the robot it came from, everything else to Local
       * files. The app then opens on whichever split got the most programs,
       * so the upgrade does not greet anyone with an empty sidebar. */
      var v2 = localStorage.getItem(STORE_KEY_V2);
      var v1 = localStorage.getItem(STORE_KEY_V1);
      if (v2 || v1) {
        var old = {};
        if (v2) old = JSON.parse(v2);
        else {
          var o1 = JSON.parse(v1);   // v1 held plain name -> source strings
          Object.keys(o1).forEach(function (n) { old[n] = { source: o1[n], origin: { type: 'upload' } }; });
        }
        var byLib = {}, biggest = LOCAL_LIB, max = -1;
        Object.keys(old).forEach(function (n) {
          var o = old[n].origin || {};
          var id = (o.type === 'robot' && o.ip) ? o.ip : LOCAL_LIB;
          (byLib[id] = byLib[id] || {})[n] = old[n];
        });
        Object.keys(byLib).forEach(function (id) {
          localStorage.setItem(libStoreKey(id), JSON.stringify(byLib[id]));
          var count = Object.keys(byLib[id]).length;
          if (count > max) { max = count; biggest = id; }
        });
        localStorage.setItem(ACTIVE_LIB_KEY, biggest);
        localStorage.removeItem(STORE_KEY_V2);
        localStorage.removeItem(STORE_KEY_V1);
        if (Object.keys(byLib).length > 1) {
          toast('Your library was split per robot — pick a library above the program list, or connect to a robot to open its own.');
        }
      }
    } catch (e) { /* ignore corrupt store */ }
  }

  function restore() {
    try {
      state.library = localStorage.getItem(ACTIVE_LIB_KEY) || LOCAL_LIB;
      loadSimStore(state.library);
      loadLibraryStore(state.library);
      state.selected = Object.keys(state.programs)[0] || null;
      loadViewState();   // reopen the tabs and program from before the refresh
    } catch (e) { /* ignore corrupt store */ }
  }

  /* ---- per-library view memory ----
   * Which program was open, which doc tabs, what was docked: without this a
   * refresh landed on whatever program happened to be first in the store. */
  function viewKey(id) { return 'fanuc-tp-studio.view.v1.' + id; }

  function saveViewState() {
    try {
      localStorage.setItem(viewKey(state.library), JSON.stringify({
        v: 2, selected: state.selected,
        docsL: state.docs.left, docsR: state.docs.right,
        activeL: state.active.left, activeR: state.active.right
      }));
    } catch (e) { /* storage unavailable — session-only */ }
  }

  function loadViewState() {
    try {
      var v = JSON.parse(localStorage.getItem(viewKey(state.library)) || 'null');
      if (!v) return;
      if (v.selected && state.programs[v.selected]) { state.selected = v.selected; docSelSync = v.selected; }
      if (v.v === 2) {
        state.docs.left = (v.docsL || []).filter(docValid);
        state.docs.right = (v.docsR || []).filter(docValid);
        state.active.left = docValid(v.activeL) ? v.activeL : null;
        state.active.right = docValid(v.activeR) ? v.activeR : null;
      } else {
        // v1 kept one list plus a single docked doc
        state.docs.left = (v.openDocs || []).filter(docValid).filter(function (d) { return d !== v.splitDoc; });
        state.docs.right = docValid(v.splitDoc) ? [v.splitDoc] : [];
        state.active.left = (docValid(v.activeDoc) && v.activeDoc !== v.splitDoc) ? v.activeDoc : null;
        state.active.right = state.docs.right[0] || null;
      }
    } catch (e) { /* corrupt — fall back to defaults */ }
  }

  /* Controller device directories. A robot backup keeps its programs under
   * one of these, so "MD" as a label would name every backup alike. */
  var DEVICE_DIR_RE = /^(MD|MC|MF|FR|RD|UD1|UT1|TEMP)$/i;

  /* A folder pick (webkitdirectory) tags every file with its path relative to
   * the folder that was chosen, e.g. "R2000_BACKUP/MD/PICK1.LS". The label is
   * the deepest folder that actually names something — device directories are
   * skipped, so the file reads "from R2000_BACKUP" and not "from MD" — and the
   * whole relative path goes on the hover title. A plain multi-file pick has
   * no relative path at all, and then there is no folder to name. */
  function folderOf(file) {
    var parts = String(file.webkitRelativePath || '').split('/');
    parts.pop();                                  // the file itself
    if (!parts.length) return null;
    var i = parts.length - 1;
    while (i > 0 && DEVICE_DIR_RE.test(parts[i])) i--;
    return { folder: parts[i], dir: parts.join('/') };
  }

  /* ---- new programs and copies ----
   * A program can only be born in the library: a controller will not make an
   * empty one for you, and a .LS the translator refuses comes back as a
   * DELETED program. So both of these write to the library and leave the
   * send as its own deliberate step.
   *
   * Names follow what the bridge enforces on upload — letters, digits, _ and
   * - — and are uppercased, because /PROG is what the controller reads and it
   * speaks upper case. */
  function cleanProgName(raw) {
    var n = String(raw == null ? '' : raw).trim().replace(/\.LS$/i, '').toUpperCase();
    return /^[A-Z0-9_-]+$/.test(n) ? n : null;
  }

  function badNameToast(raw) {
    toast('“' + String(raw).trim() + '” is not a name the controller would take — letters, digits, _ and - only.');
  }

  /* A blank program the translator accepts, in the shape a controller writes
   * one. PROG_SIZE, LINE_COUNT, MEMORY_SIZE and MODIFIED are rewritten during
   * LS→TP, so the zeros here are placeholders. DEFAULT_GROUP 1,*,*,*,* is a
   * motion program; a utility that must never move the robot wants *,*,*,*,*,
   * which is one edit away in the header the editor opens on. */
  function stubSource(name) {
    var d = new Date();
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    var stamp = 'DATE ' + p2(d.getFullYear() % 100) + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) +
      '  TIME ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
    return [
      '/PROG  ' + name,
      '/ATTR',
      'OWNER\t\t= MNEDITOR;',
      'COMMENT\t\t= "";',
      'PROG_SIZE\t= 0;',
      'CREATE\t\t= ' + stamp + ';',
      'MODIFIED\t= ' + stamp + ';',
      'FILE_NAME\t= ;',
      'VERSION\t\t= 0;',
      'LINE_COUNT\t= 1;',
      'MEMORY_SIZE\t= 0;',
      'PROTECT\t\t= READ_WRITE;',
      'TCD:  STACK_SIZE\t= 0,',
      '      TASK_PRIORITY\t= 50,',
      '      TIME_SLICE\t= 0,',
      '      BUSY_LAMP_OFF\t= 0,',
      '      ABORT_REQUEST\t= 0,',
      '      PAUSE_REQUEST\t= 0;',
      'DEFAULT_GROUP\t= 1,*,*,*,*;',
      'CONTROL_CODE\t= 00000000 00000000;',
      'LOCAL_REGISTERS\t= 0,0,0;',
      '/MN',
      '   1:   ;',
      '/POS',
      '/END',
      ''
    ].join('\n');
  }

  /* Straight into the editor: a stub nobody has read yet is not worth a tab
   * to click first. */
  function newProgram() {
    var raw = prompt('New program name — letters, digits, _ and -.\nThe shop prefix A_ or _ keeps it listed without “Show all”.', 'A_');
    if (raw === null) return;
    var name = cleanProgName(raw);
    if (!name) { badNameToast(raw); return; }
    if (state.programs[name]) { toast(name + ' is already in the ' + libLabel(state.library) + ' library.'); return; }
    addProgram(stubSource(name), name + '.LS', { type: 'new' });
    rebuildDerived();
    persist();
    state.tab = 'code';
    state.selected = name;
    beginEdit(name);
    render();
    toast(name + ' started in the ' + libLabel(state.library) + ' library — it is nowhere else until you Save & Upload.', 7000);
  }

  /* NAME_2, NAME_3… — the prompt opens on a name that is free. */
  function nextCopyName(name) {
    var base = name.replace(/_\d+$/, '');
    for (var i = 2; i < 100; i++) {
      if (!state.programs[base + '_' + i]) return base + '_' + i;
    }
    return '';
  }

  /* Save-as: `src` becomes a new program and the original keeps whatever was
   * last saved. /PROG carries the real name — a copy still headed with the
   * old one uploads straight over the program it was copied from — so that
   * line is rewritten. The copy's origin is 'new' whatever the original's
   * was: it is not the file on disk it came from and must never be saved back
   * over it, and it is on no robot yet. Returns the new name, or null if the
   * prompt was cancelled or the name refused. */
  function saveAsCopy(from, src) {
    var raw = prompt('Copy ' + from + ' to a new program — the copy stays in the library until you send it:', nextCopyName(from));
    if (raw === null) return null;
    var name = cleanProgName(raw);
    if (!name) { badNameToast(raw); return null; }
    if (name === from) { toast('That is the same name — a copy needs a different one.'); return null; }
    if (state.programs[name] &&
        !confirm(name + ' is already in the ' + libLabel(state.library) + ' library. Replace it with this copy of ' + from + '?')) return null;
    var made = addProgram(src.replace(/^\/PROG[ \t]+\S+/m, '/PROG  ' + name), name + '.LS', { type: 'new', copyOf: from });
    rebuildDerived();
    persist();
    return made;
  }

  function importFiles(fileList) {
    var all = Array.prototype.slice.call(fileList);
    var files = all.filter(function (f) {
      return /\.(ls|txt)$/i.test(f.name) || all.length === 1;
    });
    var pending = files.length;
    /* A picked folder that carries NUMREG.VA and friends is a robot backup,
     * not a pile of files: it gets its own library, the same one the bridge
     * would open that backup into. Loose .LS files still land where the user
     * already is. The browser hands over no filesystem path, so this library
     * has no folder to re-read its values from later, unlike one opened
     * through the bridge: it shows the copy kept with it (savedVals). */
    var fo = null;
    for (var i = 0; i < all.length && !fo; i++) fo = folderOf(all[i]);
    if (fo && looksLikeBackup(all.map(function (f) { return f.name; }))) {
      if (!setLibrary(backupLibByName(fo.folder))) return;
      render();
    }
    var lastName = null;
    var imported = 0, skipped = 0;
    var gen = libGen;
    if (fo && looksLikeBackup(all.map(function (f) { return f.name; }))) {
      var intoLib = state.library;
      // it may already be open through the bridge, from the same folder: these
      // are the same files, so this read simply takes over
      readExternFiles(all, fo.folder, intoLib, function (f) {
        return new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onload = function () { resolve(P.unwrapMd(String(reader.result))); };
          reader.onerror = function () { reject(new Error('Could not read ' + f.name)); };
          reader.readAsText(f);
        });
      }).then(function (ex) {
        if (gen !== libGen || !ex) return;
        state.dirExtern = ex;
        adoptSim(intoLib, ex.sim);
        rebuildDerived();
        render();
      });
    }
    if (!pending) {
      toast(all.length
        ? 'No .LS programs in that selection. Robot info is loaded when the folder includes VERSION.DG or SUMMARY.DG.'
        : 'Nothing was selected.');
      return;
    }
    files.forEach(function (f) {
      var reader = new FileReader();
      reader.onload = function () {
        var src = String(reader.result);
        if (gen !== libGen) skipped++;   // library switched mid-read
        else if (isProgramSource(src)) {
          var origin = { type: 'upload' };
          var fo = folderOf(f);
          if (fo) { origin.folder = fo.folder; origin.dir = fo.dir; }
          lastName = addProgram(src, f.name, origin);
          imported++;
        } else skipped++;
        if (--pending === 0) {
          if (lastName) state.selected = lastName;
          rebuildDerived();
          persist();
          render();
          toast(imported
            ? 'Imported ' + imported + ' program' + (imported > 1 ? 's' : '') + (skipped ? ' (skipped ' + skipped + ' log file' + (skipped > 1 ? 's' : '') + ' — no /PROG header)' : '') +
              (isBackupLib(state.library) ? ' into the ' + libLabel(state.library) + ' library.' : '.')
            : 'No programs found — ' + skipped + ' file' + (skipped > 1 ? 's are' : ' is') + ' a controller log export, not a TP program.');
        }
      };
      reader.readAsText(f);
    });
  }

  /* ================= bridge (server) API ================= */

  /* Every bridge reply goes through here. The page reloads its files on every
   * refresh, but the bridge only reads server.js when it starts — so a page
   * newer than the bridge calls routes the bridge has never heard of. Say
   * that plainly instead of passing on "unknown API route". */
  var STALE_BRIDGE = 'The bridge is older than this page and does not know this command. Close the "Start FANUC Studio" window, start it again, then refresh.';
  function bridgeJSON(r) {
    return r.json().catch(function () { return {}; }).then(function (b) {
      if (r.status === 404 && b.error === 'unknown API route') throw new Error(STALE_BRIDGE);
      if (r.status === 409 && b.stale) noteBridgeBuild({ ok: true, build: state.bridgeBuild, stale: true, staleFiles: b.staleFiles });
      return b;
    });
  }

  /* How long a robot read may stay unanswered before the page calls it an
   * error. Every stored read (registers, PRs, SRs, I/O, the file list) is
   * null until its promise settles, and null draws as "reading…" — a reply
   * that never comes left a page saying that for an hour while the bridge
   * answered the same request in 150 ms. The bridge bounds its own work, so
   * this limit sits above the longest answer it can legitimately take and
   * only fires when no answer is coming at all:
   *   HTTP read of /MD/<file>     ROBOT_TIMEOUT_MS = 6 s (server.js)
   *   FTP fallback, per call      connect 10 s + login + RETR, each reply and
   *                               the data socket idle-limited at 10 s
   *                               (DEFAULT_TIMEOUT, lib/ftp.js), one retry
   *                               when a pooled connection died idle
   *   FTP pool                    one queue per robot — connecting queues up
   *                               to five reads (list, NUMREG, POSREG, STRREG,
   *                               VERSION/SUMMARY), so a robot that drops
   *                               every FTP SYN costs ~10 s a read, ~50 s
   *                               for the last one in line
   * Dead robot, worst case: 6 s HTTP + ~50 s of queue ≈ 60 s. 90 s leaves a
   * margin for a slow controller that does answer. Nothing retries on
   * timeout: a hidden retry would hide the stall again. */
  var ROBOT_READ_TIMEOUT_MS = 90000;
  var ROBOT_READ_TIMEOUT_TEXT = 'no answer within ' + Math.round(ROBOT_READ_TIMEOUT_MS / 1000) + ' s — Refresh to read again';

  /* fetch() with an optional deadline (opts.timeoutMs). Past it the request
   * is aborted and the promise rejects with the timeout text — also when the
   * headers had arrived and the body stalled, which bridgeJSON would
   * otherwise read as an empty reply. Any other failure keeps its own
   * message. */
  function fetchTimed(pathname, init, opts, noAnswer) {
    var ctl = null, timer = null, timedOut = false;
    init = init || {};
    if (opts && opts.timeoutMs && typeof AbortController === 'function') {
      ctl = new AbortController();
      init.signal = ctl.signal;
      timer = setTimeout(function () { timedOut = true; ctl.abort(); }, opts.timeoutMs);
    }
    function done() { if (timer) clearTimeout(timer); }
    return fetch(pathname, init).then(function (r) {
      return bridgeJSON(r).then(function (body) {
        done();
        if (timedOut) throw new Error(ROBOT_READ_TIMEOUT_TEXT);
        if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status));
        return body;
      });
    }, function () {
      done();
      throw new Error(timedOut ? ROBOT_READ_TIMEOUT_TEXT : noAnswer);
    });
  }

  function api(pathname, opts) {
    return fetchTimed(pathname, null, opts,
      'The bridge did not answer — check that the "Start FANUC Studio" window is still open, then try again.');
  }

  function postJSON(pathname, body, opts) {
    var stale = staleRefusal(pathname);
    if (stale) return Promise.reject(new Error(stale));
    return fetchTimed(pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }, opts, 'The bridge did not answer.');
  }

  // the robot reads whose stored value stays null until they settle
  var ROBOT_READ = { timeoutMs: ROBOT_READ_TIMEOUT_MS };

  function detectServer() {
    if (location.protocol === 'file:') { state.server = false; renderConnect(); return; }
    fetch('/api/ping').then(function (r) { return r.json(); })
      .then(function (b) {
        state.server = !!(b && b.ok);
        noteRelease(b);
        renderConnect();
        if (state.server) {
          simbotRefresh();
          loadKnownRobots();
          loadSubnets();
          loadBackupHome();
          /* Pick up where the last page load left off, but only when the
           * library just restored is that robot's own. state.lastRobot is
           * written solely by a connect that answered, and nothing else
           * touches it — opening a backup, switching libraries and forgetting
           * a robot all leave it alone — so after a spell of offline work it
           * names a controller nobody has opened in weeks, and reconnecting
           * pre-selects a robot the user is not working on. */
          /* A link from another page (the ABOT dashboard) can name the robot:
           * /?robot=10.103.193.113. It wins over the remembered robot, and
           * the parameter is dropped from the address so a refresh later
           * goes back to the normal behaviour. Only a plain IPv4 address or
           * host name is accepted. */
          var wanted = '';
          try { wanted = new URLSearchParams(location.search).get('robot') || ''; } catch (e) { /* none */ }
          if (/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(wanted) && !state.robot.ip) {
            try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* optional */ }
            var saved = (state.knownRobots || []).filter(function (r) { return r.ip === wanted; })[0];
            state.robot.ftpUser = (saved && saved.ftpUser) || '';
            state.robot.ftpPass = '';
            connectRobot(wanted);
          } else if (state.lastRobot && state.lastRobot.ip && !state.robot.ip &&
              state.lastRobot.ip === state.library) {
            state.robot.ftpUser = state.lastRobot.ftpUser || '';
            state.robot.ftpPass = state.sessionFtpPass || '';
            var keepTab = state.tab;
            connectRobot(state.lastRobot.ip);
            state.tab = keepTab; // reconnecting is background work, not navigation
            render();
          }
          loadLibExtern(state.library);   // a backup library's register names
        }
      })
      .catch(function () { state.server = false; renderConnect(); });
  }

  /* ================= signed install =================
   * A copy installed with Install FanucStudio.bat runs verified builds from
   * the share. The bridge says so in /api/ping (release: only to pages on
   * this PC); the sidebar foot then shows the build and commit, a newer
   * published build with Restart bridge, and Uninstall. Unmanaged copies
   * (ZIP, git) show nothing here. */
  var release = { info: null, me: null, watch: null, restarting: false, uninstalling: false, gone: false };

  /* The bridge reads its code once, at start; the page it serves is read fresh.
   * After an update the two can differ, and a page that expects a newer bridge
   * gets answers from an older one (an empty reference-position read looked
   * exactly like "none taught"). A build that differs is shown in the header
   * for good, and nothing that changes a robot is sent until they match. */
  function noteBridgeBuild(b) {
    var page = window.FANUC_STUDIO_BUILD || null;
    if (b && b.ok) state.bridgeBuild = b.build || null;
    var files = b && b.ok && b.stale && Array.isArray(b.staleFiles) ? b.staleFiles.slice(0, 6) : null;
    var old = b && b.ok && page && b.build !== page;
    state.staleBridge = files || old ? { bridge: b.build || null, page: page, files: files } : null;
    var el = document.getElementById('stale-bridge');
    if (!el) return;
    var s = state.staleBridge;
    el.hidden = !s;
    el.textContent = !s ? '' : s.files ? 'bridge files changed on disk (' + s.files.join(', ') + ') since it started — restart the bridge'
      : 'bridge is ' + (s.bridge || 'older (no build)') + ', page is ' + s.page + ' — restart the bridge';
    el.title = s ? 'The bridge is running older code than is on disk. Robot writes are refused until it is restarted (close the Start FanucStudio window and start it again).' : '';
  }

  /* The bridge's answer right now, not the one from page load. */
  function bridgeNow() {
    return fetch('/api/ping', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (b) { noteBridgeBuild(b); return b; });
  }

  /* Routes that change a robot (server.js ROBOT_WRITE): refused while the bridge is stale. */
  var ROBOT_WRITE_PAGE = /^\/api\/robot\/(upload|delete|comment|regvalue|refpos\/write)$/;
  function staleRefusal(pathname) {
    var s = state.staleBridge;
    if (!s || !ROBOT_WRITE_PAGE.test(String(pathname).split('?')[0])) return null;
    return s.files ? 'Nothing was sent: the bridge\'s own files changed on disk since it started (' + s.files.join(', ') + '). Restart the bridge, then refresh.'
      : 'Nothing was sent: the bridge is ' + (s.bridge || 'older') + ' and this page is ' + s.page + '. Restart the bridge, then refresh.';
  }

  function noteRelease(b) {
    noteBridgeBuild(b);
    if (!b || !b.ok) return;
    release.me = b.me || null;
    release.info = b.release || null;
    paintRelease();
    paintLibFolder();
    if (release.info && !release.watch) {
      /* the share is re-read by the bridge at most once a minute */
      release.watch = setInterval(function () {
        if (release.gone || release.restarting) return;
        fetch('/api/ping', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (p) {
          if (!p || !p.ok || !p.release) return;
          var had = release.info && release.info.update;
          if (release.me && p.me && p.me.pid !== release.me.pid) return;   // another bridge: reload decides
          release.info = p.release;
          paintRelease();
          if (p.release.update && p.release.update !== had) toast('FanucStudio build ' + p.release.update + ' is available — Restart bridge (sidebar) to update.', 10000);
        }).catch(function () { /* bridge down: the connect state says so on reload */ });
      }, 60000);
    }
  }

  function unsavedEdits() {
    return Object.keys(state.editDrafts || {}).length;
  }

  function paintRelease() {
    var foot = document.getElementById('release-foot');
    if (!foot) return;
    var r = release.info;
    foot.textContent = '';
    foot.hidden = !(state.server && r && r.verified) || release.gone;
    if (foot.hidden) return;
    foot.appendChild(h('div', { class: 'release-build', title: 'Installed from ' + (r.source || 'the share') + '; every file verified against the signed release',
      text: 'signed build ' + r.build + (r.commit ? ' (' + r.commit.slice(0, 7) + ')' : '') }));
    if (r.update) {
      foot.appendChild(h('div', { class: 'release-update', text: 'Build ' + r.update + ' is available.' }));
      var rb = h('button', { class: 'btn primary', text: release.restarting ? 'Restarting…' : 'Restart bridge',
        title: 'Restart the bridge on this PC; the launcher verifies and installs build ' + r.update + ', then the page reloads', onclick: restartBridge });
      rb.disabled = release.restarting;
      foot.appendChild(rb);
    }
    var ub = h('button', { class: 'btn subtle release-uninstall', text: release.uninstalling ? 'Uninstalling…' : 'Uninstall FanucStudio…',
      title: 'Remove FanucStudio from this PC (app, robot list, settings, shortcuts). Robot backups are never touched.', onclick: uninstallApp });
    ub.disabled = release.uninstalling || release.restarting;
    foot.appendChild(ub);
    if (r.retired) showRetired(r.retired);
  }

  function restartBridge() {
    if (release.restarting) return;
    var n = unsavedEdits();
    if (n && !confirm(n + ' program' + (n > 1 ? 's have' : ' has') + ' unsaved edits. Restarting the bridge reloads the page and discards them.\n\nRestart anyway?')) return;
    release.restarting = true;
    paintRelease();
    var oldPid = release.me && release.me.pid, tries = 0;
    postJSON('/api/bridge/restart', {}).then(function () {
      (function poll() {
        fetch('/api/ping', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (b) {
          if (!b || !b.ok || (b.me && b.me.pid === oldPid)) throw new Error('old bridge');
          location.reload();
        }).catch(function () {
          if (++tries < 60) { setTimeout(poll, 500); return; }
          release.restarting = false;
          paintRelease();
          toast('The bridge did not come back. Start FanucStudio from its shortcut; state\\bridge.log in %LOCALAPPDATA%\\FanucStudio says why.', 15000);
        });
      }());
    }).catch(function (e) {
      release.restarting = false;
      paintRelease();
      toast('Could not restart the bridge: ' + e.message, 8000);
    });
  }

  function goodbye(title, text) {
    /* the installed app window would otherwise keep showing the cached shell */
    try { if (navigator.serviceWorker) navigator.serviceWorker.getRegistrations().then(function (rs) { rs.forEach(function (r) { r.unregister(); }); }); } catch (e) { /* ignore */ }
    try { if (window.caches) caches.keys().then(function (ks) { ks.forEach(function (k) { caches.delete(k); }); }); } catch (e) { /* ignore */ }
    var old = document.querySelector('.goodbye'); if (old) old.remove();
    document.body.appendChild(h('div', { class: 'goodbye', role: 'alertdialog' }, [h('div', { class: 'goodbye-box' }, [h('h2', { text: title }), h('p', { text: text })])]));
  }

  function uninstallApp() {
    if (release.uninstalling) return;
    if (!confirm('Remove FanucStudio from this PC?\n\nThis stops the bridge and deletes the app, the saved robot list and settings (%LOCALAPPDATA%\\FanucStudio), the desktop and Start menu shortcuts and the fanucstudio:// link.\n\nRobot backups and upload snapshots are never touched. To use FanucStudio again, run Install FanucStudio.bat on the share.')) return;
    var n = unsavedEdits();
    if (n && !confirm(n + ' program' + (n > 1 ? 's have' : ' has') + ' unsaved edits, which will be lost.\n\nUninstall anyway?')) return;
    release.uninstalling = true;
    paintRelease();
    postJSON('/api/bridge/uninstall', {}).then(function () {
      release.gone = true;
      state.server = false;
      paintRelease();
      goodbye('FanucStudio was removed from this PC', 'Robot backups were not touched. You can close this window. To install again, run Install FanucStudio.bat on the share.');
    }).catch(function (e) {
      release.uninstalling = false;
      paintRelease();
      toast('Could not uninstall: ' + e.message, 10000);
    });
  }

  /* The share's retire.json names this user: the bridge removes the install
   * shortly. Say why while there is still time to finish an edit by hand. */
  function showRetired(r) {
    if (release.gone) return;
    release.gone = true;
    var n = unsavedEdits();
    goodbye('FanucStudio is being retired', (r.message ? r.message + '\n\n' : '') +
      'It will be removed from this PC ' + ((r.inMs || 0) >= 2000 ? 'in about ' + Math.round(r.inMs / 1000) + ' seconds' : 'shortly') + '. Robot backups are not touched.' +
      (n ? '\n\n' + n + ' program' + (n > 1 ? 's have' : ' has') + ' unsaved edits — this notice closes in a few seconds so you can copy them.' : ''));
    if (n) setTimeout(function () { var g = document.querySelector('.goodbye'); if (g) g.remove(); }, 6000);
    paintRelease();
  }

  function ftpQS() {
    var s = '';
    if (state.robot.ftpUser) s += '&user=' + encodeURIComponent(state.robot.ftpUser);
    if (state.robot.ftpPass) s += '&pass=' + encodeURIComponent(state.robot.ftpPass);
    return s;
  }

  /* ---- subnet scan ----
   * The bridge streams NDJSON so progress shows while the sweep runs and
   * aborting the request really does stop it. Events are written straight
   * into the panel's own elements — a full re-render mid-scan would take the
   * CIDR box's focus away and throw the caret out. */
  var scanAbort = null;
  var scanUI = null;

  function readNdjson(r, onLine) {
    var feed = function (text) {
      text.split('\n').forEach(function (l) {
        if (!l.trim()) return;
        try { onLine(JSON.parse(l)); } catch (e) { /* a torn line — the next read completes it */ }
      });
    };
    if (!(r.body && r.body.getReader && window.TextDecoder)) {
      return r.text().then(feed);   // older browser: take it all at the end
    }
    var reader = r.body.getReader();
    var dec = new TextDecoder();
    var buf = '';
    function pump() {
      return reader.read().then(function (res) {
        if (res.done) { feed(buf); return; }
        buf += dec.decode(res.value, { stream: true });
        var parts = buf.split('\n');
        buf = parts.pop();
        feed(parts.join('\n'));
        return pump();
      });
    }
    return pump();
  }

  function loadSubnets() {
    return api('/api/net').then(function (b) {
      state.subnets = b.subnets || [];
      if (state.tab === 'robot' && !(state.scan && state.scan.running)) render();
    }).catch(function () { state.subnets = []; });
  }

  function startScan(cidr) {
    cancelScan();
    scanAbort = new AbortController();
    state.scan = { running: true, cidr: cidr, total: 0, done: 0, found: [], others: [], error: null, ms: 0 };
    render();
    fetch('/api/robots/scan?cidr=' + encodeURIComponent(cidr), { signal: scanAbort.signal })
      .then(function (r) {
        if (!r.ok) return r.json().then(function (b) { throw new Error(b.error || ('HTTP ' + r.status)); });
        return readNdjson(r, onScanEvent);
      })
      .then(function () { endScan(); })
      .catch(function (e) {
        if (e.name === 'AbortError') return;   // cancelled on purpose
        if (state.scan) state.scan.error = e.message;
        endScan();
      });
  }

  function cancelScan() {
    if (scanAbort) { scanAbort.abort(); scanAbort = null; }
    if (state.scan) state.scan.running = false;
  }

  function endScan() {
    scanAbort = null;
    if (state.scan) state.scan.running = false;
    scanUI = null;
    loadKnownRobots();   // the bridge already saved whatever it confirmed
    render();
  }

  function onScanEvent(ev) {
    var sc = state.scan;
    if (!sc) return;
    if (ev.type === 'start') { sc.total = ev.total; sc.cidr = ev.cidr; }
    else if (ev.type === 'progress') sc.done = ev.done;
    else if (ev.type === 'hit') sc.found.push({ ip: ev.ip, name: ev.name });
    else if (ev.type === 'other') sc.others.push(ev.ip);
    else if (ev.type === 'done') { sc.ms = ev.ms; sc.done = ev.scanned; }
    paintScan();
  }

  function paintScan() {
    var sc = state.scan;
    if (!sc || !scanUI || !scanUI.progress || !scanUI.progress.isConnected) return;
    scanUI.progress.textContent = scanProgressText(sc);
    if (scanUI.bar) scanUI.bar.style.width = (sc.total ? Math.round(100 * sc.done / sc.total) : 0) + '%';
  }

  function scanProgressText(sc) {
    if (sc.error) return sc.error;
    if (sc.running) {
      return 'Scanning ' + sc.cidr + ' — ' + sc.done + ' of ' + (sc.total || '?') + ' addresses' +
        (sc.found.length ? ', ' + sc.found.length + ' found' : '') + '…';
    }
    var bits = [sc.found.length + (sc.found.length === 1 ? ' controller' : ' controllers') + ' found'];
    if (sc.others.length) bits.push(sc.others.length + ' other device' + (sc.others.length === 1 ? '' : 's') + ' answered on port 80');
    if (sc.ms) bits.push('swept ' + sc.done + ' addresses in ' + (sc.ms / 1000).toFixed(1) + 's');
    return bits.join(' · ');
  }

  /* ---- saved robots (bridge-side, shared by every device) ---- */

  function loadKnownRobots(thenProbe) {
    if (!state.server) return;
    api('/api/robots').then(function (b) {
      state.knownRobots = b.robots || [];
      /* The saved list arrives after the first paint. The Robot tab shows it
       * in full, but the sidebar picker is built from it too, so it has to be
       * refreshed on every other tab as well — otherwise the dropdown sits
       * on "No saved robots yet" for the whole session. Repainting just the
       * picker keeps a burst of probe results from re-rendering everything. */
      if (state.tab === 'robot') render(); else paintRobotPicker();
      paintLibraryPicker();   // library labels use the saved robots' names too
      if (thenProbe !== false) probeKnownRobots();
    }).catch(function () { /* bridge without the endpoint — list just stays empty */ });
  }

  function rememberRobot(ip, name) {
    if (!state.server) return;
    postJSON('/api/robots/remember', { ip: ip, name: name || null, ftpUser: state.robot.ftpUser || null })
      .then(function (b) {
        state.knownRobots = b.robots || state.knownRobots;
        state.robotProbe[ip] = 'up';
        if (state.tab === 'robot') render();
      }).catch(function () { /* remembering is a convenience — never block on it */ });
  }

  /* A saved robot that moved to another address. The bridge keeps the entry
   * (name, folder, prefix, FTP user); this moves what the browser keyed by
   * the old address — the program library, sim data, backup tick, probe. */
  function readdressRobot(from) {
    var hit = state.knownRobots.filter(function (r) { return r.ip === from; })[0];
    var raw = prompt('New address for ' + (hit && hit.name || from) + ' (now ' + from + '):', from);
    var to = raw == null ? '' : raw.trim();
    if (!to || to === from) return;
    postJSON('/api/robots/readdress', { from: from, to: to }).then(function (b) {
      var ip = b.ip || to;
      state.knownRobots = b.robots || state.knownRobots;
      if (listLibraries().indexOf(from) !== -1 && listLibraries().indexOf(ip) === -1) {
        moveLibKeys(from, ip);
        // the same robot: what was read at the old address is still its own
        var moved = libs.get(ip) || {};
        [moved, state.library === ip ? state.programs : {}].forEach(function (set) {
          Object.keys(set).forEach(function (n) {
            var o = set[n].origin;
            if (o && o.type === 'robot' && o.ip === from) o.ip = ip;
          });
        });
        libs.put(ip, moved);
      }
      editPicks(function (picks) {
        if (picks[from] !== undefined) { picks[ip] = picks[from]; delete picks[from]; }
      });
      delete state.robotProbe[from];
      toast((hit && hit.name || from) + ' is now ' + ip + (state.robot.ip === from ? ' — reconnect to use it' : ''));
      probeKnownRobots();
    }).catch(function (e) { toast('Could not change the address: ' + e.message); });
  }

  /* The saved list's order, kept by the bridge. Shown at once and put right
   * from the bridge's answer; `focusIp` gets its grip focused again so a
   * keyboard user can keep moving the same row. */
  var srDrag = null;
  function reorderRobots(ips, focusIp) {
    var by = {};
    state.knownRobots.forEach(function (r) { by[r.ip] = r; });
    state.knownRobots = ips.map(function (ip) { return by[ip]; }).filter(Boolean);
    render();
    refocusGrip(focusIp);
    postJSON('/api/robots/order', { ips: ips }).then(function (b) {
      state.knownRobots = b.robots || state.knownRobots;
      render();
      refocusGrip(focusIp);
    }).catch(function (e) { toast('Could not save the order: ' + e.message); loadKnownRobots(false); });
  }
  function refocusGrip(ip) {
    var rows = document.querySelectorAll('.sr-table tbody tr');
    for (var i = 0; i < rows.length; i++) {
      var ipEl = rows[i].querySelector('.sr-ip');
      if (ipEl && ipEl.textContent === ip) { var g = rows[i].querySelector('.sr-grip'); if (g && document.activeElement !== g && document.activeElement === document.body) g.focus(); return; }
    }
  }

  function forgetRobot(ip) {
    postJSON('/api/robots/forget', { ip: ip }).then(function (b) {
      state.knownRobots = b.robots || [];
      delete state.robotProbe[ip];
      /* A forgotten robot takes its tick with it: re-adding one later is a
       * fresh decision, and it starts unticked like any other. */
      editPicks(function (picks) { delete picks[ip]; });
      render();
    }).catch(function (e) { toast('Could not forget ' + ip + ': ' + e.message); });
  }

  /* One short TCP probe per saved robot, all in flight together — a handful
   * of connects, and the row says which are actually reachable right now. */
  function probeKnownRobots() {
    state.knownRobots.forEach(function (r) {
      state.robotProbe[r.ip] = 'checking';
      api('/api/robots/probe?ip=' + encodeURIComponent(r.ip)).then(function (b) {
        state.robotProbe[r.ip] = b.ok ? 'up' : 'down';
      }).catch(function () {
        state.robotProbe[r.ip] = 'down';
      }).then(function () {
        if (state.tab === 'robot') render(); else paintRobotPicker();
      });
    });
    if (!state.knownRobots.length) return;
    if (state.tab === 'robot') render(); else paintRobotPicker();
  }

  /* ---- backups to the server ----
   * The home folder lives on the bridge, not in this browser: it is a path
   * on the bridge PC, so it is the same folder no matter which device is
   * looking, and it survives a cleared browser. Set once, used by every
   * backup afterwards. */
  function loadBackupHome() {
    return api('/api/settings').then(function (b) {
      state.backupHome = b;
      if (state.tab === 'robot' && !backupAllRunning()) render();
    }).catch(function () { /* older bridge — the section just shows defaults */ });
  }

  function setRobotFolder(ip, folder) {
    postJSON('/api/robots/folder', { ip: ip, folder: folder || '' }).then(function (b) {
      state.knownRobots = b.robots || state.knownRobots;
      var hit = state.knownRobots.filter(function (r) { return r.ip === ip; })[0];
      toast(folder ? ((hit && hit.name || ip) + ' → ' + folder) : ((hit && hit.name || ip) + ' will use the bridge’s backups folder'));
      render();
    }).catch(function (e) { toast('Could not use that folder: ' + e.message); });
  }

  /* Whether this robot's dated folders are named after it. The bridge keeps
   * it with the folder, because it is the same decision: where this cell's
   * backups go, and what they are called when they get there. */
  function setRobotPrefix(ip, on) {
    postJSON('/api/robots/prefix', { ip: ip, prefix: !!on }).then(function (b) {
      state.knownRobots = b.robots || state.knownRobots;
      render();
    }).catch(function (e) { toast('Could not save that: ' + e.message); });
  }

  /* ---- folder picker ----
   * A browser cannot hand a server a filesystem path — a folder input gives
   * file names and nothing else — and the folders that matter here are the
   * bridge PC's mapped drives and shares. So the bridge lists its own
   * directories and this walks them. The path box stays typable on purpose:
   * a UNC path can be pasted, and a folder that does not exist yet can be
   * named outright, since the bridge creates it when it saves. */
  var fpDlg = null;
  var fpUI = null;
  var fpState = null;

  function openFolderPicker(opts) {
    fpState = {
      title: opts.title, hint: opts.hint || '', allowHome: !!opts.allowHome,
      onPick: opts.onPick, path: null, dirs: [], parent: null, places: null,
      error: null, warn: null, loading: true
    };
    if (!fpDlg) buildFolderPicker();
    fpUI.title.textContent = fpState.title;
    fpUI.hint.textContent = fpState.hint;
    fpUI.hint.hidden = !fpState.hint;
    fpUI.home.hidden = !fpState.allowHome;
    fpUI.path.value = opts.start || '';
    if (!fpDlg.open) fpDlg.showModal();
    fpBrowse(opts.start || null);
  }

  function closeFolderPicker() {
    fpState = null;
    if (fpDlg && fpDlg.open) fpDlg.close();
  }

  function buildFolderPicker() {
    fpDlg = h('dialog', { class: 'fp-dlg', 'aria-label': 'Choose a folder' });
    var title = h('h2', { text: 'Choose a folder' });
    var head = h('div', { class: 'fp-head' }, [
      title,
      h('button', { class: 'btn subtle', text: '✕', title: 'Cancel', onclick: closeFolderPicker })
    ]);
    var hint = h('p', { class: 'muted fp-hint' });
    var pathIn = h('input', {
      type: 'text', class: 'fp-path', placeholder: '\\\\server\\share\\folder',
      title: 'Type or paste a path on the bridge PC. It does not have to exist yet — the bridge creates it.'
    });
    pathIn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); fpBrowse(pathIn.value.trim() || null); }
    });
    var go = h('button', { class: 'btn', text: 'Go', title: 'Open this path', onclick: function () { fpBrowse(pathIn.value.trim() || null); } });
    var msg = h('p', { class: 'fp-msg' });
    var list = h('div', { class: 'fp-list', tabindex: '-1' });
    var homeBtn = h('button', {
      class: 'btn subtle', text: 'Clear — use the default folder',
      title: 'Forget this robot’s own folder and file its backups in the bridge’s backups folder',
      onclick: function () { commitFolderPicker(null); }
    });
    var useBtn = h('button', { class: 'btn primary', text: 'Use this folder', onclick: function () { commitFolderPicker(pathIn.value.trim() || (fpState && fpState.path)); } });
    var foot = h('div', { class: 'fp-foot' }, [
      homeBtn,
      h('span', { style: 'flex:1' }),
      h('button', { class: 'btn', text: 'Cancel', onclick: closeFolderPicker }),
      useBtn
    ]);
    fpDlg.appendChild(head);
    fpDlg.appendChild(hint);
    fpDlg.appendChild(h('div', { class: 'fp-bar' }, [pathIn, go]));
    fpDlg.appendChild(msg);
    fpDlg.appendChild(list);
    fpDlg.appendChild(foot);
    /* Clicking the backdrop lands on the dialog element itself. Escape
     * closes it natively, so fpState has to be dropped on close either way
     * or the next open would inherit the last one's callback. */
    fpDlg.addEventListener('click', function (e) { if (e.target === fpDlg) closeFolderPicker(); });
    fpDlg.addEventListener('close', function () { fpState = null; });
    document.body.appendChild(fpDlg);
    fpUI = { title: title, hint: hint, path: pathIn, msg: msg, list: list, home: homeBtn, use: useBtn };
  }

  function commitFolderPicker(dir) {
    var cb = fpState && fpState.onPick;
    closeFolderPicker();
    if (cb) cb(dir || null);
  }

  function fpBrowse(dir) {
    if (!fpState) return;
    fpState.loading = true;
    fpState.error = null;
    paintFolderPicker();
    api('/api/fs/dirs' + (dir ? '?path=' + encodeURIComponent(dir) : '')).then(function (b) {
      if (!fpState) return;
      fpState.loading = false;
      if (b.places) {
        fpState.places = b.places;
        fpState.path = null;
        fpState.dirs = [];
        fpState.parent = null;
        fpState.warn = null;
      } else {
        fpState.places = null;
        fpState.path = b.path;
        fpState.dirs = b.dirs || [];
        fpState.parent = b.parent;
        fpState.warn = b.error;                 // readable, but not writable
        fpUI.path.value = b.path;
      }
      paintFolderPicker();
    }).catch(function (e) {
      /* Stay where we were and say why: a folder that cannot be opened
       * (a share that is down, a permission) should not also lose the
       * place the user had already navigated to. */
      if (!fpState) return;
      fpState.loading = false;
      fpState.error = e.message;
      paintFolderPicker();
    });
  }

  function paintFolderPicker() {
    if (!fpState || !fpUI) return;
    fpUI.msg.textContent = fpState.error || fpState.warn || '';
    fpUI.msg.className = 'fp-msg' + (fpState.error ? ' bad' : fpState.warn ? ' warn' : '');
    fpUI.msg.hidden = !(fpState.error || fpState.warn);
    fpUI.use.disabled = fpState.loading;
    var list = fpUI.list;
    list.textContent = '';
    if (fpState.loading) {
      list.appendChild(h('div', { class: 'fp-item muted', text: 'Reading…' }));
      return;
    }
    if (fpState.places) {
      fpState.places.forEach(function (p) {
        list.appendChild(h('button', { class: 'fp-item', onclick: function () { fpBrowse(p.path); } }, [
          h('span', { class: 'fp-ic', text: '🖿' }),
          h('span', { class: 'fp-label', text: p.label }),
          h('span', { class: 'fp-sub mono', text: p.path })
        ]));
      });
      if (!fpState.places.length) list.appendChild(h('div', { class: 'fp-item muted', text: 'No drives found — type a path above.' }));
      return;
    }
    list.appendChild(h('button', {
      class: 'fp-item', onclick: function () { fpBrowse(fpState.parent); }
    }, [
      h('span', { class: 'fp-ic', text: '↑' }),
      h('span', { class: 'fp-label', text: fpState.parent ? '.. up to ' + fpState.parent : '.. drives and places' })
    ]));
    fpState.dirs.forEach(function (name) {
      list.appendChild(h('button', {
        class: 'fp-item', onclick: function () { fpBrowse(joinPath(fpState.path, name)); }
      }, [
        h('span', { class: 'fp-ic', text: '🖿' }),
        h('span', { class: 'fp-label', text: name })
      ]));
    });
    if (!fpState.dirs.length) {
      list.appendChild(h('div', { class: 'fp-item muted', text: 'No subfolders here — “Use this folder” files backups straight into it.' }));
    }
  }

  /* Joining is done on the client so a click can descend without waiting for
   * a round trip to tell it the separator. Which separator is the bridge's,
   * not this browser's — a phone pointed at a Windows bridge still has to
   * build Windows paths — so it is taken from the path we are standing in. */
  function joinPath(base, name) {
    var sep = base.indexOf('\\') !== -1 && base.indexOf('/') === -1 ? '\\' : '/';
    if (/^[A-Za-z]:$/.test(base)) return base + '\\' + name;   // "C:" alone is not a folder
    return base.replace(/[\\/]+$/, '') + sep + name;
  }

  var backupAllAbort = null;
  var backupAllUI = null;

  function backupAllRunning() { return !!(state.backupAll && state.backupAll.running); }

  /* Which robots the next sweep covers: the ones ticked by hand, nothing
   * else. Robots used to start ticked whenever they answered, so the ticks
   * followed whichever cells happened to be powered up. */
  function backupPicked() {
    return state.knownRobots.filter(function (r) { return state.backupPick[r.ip] === true; });
  }

  /* No ips = the ticked robots (the full sweep). A list of one is how a
   * row's Quick backup runs: same machinery, same per-row progress. */
  function startBackupAll(mode, ips) {
    var picked = ips
      ? state.knownRobots.filter(function (r) { return ips.indexOf(r.ip) !== -1; })
      : backupPicked();
    if (!picked.length) return;
    cancelBackupAll();
    var rows = {};
    picked.forEach(function (r) { rows[r.ip] = { ip: r.ip, name: r.name, status: 'waiting' }; });
    state.backupAll = {
      running: true, mode: mode, total: picked.length, index: -1, current: null,
      order: picked.map(function (r) { return r.ip; }), rows: rows,
      file: null, dests: [], destCount: 0,
      ok: 0, failed: 0, skipped: 0, files: 0, bytes: 0, ms: 0, error: null
    };
    backupAllAbort = new AbortController();
    render();
    fetch('/api/robots/backup-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: backupAllAbort.signal,
      body: JSON.stringify({
        ips: picked.map(function (r) { return r.ip; }),
        mode: mode,
        user: state.robot.ftpUser || undefined,
        pass: state.robot.ftpPass || undefined
      })
    }).then(function (r) {
      if (!r.ok) return r.json().then(function (b) { throw new Error(b.error || ('HTTP ' + r.status)); });
      return readNdjson(r, onBackupAllEvent);
    }).then(function () { endBackupAll(); })
      .catch(function (e) {
        if (e.name === 'AbortError') return;
        if (state.backupAll) state.backupAll.error = e.message;
        endBackupAll();
      });
  }

  function cancelBackupAll() {
    if (backupAllAbort) { backupAllAbort.abort(); backupAllAbort = null; }
    if (state.backupAll) state.backupAll.running = false;
  }

  function endBackupAll() {
    backupAllAbort = null;
    if (state.backupAll) state.backupAll.running = false;
    backupAllUI = null;
    /* The sweep refreshes lastSeen on the bridge and can fill in a name a
     * scan never got, so the saved list is worth re-reading — without
     * re-probing every robot, which the backups just proved. */
    loadKnownRobots(false);
    if (state.tab === 'robot') render();
  }

  function onBackupAllEvent(ev) {
    var ba = state.backupAll;
    if (!ba) return;
    var row = ev.ip ? ba.rows[ev.ip] : null;
    if (ev.type === 'start') {
      ba.total = ev.total;
      ba.destCount = ev.dests;
    } else if (ev.type === 'robot') {
      ba.index = ev.index;
      ba.current = ev.ip;
      ba.file = null;
      if (row) { row.status = 'running'; row.dest = ev.dest; if (ev.name) row.name = ev.name; }
    } else if (ev.type === 'file') {
      ba.file = { saved: ev.saved, total: ev.total };
      if (row) { row.saved = ev.saved; row.fileTotal = ev.total; }
    } else if (ev.type === 'robotDone') {
      ba.current = null;
      ba.file = null;
      if (row) {
        row.status = ev.ok ? 'done' : ev.skipped ? 'skipped' : 'failed';
        row.folder = ev.folder;
        row.files = ev.files;
        row.bytes = ev.bytes;
        row.error = ev.error;
        row.failedFiles = ev.failed;
        if (ev.robotName) row.name = ev.robotName;
      }
    } else if (ev.type === 'done') {
      ba.ok = ev.ok; ba.failed = ev.failed; ba.skipped = ev.skipped;
      ba.files = ev.files; ba.bytes = ev.bytes; ba.ms = ev.ms; ba.dests = ev.dests || [];
    }
    paintBackupAll();
  }

  /* Painted straight into the panel's own elements rather than re-rendered:
   * a full render mid-sweep would take the caret out of the home-folder box
   * and drop every checkbox the user was still adjusting. */
  function paintBackupAll() {
    var ba = state.backupAll;
    if (!ba || !backupAllUI || !backupAllUI.status || !backupAllUI.status.isConnected) return;
    backupAllUI.status.textContent = backupAllText(ba);
    var pct = ba.total ? Math.round(100 * (Math.max(0, ba.index) + (ba.file && ba.file.total ? ba.file.saved / ba.file.total : 0)) / ba.total) : 0;
    if (backupAllUI.bar) backupAllUI.bar.style.width = Math.min(100, pct) + '%';
    if (backupAllUI.rows) {
      ba.order.forEach(function (ip) {
        var el = backupAllUI.rows[ip];
        if (el) paintBackupRow(el, ba.rows[ip]);
      });
    }
  }

  function backupAllText(ba) {
    if (ba.running) {
      var at = Math.max(0, ba.index) + 1;
      var who = ba.current ? ((ba.rows[ba.current] && ba.rows[ba.current].name) || ba.current) : '';
      return 'Robot ' + at + ' of ' + ba.total + (who ? ' — ' + who : '') +
        (ba.file ? ' — ' + ba.file.saved + ' of ' + ba.file.total + ' files' : ' — connecting…');
    }
    if (ba.error) return 'Backup sweep failed: ' + ba.error;
    var parts = [ba.ok + ' backed up'];
    if (ba.failed) parts.push(ba.failed + ' failed');
    if (ba.skipped) parts.push(ba.skipped + ' skipped');
    return parts.join(', ') + ' — ' + ba.files + ' files, ' + (ba.bytes / 1048576).toFixed(1) + ' MB' +
      (ba.ms ? ' in ' + Math.round(ba.ms / 1000) + 's' : '');
  }

  function connectRobot(ip, opts) {
    /* Accept a pasted browser URL — "http://10.5.6.143/" means the robot at
     * 10.5.6.143. The scheme, any path, and a trailing slash all go. A bare
     * ":port" suffix typed by hand survives (that is how a nonstandard FTP
     * port is given), but a URL's port goes with the rest of the URL: it is
     * an HTTP port, and handing it to FTP would only manufacture a failure. */
    ip = String(ip).trim();
    if (/^[a-z]+:\/\//i.test(ip)) {
      ip = ip.replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '');
    }
    if (!ip) return;
    // each robot works against its own stored library
    if (!setLibrary(ip)) return;
    state.robot = { ip: ip, ftpUser: state.robot.ftpUser, ftpPass: state.robot.ftpPass, files: [], registers: null, posregs: null, strregs: null, rawIO: null, ioState: null, ioComments: null, errors: undefined, error: null, loadedAt: null, backup: null, notPrograms: {}, prgState: undefined };
    var robot = state.robot;
    state.robotCheck = null;   // verdicts belong to the robot they were read from
    state.tab = 'robot';
    render();
    api('/api/robot/list?ip=' + encodeURIComponent(ip) + ftpQS(), ROBOT_READ).then(function (b) {
      if (state.robot !== robot) return;
      state.robot.files = b.files;
      state.robot.loadedAt = new Date();
      render();
      rememberRobot(ip);   // only ever remember one that actually answered
      // survive page refreshes: next load reconnects to this robot by itself
      state.lastRobot = { ip: ip, ftpUser: state.robot.ftpUser || '' };
      savePrefs();
      try { sessionStorage.setItem('fanuc-tp-studio.ftpPass', state.robot.ftpPass || ''); } catch (e) { /* optional */ }
      loadRobotRegisters();
      loadRobotPosregs();
      loadRobotStrregs();
      loadRobotInfo();
      readRefFromRobot(undefined, { quiet: true });
      /* "Import programs" from a saved-robot row: connect (which switched
       * the library to this robot's) and pull everything in one gesture.
       * The Programs section is opened so the chips fill in visibly. */
      if (opts && opts.andImport) {
        var ls = b.files.filter(function (f) { return /\.LS$/i.test(f) && !isKnownNonProgram(f); });
        if (!ls.length) toast('No programs listed on ' + ip + '.');
        else if (confirmCrossSource(ls)) {
          if (!state.secOpen) state.secOpen = {};
          state.secOpen['robot-programs'] = true;
          importAllFromRobot(ls);
        }
      }
    }).catch(function (e) {
      if (state.robot !== robot) return;
      state.robot.error = e.message;
      rebuildDerived();          // its library falls back to the last-read names
      render();
    });
  }

  /* A robot read finished. The Robot tab rebuilds; anywhere else only the
   * data sidebar repaints — a full render() would rebuild an open editor. */
  function robotDataLoaded() {
    // the Registers & I/O tab shows this data itself: it has to repaint when a read lands
    if (state.tab === 'robot' || state.tab === 'data') render();
    else renderDataSide();
  }

  /* Read-only reports, using the same HTTP/FTP bridge path as registers.
   * Some controllers expose the version report only inside SUMMARY.DG. */
  function readRobotInfo(read) {
    function report(file) {
      return read(file).then(function (text) {
        var data = VA.parseVersion(P.unwrapMd(text));
        if (!data.robotNumber && !data.software && !data.version && !data.model && !data.fields.length && data.options === null) {
          throw new Error('No readable version information');
        }
        return { data: data, file: file, at: new Date() };
      });
    }
    return report('VERSION.DG').catch(function () { return report('SUMMARY.DG'); });
  }

  function loadRobotInfo() {
    var robot = state.robot;
    if (!robot.ip || robot.info === null) return;
    var credentials = ftpQS();
    robot.info = null;
    if (state.tab === 'robot') render();
    readRobotInfo(function (file) {
      return api('/api/robot/file?ip=' + encodeURIComponent(robot.ip) + '&name=' + file + credentials, ROBOT_READ)
        .then(function (b) { return b.content; });
    }).then(function (info) {
      if (state.robot !== robot) return;
      robot.info = info;
      if (state.tab === 'robot') render();
    }).catch(function (e) {
      if (state.robot !== robot) return;
      robot.info = { error: 'Could not read VERSION.DG or SUMMARY.DG: ' + e.message };
      if (state.tab === 'robot') render();
    });
  }

  /* A stored read that failed goes back to null (= "reading…") while the
   * re-read is out: the old error is not the state of this read. Good data
   * stays on screen until the new copy lands. */
  function rereading(v) { return v && v.error ? null : v; }

  function loadRobotRegisters() {
    var robot = state.robot, ip = robot.ip;
    robot.registers = rereading(robot.registers);
    api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=NUMREG.VA' + ftpQS(), ROBOT_READ).then(function (b) {
      robot.registers = VA.parseNumreg(b.content);
      keepRobotVals(robot, 'registers', Date.now());
      if (state.robot !== robot) return;   // connected to another since
      robot.loadedAt = new Date();
      rebuildDerived();
      robotDataLoaded();
    }).catch(function (e) {
      robot.registers = { error: e.message };
      if (state.robot !== robot) return;
      robotDataLoaded();
    });
  }

  function loadRobotPosregs() {
    var robot = state.robot, ip = robot.ip;
    robot.posregs = rereading(robot.posregs);
    api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=POSREG.VA' + ftpQS(), ROBOT_READ).then(function (b) {
      robot.posregs = VA.parsePosreg(b.content);
      keepRobotVals(robot, 'posregs', Date.now());
      if (state.robot !== robot) return;   // connected to another since
      rebuildDerived();
      robotDataLoaded();
    }).catch(function (e) {
      robot.posregs = { error: e.message };
      if (state.robot !== robot) return;
      robotDataLoaded();
    });
  }

  function loadRobotStrregs() {
    var robot = state.robot, ip = robot.ip;
    robot.strregs = rereading(robot.strregs);
    api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=STRREG.VA' + ftpQS(), ROBOT_READ).then(function (b) {
      robot.strregs = VA.parseStrreg(b.content);
      keepRobotVals(robot, 'strregs', Date.now());
      if (state.robot !== robot) return;   // connected to another since
      robotDataLoaded();
    }).catch(function (e) {
      robot.strregs = { error: e.message };
      if (state.robot !== robot) return;
      robotDataLoaded();
    });
  }

  /* ---- renaming things on the controller ----
   * A register's name IS its comment: R[1:Task ID] is R[1] plus the comment
   * held in the controller's own table, and every listing the robot writes is
   * generated from that table. So renaming is a comment write, which the
   * bridge makes through the controller's own comment tool.
   *
   * The robot's own page for this saves on blur, and so does this: `change`
   * fires when focus leaves a field whose value actually changed, which means
   * tabbing across a table sends nothing and an untouched field is never
   * rewritten. Enter commits, Escape puts the old name back.
   *
   * Only offered against a live robot through the bridge. A backup folder has
   * no controller to write to, so its tables stay plain text — as do the I/O
   * types the controller's comment tool does not cover (UI, UO, SI, SO, WI,
   * WO): the bridge would refuse them, so they are never offered. */
  var COMMENT_MAX = {
    R: 16, PR: 16, SR: 16,
    DI: 24, DO: 24, RI: 24, RO: 24, GI: 24, GO: 24, AI: 24, AO: 24, F: 24
  };

  function canRename(type) {
    return !!(state.server && robotLib() && COMMENT_MAX[type]);
  }

  /* A table cell holding a renameable comment. `apply` writes the new text
   * back into whichever loaded array the row came from, so the new name
   * survives the next render without re-reading the whole file. */
  function commentCell(type, index, current, apply) {
    var td = h('td', { class: 'cmt-cell' });
    var was = current || '';
    if (!canRename(type)) { td.textContent = was; return td; }
    var key = type + '[' + index + ']';
    var max = COMMENT_MAX[type];
    var inp = h('input', {
      type: 'text', class: 'cmt-edit', value: was, maxlength: String(max),
      placeholder: 'name…',
      title: 'Rename ' + key + ' on the controller — up to ' + max + ' characters'
    });
    var note = h('span', { class: 'cmt-note' });
    var busy = false;

    function settle(cls, msg) {
      inp.classList.remove('busy', 'ok', 'bad');
      if (cls) inp.classList.add(cls);
      note.textContent = msg || '';
      if (cls === 'ok') setTimeout(function () {
        inp.classList.remove('ok');
        note.textContent = '';
      }, 2500);
    }

    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      else if (e.key === 'Escape') { inp.value = was; inp.blur(); }
    });

    inp.addEventListener('change', function () {
      var text = inp.value.trim();
      if (busy || text === was) return;
      busy = true;
      inp.disabled = true;
      settle('busy', 'renaming…');
      var robot = state.robot;
      postJSON('/api/robot/comment', {
        ip: robot.ip, type: type, index: index, text: text,
        user: state.robot.ftpUser || undefined, pass: state.robot.ftpPass || undefined
      }).then(function (b) {
        if (!b.ok) throw new Error(b.error || 'the controller did not take the rename');
        was = b.comment;
        inp.value = was;
        apply(was);
        keepRobotVals(robot, valKind(type));
        rebuildDerived();          // labels feed the checks and the xref
        settle('ok', b.verified ? 'renamed' : 'sent');
        if (!b.verified && b.verifyError) {
          toast('Renamed ' + key + ' — but could not read it back to confirm: ' + b.verifyError);
        }
      }).catch(function (e) {
        inp.value = was;           // nothing changed on the robot, so show that
        settle('bad', 'failed');
        toast('Could not rename ' + key + ': ' + e.message);
      }).then(function () {
        busy = false;
        inp.disabled = false;
      });
    });

    td.appendChild(inp);
    td.appendChild(note);
    return td;
  }

  /* ---- setting an R[n] value on the controller ----
   * The second thing the bridge writes over HTTP, and the first that can
   * change what the robot DOES: a running program reads the new value on its
   * next line. So it is R[n] only, against a live robot only (never backup
   * data — that would be setting a value nobody has looked at), always
   * confirmed by name and old → new value, sent once, and proven by reading
   * NUMREG.VA back. */
  function canWriteRegs() {
    return !!(state.server && robotLib() && state.robot.registers && !state.robot.registers.error);
  }

  function robotRegister(index) {
    var regs = canWriteRegs() ? state.robot.registers : [];
    for (var i = 0; i < regs.length; i++) if (regs[i].index === index) return regs[i];
    return null;
  }

  /* Ask, write, read back. done(ok) runs once either way; on success the
   * loaded register row already holds what the controller stored. */
  function writeRegValue(index, text, done) {
    var r = robotRegister(index);
    var v = String(text).trim();
    var key = 'R[' + index + (r && r.comment ? ':' + r.comment : '') + ']';
    if (!/^-?\d+(\.\d+)?$/.test(v) || v.length > 16) {
      toast(key + ': a register value is a number like 12, -3 or 1.5');
      done(false);
      return;
    }
    var robotName = (state.knownRobots || []).filter(function (x) { return x.ip === state.robot.ip; }).map(function (x) { return x.name; })[0];
    if (!confirm('Set ' + key + ' on ' + (robotName ? robotName + ' (' + state.robot.ip + ')' : state.robot.ip) +
        '\n\n    ' + (r ? r.value : '?') + '  →  ' + v +
        '\n\nA running program reads the new value on its next line.')) {
      done(false);
      return;
    }
    var robot = state.robot;
    postJSON('/api/robot/regvalue', {
      ip: robot.ip, index: index, value: v,
      user: state.robot.ftpUser || undefined, pass: state.robot.ftpPass || undefined
    }).then(function (b) {
      // show what the controller holds; only an unconfirmed write shows what was sent
      if (r && typeof b.stored === 'number') r.value = b.stored;
      else if (r && b.ok) r.value = parseFloat(v);
      keepRobotVals(robot, 'registers');
      if (!b.ok) throw new Error(b.error || 'the controller did not take the value');
      if (!b.verified && b.verifyError) toast('Sent ' + key + ' = ' + v + ' — but could not read it back to confirm: ' + b.verifyError);
      else toast(key + ' = ' + b.stored, 2500);
      done(true);
    }).catch(function (e) {
      toast('Could not set ' + key + ': ' + e.message, 7000);
      done(false);
    });
  }

  /* The value as an input (Robot tab table). Commits on Enter or leaving a
   * changed field, like the comment cell beside it; Escape puts it back. */
  function regValueCell(r) {
    var td = h('td', { class: 'n' });
    if (!canWriteRegs()) { td.textContent = String(r.value); return td; }
    var inp = h('input', {
      type: 'text', class: 'cmt-edit val-edit', value: String(r.value), maxlength: '16',
      title: 'Set R[' + r.index + '] on the controller — asks first'
    });
    var busy = false;
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      else if (e.key === 'Escape') { inp.value = String(r.value); inp.blur(); }
    });
    inp.addEventListener('change', function () {
      if (busy || inp.value.trim() === String(r.value)) return;
      busy = true;
      inp.disabled = true;
      inp.classList.add('busy');
      writeRegValue(r.index, inp.value, function (ok) {
        busy = false;
        inp.disabled = false;
        inp.classList.remove('busy');
        inp.value = String(r.value);   // what the controller holds, either way
        if (ok) { inp.classList.add('ok'); setTimeout(function () { inp.classList.remove('ok'); }, 2500); }
        if (state.showData) renderDataSide();
      });
    });
    td.appendChild(inp);
    return td;
  }

  function loadRobotErrors() {
    var ip = state.robot.ip;
    state.robot.errors = null;
    render();
    api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=ERRALL.LS' + ftpQS()).then(function (b) {
      state.robot.errors = VA.parseErrall(b.content);
      if (state.tab === 'robot') render();
    }).catch(function (e) {
      state.robot.errors = { error: e.message };
      if (state.tab === 'robot') render();
    });
  }

  /* PRGSTATE.DG answers "why will the controller not let me overwrite this".
   * Read on demand rather than on connect: it is a large file, and it only
   * matters at the moment an edit is being refused. */
  function loadRobotPrgState() {
    var ip = state.robot.ip;
    state.robot.prgState = null;
    render();
    api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=PRGSTATE.DG' + ftpQS()).then(function (b) {
      state.robot.prgState = VA.parsePrgState(b.content);
      if (state.tab === 'robot') render();
    }).catch(function (e) {
      state.robot.prgState = { error: e.message };
      if (state.tab === 'robot') render();
    });
  }

  function loadRobotIO() {
    var robot = state.robot, ip = robot.ip;
    robot.rawIO = rereading(robot.rawIO);
    robot.ioLoading = true;   // the data sidebar asks once, not on every repaint
    // IOSTATE.DG carries live state + comments in ASCII (DIOCFGSV.IO is binary
    // on many controllers)
    api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=IOSTATE.DG' + ftpQS(), ROBOT_READ).then(function (b) {
      var points = VA.parseIOState(b.content);
      if (!points.length) throw new Error('IOSTATE.DG had no readable points');
      robot.ioState = points;
      robot.rawIO = null;
      keepRobotVals(robot, 'io', Date.now());
      robot.ioComments = points.filter(function (p) { return p.comment; });
      robot.ioLoading = false;
      if (state.robot !== robot) return;   // connected to another since
      rebuildDerived();
      robotDataLoaded();
    }).catch(function (e) {
      /* DIOCFGSV.IO stands in for a controller that has no IOSTATE.DG — not
       * for a bridge that never answered, which would only stall again. */
      if (e.message === ROBOT_READ_TIMEOUT_TEXT) {
        robot.rawIO = { error: e.message };
        robot.ioLoading = false;
        if (state.robot !== robot) return;
        robotDataLoaded();
        return;
      }
      api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=DIOCFGSV.IO' + ftpQS(), ROBOT_READ).then(function (b) {
        robot.ioState = null;
        robot.rawIO = VA.rawLines(b.content);
        robot.ioComments = VA.parseIOComments(b.content);
        robot.ioLoading = false;
        if (state.robot !== robot) return;   // connected to another since
        rebuildDerived();
        robotDataLoaded();
      }).catch(function (e) {
        robot.rawIO = { error: e.message };
        robot.ioLoading = false;
        if (state.robot !== robot) return;
        robotDataLoaded();
      });
    });
  }
  function onRobotList(name) {
    var up = String(name).toUpperCase() + '.';
    return (state.robot.files || []).some(function (f) {
      var F = f.toUpperCase();
      return F === up + 'LS' || F === up + 'TP';
    });
  }

  function sendToRobot(name, content, onDone, opts) {
    var ip = state.robot.ip;
    var baseline = opts && opts.baseline;
    var stale = staleRefusal('/api/robot/upload');
    if (stale) { state.upload = { ok: false, name: name + '.LS', error: stale }; onDone(state.upload); return; }
    fetch('/api/robot/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ip: ip,
        name: name + '.LS',
        content: content,
        baseline: baseline || undefined,
        user: state.robot.ftpUser || undefined,
        pass: state.robot.ftpPass || undefined
      })
    }).then(function (r) { return bridgeJSON(r); }).then(function (b) {
      b.sentContent = content; // for mapping controller file-line errors back to program lines
      if (b.changed) {
        // not a failure banner: the decision is the user's, made on the diff
        state.upload = null;
        showRobotChanged(name, b, baseline, content, onDone);
        onDone(b);
        return;
      }
      /* A good send is news for a moment, not a banner that outlives the next
       * edit: it goes out as a toast. A failure stays as the banner, because
       * its controller error log and "fix line" chips are what you work from. */
      if (b.ok) {
        state.upload = null;
        /* The file list is read on connect and on Check against robot. A
         * verified send is the controller confirming the program is there
         * now, so the list says so too — otherwise a program first sent this
         * session reads as library-only (no Delete on robot) until reconnect.
         * The same bookkeeping deleteOnRobot does in reverse. */
        if (state.robot.ip === ip && !onRobotList(name)) {
          state.robot.files = (state.robot.files || []).concat(name.toUpperCase() + '.LS').sort();
        }
        toast(name + '.LS sent to ' + state.robot.ip + ' and verified on the robot' +
          (b.snapshot ? ' — previous version saved in backups\\pre-upload' : '') + '.', 7000);
        // the controller regenerates register/IO comments during LS→TP→LS, so
        // pull its copy straight back — the old FileZilla re-open, automated
        importFromRobot(name + '.LS').then(function () {
          toast(name + '.LS sent and verified — library copy refreshed from the robot (comments regenerated).', 7000);
          render();
        }).catch(function () { /* library still holds what we sent */ });
      } else state.upload = b;
      onDone(b);
    }).catch(function (e) {
      state.upload = { ok: false, name: name + '.LS', error: e.message };
      onDone(state.upload);
    });
  }

  /* Delete a program off the connected robot. The bridge snapshots the .LS
   * and .TP to backups\pre-delete first and refuses if it cannot; the library
   * copy is left alone either way, so the program can be sent back. Typing
   * the name is the confirmation — a production robot is no place for a
   * misclick on OK. */
  function deleteOnRobot(name) {
    var ip = state.robot.ip;
    var typed = prompt('DELETE ' + name + ' from robot ' + ip + '?\n\n' +
      'The controller copy is removed (pendant SELECT > DELETE). It is snapshotted to backups\\pre-delete first, and the library copy stays.\n\n' +
      'Type ' + name + ' to confirm:', '');
    if (typed === null) return;
    if (typed.trim().toUpperCase() !== name.toUpperCase()) { toast('Name did not match — nothing deleted.'); return; }
    var stale = staleRefusal('/api/robot/delete');
    if (stale) { toast(stale, 9000); return; }
    fetch('/api/robot/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: ip, name: name, user: state.robot.ftpUser || undefined, pass: state.robot.ftpPass || undefined })
    }).then(function (r) { return bridgeJSON(r); }).then(function (b) {
      if (b.ok) {
        if (state.robot.ip === ip) {
          var up = name.toUpperCase();
          state.robot.files = (state.robot.files || []).filter(function (f) {
            return f.toUpperCase() !== up + '.LS' && f.toUpperCase() !== up + '.TP';
          });
          if (state.robotCheck && state.robotCheck.differs) delete state.robotCheck.differs[name];
        }
        toast(name + ' deleted from ' + ip + (b.verified ? ' (verified gone)' : ' — controller accepted it, but the read-back could not confirm') +
          '. Snapshot: ' + b.snapshot + '. Library copy kept — Send to robot puts it back.', 10000);
      } else {
        toast(name + ' NOT deleted: ' + (b.error || 'unknown error'), 10000);
      }
      render();
    }).catch(function (e) {
      toast(name + ' NOT deleted: ' + e.message, 10000);
    });
  }

  /* The result of the last send. The Robot tab shows it whatever is selected;
   * the Code and editor panes pass the program they are showing, so a note
   * about _PL_PAL_ZONE does not follow you to every other program. */
  function uploadBanner(forProg) {
    var u = state.upload;
    if (!u) return null;
    if (forProg && String(u.name).replace(/\.LS$/i, '').toUpperCase() !== String(forProg).toUpperCase()) return null;
    var el = h('div', { class: 'banner ' + (u.ok ? 'good' : 'bad') });
    if (u.ok) {
      el.appendChild(h('strong', { text: u.name + ' uploaded to ' + state.robot.ip + ' and verified on the robot. ' }));
      if (u.snapshot) el.appendChild(h('span', { text: 'The previous version was snapshotted to ' + u.snapshot + ' before the upload.' }));
    } else {
      el.appendChild(h('strong', { text: u.name + (u.unconfirmed ? ' — upload not confirmed. ' : ' — upload failed. ') }));
      el.appendChild(h('span', { text: (u.error || 'unknown error') + ' ' }));
      if (u.aborted) el.appendChild(h('span', { text: 'Nothing was sent — the robot still holds whatever it held before, and your source is safe in the library. Check the connection and send again.' }));
      else if (u.unconfirmed) el.appendChild(h('span', { text: 'Re-sending the previous version could undo an upload that in fact worked, so it was left alone' + (u.snapshot ? '; the version from before the send is saved at ' + u.snapshot + '.' : '.') }));
      else if (u.restored) el.appendChild(h('span', { text: 'The previous version was automatically restored on the robot from the pre-upload snapshot — nothing was lost. Fix the program here and send again.' }));
      else if (u.snapshot) el.appendChild(h('span', { text: 'Auto-restore did not succeed' + (u.restoreError ? ' (' + u.restoreError + ')' : '') + ' — the previous version is saved at ' + u.snapshot + '.' }));
      else {
        var lib = state.programs[String(u.name).replace(/\.LS$/i, '').toUpperCase()];
        var cameFromHere = lib && lib.origin && lib.origin.type === 'robot' && lib.origin.ip === state.robot.ip;
        el.appendChild(h('span', { text: 'The robot does not have this program, so there was nothing to snapshot or restore. ' +
          (cameFromHere ? 'It was read off this robot, so the controller has lost it since — a program whose translation fails is deleted, and a failed send is the usual way that happens. ' : '') +
          'Your source is safe in the library.' }));
      }

      // pull the controller's load errors and translate file lines → program lines
      if (u.errlog) {
        var loadErrs = VA.parseErrall(u.errlog).filter(function (e2) { return e2.code && /^(ASBN|MEMO|INTP)/.test(e2.code); }).slice(0, 6);
        if (loadErrs.length) {
          var box = h('div', { class: 'banner-errs' });
          box.appendChild(h('div', {}, [h('strong', { text: 'Controller error log:' })]));
          loadErrs.forEach(function (e2) {
            var row = h('div', { class: 'mono' });
            row.appendChild(document.createTextNode('• ' + e2.code + ' ' + e2.text));
            var lm = e2.text.match(/\bline\s+(\d+)/i);
            if (lm && u.sentContent) {
              var mapped = P.mapFileLine(u.sentContent, parseInt(lm[1], 10));
              if (mapped && mapped.progLine !== null) {
                row.appendChild(document.createTextNode(' — that is program line ' + mapped.progLine + ': "' + mapped.raw.replace(/^\d+\s*:\s*/, '').replace(/\s*;\s*$/, '') + '" '));
                row.appendChild(h('span', {
                  class: 'chip write', text: 'fix line ' + mapped.progLine,
                  title: 'Open the editor with this line selected',
                  onclick: function () { gotoEditorLine(u.name.replace(/\.LS$/i, ''), mapped.progLine); }
                }));
              } else if (mapped) {
                row.appendChild(document.createTextNode(' — file line ' + lm[1] + ' is in the header/positions section: "' + mapped.raw + '"'));
              }
            }
            box.appendChild(row);
          });
          el.appendChild(box);
        }
      }
    }
    el.appendChild(h('button', { class: 'btn subtle', text: 'Dismiss', onclick: function () { state.upload = null; render(); } }));
    return el;
  }

  /* Programs already in the library that came from somewhere OTHER than the
   * currently connected robot and would be overwritten by importing `names`. */
  function crossSourceCollisions(names) {
    return names.map(function (f) { return f.replace(/\.LS$/i, '').toUpperCase(); })
      .filter(function (n) {
        var p = state.programs[n];
        if (!p) return false;
        return !(p.origin.type === 'robot' && p.origin.ip === state.robot.ip);
      });
  }

  function confirmCrossSource(names) {
    var hits = crossSourceCollisions(names);
    if (!hits.length) return true;
    return confirm('The library already has ' + hits.length + ' program' + (hits.length > 1 ? 's' : '') + ' with the same name' + (hits.length > 1 ? 's' : '') + ' from a different source (another robot, a folder, or an upload):\n\n' +
      hits.slice(0, 12).join(', ') + (hits.length > 12 ? ' +' + (hits.length - 12) + ' more' : '') +
      '\n\nImporting from ' + state.robot.ip + ' will REPLACE those library copies. If you want to keep both robots’ versions, take a backup of each robot instead and use the Compare tab.\n\nReplace them?');
  }

  /* A bulk import used to be a bare forEach over every file, which was wrong
   * in three ways: render() ran only once the last file landed, so nothing
   * moved for the whole import and every chip turned green at the same
   * moment; all N files were requested at once, which on a 57-program
   * controller means 57 simultaneous requests at a web server that is not
   * really one; and rebuildDerived() + persist() ran per program, so the
   * whole library was re-analysed and rewritten to localStorage N times.
   *
   * Now: a small pool, a render after every file so the chips fill in as they
   * arrive, and the expensive rebuild exactly once at the end. */
  var IMPORT_CONCURRENCY = 4;

  function importAllFromRobot(names) {
    var queue = names.slice();
    readRefFromRobot(undefined, { quiet: true });   // the slots the programs run against, as of now
    state.robotImport = {
      total: names.length, done: 0, added: 0, skipped: 0, failed: 0,
      inFlight: {}, cancel: false
    };
    render();

    function next() {
      var imp = state.robotImport;
      if (!imp || imp.cancel || !queue.length) return Promise.resolve();
      var name = queue.shift();
      imp.inFlight[name.toUpperCase()] = true;
      return importFromRobot(name, true)
        .then(function (prog) { if (prog) imp.added++; else imp.skipped++; })
        .catch(function () { imp.failed++; })
        .then(function () {
          delete imp.inFlight[name.toUpperCase()];
          imp.done++;
          if (state.tab === 'robot') render();
          return next();
        });
    }

    var runners = [];
    var n = Math.min(IMPORT_CONCURRENCY, queue.length);
    for (var i = 0; i < n; i++) runners.push(next());

    return Promise.all(runners).then(function () {
      var imp = state.robotImport;
      state.robotImport = null;
      // the costly part, once, rather than once per program
      rebuildDerived();
      persist();
      if (!state.selected) state.selected = Object.keys(state.programs).sort()[0] || null;
      if (imp) {
        toast(imp.cancel
          ? 'Import stopped — ' + imp.added + ' of ' + imp.total + ' imported.'
          : 'Imported ' + imp.added + ' program' + (imp.added === 1 ? '' : 's') +
            (imp.skipped ? ' (skipped ' + imp.skipped + ' non-program file' + (imp.skipped === 1 ? '' : 's') + ')' : '') +
            (imp.failed ? ' — ' + imp.failed + ' failed' : '') + '.');
      }
      render();
    });
  }

  function importFromRobot(name, deferRebuild) {
    var ip = state.robot.ip;
    var gen = libGen;
    return api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=' + encodeURIComponent(name) + ftpQS())
      .then(function (b) {
        if (gen !== libGen) return null;   // library switched while this was in flight
        if (!isProgramSource(b.content)) {
          // remember it so the program list stops offering this one
          state.robot.notPrograms[String(name).toUpperCase()] = true;
          // during a bulk import these are counted and summarised at the end
          if (!deferRebuild) toast(b.name + ' is a controller log export, not a TP program — skipped.');
          return null;
        }
        var prog = addProgram(b.content, b.name, { type: 'robot', ip: ip, name: b.name });
        // the library copy IS the robot copy now, so any earlier
        // "differs from robot" verdict for it is settled
        if (prog && state.robotCheck && state.robotCheck.ip === ip) {
          delete state.robotCheck.differs[prog];
          if (state.robotCheck.sources) state.robotCheck.sources[prog] = state.programs[prog].source;
        }
        /* A bulk import defers both: re-analysing the whole library and
         * rewriting localStorage per program is the bulk of the wall clock. */
        if (!deferRebuild) { rebuildDerived(); persist(); }
        return prog;
      });
  }

  /* ---- "did anything change on the robot?" ----
   * Strictly on demand — press the button, the bridge reads each program
   * that exists both in the library and on the controller, and the verdicts
   * land as ≠ badges in the sidebar and the Robot tab. No background
   * polling: a browser tab re-reading every program on a timer is noise on
   * the robot network, and a verdict is only trustworthy with a time on it
   * anyway. */
  function checkRobotChanges() {
    var ip = state.robot.ip;
    if (!ip || (state.robotCheck && state.robotCheck.running)) return;
    var gen = libGen;
    var rc = state.robotCheck = {
      running: true, cancel: false, ip: ip, at: null,
      total: 0, done: 0, same: 0,
      differs: {},        // NAME -> {name, adds, dels} vs the robot copy
      headerOnly: [],     // only /ATTR noise (dates, sizes) moved
      notOnRobot: [],
      failed: [],
      sources: {}         // NAME -> robot copy, ready to open in Compare
    };
    render();
    /* The file list is re-read first: a program deleted or added on the
     * controller since connecting is exactly the kind of change this
     * button exists to notice. */
    api('/api/robot/list?ip=' + encodeURIComponent(ip) + ftpQS()).then(function (lb) {
      if (state.robotCheck !== rc || gen !== libGen) return;
      state.robot.files = lb.files;
      startRobotCheck(rc, gen, ip);
    }).catch(function (e) {
      if (state.robotCheck !== rc) return;
      rc.running = false;
      rc.error = 'Could not read the robot’s file list: ' + e.message;
      rc.at = new Date();
      render();
    });
  }

  function startRobotCheck(rc, gen, ip) {
    var onRobot = {};
    state.robot.files.forEach(function (f) {
      if (/\.LS$/i.test(f) && !isKnownNonProgram(f)) onRobot[f.replace(/\.LS$/i, '').toUpperCase()] = f;
    });
    var libNames = Object.keys(state.programs);
    var targets = libNames.filter(function (n) { return onRobot[n.toUpperCase()]; });
    rc.total = targets.length;
    rc.notOnRobot = libNames.filter(function (n) { return !onRobot[n.toUpperCase()]; });
    render();
    var chain = Promise.resolve();
    targets.forEach(function (n) {
      chain = chain.then(function () {
        if (rc.cancel || state.robotCheck !== rc || gen !== libGen) return;
        return api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=' + encodeURIComponent(onRobot[n.toUpperCase()]) + ftpQS())
          .then(function (b) {
            if (gen !== libGen || !state.programs[n]) return;
            rc.sources[n] = b.content;
            var robotSide = {}; robotSide[n] = b.content;
            var librarySide = {}; librarySide[n] = state.programs[n].source;
            var res = D.comparePrograms(robotSide, librarySide, diffOpts());
            if (res.changed.length) rc.differs[n] = res.changed[0];
            else if (res.headerOnly.length) rc.headerOnly.push(n);
            else rc.same++;
          })
          .catch(function () { rc.failed.push(n); })
          .then(function () {
            rc.done++;
            if (state.tab === 'robot' || rc.done >= rc.total) render();
          });
      });
    });
    chain.then(function () {
      if (state.robotCheck !== rc) return;
      rc.running = false;
      rc.at = new Date();
      render();
    });
  }

  /* The controller data files a backup carries next to its programs. Their
   * presence is what makes a folder a backup rather than a pile of .LS. */
  function backupDataFile(name) { return /^(numreg\.va|posreg\.va|iostate\.dg|diocfgsv\.io|version\.dg|summary\.dg)$/i.test(name); }
  function looksLikeBackup(names) { return names.some(backupDataFile); }

  function readBackupInfo(files, read) {
    if (!files.some(function (f) { return /^(version|summary)\.dg$/i.test(f.name); })) return Promise.resolve(null);
    return readRobotInfo(function (name) {
      var file = files.find(function (f) { return f.name.toUpperCase() === name; });
      return file ? read(file) : Promise.reject(new Error(name + ' is not in this backup'));
    }).catch(function (e) { return { error: e.message }; });
  }

  /* Register/I/O names out of one backup folder, tagged with the library
   * they belong to. Resolves to null when the folder carries none. */
  function readExternFiles(files, dirPath, lib, read) {
    read = read || function (file) {
      return api('/api/dir/file?path=' + encodeURIComponent(file.path)).then(function (f) { return f.content; });
    };
    var numreg = files.find(function (f) { return /^numreg\.va$/i.test(f.name); });
    var iocfg = files.find(function (f) { return /^diocfgsv\.io$/i.test(f.name); });
    var iostate = files.find(function (f) { return /^iostate\.dg$/i.test(f.name); });
    var strreg = files.find(function (f) { return /^strreg\.va$/i.test(f.name); });
    var posregVa = files.find(function (f) { return /^posreg\.va$/i.test(f.name); });
    var extern = { lib: lib, source: 'backup ' + dirPath, registers: null, io: null, posregs: null, strregs: null };
    var loads = [];
    // the robot's model, frames and start pose, for the simulation
    if (SK) loads.push(SK.readBundle(files, read, 'backup ' + dirPath).then(function (b) { extern.sim = b; }).catch(function () {}));
    loads.push(readBackupInfo(files, read).then(function (info) { extern.info = info; }));
    if (numreg) loads.push(read(numreg).then(function (text) {
      extern.registers = VA.parseNumreg(text);
    }).catch(function () {}));
    if (posregVa) loads.push(read(posregVa).then(function (text) {
      extern.posregs = VA.parsePosreg(text);
    }).catch(function () {}));
    if (strreg) loads.push(read(strreg).then(function (text) {
      extern.strregs = VA.parseStrreg(text);
    }).catch(function () {}));
    if (iostate) loads.push(read(iostate).then(function (text) {
      extern.io = VA.parseIOState(text).filter(function (p) { return p.comment; });
    }).catch(function () {}));
    else if (iocfg) loads.push(read(iocfg).then(function (text) {
      extern.io = VA.parseIOComments(text);
    }).catch(function () {}));
    return Promise.all(loads).then(function () {
      if (isBackupLib(lib) && state.library === lib) keepBackupVals(extern);   // not one renamed or forgotten meanwhile
      return (extern.registers || extern.io || extern.posregs || extern.info || extern.sim) ? extern : null;
    });
  }

  /* Kept with the library, for when the folder cannot be read again: moved,
   * off the network, or picked in the browser (which gives no path). A file
   * that did not read this time leaves the copy from last time. */
  function keepBackupVals(extern) {
    var got = {};
    ['registers', 'posregs', 'strregs', 'io'].forEach(function (k) {
      if (extern[k]) got[k] = { at: Date.now(), from: extern.source, rows: extern[k] };
    });
    if (Object.keys(got).length) saveVals(extern.lib, got);
  }

  function readExtern(dirPath, lib) {
    return api('/api/dir/list?path=' + encodeURIComponent(dirPath)).then(function (b) {
      return readExternFiles(b.files, b.path, lib);
    }).catch(function () { return null; });
  }

  /* The name a backup folder gives its library. Device directories name
   * every backup alike, so "…\CELL4_0412\MD" is CELL4_0412. */
  function backupNameFromPath(p) {
    var parts = String(p).split(/[\\/]+/).filter(Boolean);
    var i = parts.length - 1;
    while (i > 0 && DEVICE_DIR_RE.test(parts[i])) i--;
    return parts[i] || 'Backup';
  }

  /* A backup folder gets a library of its own, named after the folder, so a
   * robot you only have a backup of is no worse off than one you can reach:
   * its programs, tabs, and register names stay its own instead of piling
   * into Local files with every other backup. Re-opening the same folder
   * lands back in the same library rather than making a second one. */
  function backupLibFor(dirPath) {
    var dirs = libDirs();
    var hit = Object.keys(dirs).filter(function (id) {
      return isBackupLib(id) && String(dirs[id]).toLowerCase() === String(dirPath).toLowerCase();
    })[0];
    if (hit) return hit;
    var id = newBackupLibId(backupNameFromPath(dirPath));
    setLibDir(id, dirPath);
    return id;
  }

  /* Same backup, picked in the browser instead of through the bridge: all we
   * have is the folder's own name, so an existing library of that name is
   * the one meant. */
  function backupLibByName(name) {
    var id = BACKUP_PREFIX + String(name || '').replace(/[\\/]+/g, ' ').trim();
    return listLibraries().indexOf(id) !== -1 ? id : newBackupLibId(name);
  }

  function openDirectory(dirPath) {
    state.dirStatus = 'Reading ' + dirPath + '…';
    renderConnect();
    api('/api/dir/list?path=' + encodeURIComponent(dirPath)).then(function (b) {
      var names = b.files.map(function (f) { return f.name; });
      if (looksLikeBackup(names)) {
        var lib = backupLibFor(b.path);
        /* keepExtern: this folder's own data is read below — no point
         * re-listing the folder we are already standing in. */
        if (!setLibrary(lib, { keepExtern: true })) { state.dirStatus = null; renderConnect(); return; }
      }
      var intoLib = state.library;
      readExternFiles(b.files, b.path, intoLib).then(function (ex) {
        if (!ex || state.library !== intoLib) return;
        state.dirExtern = ex;
        adoptSim(intoLib, ex.sim);
        rebuildDerived();
        render();
      });

      var lsFiles = b.files.filter(function (f) { return /\.ls$/i.test(f.name); });
      if (!lsFiles.length) {
        state.dirStatus = 'No .LS files found in ' + b.path;
        renderConnect();
        return;
      }
      var pending = lsFiles.length;
      var imported = 0, skipped = 0;
      var gen = libGen;
      lsFiles.forEach(function (f) {
        api('/api/dir/file?path=' + encodeURIComponent(f.path)).then(function (file) {
          if (gen !== libGen) { skipped++; return; }   // library switched mid-load
          if (isProgramSource(file.content)) {
            addProgram(file.content, file.name, { type: 'dir', path: file.path });
            imported++;
          } else skipped++;
        }).catch(function () { /* unreadable file — skip */ }).then(function () {
          if (--pending === 0) {
            state.dirStatus = 'Loaded ' + imported + ' program' + (imported === 1 ? '' : 's') +
              (skipped ? ' (+' + skipped + ' log files skipped)' : '') + ' from ' + b.path +
              (isBackupLib(intoLib) ? ' into the ' + libLabel(intoLib) + ' library' : '');
            state.selected = state.selected || Object.keys(state.programs)[0];
            rebuildDerived();
            persist();
            render();
          }
        });
      });
    }).catch(function (e) {
      state.dirStatus = e.message;
      renderConnect();
    });
  }

  /* ================= helpers ================= */

  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'text') el.textContent = attrs[k];
      else if (k === 'html') el.innerHTML = attrs[k];
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), attrs[k]);
      else el.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) el.appendChild(c); });
    return el;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function current() { return state.selected ? state.programs[state.selected] : null; }

  function gotoLine(prog, lineNum) {
    state.selected = prog;
    state.tab = 'code';
    state.editing = false;
    render();
    requestAnimationFrame(function () {
      var el = document.querySelector('[data-line="' + lineNum + '"]');
      if (el) {
        el.scrollIntoView({ block: 'center' });
        el.classList.add('flash');
        setTimeout(function () { el.classList.remove('flash'); }, 1600);
      }
    });
  }

  /* Collapsible section header (h3). Collapse state is per-session. */
  function secHead(title, key, defaultOpen) {
    if (!state.secOpen) state.secOpen = {};
    var open = (key in state.secOpen) ? state.secOpen[key] : (defaultOpen !== false);
    var el = h('h3', { class: 'sec-toggle' }, [
      h('span', { class: 'xi-caret', text: open ? '▾' : '▸' }),
      document.createTextNode(' ' + title)
    ]);
    el.addEventListener('click', function () {
      state.secOpen[key] = !open;
      render();
    });
    return { el: el, open: open };
  }

  /* Open the EDITOR on a program with a specific TP line selected and
   * scrolled into view — used by the failed-upload banner, where the next
   * action is always "fix that line". Keeps an already-open editor (and any
   * unsaved changes) intact and just moves the selection. */
  function gotoEditorLine(progName, progLine) {
    state.selected = progName;
    state.tab = 'code';
    var needRender = !(state.editing && document.querySelector('textarea.editor'));
    if (needRender) {
      beginEdit(progName);
      render();
    }
    requestAnimationFrame(function () {
      var ta = document.querySelector('textarea.editor');
      if (!ta) return;
      var lines = ta.value.split('\n');
      var re = new RegExp('^\\s*' + progLine + '\\s*:');
      var offset = 0, target = -1;
      for (var i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) { target = i; break; }
        offset += lines[i].length + 1;
      }
      if (target === -1) return;
      ta.focus();
      ta.setSelectionRange(offset, offset + lines[target].length);
      var lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
      ta.scrollTop = Math.max(0, target * lh - ta.clientHeight / 3);
    });
  }

  function chip(ref, cls) {
    return h('span', {
      class: 'chip ' + cls,
      text: ref.prog + ':' + ref.line,
      title: (cls === 'write' ? 'written' : 'read') + ' at ' + ref.prog + ' line ' + ref.line,
      onclick: function () { gotoLine(ref.prog, ref.line); }
    });
  }

  /* ================= syntax highlighting ================= */

  /* A comment line is shown as the listing has it: "! remark" stays a remark
   * and "//PAUSE" stays a disabled instruction — on a FANUC those are two
   * different things, and the controller keeps the marker you wrote. */
  function highlight(line) {
    if (line.comment !== null) {
      return '<span class="tok-cmt">' + esc(line.text) + '</span>';
    }
    return tokenize(esc(line.text), true);
  }

  /* Colour the instruction text of one already-HTML-escaped TP line.
   * live=true additionally swaps register/PR/IO comments for the
   * controller's CURRENT names (from NUMREG.VA etc.) — display only, and
   * never for the editor overlay, which must align with the raw text. */
  function tokenize(s, live) {
    var ln = live ? state.liveNames : null;
    // the value behind R[n] / PR[n], as a title: in the overlay too, since an
    // attribute moves no glyph (the editor surfaces it through the textarea)
    var hv = state.itemHover;

    function titleAttr(text) {
      return text ? ' title="' + esc(text).replace(/"/g, '&quot;') + '"' : '';
    }
    function liveSpan(cls, shown, title) {
      // a parked span is out of every later pass's reach, so the title may
      // hold ON, OFF or any keyword without being painted
      return '<span class="' + cls + ' tok-livename"' + titleAttr(title || 'Name from controller data') + '>' + shown + '</span>';
    }

    /* Every pass below rescans the WHOLE string, so a token that is already
     * painted has to be put out of the next pass's reach — otherwise the
     * TEXT people write inside brackets is read as code: R[34:Spray Offset-X]
     * had Offset coloured as the motion option, MESSAGE[WAIT FOR PART] had
     * WAIT coloured as the instruction, and a label or program name does the
     * same. Park each finished token and put the lot back at the end. The
     * placeholder is NUL-delimited digits — no pattern here can match one,
     * and it never reaches the DOM. (This is the general form of the JMP
     * rule noted below, which solved the same problem by hand.) */
    var parked = [];
    function park(html) { return '\u0000' + (parked.push(html) - 1) + '\u0000'; }

    /* The one thing inside an I/O bracket that ISN'T a name: the pendant
     * injects the live state into the same field (DI[1:ON :Auto Mode]), so
     * that ON is state worth seeing, not the operator's text. Painted here,
     * deliberately, instead of being left to the ON/OFF pass below. */
    function ioState(tok) {
      return tok.replace(/^([A-Z]+\[\s*\d+\s*:)(ON|OFF)\b/, function (_, head, st) {
        return head + '<span class="tok-' + st.toLowerCase() + '">' + st + '</span>';
      });
    }

    s = s.replace(/(MESSAGE\[)([^\]]*)(\])/g, function (_, open, body, close) {
      return park('<span class="tok-kw">' + open + '</span><span class="tok-str">' + body + '</span><span class="tok-kw">' + close + '</span>');
    });
    // JMP LBL[n] is ONE command — jump and target wear the label gold
    // together, tying every jump to its LBL[n] definition by color
    s = s.replace(/\b(?:JMP\s+)?LBL\[[^\]]*\]/g, function (m0) { return park('<span class="tok-lbl">' + m0 + '</span>'); });
    s = s.replace(/\b(CALL|RUN)\s+([A-Z_][A-Z0-9_]*)/g, function (_, kw, name) {
      return park('<span class="tok-kw">' + kw + '</span> <span class="tok-call" data-call="' + name + '" title="Ctrl+click to open ' + name + '">' + name + '</span>');
    });
    s = s.replace(/\b(PR|AR|SR|GP\d+)\[[^\]]*\]/g, function (m0, kind) {
      if (kind === 'PR' && (ln || hv)) {
        // PR[26,3] is an element of PR[26]: same name, same value shown
        var pm = m0.match(/^PR\[\s*(\d+)((?:\s*,\s*\d+)?)\s*(?::([^\]]*))?\]$/);
        var ptip = pm && hv ? hv.pr[pm[1]] : null;
        if (pm && ln && ln.pr[pm[1]] !== undefined) {
          return park(liveSpan('tok-reg', 'PR[' + pm[1] + pm[2] + ':' + esc(ln.pr[pm[1]]) + ']', ptip));
        }
        if (ptip) return park('<span class="tok-reg"' + titleAttr(ptip) + '>' + m0 + '</span>');
      }
      return park('<span class="tok-reg">' + m0 + '</span>');
    });
    s = s.replace(/(^|[^A-Z>])(R\[[^\]]*\])/g, function (_, pre, r) {
      if (ln || hv) {
        var rm = r.match(/^R\[\s*(\d+)\s*(?::([^\]]*))?\]$/);
        var rtip = rm && hv ? hv.r[rm[1]] : null;
        if (rm && ln && ln.r[rm[1]] !== undefined) {
          return pre + park(liveSpan('tok-reg', 'R[' + rm[1] + ':' + esc(ln.r[rm[1]]) + ']', rtip));
        }
        if (rtip) return pre + park('<span class="tok-reg"' + titleAttr(rtip) + '>' + r + '</span>');
      }
      return pre + park('<span class="tok-reg">' + r + '</span>');
    });
    s = s.replace(/\b(DI|DO|RI|RO|GI|GO|UI|UO|SI|SO|AI|AO|WI|WO|F|M|TIMER)\[[^\]]*\]/g, function (m0, type) {
      if (ln && type !== 'TIMER') {
        var im = m0.match(/^[A-Z]+\[\s*(\d+)\s*(?::([^\]]*))?\]$/);
        if (im && ln.io[type + '[' + im[1] + ']'] !== undefined) {
          return park(liveSpan('tok-io', type + '[' + im[1] + ':' + esc(ln.io[type + '[' + im[1] + ']']) + ']', im[2]));
        }
      }
      return park('<span class="tok-io">' + ioState(m0) + '</span>');
    });
    s = s.replace(/\bP\[[^\]]*\]/g, function (m0) { return park('<span class="tok-num">' + m0 + '</span>'); });
    s = s.replace(/\bON\b/g, '<span class="tok-on">ON</span>');
    s = s.replace(/\bOFF\b/g, '<span class="tok-off">OFF</span>');
    // JMP is deliberately absent: it is painted with its LBL[n] above, and
    // this pass rescans the whole string — a JMP here would nest a span
    // inside the label token and break the one-color rendering
    s = s.replace(/\b(IF|THEN|ELSE|ENDIF|SELECT|FOR|ENDFOR|TO|WAIT|TIMEOUT|SKIP|CONDITION|PULSE|END|ABORT|PAUSE|UALM|OVERRIDE|PAYLOAD|UFRAME_NUM|UTOOL_NUM|MOD|DIV|AND|OR|NOT|START|STOP|RESET|Offset|Tool_Offset)\b/g,
      '<span class="tok-kw">$1</span>');
    s = s.replace(/\b(FINE|CNT\d+|ACC\d+|max_speed|BREAK|RTCP|Wjnt|PTH)\b/g, '<span class="tok-num">$1</span>');
    /* A parked token can hold another one: in DO[R[99]] the R pass parks
     * R[99] first, and the I/O pass then parks DO[<placeholder>] around it.
     * One put-back pass left the inner placeholder in the page, which showed
     * as DO[0] — so keep going until none is left. Each placeholder points
     * only at tokens parked before it, so this always ends. */
    while (s.indexOf('\u0000') !== -1) {
      s = s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return parked[+i]; });
    }
    return s;
  }

  /* Highlight raw .LS text for the editor overlay. Unlike highlight(), which
   * works on parsed lines, this sees the file as typed — section markers,
   * TP line numbers, /ATTR entries and all — so the <pre> underneath the
   * textarea lines up character for character with what is being edited. */
  function highlightSource(src) {
    return String(src).split('\n').map(highlightSourceLine).join('\n');
  }

  function highlightSourceLine(raw) {
    if (!raw) return '';
    if (/^\s*\//.test(raw)) return '<span class="tok-kw">' + esc(raw) + '</span>'; // /PROG, /MN, /POS, /END
    var m = raw.match(/^(\s*\d+:)([\s\S]*)$/);
    if (!m) return tokenize(esc(raw));
    var num = '<span class="tok-ln">' + esc(m[1]) + '</span>';
    var cm = m[2].match(/^(\s*)((?:!|\/\/).*)$/);   // ! remark, or a //disabled instruction
    if (cm) return num + esc(cm[1]) + '<span class="tok-cmt">' + esc(cm[2]) + '</span>';
    return num + tokenize(esc(m[2]));
  }

  /* ================= occurrence highlighting =================
   * Notepad++-style: select text in the code view and every other instance
   * lights up. Selecting inside a register/PR/IO token highlights every
   * reference to that ITEM (labeled or not) — e.g. select PR[6] and
   * PR[6:pallet base] lights up too. */

  var occLast = null;

  function clearOccurrences() {
    occLast = null;
    if (window.CSS && CSS.highlights) CSS.highlights.delete('tp-occ');
  }

  function updateOccurrences() {
    if (!(window.Highlight && window.CSS && CSS.highlights)) return; // older browser — feature off
    var sel = window.getSelection();
    var text = sel ? String(sel).trim() : '';
    var itemRe = null;
    if (text && text.length >= 2 && text.length <= 60 && text.indexOf('\n') === -1) {
      var node = sel.anchorNode;
      var el = node && (node.nodeType === 3 ? node.parentElement : node);
      var tokEl = el && el.closest ? el.closest('.tok-reg, .tok-io, .tok-lbl') : null;
      /* Inside the editor the anchor is the <textarea>, never a token span,
       * so there is nothing to close() on. Read the item off the selected
       * text instead, which gives edit mode the same item-aware matching the
       * viewer has: select R[1] and R[1:part count] lights up too. */
      var ITEM_HEAD = /^(R|PR|AR|SR|DI|DO|RI|RO|GI|GO|UI|UO|SI|SO|AI|AO|F|M|TIMER|LBL)\[\s*(\d+)/;
      var m = (tokEl ? tokEl.textContent : text).match(ITEM_HEAD);
      // component references (PR[20,1]) count as uses; indices may be padded (LBL[ 610])
      if (m) itemRe = new RegExp('\\b' + m[1] + '\\[\\s*' + m[2] + '(?:\\s*,\\s*\\d+)?\\s*(?::[^\\]]*)?\\]', 'g');
    } else {
      text = '';
    }
    var key = itemRe ? 'item:' + itemRe.source : (text ? 'text:' + text : null);
    // the editor's overlay is rebuilt as you type, so its ranges go stale
    if (key === occLast && !document.querySelector('.pane.editing')) return;
    occLast = key;
    CSS.highlights.delete('tp-occ');
    if (!key) return;

    var ranges = [];
    document.querySelectorAll('#pane .codebox .src, #pane .editor-hl').forEach(function (srcEl) {
      var walker = document.createTreeWalker(srcEl, NodeFilter.SHOW_TEXT);
      var tn;
      while ((tn = walker.nextNode()) && ranges.length < 2000) {
        var t = tn.nodeValue;
        if (itemRe) {
          itemRe.lastIndex = 0;
          var mm;
          while ((mm = itemRe.exec(t)) !== null) {
            var r = new Range();
            r.setStart(tn, mm.index);
            r.setEnd(tn, mm.index + mm[0].length);
            ranges.push(r);
          }
        } else {
          var from = 0, idx;
          while ((idx = t.indexOf(text, from)) !== -1) {
            var r2 = new Range();
            r2.setStart(tn, idx);
            r2.setEnd(tn, idx + text.length);
            ranges.push(r2);
            from = idx + text.length;
          }
        }
      }
    });
    if (ranges.length) {
      var hl = new Highlight();
      ranges.forEach(function (r) { hl.add(r); });
      CSS.highlights.set('tp-occ', hl);
    }
  }

  var occTimer = null;
  document.addEventListener('selectionchange', function () {
    clearTimeout(occTimer);
    occTimer = setTimeout(updateOccurrences, 120);
  });

  /* ================= browser-history navigation =================
   * Every view change (tab / program / split) becomes a history entry,
   * so the mouse back/forward buttons walk the view trail —
   * Flow → click a block → Code → back button → Flow again. */

  var nav = { restoring: false, last: null };

  function navSnapshot() {
    return { tab: state.tab, selected: state.selected, split: state.active.right, active: state.active.left };
  }

  function sameNav(a, b) {
    return a && b && a.tab === b.tab && a.selected === b.selected && a.split === b.split && a.active === b.active;
  }

  function recordNav() {
    var snap = navSnapshot();
    if (nav.restoring || sameNav(snap, nav.last)) { nav.last = snap; return; }
    try {
      if (nav.last === null) history.replaceState(snap, '');
      else history.pushState(snap, '');
    } catch (e) { /* history unavailable (some sandboxes) — nav buttons just won't work */ }
    nav.last = snap;
  }

  function onPopState(e) {
    var s = e.state;
    if (!s || !s.tab) return;
    if (state.editing || anyEditSide()) {
      if (editorDirty() && !confirm('Leave the editor? Unsaved changes will be lost.')) {
        try { history.pushState(navSnapshot(), ''); } catch (err) { /* ignore */ }
        return;
      }
      state.editing = false;
      state.editSides = { left: false, right: false };
      state.editDrafts = {};
    }
    state.tab = s.tab;
    if (s.selected && state.programs[s.selected]) state.selected = s.selected;
    if (s.split && docValid(s.split) && paneOf(s.split) === 'right') state.active.right = s.split;
    if (docValid(s.active) && paneOf(s.active) !== 'right') {
      openDoc(s.active, true, 'left');
      if (docIsProg(s.active)) docSelSync = state.selected = docProg(s.active);
    }
    nav.restoring = true;
    render();
    nav.restoring = false;
  }

  /* ================= renderers ================= */

  function render() {
    recordNav();
    clearOccurrences(); // the DOM is rebuilt — stale highlight ranges go with it
    if (state.tab !== 'flow') { cfg = null; cfgHideTip(); }
    applyFlowNav();
    renderSidebar();
    renderConnect();
    renderTabs();
    renderPane();
    renderDataSide();
    saveViewState();   // a refresh reopens exactly this view
    updateSimbotButton();
    simbotSchedule();  // a save, import, delete or library switch reaches an open SimBot
  }

  /* Library filter: whitespace-separated words are ANDed, each matched as a
   * substring of "NAME comment", in any order — so "set task" finds both
   * _SET_TASK and _TASK_SETUP, and "pick pallet" finds PICK whether "pallet"
   * is in the name or only in its comment. */
  function libMatch(name, terms) {
    var p = state.programs[name];
    var hay = (name + ' ' + (p.parsed.attrs.COMMENT || '') + ' ' + (p.origin.dir || '')).toLowerCase();
    return terms.every(function (t) { return hay.indexOf(t) !== -1; });
  }

  /* Off-canvas program library (narrow screens only — the class is inert at
   * desktop widths, where the sidebar is always in the grid). */
  function setNav(open) {
    var app = document.querySelector('.app');
    if (!app) return;
    app.classList.toggle('nav-open', open);
    var btn = document.getElementById('btn-nav');
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function navOpen() {
    var app = document.querySelector('.app');
    return !!app && app.classList.contains('nav-open');
  }

  /* Which robot's library is showing. Hidden until a second library exists,
   * so a single-robot (or robot-less) setup never sees it. Picking one only
   * swaps the program set — it does not connect to the robot, so a robot's
   * programs stay browsable from the couch. Connecting is what switches it
   * automatically. */
  function paintLibraryPicker() {
    var row = document.getElementById('lib-ws-row');
    var sel = document.getElementById('lib-ws');
    if (!row || !sel) return;
    var ids = listLibraries();
    row.hidden = ids.length < 2;
    /* Rename and forget are for backup libraries only: a robot's library is
     * named by the robot (Robot tab), and Local files is not a thing you can
     * be rid of. */
    var backup = isBackupLib(state.library);
    var ren = document.getElementById('btn-lib-rename');
    var forget = document.getElementById('btn-lib-forget');
    if (ren) ren.hidden = !backup;
    if (forget) forget.hidden = !backup;
    /* The options are rebuilt even while the row is hidden: a forgotten
     * library must not sit in the list waiting to be picked the moment a
     * second one turns up. */
    var key = ids.map(libLabel).join(',') + '#' + state.library;
    if (sel.getAttribute('data-key') !== key) {
      sel.innerHTML = '';
      ids.forEach(function (id) {
        sel.appendChild(h('option', { value: id, text: libLabel(id) }));
      });
      sel.setAttribute('data-key', key);
    }
    sel.value = state.library;
  }

  /* ---- the library as a folder ----
   * The libraries are kept in the browser (IndexedDB): there is no folder of
   * them to browse to. "Open folder" has the bridge write the one showing as
   * NAME.LS files and open that folder in Explorer, so a file can be attached
   * or copied. Saved copies only (a draft still in the editor is not in it),
   * every program, hidden ones included. Only the page on the bridge's own PC
   * has the button: release.me is what the bridge tells that page alone. */
  var libFolder = { busy: false, dirs: {} };   // dirs: library id -> where it was last written

  function libFolderName(id) {
    if (id === LOCAL_LIB) return 'Local files';
    if (isBackupLib(id)) return backupLibName(id);
    var r = state.knownRobots.filter(function (x) { return x.ip === id; })[0];
    return r && r.name ? r.name + ' (' + id + ')' : id;
  }

  function paintLibFolder() {
    var btn = document.getElementById('btn-lib-folder');
    if (!btn) return;
    btn.hidden = !(state.server && release.me);
    btn.disabled = libFolder.busy || !Object.keys(state.programs).length;
    btn.textContent = libFolder.busy ? 'Writing…' : 'Open folder';
    btn.title = 'Libraries are kept in the browser, not in a folder. This writes the ' + libLabel(state.library) +
      ' library as .LS files' + (libFolder.dirs[state.library] ? ' to ' + libFolder.dirs[state.library] : '') +
      ' and opens that folder in Explorer — to attach or copy a file. Saved copies only.';
  }

  function openLibraryFolder() {
    var names = Object.keys(state.programs).sort();
    if (libFolder.busy || !names.length) return;
    /* batches the bridge's body limit (5 MB) takes with room for JSON escaping */
    var batches = [[]], size = 0;
    names.forEach(function (n) {
      var src = state.programs[n].source;
      if (size && size + src.length > 1500000) { batches.push([]); size = 0; }
      batches[batches.length - 1].push({ name: n, content: src });
      size += src.length;
    });
    var lib = state.library, label = libFolderName(lib), drafts = unsavedEdits(), written = 0, skipped = [];
    libFolder.busy = true;
    paintLibFolder();
    var step = Promise.resolve(null);
    batches.forEach(function (files, i) {
      step = step.then(function () {
        var last = i === batches.length - 1;
        return postJSON('/api/library/folder', { library: label, files: files, all: last ? names : undefined, open: last });
      }).then(function (r) {
        written += r.written || 0;
        skipped = skipped.concat(r.skipped || []);
        return r;
      });
    });
    step.then(function (r) {
      libFolder.dirs[lib] = r.dir;
      var extra = r.extra || [];
      toast(written + ' program' + (written === 1 ? '' : 's') + ' written to ' + r.dir +
        (r.opened ? '' : ' — Explorer would not start; open that folder by hand') + '.' +
        (skipped.length ? ' Not written (not a file name): ' + skipped.slice(0, 5).join(', ') + (skipped.length > 5 ? '…' : '') + '.' : '') +
        (extra.length ? ' Also in that folder, no longer in the library: ' + extra.slice(0, 5).join(', ') + (extra.length > 5 ? ' and ' + (extra.length - 5) + ' more' : '') + '.' : '') +
        (drafts ? ' Unsaved edits are not in the files.' : ''), 9000);
    }).catch(function (e) {
      toast('Library folder: ' + (e && e.message ? e.message : 'failed') + (written ? ' (' + written + ' written before that)' : ''), 9000);
    }).then(function () {
      libFolder.busy = false;
      paintLibFolder();
    });
  }

  /* The shop convention: own programs are prefixed A_ or _, everything else
   * is the controller's furniture (-BCKED*-, RSR0001, SV_ADJST…). */
  function isOwnProgram(n) { return /^(?:A_|_)/i.test(n); }

  function renderSidebar() {
    paintLibraryPicker();
    paintLibFolder();
    var list = document.getElementById('prog-list');
    list.innerHTML = '';
    var all = Object.keys(state.programs).sort();
    var shown = state.showAllProgs ? all : all.filter(isOwnProgram);
    var hidden = all.length - shown.length;
    var cb = document.getElementById('lib-showall');
    if (cb) cb.checked = !!state.showAllProgs;
    var hc = document.getElementById('lib-hidden-count');
    if (hc) hc.textContent = (!state.showAllProgs && hidden) ? '· ' + hidden + ' hidden' : '';
    var q = (document.getElementById('lib-filter').value || '').trim();
    var terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    var names = !terms.length ? shown : shown.filter(function (n) { return libMatch(n, terms); });
    document.getElementById('lib-count').textContent =
      !all.length ? '' :
      terms.length ? names.length + ' of ' + shown.length :
      shown.length + ' program' + (shown.length === 1 ? '' : 's');
    if (!all.length) {
      list.appendChild(h('div', { class: 'empty', text: 'No programs yet. Import .LS files, open a backup folder, or start one with New below.' }));
      return;
    }
    if (!shown.length) {
      list.appendChild(h('div', { class: 'empty', text: 'All ' + all.length + ' programs here are hidden by the A_/_ prefix filter — tick “Show all” above to list them.' }));
      return;
    }
    if (!names.length) {
      list.appendChild(h('div', { class: 'empty', text: 'No programs match “' + q + '”.' }));
      return;
    }
    /* Under the name: the program's own comment, and its source only when it is
     * not the library's own. Neither: the row is the name alone. */
    var foreign = window.LibStore.foreignSources(state.programs,
      state.library === LOCAL_LIB ? 'local' : isBackupLib(state.library) ? 'backup' : 'robot', state.library);
    names.forEach(function (n) {
      var p = state.programs[n];
      var comment = String(p.parsed.attrs.COMMENT || '').trim();
      var dif = robotDiffers(n);
      var item = h('button', {
        class: 'prog-item' + (n === state.selected ? ' active' : ''),
        draggable: 'true',
        title: (p.origin.dir ? 'From ' + p.origin.dir + '/ · ' : '') + 'Click to open · drag onto the code view to open side-by-side',
        onclick: function () { setNav(false); activateDoc('P:' + n); }
      }, [
        h('div', { class: 'name' }, [
          document.createTextNode(n),
          dif ? h('span', {
            class: 'badge warn rc-badge', text: '≠ robot',
            title: 'The copy on ' + state.robot.ip + ' differs from this library copy (+' + dif.adds + '/−' + dif.dels + ' lines) — from the last “Check robot for changes”'
          }) : null
        ]),
        comment || foreign[n] ? h('div', { class: 'meta' }, [
          foreign[n] ? h('span', { class: 'src', text: foreign[n], title: 'This program did not come from the library’s own source' }) : null,
          document.createTextNode((foreign[n] && comment ? ' · ' : '') + comment)
        ]) : null
      ]);
      item.addEventListener('dragstart', function (e) {
        e.dataTransfer.setData('text/x-prog', n);
        e.dataTransfer.effectAllowed = 'link';
      });
      list.appendChild(item);
    });
  }

  /* Sidebar robot picker. It replaced a bare IP text box that could not
   * carry FTP credentials (so a controller needing FTP auth failed as though
   * it were unreachable), did not know the saved robot names, and duplicated
   * the Robot tab's own field. Its second job is to show which robot you are
   * on from any tab — without that, a Compare against the wrong controller
   * looks perfectly plausible. */
  var ROBOT_PICK_TAB = '__robot_tab__';

  function robotPickerKey() {
    return state.knownRobots.map(function (r) {
      return r.ip + '|' + (r.name || '') + '|' + (state.robotProbe[r.ip] || '');
    }).join(',') + '#' + (state.robot.ip || '');
  }

  function paintRobotPicker() {
    var sel = document.getElementById('robot-select');
    if (!sel) return;
    /* Only rebuild when the list or a status dot actually changed: probes
     * land asynchronously and re-render, and swapping the options out from
     * under an open menu would close it mid-choice. */
    var key = robotPickerKey();
    if (sel.getAttribute('data-key') !== key) {
      sel.innerHTML = '';
      if (!state.knownRobots.length) {
        sel.appendChild(h('option', { value: '', text: 'No saved robots yet' }));
      } else {
        sel.appendChild(h('option', { value: '', text: state.robot.ip ? 'Switch robot…' : 'Pick a robot…' }));
        state.knownRobots.forEach(function (r) {
          var st = state.robotProbe[r.ip];
          // ● answering · ○ not answering · · still checking
          var dot = st === 'up' ? '● ' : st === 'down' ? '○ ' : '· ';
          sel.appendChild(h('option', {
            value: r.ip,
            text: dot + (r.name ? r.name + '  —  ' + r.ip : r.ip)
          }));
        });
      }
      sel.appendChild(h('option', { value: ROBOT_PICK_TAB, text: '→ Robot tab (new IP, FTP, scan)' }));
      sel.setAttribute('data-key', key);
    }
    var known = state.knownRobots.some(function (r) { return r.ip === state.robot.ip; });
    sel.value = (state.robot.ip && known) ? state.robot.ip : '';
  }

  /* ---- starting the bridge from the app ----
   * A page cannot launch a program, so "Start FANUC Studio.bat" registers a
   * fanucstudio:// link (per user) that runs the hidden launcher, and this
   * button opens it — the browser asks once, then it is one click. Then the
   * bridge's ping is polled; when it answers, the installed app (served from
   * the cache while the bridge was down) reloads onto it, and a file:// page
   * moves over to it. A page cannot tell whether the link is registered, so
   * a timeout says how to register it. */
  var bridgeStart = { busy: false, failed: false };

  function bridgeBase() {
    return location.protocol === 'file:' ? 'http://localhost:8642' : location.origin;
  }

  function startBridge() {
    if (bridgeStart.busy) return;
    bridgeStart.busy = true;
    bridgeStart.failed = false;
    paintBridgeStart();
    window.location.href = 'fanucstudio://start';
    var base = bridgeBase(), tries = 0;
    (function poll() {
      var fileMode = location.protocol === 'file:';
      fetch(base + '/api/ping', { cache: 'no-store', mode: fileMode ? 'no-cors' : 'same-origin' })
        .then(function (r) {
          // same origin: it must be the bridge saying so; from file:// the
          // reply is opaque, so anything answering on the port counts
          if (fileMode) return;
          return r.json().then(function (b) { if (!r.ok || !b || !b.ok) throw new Error('not the bridge'); });
        })
        .then(function () {
          if (fileMode) location.href = base + '/';
          else location.reload();
        })
        .catch(function () {
          if (++tries < 30) { setTimeout(poll, 1000); return; }
          bridgeStart.busy = false;
          bridgeStart.failed = true;
          paintBridgeStart();
        });
    })();
  }

  /* The button and its outcome, wherever "needs the bridge" is shown. */
  function bridgeStartControl() {
    var wrap = h('div', { class: 'bridge-start' });
    wrap.appendChild(h('button', {
      class: 'btn primary', text: bridgeStart.busy ? 'Starting…' : 'Start bridge',
      title: 'Start the bridge on this PC (no console window; output in bridge.log)',
      onclick: startBridge
    }));
    if (bridgeStart.failed) {
      wrap.appendChild(h('div', { class: 'bridge-start-msg', html:
        'No answer from the bridge. Run <code>Start FANUC Studio.bat</code> once — it registers this button — or check <code>bridge.log</code> in the app folder.' }));
    }
    wrap.querySelector('button').disabled = bridgeStart.busy;
    return wrap;
  }

  function paintBridgeStart() {
    document.querySelectorAll('.bridge-start').forEach(function (el) { el.replaceWith(bridgeStartControl()); });
  }

  function renderConnect() {
    var hint = document.getElementById('server-hint');
    var dot = document.getElementById('bridge-dot');
    var robotRow = document.getElementById('robot-row');
    var dirRow = document.getElementById('dir-row');
    if (!hint) return;
    if (state.server) {
      robotRow.style.display = '';
      dirRow.style.display = '';
      /* The bridge being on is the normal case — it is how the app is
       * started — so it says so with a dot in the "Sources" heading, which
       * is on screen anyway, and costs no vertical space of its own. The
       * explanation is on hover; the off state is the one worth words. */
      if (dot) {
        dot.hidden = false;
        dot.setAttribute('aria-label', 'Bridge on');
        dot.title = 'Bridge on — robot by IP, folder by path, uploads, backups and scanning are available';
      }
      // a folder-load result is real news, so it still gets a line
      paintRobotPicker();
      hint.innerHTML = state.dirStatus ? esc(state.dirStatus) : '';
      hint.hidden = !state.dirStatus;
    } else {
      robotRow.style.display = 'none';
      dirRow.style.display = 'none';
      if (dot) dot.hidden = true;
      hint.hidden = false;
      hint.innerHTML = 'Robot &amp; folder-path access need the bridge.';
      hint.appendChild(bridgeStartControl());
    }
    var phoneBtn = document.getElementById('btn-phone');
    // Only the bridge serves this app to other devices; a file:// page has
    // no address it could hand a phone.
    if (phoneBtn) phoneBtn.hidden = !state.server;
  }

  /* ================= open on a phone =================
   * The bridge already serves the whole app to anything on the network; the
   * only friction is typing http://<pc-ip>:8642 into a phone one-handed at a
   * machine. A QR code on the PC screen removes it — point the camera, tap
   * the notification, and the phone has the same app with live robot access.
   */
  var phoneDlg = null;
  var phoneHost = null;      // which address is showing, kept between opens

  function isLoopbackHost(host) {
    return !host || host === 'localhost' || host === '::1' || host === '[::1]' ||
           host === '0.0.0.0' || /^127\./.test(host);
  }

  /* The bridge ranks its interfaces for finding robots — wired first, because
   * that is where controllers live (see localSubnets()). A phone wants very
   * nearly the opposite: it joins the Wi-Fi, and a plant PC's wired entries
   * are often /30 point-to-point links with room for this PC and one
   * controller and nothing else. So the addresses get ranked again here:
   * wireless, then wired networks big enough to hold a phone, then those
   * tiny direct links, then the host-only and VPN adapters no phone is on. */
  var PHONE_RANK = { wireless: 0, wired: 1, virtual: 3, overlay: 3 };

  function phoneRank(s) {
    if (s.kind === 'wired' && s.hosts < 6) return 2;
    return PHONE_RANK[s.kind];
  }

  /* Every address a phone could reach this bridge on, best first. */
  function phoneTargets() {
    var proto = location.protocol === 'https:' ? 'https://' : 'http://';
    var port = location.port ? ':' + location.port : '';
    var out = [];
    var seen = {};
    function add(host, iface, note) {
      if (!host || seen[host]) return;
      seen[host] = true;
      out.push({ host: host, url: proto + host + port, iface: iface, note: note || '' });
    }
    /* An address this very page was served on is the one address already
     * proven to work from somewhere other than the bridge PC, so it leads.
     * localhost never qualifies — it means "me" on whatever device reads it. */
    if (!isLoopbackHost(location.hostname)) add(location.hostname, 'this page', '');
    var ranked = (state.subnets || []).slice().sort(function (a, b) { return phoneRank(a) - phoneRank(b); });
    ranked.forEach(function (s) {
      add(s.address, s.iface, s.kind === 'wired' && s.hosts < 6
        ? ' (a direct link with room for one other device — almost certainly a robot, not a phone)'
        : KIND_NOTE[s.kind]);
    });
    return out;
  }

  function copyToClipboard(text, btn) {
    function done(ok) {
      btn.textContent = ok ? 'Copied' : 'Press Ctrl+C';
      setTimeout(function () { btn.textContent = 'Copy link'; }, 1600);
    }
    /* navigator.clipboard needs a secure context, and the whole point of this
     * dialog is a plain-http LAN address — so the textarea fallback is the
     * path that actually runs most of the time, not a legacy branch. */
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
      return;
    }
    /* Inside the dialog, not on <body>: everything outside an open modal
     * dialog is inert, and an inert textarea cannot take the selection the
     * copy command needs. */
    var ta = h('textarea', { style: 'position:fixed;top:-1000px;opacity:0' });
    ta.value = text;
    phoneDlg.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    phoneDlg.removeChild(ta);
    done(ok);
  }

  function paintPhoneDialog() {
    var targets = phoneTargets();
    phoneDlg.innerHTML = '';
    var head = h('div', { class: 'phone-head' }, [
      h('h2', { text: 'Open on your phone' }),
      h('button', { class: 'btn subtle', text: '✕', 'aria-label': 'Close',
                    onclick: function () { phoneDlg.close(); } })
    ]);
    phoneDlg.appendChild(head);

    if (!targets.length) {
      phoneDlg.appendChild(h('p', { class: 'muted', text: 'This PC reports no network address other than its own loopback, so there is nothing a phone could connect to. Check that it is on the plant network (wired or Wi‑Fi), then reopen this.' }));
      return;
    }

    var target = null;
    for (var i = 0; i < targets.length; i++) if (targets[i].host === phoneHost) target = targets[i];
    if (!target) { target = targets[0]; phoneHost = target.host; }

    var art = h('div', { class: 'phone-qr' });
    try {
      art.innerHTML = FanucQR.svg(target.url, { size: 232, label: target.url });
    } catch (e) {
      art.appendChild(h('p', { class: 'muted', text: 'Could not draw the code: ' + e.message }));
    }
    phoneDlg.appendChild(art);

    phoneDlg.appendChild(h('div', { class: 'phone-url' }, [
      h('code', { text: target.url }),
      h('button', { class: 'btn subtle', text: 'Copy link',
                    onclick: function () { copyToClipboard(target.url, this); } })
    ]));

    /* A plant PC usually has several networks and only the person standing
     * there knows which one the phone's Wi-Fi lands on, so every address is
     * offered rather than guessed at. */
    if (targets.length > 1) {
      var pick = h('div', { class: 'phone-pick' });
      pick.appendChild(h('span', { class: 'muted', text: 'Address:' }));
      targets.forEach(function (t) {
        pick.appendChild(h('button', {
          class: 'btn subtle opt' + (t.host === target.host ? ' active' : ''),
          text: t.host,
          title: t.iface + t.note,
          onclick: function () { phoneHost = t.host; paintPhoneDialog(); }
        }));
      });
      phoneDlg.appendChild(pick);
    }

    phoneDlg.appendChild(h('p', { class: 'muted phone-hint', text:
      'Point the phone’s camera at the code. The phone has to be on the same network as this PC, and the bridge has to stay running — the phone is talking to it, not to a copy of the app.' +
      (target.note ? ' This one is on ' + target.iface + target.note + '.' : '') }));
  }

  function openPhoneDialog() {
    if (!phoneDlg) {
      phoneDlg = h('dialog', { class: 'phone-dlg', 'aria-label': 'Open on your phone' });
      // clicking the backdrop lands on the dialog element itself
      phoneDlg.addEventListener('click', function (e) { if (e.target === phoneDlg) phoneDlg.close(); });
      document.body.appendChild(phoneDlg);
    }
    /* The address list arrives with /api/net; if the ping is still in flight
     * the dialog would open empty, so ask for it and repaint when it lands. */
    if (!state.subnets) loadSubnets().then(function () { if (phoneDlg.open) paintPhoneDialog(); });
    paintPhoneDialog();
    if (!phoneDlg.open) phoneDlg.showModal();
  }

  /* Robot leads: it is where a session starts (connect, then import), and it
   * is the one tab that works with an empty library. */
  var TABS = [
    ['robot', 'Robot'],
    ['live', 'Live'],
    ['code', 'Code'],
    ['data', 'Registers & I/O'],
    ['summary', 'Summary'],
    ['flow', 'Flow'],
    ['checks', 'Checks'],
    ['compare', 'Compare'],
    ['positions', 'Positions'],
    ['xref', 'Cross-reference'],
    ['search', 'Search']
  ];

  /* Ctrl+E (Studio 5000 style): cross-reference the selected text.
   * Recognizes R[n], PR[n], I/O points, TIMER[n], and program names. */
  function crossRefToken(raw) {
    var t = (raw || '').trim();
    if (!t) { state.tab = 'search'; render(); return; }
    var m = t.match(/^(R|PR|DI|DO|RI|RO|GI|GO|UI|UO|SI|SO|AI|AO|F|M|TIMER|LBL|AR)\s*\[\s*(\d+)/i);
    if (m) t = m[1].toUpperCase() + '[' + m[2] + ']';
    else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(t) && state.programs[t.toUpperCase()]) t = t.toUpperCase();
    state.searchQuery = t;
    state.tab = 'search';
    render();
  }

  function selectedText() {
    var el = document.activeElement;
    if (el && el.tagName === 'TEXTAREA') {
      var sel = el.value.slice(el.selectionStart, el.selectionEnd);
      if (sel) return sel;
      // no selection: take the token around the cursor
      var pos = el.selectionStart;
      var left = el.value.slice(0, pos).match(/[A-Za-z0-9_$]*(\[\s*\d*)?$/);
      var right = el.value.slice(pos).match(/^[A-Za-z0-9_$]*(\[\s*\d+\s*\])?/);
      return ((left ? left[0] : '') + (right ? right[0] : '')).trim();
    }
    var s = window.getSelection && window.getSelection();
    return s ? String(s) : '';
  }

  function renderTabs() {
    var bar = document.getElementById('tabs');
    bar.innerHTML = '';
    var problemCount = visibleFindings().filter(function (f) { return f.severity !== 'info'; }).length;
    TABS.forEach(function (t) {
      var label = t[1];
      if (t[0] === 'checks' && problemCount) label += ' (' + problemCount + ')';
      bar.appendChild(h('button', {
        class: 'tab' + (state.tab === t[0] ? ' active' : ''),
        text: label,
        onclick: function () { state.tab = t[0]; render(); }
      }));
    });
  }

  function renderPane() {
    var pane = document.getElementById('pane');
    pane.className = 'pane';
    pane.innerHTML = '';
    var needsProgram = ['code', 'summary', 'flow', 'positions'].indexOf(state.tab) !== -1;
    if (!Object.keys(state.programs).length && needsProgram) {
      pane.appendChild(h('div', { class: 'placeholder' }, [
        h('h2', { text: 'FANUC TP Program Studio' }),
        h('p', { text: 'View, edit, check, and understand FANUC teach pendant programs. Import ASCII listing files (.LS), open a backup folder, or connect to a robot by IP (Robot tab).' }),
        h('div', { class: 'drop-hint' }, [
          h('p', { text: 'Drag .LS files anywhere in this window,' }),
          h('p', { text: 'or use Import .LS files / Import folder above.' })
        ])
      ]));
      return;
    }
    switch (state.tab) {
      case 'code': renderCode(pane); break;
      case 'data': renderData(pane); break;
      case 'summary': renderSummary(pane); break;
      case 'flow': renderFlow(pane); break;
      case 'checks': renderChecks(pane); break;
      case 'compare': renderCompare(pane); break;
      case 'positions': renderPositions(pane); break;
      case 'xref': renderXref(pane); break;
      case 'search': renderSearch(pane); break;
      case 'robot': renderRobot(pane); break;
      case 'live': renderLive(pane); break;
    }
  }

  /* ---- code tab (view + edit + side-by-side) ---- */

  /* A finding's note. The message is a full sentence of prose, so it steps
   * out of the monospace grid into the interface font — and out of
   * --code-size, which exists to scale program text, not paragraphs. */
  function findingNote(progName, f) {
    var note = h('div', { class: 'cnote' }, [
      h('div', { class: 'cn-row' }, [
        h('div', { class: 'cn-head' }, [
          h('span', { class: 'badge ' + (f.severity === 'error' ? 'warn' : 'mid'), text: SEV_LABEL[f.severity] }),
          h('span', { class: 'cn-rule', text: RULE_NAMES[f.rule] || f.rule })
        ]),
        h('div', { class: 'cn-msg', text: f.message })
      ])
    ]);
    note.appendChild(h('button', {
      class: 'btn subtle cn-open', text: 'All checks for ' + progName + ' →',
      title: 'Open the Checks tab, filtered to this program',
      onclick: function () { state.checksProg = progName; state.tab = 'checks'; render(); }
    }));
    return note;
  }

  function buildCodeBox(p) {
    var box = h('div', { class: 'codebox' });
    // highlighting is pure per line, so cache the HTML per program object —
    // a re-parse makes a new object, and new controller name data bumps
    // namesRev, either way giving a fresh cache
    if (p.hlRev !== state.namesRev) { p.hlCache = []; p.hlRev = state.namesRev; }
    var cache = p.hlCache;
    var name = p.parsed.name;
    var byLine = findingsByLine(name);
    var all = findingsFor(name);

    /* One finding routinely points at several lines — the handshake check
     * names both the line that sets the output and the line that waits on the
     * input. Every one of those lines earns a marker, but the note belongs on
     * the first of them only; printing the same paragraph under each line read
     * as two separate problems. A marker further down toggles that one note. */
    var homeLine = all.map(function (f) {
      return f.refs.reduce(function (min, r) {
        return r.prog === name && (min === null || r.line < min) ? r.line : min;
      }, null);
    });
    var notes = all.map(function (f) { return findingNote(name, f); });

    /* Notes start folded. The marker and its tooltip are what the listing
     * owes you by default — the message is a paragraph of prose, and a program
     * reads as a program only while the lines stay next to each other. Click a
     * marker for the note; that choice is then remembered for the session. */
    notes.forEach(function (note, i) {
      var key = name + '#' + all[i].rule + '@' + homeLine[i];
      note.hidden = !state.noteOpen[key];
      note.dataset.noteKey = key;
    });

    p.parsed.lines.forEach(function (line, i) {
      var found = byLine[line.num];
      var worst = !found ? null
        : found.some(function (f) { return f.severity === 'error'; }) ? 'error' : 'warn';
      var mk = h('span', { class: 'mk' + (worst ? ' sev-' + worst : '') });

      var html = cache[i];
      if (html === undefined) {
        html = (line.motion ? '<span class="tok-motion">' + line.motion + '</span> ' : '') + highlight(line);
        cache[i] = html;
      }
      box.appendChild(h('div', { class: 'cline', 'data-line': line.num }, [
        mk,
        h('span', { class: 'ln', text: line.num }),
        h('span', { class: 'src', html: html })
      ]));

      notes.forEach(function (note, i) { if (homeLine[i] === line.num) box.appendChild(note); });

      if (!found) return;

      mk.textContent = worst === 'error' ? '●' : '▲';
      mk.setAttribute('role', 'button');
      mk.setAttribute('tabindex', '0');
      mk.setAttribute('aria-label', SEV_LABEL[worst] + ' on line ' + line.num + ', click for detail');
      mk.title = found.map(function (f) {
        return SEV_LABEL[f.severity] + ' — ' + (RULE_NAMES[f.rule] || f.rule) + '\n' + f.message;
      }).join('\n\n');

      var mine = found.map(function (f) { return all.indexOf(f); })
                      .filter(function (i) { return i !== -1; });
      function toggle() {
        // any one of them still folded means the gesture is "show me"
        var show = mine.some(function (i) { return notes[i].hidden; });
        mine.forEach(function (i) {
          notes[i].hidden = !show;
          /* Remembered against the finding rather than re-rendered: a render()
           * here would rebuild the listing and lose the place you were reading. */
          state.noteOpen[notes[i].dataset.noteKey] = show;
        });
        /* The note may be homed a line or two above the marker just clicked,
         * so bring it into view if it isn't already. */
        if (show && mine.length) notes[mine[0]].scrollIntoView({ block: 'nearest' });
      }
      mk.addEventListener('click', function (ev) { ev.stopPropagation(); toggle(); });
      mk.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); }
      });
    });
    box.addEventListener('click', function (ev) {
      var t = ev.target;
      // a clicked line is the viewer's "caret line" for the data sidebar
      var cl = t.closest && t.closest('.cline');
      if (cl && !t.classList.contains('mk')) {
        var prev = document.querySelector('.cline.cur');
        if (prev) prev.classList.remove('cur');
        cl.classList.add('cur');
        var src = cl.querySelector('.src');
        markDataLine(src ? src.textContent : '');
        if (box.__pathLine) box.__pathLine(+cl.getAttribute('data-line'));   // the Path panel's scrubber goes to this line's move
      }
      // Ctrl+click, as in the editor: a plain click on a call is only a
      // click in the listing (placing a line, starting a selection)
      if (t.classList.contains('tok-call') && (ev.ctrlKey || ev.metaKey)) {
        var name = t.getAttribute('data-call').toUpperCase();
        if (state.programs[name]) { state.selected = name; render(); }
      }
      // …and on a jump's LBL[n], to the LBL[n] line
      var lb = (ev.ctrlKey || ev.metaKey) && t.closest && t.closest('.tok-lbl');
      var lm = lb && /LBL\[\s*(\d+)/.exec(lb.textContent);
      if (lm) {
        var def = new RegExp('^\\s*LBL\\[\\s*0*' + (+lm[1]) + '\\s*[:\\]]');
        var srcs = box.querySelectorAll('.cline .src'), hit = null;
        for (var i = 0; i < srcs.length && !hit; i++) if (def.test(srcs[i].textContent)) hit = srcs[i].parentNode;
        if (!hit) toast('LBL[' + (+lm[1]) + '] is not defined in this program.');
        else if (hit !== cl) {
          hit.scrollIntoView({ block: 'center' });
          hit.classList.add('flash');
          setTimeout(function () { hit.classList.remove('flash'); }, 1600);
        }
      }
    });
    /* Cross-referencing a register or I/O point is a DOUBLE click. On a
     * single one it fired while you were only trying to place the caret or
     * start a selection, and every stray click on an R[] threw the whole tab
     * over to Search mid-read. Double-click is the ordinary "look this up"
     * gesture, and Ctrl+E on a selection still does the same thing. */
    box.addEventListener('dblclick', function (ev) {
      var t = ev.target;
      if (t.classList.contains('tok-reg') || t.classList.contains('tok-io')) crossRefToken(t.textContent);
    });
    return box;
  }

  /* ================= document tabs (Code view) =================
   * Studio-5000 habit: every open program is a tab, and a tab dragged off
   * its strip moves to the other side (see the window drop handler). Registers and I/O live
   * in the data sidebar instead (see renderDataSide); the old 'D:*' data
   * tabs a saved view may still name are dropped by docValid. */

  function docIsProg(id) { return !!id && id.slice(0, 2) === 'P:'; }
  function docProg(id) { return docIsProg(id) ? id.slice(2) : null; }
  function docLabel(id) { return String(id).slice(2); }
  function docValid(id) { return docIsProg(id) && !!state.programs[id.slice(2)]; }

  function paneOf(id) {
    if (state.docs.left.indexOf(id) !== -1) return 'left';
    if (state.docs.right.indexOf(id) !== -1) return 'right';
    return null;
  }

  function openDoc(id, activate, pane) {
    var where = paneOf(id) || pane || 'left';
    if (state.docs[where].indexOf(id) === -1) state.docs[where].push(id);
    if (activate) state.active[where] = id;
  }

  /* Move a doc into the other strip — the drag-between-halves gesture. Its
   * edit mode travels with it; drafts are keyed by program and untouched. */
  function moveDoc(id, pane) {
    var from = paneOf(id);
    if (from === pane) { state.active[pane] = id; return; }
    var wasEditing = !!(from && state.active[from] === id && state.editSides[from]);
    if (from) {
      var li = state.docs[from].indexOf(id);
      state.docs[from].splice(li, 1);
      if (state.active[from] === id) {
        state.active[from] = state.docs[from][Math.min(li, state.docs[from].length - 1)] || null;
      }
      if (wasEditing) state.editSides[from] = false;
    }
    if (state.docs[pane].indexOf(id) === -1) state.docs[pane].push(id);
    state.active[pane] = id;
    if (wasEditing) state.editSides[pane] = true;
  }

  /* Close a tab from the UI: a dirty draft on that program gets a say
   * first. closeDoc() stays the raw bookkeeping. */
  function safeCloseDoc(id) {
    var pn = paneOf(id);
    var nm = docProg(id);
    var dirtyThis = !!nm && progDirty(nm);
    if (dirtyThis && !confirm('Close ' + docLabel(id) + '? Unsaved changes will be lost.')) return;
    if (state.editing && id === state.active.left) state.editing = false;
    if (pn && state.active[pn] === id) state.editSides[pn] = false;
    if (nm) delete state.editDrafts[nm];
    closeDoc(id);
    render();
  }

  function closeDoc(id) {
    var pn = paneOf(id);
    if (!pn) return;
    var li = state.docs[pn].indexOf(id);
    state.docs[pn].splice(li, 1);
    if (state.active[pn] === id) {
      state.active[pn] = state.docs[pn][Math.min(li, state.docs[pn].length - 1)] || null;
      if (pn === 'left' && docIsProg(state.active.left)) {
        state.selected = docProg(state.active.left);
        docSelSync = state.selected;
      }
    }
    /* The selection may not keep pointing at a closed tab — syncDocs holds
     * "the selected program is always an open doc" and would reopen it on
     * the very next render. Hand the selection to the next open program. */
    if (docIsProg(id) && state.selected === docProg(id)) {
      var np = docIsProg(state.active.left) ? docProg(state.active.left) : null;
      if (!np) {
        var pool = state.docs.left.concat(state.docs.right);
        for (var k = 0; k < pool.length; k++) {
          if (docIsProg(pool[k])) { np = docProg(pool[k]); break; }
        }
      }
      state.selected = np;
      docSelSync = np;
    }
  }

  /* Show a doc in whichever strip holds it (left for new ones). No
   * confirmation needed: unsaved text parks in its draft, never lost. */
  function activateDoc(id) {
    if (!docValid(id)) return;
    var pn = paneOf(id) || 'left';
    openDoc(id, false, pn);
    if (state.active[pn] !== id) {
      state.editSides[pn] = false;
      if (pn === 'left') state.editing = false;
      state.active[pn] = id;
    }
    if (docIsProg(id)) { state.selected = docProg(id); docSelSync = state.selected; }
    render();
  }

  /* The drop gesture: left half shows it there, right half moves it into
   * the right strip. Drafts make this safe without a confirmation. */
  function dockDoc(id, rightHalf) {
    if (!docValid(id)) return;
    state.tab = 'code';
    state.editing = false;
    moveDoc(id, rightHalf ? 'right' : 'left');
    if (docIsProg(id)) { state.selected = docProg(id); docSelSync = state.selected; }
    /* Docking the data view you were reading: the left half goes back to
     * the selected program, not to whichever tab happened to sit beside it. */
    if (rightHalf && !docIsProg(state.active.left) &&
        state.selected && paneOf('P:' + state.selected) === 'left') {
      state.active.left = 'P:' + state.selected;
    }
    render();
  }

  /* Everything else in the app navigates by setting state.selected (sidebar,
   * go-to-line, CALL clicks, search hits). The doc model follows along here
   * rather than patching two dozen call sites: a selection change opens that
   * program's tab and makes it active. */
  var docSelSync = null;

  function isEditing(id) {
    return docIsProg(id) && state.editDrafts[docProg(id)] !== undefined;
  }

  /* A textarea hands back LF whatever was put into it, so a listing stored
   * with CRLF — which is most of them, straight off a controller — would
   * read as edited the moment it was opened. The question being asked is
   * "did the typist change anything", and they cannot type a line ending
   * the textarea would keep, so both sides are compared in LF. */
  function sameEditText(a, b) {
    return String(a).replace(/\r\n?/g, '\n') === String(b).replace(/\r\n?/g, '\n');
  }

  /* One program's unsaved state. The draft is written on every keystroke, so
   * this is current without asking the textarea. */
  function progDirty(name) {
    var p = state.programs[name];
    return !!p && state.editDrafts[name] !== undefined && !sameEditText(state.editDrafts[name], p.source);
  }

  /* The toolbar button named `label` for the half the user is working in:
   * the one holding the caret, else the only one on the page, else the left
   * half — the primary side, and the only one a single view has. Null when
   * there is none to press, which is the honest answer when the program is
   * already open for editing (no Edit) or no robot is connected (no Save &
   * Upload). Shortcuts go through this so they press the SAME button a
   * click would, rather than growing their own path around it. */
  function paneButton(label) {
    function find(root) {
      return Array.prototype.filter.call(root.querySelectorAll('button'), function (b) {
        return b.textContent.trim() === label && !b.disabled;
      });
    }
    var ae = document.activeElement;
    var host = ae && ae.closest ? ae.closest('.code-pane') : null;
    if (host) {
      var mine = find(host);
      if (mine.length) return mine[0];
    }
    /* Nothing focused — which is the normal case for Edit, since reading a
     * program focuses nothing. The half showing the SELECTED program is the
     * one meant: state.selected follows the tab you last clicked, so it is
     * what "this program" means everywhere else in the app. */
    var sides = ['left', 'right'];
    for (var i = 0; i < sides.length; i++) {
      var id = state.active[sides[i]];
      if (!docIsProg(id) || docProg(id) !== state.selected) continue;
      var col = document.querySelector('.code-pane[data-side="' + sides[i] + '"]');
      var sel = col ? find(col) : [];
      if (sel.length) return sel[0];
    }
    var all = find(document);
    return all.length === 1 ? all[0] : null;
  }

  /* The strip is built by render(), and typing deliberately never calls
   * render() — it would take the caret with it. So a tab's own colour is
   * nudged in place instead, from the editor's input handler. */
  function paintDocTabs() {
    var tabs = document.querySelectorAll('.doc-tab[data-doc]');
    Array.prototype.forEach.call(tabs, function (el) {
      var id = el.getAttribute('data-doc');
      el.classList.toggle('editing', isEditing(id));
      el.classList.toggle('dirty', docIsProg(id) && progDirty(docProg(id)));
    });
  }

  /* Enter edit mode on a program. The draft starts as the saved source, so
   * nothing is dirty until a key is pressed. */
  function beginEdit(name) {
    if (state.programs[name] && state.editDrafts[name] === undefined) {
      state.editDrafts[name] = state.programs[name].source;
      checkEditRobot(name);
      readEditBaseline(name);
    }
  }

  /* The robot's copy at the moment editing began, read the way the upload
   * will read it. Save + send hands it back to the bridge, which refuses to
   * STOR over anything else — a pendant edit or another user's send made
   * while this draft was open stops the upload and shows the diff instead of
   * being overwritten. Unreadable means no check, not a refusal: the robot
   * is still the authority, and the snapshot/restore net is still under it. */
  function readEditBaseline(name) {
    var ip = state.robot.ip;
    if (!state.server || !ip) { delete state.editBaselines[name]; return; }
    var base = { ip: ip, robot: state.robot, state: 'reading', content: null, at: new Date() };
    state.editBaselines[name] = base;
    base.promise = api('/api/robot/program?ip=' + encodeURIComponent(ip) + '&name=' + encodeURIComponent(name + '.LS') + ftpQS())
      .then(function (b) {
        base.content = b.absent ? null : b.content;
        base.state = 'ready';
      }).catch(function () { base.state = 'unknown'; });
  }

  /* What saveAndSend sends along: the baseline for THIS robot, once read. */
  function editBaselineFor(name) {
    var base = state.editBaselines[name];
    if (!base || base.ip !== state.robot.ip) return Promise.resolve(null);
    return base.promise.then(function () {
      if (base.state !== 'ready' || state.editBaselines[name] !== base) return null;
      return base.content === null ? { absent: true } : { content: base.content };
    });
  }

  /* The bridge found the robot's copy is not what editing began from. Show
   * exactly what moved, keep the draft, and let the user decide. "Send
   * anyway" goes out with the robot's CURRENT copy as the new baseline, so a
   * further change in the meantime is still caught. */
  function showRobotChanged(name, result, baseline, content, onDone) {
    var dlg = h('dialog', { class: 'fp-dlg rc-dlg', 'aria-label': name + ' changed on the robot' });
    var was = baseline && !baseline.absent ? baseline.content : '';
    var now = result.current || '';
    var base = state.editBaselines[name];
    var since = base ? ' at ' + base.at.toLocaleTimeString() : '';
    function close() { dlg.close(); dlg.remove(); }
    dlg.appendChild(h('div', { class: 'fp-head' }, [
      h('h2', { text: name + ' changed on robot ' + state.robot.ip }),
      h('button', { class: 'btn subtle', text: '✕', title: 'Keep the draft, send nothing', onclick: close })
    ]));
    dlg.appendChild(h('p', { class: 'muted fp-hint', text: result.error + ' Your draft is saved in the library and still open. ' +
      'Left: the robot copy when editing began' + since + '. Right: the robot copy now.' }));
    dlg.appendChild(renderDiffBody(was, now, true, 'when editing began', 'on the robot now'));
    dlg.appendChild(h('div', { class: 'fp-foot' }, [
      h('button', {
        class: 'btn', text: 'Send anyway — overwrite the robot copy',
        title: 'The robot copy is snapshotted to backups\\pre-upload first',
        onclick: function () {
          close();
          var next = result.current === null ? { absent: true } : { content: result.current };
          if (base) { base.content = result.current; base.state = 'ready'; base.promise = Promise.resolve(); }
          sendToRobot(name, content, onDone, { baseline: next });
        }
      }),
      h('span', { style: 'flex:1' }),
      h('button', { class: 'btn primary', text: 'Keep my draft — don’t send', onclick: close })
    ]));
    dlg.addEventListener('click', function (e) { if (e.target === dlg) close(); });
    dlg.addEventListener('close', function () { dlg.remove(); });
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  /* The check is informational and never interrupts or rebuilds an editor.
   * In particular, asynchronous replies must not reset the caret or draft. */
  function checkEditRobot(name) {
    var ip = state.robot.ip;
    if (!state.server || !ip) { delete state.editRobotChecks[name]; return; }
    var check = { ip: ip, robot: state.robot, started: new Date(), tasks: 'checking', selected: 'checking' };
    var gen = libGen;
    state.editRobotChecks[name] = check;
    function update() {
      if (state.editRobotChecks[name] !== check || state.robot !== check.robot || gen !== libGen) return;
      document.querySelectorAll('[data-edit-robot-check]').forEach(function (el) {
        if (el.getAttribute('data-edit-robot-check') === name) paintEditRobotCheck(el, name);
      });
    }
    function file(filename) {
      return api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=' + filename + ftpQS());
    }
    update();
    file('PRGSTATE.DG').then(function (b) {
      check.tasks = VA.assessProgramState(b.content, name) || 'unknown';
      update();
    }).catch(function () { check.tasks = 'unknown'; update(); });

    /* SYSVARS.VA is the documented MD: variable listing. Some controllers
     * expose SYSTEM.VA instead; neither a failed read nor an unfamiliar format
     * is evidence that the pendant has no selection. */
    function readSelection(filename) {
      return file(filename).then(function (b) {
        var selected = VA.parseTpDefaultProgram(b.content);
        if (selected === null) throw new Error('selection missing from listing');
        return selected;
      });
    }
    readSelection('SYSVARS.VA').catch(function () { return readSelection('SYSTEM.VA'); })
      .then(function (selected) { check.selected = selected; update(); })
      .catch(function () { check.selected = null; update(); });
  }

  function paintEditRobotCheck(el, name) {
    var c = state.editRobotChecks[name];
    var current = c && c.robot === state.robot && state.server;
    var held = current && c.tasks && c.tasks.held;
    var selected = current && c.selected === name.toUpperCase();
    el.hidden = !held && !selected;
    el.className = 'edit-robot-check warn';
    el.textContent = '';
    if (el.hidden) return;
    var parts = ['Robot ' + c.ip + ' · checked ' + c.started.toLocaleTimeString() + '.'];
    if (held) {
      var task = c.tasks.task;
      parts.push('Held by ' + (task ? 'task ' + task.name + ' (' + task.state + ')' : 'a live task') + '; upload may be refused.');
    }
    if (selected) parts.push('Pendant default matches this program; upload may be refused.');
    parts.push('Status can change; the controller decides whether to accept an upload.');
    el.appendChild(h('span', { text: parts.join(' ') }));
    if (state.server && state.robot.ip) el.appendChild(h('button', {
      class: 'btn subtle', text: 'Check again',
      onclick: function () { checkEditRobot(name); }
    }));
  }

  function editRobotCheck(p) {
    if (!(state.server && state.robot.ip) && p.origin.type !== 'robot') return null;
    var name = p.parsed.name;
    var el = h('div', { 'data-edit-robot-check': name, role: 'status', 'aria-live': 'polite' });
    paintEditRobotCheck(el, name);
    return el;
  }

  function syncDocs() {
    state.docs.left = state.docs.left.filter(docValid);
    state.docs.right = state.docs.right.filter(function (id) {
      return docValid(id) && state.docs.left.indexOf(id) === -1;   // one strip per doc
    });
    if (state.active.left && paneOf(state.active.left) !== 'left') state.active.left = null;
    if (state.active.right && paneOf(state.active.right) !== 'right') state.active.right = null;
    if (state.selected && state.selected !== docSelSync) {
      docSelSync = state.selected;
      openDoc('P:' + state.selected, true);
    }
    if (state.selected) openDoc('P:' + state.selected);
    if (!state.active.left) {
      state.active.left = (state.selected && paneOf('P:' + state.selected) === 'left')
        ? 'P:' + state.selected : (state.docs.left[0] || null);
    }
    if (!state.active.right) state.active.right = state.docs.right[0] || null;
    /* Edit mode belongs to the PROGRAM, not the strip: a program is being
     * edited exactly while it has a draft (beginEdit seeds one, every exit
     * deletes it). Switching tabs or halves used to drop the flag and leave
     * the draft stranded behind a view-mode tab. */
    var leftOn = isEditing(state.active.left), rightOn = isEditing(state.active.right);
    state.editing = leftOn;
    state.editSides.left = leftOn;
    state.editSides.right = rightOn;
    // editing flags only mean something on a strip showing a program
    if (!state.docs.right.length) { state.editSides.left = false; state.editSides.right = false; }
    if (!docIsProg(state.active.left)) state.editSides.left = false;
    if (!docIsProg(state.active.right)) state.editSides.right = false;
  }

  /* `extra` is a control for the strip's right end, before the sidebar
   * toggle (the split's Sync scroll). */
  function renderDocTabs(pane, extra) {
    var strip = h('div', { class: 'doc-tabs', title: 'Drag a tab off this strip to move it to the other side' });
    state.docs[pane].forEach(function (id) {
      var dirty = docIsProg(id) && progDirty(docProg(id));
      var tab = h('span', {
        class: 'doc-tab' + (id === state.active[pane] ? ' active' : '') +
               (isEditing(id) ? ' editing' : '') + (dirty ? ' dirty' : ''),
        'data-doc': id,
        title: (dirty ? 'Unsaved changes · ' : isEditing(id) ? 'Open in the editor · ' : '') +
               'Click to show · drag off the strip to move it to the other side · middle-click to close',
        draggable: 'true'
      }, [
        h('span', { class: 'doc-label', text: docLabel(id) }),
        h('span', {
          class: 'doc-x', text: '×', title: 'Close (or middle-click the tab)',
          onclick: function (ev) { ev.stopPropagation(); safeCloseDoc(id); }
        })
      ]);
      tab.addEventListener('click', function () { activateDoc(id); });
      /* Middle-click closes, Notepad++/browser style. The mousedown
       * preventDefault matters: without it Windows Chrome starts its
       * middle-button autoscroll on the way down and eats the click. */
      tab.addEventListener('mousedown', function (ev) { if (ev.button === 1) ev.preventDefault(); });
      tab.addEventListener('auxclick', function (ev) {
        if (ev.button !== 1) return;
        ev.preventDefault();
        safeCloseDoc(id);
      });
      tab.addEventListener('dragstart', function (e) {
        e.dataTransfer.setData('text/x-doc', id);
        e.dataTransfer.effectAllowed = 'link';
      });
      strip.appendChild(tab);
    });
    // the data-sidebar toggle sits at the right end of the rightmost strip,
    // next to the sidebar it opens
    if (pane === 'right' || !state.docs.right.length) {
      strip.appendChild(h('span', { style: 'flex:1' }));
      if (extra) strip.appendChild(extra);
      strip.appendChild(dataSideToggle());
    }
    return strip;
  }

  /* ================= data sidebar (Code view) =================
   * Registers, PRs and I/O down the right edge, like the library down the
   * left. "Used" — the default — lists only what the open program(s) touch,
   * with live values; R / PR / I/O list everything the controller has. The
   * rows the caret line (editor) or the clicked line (viewer) mentions are
   * highlighted, so a line's data is read off without leaving the code. */

  function dataSideToggle() {
    var on = !!state.showData;
    return h('button', {
      class: 'btn subtle ds-toggle' + (on ? ' on' : ''),
      'aria-label': 'Registers and I/O', 'aria-pressed': on ? 'true' : 'false',
      title: (on ? 'Hide' : 'Show') + ' registers and I/O (Ctrl+.)',
      html: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor"/><line x1="10" y1="3" x2="10" y2="13" stroke="currentColor"/>' +
            (on ? '<rect x="10" y="3" width="4" height="10" fill="currentColor" opacity=".35"/>' : '') + '</svg>',
      onclick: toggleDataSide
    });
  }

  /* No render(): that would rebuild an open editor and lose its caret. The
   * sidebar redraws itself and the toggles swap in place; the editor's
   * ResizeObserver keeps the overlay matched to the new width. */
  function toggleDataSide() {
    state.showData = !state.showData;
    savePrefs();
    renderDataSide();
    document.querySelectorAll('.ds-toggle').forEach(function (b) { b.replaceWith(dataSideToggle()); });
  }

  /* What the sidebar can show: the active library's values (valuesOf). Every
   * list is keyed the way the analyzer keys its refs — R[n], PR[n], DI[n] —
   * so "Used" and the caret highlight can look rows up. */
  function dataSources(seg) {
    var v = { r: valuesOf('registers'), pr: valuesOf('posregs'), io: valuesOf('io') };
    var from = v[seg] || [v.r, v.io, v.pr].filter(function (x) { return x.source; })[0] || v.r;
    return { regs: v.r.rows || [], prs: v.pr.rows || [], io: v.io.rows || [], source: from.source ? valSource(from) : null };
  }

  function dsRegRow(r) {
    return { key: 'R[' + r.index + ']', name: 'R[' + r.index + (r.comment ? ':' + r.comment : '') + ']',
             cls: 'tok-reg', value: String(r.value), vcls: 'tok-num', reg: r.index };
  }
  function dsPrRow(r) {
    var val = r.uninit ? 'Uninit' : (VA.posregValueStr ? VA.posregValueStr(r) : '');
    return { key: 'PR[' + r.index + ']', name: 'PR[' + (r.group && r.group !== 1 ? r.group + ',' : '') + r.index + (r.comment ? ':' + r.comment : '') + ']',
             cls: 'tok-reg', value: val, vcls: r.uninit ? 'muted' : 'tok-num', wrap: !r.uninit };
  }
  function dsIoRow(p) {
    return { key: p.type + '[' + p.index + ']', name: p.type + '[' + p.index + (p.comment ? ':' + p.comment : '') + ']',
             cls: 'tok-io', value: p.state || '', vcls: p.state === 'ON' ? 'tok-on' : p.state === 'OFF' ? 'tok-off' : 'muted' };
  }

  /* The open programs' refs, in number order, each with the controller's
   * row when there is one (the label the program carries otherwise). */
  function dsUsedGroups(src) {
    var progs = [state.active.left, state.active.right].filter(docIsProg)
      .map(function (id) { return state.programs[docProg(id)]; }).filter(Boolean);
    function index(list, rowFn) {
      var m = {};
      list.forEach(function (x) { var r = rowFn(x); if (!m[r.key] || (x.group || 1) === 1) m[r.key] = r; });
      return m;
    }
    var have = { r: index(src.regs, dsRegRow), pr: index(src.prs, dsPrRow), io: index(src.io, dsIoRow) };
    var used = { r: {}, pr: {}, io: {} };
    progs.forEach(function (p) {
      var a = p.analysis;
      Object.keys(a.registers).forEach(function (n) {
        used.r['R[' + n + ']'] = have.r['R[' + n + ']'] ||
          { key: 'R[' + n + ']', name: 'R[' + n + (a.registers[n].label ? ':' + a.registers[n].label : '') + ']', cls: 'tok-reg', value: '', vcls: 'muted' };
      });
      Object.keys(a.posRegs).forEach(function (n) {
        used.pr['PR[' + n + ']'] = have.pr['PR[' + n + ']'] ||
          { key: 'PR[' + n + ']', name: 'PR[' + n + (a.posRegs[n].label ? ':' + a.posRegs[n].label : '') + ']', cls: 'tok-reg', value: '', vcls: 'muted' };
      });
      Object.keys(a.io).forEach(function (k) {
        var x = a.io[k];
        used.io[k] = have.io[k] ||
          { key: k, name: x.type + '[' + x.index + (x.label ? ':' + x.label : '') + ']', cls: 'tok-io', value: '', vcls: 'muted' };
      });
    });
    function sorted(m) {
      return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) {
        var ta = a.key.replace(/\[.*/, ''), tb = b.key.replace(/\[.*/, '');
        if (ta !== tb) return ta < tb ? -1 : 1;
        return parseInt(a.key.replace(/^\D+/, ''), 10) - parseInt(b.key.replace(/^\D+/, ''), 10);
      });
    }
    return [['Registers', sorted(used.r)], ['Position registers', sorted(used.pr)], ['I/O', sorted(used.io)]];
  }

  var DS_SEGS = [['used', 'Used'], ['r', 'R'], ['pr', 'PR'], ['io', 'I/O']];
  var dsRows = [];          // [{ el, key }] of the sidebar as last drawn
  var dsLastKeys = [];      // the keys last highlighted — re-applied after a redraw
  var dsDocKey = null;      // the open docs those keys were taken from

  /* A live R[n] value in the sidebar edits in place: click it, type, Enter
   * (or click away) to set it on the controller — writeRegValue asks first.
   * Escape, or leaving it unchanged, sends nothing. */
  function dsValueEditor(valEl, r) {
    valEl.classList.add('editable');
    valEl.title = 'Click to set ' + r.key + ' on the controller';
    valEl.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (valEl.querySelector('input')) return;
      var was = valEl.textContent;
      var inp = h('input', { type: 'text', class: 'ds-valin', value: was, maxlength: '16' });
      var settled = false;
      function finish(commit) {
        if (settled) return;
        settled = true;
        var v = inp.value.trim();
        if (!commit || v === was || v === '') { valEl.textContent = was; return; }
        inp.disabled = true;
        writeRegValue(r.reg, v, function () { renderDataSide(); });
      }
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      });
      inp.addEventListener('blur', function () { finish(true); });
      inp.addEventListener('dblclick', function (e) { e.stopPropagation(); });
      valEl.textContent = '';
      valEl.appendChild(inp);
      inp.focus();
      inp.select();
    });
  }

  /* Why a view is empty, in the terms of the file it comes from. */
  function dsEmptyText(seg) {
    if (seg === 'used') return 'This program uses no registers or I/O.';
    var r = state.robot;
    var f = seg === 'r' ? ['NUMREG.VA', 'registers'] : seg === 'pr' ? ['POSREG.VA', 'posregs'] : ['IOSTATE.DG', 'io'];
    if (state.server && robotLib()) {
      var v = valuesOf(f[1]);
      if (v.error) return 'Could not read ' + f[0] + ': ' + v.error;
      if (v.loading) return 'Reading ' + f[0] + ' from ' + r.ip + '…';
      return f[0] + ' on ' + r.ip + ' has nothing to list.';
    }
    if (isBackupLib(state.library)) return 'This backup has no ' + f[0] + '.';
    return state.library === LOCAL_LIB ? 'No controller data. Connect to a robot, or open a backup folder holding ' + f[0] + '.'
      : f[0] + ' has not been read for this library yet. Connect to ' + libLabel(state.library) + ' to read it.';
  }

  function renderDataSide() {
    var side = document.getElementById('dataside');
    if (!side) return;
    var show = state.tab === 'code' && !!state.showData && Object.keys(state.programs).length > 0;
    side.hidden = !show;
    dsRows = [];
    if (!show) { side.innerHTML = ''; return; }
    side.innerHTML = '';
    var seg = state.dataSeg || 'used';
    /* Connecting reads the registers but not I/O — the Robot tab reads that
     * on demand. The sidebar is a demand too: the first time it needs I/O
     * from a connected robot, read it (once; the result repaints this). */
    var r0 = state.robot;
    if ((seg === 'io' || seg === 'used') && state.server && robotLib() && !r0.error &&
        !r0.ioState && !r0.rawIO && !r0.ioLoading) loadRobotIO();
    var src = dataSources(seg);

    var segBar = h('div', { class: 'ds-seg', role: 'tablist' });
    DS_SEGS.forEach(function (s) {
      segBar.appendChild(h('button', {
        class: 'ds-segbtn' + (seg === s[0] ? ' on' : ''), role: 'tab', text: s[1],
        'aria-selected': seg === s[0] ? 'true' : 'false',
        title: s[0] === 'used' ? 'Only what the open program uses' : 'Everything the controller has',
        onclick: function () { state.dataSeg = s[0]; savePrefs(); renderDataSide(); }
      }));
    });
    side.appendChild(segBar);

    var filter = h('input', { type: 'search', class: 'ds-filter', placeholder: 'Filter' });
    filter.value = state.dataFilter.side || '';
    side.appendChild(filter);

    var groups = seg === 'used' ? dsUsedGroups(src)
      : seg === 'r' ? [[null, src.regs.map(dsRegRow)]]
      : seg === 'pr' ? [[null, src.prs.map(dsPrRow)]]
      : [[null, src.io.map(dsIoRow)]];

    // I/O is the one table connecting does not read: its own button, the
    // Robot tab's wording, re-reading IOSTATE.DG alone
    if (seg === 'io' && state.server && robotLib()) {
      var haveIO = !!(r0.ioState || r0.rawIO);
      var readBtn = h('button', {
        class: 'btn subtle',
        text: r0.ioLoading ? 'Reading…' : haveIO ? 'Refresh from robot' : 'Read from robot',
        title: 'Read IOSTATE.DG from ' + r0.ip,
        onclick: function () { loadRobotIO(); renderDataSide(); }
      });
      readBtn.disabled = !!r0.ioLoading;
      side.appendChild(h('div', { class: 'ds-read' }, [readBtn]));
    }

    var list = h('div', { class: 'ds-list mono' });
    var any = false;
    groups.forEach(function (g) {
      if (!g[1].length) return;
      any = true;
      var head = g[0] ? h('div', { class: 'ds-grp', text: g[0] }) : null;
      if (head) list.appendChild(head);
      g[1].forEach(function (r) {
        var el = h('div', { class: 'ds-row' + (r.wrap ? ' wrap' : ''), title: r.name + (r.value ? ' = ' + r.value : '') + '\nDouble-click to cross-reference' }, [
          h('span', { class: 'ds-name ' + r.cls, text: r.name }),
          h('span', { class: 'ds-val ' + r.vcls, text: r.value })
        ]);
        el.addEventListener('dblclick', function () { crossRefToken(r.key); });
        if (r.reg !== undefined && canWriteRegs()) dsValueEditor(el.lastChild, r);
        el._text = (r.name + ' ' + r.value).toLowerCase();
        el._head = head;
        list.appendChild(el);
        dsRows.push({ el: el, key: r.key });
      });
    });
    if (!any) list.appendChild(h('p', { class: 'muted ds-empty', text: dsEmptyText(seg) }));
    side.appendChild(list);

    function applyFilter() {
      var q = filter.value.trim().toLowerCase();
      var heads = [];
      dsRows.forEach(function (r) {
        var vis = !q || r.el._text.indexOf(q) !== -1;
        r.el.style.display = vis ? '' : 'none';
        if (vis && r.el._head && heads.indexOf(r.el._head) === -1) heads.push(r.el._head);
      });
      list.querySelectorAll('.ds-grp').forEach(function (hd) { hd.style.display = heads.indexOf(hd) !== -1 ? '' : 'none'; });
    }
    filter.addEventListener('input', function () { state.dataFilter.side = filter.value; applyFilter(); });
    applyFilter();

    var foot = h('div', { class: 'ds-foot' }, [
      h('span', { class: 'muted', text: src.source || 'no controller data' })
    ]);
    if (state.server && robotLib()) {
      foot.appendChild(h('button', {
        class: 'btn subtle', text: 'Refresh', title: 'Re-read registers, PRs and I/O from ' + state.robot.ip,
        onclick: function () {
          loadRobotRegisters(); loadRobotPosregs(); loadRobotIO();
          readRefFromRobot(undefined, { quiet: true });
          toast('Re-reading from ' + state.robot.ip + '…', 2500);
        }
      }));
    }
    side.appendChild(foot);
    // a highlight belongs to a line of the program it came from
    var docKey = state.active.left + '|' + state.active.right;
    if (docKey !== dsDocKey) { dsDocKey = docKey; dsLastKeys = []; }
    markDataSide(dsLastKeys, true);
  }

  /* Highlight the rows a line mentions. Takes a line of TP text (any
   * listing form — the analyzer's regexes ignore line numbers and ';') or,
   * internally, the keys themselves. */
  function lineDataKeys(text) {
    var a = A.analyzeProgram({ lines: [{ text: text || '', comment: null, num: 0 }] });
    return Object.keys(a.registers).map(function (n) { return 'R[' + n + ']'; })
      .concat(Object.keys(a.posRegs).map(function (n) { return 'PR[' + n + ']'; }))
      .concat(Object.keys(a.io));
  }

  function markDataSide(keys, quiet) {
    dsLastKeys = keys || [];
    var first = null;
    dsRows.forEach(function (r) {
      var hit = dsLastKeys.indexOf(r.key) !== -1;
      r.el.classList.toggle('hit', hit);
      if (hit && !first) first = r.el;
    });
    if (first && !quiet) first.scrollIntoView({ block: 'nearest' });
  }

  function markDataLine(text) {
    if (!state.showData) return;
    markDataSide(lineDataKeys(text));
  }

  function progSelect(value, onchange) {
    var sel = h('select', { class: 'prog-select' });
    Object.keys(state.programs).sort().forEach(function (n) {
      var o = h('option', { value: n, text: n });
      if (n === value) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () { onchange(sel.value); });
    return sel;
  }

  /* Side by side: two independent code panes.
   *
   * Each half is its own scroller. The pane itself stops scrolling and the
   * two code boxes scroll instead, so one program can sit on line 40 while
   * the other sits on line 400. Before this the pane was the only scroller,
   * which dragged both halves along together and meant scrolling well past
   * the end of the shorter program to reach the bottom of the longer one.
   *
   * Sync scroll puts that lockstep back deliberately, for the case where it
   * IS what you want: two versions of the same program. It mirrors pixels
   * rather than lines, which comes to the same thing — both halves take
   * their font-size from --code-size, so the line heights always match. */
  function renderSplit(pane) {
    pane.classList.add('splitting');

    var boxes = [];
    var echo = null;   // the half whose next scroll event we caused ourselves

    function mirror(src, dst) {
      var wasTop = dst.scrollTop, wasLeft = dst.scrollLeft;
      if (wasTop === src.scrollTop && wasLeft === src.scrollLeft) return;
      echo = dst;
      dst.scrollTop = src.scrollTop;
      dst.scrollLeft = src.scrollLeft;
      /* Writing scrollTop clamps immediately and reads back clamped, so this
       * tells us whether the write actually moved anything. One that didn't
       * — dst already sitting at the end of the shorter program — fires no
       * scroll event, so there is no echo waiting to be swallowed. */
      if (dst.scrollTop === wasTop && dst.scrollLeft === wasLeft) echo = null;
    }

    function onScroll(ev) {
      var src = ev.currentTarget;
      /* Mirroring dst makes dst fire a scroll event of its own. Swallow that
       * one echo rather than mirroring it back: the round trip would drag src
       * to wherever dst landed, and when dst holds the shorter program that
       * means the longer half can never scroll past the shorter one's last
       * line. This is also why the guard is one specific element and not a
       * timer or a rAF — nothing has to fire for it to be released. */
      if (src === echo) { echo = null; return; }
      echo = null;
      if (!state.syncSplit || boxes.length < 2) return;
      mirror(src, src === boxes[0] ? boxes[1] : boxes[0]);
    }

    var cb = h('input', { type: 'checkbox' });
    cb.checked = state.syncSplit;
    cb.addEventListener('change', function () {
      state.syncSplit = cb.checked;
      savePrefs();
      /* Snap into line the moment it is ticked, taking the left half as the
       * reference. No render() — that would rebuild both boxes and throw
       * away wherever you had scrolled to. */
      if (state.syncSplit && boxes.length === 2) mirror(boxes[0], boxes[1]);
    });
    var syncLabel = h('label', {
      class: 'sync-toggle',
      title: 'Scroll both halves together, line for line — for two versions of the same program. Off by default: two different programs read better when each half moves on its own.'
    }, [cb]);
    syncLabel.appendChild(document.createTextNode(' Sync scroll'));

    var bothProgs = docIsProg(state.active.left) && docIsProg(state.active.right);
    /* No header row: it only held a how-to line, Sync scroll and Close
     * split, and the split closes itself once the last tab is dragged back
     * left. Sync scroll sits in the right strip, beside the sidebar toggle,
     * so the code gets the height. */
    var stripExtra = bothProgs && !anyEditSide() ? syncLabel : null;

    /* A failed send renders its banner here too — without this, a rejected
     * translation after "Save + send" from a split half reported nothing. */
    var ub = uploadBanner(docProg(state.active.left)) || uploadBanner(docProg(state.active.right));
    if (ub) pane.appendChild(ub);

    var wrap = h('div', { class: 'split-wrap' });
    wrap.style.setProperty('--split-l', (state.splitPct || 50) + '%');
    [['left', state.active.left], ['right', state.active.right]].forEach(function (side) {
      var id = side[1];
      var col = h('div', { class: 'code-pane ' + side[0], 'data-side': side[0] });
      col.appendChild(renderDocTabs(side[0], side[0] === 'right' ? stripExtra : null));
      if (!id) {
        col.appendChild(h('p', { class: 'muted', text: 'Nothing on this side \u2014 drag a tab over from the other half.' }));
        wrap.appendChild(col);
        return;
      }
      if (docIsProg(id)) {
        var name = docProg(id);
        var p = state.programs[name];

        // this half is being edited — the other half stays a live reference
        if (p && state.editSides[side[0]]) {
          var ed = buildEditorCore(p, { side: side[0] });
          col.classList.add('editing');
          col.appendChild(h('div', { class: 'pane-head' }, [
            h('span', { class: 'title mono', text: 'Editing ' + name }),
            ed.status,
            h('span', { style: 'flex:1' }),
            TPS ? ed.snipWrap : null,
            TPS ? h('button', {
              class: 'btn', text: 'Renumber',
              title: 'Number the /MN rows 1, 2, 3… after inserting or deleting lines by hand',
              onclick: function () { ed.ta.value = TPS.renumber(ed.ta.value); ed.paint(); ed.ta.focus(); }
            }) : null,
            h('button', { class: 'btn primary', text: 'Save', title: 'Save to library — re-parses and re-runs every check', onclick: function () { ed.save(false); } }),
            (p.origin.type === 'dir' && state.server)
              ? h('button', { class: 'btn', text: 'Save + disk', title: 'Save to library and to ' + p.origin.path, onclick: function () { ed.save(true); } })
              : null,
            (state.server && state.robot.ip)
              ? h('button', { class: 'btn', text: 'Save & Upload', title: 'Save and FTP to ' + state.robot.ip + ' with snapshot + verify + auto-restore (Ctrl+Shift+F)', onclick: ed.saveAndSend })
              : null,
            h('button', {
              class: 'btn', text: 'Save as copy',
              title: 'Save what is in the editor as a NEW program and carry on editing that — ' + name + ' goes back to its last saved version',
              onclick: ed.saveCopy
            }),
            h('button', {
              class: 'btn subtle', text: 'Cancel',
              onclick: function () {
                if (progDirty(name) && !confirm('Discard your changes to ' + name + '?')) return;
                state.editSides[side[0]] = false;
                delete state.editDrafts[name];
                render();
              }
            })
          ]));
          var editCheck = editRobotCheck(p);
          if (editCheck) col.appendChild(editCheck);
          col.appendChild(ed.el);
          col.appendChild(ed.statusBar);
          col.appendChild(ed.problems);
          wrap.appendChild(col);
          ed.ta.focus();
          ed.renderStatus();
          return;
        }

        col.appendChild(h('div', { class: 'pane-head' }, [issuesBadge(p), h('span', { style: 'flex:1' })]
          .concat(progActions(p, [
            bothProgs ? h('button', {
              class: 'btn', text: 'Compare A\u2194B', title: 'Diff these two programs in the Compare tab',
              onclick: function () { state.pair = { a: docProg(state.active.left), b: docProg(state.active.right) }; state.tab = 'compare'; render(); }
            }) : null
          ]))));
        if (p) {
          var box = buildCodeBox(p);
          box.addEventListener('scroll', onScroll);
          boxes.push(box);
          col.appendChild(box);
        } else {
          col.appendChild(h('p', { class: 'muted', text: 'no program' }));
        }
      }
      wrap.appendChild(col);
    });

    /* The handle between the halves: drag to resize, double-click to reset.
     * The ratio lives in --split-l on the wrap and is saved with the prefs. */
    var divider = h('div', {
      class: 'split-divider', title: 'Drag to resize · double-click for 50/50',
      role: 'separator', 'aria-orientation': 'vertical'
    });
    divider.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      divider.setPointerCapture(e.pointerId);
      var r = wrap.getBoundingClientRect();
      function move(ev) {
        var pct = ((ev.clientX - r.left) / r.width) * 100;
        state.splitPct = Math.round(Math.max(20, Math.min(80, pct)) * 10) / 10;
        wrap.style.setProperty('--split-l', state.splitPct + '%');
      }
      function up() {
        divider.removeEventListener('pointermove', move);
        divider.removeEventListener('pointerup', up);
        savePrefs();
      }
      divider.addEventListener('pointermove', move);
      divider.addEventListener('pointerup', up);
    });
    divider.addEventListener('dblclick', function () {
      state.splitPct = 50;
      wrap.style.setProperty('--split-l', '50%');
      savePrefs();
    });
    wrap.insertBefore(divider, wrap.children[1]);
    pane.appendChild(wrap);
  }

  /* The program toolbar's buttons, shared by the single view and each split
   * half so they read the same in both: Edit first, then what the view
   * adds (`extra`), then the robot, export and remove. */
  function progActions(p, extra) {
    var name = p.parsed.name;
    return [
      h('button', { class: 'btn', text: 'Edit', title: 'Edit ' + name + ' in place (Ctrl+Shift+S)', onclick: function () { beginEdit(name); render(); } })
    ].concat(extra || [], [
      (state.server && state.robot.ip) ? h('button', {
        class: 'btn', text: 'Send to robot',
        title: 'Upload ' + name + '.LS to ' + state.robot.ip + ' over FTP (snapshot + verify + auto-restore on failure)',
        onclick: function () {
          if (!confirm('Send ' + name + '.LS to robot ' + state.robot.ip + ' over FTP?\n\nThe current version on the robot is snapshotted first. If the controller rejects the translation, that snapshot is restored automatically.')) return;
          sendToRobot(name, p.source, function () { render(); });
        }
      }) : null,
      h('button', {
        class: 'btn', text: 'Save as copy',
        title: 'Copy ' + name + ' into the library under a new name — ' + name + ' is left alone, here and on the robot',
        onclick: function () {
          var made = saveAsCopy(name, p.source);
          if (!made) return;
          state.selected = made;
          render();
          toast(made + ' copied from ' + name + ' — library only, on no robot until you send it.', 7000);
        }
      }),
      (state.server && state.robot.ip && onRobotList(name)) ? h('button', {
        class: 'btn danger', text: 'Delete on robot',
        title: 'Delete ' + name + ' from ' + state.robot.ip + ' (snapshot to backups\\pre-delete first; library copy kept)',
        onclick: function () { deleteOnRobot(name); }
      }) : null,
      h('button', { class: 'btn subtle', text: 'Export .LS', onclick: function () { exportProgram(p); } }),
      h('button', {
        class: 'btn subtle', text: 'Remove',
        title: 'Remove ' + name + ' from the library (files on disk are untouched)',
        onclick: function () {
          if (confirm('Remove ' + name + ' from the library? (Your original file is untouched.)')) removeProgram(name);
        }
      })
    ]);
  }

  /* "N issues" — click for the Checks tab filtered to this program. */
  function issuesBadge(p) {
    var name = p.parsed.name;
    var n = findingsFor(name).length;
    if (!n) return null;
    return h('span', {
      class: 'badge warn', text: n + ' issue' + (n > 1 ? 's' : ''),
      style: 'cursor:pointer',
      title: 'Marked in the gutter, line ' + flaggedLines(name).join(', ') + '. Click for the Checks tab, filtered to this program.',
      onclick: function () { state.checksProg = name; state.tab = 'checks'; render(); }
    });
  }

  function renderCode(pane) {
    syncDocs();
    if (state.docs.right.length) return renderSplit(pane);   // strips render per half
    pane.appendChild(renderDocTabs('left'));

    if (!docValid(state.active.left)) return;

    var p = state.programs[docProg(state.active.left)];
    if (!p) return;

    if (state.editing) return renderEditor(pane, p);

    /* Same buttons, same order, same style as a split half (progActions):
     * only the program's name and comment, which the split's tabs and
     * width leave out, are extra here. */
    var bar = h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: p.parsed.name }),
      p.parsed.attrs.COMMENT ? h('span', { class: 'muted', text: p.parsed.attrs.COMMENT }) : null,
      issuesBadge(p),
      h('span', { style: 'flex:1' }),
      codeSizeControl()
    ].concat(progActions(p, [
      SK ? pathToggle(function () { render(); }) : null,
      h('button', {
        class: 'btn', text: 'Side-by-side', title: 'Open a second program next to this one (or drag its tab off the strip)',
        onclick: function () {
          var others = state.docs.left.filter(function (d) { return d !== state.active.left; });
          if (!others.length) { toast('Open another program first — then drag its tab off the strip.'); return; }
          moveDoc(others[others.length - 1], 'right');
          render();
        }
      })
    ])));
    pane.appendChild(bar);
    pane.classList.add('viewing');   // toolbar stays put, the code scrolls (as in a split half)
    var banner = uploadBanner(p.parsed.name);
    if (banner) pane.appendChild(banner);
    var cb = buildCodeBox(p);
    if (SK && state.pathOpen) {
      var pp = pathPanel(p, {
        // a draft left from the editor is what the run is of, saved or not
        getText: function () { return state.editDrafts[p.parsed.name] !== undefined ? state.editDrafts[p.parsed.name] : null; },
        reveal: function (line, o) {
          var old = cb.querySelector('.cline.path-cur');
          if (old) old.classList.remove('path-cur', 'path-at');
          var el = line === null ? null : cb.querySelector('.cline[data-line="' + line + '"]');
          if (!el) return;
          el.classList.add('path-cur');
          if (o && o.at) el.classList.add('path-at');   // the arm is at this line's point: the pendant's @
          if (o && o.scroll) el.scrollIntoView({ block: 'nearest' });
        }
      });
      cb.__pathLine = pp.followLine;
      pane.appendChild(pp.el);
    }
    pane.appendChild(cb);
  }

  /* The one live editor (full-page or a split half). Dirty means the text no
   * longer matches what was loaded — the guards below only interrupt for
   * changes that would actually be lost. */
  var liveEditors = [];

  function anyEditSide() { return state.editSides.left || state.editSides.right; }

  function editorDirty() {
    liveEditors = liveEditors.filter(function (e) { return e.ta.isConnected; });
    if (liveEditors.some(function (e) { return !sameEditText(e.ta.value, e.source); })) return true;
    // editors may not be on screen (another tab is) — drafts still count
    return Object.keys(state.editDrafts).some(progDirty);
  }

  /* A program was renamed by editing its /PROG header — every open doc
   * reference follows it. */
  function renameDocRefs(oldId, newId) {
    ['left', 'right'].forEach(function (pn) {
      state.docs[pn] = state.docs[pn].map(function (d) { return d === oldId ? newId : d; })
        .filter(function (d, i, arr) { return arr.indexOf(d) === i; });
      if (state.active[pn] === oldId) state.active[pn] = newId;
    });
  }

  /* The editor itself — textarea, highlight overlay, save/send logic — shared
   * by the full-page editor and a split half. opts.side ('left'|'right') means
   * it lives in that half of a side-by-side view. */
  /* ---- the dictionary this robot actually speaks ----
   * The shipped tpshapes.js answers "have my robots used this form" out of
   * the corpus it was MINED from, which is not this shop's robot — so a
   * perfectly ordinary line like OVERRIDE=100% read as novel just because
   * no backup in the build happened to contain one. The library on screen is
   * folded in on top: a form the robot's own programs use is not novel,
   * whatever my backups hold. It only ever ADDS forms, so this can turn a
   * dotted line off and never on, and it cannot touch grammar errors.
   *
   * The program being edited is left out — otherwise every line in it would
   * vouch for itself and the check would have nothing to say about the one
   * program you are looking at. (Its own saved copy is what gets excluded;
   * a line you just typed was never in the library anyway.)
   *
   * Cached, because checkSource runs on every repaint and mining a 77
   * program library per keystroke is not free. The key carries each
   * program's name and length, so a save re-mines and a keystroke does not. */
  var dictCache = { key: null, dict: null };

  function robotDict(exclude) {
    if (!TPS) return TP_DICT;
    var names = Object.keys(state.programs).sort();
    var key = exclude + '|';
    for (var i = 0; i < names.length; i++) {
      key += names[i] + ':' + String(state.programs[names[i]].source || '').length + ';';
    }
    if (dictCache.key === key) return dictCache.dict;

    var shapes = {};
    if (TP_DICT && TP_DICT.shapes) {
      Object.keys(TP_DICT.shapes).forEach(function (k) { shapes[k] = TP_DICT.shapes[k]; });
    }
    var mined = 0;
    names.forEach(function (name) {
      if (name === exclude) return;
      var parsed = state.programs[name].parsed;
      if (!parsed || !parsed.lines) return;
      parsed.lines.forEach(function (line) {
        if (line.comment !== null) return;
        var t = (line.motion ? line.motion + ' ' : '') + line.text;
        var k = TPS.normalize(t);
        if (!k) return;
        // a fresh array either way: TP_DICT's own rows are shared and must
        // not grow counts from a library that gets swapped out under them
        shapes[k] = shapes[k] ? [shapes[k][0] + 1, shapes[k][1]] : [1, t];
        mined++;
      });
    });
    dictCache = { key: key, dict: { built: 'library', programs: names.length, lines: mined, shapes: shapes } };
    return dictCache.dict;
  }

  function buildEditorCore(p, opts) {
    opts = opts || {};
    var oldName = p.parsed.name;
    var status = h('span', { class: 'muted' });

    var ta = h('textarea', {
      class: 'editor', spellcheck: 'false', wrap: 'off',
      autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off'
    });
    /* Unsaved text survives leaving the Code tab: the draft lives in state
     * and the editor reopens with it. Saving or an explicit discard clears
     * it — switching tabs never does. */
    ta.value = (state.editDrafts[oldName] !== undefined) ? state.editDrafts[oldName] : p.source;

    /* Syntax highlighting in a plain textarea: a <pre> holding the coloured
     * copy sits directly behind transparent text, with identical metrics, and
     * follows the textarea's scroll. Editing stays completely native. */
    var hl = h('pre', { class: 'editor-hl', 'aria-hidden': 'true' });
    var colLayer = h('div', { class: 'editor-colsel', 'aria-hidden': 'true' });
    var editorWrap = h('div', { class: 'editor-wrap' }, [hl, colLayer, ta]);
    var repaintQueued = false;

    /* ---- syntax check ----
     * Every repaint re-checks the whole listing (a few hundred lines is
     * nothing) and marks the rows in the overlay: a wavy underline for what
     * the controller will refuse, a dotted one for a form no robot in the
     * dictionary uses. The strip under the editor explains the row the caret
     * is on; the list jumps to any of them. */
    var issues = [], byRow = {};
    var statusBar = h('div', { class: 'editor-status' });
    var problems = h('div', { class: 'editor-problems' });
    problems.hidden = true;

    function paint() {
      var rows = ta.value.split('\n');
      issues = TPS ? TPS.checkSource(ta.value, robotDict(oldName)) : [];
      byRow = {};
      issues.forEach(function (iss) {
        iss.rows.forEach(function (r) { if (!byRow[r] || iss.level === 'error') byRow[r] = iss; });
      });
      hlRows = rows.map(function (raw, i) {
        var html = highlightSourceLine(raw);
        var iss = byRow[i];
        return iss ? '<span class="' + (iss.level === 'error' ? 'ln-err' : 'ln-unk') + '">' + html + '</span>' : html;
      });
      drawHl();
      syncScroll();
      renderStatus();
    }
    /* The row the program path is on (the Code tab's Path panel) is marked in
     * the coloured copy, so no typed text moves and the caret is not touched;
     * `ln-at` adds the pendant's @ (in the padding, so no glyph moves) when
     * the arm is at that line's point. */
    var hlRows = [], pathRow = -1, pathAt = false;
    function drawHl() {
      // the trailing newline keeps the last line scrollable in step with the textarea
      hl.innerHTML = hlRows.map(function (html, i) {
        return i === pathRow ? '<span class="ln-path' + (pathAt ? ' ln-at' : '') + '">' + html + '</span>' : html;
      }).join('\n') + '\n';
    }
    function markRow(row, o) {
      pathRow = row;
      pathAt = !!(o && o.at);
      drawHl();
      if (row < 0 || !ta.isConnected || (o && o.scroll === false)) return;
      var m = colMetrics(), top = m.padT + row * m.lh;
      if (top < ta.scrollTop + m.lh || top > ta.scrollTop + ta.clientHeight - 2 * m.lh) {
        ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
      }
      syncScroll();
    }
    /* The overlay must have EXACTLY the textarea's client box. The textarea
     * carries scrollbars and the overlay does not, so with inset:0 the
     * overlay's scroll range comes up one scrollbar short on each axis — at
     * full right/bottom scroll the colored copy lags the caret by ~15px,
     * which reads as "the cursor doesn't line up" in a non-maximized
     * window where long lines force the horizontal scrollbar. */
    function sizeOverlay() {
      var w = ta.clientWidth + 'px', hgt = ta.clientHeight + 'px';
      if (hl.style.width !== w) { hl.style.width = w; colLayer.style.width = w; }
      if (hl.style.height !== hgt) { hl.style.height = hgt; colLayer.style.height = hgt; }
    }
    function syncScroll() {
      sizeOverlay();
      hl.scrollTop = ta.scrollTop;
      hl.scrollLeft = ta.scrollLeft;
      scrollCol();
    }
    if (window.ResizeObserver) new ResizeObserver(syncScroll).observe(ta);

    /* ---- column (rectangular) selection ----
     * Alt+drag, or Alt+Shift+arrows from the caret, selects a column across
     * rows — Notepad++'s column mode. Typing, Backspace, Delete, Tab and
     * Ctrl+X/C/V then act on every row at once; a column copy pasted back
     * into the plain editor lands as a column at the caret. The rect is drawn
     * in its own layer between the coloured copy and the textarea, and the
     * native selection is collapsed to the rect's head so the caret blinks
     * there. Text changes go through execCommand('insertText') so the
     * textarea's own undo stack keeps working (Ctrl+Z undoes a column edit). */
    var colInner = h('div');
    colLayer.appendChild(colInner);
    colLayer.hidden = true;
    var colRect = null;        // { r0, c0, r1, c1 }: anchor (r0,c0) → head (r1,c1), not ordered
    var colClip = null;        // text of the last column copy — pasting it pastes a column
    var applyingCol = false;   // our own execCommand is firing 'input'

    function colMetrics() {
      var cs = getComputedStyle(ta);
      var cv = colMetrics.cv || (colMetrics.cv = document.createElement('canvas'));
      var ctx = cv.getContext('2d');
      ctx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      return {
        cw: ctx.measureText('0000000000').width / 10,
        lh: parseFloat(cs.lineHeight) || 20,
        padL: parseFloat(cs.paddingLeft) || 0,
        padT: parseFloat(cs.paddingTop) || 0
      };
    }
    function scrollCol() {
      if (colRect) colInner.style.transform = 'translate(' + (-ta.scrollLeft) + 'px,' + (-ta.scrollTop) + 'px)';
    }
    function drawCol() {
      colInner.innerHTML = '';
      colLayer.hidden = !colRect;
      if (!colRect) return;
      var m = colMetrics(), r = ColSel.normalise(colRect);
      var w = (r.c1 - r.c0) * m.cw;
      for (var i = r.r0; i <= r.r1; i++) {
        var d = document.createElement('div');
        d.className = w ? 'cs-box' : 'cs-caret';
        d.style.left = (m.padL + r.c0 * m.cw) + 'px';
        d.style.top = (m.padT + i * m.lh) + 'px';
        d.style.width = (w || 2) + 'px';
        d.style.height = m.lh + 'px';
        colInner.appendChild(d);
      }
      scrollCol();
    }
    function setCol(rect) {
      colRect = rect;
      var pos = ColSel.toPos(ta.value, rect.r1, rect.c1);
      ta.setSelectionRange(pos, pos);
      drawCol();
      renderStatus();
    }
    function exitCol() {
      if (!colRect) return;
      colRect = null;
      drawCol();
      renderStatus();
    }
    /* Replace the whole text through the editing command so the change is
     * one native undo step; fall back to a plain assignment where the
     * command is refused (that loses the undo history, nothing else). */
    function applyCol(res) {
      var st = ta.scrollTop, sl = ta.scrollLeft, ok = false;
      applyingCol = true;
      ta.focus();
      ta.setSelectionRange(0, ta.value.length);
      try { ok = document.execCommand('insertText', false, res.text); } catch (e) { ok = false; }
      if (!ok || ta.value !== res.text) ta.value = res.text;
      applyingCol = false;
      ta.scrollTop = st;
      ta.scrollLeft = sl;
      state.editDrafts[oldName] = ta.value;
      setCol(res.rect);
      paint();
    }
    function mouseRC(e) {
      var m = colMetrics(), b = ta.getBoundingClientRect();
      var rows = ta.value.split('\n').length;
      var row = Math.floor((e.clientY - b.top + ta.scrollTop - m.padT) / m.lh);
      var col = Math.round((e.clientX - b.left + ta.scrollLeft - m.padL) / m.cw);
      return { row: Math.max(0, Math.min(rows - 1, row)), col: Math.max(0, col) };
    }
    function moveHead(d) {
      var rows = ta.value.split('\n').length;
      setCol({
        r0: colRect.r0, c0: colRect.c0,
        r1: Math.max(0, Math.min(rows - 1, colRect.r1 + d[0])),
        c1: Math.max(0, colRect.c1 + d[1])
      });
    }
    /* Ctrl+click a CALL/RUN target to open that program — the same gesture
     * as the viewer (a plain click in a textarea places the caret). This editor's text is already its draft, so it stays open in
     * edit mode, changes and all. Holding Ctrl over a target shows the
     * pointer and names it. */
    function callAt(rc) {
      var txt = ta.value.split('\n')[rc.row] || '';
      if (/^\s*(\d+:)?\s*!/.test(txt)) return null;   // a comment line
      // blank bracket contents at the same width: DI[5:Run Task] is no RUN
      var bare = txt.replace(/\[[^\]]*\]/g, function (m) { return '[' + new Array(m.length - 1).join(' ') + ']'; });
      var re = /\b(CALL|RUN)\s+([A-Za-z_][A-Za-z0-9_]*)/g, m;
      while ((m = re.exec(bare)) !== null) {
        if (rc.col >= m.index && rc.col <= m.index + m[0].length) return m[2].toUpperCase();
      }
      return null;
    }
    function openCalled(name) {
      if (!state.programs[name]) { toast(name + ' is not in the library.'); return; }
      var id = 'P:' + name;
      // from the right half, a program not open anywhere opens beside it
      if (opts.side === 'right' && !paneOf(id)) { openDoc(id, true, 'right'); render(); }
      else activateDoc(id);
    }
    /* Ctrl+click a jump's LBL[n] (JMP, IF…JMP, SELECT…JMP) to go to the
     * LBL[n] line in this text — the live draft, so a label you just
     * typed counts. The definition itself is not a link. */
    function lblAt(rc) {
      var rows = ta.value.split('\n'), txt = rows[rc.row] || '';
      if (/^\s*(\d+:)?\s*!/.test(txt)) return null;
      var re = /LBL\[\s*(\d+)[^\]]*\]/g, m;
      while ((m = re.exec(txt)) !== null) {
        if (rc.col < m.index || rc.col > m.index + m[0].length) continue;
        var n = String(+m[1]);
        var def = new RegExp('^\\s*\\d+:\\s*LBL\\[\\s*0*' + n + '\\s*[:\\]]');
        if (def.test(txt)) return null;
        for (var i = 0; i < rows.length; i++) if (def.test(rows[i])) return { n: n, row: i };
        return { n: n, row: -1 };
      }
      return null;
    }
    /* The textarea's own title is the only tooltip the editor can show: the
     * coloured copy underneath carries one per token, but the textarea takes
     * the mouse. Written only on change — rewriting the attribute on every
     * move restarts the browser's tooltip delay and it never appears. */
    var taTitle = null;
    function setTaTitle(t) {
      if (t === taTitle) return;
      taTitle = t;
      if (t) ta.title = t; else ta.removeAttribute('title');
    }
    function setCallHover(name, lbl) {
      ta.classList.toggle('call-link', !!(name || lbl));
      setTaTitle(name ? 'Ctrl+click to open ' + name
               : lbl ? 'Ctrl+click to go to LBL[' + lbl.n + ']' + (lbl.row < 0 ? ' (not defined here)' : '')
               : null);
    }
    // hovering R[n] / PR[n] shows the value the active library holds for it
    function setItemHover(e) {
      var hv = state.itemHover, tip = null;
      if (hv) {
        var rc = mouseRC(e), it = itemAt(ta.value.split('\n')[rc.row] || '', rc.col);
        if (it && (it.type === 'PR' || it.type === 'R')) tip = (it.type === 'PR' ? hv.pr : hv.r)[it.idx] || null;
      }
      setTaTitle(tip);
    }
    ta.addEventListener('mousemove', function (e) {
      if (e.buttons & 1) updatePos();                 // drag-selecting: Sel counts live
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        var rc = mouseRC(e), called = callAt(rc);
        setCallHover(called, called ? null : lblAt(rc));
      } else {
        ta.classList.remove('call-link');
        setItemHover(e);
      }
    });
    ta.addEventListener('keyup', function (e) { if (e.key === 'Control' || e.key === 'Meta') setCallHover(null); });
    ta.addEventListener('mouseleave', function () { setCallHover(null); });
    ta.addEventListener('mousedown', function (e) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.button === 0) {
        var rc = mouseRC(e), called = callAt(rc);
        if (called) { e.preventDefault(); setCallHover(null); openCalled(called); return; }
        var lbl = lblAt(rc);
        if (lbl) {
          e.preventDefault();
          setCallHover(null);
          if (lbl.row < 0) toast('LBL[' + lbl.n + '] is not defined in this program.');
          else gotoRow(lbl.row);
        }
      }
    });

    ta.addEventListener('mousedown', function (e) {
      if (!e.altKey || e.button !== 0) { exitCol(); return; }
      e.preventDefault();          // no native drag-selection under the column
      var rc = mouseRC(e);         // before focus(): focusing may scroll the box
      ta.focus();
      // Shift+Alt+click extends the column (or starts one from the caret)
      var anchor = (e.shiftKey && colRect) ? { row: colRect.r0, col: colRect.c0 }
                 : e.shiftKey ? ColSel.toRowCol(ta.value, ta.selectionStart) : rc;
      setCol({ r0: anchor.row, c0: anchor.col, r1: rc.row, c1: rc.col });
      function move(ev) { var p = mouseRC(ev); setCol({ r0: anchor.row, c0: anchor.col, r1: p.row, c1: p.col }); }
      function up() { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); }
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    // Chrome hands focus to its menu bar when Alt is released on its own —
    // which is exactly what happens after every Alt+drag
    ta.addEventListener('keyup', function (e) { if (e.key === 'Alt') e.preventDefault(); });
    ta.addEventListener('keydown', function (e) {
      var ctrl = e.ctrlKey || e.metaKey;
      if (e.key === 'Alt') { e.preventDefault(); return; }
      var arrow = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
      if (!colRect) {
        if (arrow && e.altKey && e.shiftKey) {
          e.preventDefault();
          var rc = ColSel.toRowCol(ta.value, ta.selectionStart);
          colRect = { r0: rc.row, c0: rc.col, r1: rc.row, c1: rc.col };
          moveHead(arrow);
        }
        return;
      }
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Meta' || e.key === 'CapsLock') return;
      if (e.key === 'Escape') { e.preventDefault(); exitCol(); return; }
      if (arrow) {
        if (e.shiftKey) { e.preventDefault(); moveHead(arrow); } else exitCol();   // the caret is at the head already
        return;
      }
      if (e.key === 'Home' || e.key === 'End') {
        if (!e.shiftKey) { exitCol(); return; }
        e.preventDefault();
        var rows = ta.value.split('\n'), r = ColSel.normalise(colRect), max = 0;
        for (var i = r.r0; i <= r.r1; i++) max = Math.max(max, (rows[i] || '').length);
        setCol({ r0: colRect.r0, c0: colRect.c0, r1: colRect.r1, c1: e.key === 'Home' ? 0 : max });
        return;
      }
      if (ctrl && !(e.altKey && e.key.length === 1)) {      // AltGr characters are typed below
        var k = e.key.toLowerCase();
        if (k === 'c' || k === 'x') {
          // the native copy/cut must run so the 'copy'/'cut' event fires
          // (that is where the block replaces the clipboard text) — it does
          // not fire over an empty selection, so select one character first
          var p = ta.selectionStart;
          if (p < ta.value.length) ta.setSelectionRange(p, p + 1);
          else if (p > 0) ta.setSelectionRange(p - 1, p);
          return;
        }
        if (k === 'v') return;                             // the paste handler takes it
        exitCol();                                         // undo, select all, find… — plain editor again
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        applyCol(ColSel.erase(ta.value, colRect, e.key === 'Backspace' ? -1 : 1));
        return;
      }
      if (e.key === 'Enter' || e.key === 'PageUp' || e.key === 'PageDown') { exitCol(); return; }
      if (e.key === 'Tab') { e.preventDefault(); applyCol(ColSel.replace(ta.value, colRect, '\t')); return; }
      if (e.key.length === 1) { e.preventDefault(); applyCol(ColSel.replace(ta.value, colRect, e.key)); }
    });
    function onCopy(e) {
      if (!colRect || !e.clipboardData) return;
      var rect = colRect;
      colClip = ColSel.extract(ta.value, rect);
      e.clipboardData.setData('text/plain', colClip);
      e.preventDefault();
      setCol(rect);                                        // back to the collapsed head
      // the deletion is an editing command of its own — not inside the clipboard event
      if (e.type === 'cut') setTimeout(function () { if (colRect === rect) applyCol(ColSel.replace(ta.value, rect, '')); }, 0);
    }
    ta.addEventListener('copy', onCopy);
    ta.addEventListener('cut', onCopy);
    ta.addEventListener('paste', function (e) {
      var cd = e.clipboardData || window.clipboardData;
      var txt = cd ? cd.getData('text/plain') : '';
      if (!txt) return;
      var norm = txt.replace(/\r\n?/g, '\n');
      if (colRect) { e.preventDefault(); applyCol(ColSel.paste(ta.value, colRect, norm)); return; }
      // a column copy pasted into the plain editor: one line per row, down from the caret
      if (colClip !== null && norm === colClip && ta.selectionStart === ta.selectionEnd) {
        e.preventDefault();
        var rc = ColSel.toRowCol(ta.value, ta.selectionStart);
        applyCol(ColSel.paste(ta.value, { r0: rc.row, c0: rc.col, r1: rc.row, c1: rc.col }, norm));
        exitCol();
      }
    });
    function caretRow() { return ta.value.slice(0, ta.selectionStart).split('\n').length - 1; }
    function rowStart(rows, row) {
      var pos = 0;
      for (var i = 0; i < row; i++) pos += rows[i].length + 1;
      return pos;
    }
    function gotoRow(row) {
      var rows = ta.value.split('\n');
      var pos = rowStart(rows, row);
      ta.focus();
      ta.setSelectionRange(pos, pos + (rows[row] || '').length);
      var lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
      ta.scrollTop = Math.max(0, row * lh - ta.clientHeight / 2);
      renderStatus();
    }
    /* The editor overlay cannot write live names INTO the text — every
     * character must sit exactly under the one you typed, or the caret
     * drifts. So the item under the caret names itself here instead:
     * type DI[99], and the strip says what DI[99] is on the controller. */
    function caretItemName() {
      var ln = state.liveNames;
      if (!ln) return null;
      var rows = ta.value.split('\n');
      var row = caretRow();
      var it = itemAt(rows[row] || '', ta.selectionStart - rowStart(rows, row));
      if (!it) return null;
      var name = it.type === 'R' ? ln.r[it.idx]
               : it.type === 'PR' ? ln.pr[it.idx]
               : ln.io[it.type + '[' + it.idx + ']'];
      return { key: it.type + '[' + it.idx + ']', name: name || null };
    }
    // the register / PR / I/O token under column `col` of one row of text
    function itemAt(txt, col) {
      var re = /\b(DI|DO|RI|RO|GI|GO|UI|UO|SI|SO|WI|WO|F|M|PR|R)\[\s*(\d+)[^\]]*\]?/g;
      var m;
      while ((m = re.exec(txt)) !== null) {
        if (col >= m.index && col <= m.index + m[0].length) return { type: m[1], idx: m[2] };
      }
      return null;
    }

    /* Notepad++'s Ln / Col / Sel readout — Sel is characters | lines, the
     * count that keeps alarm and message strings inside their limits. */
    var posEl = h('span', { class: 'pos' });
    function updatePos() {
      var txt = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
      var rc = ColSel.toRowCol(txt, ta.selectionEnd);
      var chars = b - a, lines = chars ? txt.slice(a, b).split('\n').length : 0;
      if (colRect) {
        var cr = ColSel.normalise(colRect);
        lines = cr.r1 - cr.r0 + 1;
        chars = (cr.c1 - cr.c0) * lines;
      }
      posEl.textContent = 'Ln: ' + (rc.row + 1) + '   Col: ' + (rc.col + 1) + '   Sel: ' + chars + ' | ' + lines;
    }
    ta.addEventListener('select', updatePos);
    ta.addEventListener('selectionchange', updatePos);

    var lastDataLine = null;
    function renderStatus() {
      updatePos();
      // the data sidebar follows the caret line of whichever editor has focus
      if (document.activeElement === ta) {
        var cur = ta.value.split('\n')[caretRow()] || '';
        if (cur !== lastDataLine) { lastDataLine = cur; markDataLine(cur); }
      }
      statusBar.innerHTML = '';
      statusBar.appendChild(posEl);          // first in the DOM, last on screen (order)
      if (colRect) {
        var cr = ColSel.normalise(colRect);
        statusBar.appendChild(h('span', {
          class: 'msg col',
          text: 'column: ' + (cr.r1 - cr.r0 + 1) + ' rows × ' + (cr.c1 - cr.c0) + ' cols · typing, Backspace, Delete, Ctrl+X/C/V hit every row · Shift+arrows extend · Esc'
        }));
      } else {
        statusBar.appendChild(h('span', {
          class: 'hint', text: 'Alt+drag · column select',
          title: 'Alt+drag or Alt+Shift+arrows selects a column across rows (Notepad++ column mode). Typing, Backspace, Delete, cut, copy and paste then act on every row at once; a column copy pasted back lands as a column at the caret.'
        }));
        statusBar.appendChild(h('span', {
          class: 'hint', text: 'Ctrl+click CALL · LBL',
          title: 'Ctrl+click the program name after CALL or RUN to open it (this program stays in edit mode with its changes), or a jump\'s LBL[n] to go to that label.'
        }));
      }
      if (!TPS) return;
      var it = caretItemName();
      if (it) {
        statusBar.appendChild(h('span', {
          class: 'ex', title: 'The controller’s current comment — regenerated into the source when you Save & Upload',
          text: it.key + (it.name ? ' : ' + it.name : ' — no comment on the robot')
        }));
      }
      var errs = issues.filter(function (i) { return i.level === 'error'; }).length;
      var unks = issues.length - errs;
      var text = errs ? errs + ' syntax error' + (errs === 1 ? '' : 's') : 'no syntax errors';
      if (unks) text += ' · ' + unks + ' unrecognised form' + (unks === 1 ? '' : 's');
      if (!TP_DICT) text += ' · grammar only (no shape dictionary built)';
      statusBar.appendChild(h('span', { class: 'msg' + (errs ? ' err' : ''), text: text }));
      if (issues.length) statusBar.appendChild(h('span', {
        class: 'toggle', text: problems.hidden ? 'list them' : 'hide the list',
        onclick: function () { problems.hidden = !problems.hidden; renderStatus(); }
      }));
      var iss = byRow[caretRow()];
      if (iss) {
        statusBar.appendChild(h('span', { class: 'msg ' + (iss.level === 'error' ? 'err' : 'unk'), text: (iss.num !== null ? 'line ' + iss.num + ': ' : '') + iss.message }));
        if (iss.nearest && iss.nearest.length) {
          statusBar.appendChild(h('span', { class: 'msg', text: 'closest forms your robots use:' }));
          iss.nearest.forEach(function (n) { statusBar.appendChild(h('span', { class: 'ex', text: n.example, title: 'used ' + n.count + ' time' + (n.count === 1 ? '' : 's') })); });
        }
      } else {
        var m = (ta.value.split('\n')[caretRow()] || '').match(/^\s*\d+\s*:(.*)$/);
        if (m) {
          var r = TPS.check(m[1], TP_DICT);
          if (r.level === 'ok' && r.count) {
            statusBar.appendChild(h('span', {
              class: 'msg',
              text: r.family
                ? 'your robots use this form (as ' + r.example + ')'
                : 'this form appears ' + r.count + ' time' + (r.count === 1 ? '' : 's') + ' on your robots'
            }));
          }
        }
      }
      problems.innerHTML = '';
      issues.forEach(function (i) {
        problems.appendChild(h('div', { onclick: function () { gotoRow(i.row); } }, [
          h('span', { class: 'n', text: i.num !== null ? String(i.num) : '?' }),
          h('span', { class: i.level === 'error' ? 'msg err' : 'msg unk', text: i.message })
        ]));
      });
    }

    /* ---- snippets ----
     * A form is dropped in as a new row (or rows) after the caret's, written
     * the way the controller writes it, and the whole /MN renumbered so the
     * file stays loadable. The inserted instruction is left selected. */
    function insertSnippet(text) {
      var rows = ta.value.split('\n');
      var mn = -1, end = rows.length, i;
      for (i = 0; i < rows.length; i++) {
        if (mn === -1 && /^\s*\/MN\b/i.test(rows[i])) mn = i;
        else if (mn !== -1 && /^\s*\/(?:POS|END)\b/i.test(rows[i])) { end = i; break; }
      }
      if (mn === -1) { toast('No /MN section to insert into.'); return; }
      var at = caretRow() + 1;
      if (at <= mn) at = mn + 1;
      if (at > end) at = end;
      if (at - 1 > mn && at - 1 < end && !rows[at - 1].trim()) { at = at - 1; rows.splice(at, 1); }   // use a blank row
      var lines = text.split('\n').map(function (t) { return TPS.formatRow(0, t); });
      rows.splice.apply(rows, [at, 0].concat(lines));
      ta.value = TPS.renumber(rows.join('\n'));
      var out = ta.value.split('\n');
      var first = out[at], pos = rowStart(out, at);
      var start = pos + first.indexOf(':') + 1 + (/^\s*\d+:  /.test(first) ? 2 : 0);
      ta.focus();
      ta.setSelectionRange(start, pos + first.length - 2);
      paint();
    }

    var snipWrap = h('span', { class: 'snip-wrap' });
    var menu = null;
    function closeMenu() {
      if (!menu) return;
      menu.remove();
      menu = null;
      document.removeEventListener('mousedown', outsideMenu);
    }
    function outsideMenu(e) { if (menu && !snipWrap.contains(e.target)) closeMenu(); }
    function openMenu() {
      if (menu) { closeMenu(); return; }
      var list = TPS.snippets(TP_DICT);
      menu = h('div', { class: 'snip-menu' });
      var filt = h('input', { type: 'search', placeholder: 'Filter… e.g. wait, offset, select, negative' });
      var body = h('div');
      function draw() {
        var q = filt.value.trim().toLowerCase(), lastGroup = null;
        body.innerHTML = '';
        list.forEach(function (s) {
          // names and notes still match the filter ("jump" finds JMP) —
          // they just don't take up a row each. The reader knows what a
          // jump instruction is; the detail waits on hover.
          if (q && (s.group + ' ' + s.name + ' ' + s.text + ' ' + s.note).toLowerCase().indexOf(q) === -1) return;
          if (s.group !== lastGroup) { body.appendChild(h('div', { class: 'snip-group', text: s.group })); lastGroup = s.group; }
          var tip = [s.name, s.note, s.count ? 'used ' + s.count + '× on your robots' : '']
            .filter(Boolean).join('\n');
          body.appendChild(h('div', {
            class: 'snip-item',
            title: tip,
            onmousedown: function (e) { e.preventDefault(); },   // keep the textarea's caret
            onclick: function () { insertSnippet(s.text); closeMenu(); }
          }, [
            h('div', { class: 'code', text: s.text })
          ]));
        });
        if (!body.children.length) body.appendChild(h('div', { class: 'snip-group', text: 'nothing matches' }));
      }
      filt.addEventListener('input', draw);
      filt.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { closeMenu(); ta.focus(); }
        if (e.key === 'Enter') { var first = body.querySelector('.snip-item'); if (first) first.click(); }
      });
      menu.appendChild(filt);
      menu.appendChild(body);
      draw();
      snipWrap.appendChild(menu);
      // place it under the button, clamped inside the viewport — never
      // under the sidebar, never clipped by the pane's scroll box
      var r = snipWrap.getBoundingClientRect();
      var w = Math.min(560, window.innerWidth - 16);
      menu.style.width = w + 'px';
      menu.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
      menu.style.top = (r.bottom + 4) + 'px';
      menu.style.maxHeight = Math.max(180, window.innerHeight - r.bottom - 16) + 'px';
      document.addEventListener('mousedown', outsideMenu);
      window.addEventListener('resize', closeMenu, { once: true });
      filt.focus();
    }
    if (TPS) snipWrap.appendChild(h('button', {
      class: 'btn', text: 'Insert ▾',
      title: 'Insert a correctly formatted instruction after the caret — each with a note on its form, and how often your robots use it',
      onclick: openMenu
    }));

    /* ---- name completion ----
     * Typing DI[ lists the controller's named inputs under the caret; digits
     * narrow by index, letters by name; Enter, Tab or a click writes
     * DI[3:Part Present]. It must never get in the way of typing: a keystroke
     * outside an opener costs one regex over the current row, the list is a
     * fixed box that never takes focus, typing on past it (the ] or a :)
     * closes it, and so do Escape, a click, and every caret move. Column
     * mode and a selection never open it. CALL / RUN suggest names and
     * comments from the current library, even without live register names. */
    var ac = null, acItems = [], acSel = 0, acCtx = null, acIdx = null, acRev = -1;
    var acInserting = false;
    function acClose() { if (!ac) return; ac.remove(); ac = null; acCtx = null; }
    function acUpdate() {
      if (!CMP || colRect || acInserting || ta.selectionStart !== ta.selectionEnd) { acClose(); return; }
      var ctx = CMP.context(ta.value, ta.selectionStart);
      if (!ctx) { acClose(); return; }
      if (acRev !== state.namesRev || !acIdx) { acIdx = CMP.index(state.liveNames, state.programs); acRev = state.namesRev; }
      acItems = CMP.matches(acIdx, ctx);
      if (!acItems.length) { acClose(); return; }
      acCtx = ctx;
      acSel = 0;
      if (!ac) { ac = h('div', { class: 'ac-menu' }); document.body.appendChild(ac); }
      acDraw();
      acPlace();
    }
    function acDraw() {
      ac.innerHTML = '';
      acItems.forEach(function (it, i) {
        ac.appendChild(h('div', {
          class: 'ac-item' + (i === acSel ? ' active' : ''),
          onmousedown: function (e) { e.preventDefault(); },   // keep the textarea's caret
          onclick: function () { acAccept(it); }
        }, [
          h('span', { class: 'idx', text: it.kind === 'program' ? it.name : acCtx.type + '[' + it.index + ']' }),
          h('span', { class: 'nm', text: it.kind === 'program' ? it.comment : it.name })
        ]));
      });
    }
    function acPlace() {
      var m = colMetrics(), rc = ColSel.toRowCol(ta.value, acCtx.start), r = ta.getBoundingClientRect();
      var x = r.left + m.padL + rc.col * m.cw - ta.scrollLeft;
      var y = r.top + m.padT + (rc.row + 1) * m.lh - ta.scrollTop;
      var w = 300;
      ac.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px';
      var below = window.innerHeight - y - 8, above = y - m.lh - 8;
      if (below < 160 && above > below) {
        ac.style.top = '';
        ac.style.bottom = (window.innerHeight - (y - m.lh)) + 'px';
        ac.style.maxHeight = above + 'px';
      } else {
        ac.style.bottom = '';
        ac.style.top = y + 'px';
        ac.style.maxHeight = below + 'px';
      }
    }
    function acAccept(it) {
      var ctx = acCtx, repl = CMP.insertion(it);
      acClose();
      ta.focus();
      ta.setSelectionRange(ctx.start, ctx.end);
      // Keep native undo. A completed program name is still a valid context,
      // so suppress reopening the popup from the insertion's input event.
      acInserting = true;
      try {
        if (!document.execCommand || !document.execCommand('insertText', false, repl)) {
          ta.setRangeText(repl, ctx.start, ctx.end, 'end');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
      } finally {
        acInserting = false;
      }
      renderStatus();
    }
    ta.addEventListener('keydown', function (e) {
      if (!ac) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        acSel = (acSel + (e.key === 'ArrowDown' ? 1 : acItems.length - 1)) % acItems.length;
        acDraw();
        if (ac.children[acSel].scrollIntoView) ac.children[acSel].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        acAccept(acItems[acSel]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        acClose();
      } else if (/^(ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)$/.test(e.key)) acClose();
    });
    ta.addEventListener('blur', acClose);
    ta.addEventListener('click', acClose);
    ta.addEventListener('scroll', function () { if (ac) acPlace(); });

    ta.addEventListener('input', function () {
      if (!applyingCol) exitCol();     // native typing, undo, IME — the rect no longer fits the text
      state.editDrafts[oldName] = ta.value;
      paintDocTabs();                  // the tab colours the moment it differs
      acUpdate();
      if (opts.onEdit) opts.onEdit();
      simbotSchedule();                // the unsaved text is what SimBot should run
      if (repaintQueued) return;
      repaintQueued = true;
      requestAnimationFrame(function () { repaintQueued = false; paint(); });
    });
    ta.addEventListener('scroll', syncScroll);
    ta.addEventListener('keyup', renderStatus);
    ta.addEventListener('click', renderStatus);
    if (opts.onCaret) {
      var lastRow = -1;
      var caret = function () { var r = caretRow(); if (r !== lastRow) { lastRow = r; opts.onCaret(r); } };
      ta.addEventListener('keyup', caret);
      ta.addEventListener('click', caret);
    }
    paint();
    /* Size the overlay once in the DOM, and open at the CODE, not the
     * header — nobody edits /ATTR. The caret lands after /MN and the view
     * scrolls there; an explicit target (the "fix line" chip) runs later
     * and overrides this. */
    requestAnimationFrame(function () {
      syncScroll();
      if (!ta.isConnected) return;
      var rows = ta.value.split('\n');
      for (var i = 0; i < rows.length; i++) {
        if (/^\s*\/MN\b/i.test(rows[i])) {
          var pos = rowStart(rows, i + 1);
          ta.setSelectionRange(pos, pos);
          var lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
          ta.scrollTop = Math.max(0, i * lh - 4);
          renderStatus();
          break;
        }
      }
    });
    liveEditors.push({ ta: ta, source: p.source });

    function stopEditing() {
      if (opts.side) state.editSides[opts.side] = false;
      else state.editing = false;
      delete state.editDrafts[oldName];
    }

    /* Store the edited source and keep every view pointing at it, renamed or
     * not. Editing the RIGHT half must not yank the left half over to the
     * saved program, so only a left/full edit moves the selection. */
    function store(src) {
      var parsed = P.parseLS(src, oldName + '.LS');
      if (parsed.name !== oldName) {
        delete state.programs[oldName];
        renameDocRefs('P:' + oldName, 'P:' + parsed.name);
      }
      state.programs[parsed.name] = {
        parsed: parsed,
        analysis: A.analyzeProgram(parsed),
        source: src,
        origin: p.origin
      };
      if (opts.side === 'right') {
        state.active.right = 'P:' + parsed.name;
      } else {
        state.selected = parsed.name;
        docSelSync = parsed.name;
        state.active.left = 'P:' + parsed.name;
      }
      rebuildDerived();
      persist();
      return parsed;
    }

    function save(alsoDisk) {
      var src = ta.value;
      store(src);
      if (alsoDisk && p.origin.type === 'dir' && state.server) {
        fetch('/api/dir/file', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: p.origin.path, content: src })
        }).then(function (r) { return bridgeJSON(r); }).then(function (b) {
          if (b.error) throw new Error(b.error);
          stopEditing();
          render();
        }).catch(function (e) { status.textContent = 'Disk save failed: ' + e.message; });
        return;
      }
      stopEditing();
      render();
    }

    function saveAndSend() {
      // save to library first so nothing is ever lost, then upload with the
      // snapshot/verify/restore safety net
      var src = ta.value;
      var parsed = store(src);
      var blocking = state.findings.filter(function (f) {
        return f.severity === 'error' && f.refs.some(function (r) { return r.prog === parsed.name; });
      });
      if (blocking.length && !confirm('Checks found ' + blocking.length + ' error(s) in ' + parsed.name + ' that will likely fail translation on the robot:\n\n' +
        blocking.map(function (f) { return '• ' + f.message; }).join('\n') + '\n\nSend anyway? (The robot version is snapshotted and auto-restored if translation fails.)')) {
        status.textContent = 'Saved to library — not sent. Fix the errors in the Checks tab.';
        return;
      }
      status.textContent = 'Uploading to ' + state.robot.ip + '…';
      editBaselineFor(parsed.name).then(function (baseline) {
        sendToRobot(parsed.name, src, function (result) {
          // on failure keep the editor open so the fix is one keystroke away
          if (result.ok) stopEditing();
          else if (opts.side) state.editSides[opts.side] = true;
          else state.editing = true;
          render();
        }, { baseline: baseline });
      });
    }

    /* Save-as from inside the editor: the text in hand becomes the copy and
     * the original drops back to its last saved version — the edits move
     * with the draft, the way Save As behaves anywhere else — then the
     * editor stays open on the copy. */
    function saveCopy() {
      var made = saveAsCopy(oldName, ta.value);
      if (!made) return;
      delete state.editDrafts[oldName];
      beginEdit(made);
      if (opts.side === 'right') {
        openDoc('P:' + made, true, 'right');
      } else {
        state.selected = made;
        docSelSync = made;
        openDoc('P:' + made, true, 'left');
      }
      render();
      toast(made + ' copied from ' + oldName + ' — editing the copy now; ' + oldName + ' keeps its last saved version.', 7000);
    }

    return {
      el: editorWrap, ta: ta, status: status, save: save, saveAndSend: saveAndSend, saveCopy: saveCopy,
      // the syntax-check strip, its problem list, the snippet menu and the
      // repaint hook all live in here — hand them out so any editor surface
      // (full page or a split half) can mount them
      statusBar: statusBar, problems: problems, snipWrap: snipWrap,
      paint: paint, renderStatus: renderStatus, markRow: markRow
    };
  }

  function renderEditor(pane, p) {
    var oldName = p.parsed.name;
    // the Path panel follows the caret and re-runs when typing pauses; it is
    // built after the editor, which it reads and marks through these
    var pp = null;
    var ed = buildEditorCore(p, {
      onCaret: function (row) { if (pp) pp.followRow(row); },
      onEdit: function () { if (pp) pp.schedule(); }
    });
    var status = ed.status;
    var save = ed.save;
    var saveAndSend = ed.saveAndSend;
    var editorWrap = ed.el;
    var ta = ed.ta;

    function makePath() {
      return pathPanel(p, {
        getText: function () { return ta.value; },
        reveal: function (line, o) { ed.markRow(line === null ? -1 : SK.rowOfLine(ta.value, line), o); }
      });
    }

    var bar = h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: 'Editing ' + oldName }),
      h('span', { class: 'muted', text: 'saving re-parses the program and re-runs every check — renaming /PROG renames it in the library' }),
      status,
      h('span', { style: 'flex:1' }),
      codeSizeControl(),
      // in place: a render() here would reopen the editor and lose the caret
      SK ? pathToggle(function (on) {
        if (on && !pp) { pp = makePath(); editorWrap.parentNode.insertBefore(pp.el, editorWrap); }
        else if (!on && pp) { pp.el.remove(); pp = null; ed.markRow(-1); }
      }) : null,
      TPS ? ed.snipWrap : null,
      TPS ? h('button', {
        class: 'btn', text: 'Renumber',
        title: 'Number the /MN rows 1, 2, 3… after inserting or deleting lines by hand',
        onclick: function () { ta.value = TPS.renumber(ta.value); ed.paint(); ta.focus(); }
      }) : null,
      h('button', { class: 'btn primary', text: 'Save to library', onclick: function () { save(false); } }),
      (p.origin.type === 'dir' && state.server)
        ? h('button', { class: 'btn', text: 'Save to library + disk', title: p.origin.path, onclick: function () { save(true); } })
        : null,
      (state.server && state.robot.ip)
        ? h('button', { class: 'btn', text: 'Save & Upload', title: 'FTP to ' + state.robot.ip + ' with snapshot + verify + auto-restore (Ctrl+Shift+F)', onclick: saveAndSend })
        : null,
      h('button', {
        class: 'btn', text: 'Save as copy',
        title: 'Save what is in the editor as a NEW program and carry on editing that — ' + oldName + ' goes back to its last saved version',
        onclick: ed.saveCopy
      }),
      h('button', { class: 'btn subtle', text: 'Cancel', onclick: function () { state.editing = false; delete state.editDrafts[oldName]; render(); } })
    ]);
    pane.appendChild(bar);
    var banner = uploadBanner(p.parsed.name);
    if (banner) pane.appendChild(banner);
    var editCheck = editRobotCheck(p);
    if (editCheck) pane.appendChild(editCheck);
    if (p.origin.type === 'robot' && !(state.server && state.robot.ip)) {
      pane.appendChild(h('p', { class: 'muted', text: 'This program was read from robot ' + p.origin.ip + '. Connect to the robot (Robot tab) to send edits back over FTP with the snapshot/auto-restore safety net.' }));
    }
    if (SK && state.pathOpen) { pp = makePath(); pane.appendChild(pp.el); }
    pane.appendChild(editorWrap);
    pane.appendChild(ed.statusBar);
    pane.appendChild(ed.problems);
    pane.classList.add('editing');
    ta.focus();
    ed.renderStatus();
  }

  function exportProgram(p) {
    // Hosted (claude.ai artifact) viewers save through the downloads capability;
    // the local app uses a plain blob link.
    if (window.claude && typeof window.claude.use === 'function') {
      window.claude.use('downloads').then(function (dl) {
        if (dl) return dl.save({ filename: p.parsed.name + '.LS.txt', data: p.source });
        blobDownload(p);
      }).catch(function () { /* viewer declined — nothing to do */ });
      return;
    }
    blobDownload(p);
  }

  function blobDownload(p) {
    var blob = new Blob([p.source], { type: 'text/plain' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = p.parsed.name + '.LS';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* ---- summary tab ---- */

  function renderSummary(pane) {
    var p = current();
    if (!p) return;
    var a = p.analysis, parsed = p.parsed;

    pane.appendChild(h('div', { class: 'code-toolbar' }, [h('span', { class: 'title', text: parsed.name })]));

    /* Two things change how you read everything below them: which frames the
     * program selects, and whether the parser understood every line. Both used
     * to sit under the narrative, so a wrong UFRAME or an unparsed line was
     * three scrolls down — behind the counts nobody checks twice. */
    var top = h('div', { class: 'sum-top' });

    if (parsed.errors.length) {
      var errRow = h('div', { class: 'row' }, [h('span', { class: 'badge warn', text: 'parser' })]);
      errRow.appendChild(h('div', { class: 'txt' }, [
        h('div', { text: parsed.errors.length + ' line' + (parsed.errors.length > 1 ? 's' : '') + ' could not be read — the counts below, Checks, and Cross-reference are all missing whatever is in them.' })
      ].concat(parsed.errors.map(function (e) { return h('div', { class: 'muted', text: e }); }))));
      top.appendChild(errRow);
    }

    var uf = uniq(a.uframes.map(function (u) { return u.num; }));
    var ut = uniq(a.utools.map(function (u) { return u.num; }));
    var frameTxt;
    if (uf.length || ut.length) {
      var parts = [];
      if (uf.length) parts.push('UFRAME ' + uf.join(', '));
      if (ut.length) parts.push('UTOOL ' + ut.join(', '));
      frameTxt = 'Selects ' + parts.join(' · ') + '.';
    } else {
      frameTxt = 'Sets no UFRAME or UTOOL — it runs against whatever frame the controller (or the calling program) left active.';
    }
    top.appendChild(h('div', { class: 'row' }, [
      h('span', { class: 'badge info', text: 'frames' }),
      h('div', { class: 'txt', text: frameTxt })
    ]));

    pane.appendChild(top);

    /* Line count is deliberately not a card: the library listing shows it, and
     * LINE_COUNT repeats it in the header table below. */
    var totalMoves = Object.keys(a.motions).reduce(function (s, k) { return s + a.motions[k]; }, 0);
    var cards = h('div', { class: 'cards' });
    [[totalMoves, 'motion instructions'],
     [a.calls.length, 'subprogram calls'],
     [Object.keys(a.io).length, 'I/O points touched'],
     [Object.keys(a.registers).length, 'registers used'],
     [parsed.positions.length, 'taught positions']].forEach(function (c) {
      cards.appendChild(h('div', { class: 'card' }, [
        h('div', { class: 'k', text: c[0] }),
        h('div', { class: 'l', text: c[1] })
      ]));
    });
    pane.appendChild(cards);

    var sum = h('div', { class: 'summary' });
    sum.appendChild(h('h3', { text: 'What this program does' }));
    narrative(p).forEach(function (s) { sum.appendChild(h('p', { text: s })); });

    var facts = h('ul');
    var mv = [];
    ['J', 'L', 'C'].forEach(function (k) { if (a.motions[k]) mv.push(a.motions[k] + ' ' + ({ J: 'joint', L: 'linear', C: 'circular' })[k]); });
    if (mv.length) facts.appendChild(h('li', { text: 'Motion: ' + mv.join(', ') + ' move' + (totalMoves > 1 ? 's' : '') + '.' }));
    if (a.loops.length) {
      a.loops.forEach(function (lp) {
        facts.appendChild(h('li', { text: 'Loop: line ' + lp.jumpLine + ' jumps back to LBL[' + lp.label + '] at line ' + lp.defLine + ' — this section repeats.' }));
      });
    }
    if (a.waits.length) facts.appendChild(h('li', { text: 'Waits on: ' + a.waits.map(function (w) { return w.cond; }).join(' · ') }));
    var writes = Object.keys(a.io).filter(function (k) { return a.io[k].writes.length; });
    if (writes.length) facts.appendChild(h('li', { text: 'Outputs written: ' + writes.map(function (k) { return k + (a.io[k].label ? ' (' + a.io[k].label + ')' : ''); }).join(', ') }));
    sum.appendChild(facts);

    sum.appendChild(h('h3', { text: 'Header attributes' }));
    var tw = h('div', { class: 'table-wrap' });
    var tbl = h('table', { class: 'attr-table' });
    ['COMMENT', 'OWNER', 'CREATE', 'MODIFIED', 'LINE_COUNT', 'PROG_SIZE', 'MEMORY_SIZE', 'PROTECT', 'DEFAULT_GROUP', 'TASK_PRIORITY'].forEach(function (k) {
      if (parsed.attrs[k] !== undefined) {
        tbl.appendChild(h('tr', {}, [h('td', { text: k }), h('td', { class: 'mono', text: parsed.attrs[k] })]));
      }
    });
    tw.appendChild(tbl);
    sum.appendChild(tw);
    pane.appendChild(sum);
  }

  function narrative(p) {
    var a = p.analysis, out = [];
    var graph = state.graph;
    var name = p.parsed.name;
    var callers = (graph.calledBy[name] || []);
    var callees = uniq(a.calls.map(function (c) { return c.target; }));

    var s1 = name;
    if (p.parsed.attrs.COMMENT) s1 += ' ("' + p.parsed.attrs.COMMENT + '")';
    s1 += callers.length
      ? ' is a subprogram called by ' + callers.join(', ') + '.'
      : ' is a top-level program — nothing in this library calls it.';
    out.push(s1);

    var actions = [];
    var totalMoves = Object.keys(a.motions).reduce(function (s, k) { return s + a.motions[k]; }, 0);
    if (totalMoves) actions.push('moves the robot through ' + totalMoves + ' motion instruction' + (totalMoves > 1 ? 's' : ''));
    if (callees.length) actions.push('delegates work to ' + callees.join(', '));
    var ioWrites = Object.keys(a.io).filter(function (k) { return a.io[k].writes.length; }).length;
    if (ioWrites) actions.push('drives ' + ioWrites + ' output' + (ioWrites > 1 ? 's' : ''));
    if (a.waits.length) actions.push('synchronizes with the cell via ' + a.waits.length + ' WAIT' + (a.waits.length > 1 ? 's' : ''));
    if (a.loops.length) actions.push('repeats a section ' + (a.loops.length > 1 ? a.loops.length + ' loops' : 'in a loop'));
    if (actions.length) out.push('It ' + actions.join(', ') + '.');
    return out;
  }

  function uniq(arr) {
    return arr.filter(function (v, i) { return arr.indexOf(v) === i; });
  }

  /* ---- flow tab: call order + control-flow graph ---- */

  function renderFlow(pane) {
    var p = current();
    if (!p) return;

    pane.appendChild(h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: 'Program flow' })
    ]));

    /* Control flow of the open program comes first: it is the part that gets
     * read line by line, and isolating a block should not mean scrolling
     * past the whole call tree to reach it. */
    var secCfg = secHead('Control flow inside ' + p.parsed.name, 'flow-cfg');
    var secCall = secHead('Call order — the sequence programs run in', 'flow-callorder');
    pane.appendChild(secCfg.el);
    /* With the call order folded away the graph takes the rest of the window.
     * Everything is in the pane before the graph is built: it fits itself to
     * the room it is given. */
    var box = h('div', { class: 'flow-box' });
    pane.appendChild(box);
    pane.appendChild(secCall.el);
    pane.classList.toggle('flow-fill', secCfg.open && !secCall.open);
    if (secCfg.open) renderCfg(box, p, !secCall.open);
    if (secCall.open) renderCallOrder(pane);
  }

  function renderCallOrder(pane) {
    var g = state.graph;
    var rootNames = A.roots(g);
    if (!rootNames.length) rootNames = Object.keys(state.programs);
    var flowWrap = h('div', { class: 'graph' });
    flowWrap.appendChild(h('p', { class: 'muted', text: 'Read top to bottom: each row is a CALL in the order it appears. Indent = call depth. Sections inside loops repeat every cycle. Click a program to open it, ▸ to collapse a branch.' }));

    if (!state.flowCollapse) state.flowCollapse = {};
    var rowsByRoot = {};
    rootNames.sort().forEach(function (r) {
      rowsByRoot[r] = FL.callOrder(state.programs, g, r, state.flowIgnore);
    });

    // collapse controls
    var ctl = h('div', { class: 'search-bar', style: 'margin-bottom:6px' });
    ctl.appendChild(h('button', {
      class: 'btn subtle', text: 'Expand all',
      onclick: function () { state.flowCollapse = {}; render(); }
    }));
    ctl.appendChild(h('button', {
      class: 'btn subtle', text: 'Collapse all',
      onclick: function () {
        state.flowCollapse = {};
        Object.keys(rowsByRoot).forEach(function (r) {
          var m = FL.collapseToDepth(rowsByRoot[r], 1);
          Object.keys(m).forEach(function (s) { state.flowCollapse[r + '|' + s] = true; });
        });
        render();
      }
    }));
    [1, 2, 3].forEach(function (d) {
      ctl.appendChild(h('button', {
        class: 'btn subtle opt', text: String(d), title: 'Show ' + d + ' call level' + (d > 1 ? 's' : '') + ' deep',
        onclick: function () {
          state.flowCollapse = {};
          Object.keys(rowsByRoot).forEach(function (r) {
            var m = FL.collapseToDepth(rowsByRoot[r], d + 1);
            Object.keys(m).forEach(function (s) { state.flowCollapse[r + '|' + s] = true; });
          });
          render();
        }
      }));
    });
    flowWrap.appendChild(ctl);

    // restore row for programs hidden with ✕ — kept next to the controls so
    // it's easy to find
    var ignored = Object.keys(state.flowIgnore).filter(function (n) { return state.flowIgnore[n]; });
    if (ignored.length) {
      var ig = h('p', { class: 'muted' });
      ig.appendChild(document.createTextNode('Hidden programs (click to unhide): '));
      ignored.sort().forEach(function (n) {
        ig.appendChild(h('span', {
          class: 'chip write', text: n + ' ✕',
          title: 'Show ' + n + ' in the flow again',
          onclick: function () { delete state.flowIgnore[n]; savePrefs(); rebuildDerived(); render(); }
        }));
      });
      ig.appendChild(h('span', { class: 'muted', text: ' (hidden programs are also treated as non-motion by the handshake check)' }));
      flowWrap.appendChild(ig);
    }

    var seqBox = h('div', { class: 'callorder' });
    Object.keys(rowsByRoot).forEach(function (r) {
      var perRoot = {};
      Object.keys(state.flowCollapse).forEach(function (k) {
        if (k.indexOf(r + '|') === 0 && state.flowCollapse[k]) perRoot[k.slice(r.length + 1)] = true;
      });
      FL.visibleRows(rowsByRoot[r], perRoot).forEach(function (row) {
        var key = r + '|' + row.seq;
        var el = h('div', { class: 'seq-row', style: 'padding-left:' + (row.depth * 22) + 'px' });
        el.appendChild(row.hasChildren
          ? h('span', {
              class: 'seq-caret', text: state.flowCollapse[key] ? '▸' : '▾',
              title: state.flowCollapse[key] ? 'Expand this branch' : 'Collapse this branch',
              onclick: function () {
                if (state.flowCollapse[key]) delete state.flowCollapse[key];
                else state.flowCollapse[key] = true;
                render();
              }
            })
          : h('span', { class: 'seq-caret empty' }));
        el.appendChild(h('span', { class: 'seq-num', text: row.seq }));
        el.appendChild(h('span', {
          class: 'seq-name' + (row.note === 'missing' ? ' missing' : ''),
          text: row.name,
          onclick: row.note === 'missing' ? null : function () { state.selected = row.name; state.tab = 'code'; render(); }
        }));
        if (state.flowCollapse[key]) el.appendChild(h('span', { class: 'ref', text: '… ' + (rowsByRoot[r].filter(function (x) { return x.seq.indexOf(row.seq + '.') === 0; }).length) + ' hidden' }));
        if (row.line) el.appendChild(h('span', { class: 'ref', text: 'called at line ' + row.line }));
        if (row.note === 'missing') el.appendChild(h('span', { class: 'badge warn', text: 'not in library' }));
        if (row.note === 'recursion') el.appendChild(h('span', { class: 'ref', text: '↻ recursion — expanded above' }));
        if (row.depth > 0) el.appendChild(h('span', {
          class: 'seq-hide', text: '✕',
          title: 'Hide ' + row.name + ' from the flow view (utility programs like offset setters)',
          onclick: function () { state.flowIgnore[row.name] = true; savePrefs(); rebuildDerived(); render(); }
        }));
        seqBox.appendChild(el);
      });
    });
    flowWrap.appendChild(seqBox);

    var loopNotes = [];
    Object.keys(state.programs).forEach(function (n) {
      state.programs[n].analysis.loops.forEach(function (lp) {
        loopNotes.push(n + ': lines ' + lp.defLine + '–' + lp.jumpLine + ' repeat (JMP back to LBL[' + lp.label + ']) — calls inside run once per cycle.');
      });
    });
    if (loopNotes.length) {
      var ul = h('ul');
      loopNotes.forEach(function (t) { ul.appendChild(h('li', { text: t })); });
      flowWrap.appendChild(ul);
    }
    pane.appendChild(flowWrap);
  }

  /* ---- flow tab: the control-flow canvas -------------------------------
   *
   * A pan/zoom surface rather than a page-height column of cards: on a
   * jump-heavy program the arrows only make sense once you can pull back far
   * enough to see the shape, then go in close to read the lines.
   *
   *   layout   "column" keeps one stack with the jumps arcing through the
   *            gutter; "chart" spreads branches sideways and routes every jump
   *            at right angles down a lane of its own
   *   detail   "auto" swaps as you zoom: every line -> headings -> a bar per
   *            block whose height is its line count
   *   gaps     how much room the blocks and the arrow lanes get
   *
   * Zoom and pan survive a re-render of the same program, so isolating a block
   * does not lose your place.
   */

  var CFG_KMIN = 0.05, CFG_KMAX = 2.5;
  /* The stops the +/− buttons and keys walk. A fixed ratio per press was a
   * jump rather than a nudge, so the ladder is finer — and it includes the
   * tier thresholds (0.26, 0.30, 0.55, 0.62), so a press lands exactly where
   * the detail changes instead of stepping over it. */
  var CFG_KSTEPS = [0.05, 0.06, 0.07, 0.08, 0.09, 0.10, 0.12, 0.15, 0.18, 0.22,
    0.26, 0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.62, 0.70, 0.80, 0.90, 1.00,
    1.10, 1.25, 1.40, 1.60, 1.80, 2.00, 2.25, 2.50];
  var CFG_FIT_FLOOR = 0.12;      // below this nothing is legible; pan instead
  var CFG_CARD_W = { chartFull: 470, chartMap: 330 };
  var CFG_TIERS = ['full', 'compact', 'map'];
  var CFG_TIER_MAX = { full: CFG_KMAX, compact: 0.62, map: 0.30 };
  var NS_SVG = 'http://www.w3.org/2000/svg';

  /* Room between blocks and between the lanes the arrows run down. None of it
   * scales the text — it only decides how much air the picture gets, so a knot
   * of overlapping jumps can be pulled apart without zooming. */
  var CFG_GAPS = {
    tight:  { y: { full: 5,  compact: 4,  map: 2 },  pitch: 12, colGap: 30 },
    normal: { y: { full: 16, compact: 12, map: 6 },  pitch: 24, colGap: 60 },
    wide:   { y: { full: 44, compact: 34, map: 16 }, pitch: 48, colGap: 120 }
  };

  /* What the blocks list. A filter lists only what was picked: the block
   * title already names its LBL and the arrows are drawn between blocks
   * whether or not the jump line is listed, so the labels and IF…JMPs were
   * mostly repeating the picture — on a rack program they outnumbered the
   * moves two to one. The structure checkbox brings them back for reading
   * the branch conditions. Order is the V key's cycle. */
  var CFG_SHOW_ORDER = ['all', 'calls', 'moves', 'regs', 'io'];
  var CFG_SHOW = {
    all:   { label: 'every line', kind: null },
    calls: { label: 'calls', kind: 'call' },
    moves: { label: 'moves', kind: 'move' },
    regs:  { label: 'registers', kind: 'reg' },
    io:    { label: 'I/O', kind: 'io' }
  };

  var cfgView = { k: 1, x: 0, y: 0 };
  var cfgProg = null;      // program the view belongs to
  var cfgTier = 'full';    // resolved tier (state.flowDetail may be 'auto')
  var cfg = null;          // the mounted view; null when the tab is elsewhere
  var cfgTip = null;
  var cfgHooked = false;

  function cfgGaps() { return CFG_GAPS[state.flowGaps] || CFG_GAPS.normal; }
  function cfgPitch() { return cfgGaps().pitch; }
  function cfgChartMode() { return state.flowLayout === 'chart'; }
  function cfgShowKind() { return (CFG_SHOW[state.flowShow] || CFG_SHOW.all).kind; }
  /* does a line with these kinds survive the current filter? */
  function cfgShowKeeps(kinds) {
    var want = cfgShowKind();
    return want === null || kinds.indexOf(want) !== -1 ||
      (state.flowStructure && kinds.indexOf('flow') !== -1);
  }

  var cfgStageH = '';      // height the graph was dragged to, this session

  function renderCfg(pane, p, fill) {
    var flow = FL.buildFlow(p.parsed);
    var fresh = cfgProg !== p.parsed.name;
    if (fresh) { state.flowFocus = null; state.flowLine = null; cfgProg = p.parsed.name; }
    if (state.flowFocus !== null && state.flowFocus >= flow.blocks.length) state.flowFocus = null;

    var bar = h('div', { class: 'flow-bar' });
    var vp = h('div', { class: 'flow-vp' });
    var canvas = h('div', { class: 'flow-canvas tier-' + cfgTier });
    var svg = document.createElementNS(NS_SVG, 'svg');
    svg.setAttribute('class', 'flow-svg');
    var col = h('div', { class: 'flow-col' });
    var mini = h('div', { class: 'flow-mini' + (state.flowMini ? '' : ' hidden') });
    var minisvg = document.createElementNS(NS_SVG, 'svg');
    mini.appendChild(h('span', { class: 'cap', text: 'Overview' }));
    mini.appendChild(minisvg);
    var hint = h('p', { class: 'flow-hint' });

    canvas.appendChild(svg);
    canvas.appendChild(col);
    vp.appendChild(canvas);

    cfg = {
      p: p, flow: flow, cards: [], rows: [], geom: [], drawn: [], chart: null,
      lineBlock: {}, labelLine: {}, hoverEdge: null, sel: null,
      vp: vp, canvas: canvas, svg: svg, col: col, mini: mini, minisvg: minisvg, hint: hint
    };

    cfgBuildBar(bar);
    pane.appendChild(bar);
    pane.appendChild(hint);
    var stage = h('div', { class: 'flow-stage' }, [vp, mini]);
    if (!fill) stage.style.height = cfgStageH;
    cfg.stage = stage;
    cfg.fill = fill;
    pane.appendChild(stage);

    cfgBuildCards();
    cfgIndexLines();
    cfgWire();
    cfgPaintHint();

    /* Laid out now, not on a frame: the pane is live, so the cards can be
     * measured immediately — and a frame that never arrives (a hidden window,
     * a skipped paint) would otherwise leave the graph with no geometry at all
     * and nothing to re-trigger it. The frame afterwards is only a refinement,
     * for when a web font settles late and every card changes height. */
    cfgLayout(fresh);
    requestAnimationFrame(function () {
      if (!cfg || cfg.canvas !== canvas) return;   // re-rendered underneath us
      cfgLayout(fresh);
    });
  }

  function cfgLayout(fresh) {
    if (fresh) cfgFit();
    else { cfgApplyTier(cfgTier); cfgRelayout(); cfgApplyView(); cfgAfterLayout(); }
    cfgPaintFocus();
  }

  function cfgBuildBar(bar) {
    function grp() { var g = h('span', { class: 'grp' }); bar.appendChild(g); return g; }
    function sel(label, title, value, opts, onpick) {
      var s = h('select', { title: title });
      opts.forEach(function (o) {
        var op = h('option', { value: o[0], text: o[1] });
        if (o[0] === value) op.selected = true;
        s.appendChild(op);
      });
      s.addEventListener('change', function () { onpick(s.value); });
      return h('label', { text: label }, [s]);
    }

    var g1 = grp();
    g1.appendChild(h('button', { class: 'btn subtle', text: '−', title: 'Zoom out (−)',
      onclick: function () { cfgZoomStep(-1); } }));
    cfg.zoomRead = h('span', { class: 'flow-zoom', text: '100%' });
    g1.appendChild(cfg.zoomRead);
    g1.appendChild(h('button', { class: 'btn subtle', text: '+', title: 'Zoom in (+)',
      onclick: function () { cfgZoomStep(1); } }));
    g1.appendChild(h('button', { class: 'btn subtle', text: 'Fit', title: 'Fit the whole program on screen (F)',
      onclick: cfgFit }));
    g1.appendChild(h('button', { class: 'btn subtle', text: '1:1', title: 'Back to 100% (0)',
      onclick: function () { cfgZoomTo(1); } }));

    var g2 = grp();
    cfg.showSel = sel('Show',
      'Which lines the blocks list: every line, or only the programs called, the motion (with the frame, tool and offset lines that govern it), the registers, or the I/O. The arrows and block titles stay either way. (V)',
      state.flowShow, CFG_SHOW_ORDER.map(function (k) { return [k, CFG_SHOW[k].label]; }),
      cfgSetShow);
    g2.appendChild(cfg.showSel);
    var structLbl = h('label', { title: 'With a filter on, also list the labels, jumps, IF/ELSE/ENDIF, SELECT cases and END — to read the branch conditions alongside what you are tracing' });
    cfg.structBox = h('input', { type: 'checkbox' });
    cfg.structBox.checked = !!state.flowStructure;
    cfg.structBox.disabled = cfgShowKind() === null;
    cfg.structBox.addEventListener('change', function () {
      state.flowStructure = cfg.structBox.checked;
      savePrefs();
      cfgApplyShow();
      cfgRebuild(cfgAnchor());
      cfgPaintHint();
    });
    structLbl.appendChild(cfg.structBox);
    structLbl.appendChild(document.createTextNode(' structure'));
    g2.appendChild(structLbl);
    var expLbl = h('label', { title: 'List each called program’s lines under its CALL, and their calls under theirs — so a wrapper that is nothing but CALLs shows the moves, registers or I/O it actually runs. Double-click a listed line to open that program there.' });
    cfg.expandBox = h('input', { type: 'checkbox' });
    cfg.expandBox.checked = !!state.flowExpand;
    cfg.expandBox.addEventListener('change', function () {
      state.flowExpand = cfg.expandBox.checked;
      savePrefs();
      var a = cfgAnchor();
      cfgBuildCards();          // the expansions are rows of their own
      cfgPaintFocus();
      cfgRebuild(a);
      cfgPaintHint();
    });
    expLbl.appendChild(cfg.expandBox);
    expLbl.appendChild(document.createTextNode(' expand calls'));
    g2.appendChild(expLbl);
    g2.appendChild(sel('Layout',
      'Column keeps one stack with the jumps arcing through the gutter. Chart spreads branches sideways and routes every jump at right angles in its own lane. (C)',
      state.flowLayout, [['column', 'column'], ['chart', 'chart']],
      function (v) { state.flowLayout = v; savePrefs(); cfgFit(); }));
    g2.appendChild(sel('Gaps',
      'Room between blocks and between the lanes the arrows run down. Wider pulls a knot of overlapping jumps apart; it does not change the size of the text. (S)',
      state.flowGaps, [['tight', 'tight'], ['normal', 'normal'], ['wide', 'wide']],
      function (v) { state.flowGaps = v; savePrefs(); cfgRebuild(cfgAnchor()); }));

    var g3 = grp();
    g3.appendChild(sel('Detail',
      'How much of each block is drawn. Auto swaps as you zoom: every line, then the block’s own !*** banner comment *** with what it contains and calls, then a bar per block whose height is its line count.',
      state.flowDetail,
      [['auto', 'auto'], ['full', 'every line'], ['compact', 'headings'], ['map', 'bars']],
      function (v) {
        state.flowDetail = v;
        savePrefs();
        var a = cfgAnchor();
        cfgApplyTier(v === 'auto' ? cfgTierFor(cfgView.k, cfgTier) : v);
        cfgRebuild(a);
      }));
    var miniLbl = h('label', { title: 'Show the overview strip beside the graph' });
    var miniBox = h('input', { type: 'checkbox' });
    miniBox.checked = !!state.flowMini;
    miniBox.addEventListener('change', function () {
      state.flowMini = miniBox.checked;
      savePrefs();
      cfg.mini.classList.toggle('hidden', !state.flowMini);
      cfgDrawMini();
    });
    miniLbl.appendChild(miniBox);
    miniLbl.appendChild(document.createTextNode(' Overview'));
    g3.appendChild(miniLbl);

    bar.appendChild(h('span', { class: 'grp flow-key', title: 'Arrow colours: up is a loop, down is a skip. Dashed is conditional.' }, [
      h('span', { class: 'up', text: '▲ jumps up' }),
      h('span', { class: 'down', text: '▼ jumps down' })
    ]));

    var g4 = grp();
    g4.appendChild(h('button', {
      class: 'btn subtle' + (state.flowHideNav ? ' on' : ''),
      text: state.flowHideNav ? 'Show library' : 'Hide library',
      title: 'Hide the program library to give the graph the whole window. Only this tab — the library comes back on Code, Search and the rest. The ☰ in the header hides it everywhere.',
      onclick: function () {
        state.flowHideNav = !state.flowHideNav;
        savePrefs();
        applyFlowNav();
        render();
      }
    }));
  }

  /* ---- cards ---- */

  function cfgBuildCards() {
    var p = cfg.p, flow = cfg.flow;
    cfg.col.innerHTML = '';
    cfg.cards = [];
    cfg.rows = [];
    cfg.budget = { left: CFG_EXPAND_MAX };   // shared by every expansion in the program
    if (!flow.blocks.length) {
      cfg.col.appendChild(h('p', { class: 'muted', text: 'No executable lines in ' + p.parsed.name + '.' }));
      return;
    }
    flow.blocks.forEach(function (b) {
      var card = h('div', { class: 'flow-card ' + b.kind.replace(' ', '-'), 'data-block': String(b.idx) });

      /* b.startNum can be a blank line: buildFlow buffers the blanks and
       * comments above a label and hands them to the block that follows. Aim
       * the ↗ at the first line that actually says something, which is also
       * the first row drawn in the card. */
      var firstShown = b.lines.filter(cfgSpeaks)[0];
      var gotoNum = firstShown ? firstShown.num : b.startNum;

      var head = h('div', { class: 'fc-head' }, [
        h('span', { class: 'fc-title' + (b.kind === 'normal' ? ' anon' : ''), text: b.title }),
        b.kind === 'normal' ? null : h('span', { class: 'fc-range', text: 'lines ' + b.startNum + '–' + b.endNum }),
        h('span', { class: 'fc-spacer' }),
        h('button', {
          class: 'fc-goto', text: '↗', 'data-ln': String(gotoNum), 'aria-label': 'Go to code',
          title: 'Go to code — opens ' + p.parsed.name + ' at line ' + gotoNum
        })
      ]);
      card.appendChild(head);

      /* Which blocks lead here. In a jump-heavy program "how does it even
       * reach this line" is the constant question, and at full detail the
       * arrows alone do not answer it once there are more than a handful. */
      if (b.inbound.length) {
        var inRow = h('div', { class: 'fc-in' }, [h('span', { class: 'fc-in-label', text: 'from' })]);
        b.inbound.forEach(function (e) {
          var src = flow.blocks[e.from];
          var atLine = e.kind === 'fall' ? (src ? src.endNum : b.startNum) : e.fromLine;
          inRow.appendChild(h('button', {
            class: 'fc-in-chip ' + e.kind, 'data-ln': String(atLine),
            text: (e.kind === 'fall' ? '↓ ' : '↷ ') + atLine,
            title: (e.kind === 'fall' ? 'falls through from line ' + atLine
              : (e.kind === 'cond' ? 'conditional jump from line ' : 'jump from line ') + atLine) +
              (src ? ' · ' + src.title : '') + ' — click to pin that line and go to it'
          }));
        });
        card.appendChild(inRow);
      }

      var body = h('div', { class: 'fc-body' });
      b.lines.forEach(function (l) {
        if (!cfgSpeaks(l)) return;
        var row = h('div', {
          class: 'fc-line' + (l.comment !== null ? ' cmt' : ''),
          'data-ln': String(l.num),
          title: 'Line ' + l.num + ' — click to pin it, double-click to open it in the code'
        }, [
          h('span', { class: 'fc-ln', text: String(l.num) }),
          h('span', { class: 'fc-src', text: (l.motion ? l.motion + ' ' : '') + l.text })
        ]);
        var rowObj = { el: row, card: card, idx: b.idx, num: l.num, kinds: cfgKinds(l), refs: cfgRefs(l) };
        cfg.rows.push(rowObj);
        body.appendChild(row);
        if (state.flowExpand) {
          var callee = FL.callTarget(l);
          if (callee && !state.flowIgnore[callee]) {
            cfgSubRows(body, FL.expandCall(state.programs, callee, {
              ignore: state.flowIgnore, stack: [p.parsed.name], maxDepth: CFG_EXPAND_DEPTH, budget: cfg.budget
            }), rowObj, card, b.idx);
          }
        }
      });
      card.appendChild(body);

      var cap = cfgCaption(b);
      if (cap) card.appendChild(h('div', { class: 'fc-cap', text: cap }));
      card.appendChild(h('div', { class: 'fc-sum', text: cfgSummary(b) }));

      var visCalls = b.calls.filter(function (n) { return !state.flowIgnore[n]; });
      if (visCalls.length) {
        var cc = h('div', { class: 'fc-calls' });
        cfgCounted(visCalls).forEach(function (c) {
          var known = !!state.programs[c.name];
          cc.appendChild(h('span', {
            class: 'chip read' + (known ? '' : ' absent'),
            text: '→ ' + c.name + (c.n > 1 ? ' ×' + c.n : ''),
            'data-prog': known ? c.name : null,
            title: known
              ? 'Open ' + c.name + (c.n > 1 ? ' — called ' + c.n + ' times in this block' : '')
              : c.name + ' is not in the library'
          }));
        });
        card.appendChild(cc);
      }

      flow.edges.filter(function (e) { return e.from === b.idx && e.missing; })
        .forEach(function (e) {
          card.appendChild(h('div', { class: 'fc-missing', text: '⚠ jumps to ' + e.label + ' — label not defined' }));
        });

      cfg.cards.push(card);
      cfg.col.appendChild(card);
    });
    cfgApplyShow();
    cfgPaintLine();
  }

  function cfgSpeaks(l) { return l.comment !== null || String(l.text).trim() !== ''; }

  /* ---- expanded calls ----
   *
   * A called program's lines, listed under the CALL that runs them and
   * indented a level per call. They are rows like any other as far as the
   * Show filter goes, and a CALL row stays listed whenever anything under it
   * does — so "moves" on a wrapper that is nothing but CALLs shows each CALL
   * with the motion it runs. They are not pinnable: the pin is a line of THIS
   * program, and line 4 of a callee is not line 4 here. Double-click opens
   * the callee at that line. */
  var CFG_EXPAND_DEPTH = 6;      // call levels listed below the open program
  var CFG_EXPAND_MAX = 4000;     // lines listed across every expansion

  var CFG_EXPAND_NOTE = {
    missing: function (n) { return '⚠ ' + n + ' is not in the library'; },
    recursion: function (n) { return '↻ ' + n + ' is already running above — not expanded again'; },
    depth: function (n) { return '… ' + n + ' is more than ' + CFG_EXPAND_DEPTH + ' calls deep — not expanded'; },
    truncated: function () { return '… stopped listing after ' + CFG_EXPAND_MAX + ' lines'; }
  };

  function cfgSubRows(into, tree, parentRow, card, idx) {
    var box = h('div', { class: 'fc-sub' });
    function note() {
      var el = h('div', { class: 'fc-line sub note' }, [
        h('span', { class: 'fc-ln', text: '' }),
        h('span', { class: 'fc-src', text: CFG_EXPAND_NOTE[tree.note](tree.prog) })
      ]);
      cfg.rows.push({ el: el, card: card, idx: idx, num: null, sub: true, note: true, kinds: ['note'], refs: [], parent: parentRow });
      box.appendChild(el);
    }
    if (tree.note && tree.note !== 'truncated') note();
    tree.lines.forEach(function (n) {
      var l = n.line;
      var el = h('div', {
        class: 'fc-line sub' + (l.comment !== null ? ' cmt' : ''),
        'data-subprog': tree.prog, 'data-subln': String(l.num),
        title: tree.prog + ' line ' + l.num + ' — double-click to open it in the code'
      }, [
        h('span', { class: 'fc-ln', text: String(l.num) }),
        h('span', { class: 'fc-src', text: (l.motion ? l.motion + ' ' : '') + l.text })
      ]);
      var r = { el: el, card: card, idx: idx, num: null, sub: true, kinds: cfgKinds(l), refs: [], parent: parentRow };
      cfg.rows.push(r);
      box.appendChild(el);
      if (n.call) cfgSubRows(box, n.call, r, card, idx);
    });
    if (tree.note === 'truncated') note();
    into.appendChild(box);
  }

  /* ---- what a line is about: the Show filter, and a pinned line's kin ---- */

  var CFG_IO_RE = /\b(?:DI|DO|RI|RO|GI|GO|AI|AO|SI|SO|UI|UO|WI|WO|F|M|TB)\[/;
  var CFG_REG_RE = /\b(?:R|PR|SR|AR)\[/;
  var CFG_SETUP_RE = /^(?:UFRAME_NUM|UTOOL_NUM|OFFSET CONDITION|TOOL_OFFSET CONDITION|OVERRIDE|PAYLOAD)\b/;
  var CFG_FLOW_RE = /^(?:LBL\[|END$|ABORT$|IF\b.*\bTHEN$|ELSE\b|ENDIF\b|SELECT\b|=\s*\d|FOR\b|ENDFOR\b)|\b(?:JMP|TIMEOUT\s*,|Skip\s*,)\s*LBL\[/;

  function cfgKinds(l) {
    if (l.comment !== null) return ['cmt'];
    var t = String(l.text).trim();
    var bare = t.replace(/\[[^\]]*\]/g, '[]');   // a DI[1:RUN MODE] name is not an instruction
    var k = [];
    if (CFG_FLOW_RE.test(bare)) k.push('flow');
    if (/\b(?:CALL|RUN)\s+[A-Z_]/.test(bare)) k.push('call');
    if (l.motion || CFG_SETUP_RE.test(t)) k.push('move');
    if (CFG_REG_RE.test(t)) k.push('reg');
    if (CFG_IO_RE.test(t)) k.push('io');
    return k;
  }

  /* Everything a line touches by name: R[5], DO[3], LBL[10], P[2], and the
   * program it calls. Two lines sharing one are kin. */
  function cfgRefs(l) {
    if (l.comment !== null) return [];
    var t = String(l.text), out = [], m;
    var re = /\b([A-Z]{1,6})\[\s*(\d+)/g;
    while ((m = re.exec(t)) !== null) out.push(m[1] + '[' + parseInt(m[2], 10) + ']');
    m = t.replace(/\[[^\]]*\]/g, '[]').match(/\b(?:CALL|RUN)\s+([A-Z_][A-Z0-9_]*)/);
    if (m) out.push('CALL ' + m[1]);
    return out;
  }

  /* The Show filter folds the lines away rather than rebuilding the cards,
   * so pinning, isolation and the geometry anchor all survive a switch. A
   * pinned line is never folded: it is the one you are reading. */
  function cfgApplyShow() {
    var want = cfgShowKind();
    cfg.canvas.classList.toggle('filtered', want !== null);
    var lit = cfg.cards.map(function () { return 0; });
    cfg.rows.forEach(function (r) { r.kidOn = false; });
    // children follow their parent in cfg.rows, so walking backwards settles
    // every expanded line before the CALL that runs it
    for (var i = cfg.rows.length - 1; i >= 0; i--) {
      var r = cfg.rows[i];
      var on = (!r.sub && r.num === state.flowLine) || r.note || r.kidOn || cfgShowKeeps(r.kinds);
      r.on = on;
      r.el.classList.toggle('off', !on);
      if (on) lit[r.idx]++;
      if (on && r.parent) r.parent.kidOn = true;
    }
    // a block with nothing left to list drops its empty body padding too
    cfg.cards.forEach(function (c, i) { c.classList.toggle('bare', want !== null && !lit[i]); });
  }

  function cfgSetShow(v) {
    if (!CFG_SHOW[v]) return;
    state.flowShow = v;
    savePrefs();
    if (!cfg) return;
    var s = cfg.showSel && cfg.showSel.querySelector('select');
    if (s && s.value !== v) s.value = v;
    if (cfg.structBox) cfg.structBox.disabled = cfgShowKind() === null;
    cfgApplyShow();
    /* A filter is a request to read lines, and the bars tier draws none. With
     * auto detail, come in to the headings tier, which lists the filtered
     * lines — otherwise the pick changes nothing on screen. A detail chosen
     * by hand is left alone. */
    if (cfgShowKind() !== null && cfgTier === 'map' && state.flowDetail === 'auto') {
      // Fit can hold the zoom at the bars ceiling itself, where a zoom to it
      // is a no-op: then the tier is switched in place instead
      if (cfgView.k < CFG_TIER_MAX.map) cfgZoomTo(CFG_TIER_MAX.map);
      else { var an = cfgAnchor(); cfgApplyTier('compact'); cfgRebuild(an); }
    } else {
      cfgRebuild(cfgAnchor());
    }
    cfgPaintHint();
  }

  /* ---- the pinned line ----
   *
   * Click a line and it stays lit: the arrows it takes stay drawn solid with
   * the blocks they reach outlined, and every other line that touches what
   * it touches — the same register, I/O point, label or program — is marked.
   * One click answers both "where does this go" and "what else uses this",
   * and it survives panning, zooming and a change of detail, where a hover
   * was gone the moment the pointer moved. */
  function cfgSetLine(num, keep) {
    if (!cfg) return;
    state.flowLine = (num === null || (!keep && num === state.flowLine)) ? null : num;
    cfgPaintLine();
    if (cfgShowKind() !== null) {         // the pin may fold or unfold a line
      var a = cfgAnchor();
      cfgApplyShow();
      cfgRebuild(a);
    } else {
      cfgEmphasise();
      cfgDrawMini();
    }
    cfgPaintHint();
    if (keep && state.flowLine !== null) cfgRevealLine(state.flowLine);
  }

  function cfgPaintLine() {
    var sel = null, refs = {}, kin = 0;
    cfg.rows.forEach(function (r) { if (!r.sub && r.num === state.flowLine) sel = r; });
    if (sel) sel.refs.forEach(function (k) { refs[k] = true; });
    cfg.cards.forEach(function (c) { c.classList.remove('picked'); });
    cfg.rows.forEach(function (r) {
      var isKin = !!sel && r !== sel && r.refs.some(function (k) { return refs[k]; });
      if (isKin) kin++;
      r.el.classList.toggle('sel', r === sel);
      r.el.classList.toggle('kin', isKin);
    });
    if (sel) sel.card.classList.add('picked');
    cfg.sel = sel;
    cfg.kin = kin;
  }

  /* Does this arrow belong to the pinned line — leave from it, or arrive at
   * the label it defines? */
  function cfgOnLine(e, num) {
    if (e.kind === 'fall') return false;
    return e.fromLine === num || (e.to !== null && cfg.labelLine[e.to] === num);
  }

  /* Bring the pinned line into the viewport at the current zoom, unless it is
   * already in it. The coarser tiers do not draw the row, so aim at its block. */
  function cfgRevealLine(num) {
    var r = null;
    cfg.rows.forEach(function (x) { if (!x.sub && x.num === num) r = x; });
    if (!r || !cfg.geom[r.idx]) return;
    var vr = cfg.vp.getBoundingClientRect();
    var tr = (cfgTier === 'full' ? r.el : r.card).getBoundingClientRect();
    if (tr.top >= vr.top && tr.bottom <= vr.bottom && tr.left >= vr.left && tr.right <= vr.right) return;
    var cr = cfg.canvas.getBoundingClientRect();
    var wy = (tr.top + tr.height / 2 - cr.top) / cfgView.k;
    cfgView.y = cfg.vp.clientHeight / 2 - wy * cfgView.k;
    if (cfgChartMode()) {
      var wx = (tr.left - cr.left) / cfgView.k + Math.min(tr.width / cfgView.k, 320) / 2;
      cfgView.x = cfg.vp.clientWidth / 2 - wx * cfgView.k;
    }
    cfgApplyView();
  }

  /* A heading is something the programmer already wrote: TP code is full of
   * !***Appr Conveyor*** banner comments sitting above the label they
   * describe, and buildFlow keeps those with the block that follows them. */
  function cfgCaption(b) {
    // only "!" remarks make headings — a "//PAUSE" is a disabled instruction, not a title
    var isRemark = function (l) { return l.comment !== null && !/^\/\//.test(l.text); };
    var lead = (b.leadIn ? b.lines.slice(0, b.leadIn) : []).filter(isRemark);
    if (!lead.length) lead = b.lines.filter(isRemark);
    var txt = lead.slice(0, 2)
      .map(function (l) {
        return String(l.text).replace(/^\s*!/, '').replace(/^[\s*=_-]+/, '').replace(/[\s*=_-]+$/, '').trim();
      })
      .filter(function (t) { return t; });
    return txt.length ? txt.join(' · ') : null;
  }

  /* What is inside the block — the whole heading for a block with no caption
   * of its own, and a size cue for the ones that have one. */
  function cfgSummary(b) {
    var moves = 0, waits = 0, io = 0, regs = 0, jumps = 0;
    b.lines.forEach(function (l) {
      if (l.comment !== null || !String(l.text).trim()) return;
      var t = String(l.text);
      if (l.motion) moves++;
      if (/^WAIT\b/i.test(t)) waits++;
      if (/\bJMP\b/.test(t)) jumps++;
      if (/^(?:WAIT|IF)\b/i.test(t)) return;   // an = in a test is not a write
      if (/\b(?:DO|RO|GO|AO|SO|UO|F|M)\[[^\]]*\]\s*=/.test(t)) io++;
      if (/(?:^|[^A-Z])R\[[^\]]*\]\s*=/.test(t)) regs++;
    });
    var parts = [cfgPlural(b.activeCount, 'line')];
    if (moves) parts.push(cfgPlural(moves, 'move'));
    if (waits) parts.push(cfgPlural(waits, 'wait'));
    if (io) parts.push(io + ' I/O');
    if (regs) parts.push(cfgPlural(regs, 'register'));
    if (jumps) parts.push(cfgPlural(jumps, 'jump'));
    return parts.join(' · ');
  }

  function cfgPlural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  /* One chip per program called, not one per CALL line: a block that sets
   * three offsets in a row was showing → _SET_OFFS three times over. */
  function cfgCounted(names) {
    var out = [], seen = {};
    names.forEach(function (n) {
      if (seen[n] === undefined) { seen[n] = out.length; out.push({ name: n, n: 1 }); }
      else out[seen[n]].n++;
    });
    return out;
  }

  function cfgIndexLines() {
    cfg.lineBlock = {};
    cfg.labelLine = {};
    cfg.flow.blocks.forEach(function (b) {
      b.lines.forEach(function (l) {
        cfg.lineBlock[l.num] = b.idx;
        if (b.labelNum !== undefined && cfg.labelLine[b.idx] === undefined && /^LBL\[/.test(l.text)) cfg.labelLine[b.idx] = l.num;
      });
    });
  }

  /* ---- tiers and layout ---- */

  function cfgTierFor(k, current) {
    // paired thresholds, so a tier does not flicker while you scrub the wheel
    if (k >= 0.62) return 'full';
    if (k >= 0.55 && current === 'full') return 'full';
    if (k >= 0.30) return 'compact';
    if (k >= 0.26 && current === 'compact') return 'compact';
    return 'map';
  }

  function cfgApplyTier(t) {
    var changed = t !== cfgTier;
    cfgTier = t;
    if (changed && cfgShowKind() !== null) cfgPaintHint();
    cfg.canvas.className = 'flow-canvas tier-' + t + (state.flowFocus === null ? '' : ' isolated') +
      (cfgShowKind() === null ? '' : ' filtered');
    cfg.cards.forEach(function (card, i) {
      var b = cfg.flow.blocks[i];
      // 3.2px of height per real line, so a long block still reads as long
      card.style.height = t === 'map'
        ? Math.max(13, Math.min(220, b.activeCount * 3.2)) + 'px'
        : '';
    });
  }

  /* Which column a block belongs in.
   *
   * A forward jump means "skip the next few blocks", so what it skips is a
   * branch body and belongs one column right; the jump itself becomes a short
   * hop down the spine instead of a long arc past everything.
   *
   * Depth is nesting, not overlap. A chain of IFs produces spans that cross
   * each other — block 7 skips to 9 while block 8 skips to 10 — and counting
   * every span over a block would march the whole middle of the program off to
   * the right one step at a time. Only a span that strictly contains another
   * pushes it further out, and only the longest jump out of any one block
   * counts, because a dispatcher with eight IF…JMPs is offering eight
   * alternatives, not eight nested branches. */
  var CFG_MAX_COL = 4;

  function cfgColumns() {
    var d = [], i;
    for (i = 0; i < cfg.flow.blocks.length; i++) d.push(0);
    var longest = {};
    cfg.flow.edges.forEach(function (e) {
      if (e.to === null || e.kind === 'fall' || e.to <= e.from + 1) return;
      if (longest[e.from] === undefined || e.to > longest[e.from]) longest[e.from] = e.to;
    });
    var spans = Object.keys(longest).map(function (from) {
      return { lo: +from + 1, hi: longest[from] - 1 };
    });
    spans.forEach(function (sp) {
      sp.depth = 0;
      spans.forEach(function (o) {
        if (o === sp) return;
        if (o.lo <= sp.lo && o.hi >= sp.hi && (o.lo < sp.lo || o.hi > sp.hi)) sp.depth++;
      });
    });
    spans.forEach(function (sp) {
      for (var k = sp.lo; k <= sp.hi; k++) if (sp.depth + 1 > d[k]) d[k] = sp.depth + 1;
    });
    return d.map(function (v) { return Math.min(v, CFG_MAX_COL); });
  }

  /* Place the blocks and record geom[] in canvas coordinates. The side gutters
   * are sized from the arrows that actually need them, so no arrow ever runs
   * off the canvas however wide the gaps are set. */
  function cfgRelayout() {
    if (!cfg.cards.length) { cfg.geom = []; return; }
    var gy = cfgGaps().y[cfgTier];
    var pitch = cfgPitch();
    var padL, padR;

    if (cfgChartMode()) {
      cfg.col.classList.add('chart');
      var cw = cfgTier === 'map' ? CFG_CARD_W.chartMap : CFG_CARD_W.chartFull;
      var cols = cfgColumns();
      var lanes = cfgAssignLanes(cols);
      var nCols = Math.max.apply(null, cols) + 1;

      /* Each gap carries two channels: the forward jumps leaving the column on
       * its left and the backward jumps arriving at the column on its right.
       * Size it for exactly those — sizing every gap for the worst channel in
       * the program is what pushes the canvas out to thousands of pixels on a
       * program with one dispatcher. */
      var colX = [0], c;
      for (c = 0; c + 1 < nCols; c++) {
        colX.push(colX[c] + cw + Math.max(cfgGaps().colGap,
          44 + ((lanes.fwd[c] || 0) + (lanes.back[c + 1] || 0)) * pitch));
      }
      cfg.chart = { cols: cols, colX: colX, cw: cw };
      padL = 44 + (lanes.back[0] || 0) * pitch;
      padR = 44 + (lanes.fwd[nCols - 1] || 0) * pitch;

      // width first, then heights — a card's height depends on its width
      cfg.cards.forEach(function (cd, i) {
        cd.style.width = cw + 'px';
        cd.style.left = colX[cols[i]] + 'px';
        cd.style.top = '0px';
      });
      var y = 0;
      cfg.geom = cfg.cards.map(function (cd, i) {
        var hh = cd.offsetHeight;
        cd.style.top = y + 'px';
        var g = { x: colX[cols[i]], y: y, w: cw, h: hh };
        y += hh + gy;
        return g;
      });
      cfg.col.style.height = Math.max(0, y - gy) + 'px';
      cfg.col.style.width = (colX[nCols - 1] + cw) + 'px';
    } else {
      cfg.chart = null;
      cfg.col.classList.remove('chart');
      cfg.cards.forEach(function (cd) { cd.style.width = ''; cd.style.left = ''; cd.style.top = ''; });
      cfg.col.style.height = '';
      cfg.col.style.width = '';
      cfg.col.style.gap = gy + 'px';
      cfg.geom = [];
      padL = 44 + (cfgAssignLanes(null).back[0] || 0) * pitch;
      padR = 24;
    }

    cfg.canvas.style.paddingLeft = padL + 'px';
    cfg.canvas.style.paddingRight = padR + 'px';

    if (cfgChartMode()) {
      // .flow-col is positioned in chart mode, so its own offset is the origin
      var bx = cfg.col.offsetLeft, by = cfg.col.offsetTop;
      cfg.geom.forEach(function (g) { g.x += bx; g.y += by; });
    } else {
      // in column mode a card's own offsets are already canvas-relative
      cfg.geom = cfg.cards.map(function (cd) {
        return { x: cd.offsetLeft, y: cd.offsetTop, w: cd.offsetWidth, h: cd.offsetHeight };
      });
    }
  }

  /* Every jump gets a vertical lane to run down. Lanes are handed out by
   * interval colouring, so two jumps share one only when their spans do not
   * overlap — an index-modulo-N lane drops unrelated arrows on top of each
   * other, which is most of what makes a gutter look like a knot. A forward
   * jump uses the channel right of the rightmost column it touches, a backward
   * jump the one left of the leftmost, so a loop and a skip can never be drawn
   * over each other. */
  function cfgAssignLanes(cols) {
    var jumps = cfg.flow.edges.filter(function (e) { return e.kind !== 'fall' && e.to !== null; });
    if (!cols) {                          // column layout: one shared gutter
      return { fwd: {}, back: { 0: cfgColourLanes(jumps.map(cfgSpan)) } };
    }
    var gf = {}, gb = {}, fwd = {}, back = {};
    jumps.forEach(function (e) {
      var a = cols[e.from], b = cols[e.to];
      if (e.to > e.from) (gf[Math.max(a, b)] = gf[Math.max(a, b)] || []).push(cfgSpan(e));
      else (gb[Math.min(a, b)] = gb[Math.min(a, b)] || []).push(cfgSpan(e));
    });
    Object.keys(gf).forEach(function (g) { fwd[g] = cfgColourLanes(gf[g]); });
    Object.keys(gb).forEach(function (g) { back[g] = cfgColourLanes(gb[g]); });
    return { fwd: fwd, back: back };
  }

  function cfgSpan(e) { return { e: e, t: Math.min(e.from, e.to), b: Math.max(e.from, e.to) }; }

  function cfgColourLanes(items) {
    items.sort(function (a, b) { return a.t - b.t || a.b - b.b; });
    var ends = [];
    items.forEach(function (it) {
      for (var i = 0; i < ends.length; i++) {
        if (ends[i] <= it.t) { ends[i] = it.b; it.e.lane = i; return; }
      }
      it.e.lane = ends.length;
      ends.push(it.b);
    });
    return ends.length;
  }

  /* Changing tier or layout changes every card's position, so the block you
   * were reading would jump away. Pin it: remember which block sits under the
   * viewport centre and where inside it, then put that spot back. */
  function cfgAnchor() {
    if (!cfg || !cfg.geom.length) return null;
    var cy = cfg.vp.clientHeight / 2;
    var worldY = (cy - cfgView.y) / cfgView.k;
    for (var i = 0; i < cfg.geom.length; i++) {
      if (worldY < cfg.geom[i].y + cfg.geom[i].h || i === cfg.geom.length - 1) {
        return {
          idx: i,
          frac: cfg.geom[i].h ? Math.max(0, Math.min(1, (worldY - cfg.geom[i].y) / cfg.geom[i].h)) : 0,
          cy: cy
        };
      }
    }
    return null;
  }

  function cfgRebuild(anchor) {
    cfgApplyTier(cfgTier);
    cfgRelayout();
    if (anchor && cfg.geom[anchor.idx]) {
      cfgView.y = anchor.cy - (cfg.geom[anchor.idx].y + anchor.frac * cfg.geom[anchor.idx].h) * cfgView.k;
    }
    cfgApplyView();
    cfgAfterLayout();
  }

  function cfgAfterLayout() {
    cfgHush();
    cfgDrawEdges();
    cfgDrawMini();
  }

  /* At the bars tier a 13px block is 2px of screen at 15% zoom, and the title
   * inside it is noise. Hide it when it cannot render at a readable size — the
   * overview strip and the hover read-out cover reading at that range. */
  function cfgHush() {
    if (cfgTier !== 'map') {
      cfg.cards.forEach(function (c) { c.classList.remove('hushed'); });
      return;
    }
    cfg.cards.forEach(function (c, i) {
      c.classList.toggle('hushed', (cfg.geom[i] ? cfg.geom[i].h : 0) * cfgView.k < 9);
    });
  }

  /* ---- arrows ---- */

  /* markerUnits defaults to strokeWidth, which multiplies the head by the
   * line — and the width already carries the zoom compensation, so a
   * highlighted arrow ended up wearing a head several times the size of a
   * plain one. Size it in user units and scale it by the zoom alone, so every
   * head is a constant 7px on screen whatever the arrow is doing. */
  function cfgMarker(id, color, inv) {
    var mk = document.createElementNS(NS_SVG, 'marker');
    mk.setAttribute('id', id);
    mk.setAttribute('viewBox', '0 0 10 10');
    mk.setAttribute('refX', '9'); mk.setAttribute('refY', '5');
    mk.setAttribute('markerUnits', 'userSpaceOnUse');
    mk.setAttribute('markerWidth', (7 * inv).toFixed(2));
    mk.setAttribute('markerHeight', (7 * inv).toFixed(2));
    mk.setAttribute('orient', 'auto-start-reverse');
    var p = document.createElementNS(NS_SVG, 'path');
    p.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
    p.setAttribute('fill', color);
    mk.appendChild(p);
    return mk;
  }

  function cfgOnFocus(e) {
    return state.flowFocus !== null && (e.from === state.flowFocus || e.to === state.flowFocus);
  }

  /* Shape and colour only. Width, fade and arrowhead are decided in one pass
   * afterwards, because hovering an arrow changes them for every arrow at once
   * and redrawing the geometry on mousemove would be waste. */
  function cfgRegister(path, e, markerId, ticks) {
    var inv = 1 / Math.max(0.35, cfgView.k);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-linejoin', 'round');
    if (e.kind === 'cond') {
      path.setAttribute('stroke-dasharray', (5 * inv).toFixed(1) + ' ' + (4 * inv).toFixed(1));
    }
    var idx = cfg.drawn.length;
    var dir = null;
    if (ticks) {
      dir = document.createElementNS(NS_SVG, 'path');
      dir.setAttribute('d', ticks);
      dir.setAttribute('fill', path.getAttribute('stroke'));
      cfg.gVis.appendChild(dir);
    }
    cfg.drawn.push({ e: e, path: path, dir: dir, marker: 'url(#' + markerId + ')' });
    cfg.gVis.appendChild(path);

    /* A hairline is not something you can reliably point at, so every arrow
     * gets an invisible fat twin to catch the cursor. They all live in a layer
     * above the visible ones, where hit-testing finds them first. */
    var hit = document.createElementNS(NS_SVG, 'path');
    hit.setAttribute('d', path.getAttribute('d'));
    hit.setAttribute('fill', 'none');
    hit.setAttribute('stroke', 'transparent');
    hit.setAttribute('stroke-width', (11 * inv).toFixed(2));
    hit.setAttribute('data-edge', String(idx));
    cfg.gHit.appendChild(hit);
  }

  /* Point at an arrow and it is the only one drawn solid, with the blocks at
   * both ends outlined — which is the whole question a jump-heavy program
   * raises: where does this one go? */
  function cfgEmphasise() {
    var inv = 1 / Math.max(0.35, cfgView.k);
    var hot = cfg.hoverEdge !== null && cfg.drawn[cfg.hoverEdge] ? cfg.drawn[cfg.hoverEdge].e : null;
    /* A pinned jump line (or label) owns its arrows the way a hovered arrow
     * does, only it stays. A pinned line with no arrows changes nothing here. */
    var pin = state.flowLine;
    var pins = cfg.drawn.map(function (d) { return pin !== null && cfgOnLine(d.e, pin); });
    var anyPin = pins.some(function (x) { return x; });

    cfg.cards.forEach(function (c) { c.classList.remove('hot'); });

    cfg.drawn.forEach(function (d, i) {
      var lit = hot ? i === cfg.hoverEdge : anyPin ? pins[i] : (state.flowFocus === null || cfgOnFocus(d.e));
      var strong = hot ? lit : (lit && (anyPin || state.flowFocus !== null));
      // the fade on everything else carries the emphasis — the lit arrow only
      // needs a nudge, not to go fat
      d.path.setAttribute('stroke-width', ((strong ? 1.7 : 1.3) * inv).toFixed(2));
      d.path.setAttribute('opacity', lit ? '1' : '0.1');
      if (d.dir) d.dir.setAttribute('opacity', lit ? '1' : '0.1');
      if (lit) d.path.setAttribute('marker-end', d.marker);
      else d.path.removeAttribute('marker-end');
    });

    if (hot) {
      if (cfg.cards[hot.from]) cfg.cards[hot.from].classList.add('hot');
      if (cfg.cards[hot.to]) cfg.cards[hot.to].classList.add('hot');
    } else if (anyPin) {
      var home = cfg.lineBlock[pin];
      cfg.drawn.forEach(function (d, i) {
        if (!pins[i]) return;
        [d.e.from, d.e.to].forEach(function (b) {
          if (b !== home && cfg.cards[b]) cfg.cards[b].classList.add('hot');
        });
      });
    }
  }

  function cfgSetHoverEdge(i) {
    if (!cfg || i === cfg.hoverEdge) return;
    cfg.hoverEdge = i;
    if (cfg.drawn.length) cfgEmphasise();
  }

  function cfgDrawEdges() {
    cfg.svg.innerHTML = '';
    cfg.drawn = [];
    if (!cfg.geom.length) return;
    var W = cfg.canvas.offsetWidth, H = cfg.canvas.offsetHeight;
    cfg.svg.setAttribute('width', W); cfg.svg.setAttribute('height', H);
    cfg.svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

    var inv = 1 / Math.max(0.35, cfgView.k);
    var defs = document.createElementNS(NS_SVG, 'defs');
    defs.appendChild(cfgMarker('fc-arr-fall', 'var(--gutter)', inv));
    defs.appendChild(cfgMarker('fc-arr-fwd', 'var(--motion)', inv));
    defs.appendChild(cfgMarker('fc-arr-back', 'var(--lbl)', inv));
    cfg.svg.appendChild(defs);

    cfg.gVis = document.createElementNS(NS_SVG, 'g');
    cfg.gHit = document.createElementNS(NS_SVG, 'g');
    cfg.gHit.setAttribute('class', 'hits');
    cfg.svg.appendChild(cfg.gVis);
    cfg.svg.appendChild(cfg.gHit);

    cfgAssignLanes(cfg.chart ? cfg.chart.cols : null);

    // dimmed arrows first, so the isolated ones draw over them
    cfg.flow.edges.slice()
      .sort(function (a, b) { return (cfgOnFocus(a) ? 1 : 0) - (cfgOnFocus(b) ? 1 : 0); })
      .forEach(function (e) {
        if (e.to === null || !cfg.geom[e.from] || !cfg.geom[e.to]) return;
        if (cfgChartMode()) cfgChartEdge(e);
        else cfgColumnEdge(e);
      });
    cfgEmphasise();
  }

  /* Arrowheads spaced along a jump, so the part of a long one that is on
   * screen says which way it runs without following it to an end. Evenly
   * spaced at about CFG_DIR_GAP screen pixels; a run too short to need one
   * has its real head in view. at(s) gives the point and travel direction a
   * fraction s of the way down the run. One path per jump, however many. */
  var CFG_DIR_GAP = 90;
  function cfgDirTicks(len, at) {
    var inv = 1 / Math.max(0.35, cfgView.k), r = 4.5 * inv, d = '';
    if (len < 40 * inv) return d;
    var n = Math.max(1, Math.round(len / (CFG_DIR_GAP * inv)));
    for (var i = 0; i < n; i++) {
      var p = at((i + 0.5) / n), m = Math.sqrt(p.dx * p.dx + p.dy * p.dy) || 1;
      var ux = p.dx / m * r, uy = p.dy / m * r;
      d += 'M' + (p.x + ux).toFixed(1) + ' ' + (p.y + uy).toFixed(1) +
        'L' + (p.x - ux - uy).toFixed(1) + ' ' + (p.y - uy + ux).toFixed(1) +
        'L' + (p.x - ux + uy).toFixed(1) + ' ' + (p.y - uy - ux).toFixed(1) + 'Z';
    }
    return d;
  }

  /* column layout: a spine in the gutter for fall-through, beziers for jumps */
  function cfgColumnEdge(e) {
    var a = cfg.geom[e.from], b = cfg.geom[e.to];
    var GUT = a.x;
    var path = document.createElementNS(NS_SVG, 'path');
    var mk, ticks;
    if (e.kind === 'fall') {
      var x = GUT - 8;
      path.setAttribute('d', 'M ' + x + ' ' + (a.y + a.h + 1) + ' L ' + x + ' ' + (b.y - 1));
      path.setAttribute('stroke', 'var(--gutter)');
      mk = 'fc-arr-fall';
    } else {
      var back = b.y < a.y;
      var y1 = Math.max(a.y + 2, a.y + a.h - 14);
      var y2 = b.y + Math.min(8, b.h / 2);
      var xr = GUT - 22 - (e.lane || 0) * cfgPitch();
      path.setAttribute('d', 'M ' + GUT + ' ' + y1 +
        ' C ' + xr + ' ' + y1 + ', ' + xr + ' ' + y2 + ', ' + GUT + ' ' + y2);
      path.setAttribute('stroke', back ? 'var(--lbl)' : 'var(--motion)');
      mk = back ? 'fc-arr-back' : 'fc-arr-fwd';
      ticks = cfgDirTicks(Math.abs(y2 - y1), function (s) {
        var t = 0.5 - Math.sin(Math.asin(1 - 2 * s) / 3);   // even steps in y along the bezier
        return {
          x: GUT + (xr - GUT) * 3 * t * (1 - t), y: y1 + (y2 - y1) * s,
          dx: (xr - GUT) * 3 * (1 - 2 * t), dy: (y2 - y1) * 6 * t * (1 - t)
        };
      });
    }
    cfgRegister(path, e, mk, ticks);
  }

  /* chart layout: right-angle routing. Fall-through drops out of the bottom
   * and into the top of the next block; a jump leaves the side of its block,
   * runs down a lane clear of every column it passes, and comes back in at the
   * side of its target. */
  function cfgChartEdge(e) {
    var a = cfg.geom[e.from], b = cfg.geom[e.to];
    var path = document.createElementNS(NS_SVG, 'path');

    if (e.kind === 'fall') {
      var ax = a.x + 30, bx = b.x + 30;
      var y1 = a.y + a.h + 1, y2 = b.y - 1;
      path.setAttribute('d', Math.abs(ax - bx) < 1
        ? 'M ' + ax + ' ' + y1 + ' L ' + ax + ' ' + y2
        : cfgElbow([[ax, y1], [ax, (y1 + y2) / 2], [bx, (y1 + y2) / 2], [bx, y2]], 8));
      path.setAttribute('stroke', 'var(--gutter)');
      cfgRegister(path, e, 'fc-arr-fall');
      return;
    }

    var back = e.to < e.from;
    var lane = e.lane || 0, pitch = cfgPitch();
    var x0, x1, xc;
    if (back) {
      x0 = a.x; x1 = b.x;
      xc = Math.min(a.x, b.x) - 22 - lane * pitch;
    } else {
      x0 = a.x + a.w; x1 = b.x + b.w;
      xc = Math.max(a.x + a.w, b.x + b.w) + 22 + lane * pitch;
    }
    var ya = a.y + Math.max(10, a.h - 14);      // leaves at the jump line
    var yb = b.y + Math.min(10, b.h / 2);       // arrives at the top of the target
    path.setAttribute('d', cfgElbow([[x0, ya], [xc, ya], [xc, yb], [x1, yb]], 8));
    path.setAttribute('stroke', back ? 'var(--lbl)' : 'var(--motion)');
    cfgRegister(path, e, back ? 'fc-arr-back' : 'fc-arr-fwd', cfgDirTicks(Math.abs(yb - ya), function (s) {
      return { x: xc, y: ya + (yb - ya) * s, dx: 0, dy: yb - ya };
    }));
  }

  /* Orthogonal polyline with rounded corners: right angles read as a wiring
   * diagram, and the rounding stops them looking like stair steps. */
  function cfgElbow(pts, r) {
    var d = 'M ' + pts[0][0] + ' ' + pts[0][1];
    for (var i = 1; i < pts.length - 1; i++) {
      var prev = pts[i - 1], p = pts[i], next = pts[i + 1];
      var rr = Math.min(r,
        (Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1])) / 2,
        (Math.abs(next[0] - p[0]) + Math.abs(next[1] - p[1])) / 2);
      var inDx = cfgSign(p[0] - prev[0]), inDy = cfgSign(p[1] - prev[1]);
      var outDx = cfgSign(next[0] - p[0]), outDy = cfgSign(next[1] - p[1]);
      d += ' L ' + (p[0] - inDx * rr) + ' ' + (p[1] - inDy * rr);
      d += ' Q ' + p[0] + ' ' + p[1] + ' ' + (p[0] + outDx * rr) + ' ' + (p[1] + outDy * rr);
    }
    var last = pts[pts.length - 1];
    return d + ' L ' + last[0] + ' ' + last[1];
  }

  function cfgSign(v) { return v > 0 ? 1 : v < 0 ? -1 : 0; }

  /* ---- the view ---- */

  function cfgApplyView() {
    cfg.canvas.style.transform = 'translate(' + cfgView.x.toFixed(1) + 'px,' + cfgView.y.toFixed(1) +
      'px) scale(' + cfgView.k.toFixed(4) + ')';
    if (cfg.zoomRead) cfg.zoomRead.textContent = Math.round(cfgView.k * 100) + '%';
    cfgMiniViewport();
  }

  function cfgZoomTo(k, cx, cy) {
    if (!cfg) return;
    k = Math.max(CFG_KMIN, Math.min(CFG_KMAX, k));
    if (k === cfgView.k) return;
    if (cx === undefined) { cx = cfg.vp.clientWidth / 2; cy = cfg.vp.clientHeight / 2; }
    var wx = (cx - cfgView.x) / cfgView.k, wy = (cy - cfgView.y) / cfgView.k;
    cfgView.k = k;
    cfgView.x = cx - wx * k;
    cfgView.y = cy - wy * k;
    cfgApplyView();

    var want = state.flowDetail === 'auto' ? cfgTierFor(cfgView.k, cfgTier) : state.flowDetail;
    if (want !== cfgTier) { var a = cfgAnchor(); cfgApplyTier(want); cfgRebuild(a); }
    else { cfgHush(); cfgScheduleEdges(); }
  }

  /* One stop along the ladder from wherever the view is now, so a press or a
   * wheel notch after a free zoom or a Fit still lands on a round number.
   * cx/cy hold a point still under the step — the pointer, for the wheel. */
  function cfgZoomStep(dir, cx, cy) {
    var k = cfgView.k, eps = 1e-4, i;
    if (dir > 0) {
      for (i = 0; i < CFG_KSTEPS.length; i++) {
        if (CFG_KSTEPS[i] > k + eps) { cfgZoomTo(CFG_KSTEPS[i], cx, cy); return; }
      }
      cfgZoomTo(CFG_KMAX, cx, cy);
      return;
    }
    for (i = CFG_KSTEPS.length - 1; i >= 0; i--) {
      if (CFG_KSTEPS[i] < k - eps) { cfgZoomTo(CFG_KSTEPS[i], cx, cy); return; }
    }
    cfgZoomTo(CFG_KMIN, cx, cy);
  }

  /* A wheel notch is one stop on the ladder; a trackpad is not. A wheel
   * reports in lines or pages, or in a pixel lump of about a notch’s worth,
   * while a trackpad streams small pixel deltas — snapping those would fly
   * across the whole range, so they stay continuous, as a pinch does. */
  var CFG_NOTCH_PX = 40;
  function cfgWheelIsNotch(ev, dy) {
    if (ev.ctrlKey) return false;           // trackpad pinch
    if (ev.deltaMode !== 0) return true;    // lines or pages: only a wheel
    return Math.abs(dy) >= CFG_NOTCH_PX;
  }

  /* Only the stroke width depends on zoom, so redrawing the arrows can wait
   * for the wheel to settle. */
  var cfgEdgeTimer = null;
  function cfgScheduleEdges() {
    clearTimeout(cfgEdgeTimer);
    cfgEdgeTimer = setTimeout(function () { if (cfg) cfgDrawEdges(); }, 90);
  }

  function cfgCentre(k) {
    var cw = cfg.canvas.offsetWidth, ch = cfg.canvas.offsetHeight;
    cfgView.k = k;
    cfgView.x = cw * k < cfg.vp.clientWidth ? (cfg.vp.clientWidth - cw * k) / 2 : 8;
    cfgView.y = ch * k < cfg.vp.clientHeight ? (cfg.vp.clientHeight - ch * k) / 2 : 8;
    cfgApplyView();
  }

  function cfgFitScale() {
    var cw = cfg.canvas.offsetWidth, ch = cfg.canvas.offsetHeight;
    if (!cw || !ch) return 1;
    return Math.max(CFG_FIT_FLOOR, Math.min(1,
      Math.min((cfg.vp.clientWidth - 16) / cw, (cfg.vp.clientHeight - 16) / ch)));
  }

  /* Fitting and auto-detail chase each other: a coarser tier makes the program
   * fit, which raises the zoom, which asks for a finer tier again. So solve it
   * as a fixed point — try a tier, measure, stop when the zoom that tier fits
   * at is the zoom that tier belongs to. If two tiers trade places, keep the
   * coarser one and hold the zoom at its ceiling, so "auto" never lands in a
   * state its own rule disagrees with. */
  function cfgFit() {
    if (!cfg || !cfg.cards.length) return;
    if (state.flowDetail !== 'auto') {
      cfgApplyTier(state.flowDetail);
      cfgRelayout();
      cfgCentre(cfgFitScale());
    } else {
      var t = cfgTier, k = 1, seen = [];
      for (var pass = 0; pass < 4; pass++) {
        cfgApplyTier(t);
        cfgRelayout();
        k = cfgFitScale();
        var want = cfgTierFor(k, t);
        if (want === t) break;
        if (seen.indexOf(want) !== -1) {          // oscillating — take the coarser
          t = CFG_TIERS[Math.max(CFG_TIERS.indexOf(want), CFG_TIERS.indexOf(t))];
          cfgApplyTier(t);
          cfgRelayout();
          k = Math.min(cfgFitScale(), CFG_TIER_MAX[t]);
          break;
        }
        seen.push(t);
        t = want;
      }
      cfgCentre(Math.min(k, CFG_TIER_MAX[t]));
    }
    cfgAfterLayout();
  }

  /* ---- pointer ---- */

  function cfgCapture(el, id, on) {
    try { if (on) el.setPointerCapture(id); else el.releasePointerCapture(id); }
    catch (e) { /* not capturable */ }
  }

  function cfgUpTo(target, cls, stop) {
    var t = target;
    while (t && t !== stop) {
      if (t.classList && t.classList.contains(cls)) return t;
      t = t.parentNode;
    }
    return null;
  }

  function cfgAttrAt(target, name, stop) {
    var t = target;
    while (t && t !== stop) {
      if (t.getAttribute) {
        var v = t.getAttribute(name);
        if (v !== null) return v;
      }
      t = t.parentNode;
    }
    return null;
  }

  function cfgWire() {
    var vp = cfg.vp, canvas = cfg.canvas;
    var drag = null, press = null;

    vp.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var dy = ev.deltaY * (ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? vp.clientHeight : 1);
      if (ev.shiftKey) {                        // shift+wheel scrolls, for reading
        cfgView.y -= dy;
        cfgApplyView();
        return;
      }
      var r = vp.getBoundingClientRect();
      var cx = ev.clientX - r.left, cy = ev.clientY - r.top;
      if (cfgWheelIsNotch(ev, dy)) { cfgZoomStep(dy > 0 ? -1 : 1, cx, cy); return; }
      // ctrlKey arrives from a trackpad pinch: same gesture, finer steps
      var rate = ev.ctrlKey ? 0.010 : 0.0011;
      cfgZoomTo(cfgView.k * Math.exp(-dy * rate), cx, cy);
    }, { passive: false });

    /* A left drag pans only from the background: inside a block the browser is
     * left alone so the program text can be selected. The middle button pans
     * from anywhere, including across a block. */
    vp.addEventListener('pointerdown', function (ev) {
      var hit = cfgUpTo(ev.target, 'flow-card', canvas);
      if (ev.button === 1 || (ev.button === 0 && !hit)) {
        // no autoscroll cursor, and no selection started underneath — without
        // this a pan sweeps a selection across every block it passes over
        ev.preventDefault();
        drag = { x: ev.clientX, y: ev.clientY, ox: cfgView.x, oy: cfgView.y, moved: 0, hit: hit };
        cfgCapture(vp, ev.pointerId, true);
        vp.classList.add('panning');
        cfgHideTip();
        cfgSetHoverEdge(null);
        return;
      }
      if (ev.button === 0) {
        press = {
          card: hit,
          ln: cfgAttrAt(ev.target, 'data-ln', canvas),
          code: !!cfgUpTo(ev.target, 'fc-goto', canvas),
          sub: cfgAttrAt(ev.target, 'data-subprog', canvas),
          chip: !!cfgUpTo(ev.target, 'fc-in-chip', canvas),
          prog: cfgAttrAt(ev.target, 'data-prog', canvas),
          x: ev.clientX, y: ev.clientY
        };
      }
    });

    vp.addEventListener('pointermove', function (ev) {
      if (drag) {
        var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
        drag.moved = Math.max(drag.moved, Math.abs(dx) + Math.abs(dy));
        cfgView.x = drag.ox + dx;
        cfgView.y = drag.oy + dy;
        cfgApplyView();
        return;
      }
      // a press that turns into a drag is the user selecting text, not a click
      if (press && Math.abs(ev.clientX - press.x) + Math.abs(ev.clientY - press.y) > 4) press = null;
      var onEdge = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-edge');
      cfgSetHoverEdge(onEdge === null || onEdge === undefined ? null : parseInt(onEdge, 10));
      cfgHoverTip(ev);
    });

    vp.addEventListener('pointerup', function (ev) {
      if (drag) {
        var wasClick = drag.moved < 4, hit = drag.hit;
        drag = null;
        vp.classList.remove('panning');
        cfgCapture(vp, ev.pointerId, false);
        /* Pointer capture retargets this event to the viewport, so the block
         * has to come from the press, not from ev.target. */
        if (wasClick) cfgSetFocus(hit);
        return;
      }
      if (!press) return;
      var pr = press;
      press = null;
      // most specific first: a → chip, the ↗, a from-chip, a line, then the block
      if (pr.prog) { state.selected = pr.prog; render(); }
      else if (pr.ln !== null && pr.code) gotoLine(cfg.p.parsed.name, parseInt(pr.ln, 10));
      else if (pr.ln !== null) cfgSetLine(parseInt(pr.ln, 10), pr.chip);
      else if (pr.sub !== null) { /* an expanded line: double-click opens it */ }
      else cfgSetFocus(pr.card);
    });

    /* The code opens on a double click now that a single one pins. The two
     * clicks have toggled the pin off again by the time this fires, so put it
     * back: the line should still be lit when the Flow tab comes round again. */
    vp.addEventListener('dblclick', function (ev) {
      var sp = cfgAttrAt(ev.target, 'data-subprog', canvas);
      if (sp !== null) {
        ev.preventDefault();
        if (state.programs[sp]) gotoLine(sp, parseInt(cfgAttrAt(ev.target, 'data-subln', canvas), 10));
        return;
      }
      var ln = cfgAttrAt(ev.target, 'data-ln', canvas);
      if (ln === null || !cfgUpTo(ev.target, 'fc-line', canvas)) return;
      ev.preventDefault();
      state.flowLine = parseInt(ln, 10);
      gotoLine(cfg.p.parsed.name, state.flowLine);
    });

    vp.addEventListener('pointercancel', function () {
      drag = null; press = null; vp.classList.remove('panning');
    });
    vp.addEventListener('pointerleave', function () {
      cfgHideTip();
      cfgSetHoverEdge(null);
    });

    var miniDrag = false;
    cfg.mini.addEventListener('pointerdown', function (ev) {
      ev.preventDefault();            // no text selection while scrubbing
      miniDrag = true;
      cfgCapture(cfg.mini, ev.pointerId, true);
      cfgMiniSeek(ev);
    });
    cfg.mini.addEventListener('pointermove', function (ev) { if (miniDrag) cfgMiniSeek(ev); });
    cfg.mini.addEventListener('pointerup', function (ev) {
      miniDrag = false;
      cfgCapture(cfg.mini, ev.pointerId, false);
    });

    // the viewport is user-resizable, and the overview is scaled to its height
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        if (!cfg || cfg.vp !== vp) return;
        if (!cfg.fill && cfg.stage.style.height) cfgStageH = cfg.stage.style.height;
        cfgDrawMini();
      }).observe(vp);
    }
  }

  /* Isolation: the clicked block plus every block an arrow runs to or from.
   * Everything else recedes, and so do the arrows that miss it. Handled in
   * place rather than through render(), so the zoom and pan stay put. */
  function cfgSetFocus(card) {
    if (!cfg) return;
    if (!card) state.flowFocus = null;
    else {
      var idx = parseInt(card.getAttribute('data-block'), 10);
      state.flowFocus = state.flowFocus === idx ? null : idx;
    }
    cfgPaintFocus();
    cfgDrawEdges();
    cfgPaintHint();
  }

  function cfgPaintFocus() {
    var focus = state.flowFocus;
    var related = {};
    if (focus !== null) {
      related[focus] = true;
      cfg.flow.edges.forEach(function (e) {
        if (e.from === focus && e.to !== null) related[e.to] = true;
        if (e.to === focus) related[e.from] = true;
      });
    }
    cfg.canvas.classList.toggle('isolated', focus !== null);
    cfg.cards.forEach(function (c, i) {
      c.classList.remove('focus', 'related', 'dimmed');
      if (focus === null) return;
      c.classList.add(i === focus ? 'focus' : (related[i] ? 'related' : 'dimmed'));
    });
  }

  function cfgPaintHint() {
    if (!cfg) return;
    cfg.hint.innerHTML = '';
    var focus = state.flowFocus, sel = cfg.sel;
    /* The filter says what it did, so a pick is never silent — at the bars
     * tier, or with a detail chosen by hand, the fold is not visible. */
    if (cfgShowKind() !== null) {
      var mine = cfg.rows.filter(function (r) { return !r.sub; });
      var shown = mine.filter(function (r) { return r.on; }).length;
      var fromCalls = cfg.rows.filter(function (r) { return r.sub && !r.note && r.on; }).length;
      var txt = 'Showing ' + CFG_SHOW[state.flowShow].label + ' — ' + shown + ' of ' + cfgPlural(mine.length, 'line');
      if (fromCalls) txt += ' + ' + fromCalls + ' from called programs';
      if (!state.flowExpand && cfgShowKind() !== 'call') {
        var called = {};
        cfg.flow.blocks.forEach(function (b) {
          b.calls.forEach(function (n) { if (!state.flowIgnore[n] && state.programs[n]) called[n] = true; });
        });
        var nCalled = Object.keys(called).length;
        if (nCalled) txt += '; tick expand calls to look inside the ' + cfgPlural(nCalled, 'called program');
      }
      if (cfgTier === 'map') txt += '; zoom in to read them';
      cfg.hint.appendChild(h('span', { class: 'flow-show-note', text: txt + '. ' }));
    }
    if (focus === null && !sel) {
      cfg.hint.appendChild(document.createTextNode(
        'Wheel zooms, dragging the background pans (or middle-drag anywhere), shift+wheel scrolls. Dashed arrows are conditional. Hover an arrow to trace it, click a block to isolate its jumps, click a line to pin it, ↗ or double-click a line to open the code.'));
      return;
    }
    if (focus !== null) {
      cfg.hint.appendChild(document.createTextNode('Isolated ' + cfg.flow.blocks[focus].title +
        ' — only the arrows into and out of it are drawn, and the blocks they connect stay lit. '));
      cfg.hint.appendChild(h('button', {
        class: 'btn subtle', text: 'Show all',
        onclick: function () { cfgSetFocus(null); }
      }));
    }
    if (sel) {
      var arrows = cfg.flow.edges.filter(function (e) { return cfgOnLine(e, sel.num); }).length;
      var txt = (focus !== null ? ' · ' : '') + 'Pinned line ' + sel.num;
      if (arrows) txt += ' — its ' + cfgPlural(arrows, 'arrow') + (arrows === 1 ? ' stays' : ' stay') + ' lit';
      if (cfg.kin) txt += (arrows ? ', ' : ' — ') + cfgPlural(cfg.kin, 'other line') + ' share ' + sel.refs.join(' ');
      txt += '. ';
      cfg.hint.appendChild(document.createTextNode(txt));
      cfg.hint.appendChild(h('button', {
        class: 'btn subtle', text: 'Unpin',
        onclick: function () { cfgSetLine(null); }
      }));
    }
  }

  /* The read-out answers "what am I looking at" when the blocks are 3px tall.
   * Screen-sized, so zoom never touches it. */
  function cfgHoverTip(ev) {
    var c = cfgUpTo(ev.target, 'flow-card', cfg.canvas);
    var edge = !c && cfg.hoverEdge !== null && cfg.drawn[cfg.hoverEdge] ? cfg.drawn[cfg.hoverEdge].e : null;
    if (edge && edge.kind === 'fall') edge = null;
    if (!edge && (!c || cfgTier === 'full')) { cfgHideTip(); return; }
    if (!cfgTip) { cfgTip = h('div', { class: 'flow-tip' }); document.body.appendChild(cfgTip); }
    cfgTip.innerHTML = '';
    if (edge) { cfgEdgeTip(edge); cfgPlaceTip(ev); return; }
    var b = cfg.flow.blocks[parseInt(c.getAttribute('data-block'), 10)];
    var cap = cfgCaption(b);
    cfgTip.appendChild(h('div', { class: 't', text: b.title + (cap ? '  ' + cap : '') }));
    cfgTip.appendChild(h('div', { class: 'r', text: 'lines ' + b.startNum + '–' + b.endNum + ' · ' + cfgSummary(b) }));
    var want = cfgShowKind(), tipLines = b.lines.filter(cfgSpeaks);
    if (want !== null) {
      var kept = tipLines.filter(function (l) { return cfgShowKeeps(cfgKinds(l)); });
      if (kept.length) tipLines = kept;
    }
    cfgTip.appendChild(h('pre', {
      text: tipLines.slice(0, 8).map(function (l) {
        return l.num + '  ' + (l.motion ? l.motion + ' ' : '') + l.text;
      }).join('\n')
    }));
    cfgPlaceTip(ev);
  }

  /* Both ends of the jump under the cursor, so a long one need not be
   * followed to find out where it goes. */
  function cfgEdgeTip(e) {
    var src = null;
    cfg.flow.blocks[e.from].lines.forEach(function (l) { if (l.num === e.fromLine) src = l; });
    var up = e.to <= e.from;
    cfgTip.appendChild(h('div', { class: 't', text: (up ? '▲ ' : '▼ ') + 'line ' + e.fromLine + ' → ' +
      cfg.flow.blocks[e.to].title + ', line ' + cfg.labelLine[e.to] }));
    if (src) cfgTip.appendChild(h('pre', { text: src.num + '  ' + (src.motion ? src.motion + ' ' : '') + src.text }));
  }

  function cfgPlaceTip(ev) {
    cfgTip.style.display = 'block';
    cfgTip.style.left = Math.max(4, Math.min(window.innerWidth - cfgTip.offsetWidth - 8, ev.clientX + 14)) + 'px';
    cfgTip.style.top = Math.max(4, Math.min(window.innerHeight - cfgTip.offsetHeight - 8, ev.clientY + 14)) + 'px';
  }

  function cfgHideTip() { if (cfgTip) cfgTip.style.display = 'none'; }

  /* ---- overview strip ---- */

  function cfgDrawMini() {
    if (!cfg) return;
    cfg.minisvg.innerHTML = '';
    cfg.miniGeom = null;
    if (!state.flowMini || !cfg.geom.length) return;
    var mw = cfg.mini.clientWidth, mh = cfg.mini.clientHeight;
    if (!mw || !mh) return;
    cfg.minisvg.setAttribute('viewBox', '0 0 ' + mw + ' ' + mh);

    var padT = 22, padL = 10;
    var contentW = cfg.canvas.offsetWidth, contentH = cfg.canvas.offsetHeight;
    /* Separate scales on the two axes: the strip is a schematic, not a scale
     * drawing, and these programs are far taller than they are wide. */
    var wide = cfgChartMode();
    var sy = (mh - padT - 10) / contentH;
    var sx = wide ? (mw - padL - 62) / contentW : 0;
    cfg.miniGeom = { sx: sx, sy: sy, padT: padT, padL: padL, wide: wide, contentW: contentW, contentH: contentH };

    var g = document.createElementNS(NS_SVG, 'g');
    var lastLabelY = -99;
    cfg.geom.forEach(function (gm, i) {
      var b = cfg.flow.blocks[i];
      var y = padT + gm.y * sy, hgt = Math.max(1.2, gm.h * sy);
      var r = document.createElementNS(NS_SVG, 'rect');
      r.setAttribute('x', (wide ? padL + gm.x * sx : padL + 2).toFixed(2));
      r.setAttribute('y', y.toFixed(2));
      r.setAttribute('width', (wide ? Math.max(3, gm.w * sx) : 34).toFixed(2));
      r.setAttribute('height', hgt.toFixed(2));
      r.setAttribute('rx', '1.5');
      r.setAttribute('fill', b.kind.indexOf('stop') !== -1 ? 'var(--write)'
        : b.kind === 'label' ? 'var(--accent)' : 'var(--gutter)');
      r.setAttribute('opacity', b.kind === 'normal' ? '0.45' : '0.85');
      if (state.flowLine !== null && cfg.lineBlock[state.flowLine] === i) {
        r.setAttribute('fill', 'var(--lbl)');
        r.setAttribute('opacity', '1');
      }
      g.appendChild(r);

      /* Landmarks get a name at true screen size — this is the part that stays
       * readable when the canvas itself is down at 12%. */
      if (b.kind.indexOf('label') === 0 && y - lastLabelY > 11) {
        var t = document.createElementNS(NS_SVG, 'text');
        t.setAttribute('x', (wide ? mw - 58 : padL + 41).toFixed(1));
        t.setAttribute('y', (y + Math.min(hgt, 8)).toFixed(2));
        t.setAttribute('font-size', '9.5');
        t.setAttribute('font-family', 'IBM Plex Mono, monospace');
        t.setAttribute('fill', 'var(--faint)');
        t.textContent = b.title.replace(/^LBL\[(\d+)\]\s*/, '$1 ').slice(0, wide ? 7 : 15);
        g.appendChild(t);
        lastLabelY = y;
      }
    });
    cfg.minisvg.appendChild(g);

    var vpr = document.createElementNS(NS_SVG, 'rect');
    vpr.setAttribute('class', 'vpr');
    vpr.setAttribute('fill', 'var(--accent)'); vpr.setAttribute('fill-opacity', '0.14');
    vpr.setAttribute('stroke', 'var(--accent)'); vpr.setAttribute('stroke-width', '1');
    vpr.setAttribute('rx', '2');
    cfg.minisvg.appendChild(vpr);
    cfgMiniViewport();
  }

  /* The box says which part of the program is on screen. Zoomed right out the
   * visible region is larger than the program, so clamp it to the strip —
   * otherwise it runs off both ends and reads as no box at all. */
  function cfgMiniViewport() {
    if (!cfg || !cfg.miniGeom) return;
    var mg = cfg.miniGeom;
    var vpr = cfg.minisvg.querySelector('.vpr');
    if (!vpr) return;
    var y0 = mg.padT + (-cfgView.y / cfgView.k) * mg.sy;
    var y1 = y0 + (cfg.vp.clientHeight / cfgView.k) * mg.sy;
    y0 = Math.max(mg.padT - 2, y0);
    y1 = Math.min(mg.padT + mg.contentH * mg.sy + 2, y1);
    vpr.setAttribute('y', y0.toFixed(2));
    vpr.setAttribute('height', Math.max(2, y1 - y0).toFixed(2));
    if (mg.wide) {
      var x0 = mg.padL + (-cfgView.x / cfgView.k) * mg.sx;
      var x1 = x0 + (cfg.vp.clientWidth / cfgView.k) * mg.sx;
      x0 = Math.max(mg.padL - 2, x0);
      x1 = Math.min(mg.padL + mg.contentW * mg.sx + 2, x1);
      vpr.setAttribute('x', x0.toFixed(2));
      vpr.setAttribute('width', Math.max(3, x1 - x0).toFixed(2));
    } else {
      vpr.setAttribute('x', (mg.padL - 2).toFixed(2));
      vpr.setAttribute('width', '42');
    }
  }

  function cfgMiniSeek(ev) {
    if (!cfg || !cfg.miniGeom) return;
    var mg = cfg.miniGeom;
    var r = cfg.mini.getBoundingClientRect();
    cfgView.y = cfg.vp.clientHeight / 2 - ((ev.clientY - r.top - mg.padT) / mg.sy) * cfgView.k;
    if (mg.wide && mg.sx > 0) {
      cfgView.x = cfg.vp.clientWidth / 2 - ((ev.clientX - r.left - mg.padL) / mg.sx) * cfgView.k;
    }
    cfgApplyView();
  }

  /* ---- keyboard, and the library-hiding class ---- */

  function cfgKey(ev) {
    if (state.tab !== 'flow' || !cfg) return false;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) return false;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return false;
    if (ev.key === '+' || ev.key === '=') { cfgZoomStep(1); return true; }
    if (ev.key === '-' || ev.key === '_') { cfgZoomStep(-1); return true; }
    if (ev.key === '0') { cfgZoomTo(1); return true; }
    if (ev.key === 'f' || ev.key === 'F') { cfgFit(); return true; }
    if (ev.key === 'c' || ev.key === 'C') {
      state.flowLayout = cfgChartMode() ? 'column' : 'chart';
      savePrefs();
      render();
      return true;
    }
    if (ev.key === 's' || ev.key === 'S') {
      var opts = ['tight', 'normal', 'wide'];
      state.flowGaps = opts[(opts.indexOf(state.flowGaps) + 1) % opts.length];
      savePrefs();
      render();
      return true;
    }
    if (ev.key === 'v' || ev.key === 'V') {
      cfgSetShow(CFG_SHOW_ORDER[(CFG_SHOW_ORDER.indexOf(state.flowShow) + 1) % CFG_SHOW_ORDER.length]);
      return true;
    }
    if (ev.key === 'Escape') {
      if (state.flowFocus !== null) { cfgSetFocus(null); return true; }
      if (state.flowLine !== null) { cfgSetLine(null); return true; }
    }
    return false;
  }

  /* Two ways to lose the 250px library. The header's ☰ hides it on every tab
   * (state.hideNav). The Flow tab has its own, because the graph is wide and
   * the library is the difference between reading it and panning constantly,
   * while on every other tab the library is how a program gets picked. */
  function applyFlowNav() {
    var app = document.querySelector('.app');
    if (!app) return;
    var hidden = !!state.hideNav || (state.tab === 'flow' && !!state.flowHideNav);
    app.classList.toggle('nav-hidden', hidden);
    var btn = document.getElementById('btn-nav');
    if (btn) {
      btn.classList.toggle('on', !!state.hideNav);
      btn.title = state.hideNav ? 'Show the program library (hidden on every tab)' : 'Hide the program library on every tab';
    }
  }

  /* Above the phone breakpoint the sidebar sits in the grid, so ☰ toggles the
   * saved hide; below it the sidebar is a drawer, and ☰ opens that instead. */
  function toggleNav() {
    if (window.matchMedia && window.matchMedia('(max-width: 760px)').matches) { setNav(!navOpen()); return; }
    state.hideNav = !state.hideNav;
    savePrefs();
    applyFlowNav();
  }

  /* ---- checks tab ---- */

  var SEV_LABEL = { error: 'Error', warn: 'Warning', info: 'Info' };
  var RULE_NAMES = {
    'syntax-error': 'Syntax the controller will refuse',
    'point-unreachable': 'Taught point the robot cannot reach',
    'point-limit': 'Taught point past a joint limit',
    'jump-to-missing-label': 'Jump to a missing label',
    'duplicate-label': 'Duplicate label definition',
    'unreachable-code': 'Unreachable code',
    'call-missing-program': 'Call to a program not in the library',
    'handshake-without-motion': 'Handshake without motion (DO=ON → WAIT, no move)',
    'unlabeled-register': 'Unlabeled register',
    'unlabeled-posreg': 'Unlabeled position register',
    'unlabeled-io': 'Unlabeled I/O point',
    'unused-label': 'Label nothing jumps to',
    'register-never-written': 'Register read but never written',
    'labeled-never-used-register': 'Labeled register never used',
    'labeled-never-used-io': 'Labeled I/O never used'
  };

  /* A missing callee that only the controller's own programs call
   * (SV_ADJST → ACSET: a FANUC macro wrapping KAREL, which never has an .LS)
   * follows the sidebar: while "Show all" is off those callers are not
   * listed, and neither is the finding. */
  function furnitureHidden(f) { return !!f.furnitureOnly && !state.showAllProgs; }

  function visibleFindings() {
    return state.findings.filter(function (f) { return !state.hiddenRules[f.rule] && !furnitureHidden(f); });
  }

  /* The problems one program is answerable for: what the "N issues" badge
   * counts, and what the Code view marks in the gutter. Info-level notes stay
   * out — they are observations, not things to go and fix — and a muted check
   * stays out too, so hiding a check in the Checks tab also stops it marking
   * up the listing. (The badge used to read state.findings directly and went
   * on counting checks you had hidden.) */
  function findingsFor(name) {
    return visibleFindings().filter(function (f) {
      return f.severity !== 'info' && f.refs.some(function (r) { return r.prog === name; });
    });
  }

  /* line number -> the findings pointing at it, within one program */
  function findingsByLine(name) {
    var byLine = {};
    findingsFor(name).forEach(function (f) {
      f.refs.forEach(function (r) {
        if (r.prog !== name) return;
        var list = byLine[r.line] || (byLine[r.line] = []);
        if (list.indexOf(f) === -1) list.push(f);
      });
    });
    return byLine;
  }

  function flaggedLines(name) {
    return Object.keys(findingsByLine(name))
      .map(Number)
      .sort(function (a, b) { return a - b; });
  }

  function renderChecks(pane) {
    /* A program the filter named can leave the library under it (removed, or
     * the library cleared), which would otherwise leave the tab stuck showing
     * nothing with no way to tell why. */
    if (state.checksProg && !state.programs[state.checksProg]) state.checksProg = null;
    var only = state.checksProg;

    var picker = h('select', { class: 'prog-select', title: 'Show only the findings that touch one program' });
    picker.appendChild(h('option', { value: '', text: 'All programs' }));
    Object.keys(state.programs).sort().forEach(function (n) {
      var o = h('option', { value: n, text: n });
      if (n === only) o.selected = true;
      picker.appendChild(o);
    });
    picker.addEventListener('change', function () {
      state.checksProg = picker.value || null;
      render();
    });

    var dac = state.checksMode === 'dac';
    var modeBtn = function (mode, label, title) {
      return h('button', {
        class: 'checks-mode' + (state.checksMode === mode ? ' active' : ''), text: label, title: title,
        onclick: function () { state.checksMode = mode; render(); }
      });
    };
    var modes = h('span', { class: 'checks-modes' }, [
      modeBtn('lint', 'Program checks', 'Syntax, labels, calls, handshakes — what the controller or a reader trips over'),
      modeBtn('dac', 'DAC checks' + (state.dacFindings.length ? ' (' + state.dacFindings.filter(function (f) { return f.severity !== 'info'; }).length + ')' : ''),
        'DAC Robotics template rules from dac-standard.json: override, recovery, flags, standard programs, hygiene')
    ]);

    pane.appendChild(h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: dac ? 'DAC checks' : 'Program checks' }),
      modes,
      picker,
      only ? h('span', {
        class: 'chip read', text: 'showing only ' + only + ' ' + '✕',
        title: 'Show every program again',
        onclick: function () { state.checksProg = null; render(); }
      }) : dac
        ? h('span', { class: 'muted', text: state.dacGeneration ? 'recognized as template Gen ' + state.dacGeneration + (state.dacStandard && state.dacStandard.generations && state.dacStandard.generations.current ? ' (current: Gen ' + state.dacStandard.generations.current + ')' : '') : '' })
        : h('span', { class: 'muted', text: 'grouped by check — collapse a group, or Hide it to mute that check everywhere' })
    ]));

    if (!Object.keys(state.programs).length) {
      pane.appendChild(h('p', { class: 'muted', text: 'Import programs first — checks run across everything in the library.' }));
      return;
    }

    if (dac && !state.dacStandard) {
      pane.appendChild(h('p', { class: 'muted', text: state.dacStandardError
        ? 'dac-standard.json did not load (' + state.dacStandardError + '). Open the app through the bridge (Start FANUC Studio) — a file:// page cannot read it.'
        : 'Loading dac-standard.json…' }));
      return;
    }

    if (dac) {
      // rule-prefix filter: O override, P recovery/positions, N flags, S standard programs, H hygiene
      var prefixes = [['', 'All'], ['O', 'O override'], ['P', 'P recovery'], ['N', 'N flags'], ['S', 'S programs'], ['H', 'H hygiene']];
      var bar = h('div', { class: 'checks-prefixes' });
      prefixes.forEach(function (p) {
        var n = state.dacFindings.filter(function (f) { return !p[0] || f.rule[0] === p[0]; }).length;
        bar.appendChild(h('button', {
          class: 'checks-mode' + (state.dacPrefix === p[0] ? ' active' : ''), text: p[1] + ' (' + n + ')',
          onclick: function () { state.dacPrefix = p[0]; render(); }
        }));
      });
      pane.appendChild(bar);
    }

    var visible = dac
      ? state.dacFindings.filter(function (f) { return (!state.dacPrefix || f.rule[0] === state.dacPrefix) && !state.hiddenRules[f.rule]; })
      : visibleFindings();
    if (only) {
      visible = visible.filter(function (f) {
        return f.refs.some(function (r) { return r.prog === only; });
      });
    }
    var counts = { error: 0, warn: 0, info: 0 };
    visible.forEach(function (f) { counts[f.severity]++; });
    var cards = h('div', { class: 'cards' });
    (dac ? [['error', 'critical — template rule broken'], ['warn', 'warnings — review these'], ['info', 'notes']]
      : [['error', 'errors — will fault on the robot'], ['warn', 'warnings — review these'], ['info', 'notes']]).forEach(function (c) {
      cards.appendChild(h('div', { class: 'card sev-' + c[0] }, [
        h('div', { class: 'k', text: counts[c[0]] }),
        h('div', { class: 'l', text: c[1] })
      ]));
    });
    pane.appendChild(cards);

    // hidden rules restore row
    var hidden = Object.keys(state.hiddenRules).filter(function (r) { return state.hiddenRules[r]; });
    if (hidden.length) {
      var hr = h('p', { class: 'muted' });
      hr.appendChild(document.createTextNode('Hidden checks: '));
      hidden.forEach(function (r) {
        hr.appendChild(h('span', {
          class: 'chip read', text: (RULE_NAMES[r] || (window.DacCheck && window.DacCheck.TITLES[r] ? r + ' · ' + window.DacCheck.TITLES[r] : r)) + ' ✕',
          title: 'Show this check again',
          onclick: function () { delete state.hiddenRules[r]; savePrefs(); render(); }
        }));
      });
      pane.appendChild(hr);
    }

    // missing callees left out because only hidden controller programs call them
    var furn = dac ? [] : state.findings.filter(function (f) {
      return furnitureHidden(f) && !state.hiddenRules[f.rule] &&
        (!only || f.refs.some(function (r) { return r.prog === only; }));
    });
    if (furn.length) {
      var callers = {};
      furn.forEach(function (f) { f.refs.forEach(function (r) { callers[r.prog] = true; }); });
      var cn = Object.keys(callers).sort();
      pane.appendChild(h('p', { class: 'muted' }, [
        document.createTextNode('Not listed: ' + furn.length + ' missing call' + (furn.length > 1 ? 's' : '') +
          ' made only by controller programs (' + cn.slice(0, 4).join(', ') + (cn.length > 4 ? ', +' + (cn.length - 4) : '') + ') '),
        h('span', {
          class: 'chip read', text: 'Show all programs',
          title: 'Same switch as “Show all” in the library: lists the programs not prefixed A_ or _, and their missing calls',
          onclick: function () { state.showAllProgs = true; savePrefs(); render(); }
        })
      ]));
    }

    if (!visible.length) {
      pane.appendChild(h('p', {
        text: only ? 'Nothing flagged in ' + only + '.'
          : hidden.length ? 'Nothing to show — every remaining check is clean.'
          : dac ? 'No DAC findings' + (state.dacPrefix ? ' under ' + state.dacPrefix : '') + ' — the library follows the template as dac-standard.json describes it.'
          : 'No issues found. Jumps all land on defined labels, every register and I/O point used has a label, and ' +
            (furn.length ? 'every program your own programs call is present.' : 'all called programs are present.')
      }));
      return;
    }

    // group by rule, ordered error → warn → info (findings are pre-sorted)
    var groups = [];
    var byRule = {};
    visible.forEach(function (f) {
      if (!byRule[f.rule]) {
        byRule[f.rule] = { rule: f.rule, severity: f.severity, items: [] };
        groups.push(byRule[f.rule]);
      }
      byRule[f.rule].items.push(f);
    });

    groups.forEach(function (g) {
      var open = state.checksOpen[g.rule] !== undefined ? state.checksOpen[g.rule] : (g.severity !== 'info');
      var box = h('div', { class: 'check-group' });
      var head = h('button', { class: 'cg-head' }, [
        h('span', { class: 'xi-caret', text: open ? '▾' : '▸' }),
        h('span', { class: 'badge ' + (g.severity === 'error' ? 'warn' : g.severity === 'warn' ? 'mid' : 'ok'), text: (dac && g.items[0].level) || SEV_LABEL[g.severity] }),
        h('span', { class: 'cg-name', text: dac ? g.rule + ' · ' + (g.items[0].title || '') : (RULE_NAMES[g.rule] || g.rule) }),
        h('span', { class: 'muted', text: g.items.length + ' finding' + (g.items.length > 1 ? 's' : '') }),
        h('span', { style: 'flex:1' }),
        h('span', {
          class: 'cg-hide', text: 'Hide',
          title: 'Mute this check everywhere (restore from the “Hidden checks” row)',
          onclick: function (ev) {
            ev.stopPropagation();
            state.hiddenRules[g.rule] = true;
            savePrefs();
            render();
          }
        })
      ]);
      head.addEventListener('click', function () {
        state.checksOpen[g.rule] = !open;
        render();
      });
      box.appendChild(head);
      if (open) {
        var body = h('div', { class: 'cg-body' });
        g.items.forEach(function (f) {
          var row = h('div', { class: 'cg-row' });
          row.appendChild(h('div', { class: 'cg-msg', text: f.message }));
          var refs = h('div', { class: 'cg-refs' });
          /* Filtered, a cross-program finding (a CALL to a missing program,
           * say) would otherwise spend its twelve chips on other programs and
           * never show the line you came here for. Lead with this program's
           * lines and account for the rest in words. */
          var shown = only ? f.refs.filter(function (r) { return r.prog === only; }) : f.refs;
          var elsewhere = f.refs.length - shown.length;
          shown.slice(0, 12).forEach(function (r) { refs.appendChild(chip(r, f.severity === 'error' ? 'write' : 'read')); });
          if (shown.length > 12) refs.appendChild(h('span', { class: 'muted', text: ' +' + (shown.length - 12) + ' more' }));
          if (elsewhere) refs.appendChild(h('span', { class: 'muted', text: ' \u00b7 ' + elsewhere + ' more in other programs' }));
          row.appendChild(refs);
          body.appendChild(row);
        });
        box.appendChild(body);
      }
      pane.appendChild(box);
    });
  }

  /* ---- positions tab ---- */

  /* ---- robot wireframe (js/robotview.js) ----
   * The pane is rebuilt with innerHTML = '' on every render, so a view is
   * built from state each time; the camera lives in RobotView and survives. */
  function robotView(getGeometry) {
    var host = h('div', { class: 'robot-view' });
    host.__rv = window.RobotView.mount(host, getGeometry);   // { redraw }: a caller that changes what it hands back redraws
    return host;
  }

  /* What a selection means: a verdict, a title and the options the drawing
   * needs. A PR is drawn under the frame pair of the row picked. */
  function pointInfo(sel) {
    if (!SK || !sel) return null;
    if (sel.kind === 'REF') {
      var rp = SK.refList(state.sim).filter(function (r) { return r.id === sel.id; })[0];
      var rv = rp && SK.refVerdict(rp);
      if (!rv) return null;
      return { title: 'Ref ' + rp.id + (rp.comment ? ' ' + rp.comment : '') + (rp.signal ? ' · DO[' + rp.signal + ']' : ''),
        v: rv, opts: { label: 'ref ' + rp.id, zone: state.refZone ? SK.refZone(state.sim, rp, refZoneTool()) : null }, rep: null, row: null };
    }
    if (sel.kind === 'P') {
      var pr = state.programs[sel.prog], pos = null;
      if (pr) pr.parsed.positions.forEach(function (x) { if (x.id === sel.id) pos = x; });
      var g = pos && pos.groups[0];
      if (!g) return null;
      var t = 'P[' + pos.id + (pos.name ? ':' + pos.name : '') + ']';
      return { title: t + (g.rep === 'joint' ? '' : ' · UF' + (g.uf == null ? 0 : g.uf) + '/UT' + (g.ut == null ? 0 : g.ut)),
        v: SK.verdict(g), opts: { label: t, uf: g.uf == null ? 0 : g.uf }, rep: null, row: null };
    }
    var rep = state.prReport && state.prReport[sel.n];
    var row = rep && rep.rows[Math.min(sel.row || 0, rep.rows.length - 1)];
    if (!row) return null;
    var label = 'PR[' + rep.n + ']';
    var d = SK.describePrRow(row, rep);
    return { title: label + (rep.comment ? ' ' + rep.comment : '') + (d.pair ? ' · ' + d.pair : ''),
      v: row.v, opts: { label: label, uf: row.uf }, rep: rep, row: row };
  }

  function jointsText(j) { return j.map(function (v, i) { return 'J' + (i + 1) + ' ' + v.toFixed(1); }).join('  '); }

  /* The wireframe of one selected point or PR, with what it says beside it. */
  function selectionView(sel, onClose) {
    if (!SK || !window.RobotView) return null;
    var info = pointInfo(sel);
    if (!info) return null;
    var d = info.rep ? SK.describePrRow(info.row, info.rep) : SK.describe(info.v);
    var head = h('div', { class: 'sim-view-head' }, [
      h('span', { class: 'mono', text: info.title }),
      d.text ? h('span', { class: d.cls ? 'badge ' + d.cls : 'muted', text: d.text, title: d.title }) : null,
      info.v.config ? h('span', { class: 'muted mono', text: info.v.config }) : null,
      onClose ? h('button', { class: 'btn subtle', text: '×', title: 'Close the view', onclick: onClose }) : null
    ]);
    var box = h('div', { class: 'sim-view' }, [head,
      robotView(function () { return SK.pointGeometry(info.v, info.opts) || { lines: [], note: 'no robot model — pick one above' }; }),
      info.v.joints ? h('div', { class: 'muted mono sim-joints', text: jointsText(info.v.joints) }) : null]);
    if (info.v.status === 'unknown') box.appendChild(h('div', { class: 'muted', text: info.v.note }));
    return box;
  }

  /* The Live tab's arm: CURPOS.DG as read, drawn on this library's model. */
  function livePose(d) {
    if (!SK || !window.RobotView) return null;
    var box = h('div', { class: 'live-pose' });
    box.appendChild(h('h3', { text: 'Position' }));
    if (!d.cur) { box.appendChild(h('p', { class: 'muted', text: 'Reading CURPOS.DG…' })); return box; }
    if (d.cur.error) { box.appendChild(h('p', { class: 'muted', text: 'Could not read CURPOS.DG: ' + d.cur.error })); return box; }
    if (state.library !== state.robot.ip) {
      box.appendChild(h('p', { class: 'muted', text: 'This robot is not the loaded library, so its model is not known here. Pick its library in the sidebar to draw it.' }));
      return box;
    }
    if (!SK.status().key) {
      box.appendChild(h('p', { class: 'muted', text: 'No robot model for this library yet.' }));
      box.appendChild(h('button', { class: 'btn subtle', text: state.simReading ? 'Reading…' : 'Read model from robot',
        title: 'Read SYMOTN.VA, FRAME.DG, CURPOS.DG, POSREG.VA and NUMREG.VA from ' + state.robot.ip + ' (read only). Or pick a model on the Positions tab.', onclick: simReadFromRobot }));
      return box;
    }
    var lg = SK.liveGeometry(d.cur, state.sim);
    if (!lg) return null;
    box.appendChild(robotView(function () { return lg.geom; }));
    var w = lg.tcp;
    box.appendChild(h('div', { class: 'muted mono sim-joints', text: jointsText(lg.joints) }));
    box.appendChild(h('div', { class: 'muted mono sim-joints', text: 'X ' + w.x.toFixed(1) + '  Y ' + w.y.toFixed(1) + '  Z ' + w.z.toFixed(1) +
      '  W ' + w.w.toFixed(1) + '  P ' + w.p.toFixed(1) + '  R ' + w.r.toFixed(1) + '  world · UF' + d.cur.uframe + '/UT' + d.cur.utool + ' · ' + lg.config }));
    lg.notes.forEach(function (n) { box.appendChild(h('div', { class: 'sim-problem', text: n })); });
    var rl = liveRefs(d);
    if (rl) box.appendChild(rl);
    return box;
  }

  /* The reference positions at the arm's live pose, against the DOs the robot is
   * really driving: which are ON, and whether the geometry and the DO agree. */
  function liveRefs(d) {
    if (!d.io || d.io.error || !d.cur || !d.cur.joints) return null;
    var pred = SK.refPredict(SK.refLive(SK.refList(state.sim)), d.cur.joints, d.io);
    var judged = pred.filter(function (x) { return x.agree !== null; }), bad = judged.filter(function (x) { return !x.agree; });
    var on = pred.filter(function (x) { return x.on || x.real; });
    var row = h('div', { class: 'live-refs sim-joints' });
    row.appendChild(h('span', { class: 'muted', text: 'Reference positions at this pose: ' }));
    if (!on.length) row.appendChild(h('span', { class: 'muted', text: 'none ON' }));
    on.forEach(function (x) {
      var dis = x.agree === false;
      row.appendChild(h('span', { class: dis ? 'badge warn' : 'badge ok', text: (x.rp.comment || 'ref ' + x.id) + (dis ? ' — predicts ' + (x.on ? 'ON' : 'OFF') + ', robot ' + (x.real ? 'ON' : 'OFF') : ' ✓'),
        title: x.rp.signal ? 'DO[' + x.rp.signal + ']' : '' }));
    });
    row.appendChild(h('span', { class: bad.length ? 'sim-problem' : 'muted', text: ' · ' + (judged.length ? (judged.length - bad.length) + ' of ' + judged.length + ' DOs agree' : 'no DO states to compare') }));
    return row;
  }

  /* What the simulation knows of this library's robot, and the way to change
   * it: pick a model when no backup names one, or override the one it names. */
  function simBar() {
    var bar = h('div', { class: 'sim-bar' });
    if (!SK) return bar;
    var sum = SK.summary(state.sim);
    var line = h('div', { class: 'sim-line' });
    line.appendChild(h('span', { class: 'muted', text: sum.text }));
    var sel = h('select', { 'aria-label': 'Robot model', title: 'Which robot these positions are judged against' });
    sel.appendChild(h('option', { value: '', text: state.sim && state.sim.spec ? 'model from backup' : 'pick a robot model…' }));
    SK.models().forEach(function (k) { sel.appendChild(h('option', { value: k, text: k })); });
    sel.value = (state.sim && state.sim.manual) || '';
    sel.addEventListener('change', function () { setSimModel(sel.value); });
    line.appendChild(sel);
    if (state.server && state.robot.ip && state.library === state.robot.ip) {
      line.appendChild(h('button', {
        class: 'btn subtle', text: state.simReading ? 'Reading…' : 'Read model from robot',
        title: 'Read SYMOTN.VA, FRAME.DG and CURPOS.DG from ' + state.robot.ip + ' (read only)',
        onclick: simReadFromRobot
      }));
    }
    bar.appendChild(line);
    sum.problems.concat(sum.notes || []).forEach(function (t, i) {
      bar.appendChild(h('div', { class: i < sum.problems.length ? 'sim-problem' : 'muted', text: t }));
    });
    return bar;
  }

  /* A connected robot's library has no backup to take its model from, so read
   * the three files the simulation needs, once, on a click. */
  function simReadFromRobot() {
    var ip = state.robot.ip, lib = state.library;
    if (!SK || !state.server || !ip || lib !== ip || state.simReading) return;
    state.simReading = true;
    render();
    SK.readBundle([{ name: 'SYMOTN.VA' }, { name: 'FRAME.DG' }, { name: 'CURPOS.DG' }, { name: 'POSREG.VA' }, { name: 'NUMREG.VA' }], function (f) {
      return liveFile(ip, f.name).then(function (b) { return b.content; });
    }, 'robot ' + ip).then(function (b) {
      state.simReading = false;
      if (!b) toast('Could not read SYMOTN.VA or FRAME.DG from ' + ip + '.');
      else if (adoptSim(lib, b)) rebuildDerived();
      render();
    });
  }

  /* ---- program path (the Code tab's Path panel) ----
   * SimBot's interpreter runs the program (the editor's unsaved text when
   * there is some, the saved one otherwise) and plans each move; the panel
   * draws the TCP path and a scrubber over the moves. The scrubber and the
   * listing follow each other: scrub, and the line the move comes from is
   * marked (the editor's overlay, or the viewer's row); put the caret on a
   * line (click a row in the viewer), and the scrubber goes to its move.
   * Nothing here re-renders the pane, so an editor keeps its caret and text. */
  var pathCache = { key: null, text: null, run: null };

  function pathRun(name, text, p) {
    var sig = (state.sim && state.sim.runSig && state.sim.runSig[name]) || '';
    var draft = text !== null && text !== undefined && !sameEditText(text, p.source) ? text : null;
    var key = [state.library, state.namesRev, name, sig, state.sim ? state.sim.rev : 0, state.sim ? state.sim.refRev || 0 : 0].join('|');
    if (pathCache.key === key && pathCache.text === draft && pathCache.run) return pathCache.run;
    var ps = SK.parseSignals(sig);
    // a connected robot's POSREG.VA read may have failed or not landed yet:
    // the note about missing position registers should say that, not "open a backup"
    var ex = state.extern;
    if (state.robot.ip && state.library === state.robot.ip) {
      var pr = state.robot.posregs;
      ex = Object.assign({}, ex || {}, { robot: state.robot.ip, posregError: pr && pr.error ? pr.error : null, posregPending: !pr });
    }
    var run = SK.runPath({ programs: state.programs, entry: name, draft: draft, extern: ex, sim: state.sim, signals: ps.signals });
    run.bad = ps.bad;
    // where each reference position's output is ON along this run
    run.refs = run.error ? [] : SK.refWatch(run, SK.refLive(SK.refList(state.sim)));
    run.draft = draft !== null;
    pathCache = { key: key, text: draft, run: run };
    return run;
  }

  /* hooks: { getText() -> the text to run (null: the saved program),
   *          reveal(line|null, {scroll}) -> mark that program line in the listing } */
  function pathPanel(p, hooks) {
    var name = p.parsed.name, run = null;
    var pos = state.pathFor === name ? state.pathPos : 0;
    var STEPS = 50;                              // slider notches per move
    var box = h('div', { class: 'path-panel' });
    var summary = h('div', { class: 'path-sum' });
    var slider = h('input', { type: 'range', min: 0, max: 0, step: 1, value: 0, 'aria-label': 'Position along the program path', title: 'Scrub the program path' });
    var prev = h('button', { class: 'btn subtle', text: '◀', title: 'Previous taught point', type: 'button' });
    var next = h('button', { class: 'btn subtle', text: '▶', title: 'Next taught point', type: 'button' });
    var readout = h('div', { class: 'path-read mono' });
    var sigIn = h('input', {
      type: 'text', class: 'path-signals', spellcheck: 'false', 'aria-label': 'Signals and registers to run with',
      placeholder: 'DI[17]=ON  DO[201]=ON  R[30]=1',
      title: 'Inputs and registers the run starts with, e.g. DI[17]=ON F[1]=0 R[30]=2. Unset inputs read OFF (registers 0). Kept per program, and used instead of the robot\'s own R[] value.'
    });
    var hints = h('div', { class: 'path-hints' });
    var warns = h('details', { class: 'path-warns' });
    var refBox = h('details', { class: 'path-refs', open: 'open' });
    var cursors = [];                            // one per reference strip, moved with the scrubber
    var view = robotView(function () { return run && !run.error ? SK.pathGeometry(run, pos) : null; });
    var ctl = h('div', { class: 'path-ctl' }, [prev, slider, next]);
    var side = h('div', { class: 'path-side' }, [summary, ctl, readout, h('div', { class: 'path-sigrow' }, [h('span', { class: 'muted', text: 'Run with' }), sigIn]), hints, refBox, warns]);
    box.appendChild(view);
    box.appendChild(side);
    sigIn.value = (state.sim && state.sim.runSig && state.sim.runSig[name]) || '';

    function segCount() { return run && run.plan ? run.plan.segments.length : 0; }

    /* Positions count as the pendant does: whole number k is the arm at the
     * end of move k (its taught point, marked @ in the listing as the pendant
     * marks the position the robot is at), 0 is the start pose, and the
     * fraction between k-1 and k is that far through move k. */
    function poseNow() { return segCount() ? SK.pathPose(run, pos) : null; }

    function reveal(scroll) {
      var pp = poseNow(), s = pp && !pp.start ? pp.seg : null;
      var mine = s && String(s.program).toUpperCase() === String(run.entryName).toUpperCase();
      hooks.reveal(mine ? s.lineNo : null, { scroll: scroll, at: !!(pp && pp.at) });
    }

    function paintReadout() {
      readout.innerHTML = '';
      var pp = poseNow();
      if (!pp) return;
      if (pp.start) {
        readout.appendChild(h('span', { text: 'start' }));
        readout.appendChild(h('span', { class: 'muted', text: '  ' + run.start.from + ' · move 1 next' }));
        return;
      }
      var i = pp.i, d = SK.describeSegment(run, i);
      readout.appendChild(h('span', { text: (pp.at ? 'at ' : 'move ') + (i + 1) + '/' + segCount() + '  ' }));
      readout.appendChild(h('span', { class: 'path-move', text: d.text }));
      readout.appendChild(h('span', { class: 'muted', text: '  ' + [d.speed, d.term, d.pair, (String(d.program).toUpperCase() === String(run.entryName).toUpperCase() ? '' : 'in ' + d.program + ' ') + 'line ' + d.line, d.seconds.toFixed(2) + ' s'].filter(Boolean).join(' · ') }));
      d.flags.forEach(function (f) { readout.appendChild(h('div', { class: 'sim-problem', text: f })); });
    }

    function setPos(v, from) {
      var n = segCount();
      pos = Math.max(0, Math.min(n, v));
      state.pathPos = pos;
      state.pathFor = name;
      slider.value = String(Math.round(pos * STEPS));
      if (cursors.length && n) {
        var pp = SK.pathPose(run, pos), t = pp.seg.t0 + pp.f * pp.seg.duration;
        cursors.forEach(function (c) { c.style.left = (t / (run.duration || 1) * 100) + '%'; });
      }
      paintReadout();
      if (view.__rv) view.__rv.redraw();
      reveal(from !== 'init');
    }

    /* Each reference position the run turns ON, or comes close to: a strip over
     * the run's time with its ON spans (click one to go there) and, in words,
     * how solidly it is inside its window and how near it comes to turning ON
     * while it is off — in degrees, the number a pendant cannot show. */
    function paintRefs() {
      refBox.innerHTML = '';
      cursors = [];
      var refs = run && run.refs ? run.refs : [], by = {};
      SK.refList(state.sim).forEach(function (r) { by[r.id] = r; });
      var rows = refs.filter(function (w) { return !w.inert && by[w.id] && (w.spans.length || (w.nearest && w.nearest.clearance < 15)); });
      refBox.hidden = !rows.length;
      if (!rows.length) return;
      var dur = run.duration || 1, mine = String(run.entryName).toUpperCase();
      refBox.appendChild(h('summary', { text: 'Reference positions · ' + rows.length + ' on or near the path' }));
      rows.forEach(function (w) {
        var rp = by[w.id], o = SK.refOrigin(rp);
        var strip = h('div', { class: 'ref-strip' });
        w.spans.forEach(function (s) {
          var b = h('span', { class: 'ref-span', title: 'ON from move ' + (s.i0 + 1) + ' to ' + (s.i1 + 1) + ' — click to go where it turns ON' });
          b.style.left = (s.t0 / dur * 100) + '%';
          b.style.width = Math.max(0.8, (s.t1 - s.t0) / dur * 100) + '%';
          b.addEventListener('click', function () {
            // the moment it turns ON, as a position inside move i0
            var sg = run.plan.segments[s.i0];
            setPos(s.i0 + Math.max(0, Math.min(1, (s.t0 - sg.t0) / (sg.duration || 1))), 'button');
          });
          strip.appendChild(b);
        });
        var c = h('span', { class: 'ref-cursor' });
        strip.appendChild(c);
        cursors.push(c);
        var bits = [];
        if (w.spans.length) bits.push('ON ' + w.spans.length + '×' + (w.deepest ? ', ' + (-w.deepest.clearance).toFixed(1) + '° inside at its tightest' : ''));
        else bits.push('never ON');
        var n = w.nearest, close = n && n.clearance < 1;
        if (n) bits.push('nearest miss ' + n.clearance.toFixed(1) + '° on ' + n.axis + ' at ' + (String(n.prog).toUpperCase() === mine ? '' : n.prog + ' ') + 'line ' + n.line);
        refBox.appendChild(h('div', { class: 'ref-row' }, [
          h('span', { class: 'ref-name', text: 'Ref ' + rp.id + ' ' + (rp.comment || '') + (o === 'backup' ? '' : ' *'), title: (rp.signal ? 'DO[' + rp.signal + ']' : 'no DO') + (o === 'backup' ? '' : ' — your numbers, not the robot’s') }),
          strip,
          h('span', { class: 'ref-txt ' + (close ? 'sim-problem' : 'muted'), text: bits.join(' · ') })
        ]));
      });
    }

    function paintHints() {
      hints.innerHTML = '';
      var u = run && run.unset;
      if (!u) return;
      var chips = [], seen = {};
      ['DI', 'F', 'GI', 'R'].forEach(function (k) { (u[k] || []).forEach(function (n) { chips.push({ kind: k, index: n }); seen[k + n] = true; }); });
      // everything else the program might read, on a branch this run did not take
      var more = (run.inputs || []).filter(function (i) { return !seen[i.kind + i.index]; });
      if (!chips.length && !more.length) return;
      var one = function (i) {
        var c = i.kind + '[' + i.index + ']', v = i.kind === 'R' || i.kind === 'GI' ? '1' : 'ON';
        var where = i.uses && i.uses.length ? ' (' + (String(i.uses[0].prog).toUpperCase() === String(run.entryName).toUpperCase() ? '' : i.uses[0].prog + ' ') + 'line ' + i.uses[0].line + ')' : '';
        return h('button', {
          class: 'btn subtle chip', type: 'button', text: c, title: (i.label ? i.label + ' — ' : '') + 'add ' + c + '=' + v + ' to the run' + where,
          onclick: function () { sigIn.value = (sigIn.value.trim() + ' ' + c + '=' + v).trim(); commitSignals(); }
        });
      };
      var row = function (label, list) {
        var r = h('div', { class: 'path-hintrow' }, [h('span', { class: 'muted', text: label })]);
        list.slice(0, 14).forEach(function (i) { r.appendChild(one(i)); });
        if (list.length > 14) r.appendChild(h('span', { class: 'muted', text: '+' + (list.length - 14) }));
        hints.appendChild(r);
      };
      if (chips.length) row('read with no value (taken as ' + (u.R && u.R.length && !(u.DI.length + u.F.length + u.GI.length) ? '0' : 'OFF / 0') + '):', chips);
      if (more.length) row(chips.length ? 'may also read:' : 'may read:', more);
    }

    function update() {
      var t = hooks.getText();
      run = pathRun(name, t, p);
      summary.innerHTML = ''; warns.innerHTML = ''; hints.innerHTML = ''; readout.innerHTML = ''; refBox.innerHTML = ''; refBox.hidden = true; cursors = [];
      slider.disabled = prev.disabled = next.disabled = true;
      if (run.error) {
        summary.appendChild(h('span', { class: 'muted', text: run.error + (/model/.test(run.error) ? ' Pick one on the Positions tab.' : '') }));
        view.hidden = true;
        hooks.reveal(null, { scroll: false });
        return;
      }
      view.hidden = false;
      var n = run.moves;
      summary.appendChild(h('span', { text: n + ' move' + (n === 1 ? '' : 's') + (n ? ' · ' + run.duration.toFixed(1) + ' s' : '') }));
      summary.appendChild(h('span', { class: 'muted', text: ' · starts at ' + run.start.from + ' · ' + run.model }));
      if (run.draft) summary.appendChild(h('span', { class: 'badge', text: 'unsaved text', title: 'The run is of what is in the editor, not the saved program' }));
      sigIn.classList.toggle('bad', run.bad.length > 0);
      var notes = run.notes.concat(run.bad.length ? ['Not understood in "Run with": ' + run.bad.join('  ') + ' \u2014 write DI[17]=ON  F[1]=OFF  R[30]=2'] : [], run.warnings);
      if (notes.length) {
        warns.appendChild(h('summary', { text: notes.length + ' note' + (notes.length === 1 ? '' : 's') }));
        notes.slice(0, 40).forEach(function (w) { warns.appendChild(h('div', { class: 'path-warn', text: w })); });
      }
      if (!n) {
        var left = run.left;
        readout.appendChild(h('span', { class: 'muted', text: 'The run made no moves (' + run.steps + ' step' + (run.steps === 1 ? '' : 's') + ')' + (left ? ': ' : '.') }));
        if (left) {
          // where it went off; the line is a link into the listing when it is this program's
          var mine = String(left.prog).toUpperCase() === String(run.entryName).toUpperCase();
          var at = (mine ? '' : left.prog + ' ') + 'line ' + left.line;
          readout.appendChild(mine
            ? h('a', { href: '#', class: 'path-left', text: at, title: 'Show the line', onclick: function (e) { e.preventDefault(); hooks.reveal(left.line, { scroll: true }); } })
            : h('span', { text: at }));
          readout.appendChild(h('span', { class: 'muted', text: ' jumped to LBL[' + left.label + ']' }));
          if (left.after) {
            // a bare JMP: the IF right before it is what decided
            readout.appendChild(h('span', { class: 'muted', text: ' after line ' + left.after.line + ' did not:  ' }));
            readout.appendChild(h('span', { class: 'path-move', text: left.after.text }));
          } else if (!/^JMP\b/i.test(left.text)) {
            readout.appendChild(h('span', { class: 'muted', text: '  ' }));
            readout.appendChild(h('span', { class: 'path-move', text: left.text }));
          }
          readout.appendChild(h('span', { class: 'muted', text: ' — set what it read below, or on the robot it would go the other way.' }));
        } else if (run.unset && (run.unset.DI.length + run.unset.F.length + run.unset.GI.length + run.unset.R.length)) {
          readout.appendChild(h('span', { class: 'muted', text: ' It branched on cell state — set what it read below, or on the robot it would go the other way.' }));
        }
        paintHints();
        view.__rv && view.__rv.redraw();
        reveal(false);
        return;
      }
      slider.disabled = prev.disabled = next.disabled = false;
      slider.max = String(n * STEPS);
      paintHints();
      paintRefs();
      setPos(Math.min(pos, n), 'init');
    }

    function commitSignals() {
      if (!state.sim) loadSimStore(state.library);
      var m = state.sim.runSig = state.sim.runSig || {}, v = sigIn.value.trim();
      if (v) m[name] = v; else delete m[name];
      saveSimStore();
      update();
    }

    slider.addEventListener('input', function () { setPos(+slider.value / STEPS, 'slider'); });
    prev.addEventListener('click', function () { var f = Math.floor(pos); setPos(pos - f > 0.001 ? f : f - 1, 'button'); });
    next.addEventListener('click', function () { setPos(Math.floor(pos) + 1, 'button'); });
    sigIn.addEventListener('change', commitSignals);
    sigIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); commitSignals(); } });

    /* The caret went to a program line: put the arm where that line leaves
     * it (the end of its move; a line that does not move, where the move
     * before it ended). Already on or inside that move: stay put. */
    function followLine(num) {
      if (!run || run.error || !segCount() || num === null) return;
      var p = SK.segmentForLine(run, run.entryName, num, pos);
      if (p >= 0 && !(pos > p - 1 && pos <= p)) setPos(p, 'listing');
    }

    var timer = null;
    update();
    return {
      el: box,
      followLine: followLine,
      followRow: function (row) { followLine(SK.lineAtRow(hooks.getText(), row)); },
      // the text changed: re-run once typing pauses
      schedule: function () { clearTimeout(timer); timer = setTimeout(function () { if (box.isConnected) update(); }, 450); },
      update: update
    };
  }

  function pathToggle(onToggle) {
    var b = h('button', {
      class: 'btn' + (state.pathOpen ? ' primary' : ''), text: 'Path', type: 'button',
      title: 'Run this program on the robot model and scrub its TCP path against the listing'
    });
    b.addEventListener('click', function () {
      state.pathOpen = !state.pathOpen;
      savePrefs();
      b.classList.toggle('primary', state.pathOpen);
      onToggle(state.pathOpen);
    });
    return b;
  }

  /* The PRs this program moves to, one row per UF/UT pair it uses them under:
   * [{rep, ri, row, lines}] with only this program's lines. Most programs
   * teach into PR[n] and have no /POS of their own, so this is what the
   * Positions tab has to offer for them. */
  function progPrRows(name) {
    var out = [], rp = state.prReport;
    if (!rp) return out;
    Object.keys(rp).map(Number).sort(function (a, b) { return a - b; }).forEach(function (n) {
      rp[n].rows.forEach(function (row, ri) {
        var mine = row.lines.filter(function (l) { return l.prog === name; });
        if (mine.length) out.push({ rep: rp[n], ri: ri, row: row, lines: mine });
      });
    });
    return out;
  }

  function prSelected(sel, r) {
    return !!sel && sel.kind === 'PR' && sel.n === r.rep.n && Math.min(sel.row || 0, r.rep.rows.length - 1) === r.ri;
  }

  function prSection(pane, p, rows, sel) {
    var movesToPr = p.parsed.lines.some(function (l) { return l.motion && /\bPR\s*\[/.test(l.text); });
    if (!rows.length) {
      if (movesToPr) pane.appendChild(h('p', { class: 'muted', text: 'It moves to position registers. Their reach needs POSREG.VA (a backup folder, or this robot connected) and a robot model.' }));
      return;
    }
    pane.appendChild(h('h3', { class: 'pos-prhead', text: 'Position registers it moves to' }));
    var tbl = h('table', { class: 'pos-table' });
    tbl.appendChild(h('tr', {}, ['PR[n]', 'Name', 'Frames', 'Lines', 'Reach'].map(function (t) { return h('th', { text: t }); })));
    rows.forEach(function (r) {
      var d = SK.describePrRow(r.row, r.rep);
      var tr = h('tr', { class: prSelected(sel, r) ? 'pos-row sel' : 'pos-row', title: 'Show this PR in the view' });
      tr.addEventListener('click', function () { state.posSel = { kind: 'PR', n: r.rep.n, row: r.ri }; render(); });
      var lines = r.lines.map(function (l) { return l.line; });
      tr.appendChild(h('td', { class: 'n', text: 'PR[' + r.rep.n + ']' }));
      tr.appendChild(h('td', { text: r.rep.comment || '' }));
      tr.appendChild(h('td', { class: 'n', text: d.pair || (r.rep.rep === 'joint' ? 'joint' : '—') }));
      tr.appendChild(h('td', { class: 'n', text: lines.slice(0, 8).join(', ') + (lines.length > 8 ? ' +' + (lines.length - 8) : '') }));
      tr.appendChild(h('td', { class: 'reach' }, [h('span', { class: d.cls ? 'badge ' + d.cls : 'muted', text: d.text || '—', title: d.title })]));
      tbl.appendChild(tr);
    });
    pane.appendChild(h('div', { class: 'table-wrap' }, [tbl]));
  }

  /* Tables on the left, the selection's arm on the right and held there while the tables scroll, so
   * picking a PR, then a P, then a reference position does not move it. Returns the left column. */
  function positionColumns(pane, view) {
    var left = h('div', { class: 'pos-left' });
    pane.appendChild(h('div', { class: 'pos-cols' + (view ? '' : ' pos-solo') }, [left, view ? h('div', { class: 'pos-right' }, [view]) : null]));
    return left;
  }

  function renderPositions(pane) {
    var p = current();
    if (!p) {
      // reference positions belong to the library, not to a program
      if (!SK) return;
      pane.appendChild(h('div', { class: 'code-toolbar' }, [h('span', { class: 'title', text: 'Positions' }), h('span', { class: 'muted', text: 'no program selected' })]));
      pane.appendChild(simBar());
      var rs = state.posSel && state.posSel.kind === 'REF' && SK.refList(state.sim).some(function (r) { return r.id === state.posSel.id; }) ? state.posSel : null;
      var cols0 = positionColumns(pane, selectionView(rs));
      refSection(cols0, rs);
      return;
    }
    var tally = { warn: 0 };
    var prRows = SK ? progPrRows(p.parsed.name) : [];
    p.parsed.positions.forEach(function (pos) {
      if (pos.groups[0] && SK && SK.describe(SK.verdict(pos.groups[0])).cls === 'warn') tally.warn++;
    });
    prRows.forEach(function (r) { if (SK.describePrRow(r.row, r.rep).cls === 'warn') tally.warn++; });
    pane.appendChild(h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: p.parsed.name }),
      h('span', { class: 'muted', text: [
        prRows.length ? prRows.length + ' PR use' + (prRows.length === 1 ? '' : 's') : '',
        p.parsed.positions.length ? p.parsed.positions.length + ' taught P' : ''
      ].filter(Boolean).join(' · ') || 'no PR moves' }),
      tally.warn ? h('span', { class: 'badge warn', text: tally.warn + ' the robot cannot take' }) : null
    ]));
    pane.appendChild(simBar());
    var ps = state.posSel, sel = null;
    if (ps && ps.kind === 'P' && ps.prog === p.parsed.name) sel = ps;
    else if (ps && ps.kind === 'PR' && prRows.some(function (r) { return prSelected(ps, r); })) sel = ps;
    else if (ps && ps.kind === 'REF' && SK && SK.refList(state.sim).some(function (r) { return r.id === ps.id; })) sel = ps;
    // PRs lead: the shop teaches into PR[n], so a P is only drawn when nothing else is there or it was clicked
    if (!sel && prRows.length) sel = { kind: 'PR', n: prRows[0].rep.n, row: prRows[0].ri };
    if (!sel && p.parsed.positions.length) sel = { kind: 'P', prog: p.parsed.name, id: p.parsed.positions[0].id };
    // the arm always stands in the same place, to the right of the tables, whichever kind of position is picked
    var left = positionColumns(pane, selectionView(sel));
    if (SK) prSection(left, p, prRows, sel);
    if (!p.parsed.positions.length) {
      if (!prRows.length && !p.parsed.lines.some(function (l) { return l.motion && /\bPR\s*\[/.test(l.text); }))
        left.appendChild(h('p', { class: 'muted', text: 'No moves to position registers, and no /POS points.' }));
      if (SK) refSection(left, sel);
      return;
    }
    left.appendChild(h('h3', { class: 'pos-prhead', text: 'Taught points (/POS)' }));
    var wrap = h('div', { class: 'table-wrap' });
    var tbl = h('table', { class: 'pos-table' });
    var head = h('tr');
    ['P[n]', 'Name', 'Grp', 'UF', 'UT', 'Config', 'X / J1', 'Y / J2', 'Z / J3', 'W / J4', 'P / J5', 'R / J6', 'Reach'].forEach(function (t) {
      head.appendChild(h('th', { text: t }));
    });
    tbl.appendChild(head);
    p.parsed.positions.forEach(function (pos) {
      pos.groups.forEach(function (g, gi) {
        var tr = h('tr', { class: sel && sel.kind === 'P' && sel.id === pos.id ? 'pos-row sel' : 'pos-row', title: 'Show this point in the view' });
        tr.addEventListener('click', function () { state.posSel = { kind: 'P', prog: p.parsed.name, id: pos.id }; render(); });
        tr.appendChild(h('td', { class: 'n', text: gi === 0 ? 'P[' + pos.id + ']' : '' }));
        tr.appendChild(h('td', { text: gi === 0 ? pos.name : '' }));
        tr.appendChild(h('td', { class: 'n', text: g.group }));
        tr.appendChild(h('td', { class: 'n', text: g.uf === null ? '—' : g.uf }));
        tr.appendChild(h('td', { class: 'n', text: g.ut === null ? '—' : g.ut }));
        tr.appendChild(h('td', { class: 'n', text: g.config || (g.rep === 'joint' ? 'joint' : '—') }));
        var keys = g.rep === 'joint' ? ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'] : ['X', 'Y', 'Z', 'W', 'P', 'R'];
        keys.forEach(function (k) {
          var c = g.coords[k];
          tr.appendChild(h('td', { class: 'n', text: c ? c.value.toFixed(3) : '—' }));
        });
        // group 1 is the arm; any other group is a positioner this model does not describe
        var reach = h('td', { class: 'reach' });
        if (SK && g.group === 1) {
          var d = SK.describe(SK.verdict(g));
          if (d.text) reach.appendChild(h('span', { class: d.cls ? 'badge ' + d.cls : 'muted', text: d.text, title: d.title }));
        }
        tr.appendChild(reach);
        tbl.appendChild(tr);
      });
    });
    wrap.appendChild(tbl);
    left.appendChild(wrap);
    left.appendChild(h('p', { class: 'muted', text: 'Cartesian values in mm / deg in the position’s user frame (UF). Joint-format rows show axis angles J1–J6. Reach is the robot model’s answer for the taught configuration and travel limits: a position it cannot reach, or can only reach past a limit, is refused by the controller.' }));
    if (SK) refSection(left, sel);
  }

  /* ---- reference positions (Positions tab) ----
   * Per library, from the backup's SYSTEM.VA or a KCL read of the robot: every slot
   * (taught or unused), the window on each axis, whether the robot's own DO agrees
   * with where the arm stood, which program lines write the same DO, and what-if
   * edits (kept beside the read numbers, marked as yours, sent only on request). */
  function refSection(host, sel) {
    var pane = h('div', { class: 'ref-left' });
    var sim = state.sim, all = SK.refList(sim), info = sim && sim.refInfo;
    var live = SK.refLive(all), unused = all.filter(SK.refIsUnused);
    var fromRobot = !!(sim && sim.refFrom && sim.refFrom.ip === state.robot.ip && kclLibrary());
    pane.appendChild(h('h3', { class: 'pos-prhead', text: 'Reference positions' }));
    pane.appendChild(h('div', { class: 'ref-new' }, [
      refBtn('Import from backup…', null, 'Pull reference positions out of another robot’s backup folder (its SYSTEM.VA) as what-ifs here; nothing is sent to a robot', refImportPick),
      h('span', { class: 'muted', text: 'pick the backup folder: it needs SYSTEM.VA, and SYMOTN.VA lets it check the robot' })
    ]));
    if (state.refImport) pane.appendChild(refImportPanel());
    if (kclLibrary()) {
      var from = sim && sim.refFrom;
      pane.appendChild(h('div', { class: 'ref-new' }, [
        refBtn('Read', state.refBusy ? 'Reading…' : null, 'Read every reference position from ' + robotLabel() + ' over KCL (read only)', function () { readRefFromRobot(); }),
        h('span', { class: 'muted', text: from && from.ip === state.robot.ip ? 'read ' + new Date(from.at).toLocaleString() + ' from this robot' : 'not read from this robot yet' })
      ]));
    }
    // what a read found, in its own counts: slots seen, never taught, could not be parsed
    if (info && info.slots) {
      var taughtN = ((sim.refpos || []).filter(function (r) { return !r.unused; })).length;
      var bad = info.unreadable || [];
      // only when something needs saying: slots that would not parse, or nothing taught at all
      if (bad.length || !taughtN) pane.appendChild(h('p', { class: bad.length ? 'sim-problem' : 'muted', text: SK.refReadSummary(info, taughtN) + (info.source === 'KCL' ? '' : ' (from the backup’s SYSTEM.VA)') }));
      if (bad.length && state.refExcerpts) {
        var ex = h('details', { class: 'ref-excerpts' }, [h('summary', { class: 'muted', text: 'what the controller said for those slots' })]);
        bad.slice(0, 4).forEach(function (n) {
          if (state.refExcerpts[n]) ex.appendChild(h('pre', { class: 'mono', text: 'slot ' + n + ':\n' + String(state.refExcerpts[n]).slice(0, 600) }));
        });
        pane.appendChild(ex);
      }
    } else if (!all.length) {
      pane.appendChild(h('p', { class: 'muted', text: 'None read for this library. They come from SYSTEM.VA in a backup folder (the $REFPOS1 block is all that is kept)' + (kclLibrary() ? ', or from this robot over KCL.' : '.') }));
    }

    var joints = sim && sim.curpos && sim.curpos.joints;
    var pred = SK.refPredict(live, joints, state.extern && state.extern.io);
    var byId = {};
    pred.forEach(function (x) { byId[x.id] = x; });
    var writers = SK.doWriters(state.programs, state.namesRev);
    var judged = pred.filter(function (x) { return x.agree !== null; }), bad2 = judged.filter(function (x) { return !x.agree; });
    var edited = live.filter(function (r) { return SK.refOrigin(r) !== 'backup'; }).length;

    // a line only when there is something to act on: a DO that disagrees with the arm, or unsent edits
    var notes = [];
    if (bad2.length) notes.push('the DO disagrees with the arm’s pose on ' + bad2.length + ' of ' + judged.length + ' (see Now)');
    if (edited) notes.push(edited + ' changed here');
    if (live.length && notes.length) {
      pane.appendChild(h('p', { class: bad2.length ? 'sim-problem' : 'muted', text: notes.join(' · ') }));
    }
    if (unused.length) {
      pane.appendChild(h('label', { class: 'ref-unused-toggle', title: 'Slots with nothing taught: they can be used for a new position' }, [
        checkbox(state.refShowUnused, 'Show unused', function (v) { state.refShowUnused = v; savePrefs(); render(); }),
        document.createTextNode(' Show unused (' + unused.length + ')')
      ]));
    }

    var rows = live.concat(state.refShowUnused ? unused : []).sort(function (a, b) { return a.id - b.id; });
    if (rows.length) {
      var tbl = h('table', { class: 'pos-table ref-table' });
      tbl.appendChild(h('tr', {}, ['#', 'Name', 'DO'].concat(['J1', 'J2', 'J3', 'J4', 'J5', 'J6'], ['Now', 'W']).map(function (t) { return h('th', { text: t, title: t === 'W' ? 'Program lines that also write this DO' : t === 'DO' ? 'The DO number the position drives' : '' }); })));
      rows.forEach(function (rp) {
        var o = SK.refOrigin(rp), x = byId[rp.id], on = sel && sel.kind === 'REF' && sel.id === rp.id, dead = SK.refIsUnused(rp);
        var tr = h('tr', { class: 'pos-row' + (on ? ' sel' : '') + (rp.enabled ? '' : ' ref-off') + (dead ? ' ref-unused' : ''), title: dead ? 'Unused slot: open it to make a position here' : 'Show this pose in the view and edit its window' });
        tr.addEventListener('click', function () { state.posSel = { kind: 'REF', id: rp.id }; render(); });
        tr.appendChild(h('td', { class: 'n', text: rp.id }));
        if (dead) {
          tr.appendChild(h('td', { class: 'muted', colspan: '10', text: 'unused' }));
          tbl.appendChild(tr);
          return;
        }
        tr.appendChild(h('td', { class: 'ref-name-cell', title: rp.comment || '' }, [h('span', { text: rp.comment || '' }), o === 'backup' ? null : h('span', { class: 'badge', text: o === 'typed' ? 'made up' : 'edited', title: 'These numbers are yours, not the robot’s — nothing here is sent until you send it' })]));
        tr.appendChild(h('td', { class: 'n', title: rp.signal ? 'DO[' + rp.signal + ']' : '', text: rp.signal ? String(rp.signal) : (rp.signalType && rp.signalType !== 2 ? 'type ' + rp.signalType : '—') }));
        rp.axes.forEach(function (a, i) {
          var base = rp.original ? rp.original.axes[i] : a;
          var changed = Math.abs(a.value - base.value) > 1e-9 || a.tol !== base.tol || a.enabled !== base.enabled;
          tr.appendChild(h('td', { class: 'n' + (changed ? ' ref-edit' : '') }, [document.createTextNode(a.enabled ? fmtDeg(a.value) + ' ±' + fmtDeg(a.tol) : 'not checked')]));
        });
        var now = h('td', { class: 'reach' });
        if (x && !x.inert) {
          var txt = x.on ? 'ON' : 'off';
          if (x.agree === false) now.appendChild(h('span', { class: 'badge warn', text: 'predicts ' + txt + ', robot ' + (x.real ? 'ON' : 'OFF'), title: 'At the CURPOS.DG pose the DO in IOSTATE.DG says otherwise' + (o !== 'backup' ? ' (this window is edited)' : '') }));
          else now.appendChild(h('span', { class: x.on ? 'badge ok' : 'muted', text: txt + (x.agree ? ' ✓' : ''), title: (x.on ? 'inside the window by ' + (-x.clearance).toFixed(1) + '°' : 'outside by ' + x.clearance.toFixed(1) + '° on ' + x.worst) + (x.agree ? ' · the robot’s DO agrees' : '') }));
        }
        tr.appendChild(now);
        var wr = rp.signal ? (writers[rp.signal] || []) : [];
        tr.appendChild(h('td', { class: 'n' }, [wr.length ? h('span', { class: 'badge warn', text: wr.length, title: 'Program lines that write DO[' + rp.signal + '], which the controller also drives from the arm position:\n' + wr.slice(0, 12).map(function (w) { return w.prog + ':' + w.line; }).join('\n') }) : null]));
        tbl.appendChild(tr);
      });
      /* ten rows at a time, the rest by scrolling: 64 slots is a page of their own. The
       * place in the list survives a re-render, and the selected row is kept in view. */
      var wrap = h('div', { class: 'table-wrap ref-scroll' }, [tbl]);
      wrap.addEventListener('scroll', function () { state.refScrollTop = wrap.scrollTop; });
      pane.appendChild(wrap);
      requestAnimationFrame(function () {
        wrap.scrollTop = state.refScrollTop || 0;
        var tr = tbl.querySelector('tr.sel');
        if (tr) {
          var top = tr.offsetTop, bottom = top + tr.offsetHeight, head = tbl.querySelector('th') ? tbl.querySelector('th').offsetHeight : 0;
          if (top - head < wrap.scrollTop) wrap.scrollTop = Math.max(0, top - head);
          else if (bottom > wrap.scrollTop + wrap.clientHeight) wrap.scrollTop = bottom - wrap.clientHeight;
        }
      });
    }

    var chosen = sel && sel.kind === 'REF' ? all.filter(function (r) { return r.id === sel.id; })[0] : null;
    if (chosen) pane.appendChild(refEditor(chosen, byId[chosen.id], writers));

    pane.appendChild(h('p', { class: 'muted', text: 'The controller turns the DO ON while every checked axis is within its tolerance of the pose (a joint-space test on pendant angles). Changes here are what-ifs: they colour the Path panel and a run reads them, and they stay in this browser until sent.' }));
    host.appendChild(pane);
  }

  /* ---- reference positions from another robot's backup ----
   * Pick a backup folder (RoboGuide's, another cell's, a pendant backup): its SYSTEM.VA holds the
   * positions and its SYMOTN.VA says which robot it was. simkit.refImportPrepare says what it
   * holds, whether that robot is this library's robot (positions arrive DISABLED unless it is) and
   * what each position would become; the person ticks which to take and onto which slot. They
   * arrive as what-ifs on this library's own copy of the slot, like any edit, and go to a robot
   * only through Send to robot… */
  function refImportPick() {
    var input = document.createElement('input');
    input.type = 'file';
    input.setAttribute('webkitdirectory', '');
    input.multiple = true;
    input.style.display = 'none';
    input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(input.files || []);
      if (!files.length) return;
      var pick = function (name) {
        var best = null;
        files.forEach(function (f) {
          if (f.name.toLowerCase() !== name) return;
          if (!best || (f.webkitRelativePath || '').length < (best.webkitRelativePath || '').length) best = f;
        });
        return best;
      };
      var sys = pick('system.va'), sym = pick('symotn.va');
      var folder = (files[0].webkitRelativePath || '').split('/')[0] || 'the picked files';
      if (!sys) { toast('No SYSTEM.VA in ' + folder + ': that is where reference positions are kept.', 7000); return; }
      Promise.all([sys.text(), sym ? sym.text() : Promise.resolve(null)]).then(function (t) {
        if (!state.sim) loadSimStore(state.library);
        var prep = SK.refImportPrepare({ system: t[0], symotn: t[1] }, state.sim, { maxDo: maxDo() });
        if (!prep.ok) { toast('Cannot import from ' + folder + ': ' + prep.error + '.', 8000); return; }
        prep.name = folder;
        prep.on = {};
        prep.rows.forEach(function (r) { prep.on[r.src] = true; });
        state.refImport = prep;
        render();
      }).catch(function (e) { toast('Could not read the backup: ' + e.message, 7000); });
    });
    input.click();
  }

  function refImportApplyNow() {
    var prep = state.refImport;
    if (!prep) return;
    var rows = prep.rows.filter(function (r) { return prep.on[r.src]; });
    var out = SK.refImportApply(state.sim, rows, { maxDo: maxDo() });
    if (out.clash) { toast('Two positions are going to slot ' + out.clash + '. Change one of them first.', 7000); return; }
    state.refImport = null;
    if (out.applied.length) state.posSel = { kind: 'REF', id: out.applied[0] };
    state.refResult = null;
    refChanged();
    toast(out.applied.length + ' reference position' + (out.applied.length === 1 ? '' : 's') + ' imported from ' + prep.name + ' as what-ifs' +
      (prep.disable ? ' (disabled: ' + prep.disable + ')' : '') + '. Nothing was sent to a robot.' +
      (out.refused.length ? ' Refused: ' + out.refused.map(function (x) { return 'slot ' + x.id + ' (' + x.error + ')'; }).join('; ') + '.' : ''), 10000);
  }

  function refImportPanel() {
    var prep = state.refImport;
    var box = h('div', { class: 'ref-import' });
    box.appendChild(h('div', { class: 'ref-import-head' }, [
      h('span', { class: 'mono', text: 'Import from ' + prep.name }),
      h('span', { class: 'muted', text: prep.rows.length + ' taught of ' + prep.info.slots + ' slots' + (prep.info.unreadable.length ? ', ' + prep.info.unreadable.length + ' could not be read' : '') }),
      h('button', { class: 'btn subtle', type: 'button', text: '×', title: 'Close without importing', onclick: function () { state.refImport = null; render(); } })
    ]));
    var m = prep.match;
    box.appendChild(h('div', { class: m.status === 'same' ? 'ref-import-ok' : 'sim-problem', text: (m.status === 'same' ? '✓ ' : '⚠ ') + m.text +
      (m.status === 'different' || m.status === 'unknown' ? ' They will be imported disabled.' : '') }));
    if (m.axes.length) {
      box.appendChild(h('div', { class: 'muted mono', text: m.axes.map(function (a) { return 'J' + (a.axis + 1) + ' travel ' + a.source[0] + '..' + a.source[1] + ' in the backup, ' + a.target[0] + '..' + a.target[1] + ' here'; }).join('   ') }));
    }
    var chosen = prep.rows.filter(function (r) { return prep.on[r.src]; });
    var targets = {}, clash = null;
    chosen.forEach(function (r) { if (targets[r.target]) clash = r.target; targets[r.target] = true; });
    var tbl = h('table', { class: 'pos-table ref-import-table' });
    tbl.appendChild(h('tr', {}, ['', '#', 'Name', 'DO', 'Slot here', 'Notes'].map(function (t) { return h('th', { text: t }); })));
    prep.rows.forEach(function (r) {
      var tr = h('tr', { class: prep.on[r.src] ? '' : 'ref-off' });
      tr.appendChild(h('td', {}, [checkbox(prep.on[r.src], 'Import slot ' + r.src, function (v) { prep.on[r.src] = v; render(); })]));
      tr.appendChild(h('td', { class: 'n', text: r.src }));
      tr.appendChild(h('td', { class: 'ref-name-cell', title: r.srcName, text: r.srcName }));
      tr.appendChild(h('td', { class: 'n', text: r.srcSignal ? String(r.srcSignal) : '—' }));
      var to = h('input', { type: 'number', min: '1', max: '64', step: '1', class: 'ref-num', value: String(r.target), 'aria-label': 'Slot here for backup slot ' + r.src });
      to.addEventListener('change', function () {
        var v = parseInt(to.value, 10);
        SK.refImportRetarget(state.sim, prep, r, isFinite(v) ? v : r.target);
        render();
      });
      tr.appendChild(h('td', {}, [to]));
      var notes = h('td', { class: 'ref-import-notes' });
      r.notes.forEach(function (n) { notes.appendChild(h('div', { class: n.warn ? 'sim-problem' : 'muted', text: n.text })); });
      tr.appendChild(notes);
      tbl.appendChild(tr);
    });
    box.appendChild(h('div', { class: 'table-wrap ref-import-scroll' }, [tbl]));
    if (clash) box.appendChild(h('div', { class: 'sim-problem', text: 'Two ticked positions are going to slot ' + clash + '. Change one of them.' }));
    var go = h('button', { class: 'btn', type: 'button', text: 'Import ' + chosen.length + ' as what-if' + (chosen.length === 1 ? '' : 's'),
      title: 'They arrive as edits of this library’s slots: nothing is sent to a robot', onclick: refImportApplyNow });
    go.disabled = !chosen.length || !!clash;
    var all = h('button', { class: 'btn subtle', type: 'button', text: 'All', onclick: function () { prep.rows.forEach(function (r) { prep.on[r.src] = true; }); render(); } });
    var none = h('button', { class: 'btn subtle', type: 'button', text: 'None', onclick: function () { prep.rows.forEach(function (r) { prep.on[r.src] = false; }); render(); } });
    box.appendChild(h('div', { class: 'ref-new' }, [go, all, none]));
    return box;
  }

  function fmtDeg(v) { return String(Math.round(v * 1000) / 1000); }

  /* A button whose busy state is a property, not an attribute (h() writes strings). */
  function refBtn(text, busyText, title, onclick) {
    var b = h('button', { class: 'btn', type: 'button', text: busyText || text, title: title, onclick: onclick });
    b.disabled = !!(busyText || state.refBusy);
    return b;
  }

  /* The tool the zone is drawn for: the one picked, else the lowest-numbered tool this library has
   * (a tool is what "the TCP" means), else the faceplate. */
  function refZoneTool() {
    var t = state.sim && state.sim.frames && state.sim.frames.utool || {};
    var keys = Object.keys(t).map(Number).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
    if (state.refZoneTool !== undefined && state.refZoneTool !== null && (state.refZoneTool === 0 || t[state.refZoneTool])) return state.refZoneTool;
    return keys.length ? keys[0] : 0;
  }

  /* A change in the position editor re-renders it, which would drop the focus a Tab
   * was just moving: J1 angle -> Tab -> J2 angle must land on J2. The commit runs after
   * the browser has moved the focus; whatever editor control then has it (they are
   * told apart by aria-label) gets it back, text selected, once the editor is rebuilt. */
  function keepFocus(commit) {
    setTimeout(function () {
      var a = document.activeElement;
      var label = a && a.closest && a.closest('.ref-editor') ? a.getAttribute('aria-label') : null;
      commit();
      if (!label) return;
      var again = null;
      document.querySelectorAll('.ref-editor [aria-label]').forEach(function (el) { if (!again && el.getAttribute('aria-label') === label) again = el; });
      if (again) { again.focus(); if (again.select && again.type !== 'checkbox') again.select(); }
    }, 0);
  }

  /* h() writes every attribute as a string, so checked: null would read as checked. */
  function checkbox(on, label, onchange) {
    var c = h('input', { type: 'checkbox', 'aria-label': label });
    c.checked = !!on;
    c.addEventListener('change', function () { var v = c.checked; keepFocus(function () { onchange(v); }); });
    return c;
  }

  /* One value a set var reported, as text. */
  function refVal(name, v) {
    if (v && typeof v === 'object') return v.uninit ? 'Uninitialized' : '"' + v.text + '"';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (typeof v === 'number' && /PERCH/.test(name)) return fmtDeg(v * 180 / Math.PI) + '°';
    return String(v);
  }

  /* What the last write of this slot did, field by field, until dismissed. */
  function refResultBox(rp) {
    var r = refResultOf(rp.id);
    if (!r) return null;
    var b = r.body || {};
    var head = r.kind === 'ok' ? 'Written and read back' : r.kind === 'partial' ? 'Sent, not cleanly' : r.kind === 'unknown' ? 'Outcome unknown' : 'Nothing was sent';
    var box = h('div', { class: 'ref-result ' + r.kind }, [
      h('div', { class: 'ref-result-head' }, [
        h('span', { class: r.kind === 'ok' ? 'badge ok' : 'badge warn', text: head }),
        h('span', { class: 'muted', text: r.at ? new Date(r.at).toLocaleTimeString() : '' }),
        h('button', { class: 'btn', type: 'button', text: 'Dismiss', onclick: function () { state.refResult = null; render(); } })
      ])
    ]);
    if (r.kind !== 'ok') box.appendChild(h('div', { class: 'sim-problem', text: r.text }));
    var lines = [];
    (b.sent || []).forEach(function (s) {
      var wire = s.wire;
      try { wire = decodeURIComponent(s.wire); } catch (e) { /* shown as sent */ }
      lines.push((s.landed ? '✓ ' : s.error ? '? ' : '✗ ') + s.name + ' = ' + wire + (s.error ? '   ' + s.error : '   was ' + refVal(s.name, s.was) + ', is ' + refVal(s.name, s.is)));
    });
    (b.notSent || []).forEach(function (n) { lines.push('· ' + n + '   not sent'); });
    if (lines.length) box.appendChild(h('pre', { class: 'mono ref-result-lines', text: lines.join('\n') }));
    if (b.leftDisabled) box.appendChild(h('div', { class: 'sim-problem', text: 'The slot is DISABLED on the robot. What its DO is doing is not known (whether the controller turns it OFF when $ENABLED goes FALSE has not been seen on a controller): check the DO and the slot.' }));
    if (b.uncertain) box.appendChild(h('div', { class: 'sim-problem', text: b.uncertain + ' may or may not have landed. Read the slot back before doing anything else.' }));
    if (b.ignoredTasks && b.ignoredTasks.length) box.appendChild(h('div', { class: 'muted', text: b.ignoredTasks.join(', ') + ' was running and is not counted.' }));
    if (b.snapshot) box.appendChild(h('div', { class: 'muted mono', text: 'before-values: ' + b.snapshot }));
    return box;
  }

  /* The selected position: its numbers as inputs (changes are yours, and the row
   * says so), how far each axis is from the backup's pose, and who writes its DO. */
  function refEditor(rp, x, writers) {
    var box = h('div', { class: 'ref-editor' });
    var o = SK.refOrigin(rp), dead = SK.refIsUnused(rp);
    var num = function (val, onset, label) {
      var i = h('input', { type: 'number', step: 'any', class: 'ref-num', value: String(fmtDeg(val)), 'aria-label': label });
      i.addEventListener('change', function () { var v = parseFloat(i.value); keepFocus(function () { if (isFinite(v)) onset(v); else render(); }); });
      return i;
    };
    var nameIn = h('input', { type: 'text', class: 'ref-name', maxlength: '32', value: rp.commentUninit ? '' : (rp.comment || ''), placeholder: rp.commentUninit ? 'Uninitialized' : 'name', 'aria-label': 'Name (comment)' });
    nameIn.addEventListener('change', function () { var t = nameIn.value; keepFocus(function () { patchRef(rp, { key: 'comment', v: t }); }); });
    var sendable = canWriteRef(rp);
    box.appendChild(h('div', { class: 'ref-head' }, [
      h('span', { class: 'mono', text: 'Ref ' + rp.id }),
      nameIn,
      h('label', {}, [checkbox(rp.enabled, 'Enabled', function (v) { patchRef(rp, { key: 'enabled', v: v }); }), document.createTextNode(' enabled')]),
      h('label', {}, [document.createTextNode('DO '), num(rp.signal || 0, function (v) { patchRef(rp, { key: 'signal', v: Math.max(0, Math.trunc(v)) }); }, 'DO number')]),
      dead ? h('span', { class: 'muted', text: 'unused slot (zeros): edit it to make a position' }) :
        o === 'backup' ? null : h('span', { class: 'badge', text: o === 'typed' ? 'made up here' : 'edited here' }),
      o === 'backup' ? null : o === 'typed' ? h('button', { class: 'btn', type: 'button', text: 'Remove', onclick: function () { resetRef(rp); } })
        // on a robot the numbers to go back to are the robot's: drop this edit and read them again
        : kclLibrary() ? refBtn('Read', null, 'Drop this edit and read every reference position from ' + robotLabel() + ' again (read only)', function () { resetRef(rp); readRefFromRobot(); })
          : h('button', { class: 'btn', type: 'button', text: 'Put the backup’s numbers back', onclick: function () { resetRef(rp); } }),
      dead ? null : refBtn('Clear', null, 'Set this position to its default (angles and windows 0, disabled, no DO, empty name) and write it to the robot. If it is enabled there it is switched off first.', function () { clearRef(rp); }),
      sendable ? refBtn('Write', null, 'Write this position to ' + robotLabel() + ' over KCL — asks first, each field sent once, before-values saved', function () { writeRef(rp); }) : null
    ]));
    if (o !== 'backup' && !sendable) {
      box.appendChild(h('div', { class: 'muted', text: kclLibrary() ? 'Read first: a write is checked against a fresh read of the slot.' : 'Connect to the robot this library came from and read its reference positions to send this.' }));
    }
    var res = refResultBox(rp);
    if (res) box.appendChild(res);
    var grid = h('div', { class: 'ref-grid' });
    grid.appendChild(h('span', { class: 'muted', text: '' }));
    ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'].forEach(function (t) { grid.appendChild(h('span', { class: 'muted n', text: t })); });
    grid.appendChild(h('span', { class: 'muted', text: 'angle' }));
    rp.axes.forEach(function (a, i) { grid.appendChild(num(a.value, function (v) { patchRef(rp, { axis: i, field: 'value', v: v }); }, 'J' + (i + 1) + ' angle')); });
    grid.appendChild(h('span', { class: 'muted', text: '± window' }));
    rp.axes.forEach(function (a, i) { grid.appendChild(num(a.tol === null ? 0 : a.tol, function (v) { patchRef(rp, { axis: i, field: 'tol', v: Math.abs(v) }); }, 'J' + (i + 1) + ' tolerance')); });
    if (x && x.rp) {
      var ev = null;
      try { ev = window.FanucSim.evalRefPos(rp, state.sim.curpos.joints); } catch (e) { ev = null; }
      if (ev && !ev.inert) {
        grid.appendChild(h('span', { class: 'muted', text: 'arm pose' }));
        ev.axes.forEach(function (a) {
          grid.appendChild(h('span', { class: 'n mono' + (a.enabled && a.over > 0 ? ' ref-over' : ''), title: a.enabled ? (a.over > 0 ? 'outside its window by ' + a.over.toFixed(2) + '°' : 'inside by ' + (-a.over).toFixed(2) + '°') : 'not checked', text: (a.dev >= 0 ? '+' : '') + a.dev.toFixed(1) }));
        });
      }
    }
    box.appendChild(grid);
    // where the tool point is while this is on: drawn in the view beside the arm
    var zoneRow = h('div', { class: 'ref-zone' });
    zoneRow.appendChild(h('label', { title: 'Draw where the tool point can be while the output is ON: the whole window, sampled at its corners and middles' }, [
      checkbox(state.refZone, 'Show zone', function (v) { state.refZone = v; savePrefs(); render(); }), document.createTextNode(' show the tool point zone')]));
    if (state.refZone) {
      var tools = Object.keys((state.sim && state.sim.frames && state.sim.frames.utool) || {}).map(Number).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
      var sel = h('select', { 'aria-label': 'Tool for the zone' });
      [0].concat(tools).forEach(function (n) { sel.appendChild(h('option', { value: String(n), text: n ? 'UT' + n : 'faceplate' })); });
      sel.value = String(refZoneTool());
      sel.addEventListener('change', function () { state.refZoneTool = parseInt(sel.value, 10); render(); });
      zoneRow.appendChild(sel);
      var z = state.sim && SK.refZone(state.sim, rp, refZoneTool());
      if (z) zoneRow.appendChild(h('span', { class: 'muted', text: z.size.map(function (v) { return v.toFixed(0); }).join(' \u00d7 ') + ' mm, up to ' + z.farthest.toFixed(0) + ' mm from the middle' }));
    }
    box.appendChild(zoneRow);
    if (sendable) box.appendChild(h('div', { class: 'muted', text: 'Send writes angles, windows, DO, name and enabled, once each, with no confirm box: the result below says what landed.' }));
    var wr = rp.signal ? (writers[rp.signal] || []) : [];
    if (wr.length) {
      var wl = h('div', { class: 'ref-writers' }, [h('span', { class: 'sim-problem', text: wr.length + ' program line' + (wr.length === 1 ? '' : 's') + ' also write DO[' + rp.signal + '] — the controller drives it from the arm position, so the geometry wins whenever the arm moves:' })]);
      wr.slice(0, 10).forEach(function (w) {
        wl.appendChild(h('button', { class: 'btn subtle chip', type: 'button', text: w.prog + ':' + w.line, title: w.raw, onclick: function () { gotoLine(w.prog, w.line); } }));
      });
      if (wr.length > 10) wl.appendChild(h('span', { class: 'muted', text: '+' + (wr.length - 10) }));
      box.appendChild(wl);
    }
    return box;
  }

  /* ---- cross-reference tab ---- */

  function renderXref(pane) {
    var x = state.xref;
    pane.appendChild(h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: 'Library cross-reference' }),
      h('span', { class: 'muted', text: 'across all ' + Object.keys(state.programs).length + ' programs — expand an item to see every read/write or call and click to jump' })
    ]));

    var bar = h('div', { class: 'search-bar' });
    var fIn = h('input', { type: 'search', placeholder: 'Filter… e.g. R[10], DO, pallet, _MAIN' });
    fIn.value = state.xrefFilter || '';
    bar.appendChild(fIn);
    bar.appendChild(h('button', {
      class: 'btn subtle', text: 'Collapse all',
      onclick: function () { state.xrefOpen = {}; render(); }
    }));
    // Unused items only exist when controller data is loaded — every register
    // the robot holds, not just the ones programs mention — and that is also
    // when they get in the way, so the toggle is saved with the preferences.
    var unusedCb = h('input', { type: 'checkbox' });
    unusedCb.checked = !state.xrefHideUnused;
    unusedCb.addEventListener('change', function () {
      state.xrefHideUnused = !unusedCb.checked;
      savePrefs();
      draw();
    });
    bar.appendChild(h('label', { title: 'Programs nothing in the library calls, and registers, PRs and I/O points no program reads or writes' }, [
      unusedCb, document.createTextNode(' Show unused')
    ]));
    pane.appendChild(bar);

    var wrap = h('div', { class: 'xref' });
    pane.appendChild(wrap);

    function entriesOf(map, fmt) {
      return Object.keys(map).map(Number).sort(function (a, b) { return a - b; }).map(function (n) {
        return { key: fmt(n), label: map[n].label, refs: map[n].refs };
      });
    }

    // Registers section: when controller data is loaded (robot or backup
    // folder), list EVERY register — value, comment, and usage — not just
    // the ones the programs touch.
    function registerEntries() {
      var byNum = {};
      Object.keys(x.registers).forEach(function (n) {
        byNum[n] = { key: 'R[' + n + ']', label: x.registers[n].label, refs: x.registers[n].refs, value: undefined };
      });
      if (state.extern && state.extern.registers) {
        state.extern.registers.forEach(function (r) {
          if (!byNum[r.index]) byNum[r.index] = { key: 'R[' + r.index + ']', label: null, refs: [], value: undefined };
          byNum[r.index].value = r.value;
          if (!byNum[r.index].label && r.comment) byNum[r.index].label = r.comment;
        });
      }
      return Object.keys(byNum).map(Number).sort(function (a, b) { return a - b; }).map(function (n) { return byNum[n]; });
    }

    // PR section: merge controller data (values + comments) when loaded
    function posregEntries() {
      var byNum = {};
      Object.keys(x.posRegs).forEach(function (n) {
        byNum[n] = { key: 'PR[' + n + ']', label: x.posRegs[n].label, refs: x.posRegs[n].refs, value: undefined };
      });
      if (state.extern && state.extern.posregs) {
        state.extern.posregs.forEach(function (r) {
          if (r.group !== 1) return;
          if (!byNum[r.index]) {
            if (r.rep === 'uninitialized' && !r.comment) return; // don't list hundreds of empty PRs
            byNum[r.index] = { key: 'PR[' + r.index + ']', label: null, refs: [], value: undefined };
          }
          byNum[r.index].value = VA.posregValueStr(r);
          if (!byNum[r.index].label && r.comment) byNum[r.index].label = r.comment;
        });
      }
      return Object.keys(byNum).map(Number).sort(function (a, b) { return a - b; }).map(function (n) { return byNum[n]; });
    }

    // Programs section: who calls what. Follows the sidebar's "Show all":
    // controller furniture is left out unless one of the shop's own calls it.
    function programEntries() {
      var px = A.buildProgramXref(state.programs, state.graph);
      return Object.keys(px).sort().filter(function (n) {
        return state.showAllProgs || isOwnProgram(n) ||
          px[n].refs.some(function (r) { return isOwnProgram(r.prog); });
      }).map(function (n) {
        return { key: n, label: px[n].label, refs: px[n].refs, program: true, missing: !px[n].inLibrary };
      });
    }

    function callChip(r) {
      return h('span', {
        class: 'chip read',
        text: r.prog + ':' + r.line + (r.kind === 'RUN' ? ' RUN' : ''),
        title: r.kind + ' at ' + r.prog + ' line ' + r.line,
        onclick: function () { gotoLine(r.prog, r.line); }
      });
    }

    function draw() {
      state.xrefFilter = fIn.value;
      var q = fIn.value.trim().toLowerCase();
      wrap.innerHTML = '';
      var haveValues = !!(state.extern && state.extern.registers && state.extern.registers.length);
      var havePRValues = !!(state.extern && state.extern.posregs && state.extern.posregs.length);
      var sections = [
        ['Programs', programEntries(), 'progs'],
        ['Registers R[n]' + (haveValues ? ' — all controller registers, with values' : ''), registerEntries(), 'regs'],
        ['Position registers PR[n]' + (havePRValues ? ' — with controller values' : ''), posregEntries(), 'prs'],
        ['I/O points', Object.keys(x.io).sort(function (a, b) {
          var ta = x.io[a], tb = x.io[b];
          return ta.type === tb.type ? ta.index - tb.index : ta.type.localeCompare(tb.type);
        }).map(function (k) { return { key: k, label: x.io[k].label, refs: x.io[k].refs }; }), 'io'],
        ['Timers', entriesOf(x.timers, function (n) { return 'TIMER[' + n + ']'; }), 'timers']
      ];
      sections.forEach(function (sec) {
        var entries = sec[1].filter(function (e) {
          if (state.xrefHideUnused && !e.refs.length) return false;
          if (!q) return true;
          return e.key.toLowerCase().indexOf(q) !== -1 ||
            (e.label || '').toLowerCase().indexOf(q) !== -1 ||
            (e.value !== undefined && String(e.value).indexOf(q) !== -1);
        });
        if (!entries.length) return;
        // a filter is a request to see matches, so it looks past a fold
        var folded = !q && !!state.xrefFolded[sec[2]];
        var sh = h('button', { class: 'xs-head' + (folded ? ' folded' : ''), title: folded ? 'Expand this section' : 'Collapse this section' }, [
          h('span', { class: 'xi-caret', text: folded ? '▸' : '▾' }),
          h('span', { text: sec[0] + ' (' + entries.length + ')' })
        ]);
        sh.addEventListener('click', function () {
          if (state.xrefFolded[sec[2]]) delete state.xrefFolded[sec[2]]; else state.xrefFolded[sec[2]] = true;
          savePrefs();
          draw();
        });
        wrap.appendChild(sh);
        if (folded) return;
        entries.forEach(function (e) {
          var open = !!state.xrefOpen[e.key];
          var reads = 0, writes = 0;
          e.refs.forEach(function (r) { if (r.write) writes++; else reads++; });
          if (e.program) { reads = 0; writes = 0; }
          var item = h('div', { class: 'xref-item' + (open ? ' open' : '') });
          var head = h('button', { class: 'xi-head' }, [
            h('span', { class: 'xi-caret', text: open ? '▾' : '▸' }),
            h('span', { class: 'xi-key mono', text: e.key }),
            e.value !== undefined ? h('span', { class: 'xi-value mono', text: '= ' + e.value }) : null,
            h('span', { class: 'xi-label', text: e.label || '' }),
            h('span', { style: 'flex:1' }),
            e.missing ? h('span', { class: 'chip write', text: 'not in library' }) : null,
            (!e.refs.length) ? h('span', { class: 'muted', text: e.program ? 'not called' : 'unused' }) : null,
            e.program && e.refs.length ? h('span', { class: 'chip read', text: e.refs.length + ' call' + (e.refs.length > 1 ? 's' : '') }) : null,
            reads ? h('span', { class: 'chip read', text: reads + ' read' + (reads > 1 ? 's' : '') }) : null,
            writes ? h('span', { class: 'chip write', text: writes + ' write' + (writes > 1 ? 's' : '') }) : null
          ]);
          head.addEventListener('click', function () {
            if (state.xrefOpen[e.key]) delete state.xrefOpen[e.key];
            else state.xrefOpen[e.key] = true;
            render();
          });
          item.appendChild(head);
          if (open) {
            var body = h('div', { class: 'xi-body' });
            if (e.program && !e.missing) body.appendChild(h('span', {
              class: 'chip more', text: 'Open', title: 'Open ' + e.key,
              onclick: function () { gotoLine(e.key, 1); }
            }));
            e.refs.forEach(function (r) { body.appendChild(e.program ? callChip(r) : chip(r, r.write ? 'write' : 'read')); });
            item.appendChild(body);
          }
          wrap.appendChild(item);
        });
      });
      if (!wrap.children.length) wrap.appendChild(h('p', { class: 'muted', text: 'Nothing matches the filter.' }));
    }
    fIn.addEventListener('input', draw);
    draw();
  }

  /* ---- search tab ---- */

  var searchOpts = { caseSensitive: false, wholeWord: false, regex: false, replace: false };

  /* Build a matcher(text) -> {index, length} | null for the query.
   *
   * An item query is recognised from the type and index alone, so it does not
   * have to be finished: "R[40", "R[40:", "R[40]" and "R[40:box count]" are
   * all item searches for R 40. That matters because the results update as
   * you type — the old form only recognised a closed "R[40]", so every
   * keystroke before the bracket ran as plain text and swept up PR[40],
   * AR[40], SR[40] and R[400]. A plain substring can never separate them:
   * "PR[40:box base]" literally contains "R[40:box base]".
   *
   * The type guard is what does the work. R, PR, AR and SR all end in R, so
   * matching R requires a non-letter in front of it; the same guard is now
   * applied to every type rather than just R.
   *
   * Anything typed after the colon narrows by label, matched anywhere inside
   * it, so "R[40:box" finds "R[40:box count]" while still excluding PR.
   */
  /* Escape a literal for use inside a RegExp. */
  function escapeRe(t) { return String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  var ITEM_TYPES = 'R|PR|AR|SR|DI|DO|RI|RO|GI|GO|UI|UO|SI|SO|AI|AO|F|M|TIMER|LBL';
  var ITEM_QUERY = new RegExp(
    '^\\s*(' + ITEM_TYPES + ')\\s*\\[\\s*(\\d+)\\s*' +   // type and index
    '(?:,\\s*(\\d+)\\s*)?' +                             // optional component, PR[20,1]
    '(?::\\s*([^\\]]*?)\\s*)?' +                         // optional label fragment
    '\\]?\\s*$', 'i');                                   // closing bracket optional

  function buildMatcher(q) {
    var flags = searchOpts.caseSensitive ? 'g' : 'gi';
    var re = null;
    var item = searchOpts.regex ? null : q.match(ITEM_QUERY);
    if (item) {
      var type = item[1].toUpperCase();
      var comp = item[3] ? ',\\s*' + item[3] + '\\s*' : '(?:\\s*,\\s*\\d+\\s*)?';
      var label = item[4]
        ? ':[^\\]]*' + escapeRe(item[4]) + '[^\\]]*'
        : '(?::[^\\]]*)?';
      re = new RegExp('(?:^|[^A-Za-z])((' + type + '\\[\\s*' + item[2] + ')\\s*' + comp + label + '\\])', flags);
      var itemMatch = function (text) {
        re.lastIndex = 0;
        var m = re.exec(text);
        return m ? { index: m.index + m[0].indexOf(m[1]), length: m[1].length } : null;
      };
      /* A partial query — "PR[26", no closing bracket and no label — names the
       * number alone, so only TYPE[index is swapped and the comment and the
       * closing bracket stay: PR[26 → PR[22 turns PR[26:Zone1 Appr] into
       * PR[22:Zone1 Appr]. A closed query, or one with a label, replaces the
       * whole item. The character before the item is context, never touched. */
      var partial = !/\]\s*$/.test(q) && !item[4];
      itemMatch.replaceAll = function (text, repl) {
        return text.replace(re, function (m0, m1, m2) {
          var pre = m0.slice(0, m0.indexOf(m1));
          return partial ? pre + repl + m1.slice(m2.length) : pre + repl;
        });
      };
      itemMatch.positions = function (text) {
        var out = [], m;
        re.lastIndex = 0;
        while ((m = re.exec(text)) !== null) out.push({ index: m.index + m[0].indexOf(m[1]), length: m[1].length });
        return out;
      };
      return itemMatch;
    }
    /* Space-separated terms: a line matches when it has them ALL, anywhere —
     * "DO EOAT" finds DO[30:EOAT Clamp]. A * inside a term stands for
     * anything. Plain searches only: regex mode owns its own spaces, and
     * replace mode needs one literal needle to swap out. */
    if (!searchOpts.regex && !searchOpts.replace && /\s/.test(q.trim())) {
      var terms = q.trim().split(/\s+/).map(function (t) {
        var e = escapeRe(t).replace(/\\\*/g, '.*');
        if (searchOpts.wholeWord) e = '\\b' + e + '\\b';
        return new RegExp(e, flags);
      });
      return function (text) {
        var ranges = [];
        for (var i = 0; i < terms.length; i++) {
          terms[i].lastIndex = 0;
          var m = terms[i].exec(text);
          if (!m) return null;
          ranges.push({ index: m.index, length: m[0].length || 1 });
        }
        ranges.sort(function (a, b) { return a.index - b.index; });
        return { index: ranges[0].index, length: ranges[0].length, ranges: ranges };
      };
    }
    if (searchOpts.regex) {
      try { re = new RegExp(q, flags); } catch (e) { return { error: 'Invalid regex: ' + e.message }; }
    } else {
      var escd = escapeRe(q).replace(/\\\*/g, '.*');   // * = wildcard here too
      if (searchOpts.wholeWord) escd = '\\b' + escd + '\\b';
      re = new RegExp(escd, flags);
    }
    var plainMatch = function (text) {
      re.lastIndex = 0;
      var m = re.exec(text);
      return m ? { index: m.index, length: m[0].length || 1 } : null;
    };
    // a function replacement, so "$1" or "$&" typed into the box stays literal
    plainMatch.replaceAll = function (text, repl) { return text.replace(re, function () { return repl; }); };
    plainMatch.positions = function (text) {
      var out = [], m;
      re.lastIndex = 0;
      while ((m = re.exec(text)) !== null) {
        out.push({ index: m.index, length: m[0].length || 1 });
        if (!m[0].length) re.lastIndex++;
      }
      return out;
    };
    return plainMatch;
  }

  /* Library-wide find and replace. The hits come from the search matcher run
   * over each parsed line's raw row, so a replacement is written back exactly
   * where the listing had it. Two kinds of hit start unticked: a comment
   * (which the robot never executes) and a hit that is the target of an
   * assignment, since "R[30]=..." becoming "1500=..." will not translate.
   * The edit lands in the library only; sending to the robot or writing to
   * disk stays per program, the same as an editor save. */
  function replaceTargetsAssignment(raw, match) {
    // any match on the line, not just the first: IF (R[30]<10),R[30]=(10)
    return match.positions(raw).some(function (m) { return /^\s*=(?!=)/.test(raw.slice(m.index + m.length)); });
  }

  function applyReplacements(hits) {
    var byProg = {}, undo = {};
    hits.forEach(function (hh) {
      if (!byProg[hh.prog]) byProg[hh.prog] = [];
      byProg[hh.prog].push({ fileLine: hh.line.fileLine, count: hh.line.raw.split('\n').length, text: hh.after });
    });
    var progs = Object.keys(byProg).sort();
    progs.forEach(function (n) {
      var p = state.programs[n];
      undo[n] = p.source;
      var src = P.applyLineEdits(p.source, byProg[n]);
      var parsed = P.parseLS(src, n + '.LS');
      state.programs[n] = { parsed: parsed, analysis: A.analyzeProgram(parsed), source: src, origin: p.origin };
    });
    rebuildDerived();
    persist();
    state.replaced = { count: hits.length, progs: progs, undo: undo, sent: {}, busy: null };
  }

  /* Upload one changed program from the banner, behind the same "checks found
   * errors, send anyway?" gate as the editor's Save + send. The outcome is
   * kept on the banner row, so a run of sends reads as a checklist. */
  function sendReplaced(name, onDone) {
    var r = state.replaced, p = state.programs[name];
    if (!r || !p || r.busy || !(state.server && state.robot.ip)) { if (onDone) onDone(false); return; }
    var blocking = state.findings.filter(function (f) {
      return f.severity === 'error' && f.refs.some(function (x) { return x.prog === name; });
    });
    if (blocking.length && !confirm('Checks found ' + blocking.length + ' error(s) in ' + name + ' that will likely fail translation on the robot:\n\n' +
      blocking.map(function (f) { return '• ' + f.message; }).join('\n') + '\n\nSend anyway? (The robot version is snapshotted and auto-restored if translation fails.)')) {
      r.sent[name] = { skipped: true };
      render();
      if (onDone) onDone(false);
      return;
    }
    r.busy = name;
    r.sent[name] = { busy: true };
    render();
    sendToRobot(name, p.source, function (b) {
      if (state.replaced === r) { r.busy = null; r.sent[name] = b; }
      render();
      if (onDone) onDone(!!b.ok);
    });
  }

  /* One after another, never in parallel: the bridge holds one FTP session
   * per upload and the controller translates one file at a time. A failure
   * or a declined "send anyway" stops the run where it is. */
  function sendAllReplaced() {
    var r = state.replaced;
    if (!r || r.busy) return;
    var todo = r.progs.filter(function (n) { return !(r.sent[n] && r.sent[n].ok); });
    if (!todo.length) return;
    if (!confirm('Send ' + todo.length + ' program' + (todo.length === 1 ? '' : 's') + ' to robot ' + state.robot.ip + ' over FTP, one after another?\n\n' +
      todo.join(', ') + '\n\nEach is snapshotted on the controller first and auto-restored if the translation is rejected. A failure stops the run so you can look at it.')) return;
    (function next(i) {
      if (i >= todo.length || state.replaced !== r) return;
      sendReplaced(todo[i], function (ok) { if (ok) next(i + 1); });
    })(0);
  }

  function undoReplacements() {
    var r = state.replaced;
    if (!r) return;
    Object.keys(r.undo).forEach(function (n) {
      var p = state.programs[n];
      if (!p) return;
      var parsed = P.parseLS(r.undo[n], n + '.LS');
      state.programs[n] = { parsed: parsed, analysis: A.analyzeProgram(parsed), source: r.undo[n], origin: p.origin };
    });
    rebuildDerived();
    persist();
    state.replaced = null;
  }

  function replacedBanner() {
    var r = state.replaced;
    if (!r) return null;
    var el = h('div', { class: 'banner good' });
    el.appendChild(h('strong', { text: 'Replaced ' + r.count + ' occurrence' + (r.count === 1 ? '' : 's') + ' in ' + r.progs.length + ' program' + (r.progs.length === 1 ? '' : 's') + ' — in the library only. ' }));
    var canSend = !!(state.server && state.robot.ip);
    el.appendChild(h('span', { text: canSend
      ? 'Every check has been re-run on the new text. Send each program to ' + state.robot.ip + ' from here, or all of them in turn; each upload is snapshotted and verified, and auto-restored if the controller rejects it.'
      : 'Nothing has gone to the robot or to disk. Connect to a robot on the Robot tab to send these from here, or open each program and use Edit → Save to library + disk. Every check has been re-run on the new text.' }));
    var list = h('div', { class: 'banner-errs' });
    var unsent = 0, anySent = false;
    r.progs.forEach(function (n) {
      var s = r.sent[n];
      var row = h('div', { class: 'replaced-row' });
      row.appendChild(h('span', {
        class: 'chip read', text: n, title: 'Open ' + n + ' in the Code tab',
        onclick: function () { state.selected = n; state.tab = 'code'; state.editing = false; render(); }
      }));
      if (s && s.busy) row.appendChild(h('span', { class: 'muted', text: 'uploading to ' + state.robot.ip + '…' }));
      else if (s && s.ok) { anySent = true; row.appendChild(h('span', { class: 'badge ok', text: 'on robot' })); }
      else if (s && s.skipped) row.appendChild(h('span', { class: 'muted', text: 'not sent — checks found errors' }));
      else if (s) {
        row.appendChild(h('span', { class: 'badge warn', text: 'failed' }));
        row.appendChild(h('span', { class: 'muted', text: (s.error || 'unknown error') + (s.restored ? ' — previous version restored on the robot' : '') }));
      }
      if (!(s && s.ok)) unsent++;
      if (canSend && !(s && s.ok)) row.appendChild(btn({
        class: 'btn', text: s && !s.busy ? 'Retry' : 'Send',
        title: 'Upload ' + n + '.LS to ' + state.robot.ip + ' over FTP',
        onclick: function () { sendReplaced(n); }
      }));
      list.appendChild(row);
    });
    el.appendChild(list);
    if (canSend && unsent > 1) el.appendChild(btn({
      class: 'btn primary', text: 'Send all ' + unsent + ' to robot',
      title: 'Upload the changed programs one after another',
      onclick: sendAllReplaced
    }));
    el.appendChild(btn({
      class: 'btn', text: 'Undo',
      title: anySent ? 'Put the previous text back in the library — the robot keeps what was already sent' : 'Put the previous text of every changed program back',
      onclick: function () { undoReplacements(); render(); }
    }));
    el.appendChild(btn({ class: 'btn subtle', text: 'Dismiss', onclick: function () { state.replaced = null; render(); } }));
    return el;

    // every control in the banner waits while an upload is in flight
    function btn(attrs) { var b = h('button', attrs); b.disabled = !!r.busy; return b; }
  }

  function renderSearch(pane) {
    var bar = h('div', { class: 'search-bar' });
    var input = h('input', {
      type: 'search', placeholder: 'Find in all files… e.g. R[10], DO EOAT, CALL PICK',
      title: 'Space-separated terms must ALL appear on the line: DO EOAT finds DO[30:EOAT Clamp]. * stands for anything: R[2*] finds R[20]–R[29]. With Replace (⇄) on, spaces are literal.'
    });
    input.value = state.searchQuery || '';
    bar.appendChild(input);
    [['caseSensitive', 'Aa', 'Match case'], ['wholeWord', '|w|', 'Whole word'], ['regex', '.*', 'Regular expression'], ['replace', '⇄', 'Find and replace across the library']].forEach(function (o) {
      bar.appendChild(h('button', {
        class: 'btn opt' + (searchOpts[o[0]] ? ' active' : ''),
        text: o[1], title: o[2],
        onclick: function () { searchOpts[o[0]] = !searchOpts[o[0]]; render(); }
      }));
    });
    pane.appendChild(bar);

    var replIn = null, applyBtn = null;
    if (searchOpts.replace) {
      var rbar = h('div', { class: 'search-bar replace-bar' });
      replIn = h('input', { type: 'text', placeholder: 'Replace with… (leave empty to delete the matched text)' });
      replIn.value = state.replaceWith || '';
      applyBtn = h('button', { class: 'btn primary', text: 'Replace', disabled: 'disabled' });
      rbar.appendChild(replIn);
      rbar.appendChild(applyBtn);
      pane.appendChild(rbar);
      pane.appendChild(h('p', { class: 'muted', text: 'Each hit shows the line as it will read afterwards. Tick or untick lines before replacing — comments and assignment targets (R[30]=…) start unticked. Replacing edits the library and re-runs the checks; it never touches the robot or disk by itself.' }));
    } else {
      pane.appendChild(h('p', { class: 'muted', text: 'Tip: select any item in the code and press Ctrl+E to cross-reference it here. Clicking a register or I/O token in the Code view does the same.' }));
    }
    var done = replacedBanner();
    if (done) pane.appendChild(done);
    var results = h('div');
    pane.appendChild(results);

    function run() {
      state.searchQuery = input.value;
      if (replIn) state.replaceWith = replIn.value;
      results.innerHTML = '';
      var q = input.value.trim();
      var replacing = !!replIn;
      var repl = replacing ? replIn.value : null;
      var ticked = [];
      function refreshApply() {
        if (!applyBtn) return;
        var n = ticked.filter(function (t) { return t.cb.checked; }).length;
        applyBtn.disabled = !n;
        applyBtn.textContent = n ? 'Replace ' + n + ' selected' : 'Replace';
      }
      refreshApply();
      if (q.length < 2) {
        results.appendChild(h('p', { class: 'muted', text: 'Type at least two characters to search every line of every program in the library.' }));
        return;
      }
      var match = buildMatcher(q);
      if (match.error) {
        results.appendChild(h('p', { class: 'muted', text: match.error }));
        return;
      }
      var count = 0, shown = 0;
      Object.keys(state.programs).sort().forEach(function (n) {
        var hits = [];
        state.programs[n].parsed.lines.forEach(function (line) {
          var full = (line.motion ? line.motion + ' ' : '') + line.text;
          var m = match(full);
          if (!m) return;
          count++;
          if (shown < 400) { hits.push({ prog: n, line: line, full: full, m: m, commented: line.comment !== null }); shown++; }
        });
        if (!hits.length) return;
        results.appendChild(h('div', { class: 'hit-group' }, [
          h('span', { class: 'mono', text: n }),
          h('span', { class: 'muted', text: '  ' + hits.length + ' match' + (hits.length > 1 ? 'es' : '') })
        ]));
        hits.forEach(function (hh) {
          var hit = h('div', { class: 'hit' + (hh.commented ? ' commented' : '') });
          if (replacing) {
            // the replacement is made in the raw row, which is what gets written back
            var rm = match(hh.line.raw);
            hh.after = rm ? match.replaceAll(hh.line.raw, repl) : hh.line.raw;
            var why = null;
            if (!rm || hh.after === hh.line.raw || !hh.line.fileLine) why = 'no change';
            else if (hh.commented) why = 'comment';
            else if (repl.indexOf('[') === -1 && replaceTargetsAssignment(hh.line.raw, match)) why = 'assignment target';
            var cb = h('input', { type: 'checkbox', title: why ? 'Unticked: ' + why : 'Replace on this line' });
            cb.checked = !why;
            if (why === 'no change') cb.disabled = true;
            cb.addEventListener('change', refreshApply);
            ticked.push({ cb: cb, hit: hh });
            hit.appendChild(cb);
            if (why) hit.classList.add('skip');
          }
          hit.appendChild(h('span', {
            class: 'where', text: n + ':' + hh.line.num,
            onclick: function () { gotoLine(n, hh.line.num); }
          }));
          var txt = h('span', { class: 'text' });
          // a multi-term match marks every term, not just the first
          var ranges = hh.m.ranges || [{ index: hh.m.index, length: hh.m.length }];
          var parts = [], pos = 0;
          ranges.forEach(function (r2) {
            var s = Math.max(r2.index, pos), e2 = r2.index + r2.length;
            if (e2 <= pos) return;   // overlapping terms — already marked
            parts.push(esc(hh.full.slice(pos, s)), '<mark>', esc(hh.full.slice(s, e2)), '</mark>');
            pos = e2;
          });
          parts.push(esc(hh.full.slice(pos)));
          txt.innerHTML = parts.join('');
          if (replacing && hh.after !== hh.line.raw) {
            txt.appendChild(h('span', { class: 'after', text: '\n→ ' + hh.after.replace(/^\s*\d+\s*:\s?/, '').replace(/\s*;\s*$/, '') }));
          }
          hit.appendChild(txt);
          if (hh.commented) hit.appendChild(h('span', { class: 'muted', text: 'comment' }));
          else if (replacing && why) hit.appendChild(h('span', { class: 'muted', text: why }));
          results.appendChild(hit);
        });
      });
      refreshApply();
      results.insertBefore(h('p', { class: 'muted', text: count ? count + ' match' + (count > 1 ? 'es' : '') + ' across the library' + (count > 400 ? ' (showing first 400' + (replacing ? ' — narrow the search to replace the rest' : '') + ')' : '') : 'No matches.' }), results.firstChild);

      if (applyBtn) applyBtn.onclick = function () {
        var chosen = ticked.filter(function (t) { return t.cb.checked; }).map(function (t) { return t.hit; });
        if (!chosen.length) return;
        var progs = {};
        chosen.forEach(function (hh) { progs[hh.prog] = true; });
        var np = Object.keys(progs).length;
        if (!confirm('Replace ' + chosen.length + ' occurrence' + (chosen.length === 1 ? '' : 's') + ' of "' + q + '" with "' + repl + '" in ' + np + ' program' + (np === 1 ? '' : 's') + '?\n\nThis edits the library copy only. Undo is offered afterwards.')) return;
        applyReplacements(chosen);
        render();
      };
    }
    input.addEventListener('input', run);
    if (replIn) replIn.addEventListener('input', run);
    /* Tab hops straight between the find and replace boxes — the option
     * buttons sit between them in the DOM, and tabbing through four toggles
     * to get to "replace with" made the pair useless from the keyboard.
     * Shift+Tab comes straight back; the buttons stay mouse targets. */
    if (replIn) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); replIn.focus(); replIn.select(); }
      });
      replIn.addEventListener('keydown', function (e) {
        if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); input.focus(); input.select(); }
      });
    }
    run();
    if (replIn && input.value) replIn.focus(); else input.focus();
  }

  /* ---- compare tab ---- */

  function librarySources() {
    var out = {};
    Object.keys(state.programs).forEach(function (n) { out[n] = state.programs[n].source; });
    return out;
  }

  function diffOpts() {
    return {
      ignoreIoState: state.ignoreIoState, ignoreLineNums: state.ignoreLineNums,
      ignoreNames: state.ignoreNames
    };
  }

  function setBaseline(label, programs) {
    state.compare = {
      label: label,
      programs: programs,
      results: D.comparePrograms(programs, librarySources(), diffOpts()),
      open: null
    };
    render();
  }

  /* One "ignore this kind of noise" checkbox for the Compare toolbar. Both
   * settings feed diffOpts(), so flipping either has to recompute the stored
   * baseline verdicts, which were decided under the old setting. */
  function ignoreToggle(key, label, title) {
    var cb = h('input', { type: 'checkbox' });
    cb.checked = state[key];
    cb.addEventListener('change', function () {
      state[key] = cb.checked;
      savePrefs();
      refreshCompare();   // the stored verdicts were decided under the old setting
      render();
    });
    var lab = h('label', { title: title }, [cb]);
    lab.appendChild(document.createTextNode(' ' + label));
    return lab;
  }

  function renderCompare(pane) {
    /* Tab-level toolbar: these options govern both sections below, so they
     * live out here rather than inside one of them, where collapsing that
     * section would hide a control still affecting the other. */
    pane.appendChild(h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: 'Compare' }),
      h('span', { style: 'flex:1' }),
      ignoreToggle('ignoreLineNums', 'Ignore line numbers',
        'Every /MN line is written "12:  <instruction> ;", so inserting or deleting one line renumbers every line below it. Those lines are identical program content, so ignoring the number leaves just the real edit highlighted instead of the whole rest of the program.'),
      ignoreToggle('ignoreIoState', 'Ignore inline I/O state',
        'With the controller\u2019s I/O-state display on, a listing reads DO[65:OFF:Vac-1 ON] instead of DO[65:Vac-1 ON]. That state is live machine data, not program content, so ignoring it stops every such line showing as a change against a backup taken with the display off.'),
      ignoreToggle('ignoreNames', 'Ignore register / I-O names',
        'R[1:part count] is R[1] plus a comment the controller keeps in its own table, not in the program. Renaming it rewrites that line in every program that uses it without one instruction changing, so ignoring the name leaves only real edits. LBL and position comments are stored in the program and are always compared.')
    ]));

    // -- two-program compare (Notepad++ Compare-plugin style) --
    var pairLabel = 'Compare two programs';
    if (state.pair && state.pair.a && state.pair.b && state.pair.a !== state.pair.b) {
      pairLabel += ' — ' + state.pair.a + ' vs ' + state.pair.b;
    }
    var secPair = secHead(pairLabel, 'cmp-pair');
    pane.appendChild(secPair.el);
    if (secPair.open) renderComparePair(pane);

    // -- library vs a loaded baseline --
    var baseLabel = 'Compare against a backup';
    if (state.compare) {
      var ch = state.compare.results.changed.length;
      baseLabel += ' — ' + (ch ? ch + ' changed' : 'no code changes') + ' vs ' + state.compare.label;
    }
    var secBase = secHead(baseLabel, 'cmp-baseline');
    pane.appendChild(secBase.el);
    if (secBase.open) renderCompareBaseline(pane);
  }

  function renderComparePair(pane) {
    var names = Object.keys(state.programs).sort();
    if (!names.length) {
      pane.appendChild(h('p', { class: 'muted', text: 'Import programs first.' }));
      return;
    }
    if (!state.pair) state.pair = { a: state.selected || names[0], b: docProg(state.active.right) || state.selected || names[0] };
    var row = h('div', { class: 'search-bar' });
    row.appendChild(progSelect(state.pair.a, function (v) { state.pair.a = v; render(); }));
    row.appendChild(h('span', { class: 'muted', text: 'vs' }));
    row.appendChild(progSelect(state.pair.b, function (v) { state.pair.b = v; render(); }));
    row.appendChild(h('button', { class: 'btn subtle', text: '\u21c4 swap', onclick: function () { state.pair = { a: state.pair.b, b: state.pair.a }; render(); } }));
    pane.appendChild(row);
    var pa = state.programs[state.pair.a], pb = state.programs[state.pair.b];
    if (!pa || !pb) return;
    if (state.pair.a === state.pair.b) {
      pane.appendChild(h('p', { class: 'muted', text: 'Same program on both sides \u2014 pick two different programs (or two revisions imported under different names).' }));
      return;
    }
    pane.appendChild(renderDiffBody(pa.source, pb.source, true, state.pair.a, state.pair.b));
  }

  function renderCompareBaseline(pane) {
    pane.appendChild(h('p', { class: 'muted', text: 'see everything that changed on the robot since a backup was taken' }));

    var src = h('div', { class: 'search-bar', style: 'flex-wrap:wrap' });
    src.appendChild(h('button', {
      class: 'btn', text: 'Pick backup .LS files\u2026',
      onclick: function () { document.getElementById('compare-input').click(); }
    }));
    /* Native folder picker — reads the folder on whichever machine the browser
     * is running on, so it needs no bridge. The path box below is the other
     * case: browsing the *bridge PC's* disk from somewhere else. */
    src.appendChild(h('button', {
      class: 'btn', text: 'Browse for a backup folder\u2026',
      title: 'Opens your file manager\u2019s folder picker and loads every .LS inside',
      onclick: function () { document.getElementById('compare-dir-input').click(); }
    }));
    if (state.server) {
      var dirIn = h('input', { type: 'text', placeholder: 'or backup folder path on the bridge PC' });
      src.appendChild(dirIn);
      src.appendChild(h('button', {
        class: 'btn', text: 'Load folder',
        onclick: function () {
          var p = dirIn.value.trim();
          if (!p) return;
          api('/api/dir/list?path=' + encodeURIComponent(p)).then(function (b) {
            var ls = b.files.filter(function (f) { return /\.ls$/i.test(f.name); });
            var set = {}, pending = ls.length;
            if (!pending) { setBaseline(b.path + ' (empty)', {}); return; }
            ls.forEach(function (f) {
              api('/api/dir/file?path=' + encodeURIComponent(f.path)).then(function (file) {
                set[P.parseLS(file.content, file.name).name] = file.content;
              }).catch(function () {}).then(function () {
                if (--pending === 0) setBaseline('backup folder ' + b.path, set);
              });
            });
          }).catch(function (e) { alert(e.message); });
        }
      }));
    }
    pane.appendChild(src);

    if (!state.compare) {
      pane.appendChild(h('p', { class: 'muted', text: 'Load a baseline \u2014 the .LS files from an old backup \u2014 and it is compared program-by-program against your current library' + (state.server ? ' (import the robot\u2019s current programs from the Robot tab first to diff robot vs backup)' : '') + '. Header-only differences (dates, sizes) are separated from real code changes.' }));
      return;
    }

    var c = state.compare;
    var r = c.results;
    pane.appendChild(h('p', {}, [
      h('span', { class: 'muted', text: 'Baseline: ' }),
      h('span', { class: 'mono', text: c.label }),
      h('span', { class: 'muted', text: '  vs  current library (' + Object.keys(state.programs).length + ' programs)' })
    ]));

    var cards = h('div', { class: 'cards' });
    [[r.changed.length, 'changed'], [r.added.length, 'new (not in baseline)'], [r.removed.length, 'missing (only in baseline)'], [r.headerOnly.length, 'header-only changes'], [r.same.length, 'identical']].forEach(function (x) {
      cards.appendChild(h('div', { class: 'card' }, [h('div', { class: 'k', text: x[0] }), h('div', { class: 'l', text: x[1] })]));
    });
    pane.appendChild(cards);

    function progList(title, names, note) {
      if (!names.length) return;
      pane.appendChild(h('h3', { text: title }));
      var box = h('div', { class: 'robot-files' });
      names.forEach(function (n) {
        box.appendChild(h('span', {
          class: 'chip ' + (note === 'removed' ? 'write' : 'read'), text: n,
          onclick: state.programs[n] ? function () { state.selected = n; state.tab = 'code'; render(); } : null
        }));
      });
      pane.appendChild(box);
    }

    if (r.changed.length) {
      pane.appendChild(h('h3', { text: 'Changed programs \u2014 click to see the diff' }));
      r.changed.forEach(function (ch) {
        var isOpen = c.open === ch.name;
        pane.appendChild(h('div', { class: 'diff-head' + (isOpen ? ' open' : ''), onclick: function () { c.open = isOpen ? null : ch.name; render(); } }, [
          h('span', { class: 'mono', text: (isOpen ? '\u25be ' : '\u25b8 ') + ch.name }),
          h('span', { class: 'diff-adds', text: '+' + ch.adds }),
          h('span', { class: 'diff-dels', text: '\u2212' + ch.dels })
        ]));
        if (isOpen) {
          var cur = state.programs[ch.name];
          pane.appendChild(cur
            ? renderDiffBody(c.programs[ch.name], cur.source, false, ch.name + ' \u2014 backup', ch.name + ' \u2014 current')
            : h('p', { class: 'muted', text: ch.name + ' is in the baseline but no longer in the library \u2014 reload the baseline to refresh this list.' }));
        }
      });
    }
    progList('New since the baseline', r.added, 'added');
    progList('In the baseline but missing now', r.removed, 'removed');
    var ignored = [];
    if (state.ignoreLineNums) ignored.push('line numbers');
    if (state.ignoreIoState) ignored.push('inline I/O state');
    if (state.ignoreNames) ignored.push('register / I-O names');
    progList(ignored.length
      ? 'No code changes (header dates / sizes, or ' + ignored.join(' / ') + ' only)'
      : 'Header-only changes (dates / sizes \u2014 code identical)', r.headerOnly, 'header');
  }

  /* Side-by-side diff: baseline/A on the left, current/B on the right. */
  function renderDiffBody(baselineSrc, currentSrc, fullSource, aLabel, bLabel) {
    var ops = fullSource
      ? D.diffLines(baselineSrc, currentSrc, diffOpts())
      : D.diffLines(D.bodyOf(baselineSrc), D.bodyOf(currentSrc), diffOpts());
    var rows = D.sideBySide(ops);

    var box = h('div', { class: 'codebox sbs-box' });
    var grid = h('div', { class: 'sbs' });
    box.appendChild(grid);

    function cell(side, data, type) {
      var cls = 'sbs-cell ' + side;
      if (data === null) cls += ' empty';
      else if (type === 'del' || (type === 'change' && side === 'a')) cls += ' del';
      else if (type === 'add' || (type === 'change' && side === 'b')) cls += ' add';
      return h('div', { class: cls }, [
        h('span', { class: 'ln', text: data ? data.n : '' }),
        h('span', { class: 'src', text: data ? data.text : '' })
      ]);
    }

    grid.appendChild(h('div', { class: 'sbs-cell head a' }, [h('span', { class: 'src', text: aLabel || 'baseline (old)' })]));
    grid.appendChild(h('div', { class: 'sbs-cell head b' }, [h('span', { class: 'src', text: bLabel || 'current (new)' })]));

    var ctx = 2, shown = {};
    rows.forEach(function (r, i) {
      if (r.t === 'same') return;
      for (var k = Math.max(0, i - ctx); k <= Math.min(rows.length - 1, i + ctx); k++) shown[k] = true;
    });
    if (!Object.keys(shown).length) {
      grid.appendChild(h('div', { class: 'sbs-cell' }, [h('span', { class: 'src muted', text: 'identical' })]));
      grid.appendChild(h('div', { class: 'sbs-cell' }, [h('span', { class: 'src muted', text: 'identical' })]));
      return box;
    }
    var lastShown = -1;
    rows.forEach(function (r, i) {
      if (!shown[i]) return;
      if (i > lastShown + 1) {
        grid.appendChild(h('div', { class: 'sbs-cell skip' }, [h('span', { class: 'ln', text: '···' })]));
        grid.appendChild(h('div', { class: 'sbs-cell skip' }, [h('span', { class: 'ln', text: '···' })]));
      }
      lastShown = i;
      grid.appendChild(cell('a', r.a, r.t));
      grid.appendChild(cell('b', r.b, r.t));
    });
    return box;
  }

  /* ---- robot tab ---- */

  var KIND_NOTE = {
    wired: '',
    wireless: ' (wireless)',
    virtual: ' (a virtual adapter — only this PC and its VMs are on it)',
    overlay: ' (a VPN overlay — controllers will not be on it)'
  };

  /* Find controllers on the network. Deliberately a button and never
   * automatic: a subnet sweep looks like a port scan to an IDS, and that is
   * not something an app should start on a plant network by itself. */
  function scanPanel() {
    var wrap = h('div', { class: 'scan-panel' });
    var sc = state.scan;
    /* The bridge ranks its own interfaces, wired first — see localSubnets().
     * The best one prefills the box; the rest are one-click buttons beside
     * it, because only the person at the machine knows which network the
     * controllers are actually on. */
    var best = (state.subnets && state.subnets.length) ? state.subnets[0] : null;
    var suggested = best ? best.cidr : '';
    var cidrIn = h('input', {
      type: 'text', class: 'scan-cidr',
      placeholder: suggested || '192.168.0.0/24',
      title: 'Address range to sweep, up to 1024 addresses (a /22)' +
        (best ? '. Prefilled from this PC’s ' + best.iface + ' address, ' + best.address : '')
    });
    cidrIn.value = (sc && sc.cidr) || suggested;

    var row = h('div', { class: 'search-bar', style: 'margin-bottom:4px' });
    row.appendChild(cidrIn);
    if (sc && sc.running) {
      row.appendChild(h('button', { class: 'btn', text: 'Cancel', onclick: function () { cancelScan(); render(); } }));
    } else {
      row.appendChild(h('button', {
        class: 'btn', text: 'Scan',
        title: 'Try port 80 on every address in the range, then confirm which are FANUC controllers',
        onclick: function () {
          var c = cidrIn.value.trim();
          if (c) startScan(c);
        }
      }));
    }
    if (state.subnets && state.subnets.length > 1) {
      state.subnets.slice(0, 4).forEach(function (n) {
        row.appendChild(h('button', {
          class: 'btn subtle opt', text: n.cidr,
          title: n.iface + ' — this PC is ' + n.address + KIND_NOTE[n.kind] +
            (n.narrowed ? '. Its real mask is wider than a /22, so this is the /24 around this PC' : ''),
          onclick: function () { cidrIn.value = n.cidr; }
        }));
      });
    }
    wrap.appendChild(row);

    var bar = h('div', { class: 'scan-bar' }, [h('div', { class: 'scan-bar-fill' })]);
    var progress = h('span', { class: 'muted', text: sc ? scanProgressText(sc) : 'Sweeps the range for controllers and adds every one it finds to the list below. Only devices actually serving the robot MD: device are saved — a printer answering on port 80 is listed but never added.' });
    if (sc && sc.running) wrap.appendChild(bar);
    wrap.appendChild(h('div', {}, [progress]));
    scanUI = { progress: progress, bar: bar.firstChild };

    return wrap;
  }

  /* Saved robots and the multi-robot backup, one section. Each row IS the
   * robot: click the name to connect (the username comes back with the
   * entry; the password never does, so it is typed — or left blank — each
   * time), tick it to include it in the next backup sweep, and its folder
   * and live sweep result sit on the same line. This replaced two separate
   * sections that each listed every saved robot in its own way. */
  function savedRobotsPanel(ipIn, userIn) {
    var wrap = h('div', { class: 'backup-all' });
    var running = backupAllRunning();
    var home = state.backupHome;

    if (!state.knownRobots.length) {
      wrap.appendChild(h('p', { class: 'muted', text: 'Robots you connect to are saved here — this bridge remembers them for every device pointed at it (never the password). Scan the range above, and every controller it finds can be connected to or backed up from here.' }));
      return wrap;
    }

    wrap.appendChild(h('div', { class: 'sr-head' }, [
      h('span', { class: 'eyebrow', text: 'Saved robots' }),
      h('button', {
        class: 'btn subtle', text: '↻ re-check',
        title: 'Probe every saved robot again',
        onclick: function () { probeKnownRobots(); render(); }
      })
    ]));

    var picked = backupPicked();
    var pickedIps = {};
    picked.forEach(function (r) { pickedIps[r.ip] = true; });
    var homeDir = (home && home.backupRoot) || null;

    /* A real table: with a folder path, two buttons and a live result per
     * robot, aligned columns are what keeps six rows scannable. Narrow
     * screens scroll the table sideways inside its own wrapper rather than
     * the page. */
    var allCb = h('input', { type: 'checkbox', title: 'Tick or untick every robot for the full-backup sweep', 'aria-label': 'Every robot' });
    allCb.checked = picked.length === state.knownRobots.length;
    allCb.indeterminate = picked.length > 0 && !allCb.checked;
    allCb.disabled = running;
    allCb.addEventListener('change', function () {
      editPicks(function (picks) { state.knownRobots.forEach(function (r) { picks[r.ip] = allCb.checked; }); });
      render();
    });
    var table = h('table', { class: 'sr-table' });
    table.appendChild(h('thead', {}, [h('tr', {}, [
      h('th', {}),
      h('th', {}, [allCb]),
      h('th', {}),
      h('th', { text: 'Robot' }),
      h('th', { text: 'Address' }),
      h('th', { text: 'Backup folder' }),
      h('th', { text: 'Backup prefix', title: 'What this robot’s dated backup folders are called inside that folder' }),
      h('th', {}),
      h('th', {}),
      h('th', {})
    ])]));
    var tbody = h('tbody', {});
    var rowEls = {};
    state.knownRobots.forEach(function (r) {
      var st = state.robotProbe[r.ip] || 'checking';
      var label = r.name || r.ip;
      var cb = h('input', { type: 'checkbox', title: 'Include ' + label + ' in the next backup sweep' });
      cb.checked = !!pickedIps[r.ip];
      cb.disabled = running;
      cb.addEventListener('change', function () {
        editPicks(function (picks) { picks[r.ip] = cb.checked; });
        render();
      });
      function seedCreds() {
        ipIn.value = r.ip;
        if (r.ftpUser) { userIn.value = r.ftpUser; state.robot.ftpUser = r.ftpUser; }
      }
      /* The folder is one control, not a field plus a browse button: the
       * path itself is the button, and clicking it opens the bridge's
       * folder picker. Every robot files where its cell belongs on the
       * server; one that has not been given a folder yet falls back to the
       * bridge's own backups\ directory, and the button says so. */
      var folderBtn = h('button', {
        class: 'bp-folder' + (r.folder ? ' set' : ''),
        text: r.folder ? shortPath(r.folder) : 'set folder…',
        title: (r.folder
          ? label + '’s backups go in ' + r.folder
          : label + ' has no folder yet — backups go to the bridge’s own backups folder' + (homeDir ? ' (' + homeDir + ')' : '')) +
          '. Click to choose one.',
        onclick: function () {
          openFolderPicker({
            title: 'Backup folder for ' + label,
            hint: 'Where ' + label + '’s dated backup folders are created. Its own project folder on the server, if that is where this cell belongs.',
            start: r.folder || homeDir || '',
            allowHome: !!r.folder,
            onPick: function (p) { setRobotFolder(r.ip, p); }
          });
        }
      });
      folderBtn.disabled = running;
      /* Its own column beside the path: the two halves of one answer —
       * where the backup lands, and what it is called when it gets there.
       * One robot filing into its own project folder does not need its name
       * on every dated folder inside it; four sharing one folder do. */
      var prefixOn = r.namePrefix !== false;
      var day = new Date().toISOString().slice(0, 10);
      var stem = (r.name || r.ip.replace(/[:.]/g, '-')) + '_';
      var prefixBtn = h('button', {
        class: 'bp-folder bp-prefix' + (prefixOn ? ' set' : ''),
        text: prefixOn ? stem : 'no name',
        title: 'Backups land in ' + (prefixOn ? stem : '') + day + '_01. Click to ' +
          (prefixOn ? 'drop the robot name — for a folder only this robot files into' : 'put the robot name back in front'),
        onclick: function () { setRobotPrefix(r.ip, !prefixOn); }
      });
      prefixBtn.disabled = running;
      /* Connect + pull every program, one gesture — the same import the
       * Programs section offers, reached without opening it. */
      var impBtn = h('button', {
        class: 'btn bp-quick', text: 'Import programs',
        title: st === 'down'
          ? label + ' is not answering'
          : 'Connect to ' + label + ' and read every program on it into its library',
        onclick: function () {
          seedCreds();
          connectRobot(r.ip, { andImport: true });
        }
      });
      impBtn.disabled = running || st === 'down' || !!state.robotImport;
      /* One robot, right now, no connecting: the same sweep machinery with
       * a list of one, so progress and the result land on this row the same
       * way they do during a full sweep. */
      var quickBtn = h('button', {
        class: 'btn bp-quick', text: 'Quick backup',
        title: st === 'down'
          ? label + ' is not answering — nothing to back up'
          : '.LS + .VA from ' + label + ' into a dated _quick folder — no need to connect first',
        onclick: function () { startBackupAll('quick', [r.ip]); }
      });
      quickBtn.disabled = running || st === 'down';
      var res = h('span', { class: 'bp-result' });
      if (state.backupAll && state.backupAll.rows[r.ip]) paintBackupRow(res, state.backupAll.rows[r.ip]);
      rowEls[r.ip] = res;
      /* The status dot carries the "last seen" reading as its tooltip — a
       * whole column for a timestamp nobody scans was width the folder
       * paths wanted. */
      var seen = lastSeenText(r.lastSeen);
      /* The grip: drag a row by it to reorder the list, or Alt+↑/↓ on it.
       * The order is the bridge's, so every device sees the same one. */
      var grip = h('span', {
        class: 'sr-grip', text: '⋮⋮', tabindex: '0', draggable: running ? 'false' : 'true',
        title: 'Drag to reorder (or Alt+↑ / Alt+↓)'
      });
      grip.addEventListener('dragstart', function (e) {
        srDrag = r.ip;
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', r.ip); } catch (x) { /* some browsers insist */ }
        if (e.dataTransfer.setDragImage && grip.closest('tr')) e.dataTransfer.setDragImage(grip.closest('tr'), 10, 10);
      });
      grip.addEventListener('dragend', function () {
        srDrag = null;
        tbody.querySelectorAll('.drop-before,.drop-after').forEach(function (el) { el.classList.remove('drop-before', 'drop-after'); });
      });
      grip.addEventListener('keydown', function (e) {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || running) return;
        e.preventDefault();
        var ips = state.knownRobots.map(function (x) { return x.ip; }), i = ips.indexOf(r.ip), j = i + (e.key === 'ArrowUp' ? -1 : 1);
        if (j < 0 || j >= ips.length) return;
        ips.splice(i, 1); ips.splice(j, 0, r.ip);
        reorderRobots(ips, r.ip);
      });
      var tr = h('tr', { class: r.ip === state.robot.ip ? 'current' : '' }, [
        h('td', {}, [grip]),
        h('td', {}, [cb]),
        h('td', {}, [h('span', {
          class: 'sr-dot ' + st,
          title: (st === 'up' ? 'Answering on port 80' : st === 'down' ? 'Not answering' : 'Checking…') +
            (seen ? ' · last seen ' + seen : '')
        })]),
        h('td', {}, [h('button', {
          class: 'sr-name', text: label,
          title: 'Connect to ' + r.ip,
          onclick: function () { seedCreds(); connectRobot(r.ip); }
        })]),
        h('td', {}, [h('span', {
          class: 'sr-ip mono sr-ip-edit', text: r.ip, tabindex: '0', role: 'button',
          title: 'Click to change ' + label + '’s address — its folder, prefix and library come with it',
          onclick: function () { if (!running) readdressRobot(r.ip); }
        })]),
        h('td', {}, [folderBtn]),
        h('td', {}, [prefixBtn]),
        h('td', { class: 'sr-actions' }, [impBtn, quickBtn]),
        h('td', {}, [res]),
        h('td', {}, [h('span', {
          class: 'seq-hide', text: '✕',
          title: 'Forget ' + label,
          onclick: function () { forgetRobot(r.ip); }
        })])
      ]);
      /* drop target: the half of the row the pointer is over says whether the
       * dragged robot lands before or after it */
      tr.addEventListener('dragover', function (e) {
        if (!srDrag || srDrag === r.ip) return;
        e.preventDefault();
        var rc = tr.getBoundingClientRect(), after = e.clientY > rc.top + rc.height / 2;
        tr.classList.toggle('drop-after', after);
        tr.classList.toggle('drop-before', !after);
      });
      tr.addEventListener('dragleave', function () { tr.classList.remove('drop-before', 'drop-after'); });
      tr.addEventListener('drop', function (e) {
        if (!srDrag || srDrag === r.ip) return;
        e.preventDefault();
        var rc = tr.getBoundingClientRect(), after = e.clientY > rc.top + rc.height / 2;
        var ips = state.knownRobots.map(function (x) { return x.ip; }).filter(function (x) { return x !== srDrag; });
        ips.splice(ips.indexOf(r.ip) + (after ? 1 : 0), 0, srDrag);
        srDrag = null;
        reorderRobots(ips, null);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(h('div', { class: 'sr-scroll' }, [table]));

    /* ---- the full-backup sweep of the ticked robots ---- */
    var btnRow = h('p', {});
    if (running) {
      btnRow.appendChild(h('button', {
        class: 'btn', text: 'Stop',
        title: 'Finish nothing further — the robots already backed up keep their folders',
        onclick: function () { cancelBackupAll(); render(); }
      }));
    } else {
      var n = picked.length;
      var full = h('button', {
        class: 'btn primary',
        text: 'Backup ' + n + (n === 1 ? ' robot' : ' robots') + ' (full)',
        title: 'Every file on MD: from each ticked robot, one after another, each into its own folder',
        onclick: function () { startBackupAll('full'); }
      });
      full.disabled = !n;
      btnRow.appendChild(full);
    }
    wrap.appendChild(btnRow);

    var bar = h('div', { class: 'scan-bar' }, [h('div', { class: 'scan-bar-fill' })]);
    var status = h('span', {
      class: 'muted',
      text: state.backupAll ? backupAllText(state.backupAll)
        : 'One robot at a time, each into a dated folder in its own destination. A controller that is not answering is skipped after three seconds and named in the list, so a powered-down cell cannot stall the rest.'
    });
    if (running) wrap.appendChild(bar);
    wrap.appendChild(h('div', {}, [status]));
    backupAllUI = { status: status, bar: bar.firstChild, rows: rowEls };

    if (state.backupAll && !state.backupAll.running && !state.backupAll.error) {
      var dests = state.backupAll.dests || [];
      var p = h('p', { class: 'muted' }, [document.createTextNode(dests.length > 1 ? 'Filed into ' + dests.length + ' folders: ' : 'Filed into ')]);
      dests.forEach(function (d, i) {
        if (i) p.appendChild(document.createTextNode(', '));
        p.appendChild(h('span', { class: 'mono', text: d }));
      });
      p.appendChild(document.createTextNode('. Any of these dated folders loads as a baseline in the Compare tab.'));
      if (dests.length) wrap.appendChild(p);
    }
    return wrap;
  }

  function lastSeenText(iso) {
    var t = Date.parse(iso || '');
    if (isNaN(t)) return '';
    var mins = Math.round((Date.now() - t) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + ' min ago';
    var hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + (hrs === 1 ? ' hour ago' : ' hours ago');
    var days = Math.round(hrs / 24);
    return days + (days === 1 ? ' day ago' : ' days ago');
  }

  /* Server paths run long — "S:\827-039 Wire Stripper Assembly\Robot" does
   * not belong on a row beside a robot name. The tail is what identifies the
   * folder to the person who chose it, so the middle is what goes. */
  function shortPath(p) {
    if (p.length <= 34) return p;
    var parts = p.split(/[\\/]/).filter(Boolean);
    var tail = parts.slice(-2).join(p.indexOf('\\') !== -1 ? '\\' : '/');
    return '…' + (p.indexOf('\\') !== -1 ? '\\' : '/') + (tail.length > 34 ? tail.slice(-33) : tail);
  }

  /* The per-robot result, written into the row's own span so a sweep can
   * report each controller as it finishes without a re-render. */
  function paintBackupRow(el, row) {
    if (!el || !row) return;
    el.className = 'bp-result ' + row.status;
    if (row.status === 'running') {
      el.textContent = row.fileTotal ? row.saved + ' / ' + row.fileTotal + ' files' : 'connecting…';
    } else if (row.status === 'done') {
      el.textContent = '✓ ' + row.files + ' files' +
        (row.failedFiles && row.failedFiles.length ? ' (' + row.failedFiles.length + ' unreadable)' : '');
      el.title = row.folder || '';
    } else if (row.status === 'skipped') {
      el.textContent = 'skipped';
      el.title = row.error || '';
    } else if (row.status === 'failed') {
      el.textContent = 'failed';
      el.title = row.error || '';
    } else {
      el.textContent = '';
      el.title = '';
    }
  }

  /* The latest check-for-changes verdict for one program, or null. Verdicts
   * stream in while the check runs, so badges appear as they are decided. */
  function robotDiffers(n) {
    var rc = state.robotCheck;
    return (rc && rc.ip === state.robot.ip && rc.differs[n]) || null;
  }

  function robotCheckControls() {
    var rc = state.robotCheck;
    if (rc && rc.running) {
      return h('button', {
        class: 'btn subtle', text: 'Checking ' + rc.done + ' of ' + rc.total + '… stop',
        title: 'Stop after the program currently being read',
        onclick: function () { rc.cancel = true; rc.running = false; rc.at = new Date(); render(); }
      });
    }
    if (!Object.keys(state.programs).length) return null;
    return h('button', {
      class: 'btn', text: 'Check robot for changes',
      title: 'Re-read every library program from ' + state.robot.ip + ' and flag the ones whose copy on the controller no longer matches the library. Read-only — nothing is sent to the robot.',
      onclick: checkRobotChanges
    });
  }

  function robotCheckPanel() {
    var rc = state.robotCheck;
    if (!rc || rc.ip !== state.robot.ip) return null;
    var box = h('div', { class: 'robot-check' });
    if (rc.running) {
      var pct = rc.total ? Math.round((rc.done / rc.total) * 100) : 0;
      box.appendChild(h('div', { class: 'import-bar' }, [h('span', { style: 'width:' + pct + '%' })]));
    }
    if (rc.error) {
      box.appendChild(h('p', {}, [h('span', { class: 'badge warn', text: 'check failed' }), h('span', { text: ' ' + rc.error })]));
      return box;
    }
    var difNames = Object.keys(rc.differs).sort();
    var parts = [];
    parts.push(difNames.length
      ? difNames.length + ' differ' + (difNames.length === 1 ? 's' : '') + ' from the robot'
      : (rc.running ? 'nothing differs so far' : 'library and robot match'));
    parts.push(rc.same + ' identical');
    if (rc.headerOnly.length) parts.push(rc.headerOnly.length + ' header-only (dates/sizes)');
    if (rc.failed.length) parts.push(rc.failed.length + ' unreadable');
    if (rc.notOnRobot.length) parts.push(rc.notOnRobot.length + ' only in the library');
    box.appendChild(h('div', {}, [
      h('strong', { text: (rc.running ? 'Checking against ' : 'Checked against ') + rc.ip + (rc.at ? ' at ' + rc.at.toLocaleTimeString() : '') + ' — ' }),
      h('span', { text: parts.join(', ') + '.' }),
      rc.at && !rc.running ? h('span', { class: 'muted', text: ' Verdicts age as you edit — run it again after changes.' }) : null
    ]));
    if (difNames.length) {
      var fl = h('div', { class: 'robot-files' });
      difNames.forEach(function (n) {
        var d = rc.differs[n];
        fl.appendChild(h('span', {
          class: 'chip write', text: n + ' ≠ (+' + d.adds + '/−' + d.dels + ')',
          title: 'The copy on ' + rc.ip + ' differs from the library (' + d.adds + ' added / ' + d.dels + ' removed lines). Click to see the diff.',
          onclick: function () { openRobotCheckCompare(n); }
        }));
      });
      box.appendChild(fl);
      box.appendChild(h('p', {}, [h('button', {
        class: 'btn subtle', text: 'Open all in Compare',
        title: 'Load the robot copies as the Compare baseline: robot on the left, library on the right',
        onclick: function () { openRobotCheckCompare(null); }
      })]));
    }

    /* Library-only programs: deleted from the robot, renamed, or never sent.
     * This is where stale library copies get cleaned out. */
    var gone = rc.running ? [] : rc.notOnRobot.filter(function (n) { return state.programs[n]; });
    if (gone.length) {
      box.appendChild(h('p', { class: 'muted', text: 'Only in the library — not on ' + rc.ip + ' (deleted there, renamed, or never sent). Click one to remove the library copy; your files on disk are untouched.' }));
      var fl2 = h('div', { class: 'robot-files' });
      gone.forEach(function (n) {
        fl2.appendChild(h('span', {
          class: 'chip write', text: n + ' ✕',
          title: 'Remove ' + n + ' from the library (it is not on ' + rc.ip + ')',
          onclick: function () {
            if (confirm('Remove ' + n + ' from the library? It is not on ' + rc.ip + '. Files on disk are untouched.')) removeProgram(n);
          }
        }));
      });
      box.appendChild(fl2);
      if (gone.length > 1) {
        box.appendChild(h('p', {}, [h('button', {
          class: 'btn subtle', text: 'Remove all ' + gone.length + ' from the library',
          onclick: function () {
            if (!confirm('Remove all ' + gone.length + ' library programs that are not on ' + rc.ip + '?\n\n' + gone.join(', ') + '\n\nFiles on disk are untouched.')) return;
            gone.forEach(function (n) {
              delete state.programs[n];
              delete state.editDrafts[n];
              closeDoc('P:' + n);
            });
            if (state.selected && !state.programs[state.selected]) state.selected = Object.keys(state.programs)[0] || null;
            rebuildDerived();
            persist();
            render();
          }
        })]));
      }
    }
    return box;
  }

  function openRobotCheckCompare(name) {
    var rc = state.robotCheck;
    if (!rc) return;
    setBaseline('robot ' + rc.ip + (rc.at ? ' @ ' + rc.at.toLocaleTimeString() : ''), rc.sources);
    if (name) state.compare.open = name;
    state.tab = 'compare';
    setNav(false);
    render();
  }

  /* ---- offline alarm dictionary (js/alarms.js + js/alarms/<FCLT>.js) ----
   * The controller tells you SRVO-063 happened; the dictionary tells you what
   * that means. Facility files load on first use, so this costs nothing until
   * someone actually expands a code, and nothing at all if js/alarms/ is not
   * installed — entry comes back null and the caller shows plain text. */

  function alarmDict() {
    return typeof FanucAlarms !== 'undefined' ? FanucAlarms : null;
  }

  function alarmKnown(code) {
    var d = alarmDict();
    return !!(d && code && d.parse(code));
  }

  // Cause/Remedy block, shared by the expanded error row and the lookup box.
  function alarmDetailEl(entry, code, status) {
    if (!entry) {
      /* "we have no file for that facility" is a different answer from "that
       * code does not exist" — saying the second when it is the first sends
       * someone hunting a fault that is not there. */
      var d = alarmDict();
      var p = d && d.parse(code);
      return h('p', { class: 'muted', text: status === 'no-data'
        ? (p ? p.fclt : code) + ' codes are not installed — run node tools/fetch-alarms.js (or reconnect, if this device is offline).'
        : code + ' is not a FANUC alarm code.' });
    }
    var box = h('div', { class: 'alarm-detail' });
    if (entry.title) box.appendChild(h('div', { class: 'alarm-title', text: entry.title }));
    if (entry.cause || entry.remedy) {
      if (entry.cause) {
        box.appendChild(h('div', { class: 'alarm-head', text: 'Cause' }));
        box.appendChild(h('div', { class: 'alarm-body', text: entry.cause }));
      }
      if (entry.remedy) {
        box.appendChild(h('div', { class: 'alarm-head', text: 'Remedy' }));
        box.appendChild(h('div', { class: 'alarm-body', text: entry.remedy }));
      }
    } else {
      // Unrecognised shape — show the whole entry rather than lose any of it.
      box.appendChild(h('div', { class: 'alarm-body', text: entry.detail }));
    }
    return box;
  }

  /* Resolve a code into `host`, synchronously when the facility is already
   * cached so a re-render never flashes "Looking up…". */
  function alarmFill(host, code) {
    var d = alarmDict();
    if (!d) return;
    if (d.ready(code)) {
      var got = d.peek(code);
      host.appendChild(alarmDetailEl(got.entry, code, got.status));
      return;
    }
    host.appendChild(h('p', { class: 'muted', text: 'Looking up ' + code + '…' }));
    d.lookup(code, function (entry, status) {
      host.innerHTML = '';
      host.appendChild(alarmDetailEl(entry, code, status));
    });
  }

  /* Its own section rather than a corner of the error history, because looking
   * a code up is most useful when you are NOT connected — the cell is faulted,
   * or you are at a desk with a photo of the pendant. renderRobot returns early
   * in both of those cases, so this has to sit above that. */
  function alarmSection(pane) {
    var d = alarmDict();
    var sec = secHead('Alarm codes (offline)', 'robot-alarms', false);
    pane.appendChild(sec.el);
    if (!sec.open) return;
    if (!d) {
      pane.appendChild(h('p', { class: 'muted', text: 'The alarm dictionary is not installed. Run node tools/fetch-alarms.js to build js/alarms/.' }));
      return;
    }
    pane.appendChild(h('p', { class: 'muted', text: 'Cause and remedy for any FANUC alarm code, with no network — ' + d.facilities.length + ' facilities. Codes in the error history below are clickable too.' }));
    pane.appendChild(alarmLookupEl());
  }

  // Standalone lookup — for a code read off the pendant that is not in the log.
  function alarmLookupEl() {
    var wrap = h('div', {});
    var out = h('div', {});
    var input = h('input', { type: 'search', placeholder: 'Look up an alarm code… e.g. SRVO-063 or srvo 63' });
    var go = function () {
      var v = input.value.trim();
      out.innerHTML = '';
      if (!v) return;
      var d = alarmDict();
      var p = d && d.parse(v);
      if (!p) {
        out.appendChild(h('p', { class: 'muted', text: d ? 'Not an alarm code: ' + v : 'The offline dictionary is not installed.' }));
        return;
      }
      alarmFill(out, p.code);
    };
    input.addEventListener('change', go);
    input.addEventListener('search', go);
    wrap.appendChild(h('div', { class: 'search-bar' }, [input]));
    wrap.appendChild(out);
    return wrap;
  }

  function renderRobotInfo(pane, info, source, key, refresh) {
    var sec = secHead('Robot info — ' + source, key + '-info', true);
    pane.appendChild(sec.el);
    if (sec.open) {
      var tools = h('p', { class: 'robot-tools' });
      if (refresh) {
        var refreshButton = h('button', {
          class: 'btn subtle', text: info === undefined ? 'Read from robot' : 'Refresh from robot', onclick: refresh
        });
        refreshButton.disabled = info === null;
        tools.appendChild(refreshButton);
      }
      if (info && info.file) tools.appendChild(h('span', {
        class: 'muted', text: info.file + ' · read ' + info.at.toLocaleTimeString()
      }));
      pane.appendChild(tools);
      if (info === null) pane.appendChild(h('p', { class: 'muted', text: 'Reading robot info…' }));
      else if (info && info.error) pane.appendChild(h('p', { class: 'muted', text: info.error }));
      else if (!info) pane.appendChild(h('p', { class: 'muted', text: 'Robot info has not been read yet.' }));
      else {
        var data = info.data;
        function field(name) {
          var found = data.fields.find(function (f) { return f.name.toLowerCase() === name.toLowerCase(); });
          return found ? found.value : '';
        }
        var grid = h('dl', { class: 'robot-info-grid' });
        [['Model', data.model], ['Robot no.', data.robotNumber],
         ['Application', data.software], ['Software', data.version || field('Software Edition No.')],
         ['S/W serial', field('S/W Serial No.')], ['Controller ID', field('Controller ID')]]
          .forEach(function (f) {
            grid.appendChild(h('div', {}, [h('dt', { text: f[0] }), h('dd', { text: f[1] || 'Not reported' })]));
          });
        pane.appendChild(grid);
        var details = h('details', { class: 'robot-version-details' }, [h('summary', { text: 'Software and firmware details' })]);
        var table = h('table', { class: 'xref-table' });
        table.appendChild(h('tr', {}, [h('th', { text: 'Item' }), h('th', { text: 'Version / value' })]));
        var fields = data.fields.slice();
        if (data.softwareDate) fields.push({ name: 'Software date', value: data.softwareDate });
        if (data.reportDate) fields.push({ name: 'Report date', value: data.reportDate });
        fields.forEach(function (f) {
          table.appendChild(h('tr', {}, [h('td', { text: f.name }), h('td', { class: 'mono', text: f.value })]));
        });
        details.appendChild(h('div', { class: 'table-wrap' }, [table]));
        pane.appendChild(details);
      }
    }
    var dataOk = info && info.data;
    var options = dataOk && dataOk.options;
    var secOptions = secHead('Installed options' + (options ? ' — ' + options.length : '') + ' · ' + source, key + '-options', false);
    pane.appendChild(secOptions.el);
    if (!secOptions.open) return;
    if (!dataOk) {
      pane.appendChild(h('p', { class: 'muted', text: info === null ? 'Reading installed options…'
        : info && info.error ? 'Installed options are unavailable because the robot info report could not be read.'
        : 'Read robot info to see the controller’s installed options.' }));
      return;
    }
    if (options === null) {
      pane.appendChild(h('p', { class: 'muted', text: 'This report does not include an installed options list.' }));
      return;
    }
    pane.appendChild(h('p', { class: 'muted', text: 'Features and order codes reported by the controller in ' + info.file + '.' }));
    var bar = h('div', { class: 'search-bar' });
    var input = h('input', { type: 'search', placeholder: 'Filter installed options by name or code…', 'aria-label': 'Filter installed options' });
    input.value = state.dataFilter[key + '-options'] || '';
    bar.appendChild(input);
    pane.appendChild(bar);
    var count = h('p', { class: 'muted', 'aria-live': 'polite' });
    var wrap = h('div', { class: 'table-wrap' });
    pane.appendChild(count);
    pane.appendChild(wrap);
    function optionTable(list) {
      var table = h('table', { class: 'xref-table' });
      table.appendChild(h('tr', {}, [h('th', { text: 'Feature' }), h('th', { text: 'Order code' })]));
      list.forEach(function (opt) {
        table.appendChild(h('tr', {}, [h('td', { text: opt.name }), h('td', { class: 'mono', text: opt.code })]));
      });
      return table;
    }
    function draw() {
      var q = input.value.trim().toLowerCase();
      state.dataFilter[key + '-options'] = input.value;
      var hits = options.filter(function (opt) { return (opt.name + ' ' + opt.code).toLowerCase().indexOf(q) !== -1; });
      count.textContent = !options.length ? 'No installed options reported.' : !hits.length ? 'No installed options match.' : hits.length + ' of ' + options.length + ' options';
      wrap.innerHTML = '';
      wrap.appendChild(optionTable(hits));
    }
    input.addEventListener('input', draw);
    draw();
    if (dataOk.demoOptions && dataOk.demoOptions.length) {
      pane.appendChild(h('details', { class: 'robot-version-details' }, [
        h('summary', { text: 'Demo features — ' + dataOk.demoOptions.length + ' (reported separately)' }),
        h('div', { class: 'table-wrap' }, [optionTable(dataOk.demoOptions)])
      ]));
    }
  }

  /* ================= Live tab =================
   * Watch a robot while it runs: where every task is (PRGSTATE.DG), the
   * program lines around each cursor (<prog>.LS), and the alarms still
   * active (ERRALL.LS). Read only. Polled only while this tab is showing
   * and the page is visible, and a poll repaints #live-body alone — the rest
   * of the app is not rebuilt every few seconds. Ported from the ABOT
   * dashboard's /debug robot panel. */
  var LIVE_EVERY = [[5000, 'every 5 s'], [15000, 'every 15 s'], [60000, 'every minute'], [0, 'paused']];
  var LIVE_LISTING_TTL = 120000;   // a listing changes only when someone edits it
  var LIVE_SLOW_EVERY = 15000;     // CURPOS.DG / IOSTATE.DG, between task-table polls
  var LIVE_CONTEXT = 12;           // program lines either side of the cursor
  var liveTimer = 0;

  function liveState() {
    if (!state.live) state.live = { data: null, busy: false, listings: {}, open: {}, deadOpen: false };
    return state.live;
  }

  function liveSchedule() {
    clearInterval(liveTimer);
    liveTimer = state.liveEvery ? setInterval(function () {
      if (state.tab === 'live' && !document.hidden) liveRead();
    }, state.liveEvery) : 0;
  }

  /* A poll that never answers must not wedge the loop: with no deadline the
   * request hangs, L.busy stays true, and every later tick (and Refresh) is
   * skipped until the page is reloaded. Past this the read fails, the error
   * shows, and the next tick tries again. */
  var LIVE_READ_TIMEOUT_MS = 20000;

  function liveFile(ip, name) {
    return api('/api/robot/file?ip=' + encodeURIComponent(ip) + '&name=' + encodeURIComponent(name) + ftpQS(),
      { timeoutMs: LIVE_READ_TIMEOUT_MS });
  }

  function liveRead(force) {
    var L = liveState(), ip = state.robot.ip;
    if (!state.server || !ip || L.busy) return;
    L.busy = true;
    var t0 = Date.now();
    /* One at a time, like the ABOT dashboard: the controller's web server
     * answers one request at a time, so four at once queue inside it (timed:
     * 7-13 s together against ~7 s back to back, one even falling to FTP),
     * and a poll slower than the interval is skipped as busy. */
    var soft = function (name) { return liveFile(ip, name).catch(function (e) { return { error: e.message }; }); };
    var r = [];
    /* The arm and the DOs need watching less than the task table, and each
     * costs a controller read (~1-2 s): re-read them every LIVE_SLOW_EVERY,
     * or at once on Refresh; in between the last read stands. */
    var wantIo = !!(SK && state.sim && state.sim.lib === ip && state.sim.refpos && state.sim.refpos.length);
    var slow = L.slow && L.slow.ip === ip ? L.slow : null;
    var slowDue = force === true || !slow || Date.now() - slow.at >= LIVE_SLOW_EVERY || (wantIo && !slow.io);
    liveFile(ip, 'PRGSTATE.DG').then(function (b) {
      r[0] = b;
      return soft('ERRALL.LS');
    }).then(function (b) {
      r[1] = b;
      // where the arm is, for the wireframe; its absence costs the Live tab nothing else
      return slowDue ? (SK ? soft('CURPOS.DG') : null) : slow.cur;
    }).then(function (b) {
      r[2] = b;
      // and which DOs it drives, to set beside what the reference positions predict (only when they are known)
      return slowDue ? (wantIo ? soft('IOSTATE.DG') : null) : slow.io;
    }).then(function (b) {
      r[3] = b;
      if (ip !== state.robot.ip) return;
      var ps = VA.parsePrgState(r[0].content);
      if (slowDue) L.slow = { ip: ip, at: Date.now(), cur: r[2], io: r[3] };
      L.data = { ip: ip, at: Date.now(), ms: Date.now() - t0, via: r[0].via, ps: ps,
        errs: r[1].error ? { error: r[1].error } : VA.parseErrall(r[1].content),
        cur: !r[2] ? null : r[2].error ? { error: r[2].error } : (SK.parseCurpos(r[2].content) || { error: 'CURPOS.DG did not parse' }),
        io: !r[3] ? null : r[3].error ? { error: r[3].error } : VA.parseIOState(r[3].content) };
      var want = {};
      ps.tasks.forEach(function (t) {
        var at = VA.taskPosition(t);
        if (at.live && at.type !== 'PC' && /^[A-Za-z0-9_-]{1,36}$/.test(at.program || '')) want[at.program.toUpperCase()] = 1;
      });
      return Object.keys(want).reduce(function (p, n) {
        return p.then(function () { return liveListing(ip, n); });
      }, Promise.resolve());
    }).catch(function (e) {
      if (ip !== state.robot.ip) return;
      var prev = L.data && (L.data.error ? L.data.prev : L.data);
      L.data = { ip: ip, at: Date.now(), error: e.message, prev: prev && prev.ip === ip ? prev : null };
    }).then(function () {
      L.busy = false;
      var body = document.getElementById('live-body');
      if (body && state.tab === 'live') paintLive(body);
    });
  }

  function liveListing(ip, name) {
    var L = liveState(), key = ip + '|' + name, got = L.listings[key];
    if (got && Date.now() - got.at < (got.error ? 30000 : LIVE_LISTING_TTL)) return Promise.resolve();
    return liveFile(ip, name + '.LS').then(function (b) {
      var lines = P.parseLS(b.content, name + '.LS').lines;
      L.listings[key] = lines.length ? { at: Date.now(), lines: lines }
        : { at: Date.now(), error: 'no TP listing (a KAREL program has none)' };
    }).catch(function (e) {
      L.listings[key] = { at: Date.now(), error: e.message };
    });
  }

  /* Open a program at a line in the Code tab — the library copy if there is
   * one, otherwise imported from this robot first. */
  function liveOpen(name, line) {
    if (state.programs[name]) { gotoLine(name, line); return; }
    if (!confirmCrossSource([name + '.LS'])) return;
    importFromRobot(name + '.LS').then(function (n) { if (n) gotoLine(n, line); });
  }

  function renderLive(pane) {
    var L = liveState();
    var bar = h('div', { class: 'code-toolbar' });
    bar.appendChild(h('span', { class: 'title', text: 'Live' + (state.robot.ip ? ' · ' + state.robot.ip : '') }));
    var sel = h('select', { 'aria-label': 'Refresh interval', title: 'Read only while this tab is showing' });
    LIVE_EVERY.forEach(function (o) { sel.appendChild(h('option', { value: String(o[0]), text: o[1] })); });
    sel.value = String(state.liveEvery);
    sel.addEventListener('change', function () {
      state.liveEvery = +sel.value;
      savePrefs();
      liveSchedule();
      if (state.liveEvery) liveRead();
    });
    bar.appendChild(sel);
    bar.appendChild(h('button', { class: 'btn subtle', text: 'Refresh', onclick: function () { liveRead(true); } }));
    pane.appendChild(bar);
    if (!state.server || !state.robot.ip) {
      pane.appendChild(h('p', { class: 'muted', text: state.server
        ? 'Connect to a robot on the Robot tab first.'
        : 'Live view needs the bridge server — see the Robot tab.' }));
      return;
    }
    var body = h('div', { id: 'live-body', class: 'live' });
    pane.appendChild(body);
    paintLive(body);
    var d = L.data;
    if (!d || d.ip !== state.robot.ip || (state.liveEvery && Date.now() - d.at >= state.liveEvery)) {
      setTimeout(liveRead, 0);
    }
  }

  function liveClockOff(date) {
    var m = /(\d{2})-([A-Z]{3})-(\d{2})/.exec(date || '');
    return !!m && Math.abs(2000 + +m[3] - new Date().getFullYear()) > 1;
  }

  function paintLive(body) {
    var L = liveState(), ip = state.robot.ip;
    var keepScroll = {};
    body.querySelectorAll('.live-listing[data-key]').forEach(function (el) { keepScroll[el.getAttribute('data-key')] = el.scrollLeft; });
    body.innerHTML = '';
    var d = L.data && L.data.ip === ip ? L.data : null;
    if (!d) { body.appendChild(h('p', { class: 'muted', text: 'Reading ' + ip + '…' })); return; }
    if (d.error) {
      body.appendChild(h('div', { class: 'live-notice', text: 'Could not read ' + ip + ' at ' +
        new Date(d.at).toLocaleTimeString() + ': ' + d.error + (d.prev ? ' — showing the last good read.' : '') }));
      if (!d.prev) return;
      d = d.prev;
      body.classList.add('stale');
    } else body.classList.remove('stale');

    var hd = d.ps.header || {};
    var meta = h('div', { class: 'live-meta muted' });
    meta.appendChild(document.createTextNode([hd.fNumber, [hd.version, hd.sysVersion].filter(Boolean).join(' '),
      'via ' + d.via, d.ms + ' ms', new Date(d.at).toLocaleTimeString()].filter(Boolean).join(' · ')));
    if (liveClockOff(hd.date)) {
      meta.appendChild(document.createTextNode(' '));
      meta.appendChild(h('span', { class: 'badge warn', text: 'robot clock not set', title: 'The controller clock reads ' + hd.date + ', so alarm times are not real dates' }));
    }
    body.appendChild(meta);
    var pose = livePose(d);
    if (pose) body.appendChild(pose);

    // ---- active alarms ----
    var errs = Array.isArray(d.errs) ? d.errs : null;
    var seen = {}, act = [];
    (errs || []).forEach(function (e) {
      if (!e.active) return;
      var k = (e.code || '') + '|' + e.text;
      if (seen[k]) seen[k].count++; else { seen[k] = { e: e, count: 1 }; act.push(seen[k]); }
    });
    body.appendChild(h('h3', { text: 'Active alarms' + (act.length ? ' (' + act.length + ')' : '') }));
    if (!errs) body.appendChild(h('p', { class: 'muted', text: 'Could not read ERRALL.LS: ' + (d.errs && d.errs.error) }));
    else if (!act.length) body.appendChild(h('p', { class: 'muted', text: 'None.' }));
    else {
      var al = h('div', { class: 'live-alarms' });
      act.forEach(function (a) {
        var e = a.e, row = h('div', { class: 'live-alarm' });
        if (alarmKnown(e.code)) {
          row.appendChild(h('button', { class: 'alarm-code' + (L.open[e.code] ? ' open' : ''), text: e.code,
            title: 'Cause and remedy for ' + e.code,
            onclick: function () { L.open[e.code] = !L.open[e.code]; paintLive(body); } }));
        } else row.appendChild(h('code', { text: e.code || '—' }));
        row.appendChild(h('span', { text: e.text + (a.count > 1 ? ' ×' + a.count : '') }));
        if (e.severity) row.appendChild(h('span', { class: 'badge ' + (/SERVO|ABORT|STOP/.test(e.severity) ? 'warn' : 'mid'), text: e.severity }));
        row.appendChild(h('span', { class: 'muted', text: e.time }));
        al.appendChild(row);
        if (e.code && L.open[e.code]) {
          var det = h('div', { class: 'live-alarm-detail' });
          al.appendChild(det);
          alarmFill(det, alarmDict().parse(e.code).code);
        }
      });
      body.appendChild(al);
    }

    // ---- tasks ----
    var tasks = d.ps.tasks.map(function (t) { var at = VA.taskPosition(t); at.t = t; return at; });
    var live = tasks.filter(function (x) { return x.live; });
    var dead = tasks.filter(function (x) { return !x.live; });
    body.appendChild(h('h3', { text: 'Tasks' }));
    if (!live.length) body.appendChild(h('p', { class: 'muted', text: 'No task is running, paused or held.' }));
    live.forEach(function (x) { body.appendChild(liveTaskCard(x, ip, keepScroll)); });
    if (dead.length) {
      var states = dead.map(function (x) { return x.t.state.toLowerCase(); }).filter(function (v, i, a) { return a.indexOf(v) === i; });
      var more = h('details', { class: 'live-dead' });
      if (L.deadOpen) more.setAttribute('open', '');
      more.addEventListener('toggle', function () { L.deadOpen = more.open; });
      more.appendChild(h('summary', { class: 'muted', text: dead.length + ' task' + (dead.length > 1 ? 's' : '') + ' not running (' + states.join(', ') + ')' }));
      dead.forEach(function (x) {
        more.appendChild(h('div', { class: 'mono muted', text: x.t.n + '  ' + x.t.name + ' — ' + x.t.state +
          (x.line ? ' (last at line ' + x.line + ' of ' + x.program + ')' : '') }));
      });
      body.appendChild(more);
    }

    // ---- recent errors ----
    if (errs && errs.length) {
      body.appendChild(h('h3', { text: 'Recent errors' }));
      var tbl = h('table', { class: 'xref-table live-errs' });
      errs.slice(0, 10).forEach(function (e) {
        tbl.appendChild(h('tr', { class: e.active ? 'act' : '' }, [
          h('td', { class: 'n', text: e.time }),
          h('td', { class: 'n', text: e.code || '—' }),
          h('td', { text: e.text })
        ]));
      });
      body.appendChild(tbl);
      body.appendChild(h('p', { class: 'muted', text: 'Full history with cause and remedy: Robot tab → Error history.' }));
    }
  }

  function liveTaskCard(x, ip, keepScroll) {
    var t = x.t;
    var box = h('div', { class: 'live-task' });
    var head = h('div', { class: 'live-task-head' });
    head.appendChild(h('b', { class: 'mono', text: t.name }));
    head.appendChild(h('span', { class: 'badge ' + (t.state === 'RUNNING' ? 'run' : 'pause'), text: t.state }));
    head.appendChild(h('span', { class: 'mono', text: 'line ' + x.line + ' of ' + x.program }));
    if (x.type !== 'PC' && x.program) {
      head.appendChild(h('button', { class: 'btn subtle', text: 'Open ↗', title: 'Open ' + x.program + ' at line ' + x.line + ' in the Code tab',
        onclick: function () { liveOpen(x.program.toUpperCase(), x.line); } }));
    }
    box.appendChild(head);

    if (x.callers.length) {
      var st = h('div', { class: 'live-stack' });
      st.appendChild(document.createTextNode('Called from: '));
      x.callers.forEach(function (f, i) {
        if (i) st.appendChild(document.createTextNode(' ← '));
        var label = (f.program || f.routine) + (f.line ? ':' + f.line : '');
        if (f.type === 'PC' || !f.program) st.appendChild(h('code', { text: label }));
        else st.appendChild(h('button', { class: 'live-frame', text: label, title: 'Open ' + f.program + ' at line ' + f.line,
          onclick: function () { liveOpen(f.program.toUpperCase(), f.line); } }));
      });
      box.appendChild(st);
    }

    if (x.type === 'PC') {
      box.appendChild(h('div', { class: 'muted live-note', text: 'KAREL program — no TP listing to show.' }));
      return box;
    }
    var name = (x.program || '').toUpperCase();
    var key = ip + '|' + name, Lst = liveState().listings[key];
    if (!Lst) { box.appendChild(h('div', { class: 'muted live-note', text: 'Reading ' + name + '.LS…' })); return box; }
    if (Lst.error) { box.appendChild(h('div', { class: 'muted live-note', text: name + '.LS: ' + Lst.error })); return box; }

    var lines = Lst.lines;
    var idx = 0;
    while (idx < lines.length - 1 && lines[idx].num < x.line) idx++;
    var win = lines.slice(Math.max(0, idx - LIVE_CONTEXT), idx + LIVE_CONTEXT + 1);
    var pre = h('div', { class: 'live-listing', 'data-key': key });
    win.forEach(function (ln) {
      var row = h('div', { class: 'll' + (ln.num === x.line ? ' cur' : ''), title: 'Open at line ' + ln.num });
      row.appendChild(h('span', { class: 'ln', text: ln.num + ':' }));
      row.appendChild(h('span', { class: 'src', html: highlight(ln) || ' ' }));
      row.addEventListener('click', function () { liveOpen(name, ln.num); });
      pre.appendChild(row);
    });
    box.appendChild(pre);

    var lib = state.programs[name];
    var flat = function (ls) { return D.stripIoState(ls.map(function (l) { return l.text; }).join('\n')); };
    var differs = lib && flat(lib.parsed.lines) !== flat(lines);   // pendant I/O state is not an edit
    var note = h('div', { class: 'muted live-note' });
    note.appendChild(document.createTextNode(name + '.LS from the robot · ' + (lines.length ? lines[lines.length - 1].num : 0) +
      ' lines · re-read every 2 min · click a line to open it'));
    if (differs) {
      note.appendChild(document.createTextNode(' '));
      note.appendChild(h('span', { class: 'badge warn', text: 'library copy differs', title: 'The library copy of ' + name + ' is not what the robot is running — line numbers in the Code tab may not match' }));
    }
    box.appendChild(note);
    requestAnimationFrame(function () {
      var cur = pre.querySelector('.cur');
      if (cur) pre.scrollTop = Math.max(0, cur.offsetTop - pre.clientHeight / 2 + cur.offsetHeight / 2);
      if (keepScroll[key]) pre.scrollLeft = keepScroll[key];
    });
    return box;
  }

  /* ================= Registers & I/O tab =================
   * One place for the three questions always asked together about a register
   * or an I/O point: what is it worth right now, where is it used, and what
   * is it called. Those used to be three stops — the value in the Code
   * sidebar, the usage in Cross-reference, the rename buried in a collapsed
   * section of the Robot tab — so a rename meant crossing the app twice.
   *
   * Values and names come from the robot when one is connected and from the
   * loaded backup otherwise, which is also the first time a backup's
   * registers are readable outside the cross-reference. Renaming needs a live
   * controller (commentCell asks canRename), so against a backup the names
   * are plain text and say nothing about being editable. */

  var DATA_SEGS = [['r', 'R', 'NUMREG.VA'], ['pr', 'PR', 'POSREG.VA'],
                   ['sr', 'SR', 'STRREG.VA'], ['f', 'Flags', 'IOSTATE.DG'],
                   ['g', 'Group I/O', 'IOSTATE.DG'], ['io', 'I/O', 'IOSTATE.DG']];
  /* Three segments share the one IOSTATE.DG read; this says which a point is in. */
  function ioSegOf(type) { return type === 'F' ? 'f' : type === 'GI' || type === 'GO' ? 'g' : 'io'; }
  function isIoSeg(seg) { return seg === 'f' || seg === 'g' || seg === 'io'; }
  var DATA_CAP = 1000;
  // how many "used at" chips a row shows before it keeps an expander — high
  // enough that an ordinary register shows every place it is touched
  var DATA_REFS = 60;

  /* A PR's value is six axis pairs — "X 10.0", "J2 20.8". Laid out as plain
   * text they wrapped wherever the column happened to end, splitting a label
   * from its number and leaving a ladder of orphaned axis names; worse, the
   * column was sized by whatever rows were on screen, so ticking a filter
   * reflowed every value. They go in a three-wide grid instead: X Y Z over
   * W P R, J1 J2 J3 over J4 J5 J6, the way they read on the pendant. The
   * grid is max-content, so the column is the same width whatever is
   * filtered. r.value itself is left alone — it is what the filter matches. */
  function valueSpan(r) {
    var pr = r.type === 'PR' && !/^uninitialized$/.test(r.value);
    var sp = h('span', { class: r.vcls + ' mono' + (pr ? ' axes' : '') });
    if (!pr) { sp.textContent = r.value; return sp; }
    String(r.value).split(/ {2,}/).forEach(function (pair) {
      var cut = pair.lastIndexOf(' ');
      var cell = h('span', { class: 'axis' });
      if (cut < 0) { cell.textContent = pair; }
      else {
        // a REAL space between label and number, not a flex gap: the cell is
        // selected and pasted into mail and pendant notes, and a gap would
        // copy as "J10.0"
        cell.appendChild(h('span', { class: 'ax', text: pair.slice(0, cut) }));
        cell.appendChild(document.createTextNode(' '));
        cell.appendChild(h('span', { class: 'axv', text: pair.slice(cut + 1) }));
      }
      sp.appendChild(cell);
    });
    return sp;
  }

  function dataSeg() {
    var seg = state.dataTab;
    return DATA_SEGS.some(function (s) { return s[0] === seg; }) ? seg : 'r';
  }

  /* Rows for one segment, robot first and backup second, each already in the
   * shape the table draws: a key the xref is looked up by, the live column,
   * the comment plus where to write a rename back to, and the haystack the
   * filter matches. `live` is false for a backup, which is what greys the
   * value column — a saved number is not a live one. */
  function dataRows(seg) {
    var r0 = state.robot;
    // the tab is useful with a robot and no programs loaded at all, and the
    // xref only exists once there are programs to build it from
    var x = state.xref || { registers: {}, posRegs: {}, io: {} };
    var v = valuesOf(seg === 'r' ? 'registers' : seg === 'pr' ? 'posregs' : seg === 'sr' ? 'strregs' : 'io');
    var out = { rows: [], source: valSource(v), live: v.live, error: v.error, loading: v.loading, file: null };
    DATA_SEGS.forEach(function (s) { if (s[0] === seg) out.file = s[2]; });

    if (seg === 'r') {
      (v.rows || []).forEach(function (r) {
        out.rows.push({
          key: 'R[' + r.index + ']', type: 'R', index: r.index, row: r,
          value: String(r.value), vcls: 'tok-num',
          comment: r.comment, apply: function (t) { r.comment = t; },
          refs: (x.registers[r.index] || {}).refs || []
        });
      });
    } else if (seg === 'pr') {
      var prs = v.rows;
      (prs || []).forEach(function (r) {
        // a controller holds hundreds of untaught PRs; an unnamed one is
        // noise until someone claims it, and "Show empty" is how they do
        var empty = r.rep === 'uninitialized' && !r.comment;
        if (!state.showEmptyPR && empty) return;
        out.rows.push({
          empty: empty,
          key: 'PR[' + r.index + ']', type: 'PR', index: r.index, row: r,
          label: 'PR[' + r.index + ']' + (r.group > 1 ? ' GP' + r.group : ''),
          value: VA.posregValueStr(r), vcls: r.rep === 'uninitialized' ? 'muted' : 'tok-num',
          note: r.rep === 'joint' ? 'joint' : r.rep === 'cartesian' ? 'xyzwpr' + (r.config ? ' · ' + r.config : '') : '—',
          comment: r.comment,
          // one comment per PR index — the per-group rows all share it
          apply: function (t) { (prs || []).forEach(function (p) { if (p.index === r.index) p.comment = t; }); },
          refs: r.group === 1 ? ((x.posRegs[r.index] || {}).refs || []) : []
        });
      });
    } else if (seg === 'sr') {
      (v.rows || []).forEach(function (r) {
        out.rows.push({
          key: 'SR[' + r.index + ']', type: 'SR', index: r.index, row: r,
          value: r.value, vcls: '', comment: r.comment,
          apply: function (t) { r.comment = t; }, refs: []
        });
      });
    } else {
      /* Flags come out of the same IOSTATE.DG as the I/O points, but a cell
       * holds 1024 of them against a few dozen real points, so mixed in they
       * buried the I/O and were themselves hard to find; the handful of
       * groups sat below every DI and DO. Same read, split by type: flags
       * and groups have their own segments, I/O is everything else. */
      (v.rows || []).forEach(function (p) {
        if (ioSegOf(p.type) !== seg) return;
        out.rows.push({
          key: p.type + '[' + p.index + ']', type: p.type, index: p.index, row: p,
          value: p.state || '', vcls: p.state === 'ON' ? 'tok-on' : p.state === 'OFF' ? 'tok-off' : 'muted',
          comment: p.comment,
          apply: function (t) {
            p.comment = t;
            // ioComments is the labeled-only view the checks read, so a point
            // that just gained or lost a name has to move in or out of it
            if (r0.ioState) r0.ioComments = r0.ioState.filter(function (pt) { return pt.comment; });
          },
          refs: (x.io[p.type + '[' + p.index + ']'] || {}).refs || []
        });
      });
    }
    out.rows.forEach(function (r) {
      r.hay = ((r.label || r.key) + ' ' + r.value + ' ' + (r.comment || '') + ' ' + (r.note || '')).toLowerCase();
    });
    return out;
  }

  function dataRefresh(seg) {
    if (seg === 'r') loadRobotRegisters();
    else if (seg === 'pr') { loadRobotPosregs(); readRefFromRobot(undefined, { quiet: true }); }
    else if (seg === 'sr') loadRobotStrregs();
    else loadRobotIO();
  }

  function renderData(pane) {
    var seg = dataSeg();
    var d = dataRows(seg);
    var r0 = state.robot;
    /* Connecting reads registers and PRs but not I/O — that is the Robot
     * tab's on-demand read. Opening this tab on I/O is the same demand, so
     * make it once and let the reply repaint. */
    if (isIoSeg(seg) && state.server && robotLib() && !r0.error && !r0.ioState && !r0.rawIO && !r0.ioLoading) loadRobotIO();

    pane.appendChild(h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: 'Registers & I/O' }),
      h('span', { class: 'muted', text: d.source }),
      h('span', { style: 'flex:1' }),
      state.server && robotLib() ? h('button', {
        class: 'btn subtle', text: d.loading ? 'Reading…' : 'Refresh ' + d.file,
        title: 'Re-read ' + d.file + ' from ' + r0.ip,
        onclick: function () { dataRefresh(seg); render(); }
      }) : null
    ]));

    var segBar = h('div', { class: 'ds-seg data-seg', role: 'tablist' });
    DATA_SEGS.forEach(function (s) {
      var n = s[0] === seg ? d.rows.length : dataRows(s[0]).rows.length;
      segBar.appendChild(h('button', {
        class: 'ds-segbtn' + (s[0] === seg ? ' on' : ''), role: 'tab',
        text: s[1] + (n ? ' ' + n : ''), title: s[2],
        'aria-selected': s[0] === seg ? 'true' : 'false',
        onclick: function () { state.dataTab = s[0]; savePrefs(); render(); }
      }));
    });
    pane.appendChild(segBar);

    var bar = h('div', { class: 'search-bar' });
    var fIn = h('input', {
      type: 'search',
      placeholder: 'Filter by number, name, value' + (seg === 'io' || seg === 'f' ? ' or state…' : '…')
    });
    fIn.value = state.dataFilter[seg] || '';
    bar.appendChild(fIn);
    var usedCb = h('input', { type: 'checkbox' });
    usedCb.checked = !!state.dataUsedOnly;
    usedCb.addEventListener('change', function () {
      state.dataUsedOnly = usedCb.checked; savePrefs(); render();
    });
    bar.appendChild(h('label', { title: 'List only what the loaded programs actually read or write' },
      [usedCb, document.createTextNode(' Used in programs only')]));
    var hideUseCb = h('input', { type: 'checkbox' });
    hideUseCb.checked = !!state.dataHideUsage;
    hideUseCb.addEventListener('change', function () {
      state.dataHideUsage = hideUseCb.checked; savePrefs(); render();
    });
    bar.appendChild(h('label', { title: 'Drop the "Used at" column — a compact list of number, value and name' },
      [hideUseCb, document.createTextNode(' Hide usage')]));
    if (seg === 'pr') {
      var hideViewCb = h('input', { type: 'checkbox' });
      hideViewCb.checked = !!state.dataHideView;
      hideViewCb.addEventListener('change', function () { state.dataHideView = hideViewCb.checked; savePrefs(); render(); });
      bar.appendChild(h('label', { title: 'Do not draw the robot when a PR is selected' }, [hideViewCb, document.createTextNode(' Hide 3D view')]));
    }
    if (seg === 'pr') {
      var emptyCb = h('input', { type: 'checkbox' });
      emptyCb.checked = !!state.showEmptyPR;
      emptyCb.addEventListener('change', function () { state.showEmptyPR = emptyCb.checked; render(); });
      bar.appendChild(h('label', { title: 'List untaught PRs that have no name yet, so one can be claimed before it is taught. They stay listed with "Used in programs only" ticked — a free PR is unused by definition.' },
        [emptyCb, document.createTextNode(' Show empty PRs')]));
    }
    pane.appendChild(bar);

    if (d.error) {
      pane.appendChild(h('p', { class: 'muted', text: 'Could not read ' + d.file + ': ' + d.error + (d.rows.length ? ' — showing the last good read.' : '') }));
      if (!d.rows.length) return;
    }
    /* IOSTATE.DG the parser could not make rows of is still worth showing:
     * the two-column FLG layout and other pendant variants turn up on real
     * controllers, and the raw listing answers the question anyway. */
    if (isIoSeg(seg) && robotLib() && !r0.ioState && r0.rawIO && r0.rawIO.length) {
      pane.appendChild(h('p', { class: 'muted', text: 'IOSTATE.DG did not parse into rows on this controller — here is the listing as the robot wrote it.' }));
      var pre = h('div', { class: 'codebox io-raw' });
      pane.appendChild(pre);
      var drawRaw = function () {
        var q = fIn.value.trim().toLowerCase();
        pre.innerHTML = '';
        var shown = 0;
        r0.rawIO.forEach(function (l) {
          if (q && l.toLowerCase().indexOf(q) === -1) return;
          if (++shown > 400) return;
          pre.appendChild(h('div', { class: 'cline' }, [h('span', { class: 'src', text: l })]));
        });
        if (!shown) pre.appendChild(h('div', { class: 'cline' }, [h('span', { class: 'src muted', text: 'no matching lines' })]));
      };
      fIn.addEventListener('input', drawRaw);
      drawRaw();
      return;
    }
    if (seg === 'pr' && !state.dataHideView && state.posSel && state.posSel.kind === 'PR') {
      var psv = selectionView(state.posSel, function () { state.posSel = null; render(); });
      if (psv) pane.appendChild(h('div', { class: 'data-view-stick' }, [psv]));   // stays at the top while the table scrolls
    }
    var wrap = h('div');
    pane.appendChild(wrap);

    function draw() {
      state.dataFilter[seg] = fIn.value;
      var q = fIn.value.trim().toLowerCase();
      wrap.innerHTML = '';
      var hits = d.rows.filter(function (r) {
        /* "Show empty PRs" ADDS rows; "Used in programs only" takes them
         * away. Applied in that order the second undid the first, because an
         * untaught PR is unused almost by definition — so the box you tick
         * to find a free PR to claim showed you nothing, and there was no
         * way to tell from the screen why. An empty PR you have asked to see
         * is therefore exempt from the used filter: with both ticked the
         * table reads "what my programs touch, plus what is free to take",
         * which is the question you are actually asking when claiming one. */
        if (state.dataUsedOnly && !r.refs.length && !r.empty) return false;
        return !q || r.hay.indexOf(q) !== -1;
      });
      var compact = !!state.dataHideUsage;
      var tbl = h('table', { class: 'xref-table data-table seg-' + seg + (compact ? ' compact' : '') });
      tbl.appendChild(h('tr', {}, [
        h('th', { text: seg === 'io' ? 'Point' : seg === 'f' ? 'Flag' : seg === 'g' ? 'Group' : seg === 'r' ? 'Register' : seg === 'pr' ? 'PR' : 'SR' }),
        h('th', { class: 'val', text: seg === 'io' || seg === 'f' ? 'State' : d.live ? 'Live value' : 'Value' }),
        seg === 'pr' ? h('th', { text: 'Type' }) : null,
        h('th', { text: 'Name' }),
        seg === 'pr' && state.prReport ? h('th', { text: 'Reach' }) : null,
        compact ? null : h('th', { text: 'Used at' })
      ]));
      hits.slice(0, DATA_CAP).forEach(function (r) {
        var used = h('td');
        /* Every place, in full. The column runs to the edge of the pane and
         * the chips wrap, so the row costs a line or two of height and
         * answers "where is this used" without a click. Only a register
         * touched from more places than anyone reads at once keeps the
         * expander, so one R[1] cannot push the rest of the table off
         * screen. */
        var open = !!state.dataOpen[r.key];
        var long = r.refs.length > DATA_REFS;
        var shown = (long && !open) ? r.refs.slice(0, DATA_REFS) : r.refs;
        shown.forEach(function (ref) { used.appendChild(chip(ref, ref.write ? 'write' : 'read')); });
        if (long) {
          used.appendChild(h('button', {
            class: 'chip more', text: open ? 'less' : '+' + (r.refs.length - DATA_REFS),
            title: open ? 'Show the first ' + DATA_REFS + ' only' : 'Show all ' + r.refs.length + ' places',
            onclick: function () {
              if (open) delete state.dataOpen[r.key]; else state.dataOpen[r.key] = true;
              draw();
            }
          }));
        }
        if (!r.refs.length) used.appendChild(h('span', { class: 'muted', text: '—' }));
        tbl.appendChild(h('tr', {}, [
          h('td', { class: 'n' }, [h('button', {
            class: 'xref-link mono', text: r.label || r.key,
            title: 'Cross-reference ' + r.key,
            onclick: function () { crossRefToken(r.key); }
          })]),
          seg === 'r' && d.live ? regValueCell(r.row)
            : h('td', { class: 'n val' }, [valueSpan(r)]),
          seg === 'pr' ? h('td', { class: 'n', text: r.note }) : null,
          d.live ? commentCell(r.type, r.index, r.comment, r.apply) : h('td', { class: 'cmt-cell', text: r.comment || '' }),
          seg === 'pr' && state.prReport ? prReachCell(r, draw) : null,
          compact ? null : used
        ]));
      });
      var tw = h('div', { class: 'table-wrap' });
      tw.appendChild(tbl);
      wrap.appendChild(tw);
      if (!hits.length) wrap.appendChild(h('p', { class: 'muted', text: dataEmptyText(seg, d) }));
      else if (hits.length > DATA_CAP) {
        wrap.appendChild(h('p', { class: 'muted', text: 'Showing first ' + DATA_CAP + ' of ' + hits.length + ' — use the filter to narrow.' }));
      }
      var foot = [];
      if (!d.live || !canRename(seg === 'io' ? 'DO' : seg === 'g' ? 'GO' : seg.toUpperCase())) {
        foot.push(state.server && r0.ip && !r0.error && !robotLib()
          ? 'The connected robot is ' + r0.ip + ': its values show, and can be edited, in its own library only.'
          : state.server && robotLib() ? 'These can be edited once ' + d.file + ' has been read from the robot.'
          : 'Connect to the robot (Robot tab) to rename, or to set an R[n] value.');
      } else {
        foot.push('Type in Name to rename on the controller — it is written when you leave the field, then read back to prove it landed.');
        if (seg === 'r') foot.push('Click a value to set R[n] on the controller; it asks first.');
      }
      foot.push('Renames do not change a program: the controller keeps the name in its own table and regenerates it into every listing.');
      wrap.appendChild(h('p', { class: 'muted', text: foot.join(' ') }));
    }
    fIn.addEventListener('input', draw);
    draw();
  }

  /* A PR's reach verdict, one line per UF/UT its moves use, with the way to
   * try another pair. Values are the ones saved in POSREG.VA. */
  function prReachCell(r, redraw) {
    var td = h('td', { class: 'reach' });
    var rep = r.row.group === 1 ? state.prReport[r.index] : null;
    if (!rep) return td;
    if (rep.kind === 'offset') {
      td.appendChild(h('span', { class: 'muted', text: 'offset', title: 'Only used as an offset (Offset,PR[n] / OFFSET CONDITION / a frame): a delta, not a place, so there is nothing to reach.' }));
      return td;
    }
    rep.rows.forEach(function (row, ri) {
      var d = SK.describePrRow(row, rep);
      var line = h('div', { class: 'reach-row', title: d.title });
      var on = state.posSel && state.posSel.kind === 'PR' && state.posSel.n === rep.n && Math.min(state.posSel.row || 0, rep.rows.length - 1) === ri;
      line.appendChild(h('button', { class: 'btn subtle view-btn' + (on ? ' on' : ''), text: '◎', title: 'Show this PR' + (d.pair ? ' in ' + d.pair : '') + ' in the wireframe',
        onclick: function () { state.posSel = { kind: 'PR', n: rep.n, row: ri }; render(); } }));
      if (d.pair) line.appendChild(h('span', { class: 'muted', text: d.pair + ' ' }));
      line.appendChild(h('span', { class: d.cls ? 'badge ' + d.cls : 'muted', text: d.text || '—' }));
      td.appendChild(line);
    });
    if (rep.rep === 'cartesian') {
      var pick = (state.sim && state.sim.prFrames && state.sim.prFrames[r.index]) || null;
      var fr = (state.sim && state.sim.frames) || {};
      var count = function (t, dflt) { var m = Math.max.apply(null, Object.keys(t || {}).map(Number).concat([dflt])); return m; };
      var open = !!state.prPickOpen[r.index] || !!pick;
      if (!open) {
        td.appendChild(h('button', { class: 'btn subtle', text: 'UF/UT', title: 'Judge this PR in a UFRAME/UTOOL pair of your choosing instead of the ones its moves select',
          onclick: function () { state.prPickOpen[r.index] = true; redraw(); } }));
        return td;
      }
      var draft = { uf: pick ? pick.uf : null, ut: pick ? pick.ut : null };
      var mk = function (label, max, key) {
        var sel = h('select', { 'aria-label': label, title: label });
        sel.appendChild(h('option', { value: '', text: label + ' auto' }));
        for (var i = 0; i <= max; i++) sel.appendChild(h('option', { value: String(i), text: label + ' ' + i }));
        sel.value = draft[key] === null ? '' : String(draft[key]);
        sel.addEventListener('change', function () {
          draft[key] = sel.value === '' ? null : +sel.value;
          if (draft.uf === null && draft.ut === null) setPrFrame(r.index, null, null);
          else if (draft.uf !== null && draft.ut !== null) setPrFrame(r.index, draft.uf, draft.ut);
        });
        return sel;
      };
      td.appendChild(h('div', { class: 'reach-pick' }, [
        mk('UF', Math.max(count(fr.uframe, 9), 9), 'uf'), mk('UT', Math.max(count(fr.utool, 10), 10), 'ut'),
        h('span', { class: 'muted', text: 'pick both; auto = the moves\u2019 own' })
      ]));
    }
    return td;
  }

  function dataEmptyText(seg, d) {
    if (state.dataUsedOnly) return 'Nothing in this table is used by the loaded programs — untick "Used in programs only" to see all of it.';
    if (d.loading) return 'Reading ' + d.file + ' from the robot…';
    if (d.rows.length) return 'Nothing matches the filter.';
    if (!state.server) return 'Register and I/O values come from a robot (needs the bridge) or from a backup folder with ' + d.file + ' in it.';
    if (!robotLib()) return dsEmptyText(seg === 'r' || seg === 'pr' ? seg : 'io').replace('IOSTATE.DG', d.file);
    if (seg === 'sr') return 'This controller reports no string registers — without the string-register option there is no STRREG.VA.';
    if (seg === 'g' && state.robot.ioState) return 'This robot lists no group inputs or outputs in ' + d.file + '.';
    return 'The robot returned no rows from ' + d.file + '.';
  }

  function renderRobot(pane) {
    pane.appendChild(h('div', { class: 'code-toolbar' }, [
      h('span', { class: 'title', text: 'Robot connection' }),
      state.robot.loadedAt ? h('span', { class: 'muted', text: 'last read ' + state.robot.loadedAt.toLocaleTimeString() }) : null
    ]));

    var backup = state.dirExtern;
    if (backup && backup.lib === state.library && backup.info) {
      renderRobotInfo(pane, backup.info, backup.source, 'backup-' + state.library);
    }

    if (!state.server) {
      var box = h('div', { class: 'summary' });
      box.appendChild(h('h3', { text: 'Live robot access needs the bridge server' }));
      box.appendChild(bridgeStartControl());
      box.appendChild(h('p', { text: 'Browsers cannot talk to a FANUC controller directly (the controller speaks plain HTTP/FTP with no browser-permitted cross-origin headers). The bridge is a small zero-dependency server included in this repo that proxies to the robot and serves this same app.' }));
      var ol = h('ol');
      [['On any PC on the robot network:  node server.js', 'then open http://localhost:8642 on that PC.'],
       ['From your phone or another PC on the same network:', 'open http://<that-pc-ip>:8642 — full app, live robot access.'],
       ['On the robot, enable the controller web server:', 'MENU → SETUP → Host Comm → HTTP (proxy/no-protection for the MD device). The bridge then reads programs and variables from http://<robot-ip>/MD/.']].forEach(function (s) {
        var li = h('li');
        li.appendChild(h('div', { class: 'mono', text: s[0] }));
        li.appendChild(h('div', { class: 'muted', text: s[1] }));
        ol.appendChild(li);
      });
      box.appendChild(ol);
      box.appendChild(h('p', { class: 'muted', text: 'The bridge mostly READS from robots — programs, register values, I/O. It writes only where you ask it to, and reads back every write to check it: sending a .LS back, renaming a register or I/O point, and setting an R[n] value. Nothing it does starts a program or commands motion — but a running program acts on a new R[n] value at its next line, so that write always asks first.' }));
      pane.appendChild(box);
      return;
    }

    // connection form
    var form = h('div', { class: 'search-bar' });
    var ipIn = h('input', { type: 'text', placeholder: 'Robot IP, e.g. 192.168.0.10' });
    ipIn.value = state.robot.ip || '';
    var userIn = h('input', { type: 'text', placeholder: 'FTP user (blank = anonymous)', style: 'max-width:200px' });
    userIn.value = state.robot.ftpUser || '';
    userIn.addEventListener('change', function () { state.robot.ftpUser = userIn.value.trim(); });
    var passIn = h('input', { type: 'password', placeholder: 'FTP password', style: 'max-width:160px' });
    passIn.value = state.robot.ftpPass || '';
    passIn.addEventListener('change', function () { state.robot.ftpPass = passIn.value; });
    form.appendChild(ipIn);
    form.appendChild(userIn);
    form.appendChild(passIn);
    form.appendChild(h('button', { class: 'btn primary', text: state.robot.ip ? 'Reconnect' : 'Connect', onclick: function () { state.robot.ftpUser = userIn.value.trim(); state.robot.ftpPass = passIn.value; if (ipIn.value.trim()) connectRobot(ipIn.value.trim()); } }));
    pane.appendChild(form);
    pane.appendChild(scanPanel());
    /* Above the connection-dependent sections on purpose: connecting and
     * backing up the robots a scan found are whole jobs on their own, and
     * neither must sit behind "connect to one of them first". */
    pane.appendChild(savedRobotsPanel(ipIn, userIn));

    var banner = uploadBanner();
    if (banner) pane.appendChild(banner);

    alarmSection(pane);

    if (state.robot.error) {
      pane.appendChild(h('p', {}, [h('span', { class: 'badge warn', text: 'connection failed' })]));
      pane.appendChild(h('p', { class: 'muted', text: state.robot.error + ' — check the IP, that the PC running the bridge is on the robot network, and that HTTP is enabled on the controller (Host Comm).' }));
      return;
    }
    if (!state.robot.ip) {
      pane.appendChild(h('p', { class: 'muted', text: 'Enter the controller IP. The bridge reads the program list, register values (NUMREG.VA) and I/O configuration from the robot. Once connected, registers and I/O points can be renamed in place, and R[n] values set (asks first).' }));
      return;
    }

    renderRobotInfo(pane, state.robot.info, state.robot.ip, 'robot-' + state.robot.ip, loadRobotInfo);

    // program files — log exports carry a .LS extension too, and offering
    // them here only ever produced a chip that could not be imported
    var allLs = state.robot.files.filter(function (f) { return /\.LS$/i.test(f); });
    var lsFiles = allLs.filter(function (f) { return !isKnownNonProgram(f); });
    var logFiles = allLs.filter(isKnownNonProgram);
    var secProgs = secHead('Programs on ' + state.robot.ip + ' (' + lsFiles.length + ')', 'robot-programs', false);
    pane.appendChild(secProgs.el);
    if (!secProgs.open) { /* collapsed */ } else if (lsFiles.length) {
      var imp = state.robotImport;
      var actions = h('p', {});
      if (imp) {
        var pct = imp.total ? Math.round((imp.done / imp.total) * 100) : 0;
        var bar = h('div', { class: 'import-bar' }, [
          h('span', { style: 'width:' + pct + '%' })
        ]);
        actions.appendChild(bar);
        var line = h('div', { class: 'import-line' }, [
          h('span', { text: 'Importing ' + imp.done + ' of ' + imp.total + '… ' }),
          h('span', { class: 'muted', text: '(' + imp.added + ' in' +
            (imp.skipped ? ', ' + imp.skipped + ' skipped' : '') +
            (imp.failed ? ', ' + imp.failed + ' failed' : '') + ')' }),
          h('span', { text: ' ' }),
          h('button', {
            class: 'btn subtle', text: 'Stop',
            title: 'Stop after the files already in flight',
            onclick: function () { if (state.robotImport) state.robotImport.cancel = true; render(); }
          })
        ]);
        actions.appendChild(line);
      } else {
        actions.appendChild(h('button', {
          class: 'btn', text: 'Import all ' + lsFiles.length + ' programs',
          title: 'Read every listed program off the controller, ' + IMPORT_CONCURRENCY + ' at a time',
          onclick: function () {
            if (!confirmCrossSource(lsFiles)) return;
            importAllFromRobot(lsFiles);
          }
        }));
        var rcBtn = robotCheckControls();
        if (rcBtn) { actions.appendChild(document.createTextNode(' ')); actions.appendChild(rcBtn); }
      }
      pane.appendChild(actions);
      var rcPanel = robotCheckPanel();
      if (rcPanel) pane.appendChild(rcPanel);
      var fl = h('div', { class: 'robot-files' });
      lsFiles.forEach(function (f) {
        var name = f.replace(/\.LS$/i, '');
        var busy = imp && imp.inFlight[f.toUpperCase()];
        var here = !!state.programs[name];
        var dif = here && robotDiffers(name);
        /* Three states, so a bulk import reads as motion rather than a wall
         * of red that turns green all at once when it finishes. */
        fl.appendChild(h('span', {
          class: 'chip ' + (busy ? 'loading' : dif ? 'write' : here ? 'read' : 'write'),
          text: f + (busy ? ' …' : dif ? ' ≠' : here ? ' ✓' : ''),
          title: busy ? 'reading from the controller…'
            : dif ? 'the robot copy DIFFERS from the library (+' + dif.adds + '/−' + dif.dels + ' lines) — click to replace the library copy with the robot’s'
            : here ? 'in library — click to re-import' : 'click to import',
          onclick: function () {
            if (!confirmCrossSource([f])) return;
            importFromRobot(f).then(function (n) { if (n) { state.selected = n; render(); } });
          }
        }));
      });
      pane.appendChild(fl);
      if (logFiles.length) {
        pane.appendChild(h('p', {
          class: 'muted',
          text: 'Not listed (controller logs and diagnostics, not programs): ' + logFiles.join(', ') +
            '. The error history below reads ERRALL.LS directly.'
        }));
      }
    } else if (state.robot.loadedAt) {
      pane.appendChild(h('p', { class: 'muted', text: 'No .LS files listed. Some controllers need ASCII upload support for .LS on MD:. The file list found: ' + (state.robot.files.join(', ') || 'nothing') }));
    } else {
      pane.appendChild(h('p', { class: 'muted', text: 'Reading…' }));
    }

    /* The per-connection Backups section used to live here; backing up —
     * quick from the robot's row, full from the sweep button — is the saved
     * list's job now, connected or not. */

    /* ---- program / task state ----
     * Why an edit gets refused. Read on demand: PRGSTATE.DG is a big file and
     * it is only interesting when the controller is saying no. */
    var ps = state.robot.prgState;
    var psOk = ps && !ps.error ? ps : null;
    var lockedNames = psOk ? Object.keys(psOk.locked) : [];
    var secPs = secHead('Program state (PRGSTATE.DG)' +
      (psOk ? ' — ' + (lockedNames.length
        ? lockedNames.length + ' program' + (lockedNames.length > 1 ? 's' : '') + ' in use'
        : 'nothing in use') : ''),
      'robot-prgstate', false);
    pane.appendChild(secPs.el);
    if (secPs.open) {
      pane.appendChild(h('p', { class: 'muted', text: 'A controller refuses to overwrite a program that has a live task — and a PAUSED task is still live, only ABORT releases it. Every program on a live task’s routine stack is held, not just the one the cursor is in, which is why an edit can be refused for a program that looks idle.' }));
      pane.appendChild(h('p', {}, [
        h('button', {
          class: 'btn subtle',
          text: (ps !== undefined && ps !== null) ? 'Refresh from robot' : 'Read from robot',
          onclick: loadRobotPrgState
        })
      ]));
      if (ps === null) {
        pane.appendChild(h('p', { class: 'muted', text: 'Reading…' }));
      } else if (ps && ps.error) {
        pane.appendChild(h('p', { class: 'muted', text: 'Could not read PRGSTATE.DG: ' + ps.error }));
      } else if (psOk) {
        if (lockedNames.length) {
          pane.appendChild(h('h3', { text: 'Held by a live task — an edit will be refused' }));
          var lw = h('div', { class: 'robot-files' });
          lockedNames.sort().forEach(function (n) {
            var lt = psOk.locked[n];
            lw.appendChild(h('span', {
              class: 'chip write',
              text: n,
              title: lt
                ? 'task ' + lt.name + ' is ' + lt.state + (lt.line ? ' at line ' + lt.line + ' of ' + lt.routine : '')
                : 'a task is attached to this program'
            }));
          });
          pane.appendChild(lw);
        } else {
          pane.appendChild(h('p', { class: 'muted', text: 'No program is held by a live task right now — edits should be accepted.' }));
        }

        pane.appendChild(h('h3', { text: 'Tasks' }));
        var tskWrap = h('div', { class: 'table-wrap' });
        var tskTbl = h('table', { class: 'attr-table' });
        var tskHead = h('tr');
        ['#', 'Task', 'State', 'At', 'Routine stack'].forEach(function (c) {
          tskHead.appendChild(h('th', { text: c }));
        });
        tskTbl.appendChild(tskHead);
        psOk.tasks.forEach(function (t) {
          var live = t.state === 'RUNNING' || t.state === 'PAUSED' || t.state === 'HELD';
          var row = h('tr');
          row.appendChild(h('td', { text: String(t.n) }));
          row.appendChild(h('td', { class: 'mono', text: t.name }));
          row.appendChild(h('td', {}, [h('span', { class: 'badge ' + (live ? 'warn' : 'ok'), text: t.state })]));
          row.appendChild(h('td', { class: 'mono', text: t.program ? t.program + ':' + t.line : '' }));
          row.appendChild(h('td', {
            class: 'mono',
            text: t.stack.map(function (f) { return f.program + ':' + f.line; }).join('  <  ')
          }));
          tskTbl.appendChild(row);
        });
        tskWrap.appendChild(tskTbl);
        pane.appendChild(tskWrap);

        if (psOk.programs.length) {
          pane.appendChild(h('h3', { text: 'Programs on the controller (' + psOk.programs.length + ')' }));
          var pBar = h('div', { class: 'search-bar' });
          var pIn = h('input', { type: 'search', placeholder: 'Filter… e.g. _pk, protected, in use' });
          pBar.appendChild(pIn);
          pane.appendChild(pBar);
          var pWrap = h('div', { class: 'table-wrap' });
          pane.appendChild(pWrap);
          var drawPrgs = function () {
            var q = pIn.value.trim().toLowerCase();
            pWrap.innerHTML = '';
            var tbl = h('table', { class: 'attr-table' });
            var hr = h('tr');
            ['Program', 'Type', 'Task', 'Protection', 'Lines', 'Comment', 'Last modified'].forEach(function (c) {
              hr.appendChild(h('th', { text: c }));
            });
            tbl.appendChild(hr);
            var shown = 0;
            psOk.programs.forEach(function (pr) {
              var held = pr.task && pr.task.toLowerCase() !== 'no';
              var prot = /on/i.test(pr.protection || '');
              var hay = (pr.name + ' ' + (pr.comment || '') + ' ' + (pr.type || '') +
                (held ? ' in use' : ' free') + (prot ? ' protected' : '')).toLowerCase();
              if (q && hay.indexOf(q) === -1) return;
              if (++shown > 400) return;
              var r = h('tr');
              r.appendChild(h('td', { class: 'mono', text: pr.name }));
              r.appendChild(h('td', { text: pr.type || '' }));
              r.appendChild(h('td', {}, [held
                ? h('span', { class: 'badge warn', text: 'in use' })
                : h('span', { class: 'muted', text: 'free' })]));
              r.appendChild(h('td', { text: pr.protection || '' }));
              r.appendChild(h('td', { class: 'n', text: pr.lines === undefined ? '' : String(pr.lines) }));
              r.appendChild(h('td', { text: pr.comment || '' }));
              r.appendChild(h('td', { text: pr.modified || '' }));
              tbl.appendChild(r);
            });
            pWrap.appendChild(tbl);
            if (!shown) pWrap.appendChild(h('p', { class: 'muted', text: 'No programs match.' }));
          };
          pIn.addEventListener('input', drawPrgs);
          drawPrgs();
        }
      }
    }

    /* ---- live pendant (iPendant mirror) ----
     * The controller serves its own pendant UI, which is the only way to
     * reach the screens it never exports as a file. Execution History is the
     * one that matters: its trace buffer lives in controller memory and
     * appears in no backup, no MD: file and no system variable.
     *
     * These open a real window rather than an inline frame. Framing was tried
     * and does not work: the page loads but sticks on "Logging in to
     * controller" forever, because its login handshake needs a top-level
     * context. The controller's own home page opens them with window.open
     * too, at these same sizes.
     *
     * Opening one registers an interactive login on the controller (TPIF-137
     * names the PC that connected), so the window has a Logout button and it
     * is worth using. */
    var PENDANT_VIEWS = [
      ['/frh/jcgtp/cgtp.stm', 1024, 800, 'iPendant',
        'The full pendant UI — Execution History and every other menu. This drives the real controller.'],
      ['/frh/jcgtp/echo.stm', 692, 620, 'Display only',
        'Mirrors whatever the physical pendant is showing. You cannot navigate it from here.'],
      ['/frh/jcgtp/sop.stm', 1024, 800, 'Soft operator panel',
        'The operator panel: cycle start, hold, alarm reset.']
    ];
    var secPen = secHead('Live pendant (iPendant)', 'robot-pendant', false);
    pane.appendChild(secPen.el);
    if (secPen.open) {
      pane.appendChild(h('p', { class: 'muted', text: 'The controller serves its own pendant UI, so screens it never writes to a file are still reachable — Execution History among them. Each opens in its own window, because the pendant’s login does not complete inside an embedded frame.' }));
      var penRow = h('p', {});
      PENDANT_VIEWS.forEach(function (v) {
        var url = 'http://' + state.robot.ip.split(':')[0] + v[0];
        penRow.appendChild(h('button', {
          class: 'btn', text: v[3], title: v[4] + '  ·  ' + url,
          onclick: function () {
            window.open(url, 'fanuc-pendant-' + v[3].replace(/[^a-z]/gi, ''),
              'width=' + v[1] + ',height=' + v[2] + ',resizable=yes,scrollbars=yes');
          }
        }));
        penRow.appendChild(document.createTextNode(' '));
      });
      pane.appendChild(penRow);
      pane.appendChild(h('p', { class: 'muted', text: 'Two things worth knowing: the window talks straight to ' + state.robot.ip + ', so this device has to be able to reach the robot itself — fine on the plant network, but a phone reaching only the bridge from off-site will not load it. And opening one registers an interactive login on the controller, so use the pendant’s own Logout button when you are done rather than just closing the window.' }));
    }

    // error history
    var errs = state.robot.errors;
    var errsOk = errs && !errs.error ? errs : null;
    var actCount = errsOk ? errsOk.filter(function (e2) { return e2.active; }).length : 0;
    var secErr = secHead('Error history (ERRALL.LS)' + (errsOk ? ' — ' + errsOk.length + (actCount ? ' · ' + actCount + ' active' : '') : ''), 'robot-errors', false);
    pane.appendChild(secErr.el);
    if (secErr.open) {
      pane.appendChild(h('p', {}, [
        h('button', { class: 'btn subtle', text: errs !== undefined && errs !== null ? 'Refresh from robot' : 'Read from robot', onclick: loadRobotErrors })
      ]));
      if (errs === null) pane.appendChild(h('p', { class: 'muted', text: 'Reading…' }));
      else if (errs && errs.error) pane.appendChild(h('p', { class: 'muted', text: 'Could not read ERRALL.LS: ' + errs.error }));
      else if (errsOk) {
        var eBar = h('div', { class: 'search-bar' });
        var eIn = h('input', { type: 'search', placeholder: 'Filter errors… e.g. ASBN, SRVO-003, collision' });
        eBar.appendChild(eIn);
        pane.appendChild(eBar);
        var eWrap = h('div', { class: 'table-wrap' });
        pane.appendChild(eWrap);
        var eOpen = {};                        // seq -> expanded, survives filtering
        var drawErrs = function () {
          var q = eIn.value.trim().toLowerCase();
          eWrap.innerHTML = '';
          var tbl = h('table', { class: 'xref-table' });
          tbl.appendChild(h('tr', {}, [h('th', { text: 'Time' }), h('th', { text: 'Code' }), h('th', { text: 'Message' }), h('th', { text: 'Severity' })]));
          var shown = 0;
          errsOk.forEach(function (e2) {
            var hay = (e2.time + ' ' + (e2.code || '') + ' ' + e2.text + ' ' + e2.severity).toLowerCase();
            if (q && hay.indexOf(q) === -1) return;
            if (++shown > 300) return;
            var codeCell;
            if (alarmKnown(e2.code)) {
              codeCell = h('td', { class: 'n' }, [
                h('button', {
                  class: 'alarm-code' + (eOpen[e2.seq] ? ' open' : ''),
                  text: e2.code,
                  title: 'Cause and remedy for ' + e2.code,
                  onclick: function () { eOpen[e2.seq] = !eOpen[e2.seq]; drawErrs(); }
                })
              ]);
            } else {
              codeCell = h('td', { class: 'n', text: e2.code || '—' });
            }
            tbl.appendChild(h('tr', {}, [
              h('td', { class: 'n', text: e2.time }),
              codeCell,
              h('td', { text: e2.text }),
              h('td', {}, [
                e2.severity ? h('span', { class: 'badge ' + (/SERVO|ABORT|STOP/.test(e2.severity) ? 'warn' : 'mid'), text: e2.severity }) : null,
                e2.active ? h('span', { class: 'badge warn', text: 'ACTIVE' }) : null
              ])
            ]));
            if (eOpen[e2.seq]) {
              var cell = h('td', { colspan: '4' });
              tbl.appendChild(h('tr', { class: 'alarm-row' }, [cell]));
              alarmFill(cell, alarmDict().parse(e2.code).code);
            }
          });
          eWrap.appendChild(tbl);
          if (!shown) eWrap.appendChild(h('p', { class: 'muted', text: 'No errors match.' }));
        };
        eIn.addEventListener('input', drawErrs);
        drawErrs();
        pane.appendChild(h('p', { class: 'muted', text: 'Newest first. Load errors (ASBN) reference physical FILE lines — failed uploads from this app translate those to program lines automatically in the red banner.' }));
      } else {
        pane.appendChild(h('p', { class: 'muted', text: 'Click “Read from robot” to pull the controller’s alarm history.' }));
      }
    }

    /* Registers, position registers, string registers and I/O used to be
     * four more collapsed sections down here. They are the Registers & I/O
     * tab now: the same tables, plus where each one is used, in the place
     * you go to rename something rather than at the bottom of the page you
     * connect from. */
    pane.appendChild(h('p', { class: 'muted' }, [
      document.createTextNode('Registers, PRs, string registers and I/O — values, usage and renaming — are on the '),
      h('button', { class: 'btn subtle', text: 'Registers & I/O', onclick: function () { state.tab = 'data'; render(); } }),
      document.createTextNode(' tab.')
    ]));
  }

  /* ================= wiring ================= */

  /* The DAC template standard is data (dac-standard.json beside index.html).
   * Served by the bridge it loads over fetch; from file:// Chrome refuses the
   * fetch and the DAC checks button explains instead. */
  function loadDacStandard() {
    if (!window.fetch) return;
    fetch('dac-standard.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (std) {
      state.dacStandard = std;
      state.dacStandardError = null;
      if (Object.keys(state.programs).length) { rebuildDerived(); render(); }
    }).catch(function (e) {
      state.dacStandardError = String(e && e.message || e);
      if (state.tab === 'checks') render();
    });
  }

  function init() {
    loadDacStandard();
    document.getElementById('file-input').addEventListener('change', function (ev) {
      importFiles(ev.target.files);
      ev.target.value = '';
    });
    document.getElementById('folder-input').addEventListener('change', function (ev) {
      importFiles(ev.target.files);
      ev.target.value = '';
    });
    /* Both baseline pickers land here: a multi-file selection, and a folder
     * selection (which arrives as every file under it, hence the .LS filter
     * and the folder name taken off the first relative path). */
    function loadBaselineFiles(fileList, labelFor) {
      var files = Array.prototype.slice.call(fileList).filter(function (f) { return /\.ls$/i.test(f.name); });
      if (!files.length) {
        toast('No .LS files there.');
        return;
      }
      var set = {}, pending = files.length;
      files.forEach(function (f) {
        var reader = new FileReader();
        reader.onload = function () {
          var src = String(reader.result);
          set[P.parseLS(src, f.name).name] = src;
          if (--pending === 0) setBaseline(labelFor(files), set);
        };
        reader.readAsText(f);
      });
    }

    document.getElementById('compare-input').addEventListener('change', function (ev) {
      // snapshot before clearing: input.value = '' empties the live FileList
      var fl = Array.prototype.slice.call(ev.target.files);
      ev.target.value = '';
      loadBaselineFiles(fl, function (files) { return 'backup files (' + files.length + ')'; });
    });

    document.getElementById('compare-dir-input').addEventListener('change', function (ev) {
      var fl = Array.prototype.slice.call(ev.target.files);
      ev.target.value = '';
      loadBaselineFiles(fl, function (files) {
        var rel = files[0].webkitRelativePath || '';
        var folder = rel.split('/')[0] || 'selected folder';
        return 'backup folder ' + folder + ' (' + files.length + ' .LS)';
      });
    });

    window.addEventListener('popstate', onPopState);

    // Ctrl held: CALL targets in the viewer show they open on click
    function ctrlHeld(on) { document.body.classList.toggle('ctrl-held', on); }
    window.addEventListener('keydown', function (e) { if (e.key === 'Control' || e.key === 'Meta') ctrlHeld(true); });
    window.addEventListener('keyup', function (e) { if (e.key === 'Control' || e.key === 'Meta') ctrlHeld(false); });
    window.addEventListener('blur', function () { ctrlHeld(false); });

    // Ctrl+E: cross-reference the selection (Studio 5000 habit)
    window.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'e' || e.key === 'E')) {
        e.preventDefault();
        crossRefToken(selectedText());
      }
      // Ctrl+. : show/hide the registers and I/O sidebar
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === '.' && state.tab === 'code') {
        e.preventDefault();
        toggleDataSide();
        return;
      }
      /* Ctrl+Shift+S starts the edit, Ctrl+Shift+F finishes it: the two ends
       * of the same job, on the Code tab. Both CLICK the toolbar button
       * rather than calling anything themselves, so a shortcut can never be
       * a second route to the robot — Save & Upload keeps its snapshot,
       * baseline, STOR, verify and auto-restore whichever way it is pressed. */
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey &&
          (e.key === 's' || e.key === 'S' || e.key === 'f' || e.key === 'F') && state.tab === 'code') {
        var btn = paneButton(/^[sS]$/.test(e.key) ? 'Edit' : 'Save & Upload');
        // preventDefault either way: Ctrl+Shift+S is the browser's "save page
        // as" on some builds, and that dialog over a half-typed program is
        // worse than the shortcut quietly doing nothing
        e.preventDefault();
        if (btn) btn.click();
        return;
      }
      if (cfgKey(e)) { e.preventDefault(); return; }
      if (e.key === 'Escape' && navOpen()) {
        setNav(false);
        var nb = document.getElementById('btn-nav');
        if (nb) nb.focus();
      }
    });


    document.getElementById('btn-nav').addEventListener('click', toggleNav);
    document.getElementById('nav-scrim').addEventListener('click', function () { setNav(false); });
    document.getElementById('btn-import').addEventListener('click', function () {
      document.getElementById('file-input').click();
    });
    document.getElementById('btn-folder').addEventListener('click', function () {
      document.getElementById('folder-input').click();
    });
    document.getElementById('btn-phone').addEventListener('click', openPhoneDialog);
    document.getElementById('btn-simbot').addEventListener('click', simbotLaunch);
    document.getElementById('lib-filter').addEventListener('input', renderSidebar);
    document.getElementById('lib-showall').addEventListener('change', function () {
      state.showAllProgs = this.checked;
      savePrefs();
      render();   // the Checks tab and the problem count follow this switch too
    });
    document.getElementById('btn-new').addEventListener('click', function () {
      setNav(false);
      newProgram();
    });
    document.getElementById('btn-clear').addEventListener('click', function () {
      if (!Object.keys(state.programs).length) return;
      if (!confirm('Remove all programs from the ' + libLabel(state.library) + ' library? Other robots’ libraries and your original files are untouched.')) return;
      state.programs = {};
      state.selected = null;
      rebuildDerived();
      persist();
      render();
    });
    document.getElementById('btn-lib-folder').addEventListener('click', openLibraryFolder);
    document.getElementById('lib-ws').addEventListener('change', function () {
      var v = this.value;
      if (!v || v === state.library) return;
      if (!setLibrary(v)) { this.value = state.library; return; }
      render();
    });
    document.getElementById('btn-lib-rename').addEventListener('click', function () {
      var id = state.library;
      if (!isBackupLib(id)) return;
      var name = prompt('Name for this backup library — the cell or robot it came from:', backupLibName(id));
      if (name === null || !name.trim()) return;
      if (renameBackupLib(id, name) !== id) render();
    });
    document.getElementById('btn-lib-forget').addEventListener('click', function () {
      var id = state.library;
      if (!isBackupLib(id)) return;
      if (!confirm('Forget the ' + libLabel(id) + ' library? Its programs go with it — the backup folder on disk is untouched, so re-opening that folder brings them back.')) return;
      forgetBackupLib(id);
      render();
    });
    document.getElementById('robot-select').addEventListener('change', function () {
      var v = this.value;
      if (v === ROBOT_PICK_TAB) { state.tab = 'robot'; render(); return; }
      if (!v) return;
      var saved = state.knownRobots.filter(function (r) { return r.ip === v; })[0];
      /* connectRobot() carries ftpUser/ftpPass over from the current
       * state.robot, so seed them first. The username comes back with the
       * saved entry; the password never does, by design — a robot that
       * needs one has to be connected from the Robot tab. */
      state.robot.ftpUser = (saved && saved.ftpUser) || '';
      state.robot.ftpPass = '';
      connectRobot(v);
    });
    document.getElementById('btn-dir').addEventListener('click', function () {
      var d = document.getElementById('dir-path').value.trim();
      if (d) openDirectory(d);
    });
    document.getElementById('btn-dir-browse').addEventListener('click', function () {
      var pathIn = document.getElementById('dir-path');
      openFolderPicker({
        title: 'Open a folder of programs',
        hint: 'Every .LS in the folder loads into the library — a robot backup folder, typically.',
        start: pathIn.value.trim() || '',
        onPick: function (p) {
          if (!p) return;
          pathIn.value = p;
          openDirectory(p);
        }
      });
    });

    ['dragover', 'dragenter'].forEach(function (t) {
      window.addEventListener(t, function (e) { e.preventDefault(); document.body.classList.add('dragging'); });
    });
    ['dragleave', 'dragend'].forEach(function (t) {
      window.addEventListener(t, function (e) { if (e.target === document.body || t === 'dragend') document.body.classList.remove('dragging'); });
    });
    window.addEventListener('drop', function (e) {
      e.preventDefault();
      document.body.classList.remove('dragging');
      if (!e.dataTransfer) return;
      var progName = e.dataTransfer.getData('text/x-prog');
      var tabId = e.dataTransfer.getData('text/x-doc');
      /* A dragged TAB has only two places to go: back onto a strip, or over
       * to the other side. So dropping it on a strip puts it in that strip,
       * and dropping it anywhere else in the code area sends it across —
       * no hauling it past the middle of the screen. Off the code area
       * (library, header, data sidebar) it stays where it was. */
      if (tabId && docValid(tabId)) {
        var t = e.target && e.target.closest ? e.target : null;
        var strip = t && t.closest('.doc-tabs');
        var from = paneOf(tabId) || 'left';
        var to = strip ? ((strip.closest('.code-pane') || {}).dataset || {}).side || 'left'
          : (t && t.closest('.main-body') && !t.closest('.dataside')) ? (from === 'left' ? 'right' : 'left')
          : from;
        if (to !== from) dockDoc(tabId, to === 'right');
        return;
      }
      var docId = progName && state.programs[progName] ? 'P:' + progName : '';
      if (docId && docValid(docId)) {
        // a library program dropped on the code view: right half docks it
        // side-by-side, left half replaces the view
        var paneEl = document.getElementById('pane');
        var r = paneEl.getBoundingClientRect();
        dockDoc(docId, e.clientX > r.left + r.width / 2);
        return;
      }
      if (e.dataTransfer.files.length) importFiles(e.dataTransfer.files);
    });

    var buildTag = document.getElementById('build-tag');
    if (buildTag && window.FANUC_STUDIO_BUILD) buildTag.textContent = window.FANUC_STUDIO_BUILD;
    // the window / tab title carries it too, so it shows with the header scrolled or narrow
    if (window.FANUC_STUDIO_BUILD) document.title = 'FANUC TP Program Studio · ' + window.FANUC_STUDIO_BUILD;

    document.getElementById('btn-theme').addEventListener('click', function () {
      state.theme = THEME_ORDER[(THEME_ORDER.indexOf(state.theme) + 1) % THEME_ORDER.length];
      paintTheme();
      savePrefs();
    });

    paintCodeSize();
    restore();
    if (libs.mode !== 'idb') toast('Program storage did not open (' + (libs.fallback && libs.fallback.message) + '). Saved libraries may not show; reload to try again.', 12000);
    rebuildDerived();
    render();
    detectServer();
    liveSchedule();
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.tab === 'live' && state.liveEvery) liveRead();
    });

    // installable app: register the service worker when served by the bridge
    if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* optional */ });
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    loadPrefs();
    paintTheme();   // before the store opens, so a forced theme never flashes
    openLibs().then(init);
  });
})();

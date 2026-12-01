#!/usr/bin/env node
/* Builds js/sim/*.js — FanucStudio's copy of SimBot's pure-logic modules.
 *
 *   node tools/sync-simbot.js [SimBot folder] [--check]
 *
 * SimBot (default ../SimBot) is the upstream and stays its own app. Its src/
 * files are ES modules; this page loads plain scripts and must open from
 * file://, so each chosen file has its import/export lines dropped (the same
 * three replacements as flatten() in SimBot's tools/build.mjs) and is wrapped
 * in an IIFE that publishes its exports onto one global, FanucSim. Under Node
 * the same file requires the ones it imports from and sets module.exports, so
 * tests can require it like every other js/*.js.
 *
 * The output is committed, like js/tpshapes.js, and is NEVER edited by hand:
 * a fix to shared math is made in SimBot's src/ (run its tests there), then
 * this is run again. --check writes nothing and exits 1 when js/sim/ is not
 * what the SimBot folder would produce.
 *
 * A file ported in part names the top-level declarations it keeps. The file
 * is cut at its top-level declarations, the named ones are kept in source
 * order, and the run fails if a kept one is missing or if kept code mentions
 * a declaration that was dropped.
 *
 * Zero dependencies.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'js', 'sim');
const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const SIMBOT = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(ROOT, '..', 'SimBot'));
const GLOBAL = 'FanucSim';

/* In load order: a file only imports from the ones above it. */
const MODULES = [
  { src: 'kinematics.js' },
  /* js/vaparse.js already reads NUMREG.VA and POSREG.VA. */
  { src: 'controller.js', keep: ['NUM', 'parseFrameDg', 'parseCurpos', 'parseSymotn'] },
  /* js/parser.js stays the one parser of file structure and /POS; only the
   * statement classifier comes across. */
  { src: 'lsparse.js', out: 'steps.js',
    keep: ['MOTION', 'TARGET', 'TARGET_VIA_R', 'SPEED', 'TERM', 'stripTerminator', 'topLevelColon', 'parseOptions', 'parseStep'] },
  /* which UTOOL / UFRAME a program runs under, from its callers */
  { src: 'inherit.js' },
  { src: 'refpos.js' },
  { src: 'interp.js' },
  { src: 'blend.js' },
  { src: 'pace.js' },
  { src: 'motion.js' }
];

/* What the stripped robot library keeps of each model. `joints` is the link
 * tree linkPoses walks; `visuals` (mesh references), `source` (a path on the
 * PC that ran the import) and `ros` stay behind. */
const MODEL_FIELDS = ['name', 'solver', 'geom', 'world', 'limits', 'speeds', 'joints'];

function die(msg) { console.error('sync-simbot: ' + msg); process.exit(1); }

function read(rel) {
  const p = path.join(SIMBOT, rel);
  if (!fs.existsSync(p)) die('missing ' + p);
  return fs.readFileSync(p, 'utf8').replace(/\r\n?/g, '\n');
}

function git(a) {
  try {
    return execFileSync('git', ['-C', SIMBOT].concat(a), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) { return null; }
}

/* Which SimBot this is. No date: a re-sync that changes nothing must leave
 * the tree clean. */
function stamp() {
  const head = git(['rev-parse', '--short', 'HEAD']);
  if (!head) return 'unversioned';
  const dirty = git(['status', '--porcelain', '--', 'src', 'models/library.json']);
  return head + (dirty ? '+uncommitted' : '');
}

const DECL = /^(export\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/;

/* Imports, re-exports and exported names of one source file. */
function scan(src, file) {
  const imports = [];
  src.replace(/^import\s*\{([^}]*)\}\s*from\s*'\.\/([\w.-]+)'\s*;[ \t]*$/gm, (all, names, from) => {
    names.split(',').map((s) => s.trim()).filter(Boolean).forEach((n) => {
      if (/\sas\s/.test(n)) die(file + ': "import { ' + n + ' }" renames a binding; not supported');
      imports.push({ name: n, from });
    });
    return all;
  });
  const exported = [];
  src.split('\n').forEach((line) => {
    const m = DECL.exec(line);
    if (!m || !m[1]) return;
    /* A reassigned export is a live binding; a property copied onto the
     * global would go stale without a word. */
    if (/^export\s+let\b/.test(line)) die(file + ': "export let ' + m[2] + '" cannot be published as a property');
    exported.push(m[2]);
  });
  src.replace(/^export\s*\{([^}]*)\}\s*;[ \t]*$/gm, (all, names) => {
    names.split(',').map((s) => s.trim()).filter(Boolean).forEach((n) => {
      if (/\sas\s/.test(n)) die(file + ': "export { ' + n + ' }" renames a binding; not supported');
      if (exported.indexOf(n) === -1) exported.push(n);
    });
    return all;
  });
  return { imports, exported };
}

/* flatten() from SimBot's tools/build.mjs, to the letter. */
function flatten(src, file) {
  src = src.replace(/^import\b[^;]*;[ \t]*$/gm, '');
  src = src.replace(/^export\s*\{[^}]*\}\s*;[ \t]*$/gm, '');
  src = src.replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
  const leftover = src.match(/^\s*(?:import|export)\b.*$/m);
  if (leftover) die(file + ': could not flatten "' + leftover[0].trim() + '"');
  return src;
}

/* Cut a source file at its top-level declarations. Comment and blank lines
 * directly above a declaration go with it. */
function chunks(src) {
  const lines = src.split('\n');
  const starts = [];
  lines.forEach((line, i) => { const m = DECL.exec(line); if (m) starts.push({ i, name: m[2] }); });
  const out = [];
  let prevEnd = 0;
  starts.forEach((s, k) => {
    let from = s.i;
    while (from > prevEnd && /^\s*(\/\/.*)?$/.test(lines[from - 1])) from--;
    if (k === 0) from = 0;                      // the file's own header comment
    let to = k + 1 < starts.length ? starts[k + 1].i : lines.length;
    if (k + 1 < starts.length) while (to > s.i + 1 && /^\s*(\/\/.*)?$/.test(lines[to - 1])) to--;
    out.push({ name: s.name, text: lines.slice(from, to).join('\n') });
    prevEnd = to;
  });
  return out;
}

const noComments = (s) => s.replace(/\/\/.*$/gm, '');

function partial(src, keep, file) {
  const all = chunks(src);
  const names = all.map((c) => c.name);
  keep.forEach((k) => { if (names.indexOf(k) === -1) die(file + ': nothing named ' + k + ' at the top level'); });
  const kept = all.filter((c) => keep.indexOf(c.name) !== -1);
  const code = noComments(kept.map((c) => c.text).join('\n'));
  all.filter((c) => keep.indexOf(c.name) === -1).forEach((c) => {
    if (new RegExp('(^|[^\\w$.])' + c.name.replace(/\$/g, '\\$') + '(?![\\w$])').test(code)) {
      die(file + ': kept code uses ' + c.name + ', which is not in the keep list');
    }
  });
  return kept.map((c) => c.text).join('\n\n') + '\n';
}

function header(stampText, from, note) {
  return '/* GENERATED from SimBot ' + stampText + ' by tools/sync-simbot.js — edit in SimBot.\n' +
    ' * Source: ' + from + (note ? ' (' + note + ')' : '') + '.\n' +
    ' * Never edit this file: change SimBot\'s src/, run its tests, then re-run the tool. */\n';
}

function build() {
  const stampText = stamp();
  const files = {};
  const owner = {};            // exported name -> output file that defines it
  const outOf = {};            // src file -> output file
  MODULES.forEach((m) => { outOf[m.src] = m.out || m.src; });

  MODULES.forEach((m) => {
    const file = 'src/' + m.src;
    let src = read(file);
    if (m.keep) src = partial(src, m.keep, file);
    const { imports, exported } = scan(src, file);
    const body = flatten(src, file).replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\s+$/, '') + '\n';

    const needs = [];
    imports.forEach((im) => {
      const out = outOf[im.from];
      if (!out) die(file + ': imports ' + im.name + ' from ' + im.from + ', which is not ported');
      if (!(im.name in owner)) die(file + ': imports ' + im.name + ', which no file loaded before it exports');
      if (needs.indexOf(out) === -1) needs.push(out);
    });
    const unicode = Array.from(body).filter((c) => c.codePointAt(0) > 127);
    if (unicode.length) die(file + ': non-ASCII characters in the source (SimBot keeps its bundle ASCII)');

    /* A re-export (motion.js hands withinLimits on) is already published. */
    const pub = exported.filter((n) => !(n in owner));
    pub.forEach((n) => { owner[n] = outOf[m.src]; });

    let text = header(stampText, 'SimBot ' + file, m.keep ? 'in part: ' + m.keep.join(', ') : '');
    text += '(function (global) {\n\'use strict\';\n';
    text += 'var S = global.' + GLOBAL + ' || (global.' + GLOBAL + ' = {});\n';
    text += 'if (typeof module !== \'undefined\' && module.exports) {\n';
    needs.forEach((n) => { text += '  require(\'./' + n + '\');\n'; });
    text += '  module.exports = S;\n}\n';
    if (imports.length) text += 'const { ' + imports.map((i) => i.name).join(', ') + ' } = S;\n';
    text += '\n' + body + '\n';
    if (pub.length) text += 'Object.assign(S, { ' + pub.join(', ') + ' });\n';
    text += '})(typeof window !== \'undefined\' ? window : globalThis);\n';

    try { new Function(text); } catch (e) { die(outOf[m.src] + ' does not parse: ' + e.message); }   // eslint-disable-line no-new-func
    files[outOf[m.src]] = text;
  });

  /* The robot library, cut down. One model per line so a re-sync diffs. */
  const lib = JSON.parse(read('models/library.json'));
  const models = Object.keys(lib.models).map((key) => {
    const m = lib.models[key], o = {};
    MODEL_FIELDS.forEach((f) => { if (m[f] !== undefined) o[f] = m[f]; });
    return '    ' + JSON.stringify(key) + ': ' + JSON.stringify(o);
  });
  let text = header(stampText, 'SimBot models/library.json', 'geometry, limits, speeds and joint trees; no meshes');
  text += '/* Robot descriptions from ' + lib.source + ' at ' + lib.commit + '.\n' +
    ' * ' + lib.license.replace(/models\/LICENSE-ros-industrial/, 'js/sim/LICENSE-ros-industrial.txt') + '. */\n';
  text += '(function (global) {\n\'use strict\';\n';
  text += 'var S = global.' + GLOBAL + ' || (global.' + GLOBAL + ' = {});\n';
  text += 'if (typeof module !== \'undefined\' && module.exports) module.exports = S;\n';
  text += 'S.ROBOT_LIBRARY = {\n  source: ' + JSON.stringify(lib.source) + ',\n  commit: ' + JSON.stringify(lib.commit) +
    ',\n  models: {\n' + models.join(',\n') + '\n  }\n};\n';
  text += '})(typeof window !== \'undefined\' ? window : globalThis);\n';
  if (Array.from(text.replace(/—/g, '')).some((c) => c.codePointAt(0) > 127)) die('models/library.json has non-ASCII characters');
  files['library.js'] = text;
  files['LICENSE-ros-industrial.txt'] = read('models/LICENSE-ros-industrial');
  return { files, stampText };
}

const { files, stampText } = build();
const same = (name) => {
  const p = path.join(OUT, name);
  return fs.existsSync(p) && fs.readFileSync(p, 'utf8').replace(/\r\n?/g, '\n') === files[name];
};
const names = Object.keys(files);
const stale = names.filter((n) => !same(n));
const extra = fs.existsSync(OUT) ? fs.readdirSync(OUT).filter((n) => names.indexOf(n) === -1) : [];

if (CHECK) {
  if (stale.length || extra.length) {
    console.error('js/sim is not what ' + SIMBOT + ' (' + stampText + ') produces:' +
      stale.map((n) => '\n  differs: ' + n).join('') + extra.map((n) => '\n  not generated: ' + n).join(''));
    process.exit(1);
  }
  console.log('js/sim matches SimBot ' + stampText);
} else {
  fs.mkdirSync(OUT, { recursive: true });
  stale.forEach((n) => fs.writeFileSync(path.join(OUT, n), files[n]));
  if (extra.length) console.log('Not generated by this tool (left alone): ' + extra.join(', '));
  console.log('SimBot ' + stampText + ' -> js/sim: ' + names.length + ' files, ' + stale.length + ' written' +
    (/\+uncommitted$/.test(stampText) ? '\nSimBot has uncommitted changes in src/ or models/library.json.' : ''));
}

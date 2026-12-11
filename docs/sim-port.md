# Robot simulation in FanucStudio (port from SimBot)

Working plan. Started 2026-11-30. Not shipped (`docs/` is not in `APP_FILES`).
A later session picks up from the checklist at the bottom.

## Decisions (made with Brian, do not reopen)

- SimBot (`C:\Users\bjalufka\Desktop\Apps\SimBot`) stays its own app and is
  the upstream for the shared math. No iframe embed, no source merge.
- FanucStudio carries a GENERATED, stripped-down copy of SimBot's pure-logic
  modules and its own zero-dependency canvas wireframe. No three.js, no meshes.
- The simulation runs with no robot connected: inputs are a backup's files
  and the editor's unsaved draft. A live robot is an optional extra input.
- Reference positions are read and written over the controller's KCL web
  interface, through the bridge.
- `CLAUDE.md` hard rules all apply: zero runtime dependencies, plain JS with
  no modules (file:// must work), never weaken the safe-upload flow.

## Source verdicts (SimBot `src/`)

| File | Verdict |
|---|---|
| `kinematics.js` | port whole |
| `interp.js`, `motion.js`, `blend.js`, `pace.js`, `refpos.js` | port whole |
| `controller.js` | part: `parseFrameDg`, `parseCurpos`, `parseSymotn` (what `js/vaparse.js` lacks) |
| `lsparse.js` | part: the motion step classifier only. `js/parser.js` stays the one parser of file structure and positions |
| `viewer.js`, `vendor/`, `models/meshes/`, `meshpack.js`, `workspace.js`, `live.js`, `tools/robotlink.mjs` | never |
| `route.js`, `dcs.js`, `drag.js`, `inherit.js`, `snapshot.js` | not now (only if a ported file needs one) |

## How the port is kept in sync

`node tools/sync-simbot.js [SimBot folder]` (default `../SimBot`), plain Node.

- Reads the chosen `src/*.js`, strips `import`/`export` the way `flatten()` in
  SimBot's `tools/build.mjs` does, wraps each in an IIFE that publishes onto
  the one global `FanucSim` (and `module.exports` under Node), writes
  `js/sim/*.js` with the header
  `GENERATED from SimBot <commit> by tools/sync-simbot.js — edit in SimBot`.
- A partial port names the top-level declarations it keeps; the script cuts
  the file into top-level declarations and fails if a kept one is missing.
- `js/sim/library.js`: `models/library.json` cut to name, solver, geom, world,
  limits, speeds and the joint tree. No `visuals`, no `source` paths.
- Generated files are committed (like `js/tpshapes.js`). NEVER hand-edit them.
  A fix to shared math is made in SimBot's `src/`, SimBot's own tests are run
  there (`node tools/test_all.mjs`), then re-sync. No commit in the SimBot
  repo without asking Brian.
- The header carries `+uncommitted` when SimBot's `src/` has uncommitted
  changes, so a stale or unrecorded upstream is visible in the file itself.

Hand-written FanucStudio side:

- `js/simkit.js` (global `SimKit`): no DOM. Adapters from `js/parser.js` /
  `js/vaparse.js` shapes to SimBot's (`steps`, positions, registers, frames,
  I/O), the per-library input bundle, model selection, reach/limit verdicts,
  planning wrapper, scene building for the view.
- `js/robotview.js` (global `RobotView`): canvas 2D wireframe, orbit, no
  knowledge of FANUC. Takes segments / polylines / frames.
- `js/app.js`: thin mounts only.
- `lib/kcl.js`: KCL-over-HTTP protocol (slice 5), in the style of
  `lib/comset.js`.

Ships through `APP_FILES` (`js` and `lib` are whole folders) and `sw.js`
(network-first, caches whatever is fetched). `index.html` needs the script tags.

## Inputs (must work with no robot)

From the active library, never from another one (same rule as `buildExtern`):

| Input | Backup file | Used for |
|---|---|---|
| model, limits, speeds | `symotn.va` | `setModel` + `useControllerLimits` |
| UTOOL / UFRAME | `frame.dg` | target poses, frame triads |
| PR[] | `posreg.va` | motion targets |
| R[] | `numreg.va` | register speeds, branches |
| start pose | `curpos.dg` | where the run starts, Live view |
| I/O | `iostate.dg` | branches, real DO beside predicted |
| reference positions | `system.va` (2.3 MB; keep only the `$REFPOS1` block) | slice 4 |

- `importFiles` (browser folder pick) and the bridge's backup open path both
  read these. Stored per library in `localStorage` as a compact parsed bundle
  (`fanuc-tp-studio.sim.v1.<library>`), so a refresh keeps them.
- Kinematics holds ONE active model in module state, so `setLibrary` calls
  `SimKit.useLibrary` (which calls `setModel`) on every switch.
- Loose .LS with no backup: model picked by hand, frames zero, and the view
  says so.

## Slices

After each: `node test/run-tests.js`, `node test/server-tests.js`,
`node test/tunnel-tests.js`, `node test/sim-tests.js`; update this file;
report before the next.

1. Sync script + kinematics + robot library. Positions tab: reach and
   joint-limit flag per taught point. Program checks: unreachable or
   limit-violating `P[n]`.
2. `js/robotview.js` wireframe: arm from `linkPoses`/`fkFrames`, frames as
   three colored axes, mouse-drag orbit. Wired to Positions (selected point)
   and Live (`CURPOS.DG` through the existing bridge read).
3. `interp` + `motion` + `blend` + `pace`: the program's TCP path as a
   polyline, scrubber tied to the editor line both ways. Runs on
   `state.editDrafts`, not only the saved program.
4. Reference positions: list, window per axis, clearance along the path
   (DO on/off spans, nearest miss in degrees, program lines writing the same
   DO), what-if edits marked as the user's, and with a robot connected the
   predicted signal beside the real DO from `IOSTATE.DG`.
5. Reference position read/write on a robot through the bridge.
6. Launch SimBot from FanucStudio, loaded with the library and kept in sync
   (2026-12-01, Brian: the Path panel is not what he pictured; he wants
   SimBot's own screen for visualising). Do NOT extend the Path panel or
   `js/robotview.js` for this.
7. Reference position builder in SimBot (give some poses, get the window), the
   result sent back to FanucStudio.

### Slice 6: launch SimBot, loaded and kept in sync (2026-12-01)

Brief (from Brian via the parent session): stop for review after it.

1. Bundle: `tools/sync-simbot.js` also copies SimBot's built `SimBot.html` to
   `sim/SimBot.html` (SimBot commit recorded; `--check` covers it); `sim` added to
   `APP_FILES` in `tools/build-release.js`; `sw.js` must not precache it.
2. Header button "SimBot" next to Phone, enabled when the active library has a
   program. `window.open('sim/SimBot.html', <fixed name>)`; a second click reuses and
   focuses the open window.
3. Handshake, window to window (works from file:// and the bridge):
   SimBot (when it has a `window.opener`) posts `{type:'simbot.ready', v:1}` once
   loaded; FanucStudio answers `{type:'simbot.workspace', v:1, workspace}` in SimBot's
   own workspace format (`src/workspace.js`: version, name, files, settings, edits);
   SimBot runs `validateWorkspace` and `openWorkspace(ws, 'Loaded from FanucStudio: <lib>')`.
   Files: every program of the active library as `<NAME>.LS` (the unsaved draft from
   `state.editDrafts` where there is one) plus the RAW text of the data files SimBot
   understands: POSREG.VA, NUMREG.VA, FRAME.DG, SYMOTN.VA, CURPOS.DG, DCSVRFY.DG and
   the `$REFPOS1` block of SYSTEM.VA only. FanucStudio keeps these parsed today, so the
   raw text is kept too, per library. Built by a pure function in `js/simkit.js`
   (tested in `test/sim-tests.js`).
4. Sync while the window is open: full workspace on library switch; on program
   save/import/delete or a draft change (debounced ~800 ms) only the changed files,
   `{type:'simbot.files', v:1, files, removed}`. SimBot replaces those files and
   reruns but keeps the camera, the chosen entry program if it still exists and the
   user's hand edits (it does not go through `openWorkspace`, which resets `edits`).
   Nothing is sent when the window is closed.
5. Trust: SimBot acts only on messages whose `event.source` is `window.opener`;
   FanucStudio only on messages from the window it opened; both validate payloads as
   untrusted. With no opener SimBot behaves exactly as today (standalone, off a controller).
6. SimBot changes go in `src/viewer.js`, then `node tools/build.mjs`, SimBot's tests,
   re-sync. No commits without Brian's say-so.

**Built (2026-12-01), uncommitted, awaiting review:**

- `tools/sync-simbot.js` also writes `sim/SimBot.html` (SimBot's built bundle, a comment after the doctype
  records the SimBot commit, `+uncommitted` while SimBot has uncommitted sources or bundle); `--check` covers
  it. `sim` is in `APP_FILES` (`tools/build-release.js`; `tools/test-release.js` passes). `sw.js` skips `/sim/`
  (it is network-first and would otherwise cache the 4 MB file on first open: there is no precache list).
- Header button **SimBot** (`#btn-simbot`, before Phone; Phone is hidden off the bridge, this works from
  file://), disabled with no program in the library. `window.open('sim/SimBot.html', 'fanucstudio-simbot')`; a
  second click focuses the window and re-checks for changes; a blocked popup says so.
- Handshake and sync in `js/app.js` ("the SimBot window"): `simbot.ready` -> `simbot.workspace` (full);
  `render()` and the editor's input handler call `simbotSchedule()` (800 ms debounce) -> `simbot.files`
  (`SimKit.filesDelta` against what SimBot was last sent). A library switch sends the new library whole; to a
  library with no programs (SimBot refuses an empty workspace) it sends the removal of everything. Nothing is
  sent while the window is closed. Only messages whose `source` is the opened window (and, over http, whose
  origin is this page's) are acted on.
- `js/simkit.js`: `buildWorkspace` (pure; SimBot's workspace format; names SimBot would refuse are left out),
  `filesDelta`, `refposVa`, `trimSymotn`; `bundleFromTexts` keeps `raw` text of POSREG.VA, NUMREG.VA, FRAME.DG,
  CURPOS.DG, DCSVRFY.DG and a cut-down SYMOTN.VA (only the lines SimBot's `parseSymotn` reads: 667 KB -> 3.7 KB,
  same answer on 24 controllers' files). `SIM_FILES` reads posreg/numreg/dcsvrfy too. Raw text is stored per
  library in `fanuc-tp-studio.simraw.v1.<lib>` (~66 KB for testdata; its own key, so a full browser loses the
  raw files and never the parsed sim data). A connected robot's "Read model from robot" now also reads
  POSREG.VA and NUMREG.VA (5 read-only files, on the click).
- **Deviation from the brief:** SYSTEM.VA's `$REFPOS1` block is NOT kept as raw text. It is written out of the
  parsed positions when a workspace is built (`refposVa`, SYSTEM.VA's own layout, same numbers FanucStudio
  shows). That is the one path that also covers a robot library whose positions came over KCL (no raw text
  exists), and it is 14 KB for 15 positions instead of up to ~85 KB raw. FanucStudio's what-ifs
  (`refEdits`/`refTyped`) are not sent: SimBot has its own `edits.refpos`.
- SimBot (uncommitted): `src/workspace.js` `acceptHostWorkspace` / `acceptHostFiles` (names are plain
  `*.LS|VA|DG`, no separators; non-text dropped and counted; caps; settings from the sender ignored);
  `src/viewer.js` `opener` block: ready post (after the page is wired), one `message` listener that asks
  `fromHost` first (source === opener, origin over http), `hostOpenWorkspace` (resetLoaded + openWorkspace, nothing
  kept in SimBot's storage while hosted), `hostUpdateFiles` (replaces files, keeps camera, chosen entry if it
  still exists, hand edits; `applyEdits()` again when a data file changed); with an opener it skips restoring
  last visit's workspace; with none it is exactly as before. `tools/test_workspace.mjs` has the validator
  tests and a guard that the listener keeps its source check. 23 of 23 SimBot suites pass.
- Tests: `test/sim-tests.js` "the library as a SimBot workspace" (raw files, SYMOTN cut equivalence on
  every SYMOTN.VA found, `$REFPOS1` round trip, workspace shape, drafts, names, SimBot's own
  `acceptHostWorkspace` run on it, deltas); `tools/sync-simbot.js --check` in the same file.
- Browser (real Chromium through Playwright, two windows; the in-app Browser pane cannot open a second window,
  it navigates its one tab, so it could not be used for this): over the bridge 31 checks and from file:// (no
  bridge, backup picked as a folder in the browser, which also covers the `importFiles` path) 12 checks, all
  passing. Seen: programs, PR (200), R (400), frames, the backup's robot, DCS zones and 15 reference positions
  arrive; a second click opens nothing; a draft edit changes SimBot's move count after ~0.8 s as ONE message with
  ONE file; SimBot keeps its camera, the entry the user chose and a hand-edited R[101]; the picture of an
  unrelated program does not change; import adds, Remove deletes, a library switch empties/refills; a window
  holding a real handle to SimBot but not its opener has a workspace and a file update ignored, and FanucStudio
  ignores a `ready` from a window it did not open; SimBot opened alone does not wait for anything; no request
  leaves the PC except FanucStudio's own Google Fonts links (in index.html since the first commit).
- Known limits: two files that declare the same `/PROG` name (testdata has `__auto.ls` and `__auto - Copy.ls`)
  are one program in SimBot (62 vs 63); editing one of them drops the other from SimBot until the next full
  send. A robot library has SimBot data only after "Read model from robot" (SimBot opens with programs only and
  a toast says what is missing). Not verified: a real robot (none used), touch, other browsers, a popup blocker
  on the real desktop browser (the button reports it), a library of ~1100 programs (the diff is a string
  comparison per file on every render; not timed at that size).
- Not done (not in the brief): sending FanucStudio's what-ifs, SimBot -> FanucStudio messages (slice 7), CLAUDE.md
  map lines for `sim/` and the SimBot window (not edited: it is for Brian to approve).

**Rework (2026-12-01, Brian): SimBot is NOT bundled.** Item 1 above and the first two "Built" bullets are history: there is
no `sim/SimBot.html`, `tools/sync-simbot.js` copies nothing but the logic modules, `sim` is not in `APP_FILES`. The button opens
a SimBot kept elsewhere:

- Where: `FANUCSTUDIO_SIMBOT` (env, a full path) overrides `"simbot"` in settings.json (a full path), else the sibling checkout
  `..\SimBot\SimBot.html` beside this folder. Nothing else is guessed; nothing is downloaded; nothing is written into ROOT.
- Under the bridge: `GET /simbot/SimBot.html` serves that ONE file, read from disk each time (`no-store`; a rebuilt SimBot shows on
  the next open), GET only (405 otherwise), on the bridge's own origin. SimBot's storage keys (`simbot.settings.v1`,
  `simbot.workspace.v1`) cannot collide with `fanuc-tp-studio.*` (checked in both sources; and hosted from here SimBot keeps nothing).
  `GET /api/simbot` says `{path, found, source}`.
- From file://: the path is kept in localStorage (`fanuc-tp-studio.simbotpath.v1`) and opened as a file URL, else the sibling checkout
  relative to the page.
- Missing or unreadable: the button stays; the click says "not found at <path tried>" and asks for the full path. Under the bridge the
  answer goes to `POST /api/simbot/path` (loopback + same-origin + JSON; only an existing FILE whose path is absolute and ends in
  `SimBot.html`; saved to settings.json; the answer says when the environment still overrides it). Off the bridge it is kept in the browser.
- If SimBot never sends `simbot.ready` within 6 s the page says this SimBot is too old to load the library and must be rebuilt.
- Handshake, workspace, sync and trust rules of slice 6 stand.
- Tests: `test/server-tests.js` (route, env/settings/sibling, fresh read, GET only, 404 naming the path, every refusal of the path
  endpoint, nothing bundled); Playwright (scratchpad, not committed): bridge route, a stub that never says ready, file gone, file://
  sibling, a path kept in the browser, a missing file, an old SimBot; plus the 31-check two-window run over the new route.

### Slice 7: reference position builder (SimBot; result back to FanucStudio)

Brief (stop for review after slice 6 first; built 2026-12-01, see "Built" below):

- `fitRefPos(points, opts)` in SimBot's `src/refpos.js`, with tests. Points:
  `[{joints:[6 pendant deg], must:'on'|'off', label}]`; opts: `margin` (deg on every
  checked axis), `skip` (axes not checked). Checked axis: value = midpoint of the ON
  points' min and max, tol = half the span + margin. A skipped axis keeps the first ON
  point's value and a tolerance wide enough to cover its travel (the controller has no
  per-axis switch). Angles as given, never wrapped. Findings: an OFF point inside the
  window (no single reference position can separate it: the window is already the
  tightest box holding the ON points); for OFF points outside, the clearance in degrees
  and the deciding axis, and `maxMargin`; a warning when an unskipped axis spans > 90 deg.
- `windowEnvelope(rp, fk, frame)`: sample the joint box (low/mid/high per checked axis,
  clamped to travel; more on a skipped or very wide axis) through FK; tool-point extents
  in the chosen UFRAME/UTOOL (min/max X Y Z, size mm, farthest distance from the centre
  pose) and the sample points for drawing.
- SimBot Reference Positions panel, "Build from points": Add this pose (however the arm
  got there), Add PR… (joint PR directly; Cartesian through IK in the active UF/UT with
  its own config), per-row label / tool point XYZ / must-be-ON-or-OFF / remove / click to
  go there; margin and per-axis "don't check"; live result (angle ± tol, envelope size,
  each point's clearance, conflicts, `maxMargin`); the points and envelope in the 3D view;
  "Keep as reference position N" (N = first untaught slot) as a what-if through
  `edits.refpos` (taught), point list kept with the workspace edits (no version bump);
  "Send to FanucStudio" only when opened from FanucStudio:
  `{type:'simbot.refpos', v:1, position:{id, comment, enabled, axes:[{value,tol}x6]}}`.
- FanucStudio: validate (id integer 1..64, six axes, finite, tol >= 0), store as a
  what-if (`refTyped` / `refEdits`), select it on the Positions tab, toast. Writing to a
  robot stays the existing "Send to robot…" with every check; `lib/kcl.js` is not touched
  or widened; the DO number, comment and At Perch are still set on the pendant, and the UI
  says so next to a built position.

**Spec change (2026-12-01, Brian): the builder works in coordinates, with no PRs.** "Add PR…" is dropped. Replace the
"Add this pose / Add PR…" panel above with:

- An **Add point** row: X Y Z W P R, a UF/UT picker (default: the active pair), or paste six numbers. Blank W P R means the current
  tool orientation. The arm configuration defaults to the one nearest the current pose, is shown and can be changed per point.
- A typed point keeps its coordinates and its frame pair and is re-solved (IK) when the frame or the model changes; a point that is
  unreachable is left out of the fit and says so.
- **Add this pose** captures joints, as before. Rows are editable in place. `fitRefPos` is unchanged. Nothing writes a robot or a POSREG.
- Everything else of the original slice 7 stands (`fitRefPos`, `windowEnvelope`, the builder panel in SimBot, "Send to FanucStudio"
  `{type:'simbot.refpos', v:1, position:{id, comment, enabled, axes:[{value,tol} x6]}}`, FanucStudio's validation, what-if storage,
  selection and toast). The last bullet's "`lib/kcl.js` is not touched or widened; the DO number, comment and At Perch are set on the
  pendant" is superseded: the app now writes the DO number and the comment (see "Reference positions: what the app writes"); At Perch
  and the output type are still set on the pendant. Not started.

**Built (2026-12-01), uncommitted in both repos, awaiting review. No robot, no register, no file outside the repos was touched.**

Second spec change (via the parent session, same day): the position sent back also carries the **DO number and the name**, since the app
writes them now; the message is `{type:'simbot.refpos', v:1, position:{id, comment, signal, enabled, axes:[{value,tol} x6]}}` and
FanucStudio validates it with the rules of a hand edit.

SimBot (all new code is in files that stay plain ES modules and flatten into `SimBot.html`; the bundle is rebuilt):

- `src/refpos.js`: `fitRefPos(points, opts)` and `windowEnvelope(rp, fk, frame, opts)` as briefed. The window is the span of the ON points
  (midpoint, half the span) plus a margin; a skipped axis keeps the first ON point's value with a window covering its travel; angles
  are never wrapped (350 and -10 are 360 apart). An OFF point inside the tightest box is a finding (`off-inside`: no window can do
  it), never "fixed" by shrinking the window; outside it, the clearance and deciding axis, and `maxMargin` = the smallest room over
  the OFF points (exact: 0.01 under it every OFF point is outside, 0.01 over it one is not). `margin-too-big` and `wide-axis` (> 90
  degrees) findings. A 1e-9 degree guard keeps an ON point at the extreme inside its own window. The envelope samples low/middle/high
  per window axis (five on a window wider than 90 degrees, three over the sample budget; an unchecked axis across its travel),
  clamped to travel, through the caller's FK, and reports min/max/size in the chosen frame, the diagonal, the farthest sample from the
  centre pose, and the sample points for drawing.
- `src/refbuild.js` (new): the points and the message. A point is `pose` (captured joints) or `coords` (X Y Z W P R **kept as typed**
  with its UF/UT, an arm configuration `N U T, 0, 0, 0` and the seed joints it unwinds toward). `rbSolve` re-solves a typed point
  whenever it is needed, so a frame or model change moves it; it reports `ok` / `limit` / `config` / `far` and a point it cannot solve is
  left out of the fit with the reason, never replaced by something nearby. `rbAddCoords` fills blank W P R from the tool's current
  orientation in that frame and defaults the configuration to the one nearest the arm now. `rbToggleConfig`, `rbClean` (storage and
  workspace input is treated as hand-edited: malformed points are dropped not repaired, caps, labels stripped of control
  characters), `rbMessage` (checks the same rules FanucStudio applies; values to a thousandth of a degree and the window rounded UP
  by half a thousandth plus, so rounding the centre never pushes an ON point out).
- `src/viewer.js` / `src/index.html`: a **Build a reference position** panel in the Position group. Add point row (X Y Z W P R,
  UF/UT picker defaulting to the active pair until one is picked, a paste field for `X Y Z [W P R] [name]`, ON/OFF), **Add this
  pose**; rows editable in place (name, ON/OFF, every number, frame pair, the three configuration letters, remove; the dot puts
  the arm there); margin; per-axis **don't check**; a live result (window per axis, the envelope in mm, each point's clearance, the
  margin ceiling, the findings in words); points, the sampled envelope and its box drawn in the 3D view; slot / name / DO / "enabled when
  sent"; **Keep here** (a what-if through `edits.refpos`, always enabled so it can be seen working; refuses a slot taught on the
  controller) and **Send to FanucStudio** (only when opened from FanucStudio; checked by `rbMessage`; posted to the opener only).
  The points ride in `edits.refbuild` of the workspace (`workspace.js`: no version bump; an older workspace has none). The UF/UT
  pickers of the build always list 0.
- Tests: `tools/test_refbuild.mjs` (73 checks: the fit's properties, exactness of `maxMargin`, 300 random fits, OFF-inside, skipped axes,
  envelope against a known map, a user frame, a turned frame, the sample budget, the real arm; typed points solving back to the joints
  that made them, blank W P R, frame change, the other wrist flip, unreachable, storage sanitising, the message and its rounding,
  the workspace round trip). SimBot: 24 of 24 suites.

FanucStudio:

- `js/simkit.js`: `refValidatePosition(pos, {maxDo})` (slot 1..64, six finite axes, window 0..720, angle within 720, `enabled` boolean,
  DO a whole number from 0 up to the highest DO the library has, name by the hand-edit rule, an enabled position needs a window on some
  axis) and `refFromBuilder(sim, pos)` (an EDIT of the slot when the list has a row for it, taught or unused, so the robot's own
  copy stays the original; a made-up position when there is no row; refused for a slot whose listing could not be parsed).
- `js/app.js` `simbotRefpos`: acted on only for a message from the SimBot window this page opened (the existing source/origin check),
  validated, stored as a what-if (`refEdits` / `refTyped`), the Positions tab selected on that slot, a toast saying nothing was sent
  to a robot; a refusal says why and changes nothing. Writing it to a robot is the existing "Send to robot…" with every check.
- Tests: `test/sim-tests.js` (every refusal, where it goes, and that all 300 random messages SimBot's own `rbMessage` produces
  pass FanucStudio's validation: the two sets of rules agree). `js/sim/refpos.js` re-synced (`fitRefPos`, `windowEnvelope` are in it; FanucStudio does not use them).

Verified in real Chromium (Playwright, two windows, a scratch bridge on the loopback with a fake controller; the in-app Browser pane
cannot open a second window): 49 checks. In the SimBot window opened from FanucStudio: the panel, a typed point (blank W P R) solving
to the arm's own pose, Add this pose, the window being the span plus the margin, the envelope in mm, OFF clearance and the margin
ceiling, a margin that swallows an OFF point, an OFF point inside the tightest window flagged and cleared by removing it, a
configuration letter and an in-place coordinate edit re-solving, ON/OFF toggle, paste, an unreachable point left out, missing
X Y Z refused, don't-check J4, Keep here (listed as "yours" with its DO), slot default, **Send to FanucStudio** arriving as a what-if
with the name, DO, enabled flag and window; forged messages (a DO of "x", a trailing-space name, slot 99, no position, another
version) refused or ignored, and a valid one posted by anything but the SimBot window ignored; SimBot opened on its own works and
offers no Send. The existing flows (two-window sync 31 checks, SimBot paths 14, reference positions 29 + 12) still pass.

Not verified: the builder on a controller's real data (testdata is one backup's R-1000iA/80F; no other model's frames or limits
were tried here), more than a handful of points, touch input, other browsers, 3D appearance beyond one screenshot (labels
overlap when points are close), a library with no FRAME.DG (the pickers fall back to world), and sending to a robot (nothing here
does; it only ever reaches FanucStudio as a what-if).

Known limits: the envelope is a corner-and-middle sample (the sample count is shown), not a proof; a point typed in a frame the
cell later redefines moves with it by design; the build is kept per SimBot workspace and, when SimBot is hosted by FanucStudio, not
kept at all (FanucStudio holds the library and SimBot stores nothing while hosted).

### Slice 5: KCL over HTTP (verified on 317-079, V9.40, no login, 2026-11-30)

- The read is automatic since build 179: `readRefFromRobot(then, {quiet:true})` runs on connect (with the
  register files), on the data sidebar's Refresh, on the Registers & I/O tab's PR refresh and on "Import all",
  so the Path panel judges the slots the pendant has now (a Spray window widened on the pendant showed
  "never ON · nearest miss 1.4°" against the page's older copy). A quiet read toasts only a failure; the
  Positions tab's Read button and its "read … from this robot" line stay.

- Read: `GET /KCL/show%20var%20$REFPOS1[n]` (~0.65 s); `$REFPOS1` gives all 64
  (~64 KB). Through `robotGet` / `tunnel.connect()`.
- Write: `GET /KCL/set%20var%20$REFPOS1[10].$PERCHTOL[1]%20%3D%200.0174533`.
  Reply has `Value was: 0.000000e+00` and `Value is:  1.745330e-02`.
- Reply is an HTML page titled "Homepage"; after the scripts it echoes the
  command (`   1 SHOW VAR $REFPOS1[1]`) then the output. Unknown path = 404,
  so a 200 without the echoed command is a failure.
- KCL listing differs from SYSTEM.VA: array rows `  [1]  2.363379e-05` (no
  `=`); a STRING value is on the line after its field. `refpos.js` accepts
  both (fixed in SimBot, then re-synced).
- `$PERCHPOS` / `$PERCHTOL` are radians, pendant angles, no J2/J3 coupling.
  `$DOUT_TYPE` 2 is a DO.
- Write rules, none optional (**superseded 2026-12-01: widened, see "Reference positions: what the app writes"**):
  - only `$PERCHPOS[1..6]`, `$PERCHTOL[1..6]`, `$ENABLED` of `$REFPOS1[1..64]`;
    the variable name is built by the bridge from numbers, never page text
  - `$DOUT_TYPE`, `$DOUT_INDX`, `$ATPERCH`, `$HOMEPOS`, `$COMMENT` never written
  - probe with `show var` first; refuse to write if it fails
  - read the slot, compare with the copy the page was editing; if it changed,
    send nothing
  - each `set var` once, never retried
  - confirm from the reply and a read-back
  - before-values saved under the `FANUCSTUDIO_DATA` folder beside the
    pre-upload snapshots (`pre-refpos/`)
  - refused while a program is running (`PRGSTATE.DG`)
  - loopback + same-origin + JSON only; the page asks before writing
- Tested against a fake HTTP server in `test/server-tests.js`.
- Untested on hardware: BOOLEAN fields, an enabled position, a write while a
  program runs, other controllers.

**Built (2026-11-30), all against a FAKE controller, nothing against a robot:**

- `lib/kcl.js` (zero deps): `showUrl`, `parseShow`, `readAll`/`readSlot`, `setPlan` (the only way a `set var` is
  built: slot integer 1-64, field PERCHPOS/PERCHTOL axis 1-6 or ENABLED, number of degrees within 720 ->
  radians to 7 decimals, no text from a page), `SAFE_SET`/`SAFE_SHOW` (a last filter every request passes
  through, and the bridge's `get` wrapper refuses anything else), `plan` (one set per changed field, ENABLED last
  when enabling and first when disabling), `parseSet` (needs the echo, Value was / is, and that it landed),
  `writeSlot` (probe, idle, same-copy, save, send each once, read back), `runningTasks`.
- `server.js`: `GET /api/robot/refpos?ip=` (all 64, read only) and `POST /api/robot/refpos/write`
  (`localCaller`: loopback + same-origin + JSON; one write at a time; 409 while another runs; counted in
  `ROBOT_WRITE` so a restart waits for it). Extra keys in the body are ignored. Before-values go to
  `<data>/pre-refpos/<ip>_slotNN_<stamp>.json` with the slot's raw listing and the sets about to be sent
  (`wx`: never overwritten). `FANUCSTUDIO_HTTP_PORT` (default 80) is a test seam for the robot HTTP port.
- SimBot (uncommitted): `refpos.js` reads KCL array rows with no `=`, and `parseRefPos(text, {all:true})` keeps
  untaught slots (a single-slot read must see one); `tools/test_refpos.mjs` rewrites the real fixture into the
  KCL shape and requires an identical parse. 23 of 23 SimBot suites pass; `js/sim` re-synced.
- Page (Positions tab, "Reference positions"): **Read from robot (KCL)** when the library is the connected
  robot (positions go into that library, `sim.refFrom` says from where and when); **Send to robot…** in a
  position's editor when it is edited or made up AND came from that robot's own read. It asks first (what
  changes, the DO it moves, once/never retried/saved/refused rules), refuses "checked" off (no controller
  equivalent) and a changed DO number, then re-reads the whole list. The section also shows with no program open.
- Live: when this robot's reference positions are known, one extra file (`IOSTATE.DG`) is read per poll and the
  Live card says which positions are ON at the live pose and how many DOs agree.
- Tests: `test/run-tests.js` "KCL" (the exact request from the brief, 82,944 odd combinations fuzzed so every
  buildable request is inside the allowed shape, replies); `test/server-tests.js` (`test/mock-kcl.js`): read,
  write once, snapshot, 13 sets with ENABLED last, no request names a forbidden field, changed slot / running /
  PRGSTATE unreadable or garbage / KCL locked / no echo => nothing sent, bad input => the controller sees
  nothing, a dropped connection is one send flagged uncertain, a wrong "Value is" stops the rest, foreign
  origin / cross-site / non-JSON => 403, two at once => one 409.
- **Real controller (317-079, V9.40), 2026-12-01, at Brian's go-ahead.** Read-only first: six `show var $REFPOS1…`
  requests. The reconstructed format was WRONG in one place: KCL's array header carries the access
  (`$PERCHPOS  Access: RW  : ARRAY[9] OF REAL = `), so the first parse found nothing (and a parse failure
  refuses, so no write could have gone out). Fixed in SimBot `axisArray`, re-synced, two real replies kept in
  `test/fixtures/`, the fake's SHOW listing now has the real shape, SimBot has a test on a real listing. The robot has
  7 taught positions (Home DO[33] at perch, TL Maint, Safe, Zero, Transit, Spray, Spray - Tilt, DO[33-39]).
  Then ONE write through the bridge's endpoint on slot 10 (`Uninitialized`, disabled, DO 0): J1 window 0 -> 1
  degree (`set var $REFPOS1[10].$PERCHTOL[1] = 0.0174533`, reply `Value was: 0` / `Value is: 0.0174533`,
  parsed, read-back verified, before-values saved), then restored to 0 the same way; a final read-only read
  shows the slot equal to the before-values. The first attempt was REFUSED: `ATSHELL` was RUNNING.
  Still untested on hardware: BOOLEAN ($ENABLED), an enabled position, a write while a motion program runs.
  The raw `set var` reply was not saved (only its parsed Value was/is): save it from the next write.
- **"Refused while a program is running": any RUNNING task, except tasks the bridge's owner names.** A cell
  has always-running tasks (testdata: `ATCELLIO`, `ATSHELL`; 317-079: `ATSHELL`), so a literal rule refuses
  every write. Named by `"refposIgnoreTasks": ["ATSHELL"]` in the bridge's settings.json or env
  `FANUCSTUDIO_REFPOS_IGNORE_TASKS=ATSHELL` (whole names, any case, strings only; empty by default; NOT
  settable through `/api/settings` or a request body). The refusal says where to name one, the write's confirm
  box lists what is not counted, and the result says which running tasks were skipped.

### Reference positions: what the app writes, and the rule that says so (2026-12-01, Brian's decision)

This REPLACES the slice 5 write rules above (kept there as history). `lib/kcl.js` was widened on Brian's say-so,
relayed by the parent session. **`CLAUDE.md` was deliberately NOT edited** (a peer asked for it, and that file is
Brian's): its "Reference-position writes … narrowest door" hard rule still names only `$PERCHPOS`/`$PERCHTOL`/`$ENABLED`
and is now out of date. It needs Brian's own edit; this section is the up-to-date rule until then.

**The rule.** Writable, and nothing else: `$PERCHPOS[1..6]`, `$PERCHTOL[1..6]`, `$ENABLED`, `$DOUT_INDX`, `$COMMENT`
of `$REFPOS1[1..64]`. Never `$DOUT_TYPE`, `$ATPERCH`, `$HOMEPOS`, or anything outside `$REFPOS1`. One list,
`FIELDS` in `lib/kcl.js`, drives the plan, the request builder and the last-line filter `SAFE_SET` (which the bridge's
own `get` wrapper also applies). Names are built from numbers; the only text that ever reaches a request is a comment,
and it is refused (not stripped) unless it is up to 32 of letters, digits and `- _ . # / ( ) + : ,` with SINGLE spaces between
them (no space at either end, no two in a row: the listing is read back trimmed, so an edge space could never read back as
written; `Value was` and the baseline are compared trimmed); the bridge adds the quotes and URL-encodes it, and `SAFE_SET` allows exactly two quotes.

All the earlier rules stand: probe with a read; no RUNNING task (tasks the bridge's owner names excepted); the slot is
still the copy the page edited (`sameAs`, now also the DO number and comment, `Uninitialized` kept apart from an empty
string); before-values saved first; each `set var` once, never retried; loopback + same-origin + JSON; one write at a time
(`refposBusy` is taken before the body is read); counted as a robot write (restart/uninstall answer 409).

**Order and failure.** angles, windows, DO number, comment, `$ENABLED` last when enabling and first when disabling. It stops at
the first mismatch (a `Value is` that is not what was sent, a `Value was` that is not what was read, a reply without
`Value was`), reports exactly which fields landed, which one may have and which were never sent (`landed`, `uncertain`,
`notSent`, by position in the plan), and never continues or undoes.

**An enabled slot is taken offline for a window or angle change** (review fix 1): `$ENABLED = FALSE` first, then the fields, then
`$ENABLED = TRUE` last. Writing one field at a time would pass through windows that are neither the old nor the new one while
its DO is live. A failure leaves the slot DISABLED and the result says so in those words (`leftDisabled`, decided from the
read-back when there is one). **Whether the controller turns the DO OFF when `$ENABLED` goes FALSE, or leaves it at its last
state, is unverified on hardware**, and the offline order depends on it: if it holds the last state, a write that fails part-way
could leave the DO stuck ON. So the confirm box and the `leftDisabled` result both say the DO's state is unknown (not "not
driven") until Brian has seen it on a controller.

**DO number.** Whole number, 0 = none, at most the highest DO in IOSTATE.DG (else the bridge's fixed 9999). Refused unless the
robot's `$DOUT_TYPE` is 2, refused while the robot's copy is enabled (disable first), refused if ANY other slot holds that DO
number, taught or not (an untaught, disabled slot enabled later would put two positions on one DO; the slot is named), and
refused when another slot could not be read, since it might hold it. The confirm box shows the DO's current IOSTATE name and the program lines that write it (`doWriters`).

**Comment.** `Uninitialized` (a slot never written) is not an empty string; once written it cannot be put back, the confirm box
says so, and the saved before-values record which it was.

**Page-side refusals** (before anything is asked): "checked" off on an axis (no controller equivalent), an enabled position with
every window 0, an enabled position with an angle outside the model's axis travel (not checked, and said so, with no model).

**Not yet tried on a real controller** (said in the confirm box and next to the editor): INTEGER and STRING writes, `$ENABLED`,
writes to an enabled slot, `$DOUT_INDX`/`$COMMENT` replies. Parsers are strict about all of them. The mock controller
(`test/mock-kcl.js`) is rebuilt from a description of the real one; only `$PERCHTOL[1]` on slot 10 has been proven on 317-079.
**Smallest hardware test, for Brian to run (nothing here touched a robot). FIRST, because the offline order depends on it:** does the
controller turn the DO OFF when `$ENABLED` goes FALSE, or leave it at its last state? (On a spare slot with a DO that can be
watched in IOSTATE: enable it with the arm inside the window so the DO is ON, set `$ENABLED = FALSE`, read the DO.) Then, on an
unused, disabled slot: (1) write a comment, read the slot back; (2) write a DO number, read back, set it to 0 again, read back;
(3) toggle `$ENABLED` on and off with DO 0, reading back each time. Save the raw `set var` reply of each.

**Review fixes (item numbers from the review of the write path):** 1 offline plan for enabled slots (above); 2 the busy flag is
taken before awaiting the body (test: a half-sent request holds off a second one); 3 a refpos write counts as a robot write
(test: restart and uninstall answer 409 under the launcher); 4 the set reply's `Value was` is compared to the baseline;
5 a partial or uncertain result stays on the position's editor until dismissed (not a 12-second toast); 6 **open question
for Brian, not changed:** only a RUNNING task blocks a write. A PAUSED task (a program stopped mid-run, cell likely still
holding position) does not. Decide whether PAUSED should block too.

**Second review (same day), fixed:** the stale-bridge guard no longer trusts the build number alone (see below); comment edge spaces
and the trimmed comparison; the DO-in-use check covers every slot; a write whose request itself failed (the bridge died, the
connection dropped) is shown as **Outcome unknown**, not refused: fields may have been written, the panel points at the saved
before-values and the robot is read again; `/api/simbot` and the 404 of `/simbot/SimBot.html` give the full path (it carries the
user name) to this PC's own pages only, anyone else gets found / not found.

**Unused slots (Brian).** The page keeps all 64 slots, each marked taught or unused (also for a backup's SYSTEM.VA, where an unused
comment is `''` rather than `Uninitialized`). The table shows taught slots by default; **Show unused (N)** (remembered) lists the
rest as dim rows. An unused slot opens the same editor with zeros; editing it makes it an edit of that slot, with the robot's own
untaught copy as `original`, so the bridge's baseline compares a real read of the slot. "Send to robot…" appears under the existing
conditions (the list was read from this robot over KCL: a read from a backup file clears `refFrom`). Make one from the arm pose
always shows, takes a slot (default the first free one) and never picks a slot whose listing could not be parsed.

**The empty read that looked like "none taught"** (a stale bridge answering an old way, plus two page defects): counts are now
distinct end to end, `slots` seen, `untaught`, `unreadable` (slot numbers, with an excerpt of what the controller said), shown as
"64 slots read, none taught" / "64 slots read, 3 could not be parsed (slots 4, 9, 12)". The section no longer returns early on an
empty list and never shows the backup hint after a robot read. A full real 64-slot reply (63 KB, 7 taught, captured 2026-12-01 with
Brian's approval) is `test/fixtures/kcl-show-refpos1-all.html`, with tests for it, for all 64 untaught and for a slot missing its
tolerance rows.

**Stale-bridge guard.** The bridge reads its code once; the page is served fresh. Two checks, either one is enough:
(1) `/api/ping` carries `build`; when it differs from the page's `js/version.js` the header shows
`bridge is build 161, page is build 164 — restart the bridge`; (2) independent of any build number, at startup the bridge records the
size and mtime of every file it loaded from its folder plus everything under `lib/` (`SOURCE_AT_START`), compares them on every
`/api/ping` (`stale: true`, `staleFiles`: names relative to the folder) and again at the top of every robot write endpoint (upload,
delete, comment, regvalue, refpos/write), which answers **409** "the bridge's own files changed on disk since it started — restart
it" before reading the body. Reads are not blocked. The header then names the files. The page also asks the bridge afresh right
before a reference position write (so it does not rely on the answer from page load) and refuses before the confirm box. On a signed
install the files never change, so it stays quiet. Tests: `test/server-tests.js` (a copy of the app run from a temp folder, `lib/kcl.js`
edited with no version bump, every write route refused, a deleted file counts).

### Slice 1b: position registers (done)

- `js/sim/inherit.js` joined the sync set (UTOOL/UFRAME a program runs under, from its callers).
- `SimKit.prUses` finds where each PR is a move target (with the UF/UT in effect at that line, text
  order like inherit.js), an offset (Offset,PR / OFFSET CONDITION / UFRAME[n]=PR), or computed
  (`PR[n]=...` as a statement). A move to `PR[R[k]]` is recorded, never judged.
- `SimKit.prReport(programs, posregs, sim)`: joint PR judged directly; Cartesian PR per (UF, UT) pair
  of its use sites; pair picked by hand (`sim.prFrames`, stored per library) replaces them; frames not
  determinable = unknown with the reason (inherited habit from the backup is NOT used as a guess);
  offset-only PR = skipped; computed PR = verdict marked "saved" (the value in POSREG.VA, not what the
  move will use) and its finding is a warning instead of an error.
- PR values come from `state.extern.posregs` (the active library only). Findings reuse
  `point-unreachable` / `point-limit` and name the PR and the frame pair. Registers & I/O > PR has a
  Reach column and a UF/UT picker.
- Real data: testdata 40 ok, 0 findings; the other 4 backups here: the only findings are on a computed
  temp PR (warning). Report costs ~20-90 ms per library, run in rebuildDerived.
- Frames are tracked in text order. Remarks and `//` lines never set one; `IF …,UFRAME_NUM=n` and a set inside IF/FOR leave the frame unknown until the next unconditional set; JMP-driven flow is still not followed (slice 3 will). Inheritance is asked of a program's caller closure only (1148 programs: 1.3 s -> 49 ms).

### Slice 2: wireframe (done)

- `js/robotview.js`: canvas 2D, no FANUC knowledge. Orthographic projection, drag = orbit, shift/right-drag =
  pan, wheel = zoom, double-click or Iso/Top/Front/Side = camera presets. The camera lives in the module, so
  it survives the pane's innerHTML='' rebuilds. Reads the page theme from CSS variables.
- `SimKit.armPoints / pointGeometry / liveGeometry` build the geometry in FANUC world coordinates (link
  origins from the model's own joint tree, faceplate, world/UF/tool/point triads). verdicts now carry
  `at: {tcp, tool, uframe}`. Red arm = past a limit; no arm is invented for an unreachable point.
- Positions: click a row (first is selected by default). Registers & I/O > PR: the ◎ button on each reach
  row selects that PR under that row's UF/UT pair (view opens above the table, × closes it).
- Live: a Position card from CURPOS.DG, which is now read on every Live poll (one more MD: file next to
  PRGSTATE.DG / ERRALL.LS). It needs a model for the library: "Read model from robot" (SYMOTN/FRAME/CURPOS,
  on a click) or a model picked on Positions.
- Review fixes: the wheel zooms only after the view is clicked (it used to swallow page scrolling), and
  `touch-action: pan-y` lets a finger scroll the page past the view (sideways drags orbit). Arm geometry
  checked on all 33 simulatable models: link 6 = faceplate, nothing outside the reach sphere.
- Brian's feedback: orbit drag was inverted (now grabs the model: drag right swings the near side right), and
  programs with no /POS showed nothing. Positions now also lists the PRs the open program moves to (one row
  per UF/UT pair, its lines only, click to draw). Brian: "I never use P's, only PR's" — so PRs lead: the PR list
  sits under the view, the first PR is the default selection (a P is drawn only when clicked or when the program
  has no PR moves), and the P[n] table moves below under "Taught points (/POS)" only when the program has any.
- Verified with a mock controller on 127.0.0.1:80 serving testdata (no real robot): TCP on screen =
  CURPOS world position. Do not leave the mock running: server-tests treat 127.0.0.1:80 as a dead robot.

### Slice 3: program path (done)

- Where: the Code tab, a **Path** button in the toolbar (viewer and editor; not the side-by-side halves).
  Panel = wireframe + scrubber + one line for the move + "Run with" + notes. Open/closed is remembered.
- `SimKit.runPath({programs, entry, draft, extern, sim, signals})` runs SimBot's `planProgram` (interp +
  motion + blend + pace) over the library's programs. `draft` is the editor's text: it is parsed with
  `FanucParser.parseLS` and replaces the entry only, so CALLs still reach the saved library. Registers are the
  active library's R[] and group-1 PR[] (`state.extern`), frames from FRAME.DG, speed limits from SYMOTN.VA,
  start frames inherited from the callers (as SimBot), start pose = first joint PR of 1-3 else a taught joint
  point else zeros (as SimBot). CNT corners are rounded. Timings are SimBot's "indicative", not cycle times.
- Inputs are NOT taken from a backup's IOSTATE.DG (a snapshot of whatever the cell was doing would pick the
  branch). Unread inputs are OFF / registers 0, and the panel lists what the run read with no value as chips
  that add `DI[17]=ON` to "Run with" (free text: `DI[17]=ON DO[201]=ON F[1]=0 GI[2]=5 R[30]=2`, per program,
  stored in the library's sim store as `runSig`; an R[] here replaces the robot's value for the run only).
  A cell program such as `_PK_CONV` makes 0 moves until its inputs are set; the panel says so, names the
  line that jumped away (the last taken JMP in the run's trace, `run.left`; a link into the listing) and offers
  every other input the program or its callees might read (`collectInputs`, static, `run.inputs`, pendant
  live state stripped from the names) so the whole form is there at once rather than one chip per run.
  "Run with" is typed by hand, so `parseSignals` takes braces, a bare index, spaces around `=`, `:`.
- Positions count as the pendant does (build 177): whole position k is the arm at the END of move k, its taught
  point (readout `at k/N · J PR[26] … line 26`, that line marked, with the pendant's `@` on it: viewer
  `.cline.path-at .ln::before`, editor `ln-at` drawn in the overlay's left padding so no glyph moves); 0 is the
  start pose (`start · from PR[1] …`, no line marked, no accent move); a fraction between k-1 and k is that far
  through move k (`move k/N`, the line marked without `@`). ◀ ▶ step from taught point to taught point.
  `SimKit.pathPose(run, pos)` → `{i, f, seg, j, at, start}`; a stored `state.pathPos` from before this is
  reinterpreted, nothing migrates. CNT: SimBot hands a corner over at the sample of closest approach to the taught
  point (since the 2026-12-11 re-sync; before, at the middle of the curve, which left position k on a fast-into-slow
  CNT move far back along its own leg), so position k on a CNT move is the arm as near its point as the rounding
  allows, and the move's reported miss (`blend.mm`) is that distance.
- Both directions: scrubbing marks the move's line (editor: `ln-path` in the colour overlay, so no text moves
  and the caret is untouched; viewer: `.cline.path-cur`); a caret/click on a line puts the scrubber where that
  line leaves the arm (`SimKit.segmentForLine` returns a POSITION: a move line → the end of its move, first run
  at or after the current position; a line that does not move → where the last move before it ended, CALLs
  included, read from the plan's trace; else the start). Already on or inside that move: the scrubber stays.
  Moves inside a CALLed program are drawn amber and named in the readout, but have no line in this listing.
- The editor re-runs 450 ms after typing stops. The panel never calls render(), so an editor keeps its text and caret.
- Tests: `test/sim-tests.js` "program path" (signals text, no-inputs run, a run with inputs, PR move lands on
  the saved PR within 0.05 mm, both scrubber directions, geometry, draft vs saved, row/line mapping, every
  program of the real cell runs).
- Not done: a play button, the blend switch (always on), seeding inputs from IOSTATE.DG, split-view halves,
  per-program start pose pick, DCS zone checks (SimBot has them), colouring by speed.

### Slice 4: reference positions offline (done)

- Source: `SYSTEM.VA` from a backup. `SimKit.SIM_FILES` now includes it, so every backup reader (folder, browser
  pick, library load) reads it with the other sim files; `bundleFromTexts` runs SimBot's `parseRefPos` on it and
  KEEPS ONLY the parsed `$REFPOS1` positions (plain objects, ~5 KB for 15) in `sim.refpos`. The 2.3 MB text is
  dropped, never stored. Cost: one more file per backup open (parse is ~3 ms; the transfer is the cost on a share).
- Where: Positions tab, "Reference positions" (per library, below the PR list). Rows: #, name, DO, six windows
  (`value ±tol`), Now, Writes it. Click a row: the arm at that pose in the view, plus an editor (enabled, DO,
  angle/window/checked per axis, how far the backup's arm is from each axis).
- Predicted vs real: at the backup's `CURPOS.DG` pose, `evalRefPos` against the DO state in `IOSTATE.DG`. On the
  real cell all 15 agree (only Left-Racks Appr, DO[211], is ON). A row says `ON ✓` / `off ✓`, or **predicts X,
  robot Y** when they differ (including after a what-if). The header counts agreements.
- What-ifs: edits are kept beside the backup's numbers (`sim.refEdits` by id, laid over with `withEdits`;
  `sim.refTyped` for positions made up from CURPOS with a tolerance you type: no default). Rows and cells say
  "edited" / "made up"; "Put the backup's numbers back" / "Remove" undoes. Never sent anywhere. An edit equal to
  the backup's number is dropped. Stored in the library's sim store.
- Writers: `SimKit.doWriters(programs, key)` indexes every `DO[n...]=` statement of every program in one pass (same
  rule as SimBot's `signalConflicts`: a read, a WAIT and a remark are not writes); a count badge per row, the
  lines as buttons in the editor. Test compares it with `signalConflicts` and has a synthetic clash program (the
  real cell has none).
- Along the path: the run passes the (edited) positions to the planner as `refPositions`, so a program that waits
  on "At Conv Appr" reads the GEOMETRY (as the controller does). `_PK_CONV` with only DI[17]/DI[71] set went
  from 0 moves to 12, without setting a DO by hand. The Path panel lists the positions the run turns ON or comes
  within 15 degrees of: a strip over the run's time (click an ON span to go there, a cursor follows the
  scrubber), "ON n×, x° inside at its tightest", "nearest miss x° on J2 at line 62" (red under 1°).
- Tests: `test/sim-tests.js` "reference positions": parse and cost, what is kept, the 15 predictions against the
  real DO states, edits/no-op/made-up, writers, run with and without positions, spans, near misses.
- Not done: predicted-vs-real for a CONNECTED robot (needs that robot's reference positions and IOSTATE.DG; the
  robot's positions arrive with slice 5's KCL read, so it is wired there), the Live tab, a `ZZ`-style DO
  writer shown on the program line itself, group 2+ positions, UO[7] "At Perch" prediction.

## Not allowed without Brian's say-so

Any request to a real robot (reads included), any `set var` on hardware,
commits, pushes, commits in the SimBot repo. A commit follows `CLAUDE.md`
(as Brian, bump `js/version.js`, "build N" line).

## Done means

All five slices ticked, the three existing suites and the sim tests pass, the
app opens from file:// with no network, startup and existing tabs are not
slower (sim files do no work at load), and a final report says what was
verified in the browser and what was not.

## Checklist

- [x] 0. Plan written (this file)
- [x] 1. Sync script, kinematics, robot library, Positions flags, Program checks (2026-11-30)
- [x] 1b. Reach checking for position registers (2026-11-30, added at Brian's request: he uses PR[n], not P[n])
- [x] 2. `js/robotview.js`, Positions + Live mounts; works for a P and for a PR under a frame pair (2026-11-30)
- [x] 3. Program path, scrubber tied to the editor line, runs on drafts (2026-11-30)
- [x] 4. Reference positions offline (2026-11-30; connected-robot comparison moves to slice 5, which supplies the robot's positions)
- [x] 5. Reference position read/write over KCL (2026-11-30 built on a fake controller; 2026-12-01 read-only capture and one write + restore of slot 10 on 317-079, V9.40, at Brian's go-ahead)
- [x] 6. Launch SimBot from FanucStudio, loaded and kept in sync (2026-12-01, built and verified in Chromium; uncommitted, awaiting Brian's review)
- [x] 6b. Rework after review (2026-12-01): SimBot not bundled (local path), unused slots, DO number + comment writes, review fixes, stale-bridge guard, 64-slot fixture. Built on fakes, nothing against a robot, uncommitted.
- [x] 7. Reference position builder in SimBot, result sent back (coordinates, no PRs, with the DO number and name; built and verified 2026-12-01, uncommitted, awaiting review)

## Log

- 2026-11-30: plan written. Nothing committed.
- 2026-11-30 slice 1 done, nothing committed. Files: tools/sync-simbot.js, js/sim/* (generated),
  js/simkit.js, test/sim-tests.js, wiring in js/app.js (state.sim + per-library store
  fanuc-tp-studio.sim.v1.<lib>, rebuildDerived calls SimKit.use + pointFindings, Positions "Reach"
  column + model line), index.html script tags, css.
  SimBot (uncommitted, ASK BRIAN before committing there): src/lsparse.js gained exported parseStep
  (parseLS behaviour unchanged); src/kinematics.js configOf now wraps every axis by 360 (found by the
  round-trip test: J2=281 vs -79 picked the wrong elbow); tools/test_config.mjs has a test for it.
  SimBot suites: 23 of 23 pass. js/sim is generated from that uncommitted state (header says
  "+uncommitted"); re-run `node tools/sync-simbot.js` after SimBot is committed so the header is a clean hash.
  Version bump (js/version.js) is left for the commit.
- 2026-11-30 slice 1b done, nothing committed (see section above).
- 2026-11-30 slice 2 done, nothing committed.
  Known limits: Positions judge the SAVED program, not the editor draft (the Path panel runs drafts);
  only group 1. (PR targets are judged since 1b.)
- 2026-11-30 slice 3 done, nothing committed. Verified in the in-app browser on a scratch bridge (empty state,
  port 48917, testdata backup): viewer and editor, both scrubber directions, a draft changing the run (4.4 s ->
  9.7 s), dark, 375 px. Not verified: file://, touch, a real robot, programs bigger than testdata's.
- 2026-11-30 slice 4 done, nothing committed. Verified in the in-app browser on a scratch bridge (empty state, port 48917,
  testdata backup re-opened to read SYSTEM.VA): the table, 15 of 15 DOs agreeing, a what-if flagged as a disagreement
  and undone, a made-up position, the Path panel strips and a click on an ON span. 375 px looked at once (the editor
  now scrolls sideways). Not verified: file://, a connected robot, a folder picked in the browser (importFiles path),
  a backup on a network share (it reads one more 2.3 MB file).
- 2026-11-30 slice 5 done, nothing committed, nothing sent to a robot. Browser check on a scratch bridge wired to a
  fake FTP + fake KCL controller (loopback only): read, edit, confirm text, one set, read-back, re-read, the
  'edited' mark clearing, a refusal while a program 'runs', the Live line. Not verified: any real controller, the
  real reply shape, BOOLEAN / enabled-position writes on hardware, file://, a folder import path.
- 2026-12-01: read-only capture and one approved write + restore on 317-079 slot 10 (see the slice 5 section). Parser bug found by
  the real reply and fixed; running-task rule now takes a bridge-owner list (ATSHELL for this cell). All four suites and SimBot's 23 pass.
  Nothing committed (FanucStudio or SimBot). Slot 10 on the robot is back to its original state; its two snapshots are in
  backups/pre-refpos.
- 2026-12-01 slice 6 done, nothing committed in either repo, nothing sent to a robot. FanucStudio: sim/SimBot.html, the SimBot button,
  window sync, simkit raw files + buildWorkspace, tests. SimBot (uncommitted): opener handshake in viewer.js, validators in workspace.js,
  SimBot.html rebuilt. js/sim headers say +uncommitted again until SimBot is committed and re-synced.
- 2026-12-01 slice 6 rework, nothing committed, nothing sent to a robot. SimBot no longer bundled (settings/env/sibling, `/simbot/SimBot.html`,
  path endpoint). Reference positions: all 64 slots with taught/unused, Show unused, the DO number and comment now written (lib/kcl.js widened on Brian's
  say-so; CLAUDE.md NOT edited and is out of date), enabled slots written offline, results kept until dismissed, stale-bridge guard (header + refused
  robot writes), the full real 64-slot reply as a fixture. All four suites + SimBot 23/23 + Playwright (backup, fake controller, stale bridge, SimBot paths) pass.
  Not verified: any real controller for the new fields, `$ENABLED` and enabled-slot writes, whether `$ENABLED = FALSE` drops the DO, a PAUSED task.
- 2026-12-01 slice 7 built, nothing committed in either repo, no robot contact. SimBot: fitRefPos / windowEnvelope (refpos.js), refbuild.js, the Build panel, tools/test_refbuild.mjs; FanucStudio: refValidatePosition / refFromBuilder, the simbot.refpos handler, tests; js/sim re-synced. Second review of the write path fixed first (own-files stale check, comment edge spaces, DO clash on every slot, unknown outcome, LAN path redaction), build 164.
  All four suites + the release test + SimBot 24/24 + sync --check pass; Playwright: reference positions 29 + 12, SimBot sync 31, SimBot paths 14, builder 49.
- 2026-12-01 later: Send to robot no longer asks (Brian: tested on 317-079, works). Every refusal, the saved before-values, once-each sends and the result panel (was/is per field, kept until dismissed) stay; the confirm box's text (DO name, program lines writing it, the offline note) is gone. Also: the ref table scrolls (10 rows), Tab keeps focus across the editor's re-render, "Put the numbers back" is "Read from robot" on a robot library, the per-axis "checked" row is gone, settings.json got refposIgnoreTasks [ATSHELL] on Brian's bridge.
- 2026-12-01 later still: the Positions tab has two columns, tables on the left and the selection's arm on the right, held there (a PR, a P and a reference position all use it, so it no longer jumps). "Import from backup…" on the reference positions: pick a backup folder, its SYSTEM.VA ($REFPOS1) and SYMOTN.VA are read in the browser; the robot is compared by name and axis travel (same / same with different travel / different / not confirmed), anything but the first two arrives DISABLED; per row a target slot, notes for a taught target, a DO already used, a DO this robot lacks, a name the controller would not take (cleaned and said), an angle outside this robot's travel; imported as what-ifs on this library's own copy of the slot, nothing sent. simkit: refImportPrepare / refImportRow / refImportRetarget / refImportTargetNotes / refImportApply / refStore; tests in sim-tests, Playwright (scratchpad) 20 checks. "Make one from the arm pose" is gone from the page (to SimBot's builder). Another session was editing js/app.js in the same period (Read button, quieter summary line): its changes are not covered here.
- 2026-12-01 after the commits (uncommitted): **fit a window to a box** and **the tool point zone**. SimBot `rbFitBox` (refbuild.js): two opposite corners in a UF/UT, the tool keeps the orientation and arm configuration it has now; the centre is the IK of the box's middle, J1-J3 grow round-robin in shrinking steps until the next step would let the tool point out, the wrist carries a window the caller gives (it moves the faceplate/tool, so it takes room from J1-J3 and is part of the test), the centre is nudged for the curvature, then a denser grid (7 per position axis) shrinks it 2% at a time until it holds. Returns the window, how much of X/Y/Z it fills, which faces stopped it and notes (a joint window is curved: it can't fill a box). Sample-based, not a proof; 4000 random poses stay inside the box to 0.5 mm in the tests (also in a turned user frame and with a 200 mm tool). In the Build panel: corners, wrist, Fit window / Clear fit; the fit stands in for the fit from points (points are then only judged against it); the box is drawn white beside the yellow zone; kept in the workspace (edits.refbuild.fixed). Zone: SimBot rows get "show where the tool point is while this is on"; FanucStudio's editor gets "show the tool point zone" (remembered) with a tool pick (default the lowest UT, else the faceplate), drawn as a cloud and box in the arm view, which closes in on it (`SimKit.refZone`). Verified in Chromium (box_e2e 12 checks, zone view); not on another robot model, not against a real controller.
- 2026-12-03 (uncommitted): the zone is drawn as its own SURFACE, not its bounding box: `windowSurface` (SimBot refpos.js; 24 polylines, the J1-J3 window's 12 edges and 12 face middles carried through the arm, wrist at the centre) in SimBot's views and FanucStudio's. A tool point inside the old box was often not ON at all (other joint combinations reach it); Brian's Ref 8 was ON-off by J2 with the TCP "inside". The cloud and the size (its bounding extent) stay. **Edit an existing position** in SimBot's Build panel: an Edit list of the loaded positions loads one's window (angles, windows, name, DO, enabled, slot) as the window being built, with the numbers it started with kept; edit the angles/windows as numbers (changed ones marked, the old beside them), fit it to a box starting from its own arm shape, add ON/OFF points to check it, the grey zone is what it had and the size shows (was ...); Undo restores it; Keep here makes it an edit of the controller position (Undo edits puts the controller's numbers back), Send to FanucStudio defaults to its slot. `rbBeginEdit`, `rbCleanEditing`, a fixed window may have no box. edit_e2e 17 checks; box, builder, SimBot sync and import e2e still pass.
- 2026-12-11 (SimBot committed, FanucStudio uncommitted, build 178): two motion-model fixes in SimBot, js/sim re-synced.
  **CNT handover** (SimBot blend.js): a corner is split at its point of closest approach to the taught point (coarse scan, then a
  golden-section search on the joint-space curve; samples laid out evenly on each side so pace sees no false spike), not at the
  middle of the curve, which is the closest point only when both legs are trimmed alike. The corner's time moves with the handover
  (first move ends later by the time to reach that point, second starts later by the same, total unchanged; every kept sample's
  `f` restated against the new duration). The reported `blend.mm` is that closest distance: on testdata's `_PK_CONV`, the clamped
  CNT100 at line 66 now ends 1.5 mm from PR[30] where the coarse grid said 12.7, and the J CNT50 at line 57 ends 78.7 mm off
  (was 83.9, with the closest sample inside the next move). **J-move configuration** (SimBot kinematics.js `ikTaught`, motion.js):
  joint motion to a Cartesian target goes to the taught configuration (`N U T, 0, 0, 1`: letters pick the arm shape, turn numbers the
  J1/J4/J6 angles), the same rule as the Positions reach check, so a PR with J6 turn number 1 arrives near 360 on the path as it does
  in the reach view (was the nearest solution, a full turn off); no configuration, or a shape that cannot reach, falls back to the
  nearest solution (with a warning for the latter). `test/sim-tests.js` needed no expectation change (the path tests already compare
  position k with move k's last sample). `node test/server-tests.js` has two SimBot-path failures whenever a bridge holds port 8663
  (it did here; the sibling note of 2026-12-11 explains); the other three suites and SimBot's 24 pass.
- 2026-12-03 (uncommitted): zone drawing is hard because a joint window is a curved solid. Two other ways in, both in SimBot's Build panel: **Fit to a path** (`rbFitPath`): pick a program and a line range, the poses of those moves are ON and the rest of the run OFF; the tightest window is widened (margin on every axis) as far as the OFF poses and a mm tolerance allow; the zone's stray from the path is measured (point to path segment), not assumed, and a window that cannot meet it, or an OFF pose inside it, is reported with the window it is. A joint window around a path that moves several axes at once is a box around a diagonal: a 14 degree sweep strays ~240 mm, a 2 degree one ~27 mm. The path is drawn green with the furthest-stray point. **ON map** (`rbOnMap`): for the tool orientation at the window's centre and its arm shape, a 11x11x11 grid through the box (or the zone) coloured ON/OFF by solving each point for joints and testing the window: the honest picture of which tool points are ON. path_e2e 9 checks; tests in test_refbuild.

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

### Slice 5: KCL over HTTP (verified on 317-079, V9.40, no login, 2026-11-30)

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
- Write rules, none optional:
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
  A cell program such as `_PK_CONV` makes 0 moves until its inputs are set; the panel says so.
- Both directions: scrubbing marks the move's line (editor: `ln-path` in the colour overlay, so no text moves
  and the caret is untouched; viewer: `.cline.path-cur`); a caret/click on a line moves the scrubber to that
  line's move (first run at or after the current one; a line that does not move belongs to the move before it).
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

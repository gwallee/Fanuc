# FANUC TP Program Studio

Zero-dependency web app + Node bridge for viewing, editing, checking, and
managing FANUC teach-pendant programs (.LS) over FTP/HTTP. Built by Brian
Jalufka (DAC Robotics) with Claude. Users are FANUC integrators — they know
TP; keep UI text terse, prefer code over prose, colors over bold.

## Hard rules

- **Zero runtime dependencies.** Plain JS (no modules — must work from
  file://), Node http/net only in the bridge, hand-written FTP client in
  lib/ftp.js. Never add npm packages.
- **Bump the build** in `js/version.js` on every pushed change; it shows in
  the header and is how stale caches are diagnosed.
- **Run before pushing:** `node test/run-tests.js`,
  `node test/server-tests.js`, `node test/tunnel-tests.js` and
  `node test/sim-tests.js`. Browser smoke tests (Playwright) are written
  per-change in the session scratchpad, not committed.
- **Never hand-edit `js/sim/*`** (generated from SimBot by
  `node tools/sync-simbot.js ../SimBot`; `--check` detects drift). Fix shared
  maths in SimBot's `src/`, run its tests, re-sync. See `docs/sim-port.md`.
- **Reference-position writes (lib/kcl.js) are the narrowest door in the
  bridge:** only `$PERCHPOS`/`$PERCHTOL`/`$ENABLED` of `$REFPOS1[1..64]`,
  built from numbers, each `set var` sent once and never retried, nothing sent
  unless a read answers, no program is running (tasks named by the bridge's
  owner excepted), the slot is still the copy the page edited and the
  before-values are on disk. Never widen it, and never touch a robot with it
  without Brian's say-so.
- The controller **deletes a program when LS→TP translation fails** on
  upload. The snapshot → STOR → verify → auto-restore flow in server.js is
  what makes editing safe; never weaken it. Uploads must never retry. The
  optional baseline check (editor's copy vs the snapshot read) sits between
  snapshot and STOR and must stay there: a changed copy means nothing is sent.

## Map

- `server.js` — bridge: static files + /api/* (robot FTP/HTTP proxy, pooled
  FTP connections, safe upload, backups, subnet scan, robots.json).
- `lib/tunnel.js` — optional SOCKS5 tunnel for robots this PC has no route to
  (`"tunnel": "127.0.0.1:1080"` in settings.json, or env `FANUCSTUDIO_TUNNEL`).
  Every robot connection (robotGet, FTP control + data, probePort) is opened
  with `tunnel.connect()`; it is plain `net.createConnection` unless the proxy
  is listening and the robot is on none of this PC's subnets. Never retries.
  Through it `socket.remoteAddress` is the proxy's: use `socket.tunnelTarget`.
- `lib/ftp.js` — FTP client (passive mode; FtpError.code 400–599 = protocol
  error, connection still good). `lib/comset.js` — register/IO renaming.
  `lib/kcl.js` — reference positions over KCL (`GET /KCL/show%20var…`,
  `set%20var…`): plan/parse/`writeSlot` with every safety rule; endpoints
  `GET /api/robot/refpos`, `POST /api/robot/refpos/write` in server.js,
  before-values in `<data>/pre-refpos/`. Real replies: `test/fixtures/`.
  `FANUCSTUDIO_HTTP_PORT` (test seam), `refposIgnoreTasks` in settings.json.
- `js/app.js` — the whole UI (one IIFE; `state` at top; render() rebuilds).
  Doc model: `state.docs.{left,right}` tab strips, `state.active`, drafts in
  `state.editDrafts` keep unsaved editor text safe across every re-render.
- `js/parser.js` (.LS + iPendant HTML unwrap, file-line→program-line),
  `js/analyzer.js` (xref/call graph), `js/linter.js` (checks),
  `js/vaparse.js` (NUMREG/POSREG/IOSTATE/ERRALL/PRGSTATE),
  `js/flow.js`, `js/diff.js`, `js/qr.js`, `js/colsel.js` (column-selection
  text ops; the mouse/key handling lives in buildEditorCore),
  `js/complete.js` (editor completion: register/I-O names, CALL/RUN program
  names; text side only, the popup lives in buildEditorCore),
  `js/alarms.js` + generated `js/alarms/<FACILITY>.js` (offline alarm text).
- `js/daccheck.js` + `dac-standard.json` — DAC Robotics template checks (Checks tab →
  "DAC checks" button; CLI `node js/daccheck.js <backup folder> [-v|--json|--table]`).
  Rules O1-O5, P1-P3, P5, N1, N3, N5, N6, S1-S5, H2-H4 from the 2026-11-06 robot program review (label, call and unlabeled-I/O checks stay with the Program checks, never duplicated); every number,
  name and spelling comes from the JSON (edit it, not the code; `decisions`
  holds the six open questions). Scratch programs (`-BCKED*`, `TEST`, `TST_*`…)
  are kept out of the graph/xref/lint and listed under H2. Regression:
  `test/dac-tests.js` (synthetic + the 23 CellStudio backups when present).
- Robot simulation (ported from SimBot, which stays upstream; plan, decisions
  and per-slice notes in `docs/sim-port.md`): `js/sim/*.js` GENERATED
  (kinematics, interpreter, motion/blend/pace, refpos, model library),
  `js/simkit.js` (FanucStudio's side, no DOM: reach verdicts, PR reach, program
  run, reference positions), `js/robotview.js` (canvas wireframe). In the UI:
  Positions tab (reach, PR list, reference positions), Code tab **Path**
  panel (scrubber tied to the listing, runs on `state.editDrafts`), Live
  (CURPOS pose). Per-library sim data in localStorage `fanuc-tp-studio.sim.v1.<lib>`.
- `js/tpsyntax.js` — TP grammar + shape dictionary checks.
  `js/tpshapes.js` is GENERATED by `node tools/build-shapes.js [folders]`
  (mines real listings; defaults backups/ + testdata/).
- `testdata/` — a real robot backup (77 programs, NUMREG/IOSTATE/POSREG).
- `tools/build-release.js` — portable Windows zip (bundles a pinned,
  checksum-verified node.exe; `Build Distribution.bat` double-click wrapper,
  `tools/release-zip.ps1` zip helper). APP_FILES is a whitelist — a new
  top-level file must be added there or it is not shipped. Output is
  `dist/` (gitignored); rebuild after every build bump before sharing.
- Signed self-updating install (build 142, ported from CellStudio 123/130):
  `launcher/` (launcher.js, `Start FanucStudio.bat`, `Start FanucStudio
  hidden.vbs`, `Open FanucStudio.vbs`, release-public-key.pem from
  `tools/release-keygen.js`) installs per user in `%LOCALAPPDATA%\FanucStudio`
  (`FANUCSTUDIO_HOME`): `bin\node.exe`, `app\<build>\` (verified, newest two),
  `state\` (robots.json, settings.json, logs). `tools/publish-release.js`
  → `S:\zz_Resources\FanucStudio\releases\` (key `%USERPROFILE%\.fanucstudio`,
  git gate + `build-<N>` tag, `--retire`/`--unretire`, `--no-git` for tests);
  node.exe is referenced from CellStudio's share (`--shared-runtime`) when
  identical. server.js under the launcher (env `FANUCSTUDIO_LAUNCHER` /
  `_RELEASE` / `_UPDATE_SOURCE`): ping adds build, and for loopback pages only
  `me`, `stateDir`, `release {build, verified, source, commit, update,
  retired}`; `POST /api/bridge/restart|uninstall` (loopback + same-origin +
  JSON only, 409 while a robot write is in flight). **Nothing may be written
  into ROOT of an installed copy** (an extra file voids the build), and
  **backups are never deleted**: backups + pre-upload/pre-delete snapshots go
  to `Documents\FanucStudio` (`FANUCSTUDIO_DATA`), backup folders inside the
  install are refused, and uninstall stops if one is configured. Page: sidebar
  foot (`#release-foot`). Test: `node --test tools/test-release.js`.
- PWA: manifest.webmanifest, sw.js (network-first, never caches /api/),
  icons via `node tools/build-icons.js`.

## Conventions that bit us before

- The editor is a transparent `<textarea>` over a colored copy
  (`.editor-hl`): every overlay character must align 1:1 with the typed
  text — never inject or reflow text in the overlay, and keep the overlay
  sized to the textarea's clientWidth/Height (scrollbar drift).
- Syntax checker philosophy: the GRAMMAR decides errors (what the
  controller refuses); the shape DICTIONARY only answers "have my robots
  used this form" and must never flag combinations the grammar validates —
  scalar types, repeat counts, boolean-expression contents, terminations
  and motion-option combos are all non-novelty. A controller-written line
  must never be an error (run-tests enforces this over testdata).
- Pendant quirks: padded indices `LBL[ 610]`, live state injected into
  comments (`DI[1:ON :Auto Mode]`, `GI[2:65456:Name]`), two-column FLG rows
  in IOSTATE.DG, logs with .LS extensions (only /PROG files are programs).
- Program names prefixed `A_`/`_` are the shop's own; everything else is
  controller furniture (sidebar hides it by default, and with it a missing
  callee only furniture calls: SV_ADJST → ACSET, `furnitureOnly` in linter.js).
- Program libraries live in IndexedDB through `js/libstore.js` (`libs`, opened
  before `init()`; memory copy, so reads stay synchronous); only view/sim/prefs
  keys are localStorage. A failed write must show (`paintUnsaved`), never be
  swallowed. The registers/PR/SR/I-O last read for each library sit beside it in
  a database of their own (`vals`); tables take them only through `valuesOf()`
  (`LibStore.valuesFor`), and only a `live` one may be edited.
- Sidebar/library is per-robot (`setLibrary`); slow importers capture
  `libGen` and drop results after a switch. A robot you only have a backup
  of gets `backup:<name>` — the name IS the id, so rename moves the stored
  keys. Register/IO names (`buildExtern`) come from the ACTIVE library and
  nowhere else: a connected robot speaks only for its own.
- git: commits as Brian (`-c user.email=brian.jalufka@dacrobotics.com
  -c user.name="Brian Jalufka"`), imperative subject + body explaining why,
  "build N" line at the end.

## Tracking

`BACKLOG.md` in this folder is the ordered list of what is next, what waits on Brian, what was parked and what shipped (dated).
Read it at the start of a session and update it when something ships. The cross-app view is `..\TRACKER.md`.

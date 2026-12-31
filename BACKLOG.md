# FanucStudio backlog

Seeded 2026-12-18 from `WISHLIST.md`, `docs/sim-port.md`, `CLAUDE.md` and past sessions. Sections: Next up (priority
order, items come off the top) · Waiting on Brian · Parked · Done (dated). Cross-app view: `..\TRACKER.md`.
`WISHLIST.md` stays as the long-form wish list; this file is the short ordered one.

## Next up

1. **Verify the sim port on hardware** (`docs/sim-port.md` "not verified"): `$ENABLED` writes and enabled-slot writes, PAUSED
   task behaviour, controllers other than the ones tried, `file://` and touch for the sim panels. Needs a robot and Brian's
   go-ahead for each write.
2. **Verify the editor's in-use check on real controllers** (`WISHLIST.md` 2026-11-05) before relying on it for shared editing.
3. **"Only in the library" cleanup right after Import** (session 2026-11-23): offered, not built.
4. **Rebuild `dist/FanucStudio-portable-win-x64.zip`** if the ZIP is still handed out: it is build 179 (2026-12-11), the share is 193.
5. **Merge the two bridges' `robots.json`** (installed bridge on 8642 vs repo bridge): offered 2026-12-11, status unknown.
6. **PR/SR value editing** (`WISHLIST.md`; SNPX or similar). Needs a design first: it is a write path.
7. **Multi-user edit reservations** (`WISHLIST.md`): coordinate edits across users of the shared install.
8. **Native wrapper** (`WISHLIST.md`): lowest priority.

## Waiting on Brian

- `CLAUDE.md` refpos hard rule still names only `$PERCHPOS/$PERCHTOL/$ENABLED`; `$DOUT_INDX` and `$COMMENT` were added on
  Brian's say-so (`docs/sim-port.md`, 2026-12-01). Brian edits `CLAUDE.md` himself.
- Was the bridge auto-start at login (Startup-folder shortcut, session 2026-10-21) ever set up?

## Parked

- **Running Studio from the robot's FR drive** (2026-10-29): Brian not sure how to make it work; revisit if asked.
- **three.js / meshes inside FanucStudio**: SimBot stays a separate app and upstream; Studio only hosts `SimBot.html`.

## Housekeeping

- Remote branches `claude/test-ae182b` and `editor-precision-history-positions` are leftovers (session 2026-11-06).
- `settings.json` `simbot` path points at a `%TEMP%\fs-simbot-file-*` folder; `.claude/launch.json` `bridge-stub` points at an
  old scratchpad script.
- Sessions for ABOT Monitor, Crimson Handler, IOLinkTools, PLC Reviews and RobotCalc were run from this folder; start those
  from their own folders.

## Done

Reconstructed from git and sessions; from here on add an entry per published build.

- 2026-12-31 — Build 193 (published 2026-12-31): backup ticks are only what was ticked by hand (they followed whichever robots answered,
  and a second open window could put old ticks back), with a tick-all box in the header; Flow: jumps up are amber again (they had
  become the same blue as down), arrowheads along every jump, both ends on hover, the graph fills the window when Call order is folded, and the
  resize grip works.
- 2026-12-29 — Build 192 (published with 193): sidebar **Open folder** writes the showing library as `.LS` files to
  `Documents\FanucStudio\libraries\<library>\` (`libraries\` beside the bridge for a ZIP/git copy) and opens it in Explorer
  (`POST /api/library/folder`, this PC's page only; leftovers are named, never deleted).
- 2026-12-17 — Build 191: program cross-reference, libraries in IndexedDB, values follow the active library, sidebar program comment, group I/O.
- 2026-12-14 — Live tab polling fixed (ABOT Dashboard's approach); read timeouts for robots that never answer; hover values for PR/R.
- 2026-12-01 → 03 — SimBot port (`js/sim`, Positions/Path panels), refpos read/write over KCL verified on 317-079 (builds 165–169).
- 2026-11-17 → 24 — Flow filters, Live tab from the ABOT Dashboard hand-off (144–149); SOCKS tunnel, flags, dark contrast (156–161).
- 2026-11-10 — Signed self-updating install ported from CellStudio (142/143).
- 2026-11-05 → 06 — Change detection before upload (136); DAC template checks + `dac-standard.json` (140).
- 2026-10-22 → 27 — Offline alarm dictionary; backup-only libraries (116); New program / Save as copy (121); delete on robot (123); autocomplete (130).
- 2026-10-08 → 12 — Editor syntax check with mined shape dictionary; column selection (102).
- 2026-09-02 → 04 — Phone QR, ComSet register/I-O rename, split view, Flow zoom, backup sweep.
- 2026-08-28 — First commit.

# Session Log

Catch-up file for picking this project back up after `/clear` or a new session.
**Most recent entry at top.** Keep entries short — what changed, what state it's
in (released / uncommitted / proposed-but-not-built), and what's open. Full
detail lives in commit messages and the conversation itself, not here.

Check `git status` / `git log -5` against this file's "uncommitted" claims —
this file can go stale, git can't.

## 2026-12-29 (3.0.0-beta.3 release)

- Beta 3 contains every entry below marked "uncommitted" down to 2026-12-22: Tanking Mode, warrior Evasive/Defensive timers, Mend timer, leaderboard purge + loading prompt. Pre-release on GitHub with the installer; `latest.yml` intentionally not attached, as with beta 1/2.
- Left out of the commit: `scripts/`, `src/icon/basketweaver-repo-card.*`, `.claude/`. None of the features have been tested in game yet.

## 2026-12-29 (Tanking Mode) — uncommitted

- New `TANKING_MODE` toggle (default off; Settings > Tracking and tray). Window grows 104 -> 176 px (`overlayHeight()` in config.ts, `setTankingMode`/`applyOverlaySize` in main; shifts up if it would leave the screen). Cells 1-4 = swings of the round, 5 = kick/bash/backstab, 6 = flurry/rampage/NPC riposte/5th+ swing, plus an NPC swing track aligned with the weave track.
- `src/main/incoming-parse.ts` (regexes) -> `INCOMING_ATTACK` / `INCOMING_BURST` -> `src/renderer/incoming-tracker.ts` (pure: batching, routing, interval inference) -> `src/renderer/tank-panel.ts` (shared drawing). Source is the chat log in all modes: the Zeal pipe only says "X missed".
- Interval = smallest recurring gap over all pairs of round starts, so an out-of-phase off hand doesn't halve it. Tolerances/timeouts are constants in incoming-tracker.ts.
- The overlay styles now use `cfg.WINDOW_HEIGHT` (not `canvas.height`) for footer / grade / summary, since the canvas can be taller.
- Tests: `tests/incoming-parse.test.ts`, `tests/incoming-tracker.test.ts`. Run in the app with a simulated log (both styles, resize, bottom of screen, Rogue Mode). Open: not tested in game; check the inferred interval on a real mob, before and after slow. If the mode is on at launch with a shifted-up window, turning it off doesn't move it back down.

## 2026-12-29 (Warrior Evasive / Defensive timers) — uncommitted

- New `BUFF_CHANGED` buffs `evasive` / `defensive`, emitted by log-reader (both paths) and zeal-reader via `tryEmitWarriorStance`. Patterns are anchored to "You assume ...", so other players' "<Name> assumes ..." lines never trigger. No class detection: only warriors can produce the line.
- 180 s active, 900 s base reuse, min level 52 / 55 (eqmacemu-src `CastDiscipline` / `DisciplineUseLevel`); level 60+ = 7:48 / 10:30. Uses the shared `discReadyAt`. Chip, depleting bar (Innerflame's row), banner and `disciplinesUsed` as for the Monk discs.
- Tests: `tests/warrior-disciplines.test.ts`. Not run in-app; no log with the player's own "You assume ..." line was found, the text comes from the server's spell data.

## 2026-12-23 (Mend skill timer) — uncommitted

- New `EvType.MEND_USED`, emitted by log-reader (both paths) and zeal-reader on `MEND_PATTERNS` (config.ts): success, critical, worsen and fail lines all start the timer; "Ability recovery time not yet met." does not match. Strings/reuse verified against eqmacemu-src (`Handle_OP_Mend`, `MendReuseTime = 290`, timer = 289 s, `MEND_REUSE_SEC` in `shared/discipline-timers.ts`).
- `overlay-core` keeps `mendReadyAt` (separate from the shared `discReadyAt`; persists through death/zone). Both overlays draw a green "MEND m:ss" header chip via `drawDisciplineChip` after the DISC chip; hidden when ready or never used.
- Not run in-app; no settings toggle (disciplines have none either). Only starts counting once a Mend is seen in the log — a timer already running when the app starts isn't known.

## 2026-12-22 (local leaderboard purge + loading prompt) — uncommitted

- `LeaderboardManager`: when the local file reaches 2000 fights (`PURGE_TRIGGER`), it's trimmed to the top 500 by `totalDps` overall (`PURGE_KEEP`), in `addRecord` and on `load()`. The per-mob top-100 prune still runs first. Purged records that were still `pending` upload are dropped too.
- Leaderboard window shows a spinner "Loading leaderboard…" row until the first data arrives (empty-state text now only shows after load). Typecheck clean; not run in-app.

## 2026-12-14 (Tank Death Monitoring) — uncommitted

- New `TANK_DEATH_MONITOR` toggle (default on, Tracking tab "Tank Death"). `src/main/tank-monitor.ts` is a pure state machine: raid-chat chain lines (`X tells the raid, 'D&D 333 CH - Name - 100%'`, `CHAIN_RE` in log-reader) establish a tank after 10 s on one name; 3 consecutive casts on another name swap it; 30 s gap resets the candidate, 5 min idle forgets the tank. `has been slain by` for the tank emits `EvType.TANK_DIED` (global check in `processLine`, no early return, skipped when `noGlobal`).
- Overlay: red "⚠ TANK DOWN: name" banner + synth `tank_down` two-tone alarm (`overlay-core` case, `audio-manager.makeTankDown`).
- Tests: `tests/tank-monitor.test.ts` (state machine + LogReader). Typecheck clean apart from the known `mob-ac.ts` residual. Not run in-app; thresholds (10 s / 3 casts / 30 s / 5 min) are constants in tank-monitor.ts.

## 2026-12-12 (jump list icons) — uncommitted

- Jump List tasks used `process.execPath` as icon (electron.exe in dev -> default Electron icon). Added `src/icon/basketweaver.ico` (PNG-embedded 16–256, built from the PNGs), shipped as `resources/icon.ico` via extraResources; `updateUserTasks` uses it in both modes. Needs a restart (and for a packaged build, a rebuild) to see; Windows may cache the jump list icons.

## 2026-12-12 (clip detection rework) — uncommitted

- Clip model: a weave swing too late in the interval (within one offhand delay of the predicted 2H swing, round already closed) clips the next 2H swing. Earlier "early key / late round" heuristic REMOVED (wrong model).
- Root bug: `RhythmEngine.isClip` required `!notes.some(active)`, but upcoming notes are pre-generated as `active`, so it almost never fired. Condition dropped.
- Grading: `clippedRounds` counted once per lost swing (`lastClipSwingTime`); a clip revokes the closed round's weave/keystroke credit. A weave landing after the 0.5 s round-cluster close but before the clip zone now retro-credits the closed round (previously lost). Grade screens show "(N clipped)". Feedback: `OverlayCore.clipFeedback` (error sound, red wash, "CLIPPED" banner), once per clip.
- Follow-up: clip zone is now [next 2H - offhand delay, next 2H + 1 interval] with no round open, so cascaded weaves swung before a held-back 2H returns still clip (one count per lost 2H swing). Banner reads "WEAVE CLIPPED".
- Double weave: a 2nd separate weave swing in one 2H interval (gap > max(400ms, half offhand delay) from the 1st; extras like flurry/Wu land within ms) now clips too (`RhythmEngine.countClip`, `intervalClipped`/`intervalFistTs`, reset on each new 2H round). Revokes the interval's credit whether or not the round has closed.
- Trace-driven fix (basketweaver-weave-trace-1797113695008.json, deliberate cascades): clip zone upper bound REMOVED (a 12 s cascade ran 7 intervals past predicted; 1-interval bound missed the 2nd weave); feedback now per distinct weave swing (`clipEvents`, gap > max(400ms, half offhand delay)) instead of once per lost 2H swing (cascade weaves were flagged isClip but silent); when the 2H finally returns after a clip, the skipped 2H slots are added to `roundCount` (failed opportunities) and `clippedRounds`. Known: FIST_ATTACK riposte lines count as weave swings in the clip zone.
- Mistimed key presses are now errors too (`RhythmEngine.onWeaveKeyAttempt`, called first in `handleWeaveKeyPressed`): round closed and press in [next 2H - offhand delay, next 2H - 250ms] or > next 2H + 300ms -> error feedback, no scoring/DW arming. Trace showed ~7 of 24 presses in the cascades produced no swing event, so swing-only detection missed them. `weaveErrors` = every flagged attempt (press + swing within 400ms = one); grade screens now show "(N errors)" from it instead of `clippedRounds`.
- Second trace (…1797114105425.json): error dedupe split in `noteErrorEvent` — presses distinct at > 250 ms (was 400, swallowed a 384 ms double press); a swing merges with a press flagged within 500 ms (key->swing lag was up to 350 ms) or a swing within 400 ms.
- Untested in-app; `weave-clip` trace marks each detection. Leaderboard payload unchanged.

## 2026-12-12 (weave audio mode) — uncommitted

- New `WEAVE_AUDIO_MODE` (standard | allHit | noRollWhiff), radios in Audio tab ("Weave Feedback Audio"). allHit: weave miss + DW no-roll play `punch` (`weaveMissSound()`, `playDwNoRollCue`); noRollWhiff: no-roll plays `whiff`. Overrides DW_NO_ROLL_MODE's sound choice when not standard; DW_NO_ROLL_MODE=off and FIST_SOUND_ON_MISS=off still silence their cues. Typechecks; not run in-app.

## 2026-12-12 (final++) — cleanup + exact haste (uncommitted; prior work committed as f6b63a7)

- Removed: tray "Mainhand Delay" submenu, Shift+T DW test hotkey, `AudioManager.cleanup()`/`testDwRollFail`.
- Header haste (top right) now shows the live `HASTE_PCT` instead of the time-weighted fight average (which crawled toward the value). The weighted average is still used for leaderboard records.
- Zeal Full exact haste: `OverlayCore.trackZealSwingTick` uses the pipe's per-swing tick (GetTickCount64) on mainhand rounds; over a clean run (>=4 rounds, same interval within 4%) haste = baseDelay / (span/N) - 1, rounded to a whole percent, sets HASTE_PCT / PUNCH_INTERVAL / GOOD_WINDOW and locks out the coarse median calibration for 8 s. Checked offline against zeal-reader.log: converges to 81% (base 30) within +-0.3%.
- "DW no roll constantly" report was user error (wrong hotkey), no code issue.

## 2026-12-12 (final+) — M key removed

- Removed the overlay's `M` audio toggle (it flipped the overlay's audio without telling main, so tray/Settings drifted and a tray "Audio" click could appear to do nothing). Audio is now changed only from Settings or the tray/jump list, always as an absolute value (`AudioManager.setEnabled`; `toggle()` deleted).

## 2026-12-12 (final) — absolute on/off flags

- Six relative `TOGGLE_*` IPC channels (audio, buff sound, pin, rogue, dynamic weaving, offhand timer) replaced by one `APPLY_FLAGS` carrying absolute values (`src/shared/flags.ts`, `sendFlags()` in main, `onApplyFlags` in the overlay, `AudioManager.setEnabled`). Settings, tray, jump-list args and the startup sync all use it, so the overlay can't drift from the saved state.
- Known gap: the overlay's own `M` key still toggles audio locally without telling main (tray/Settings checkboxes go stale until next change).
- Weapons "single source" deliberately NOT done: the weapon keys in settings.json are the fallback used before a character is identified (Log mode start-up), so removing them would start with default weapons. Per-character file stays authoritative once a character is known.
- Uncommitted: debuff interval merge, Tracking tab reorder, APPLY_FLAGS.

## 2026-12-12 (late night) — committed 46669e1; debuff interval merged, Tracking tab reordered

- Committed the streamlining work locally (46669e1, not pushed).
- Five per-debuff repeat intervals -> one `DEBUFF_AUDIO_DEBOUNCE_MS` ("Repeat interval (ms)" on the Debuffs tab); an old saved `ROOT_AUDIO_DEBOUNCE_MS` is adopted on first load.
- Tracking tab order is now Tracking Source (+ Select Log File row) -> Weapon & Timing -> Weave Key -> Monk/Weave detection -> Leaderboard -> Ignored -> Rogue -> Quick Actions (last). Pure reorder, no ids changed.
- Still open: weapons single source of truth, absolute-value toggle channels, `fs.watch` auto-detect.

## 2026-12-12 (night) — small Phase 2 follow-ups

- Wu/debuffs in Zeal Full confirmed working by the user. Schema `modes` for Wu + debuff keys now `ALL`. `rgbaHex()` (memoised hex->rgb) shared in overlay-anim; banner word-wrap cached per (font,width,text) in both overlays.
- Still open: `fs.watch` auto-detect, debuff debounce collapse, weapons single source, absolute-value toggle channels, Tracking tab Setup/Common regroup.

## 2026-12-12 (evening) — Zeal Full Wu sidecar follow-up

- User saw no Wu banners in Zeal Full. LogReader `noDamage` mode verified by a test (`tests/wu-sidecar.test.ts`: kick+strike -> WU_PROC, no LOG_DAMAGE), so the suspect was the sidecar not surviving startup: `applyCharacterWeapons` inside the pipe-character callback can restart the whole Zeal reader and tear the sidecar down. Sidecar now starts last in the callback, only if that reader is still the active one. It also announces itself: info banner "Debuffs / Wu: <file>" or a warning banner if no `eqlog_<name>_*.txt` is found (plus a debug-monitor entry). If the banner never shows, the sidecar isn't starting - check that first.
- Auto-detect is intentionally greyed in Zeal Full (the pipe's character picks the log).

## 2026-12-12 (later still) — Zeal Full: debuffs/Wu via log sidecar, DW no-roll fixes

- **Zeal Full now reads the chat log for debuff alerts + Master Wu only.** `LogReader` got a `noDamage` option (damageOnly parsing, but drops LOG_DAMAGE/CRIT_HIT/LOG_ACTIVITY so nothing double-counts the pipe). `startZealLogSidecar()` (index.ts) tails `eqlog_<pipe character>_*.txt` from the last-used log folder (`last_log.txt`), re-pointing when the pipe's character changes; Select Log File in Zeal Full feeds only the sidecar. Auto-detect is disabled in Zeal Full (pipe decides the character). Settings: Debuff/Wu sections are no longer greyed in Zeal Full.
- **False "No DW roll" in the first round (Zeal Full):** a key pressed on/just before the first mainhand swing was timed from the swing, but the weave swing arrives ~200-330 ms *after the mainhand* (first round of the saved log: +229..+326), so a 200-300 ms delay fired too early. `armDwNoRoll` now times from `lastMainhandSwingTs + 120`, and refuses to arm if a weave swing already landed after the key. Also: ~13% of real offhand swings carry skill id 4 and were dropped as "special attacks" in `zeal-reader.processMelee`; an offhand swing animation (hand secondary, anim 6) is now always a swing. If first-round false positives persist, record a Weave Trace and look at `dw-check` / `dw-no-roll-fired`.
- **DW no-roll text** now shows where the miss text sits on the track (`dwNoRollFlash`, orange "— DW no roll"; HC: a wider chip in the MISS chip's place) instead of a centre banner.
- **Phase 5 done — shared overlay core.** New `src/renderer/overlay-core.ts` (`abstract class OverlayCore`, ~1,500 lines): event handling, weave/DW-no-roll feedback, rogue tracking, buffs, history, leaderboard record, frame loop, trace hooks. `RefinedOverlay` / `HighContrastOverlay` now only hold palette, layout (`computeLayout/hzCenter`), `spawn*` visuals, `draw*`, and style hooks: `bannerStyle()` (all banner wording/colour; HC = uppercase), `pushBigBanner()` (HC queues crits), `extraAnimating()/updateVisuals()` (Refined particles, HC banner queue), `spawnParticles()`. Overlay files 5,015 -> ~3,840 lines total; bundle 565 -> 510 kB. Drift was reconciled to Refined's behaviour (e.g. HC now re-seeds disciplines at combat start, same whiff timing, same MAX HIT/backstab-miss handling); HC keeps its own wording/colours. `main.ts` types `overlay` as `OverlayCore` (no more `as any`). Backups of the pre-merge files were only in the temp dir, git has the last commit.
- Still open: Phase 2 per-frame allocation/measureText caching + `fs.watch` auto-detect; Phase 3 debuff-debounce collapse / weapons single source / remaining toggle channels -> absolute values; Phase 4 Setup/Common regroup of the Tracking tab. Nothing committed.

## Known issues (open)

- `tasklist scan failed` appears occasionally with no stderr/exit code logged,
  so the cause is undiagnosable. (`findEQProcessIds` error callback.)
- Unrelated tsc residuals (not part of the normal build): `audio-manager.ts`
  Float32Array lib-typing quirk; `mob-ac.ts` JSON vs composite-project file list.

---

## 2026-12-12 (later) — Streamlining plan: Phases 0–3 done, 4–5 partly done

**Status: UNCOMMITTED, builds clean, NOT tested in the live app.** Plan: `~/.claude/plans/i-want-you-to-zesty-nova.md`.
- **Phase 0:** vitest 2.x (Vite 5 compatible), `tests/rhythm-replay.test.ts` replays two recorded Weave Traces
  (`tests/fixtures/`) through RhythmEngine and snapshots round/weave/interval bookkeeping. Scripts: `npm run check`
  (build + tests), `typecheck`, `typecheck:main` (tsc for src/main needs `--module esnext --moduleResolution bundler`).
- **Phase 1 (dead code) done:** DW circle flash, arcade scoring in RhythmEngine, unused overlay methods, 4 unused
  sounds, ~40 unused Config keys, Key-2 weave key, lane lines, unused IPC channels/preload methods, TRACKING_SOURCE
  tracer, `weaponTrackOnly`, leaderboard getters. (Audit was wrong about BackstabTimer/EvadeTimer getters — they ARE used.)
- **Phase 2 (perf/correctness) done:** buffered `capped-log` (flush 500ms, on quit, before opening the log); EQ process
  scan now adaptive (2s searching, 10s connected, kicked on pipe close) + `windowsHide`; `saveSettings` coalesced to one
  write ≤300ms (flush on close/quit) + memoized `configDir`; COMBAT_START forward throttled to 400ms; frame limiter no
  longer aliases on 144/75Hz; idle overlay renders at 15fps and pauses when hidden; hot trace payloads guarded; hybrid
  no longer double-emits global events (damage reader `noGlobal`) and both log readers get attack-type updates; Tray kept
  referenced + destroyed on quit.
- **Phase 3 (settings plumbing) done:** `src/shared/settings-schema.ts` = one table of ~36 "plain" settings (type,
  range, overlay-mirrored?, which tracking modes use it). It drives `loadSettings` (validated/clamped), `writeSettingsNow`,
  the `SETTINGS_GET` snapshot, `SETTINGS_SET` (generic branch before the switch) and ONE `CONFIG_PATCH` push to the overlay
  (live + full sync at `did-finish-load`). 16 per-setting IPC channels/preload methods/listeners deleted. Latency Comp.,
  Clip Window, Target Offset now actually reach the overlay (TARGET_OFFSET now shifts the scoring-window note targets in
  RhythmEngine); WINDOW_OPACITY/TARGET_POSITION_PCT/WEAVE_WINDOW_MS/INFERRED_DW/FIST_SOUND/SHOW_ALL_CRITS/OFFHAND_CRUSH/
  BANDOLIER_OFF_DELAY now persist. Startup now syncs AUDIO_ENABLED/BUFF_SOUND_ENABLED to the overlay (was skipped → Settings
  and overlay could disagree). `tests/settings-schema.test.ts` guards key typos/defaults. Not converted (side effects, kept
  as explicit cases): tracking source, overlay style, weapons, volumes, pinned/click-through/always-on-top, debuff
  toggles that flip overlay state (audio, buff sound, dynamic weaving, offhand timer), rogue mode, auto-detect, weave key.
- **Phase 4 (settings UI) partly done:** new **Advanced** tab (timing knobs, DW no-roll tuning, sound thresholds/debounce,
  always-on-top mode, Diagnostics incl. the Show Debug Options toggle + debug tools); Rogue options hidden until Rogue Mode is
  ticked; always-visible "Log · Hybrid only" chips + a one-line description under the tracking radios; label/tooltip fixes
  (Target Position is horizontal, Weave Window default, "Offhand Uses Same Damage Verb…"); Save & Close → Done.
- **Phase 5 step 1 done:** `src/renderer/overlay-anim.ts` holds the 10 byte-identical helpers (Banner, GradeScreen, RogueSummary*,
  bestWindowDamage, Shard, constants) — both overlays import it (~230 lines removed).
- **NOT done yet:** Phase 2 leftovers (auto-detect `fs.watch`, regex prefilters, lazy fanfare/enrage buffers, per-frame
  allocation/measureText caching); Phase 3 leftovers (collapse 5 debuff debounces into one, weapons single source,
  convert remaining toggle channels); Phase 4 leftovers (Setup/Common regroup of the Tracking tab, Character Level move);
  Phase 5 main step (WeaveFeedback + OverlayCore base class, reconcile the Refined/HighContrast drift — see plan file).
- Removed `WEAVE_KEY2_*`: users who set a second weave key in an old version lose it (there was no UI to set it).

## 2026-12-12 — Weave feedback hardening, DW no-roll rework, Weave Trace

**Status: UNCOMMITTED, build clean, none of it tested live.**
- **Tracking source persistence** (`index.ts`): `saveSettings` no-ops until `loadSettings` ran; atomic
  write (tmp+rename, `.tmp` recovery); startup logs `restored TRACKING_SOURCE=` to zeal-reader.log.
  Cause of the earlier "starts on log" launches never confirmed (an older build rejecting `zealfull`
  and writing `log` back is the leading theory).
- **DW no-roll** (both overlays, `armDwNoRoll`): arms only on a weave-key press within
  `DW_KEY_AFTER_MAINHAND_MS` (1000) after a mainhand swing, no weave swing since, one per round;
  fires if no weave swing within `DW_ROLL_FAIL_DELAY_MS` (100). A press up to 250ms before its
  mainhand event is re-checked on the swing. Both values are now Settings (Weave Key Monitoring
  section) and persisted. `dw_ok` chirp made ~40% quieter. "Keystroke Grading" checkbox restored,
  relabelled "Weave Key Monitoring" (still the KEYSTROKE_GRADING flag; key monitoring/no-roll run
  regardless of it).
- **Zeal Full held weave-miss** now flushes after 400ms instead of waiting for the next mainhand round.
- **Weave Trace** (Settings → Debug area, opt-in, in-memory, off each launch): `main/weave-trace.ts`,
  `renderer/weave-trace.ts`, `shared/weave-trace-types.ts`. Records raw pipe (melee verbatim; non-combat
  LogText type-only), `event-out` (main classification), `debug:*` classify entries, `key-hook` (weave key
  only), and overlay `event-recv` / `key-recv` / `fist-eval` / `weave-miss-*` / `dw-*` / `audio` plus a 10Hz
  `runway` heartbeat and `window-open/close` edges. Renderer entries carry `runway.*` in ms relative to `rt`.
- **SUSPECTED, unverified:** `ev.ts` crosses IPC on the MAIN process clock but the overlays compare it with
  renderer-clock values (`lastCombatActivity = ts`, high-contrast `adjTs`/`isInWeaveWindow`, inferred-DW
  window check). `event-recv.clockOffsetMs` in a trace measures the offset. If it is large, normalise `ev.ts`
  on receipt in `renderer/main.ts`.

## 2026-12-10 — "Zeal Full" tracking source (pipe-only, hand-tagged swings)

**Status: UNCOMMITTED, build clean, not tested against a live Zeal 1.5.2 client.**
Third `TRACKING_SOURCE` value `'zealfull'` (Settings > Tracking > "Zeal Full"). No log
file is read. Source of truth was the Zeal source dump in `C:/Projects/ZealTest`
(`named_pipe.cpp` `write_melee`): with `/pipemelee on`, every own swing is a pipe message of
outer type **11** with inner JSON `{target, skill_type, damage, result, miss, hand:
"primary"|"secondary"|"unknown", hand_src}`. (The pasted excerpt had no tags in it — the
`[mainhand][zeal]`/`[missOnly]` lines are Basketweaver's own debug output, and type 1004 is
`CHANNEL_MYMELEESPECIAL`, not offhand.)
- `zeal-reader.ts`: `{ full: true }` option; `processMelee()` maps primary → MAINHAND_CRUSH,
  secondary (or primary while the weave bandolier is active) → FIST_ATTACK; hit/miss from `miss`;
  non-swing skills / unknown hand → MISC_DAMAGE; backstab (skill 8) → BACKSTAB_ATTACK in Rogue
  Mode. In full mode LogText 265/267 and damage-bearing 271 are ignored (would double count).
  Emits throttled LOG_ACTIVITY from any pipe traffic; banner if 265 arrives but no melee
  message follows (player forgot `/pipemelee on`).
- `index.ts`: `startZealFullReader()`, `isZealSource()`; startup needs no log path.
- Known gaps vs hybrid/log: no ZONE_CHANGED, MOB_ENRAGED/ROOTED/TASHED/SLOWED/SNARED, WU_PROC,
  or proc/spell damage (melee msgs exclude spells; those came from the log). Player ripostes
  can't be told apart from swings in the pipe data (stale-animation → "unknown"/"primary").
- **Riposte fix (Hybrid + Zeal Full, `zeal-reader.ts`):** the counter-attack is an unmarked hit,
  so it was counted as a mainhand swing and moved the track. Now damage-only (MISC_DAMAGE) via
  (1) a credit banked by any pipe text matching `YOU riposte` (or "riposte" on 266/268 lines),
  consumed by the next own hit within 2s, and (2) Zeal Full only: a swing with `hand_src:"weapon"`
  after an `"animation"` swing has been seen (real swings always have an animation packet).
  Log mode already had the credit mechanism (`LogReader.consumeRiposteCredit`). UNVERIFIED live:
  the exact pipe text of the trigger line, and whether the server sends a swing animation for ripostes.
  Debug monitor category `riposte` shows which signal fired.
- **Special attacks / weave audio (Zeal Full):** swings are `SWING_SKILLS` (0,1,2,3,28,36) only,
  minus kick/round-kick animations (1, 11) and any swing with `hand_src:"weapon"` once an
  animated swing has been seen. Everything else is MISC_DAMAGE (no audio). Unknown skill ids log
  a `zeal-melee-skill` warning once. Whiff/miss chip is now per weave round (all weave swings
  missed), both overlays: Zeal Full tags events with `data.round` (bumped per mainhand swing) and
  the overlay holds a weave miss until the next mainhand swing / MOB_DIED / COMBAT_END (no timer);
  Log/Hybrid (no tags) use a 400ms grace timer (`WEAVE_ROUND_GRACE_MS`). Fixed a `` typo
  (backspace char) in `RIPOSTE_PROC_RE`. Wu bonus "strike" extras: NOT separately handled —
  no timing-window filter by request; only the no-animation rule can catch them. Needs a pipe
  capture of a Wu proc (look at skill_type/hand_src/anim) if they still leak.
- **Wu extras in Log/Hybrid (`log-reader.ts` `checkWuExtra`):** eagle strike/tiger claw print the
  generic "strike"/"claw" verbs, which are also fist verbs, so Wu bonus hits became FIST_ATTACK and
  their misses weave whiffs. A strike/claw line within 150ms (chain cap 400ms) of a kick-family
  attempt is now damage-only (MISC_DAMAGE / LOG_DAMAGE misc; missOnly drops it). Debug category
  `wu-extra`. Zeal Full does not use verbs; if Wu still leaks there, get a pipe capture.
  Also: audio.setTrigger() in both overlays + `audio-rapid` debug lines name the event behind each cue.
- **Zeal Full cue volume:** events carry `tick` (Zeal `t`) + `hand`; overlays play crush/punch once per
  sound+hand+tick (`playCueOncePerTick`). Scoring/damage still count every swing. Specials emit no event.
- **Weave explosion missing on in-window hits (both overlays + rhythm-engine):** (1) FIST_ATTACK overwrote
  `lastFistAttackTs` before `computeActiveWeaveBoxRect` ran, so with dynamic weaving the box start
  (= swing + offhand delay) landed past the window end for late swings -> null rect -> no explosion; now
  measured from `prevFistAttackTs`, falling back to the undelayed box. (2) `isInWeaveWindow` ignored notes
  already scored 'hit' by the weave keypress (keystroke grading); now included. Not verified live.
- **Weave key monitor (DW no-roll check):** the machinery already existed (uiohook hook in `index.ts`,
  `handleWeaveKeyPressed`, `dwPendingTs` timer, 'DW no roll' flash) but the Settings picker had been
  dropped in 2.3.0. Restored a single-key picker (Tracking tab > Weave Key Monitor; WEAVE_KEY_CODE/DISPLAY,
  Select/Clear; key slot 2 left in the plumbing, no UI). Fixed a clock bug: the press timestamp came from
  the main process's `performance.now()` (different origin than the renderer's), so the in-window check
  was wrong; `main.ts` now stamps the press on receipt. Added a 'DW no roll' banner + `dw-no-roll` debug
  entry in both overlays. Secondary check only: grading is unchanged (KEYSTROKE_GRADING untouched);
  ignored while Inferred DW Checks is on. Not verified live (needs real key presses).
  With "my misses" hidden in EQ chat filters the server sends no miss packets at all.

---

## 2026-11-07 — Release v2.5.0

**Status: RELEASED (v2.5.0).** Bundled all the uncommitted 2026-11-01..06 work (disc timers,
debug monitor, settings tabs, capped logs, Zeal update check, memory detection removal,
weave2h fix). Also: banners word-wrap to canvas width (`wrapBannerText` in both overlays);
"Log not updating" threshold 60s -> 15s, reset by a throttled (5s) `EvType.LOG_ACTIVITY`
heartbeat from `log-reader.ts` on any non-empty log line. Notes in the GitHub release.

---

## 2026-11-06 (latest+3) — Bandolier set "weave2h" misread as the weave set

**Status: UNCOMMITTED.** Not a parsing bug: weave-set detection was `name.includes("weave")`,
so "weave2h" (the 2H set) counted as a weave set too, and both swaps looked like weave
swaps. New `isWeaveSetName()` in `log-reader.ts` (used by log-reader + zeal-reader) rejects
names that also contain 2h / 2-hand / two hand. "weave1h" and "gWeave" still match. Build clean.

---

## 2026-11-06 (latest+2) — Settings window split into tabs

**Status: UNCOMMITTED.** `settings.html`/`settings.ts`: tabs Tracking (default; Quick Actions,
Tracking Source, Weave Detection, Weapon & Timing, Leaderboard, Ignored Characters, Rogue
Mode) > Display > Audio (volumes, triggers, Wu) > Debuffs. Ignored Characters is a
collapsed-by-default `<details>`. Build clean; not viewed live.

---

## 2026-11-06 (latest+1) — Direct memory weapon detection removed entirely

**Status: UNCOMMITTED.** Removed as too invasive (ReadProcessMemory on eqgame.exe could
alarm users). Deleted `src/main/eq-memory.ts`, the `koffi` dependency, the
`MEMORY_WEAPON_DETECTION_ENABLED` setting + Settings checkbox, the memory poll/apply
code in `zeal-reader.ts`, and the `memory-detection-disabled` IPC. Weapon detection is
now /mystats and BW2H/BWOH macros only. `zealVersion` is still parsed from
"/zeal version" (feeds the Zeal update check); `zealVersionUnverified` is gone. Dead
`announce` flag handling remains in the overlays (harmless, defaults true). The
ERROR_ACCESS_DENIED known issue is moot. Build clean.

---

## 2026-11-06 — Log files capped at 50MB with a rolling buffer

**Status: UNCOMMITTED.** New `src/main/capped-log.ts` (`appendCappedLog`) now backs all
three file logs in `%APPDATA%\Basketweaver`: `zeal-reader.log`,
`leaderboard-upload.log`, `updater.log` (previously 512KB wipe-to-empty, 512KB
wipe-to-empty, and unbounded respectively). When an append would exceed 50MB it
drops the oldest lines down to 40MB (cut lands on a line boundary; temp-file +
rename swap, falls back to in-place rewrite if the file is locked), so the newest
data is always kept and trimming happens once per ~10MB, not every write. Size is
cached per path, so normal appends don't stat. Verified with a scaled-down
(1000/800 byte) test: size never exceeded the cap, file started on a full line,
newest lines kept, no leftover .tmp. The in-memory debug-monitor buffer (10k
entries) and the exported debug JSON are separate and unchanged.

---

## 2026-11-06 (later) — zeal-reader.log review: pipe retry backoff + wand false-positive

**Status: UNCOMMITTED.** From the user's real log (Nov 3–6): (1) one EQ client with
no Zeal pipe (PID 28492) was retried every 2s for 35 min = ~3,100 log lines, never
connected. `zeal-reader.ts` now backs off per PID (2s, 4s … cap 30s via
`pipeRetryAfter`) and logs only the first 3 attempts plus every 10th
(`shouldLogPipeRetry`); state is cleared on connect or when the PID exits.
(2) Memory detection disabled itself after the user equipped a *Wand of
Imperceptibility* in primary. `pollMemoryWeapons` now maps any cleanly-read
non-weapon item (wand, shield, held clicky) to an empty slot; only unreadable
garbage (`!plausible`) still trips the safeguard, and the dead non-weapon branch in
`applyMemWeapon` was removed. Side effect: a shield in the offhand no longer
disables detection either. Build clean; untested live.

---

## 2026-11-06 — Discipline cooldown is now ONE shared timer

**Status: UNCOMMITTED. Supersedes the per-discipline model in the two entries below.**
User confirmed the server uses a single shared reuse timer for all disciplines.
Replaced the per-discipline `discReadyAt` map (and `applyDiscReadout` nearest-match
heuristic, now deleted) in both overlays with `discReadyAt: number` +
`lastDiscName`. Any activation sets it to now + `computeDiscReuseSeconds(thatDisc)`;
`/disc` (`DISC_TIMER`) overwrites it exactly (0 = ready, clears the name). The three
per-disc chips now only show during their ~12s active window; afterwards a single
cooldown chip shows a generic `DISC M:SS` (deliberately not the last-used disc's
name, to save header space; `lastDiscName` removed). `DISCIPLINE_COLORS` added to
`shared/discipline-timers.ts`. Build clean; untested against live EQ.

---

## 2026-11-05 (latest+1) — `/disc` readout syncs the discipline cooldown timers

**Status: UNCOMMITTED, extends the entry below.** New `EvType.DISC_TIMER`
(`{ remainingSec }`, 0 = ready) emitted by `log-reader.ts` (both parse paths via
`tryEmitDiscReadout`) and `zeal-reader.ts` from the server strings in
`eqmacemu-src/utils/UI/eqstr_en.txt` ("You can use a new discipline in %1
minutes %2 seconds." / "You are ready to use a new discipline now."), patterns in
`config.ts` (`DISC_TIMER_PATTERNS`/`DISC_READY_PATTERNS`).
**Key limitation:** the message never names a discipline — the server
(`client_packet.cpp` Handle_OP_Discipline) reports one shared timer (default rule
`UseDiscTimerGroups=false`: one timer for all discs; if true: soonest of 3 groups).
So `applyDiscReadout()` (`shared/discipline-timers.ts`) snaps the already-tracked
disc whose estimate is nearest to the reported time; with none tracked (e.g.
Basketweaver opened after the disc was used) it sets `genericDiscReadyAt`, shown
as a `DISC M:SS` chip, cleared when a tracked disc is next activated. "Ready"
clears everything. Build clean; untested against live EQ.
Also noted: under default server rules the shared timer means using one disc
blocks all others until it expires — our per-disc `discReadyAt` doesn't model that.

---

## 2026-11-05 (latest) — Discipline reuse-cooldown tracker + Stonestance

**Status: UNCOMMITTED, builds on the earlier 2026-11-05 entries.**

Added a reuse/recast cooldown tracker for Monk disciplines and added Stonestance
to the existing active-buff tracking (previously only Innerflame/Whirlwind):

- **`src/shared/discipline-timers.ts`** (new) — `DISCIPLINE_REUSE_DATA` (Monk
  base reuse seconds + min-use level for stonestance/whirlwind/innerflame) and
  `computeDiscReuseSeconds()`, implementing the real server-side level-scaling
  formula from `C:\Projects\eqmacemu-src\zone\effects.cpp`
  (`Client::CastDiscipline`): reuse shrinks 54s per level above the discipline's
  minimum-use level, clamped to [234s, 4320s]. Confirmed the SQL `recast_time`
  column (`utils/sql/git/required/2015_08_26_disc_spells.sql`) is NOT what's
  actually enforced — the hardcoded C++ switch value is. Also pulled exact
  client gained/fade text for Stonestance from that same SQL file's
  cast_on_you/spell_fades columns ("Your body becomes one with the earth." /
  "You are no longer one with the earth.") — verified Whirlwind/Innerflame's
  already-configured text matches the same source exactly.
- **`src/shared/config.ts`**: added `STONESTANCE_GAINED/LOST_PATTERNS` (same
  shape as the existing Innerflame/Whirlwind pairs) and `CHARACTER_LEVEL: 60` —
  the first level/class tracking anywhere in this app, needed only to compute
  the real per-level reuse timer.
- **Detection** (`log-reader.ts`, `zeal-reader.ts`): mirrored the existing
  Innerflame/Whirlwind wiring exactly for Stonestance (regex compile + emit
  `BUFF_CHANGED` at the same branch locations each file already had duplicated).
- **Settings plumbing**: `CHARACTER_LEVEL` round-trips through `SETTINGS_GET`/
  `SETTINGS_SET`, persists via `loadSettings`/`saveSettings`, and live-pushes to
  an already-open overlay window via new `SET_CHARACTER_LEVEL` IPC (mirrors the
  existing `SET_BASE_WEAPON_DELAY`/`SET_PUNCH_INTERVAL` pattern) — new "Character
  Level" number input in Settings (1-65), wired like the existing `weaveWindowMs`
  field.
- **Renderer** (`overlay-refined.ts` + `overlay-highcontrast.ts`, each file's
  own hand-rolled copy, consistent with how every other buff is already done
  here — no shared buff-list component exists):
  - Stonestance gets the same treatment Whirlwind already had (not Innerflame's
    — Innerflame alone has extra leaderboard fight-fraction tracking that
    Whirlwind doesn't, so Whirlwind was the right-sized precedent): a
    `stonestanceUntil` field, a `BUFF_CHANGED` branch, a `drawStonestanceBar()`
    (stone-gray `rgba(150,150,160,`), a header chip, and a `disciplinesUsed` Set
    entry.
  - New `discReadyAt: Record<DisciplineKey, number>` map, set on every
    discipline's activation via `computeDiscReuseSeconds(key, cfg.CHARACTER_LEVEL)`.
    Deliberately **not** cleared in `clearDisciplineBuffs()` (death) — reuse
    timers survive death/zone in real EQ.
  - Rather than a new UI region, extended the *existing* header chip
    (`drawDisciplineChip()`, new shared-per-file helper) so each of the three
    disciplines' chip stays visible after its ~12s active window ends, switching
    to a dimmed `"NAME M:SS"` countdown via `formatCooldown()` until ready, then
    disappearing.
- `npm run build` passes clean; `tsc --noEmit` on both configs shows no new
  errors beyond the two pre-existing unrelated residuals noted in the earlier
  2026-11-05 entry (Float32Array lib quirk, mob-ac.ts JSON composite-project
  nuance).

**Open:** not tested against a live EQ session (can't run EQ/Zeal from this
environment) — ask the user to verify in-app: set Character Level in Settings,
trigger each discipline (or feed matching lines through a test log), confirm
the chip shows active→cooldown-countdown→gone, and that changing Character
Level changes the countdown length on the next activation.

---

## 2026-11-05 (even later) — Removed dead vertical-overlay-mode code

**Status: UNCOMMITTED, builds on the two debug-monitor entries earlier the same day.**

Per the user confirming the vertical overlay orientation was removed/never
shipped (flagged during the tsc triage above as ~20 permanently-dead
`cfg.ORIENTATION === 'vertical'` call sites), stripped it out entirely:

- `src/shared/config.ts`: removed `ORIENTATION` and `VERT_WINDOW_WIDTH`/
  `VERT_WINDOW_HEIGHT` fields (nothing ever set `ORIENTATION` to `'vertical'` —
  no Settings toggle, no tray action, nothing).
- `overlay-refined.ts` / `overlay-highcontrast.ts`: unwrapped every
  `if (cfg.ORIENTATION === 'horizontal') {...} else {...vertical...}` and
  `const vert = ...` branch down to just the horizontal-path body, across
  `windowSize()`, `computeLayout()`, `hzCenter()`, `projectAt()`,
  `rogueProjectAt()`, `drawDynamicWeaveWindows()`, `drawWeaveWindows()`,
  `drawHitZone()`, `drawMissChip()`/`drawMissFlash()`, `drawClipWarn()`,
  `drawDwRollFail()`, `drawWeaveExplosion()`, `spawnBackstabExplosion()`,
  `drawRogueTrack()`. Dropped now-unused destructured values (`hzy`, `sy`,
  `ey`, etc.) along the way.
- Confirmed via `tsc -p tsconfig.web.json --noEmit`: all 11
  `TS2367 "horizontal"/"vertical" have no overlap` errors are gone, no new
  errors introduced. `npm run build` passes clean (renderer bundle ~14KB
  smaller from the dead-code removal).

---

## 2026-11-05 (later) — tsc triage + bandolier set/weave-attempt logging

**Status: UNCOMMITTED, builds on the debug-monitor work earlier the same day.**

Ran `tsc --noEmit` against both `tsconfig.node.json` and `tsconfig.web.json`
(not part of the normal build — electron-vite/esbuild doesn't typecheck) and
triaged every finding:

- **Fixed (safe, mechanical):** duplicate `os` import in `index.ts`; missing
  `resolveJsonModule`/`DOM.Iterable` lib entries (tsconfig gaps vs. each
  other); `settings.ts` had zero top-level import/export so it wasn't a real
  module — `declare global` was silently failing, which is why `window.settingsAPI`
  threw ~40 cascading "does not exist" errors throughout that file. One `export {}`
  fixed all of them. Also added 4 properties to `main.ts`'s `Window.electronAPI`
  type that `preload.ts` already exposed and overlay code already called
  (`onToggleTripleAttackDetection`, `onToggleWeaveExplode`, `onSetBaseWeaponDelay`,
  `sendLeaderboardRecord`) but were missing from the type, causing real
  "property doesn't exist" + implicit-`any` errors. Fixed 3x `tip` possibly-null
  in `settings.ts`'s tooltip closure (narrowing doesn't cross nested function
  boundaries) with an explicit non-null binding.
- **Flagged, not fixed (need a decision, not a type-level patch):**
  - `Config.ORIENTATION` is typed as the literal `'horizontal'` (`config.ts:163`),
    but `overlay-refined.ts`/`overlay-highcontrast.ts` contain ~20 call sites of
    dead vertical-layout code (`cfg.ORIENTATION === 'vertical'`) that can never
    be true — there is no setting/toggle anywhere that ever assigns `'vertical'`.
    Either this is vestigial dead code from an unfinished vertical-overlay
    feature, or a real feature that's missing its Settings toggle. Left as-is.
  - `audio-manager.ts:61` `copyToChannel(samples, 0)` — a TS-lib version quirk
    (`Float32Array` became generic over `ArrayBufferLike` vs `ArrayBuffer` in
    recent `@types`), not a real bug. Left as-is; a cast would silence it if desired.

Also added **bandolier set / weave-attempt debug logging** per request: both
`LogReader.emit()` and `ZealReader.emit()` now intercept `BANDOLIER_CHANGED` (logs
every set name seen + its `isWeaveSet`/`isBackstabSet` flags — surfaces naming
mismatches, e.g. a set that doesn't contain "weave" in its name) and `FIST_ATTACK`
(logs which bandolier set was active at the moment of each weave attempt) into
the debug-monitor ring buffer, via a new `currentBandolierSetName` field on each
reader class. Shows up in the exported debug report under categories `bandolier`
and `bandolier-weave`.

`npm run build` passes clean after all of the above.

---

## 2026-11-05 — Always-on debug ring buffer + exportable debug report

**Status: UNCOMMITTED (working tree only). Last released version: v2.4.22.**

Built a general debug-monitoring feature so a user having trouble (e.g. "my weave
timing is correct but I'm graded F") can export a single file explaining why,
instead of needing a `__DEV__` build and pasted console output:

- **`src/main/debug-monitor.ts`** (new) — bounded ring buffer (cap 10k entries),
  singleton `debugMonitor`, always-on in the main process. Two entry kinds:
  `classify` (why a log line was classified MAINHAND_CRUSH vs FIST_ATTACK vs
  riposte, etc.) and `anomaly` (failed detections, bad config combos, version
  mismatches, I/O errors).
- **Classification tracing** — every existing `__DEV__`-gated `[mainhand]`/
  `[riposte]` debug site in `log-reader.ts` and `zeal-reader.ts` now also writes
  an always-on `debugMonitor.logClassify(...)` entry alongside the untouched
  `console.debug`. This directly answers disputes like the Wu-proc/punch-verb
  classification question investigated earlier this session.
- **Anomaly logging** — wired at existing `console.warn`/`console.error`/
  `WARNING_BANNER` sites that previously went nowhere in a packaged build:
  `zeal-reader.ts` (pipe failures, memory-detection-disabled, unverified Zeal
  offset profile — via a single hook in `log()`), `eq-memory.ts` (koffi load
  failure), `index.ts` (CharWeapons save, updater errors, weave-key monitor
  unavailable, Zeal-outdated), `leaderboard-manager.ts` (upload-log/save
  failures), `log-reader.ts` (log file open/read errors).
- **Renderer-detected anomalies** forwarded over a new fire-and-forget IPC
  channel (`DEBUG_LOG_EVENT`, `window.debugAPI.logEvent`, exposed from
  `preload.ts`): "Swing Timer Mode" entry (no mainhand weapon detected — the
  likely cause of several "graded F despite good timing" reports) in both
  overlay variants, and the 4 audio-manager.ts failure sites (throttled to 1
  report/5s per instance).
- **Export**: new `DEBUG_EXPORT` IPC handler in `index.ts` (`buildDebugReport()`
  + `dialog.showSaveDialog`, first use of showSaveDialog in this codebase) writes
  a JSON file (app/OS/Zeal version, a config snapshot, all buffered entries) to
  a user-chosen path. Redacts the real Windows username out of the serialized
  JSON before writing (`redact()`) since this file is meant to be attached to
  Discord/GitHub reports. Settings UI: new "Export Debug Report" button next to
  the existing Diagnostic Log row (`settings.html`/`settings.ts`), same
  inline-text-swap pattern as `btnOpenZealLog`.
- No behavior changes to scoring/detection — purely additive instrumentation.
  `npm run build` passes clean; a standalone `tsc -p tsconfig.web.json --noEmit`
  surfaces a large pile of **pre-existing** unrelated errors across the renderer
  (this project isn't typechecked that way day-to-day — esbuild/vite transpiles
  it) — none reference `debugAPI`/`debugMonitor`/`DebugEntry`.

**Open:** not yet tested against a live EQ session (no way to run EQ/Zeal from
this environment) — verify in-app that the export button produces a sane file
and that classify/anomaly entries actually populate during real combat.

---

## 2026-11-01 (later) — Confirmed direct-memory read remains the only viable path for auto weapon detection

**Status: no code changes this session — reconfirms prior decision, nothing to commit.**

Thread: user wanted to revisit whether Zeal exposes more than previously thought for
automatic weapon-swap detection (no `/mystats`). Re-verified against actual Zeal C++
source (not just memory of last session):
- Confirmed again, by reading the exact code that builds every pipe message
  (`named_pipe.cpp`'s `LabelNames`/`GaugeNames` maps + the `player`/`raid`/`group`
  blocks), that **zero equipment/weapon data crosses the named pipe** today.
- Found that Zeal's `get_attack_timer_gauge()` (`labels.cpp:168-220`) — which drives
  EQType 34, the native "attack recovery timer" gauge — reads `CharInfo->InventoryItem[12]`
  (Primary) and applies haste via `ModifyAttackSpeed()`. This is the exact same struct/
  offsets `eq-memory.ts` already reads externally via `ReadProcessMemory` — confirms our
  existing approach targets the right data, it's just not reachable any other way.
- Checked the user's `NillipussUI_1440p` EQUI skin (`C:\Projects\TAKPv22\uifiles\NillipussUI_1440p`):
  its target-window swing-timer bar (`EQUI_TargetWindow.xml`, `<EQType>34</EQType>`,
  `<Fill>AttackDelay</Fill>`) is just UI XML binding to that same native gauge — confirms
  EQUI XML is a pure display/skin layer with no ability to add new data to the named pipe.
  Only C++ changes to `named_pipe.cpp` could do that.
- Drafted (then reverted, at user's request) a ~15-line patch to `named_pipe.cpp` that would
  have added `primary_weapon`/`secondary_weapon` fields to the existing per-tick `player`
  pipe message. **User does not want Zeal source files edited** — this path is closed for
  now. If revisited later, the patch is simple and was verified against the real struct
  layout (`GAMEITEMINFO`/`GAMEITEMCOMMONINFO` in `game_structures.h`), just never compiled.

**Decision: sticking with the direct-memory-read feature already built last session**
(`src/main/eq-memory.ts`, wired into `zeal-reader.ts`) as the long-term approach. No
other avenue (pipe, gauges, UI XML mods) can supply this data without either patching
Zeal or asking its maintainers to add it upstream — neither is happening right now.

**Open:** same as last session — the memory-read feature is still untested against a
live EQ process, and `OFFSET_PROFILES` only has one verified entry (`1.4.8`).

---

## 2026-11-01 — Zeal pipe limits, direct-memory weapon detection, update checker

**Status: all UNCOMMITTED (working tree only). Last released version: v2.4.22.**

Thread: user wanted instant/automatic offhand-weapon-swap detection. Worked
through what Zeal's pipe actually exposes (dug into the user's local Zeal C++
source at `C:\Projects\Zeal`), concluded the pipe has no equipment data at all —
only `/mystats` text, chat, gauges/labels (HP/mana/stats/buffs), position, raid/group
roster. Landed on three incremental features instead of one silver bullet:

1. **`/mystats` offhand auto-detect** (`log-reader.ts`, `zeal-reader.ts`) — the
   "Melee Secondary:" line was already arriving but discarded by a guard regex
   that never actually matched real output. Now parsed and applied the same way
   mainhand already was. New `EvType.OFFHAND_WEAPON_DETECTED`.
2. **Zeal `/pipe` (PipeCmd, outer.type=4) channel wired up** in `zeal-reader.ts` —
   was being silently dropped entirely before. Lets a `/pipe BW2H ...`/`/pipe BWOH ...`
   macro update weapon tracking without printing to chat.
3. **Direct memory read of equipped weapons** (`src/main/eq-memory.ts`, new) — opt-in
   toggle, Hybrid mode only (`Config.MEMORY_WEAPON_DETECTION_ENABLED`). Uses `koffi`
   (new dependency) to call `ReadProcessMemory` on eqgame.exe directly: reads
   `CharInfo->InventoryItem[12/13]` (Primary/Secondary) for name/delay/damage/type/skill,
   polled every 1s in `zeal-reader.ts`. Offsets are hardcoded addresses transcribed from
   the Zeal source (see file header) — **tied to one exact client build, not
   auto-updating**. Safeguard: mirrors Zeal's own `is_weapon()` check; disables itself
   + shows a warning banner if a slot reads back as a non-weapon OR implausible garbage
   (new `plausible` flag — printable-name/VA-range/type-enum sanity checks).
4. **Zeal version awareness** — parses `/zeal version` chat output (user has to run it
   manually once; nothing auto-announces it), feeds an `OFFSET_PROFILES` table in
   `eq-memory.ts` keyed by version string (currently only has `'1.4.8'`, the version
   that was verified against source). Unknown version → falls back to that profile +
   flags itself unverified in Settings/diagnostics. **No code can derive new offsets for
   future Zeal versions — that always requires someone reading that version's source.**
5. **Zeal GitHub release checker** (`src/main/zeal-update-check.ts`, new) — polls
   `github.com/CoastalRedwood/Zeal` releases/latest, compares to the version detected
   in (4), shows a one-time info banner + Settings row if outdated. Checks every 6h,
   cheap re-compare every 30s.

New `EvType.WARNING_BANNER` (generic banner, `code`/`level` fields for main-process
reaction + info-vs-warning coloring) — used by safeguards above and the update checker.

**Open / not done:**
- Bandolier-set-name → weapon mapping (let `BANDOLIER_CHANGED`'s `setName` drive an
  instant weapon-delay lookup with zero macro overhead) was proposed and discussed in
  depth but the user pivoted to direct-memory-read instead — never built.
- None of this session's work has been tested against a live EQ process — can't run
  EQ/Zeal from this environment. Memory offsets in particular need real verification.
- Nothing above has been committed or released yet.

---

## 2026-10-30 — Offhand weapon Settings bugs (v2.4.21 + v2.4.22 hotfix)

**Status: RELEASED (v2.4.21, v2.4.22).**

- **v2.4.21**: Settings' `SETTINGS_GET` never returned `OFFHAND_WEAPON_NAME`, so
  reopening Settings fell back to a delay-only preset match — displayed whichever
  weapon happened to share that delay first in iteration order ("Acrylia Handled
  Broadsword" for most users). Fixed in `main/index.ts`. Bundled with a pre-existing
  uncommitted Click-Through Overlay feature and a Savagery/Ferocity label caps tweak.
- **v2.4.22 hotfix**: `settings.ts` has its own hardcoded copy of `OFFHAND_PRESETS`
  (doesn't import from `shared/config.ts`) — was missing 18 weapons the real list had,
  including "Sword of Primordial Power". Resynced both lists; verified they now match
  exactly (119 entries). Confirmed version bumps are required for `electron-updater`
  to offer the update on relaunch — can't skip that even for a "no new features" fix.
- Separately explained (no code change): a warrior with 2HS main + 1HS offhand gets
  track-shift during weaves because both weapons share an attack-type verb (e.g. slash),
  and the default config can't tell mainhand/offhand swings apart by text alone. Fix is
  the existing **"Offhand Same Attack Type (timing)"** Settings checkbox
  (`OFFHAND_CRUSH_ENABLED`), which most users with this exact setup don't know to enable.

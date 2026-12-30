/**
 * Event types passed from the main process (log reader) to the renderer.
 * All timestamps are performance.now() values recorded at detection time.
 * These are sent over the IPC channel 'game-event'.
 */

export enum EvType {
  COMBAT_START    = 'COMBAT_START',
  COMBAT_END      = 'COMBAT_END',   // silent end: you died / zoned / logout
  MOB_DIED        = 'MOB_DIED',     // mob you were fighting died → grade + sound
  MAINHAND_CRUSH  = 'MAINHAND_CRUSH',   // data: { damage, hit, line }
  FIST_ATTACK     = 'FIST_ATTACK',      // data: { damage, hit, line }
  OUT_OF_RANGE    = 'OUT_OF_RANGE',     // data: { line }
  CURSOR_BLOCKED  = 'CURSOR_BLOCKED',  // data: { line }
  HASTE_DETECTED  = 'HASTE_DETECTED',   // data: { haste_pct, interval, source }
  WEAPON_DETECTED  = 'WEAPON_DETECTED',   // data: { name, delay }
  OFFHAND_WEAPON_DETECTED = 'OFFHAND_WEAPON_DETECTED',  // data: { name, delay } — from /mystats "Melee Secondary:" line
  MOUSE_CLICK     = 'MOUSE_CLICK',      // data: { x, y }
  MISC_DAMAGE     = 'MISC_DAMAGE',      // data: { damage } — flying kick, item procs, etc.
  WEAVE_SIGNAL    = 'WEAVE_SIGNAL',     // data: { offhandDelay: number } — Zeal /pipe "weave X" macro
  BUFF_CHANGED    = 'BUFF_CHANGED',     // data: { buff: 'avatar'|'savagery'|'innerflame'|'whirlwind'|'stonestance'|'evasive'|'defensive', active: boolean, variant?: 'savagery'|'ferocity' }
  CRIT_HIT        = 'CRIT_HIT',        // data: { damage: number }
  STATS_UPDATE    = 'STATS_UPDATE',    // data: { atkRating?: number, hastePct?: number }
  WEAPON_TRACK       = 'WEAPON_TRACK',       // data: { mainhand: string, offhand: string }
  BANDOLIER_CHANGED  = 'BANDOLIER_CHANGED',  // data: { setName: string, isWeaveSet: boolean, isBackstabSet: boolean }
  LOG_DAMAGE         = 'LOG_DAMAGE',         // data: { damage, source: 'mainhand'|'fist'|'misc'|'backstab' }
  BACKSTAB_ATTACK    = 'BACKSTAB_ATTACK',    // data: { damage: number, hit: boolean, target?: string }
  ZONE_CHANGED       = 'ZONE_CHANGED',       // data: { zone: string } — from "You have entered X."
  WU_PROC            = 'WU_PROC',            // data: { target, mainHit: {skill,damage}, extraHits: {skill,damage}[], roundTotalDamage }
  MOB_ENRAGED        = 'MOB_ENRAGED',        // data: { mobName: string } — "X has become ENRAGED."
  MOB_UNENRAGED      = 'MOB_UNENRAGED',      // data: { mobName: string } — "X is no longer enraged."
  MOB_ROOTED         = 'MOB_ROOTED',         // data: { mobName: string } — target landed a root/immobilize emote
  MOB_TASHED         = 'MOB_TASHED',         // data: { mobName: string } — "X glances nervously about." (Tash line)
  MOB_SLOWED         = 'MOB_SLOWED',         // data: { mobName: string } — target landed a slow-effect emote
  MOB_SNARED         = 'MOB_SNARED',         // data: { mobName: string } — target landed a snare-effect emote
  TANK_DIED          = 'TANK_DIED',          // data: { tankName: string, killer: string } — the chain-healed tank was slain
  INCOMING_ATTACK    = 'INCOMING_ATTACK',    // data: { attacker, verb, result: 'hit'|'miss'|'dodge'|'parry'|'block'|'riposte'|'absorb'|'invulnerable', damage } — NPC melee aimed at you (Tanking Mode only)
  INCOMING_BURST     = 'INCOMING_BURST',     // data: { attacker, kind: 'flurry'|'rampage'|'riposte', victim? } — the attacks that follow aren't part of its normal round (Tanking Mode only)
  INCOMING_CAST      = 'INCOMING_CAST',      // data: { caster, state: 'begin'|'interrupted' } — anyone nearby, players included (Tanking Mode only)
  INCOMING_SPELL     = 'INCOMING_SPELL',     // data: { damage } — a spell hit you; 0 = resisted. The log doesn't say who cast it (Tanking Mode only)
  TANK_DEBUFF        = 'TANK_DEBUFF',        // data: { landed: TankDebuff } | { faded: TankDebuff[] } — threat / attack speed / armor debuff on you (Tanking Mode only)
  TANK_BUFFS         = 'TANK_BUFFS',         // data: { buffs: { name, ticks }[] | null } — harmful spells in the player's buff list, from the Zeal pipe; null = no pipe data (Tanking Mode only)
  TANK_TARGET        = 'TANK_TARGET',        // data: { name: string | null } — live NPC target from the Zeal pipe, '' = none, null = no pipe data (Tanking Mode only)
  TANK_SPELL_LANDED  = 'TANK_SPELL_LANDED',  // data: { caster } — a cast finished, from the Zeal pipe with /pipespells on (Tanking Mode only)
  MEND_USED          = 'MEND_USED',          // data: {} — Monk Mend used (success, critical, worsen or fail all start the reuse timer)
  EVADE_USED         ='EVADE_USED',        // data: { kind: 'hide'|'evade', success: boolean } — Rogue Hide or in-combat Evade triggered (success or fail), reuse timer starts either way
  DISC_TIMER         = 'DISC_TIMER',         // data: { remainingSec: number } — from the /disc command ("You can use a new discipline in X minutes Y seconds." / "You are ready to use a new discipline now." => 0); the message never names a discipline
  LOG_ACTIVITY       = 'LOG_ACTIVITY',      // no data — heartbeat (throttled) emitted when any non-empty log line is read, so the overlay's "Log not updating" check isn't fooled by quiet non-combat periods
  WARNING_BANNER     = 'WARNING_BANNER',    // data: { message: string, code?: string, level?: 'warning'|'info' } — generic user-facing banner; `code` lets main/index.ts react to specific ones (e.g. 'memory-detection-disabled') without string-matching the message; `level` picks banner color (default 'warning')
}

export interface GameEvent {
  type: EvType
  ts: number          // performance.now() at detection (ms)
  data?: Record<string, unknown>
}

export interface HitRecord {
  damage: number
  target: string
  date: string   // formatted wall-clock timestamp
}

// ── IPC channel names ────────────────────────────────────────
export const IPC = {
  GAME_EVENT:        'game-event',         // main → renderer: GameEvent
  LOG_SELECTED:      'log-selected',       // main → renderer: string (path)
  QUIT:              'quit',               // tray → main
  SET_TARGET_POSITION:  'set-target-position',  // tray → renderer: number (pct)
  REQUEST_STATUS:    'request-status',     // tray → renderer
  STATUS_REPLY:      'status-reply',       // renderer → main: { inCombat }
  RESET_TRACK:            'reset-track',             // tray → renderer: hard reset engine state
  SET_CLICK_THROUGH:      'set-click-through',        // settings → renderer: boolean (only takes effect while pinned)
  APPLY_FLAGS:            'apply-flags',              // main → renderer: OverlayFlags (absolute on/off state)
  CLEAR_BUFFS:            'clear-buffs',              // tray → renderer
  FIGHT_HISTORY_UPDATE:   'fight-history-update',    // renderer → main: { label: string, full: string }[]
  SET_OFFHAND_DELAY:      'set-offhand-delay',        // tray → renderer: { delay: number, name: string }
  CAPTURE_MOUSE:          'capture-mouse',             // renderer → main: stop ignoring mouse events
  RELEASE_MOUSE:          'release-mouse',             // renderer → main: resume ignoring mouse events (pass-through)
  OPEN_SETTINGS:          'open-settings',
  MODES_CHANGED:          'modes-changed',      // main → settings: { active, flags, characters } — toggles / active character changed elsewhere
  SETTINGS_GET:           'settings-get',
  SETTINGS_SET:           'settings-set',
  SET_VOLUMES:            'set-volumes',
  TOP_RECORDS_UPDATE:     'top-records-update',
  SET_PUNCH_INTERVAL:           'set-punch-interval',
  SET_BASE_WEAPON_DELAY:        'set-base-weapon-delay',
  LEADERBOARD_RECORD:  'leaderboard-record',   // renderer → main: EncounterRecord
  LEADERBOARD_UPLOAD_MANUAL: 'leaderboard-upload-manual', // leaderboard renderer → main (invoke): re-upload an existing local record, returns { ok, rank?, error? }
  LEADERBOARD_GET:     'leaderboard-get',       // renderer → main: request records
  LEADERBOARD_DATA:    'leaderboard-data',      // main → renderer: EncounterRecord[]
  LEADERBOARD_RANK:    'leaderboard-rank',      // main → renderer: { mobName: string, rank: number }
  GET_LOG_CHARACTERS:  'get-log-characters',    // settings renderer → main: string[] of chars detected in log dir
  ZEAL_STATUS_GET:     'zeal-status-get',       // settings renderer → main: request ZealStatus snapshot
  ZEAL_LOG_OPEN:       'zeal-log-open',         // settings renderer → main: open zeal-reader.log in default editor
  ZEAL_DIAGNOSTICS_COPY: 'zeal-diagnostics-copy', // settings renderer → main: copy a connection-diagnostics summary to clipboard
  CHARACTER_DETECTED:  'character-detected',    // main → renderer/settings: string (auto-detected char name)
  DEBUG_LOG_EVENT:     'debug-log-event',   // renderer → main (fire-and-forget): DebugEntryInput — forwarded into the main-process debug ring buffer
  CONFIG_PATCH:        'config-patch',       // main → overlay renderer: { KEY: value, … } — schema settings (shared/settings-schema.ts)
  WEAVE_TRACE_ENTRY:   'weave-trace-entry',  // renderer → main (fire-and-forget): TraceEntry recorded while a Weave Trace is running
  WEAVE_TRACE_STATE:   'weave-trace-state',  // main → overlay renderer: boolean (is a Weave Trace recording)
  WEAVE_TRACE_SET:     'weave-trace-set',    // settings renderer → main (invoke): boolean start/stop; returns status
  WEAVE_TRACE_STATUS:  'weave-trace-status', // settings renderer → main (invoke): { active, count }
  WEAVE_TRACE_EXPORT:  'weave-trace-export', // settings renderer → main (invoke): save the trace to disk
  DEBUG_EXPORT:        'debug-export',      // settings renderer → main (invoke): write a debug report to disk, returns { ok, path?, error? }
} as const

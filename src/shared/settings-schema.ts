/**
 * Declarative description of the "plain" settings: ones that are just `Config.KEY = value`, optionally mirrored
 * into the overlay window's own Config copy. One table drives:
 *   - loading/saving them (src/main/index.ts loadSettings / saveSettings)
 *   - the SETTINGS_GET snapshot the Settings window reads
 *   - SETTINGS_SET (validate → assign → push to overlay → save)
 *   - the single CONFIG_PATCH message that keeps the overlay in sync (live changes AND startup / reload)
 * Settings with side effects (tracking source, weapons, always-on-top, volumes…) stay as explicit cases.
 *
 * `modes` documents where a setting has any effect; the Settings UI uses it to grey out / label rows.
 */

export type TrackingMode = 'log' | 'hybrid' | 'zealfull'
const ALL: readonly TrackingMode[] = ['log', 'hybrid', 'zealfull']
const LOG_HYBRID: readonly TrackingMode[] = ['log', 'hybrid']

export type SettingDef =
  | { type: 'bool';  overlay: boolean; modes?: readonly TrackingMode[] }
  | { type: 'num';   overlay: boolean; min?: number; max?: number; modes?: readonly TrackingMode[] }
  | { type: 'enum';  overlay: boolean; values: readonly string[]; modes?: readonly TrackingMode[] }
  | { type: 'str';   overlay: boolean; modes?: readonly TrackingMode[] }

const bool = (overlay: boolean, modes: readonly TrackingMode[] = ALL): SettingDef => ({ type: 'bool', overlay, modes })
const num  = (overlay: boolean, min?: number, max?: number, modes: readonly TrackingMode[] = ALL): SettingDef =>
  ({ type: 'num', overlay, min, max, modes })
const en   = (overlay: boolean, values: readonly string[], modes: readonly TrackingMode[] = ALL): SettingDef =>
  ({ type: 'enum', overlay, values, modes })

const ALERT = ['off', 'voice'] as const

export const SETTINGS: Record<string, SettingDef> = {
  // ── Weave key / DW no-roll ────────────────────────────────
  KEYSTROKE_GRADING:        bool(true),
  TANK_DEATH_MONITOR:       bool(true),
  TANKING_MODE:             bool(true),
  TANK_HIDE_TRACK:          bool(true),
  INFERRED_DW_CHECKS:       bool(true),
  DW_NO_ROLL_MODE:          en(true, ['on', 'off', 'hit', 'miss']),
  WEAVE_AUDIO_MODE:         en(true, ['standard', 'allHit', 'noRollWhiff']),
  DW_ROLL_FAIL_DELAY_MS:   num(true, 0, 2000),
  DW_KEY_AFTER_MAINHAND_MS: num(true, 0, 5000),
  // ── Timing (overlay-only; Latency/Clip/TargetOffset previously never reached the overlay) ──
  WEAVE_WINDOW_MS:          num(true, 0, 2000),
  LATENCY_COMPENSATION:     num(true, 0, 1),
  CLIP_AUTO:                bool(true),
  CLIP_DETECTION_WINDOW:    num(true, 0, 3),
  TARGET_OFFSET:            num(true, 0, 1),
  CHARACTER_LEVEL:          num(true, 1, 65),
  // ── Cosmetics / feedback ──────────────────────────────────
  SHOW_ALL_CRITS:           bool(true),
  HIGH_VIS_DISCIPLINES:     bool(true),
  POSITIVE_AUDIO_IN_WINDOW: bool(true),
  FIST_SOUND_ON_MISS:       bool(true),
  TRIPLE_ATTACK_DETECTION_ENABLED: bool(true),
  WEAVE_EXPLODE_ENABLED:    bool(true),
  // ── Sound triggers ────────────────────────────────────────
  CRIT_DAMAGE_THRESHOLD:    num(true, 0, 99999),
  HUGE_ROUND_THRESHOLD:     num(true, 0, 99999),
  WU_PROC_CHANCE:           num(true, 0, 100, ALL),
  WU_DAMAGE_THRESHOLD:      num(true, 0, 99999, ALL),
  AUDIO_DEBOUNCE_MS:        num(true, 0, 5000),
  // ── Debuff alerts (need the chat log) ─────────────────────
  ROOT_ALERT_MODE:          en(true, ALERT, ALL),
  TASH_ALERT_MODE:          en(true, ALERT, ALL),
  SLOW_ALERT_MODE:          en(true, ALERT, ALL),
  SNARE_ALERT_MODE:         en(true, ALERT, ALL),
  ENRAGE_ALERT_MODE:        en(true, ['off', 'voice', 'beep'], ALL),
  DEBUFF_AUDIO_DEBOUNCE_MS: num(true, 0, 60000, ALL),
  // ── Rogue ─────────────────────────────────────────────────
  ROGUE_BACKSTAB_WINDOW_MS: num(true, 100, 800),
  // ── Main-process only (persisted, no overlay copy needed) ─
  OFFHAND_CRUSH_ENABLED:        bool(false, LOG_HYBRID),
  WEAVE_BANDOLIER_OFF_DELAY_MS: num(false, 0, 2000, ['hybrid', 'zealfull']),
  SHOW_DEBUG_OPTIONS:           bool(false),
  LEADERBOARD_OPT_OUT:          bool(false),
}

/** Validate/clamp `value` for `def`. Returns undefined when it is not acceptable (caller keeps the old value). */
export function coerceSetting(def: SettingDef, value: unknown): boolean | number | string | undefined {
  switch (def.type) {
    case 'bool': return typeof value === 'boolean' ? value : undefined
    case 'num': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
      const lo = def.min ?? -Infinity, hi = def.max ?? Infinity
      return Math.min(hi, Math.max(lo, value))
    }
    case 'enum': return typeof value === 'string' && def.values.includes(value) ? value : undefined
    case 'str':  return typeof value === 'string' ? value : undefined
  }
}

export const SETTING_KEYS = Object.keys(SETTINGS)
export const OVERLAY_SETTING_KEYS = SETTING_KEYS.filter(k => SETTINGS[k].overlay)

/**
 * Discipline reuse/recast cooldown data and math.
 *
 * The server uses ONE shared reuse timer for all disciplines (confirmed by the
 * user), so callers track a single ready-at timestamp, not one per discipline.
 *
 * Base reuse seconds and minimum-use level are the Monk values, plus the Warrior's
 * Evasive and Defensive, read from the eqmacemu server source (C:\Projects\eqmacemu-src,
 * zone/effects.cpp, Client::CastDiscipline): the per-discipline reuse timer is a
 * hardcoded value in that switch statement, NOT the `recast_time` column in the
 * spells_new SQL table (that column is vestigial/unused by the actual reuse logic).
 * Gained/lost chat text was cross-checked against
 * utils/sql/git/required/2015_08_26_disc_spells.sql's cast_on_you/spell_fades columns.
 */

export type DisciplineKey = 'stonestance' | 'whirlwind' | 'innerflame' | 'evasive' | 'defensive'

export const DISCIPLINE_REUSE_DATA: Record<DisciplineKey, { baseReuseSec: number; minLevel: number }> = {
  stonestance: { baseReuseSec: 720,  minLevel: 51 },
  whirlwind:   { baseReuseSec: 3600, minLevel: 53 },
  innerflame:  { baseReuseSec: 1800, minLevel: 56 },
  evasive:     { baseReuseSec: 900,  minLevel: 52 },
  defensive:   { baseReuseSec: 900,  minLevel: 55 },
}

/** How long Evasive / Defensive stay active (CastDiscipline ability_timer = 180000 for both). */
export const WARRIOR_STANCE_MS = 180_000

/** How long each discipline stays active. */
export const DISCIPLINE_ACTIVE_MS: Record<DisciplineKey, number> = {
  stonestance: 12_000, whirlwind: 12_000, innerflame: 12_000, evasive: WARRIOR_STANCE_MS, defensive: WARRIOR_STANCE_MS,
}

/** The running discipline and the share of its duration still left (1 -> 0), or null. Only one can run at a time. */
export function activeDiscipline(until: Record<DisciplineKey, number>, t: number): { key: DisciplineKey; frac: number } | null {
  let best: { key: DisciplineKey; frac: number } | null = null
  for (const key of Object.keys(until) as DisciplineKey[]) {
    if (until[key] <= t || (best && until[key] <= until[best.key])) continue
    best = { key, frac: Math.min(1, (until[key] - t) / DISCIPLINE_ACTIVE_MS[key]) }
  }
  return best
}

/**
 * Mirrors effects.cpp's level-scaling: reuse shrinks 54s for every level above
 * the discipline's minimum-use level, clamped to [234s, 4320s] (3:54-72:00).
 */
export function computeDiscReuseSeconds(key: DisciplineKey, characterLevel: number): number {
  const { baseReuseSec, minLevel } = DISCIPLINE_REUSE_DATA[key]
  let level = characterLevel
  if (baseReuseSec < 1620 && level > 60) level = 60
  const reuse = baseReuseSec - (level - minLevel) * 54
  return Math.min(4320, Math.max(234, reuse))
}

export const DISCIPLINE_COLORS: Record<DisciplineKey, string> = {
  stonestance: '#9ca3af',
  whirlwind:   '#c084fc',
  innerflame:  '#e89020',
  evasive:     '#38bdf8',
  defensive:   '#facc15',
}

/** High Visibility Disciplines: the same hues, dark enough to keep the overlay's text readable on top. */
export const DISCIPLINE_FILLS: Record<DisciplineKey, string> = {
  stonestance: '#5b616d',
  whirlwind:   '#6f2fb5',
  innerflame:  '#a04a00',
  evasive:     '#0a6596',
  defensive:   '#7d6400',
}

/**
 * Monk Mend skill reuse. Server starts the timer with MendReuseTime - 1
 * (common/features.h MendReuseTime = 290; client_packet.cpp Handle_OP_Mend), and
 * it starts whether the attempt succeeds, crits, worsens or fails. Independent
 * of the shared discipline timer and of level/haste.
 */
export const MEND_REUSE_SEC = 289
export const MEND_COLOR = '#34d399'

/** Whole seconds left, e.g. "142s": the Evasive / Defensive countdown, easy to read out to the raid. */
export function formatSeconds(ms: number): string {
  return `${Math.max(0, Math.ceil(ms / 1000))}s`
}

/** Formats a remaining-ms duration as "M:SS" for the cooldown chip. */
export function formatCooldown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

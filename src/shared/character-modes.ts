/**
 * Per-character overlay modes. The Rogue / Tanking / "hide weave track" toggles are the defaults; a character
 * with a mode of its own overrides them while it is active, and flipping a toggle then changes that character's
 * mode instead of the defaults. Pure — src/main/index.ts applies the result.
 */

export interface ModeFlags { ROGUE_MODE_ENABLED: boolean; TANKING_MODE: boolean; TANK_HIDE_TRACK: boolean }

const flags = (rogue: boolean, tank: boolean, hide: boolean): ModeFlags =>
  ({ ROGUE_MODE_ENABLED: rogue, TANKING_MODE: tank, TANK_HIDE_TRACK: hide })

export type CharacterMode = 'weave' | 'rogue' | 'tank' | 'tank-weave' | 'tank-rogue'
export const CHARACTER_MODES: Record<CharacterMode, { label: string; flags: ModeFlags }> = {
  'weave':      { label: 'Weave',        flags: flags(false, false, false) },
  'rogue':      { label: 'Rogue',        flags: flags(true,  false, false) },
  'tank':       { label: 'Tank only',    flags: flags(false, true,  true)  },
  'tank-weave': { label: 'Tank + Weave', flags: flags(false, true,  false) },
  'tank-rogue': { label: 'Tank + Rogue', flags: flags(true,  true,  false) },
}
export type CharacterModeMap = Record<string, CharacterMode>

export function modeOf(f: ModeFlags): CharacterMode {
  if (f.TANKING_MODE) return f.TANK_HIDE_TRACK ? 'tank' : f.ROGUE_MODE_ENABLED ? 'tank-rogue' : 'tank-weave'
  return f.ROGUE_MODE_ENABLED ? 'rogue' : 'weave'
}

/** Apply one toggle. Rogue Mode needs its track, so turning on either Rogue Mode or "hide track" turns off the other. */
export function changeFlags(f: ModeFlags, patch: Partial<ModeFlags>): ModeFlags {
  const next = { ...f, ...patch }
  if (patch.TANK_HIDE_TRACK) next.ROGUE_MODE_ENABLED = false
  else if (patch.ROGUE_MODE_ENABLED) next.TANK_HIDE_TRACK = false
  return next
}

/** The key `name` is stored under (names are case-insensitive), or undefined when it has no mode of its own. */
export function findCharacter(map: CharacterModeMap, name: string): string | undefined {
  const n = name.trim().toLowerCase()
  return n ? Object.keys(map).find(k => k.toLowerCase() === n) : undefined
}

/** Keep only valid entries of a saved / received map. */
export function cleanModes(raw: unknown): CharacterModeMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter(([k, v]) =>
    k.trim() && typeof v === 'string' && Object.hasOwn(CHARACTER_MODES, v))) as CharacterModeMap
}

/** Character name from eqlog_Name_server.txt, or ''. */
export function characterFromLog(path: string): string {
  return /(?:^|[\\/])eqlog_([^_\\/]+)_[^\\/]*$/i.exec(path)?.[1] ?? ''
}

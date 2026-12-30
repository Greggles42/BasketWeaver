import { TANK_DEBUFFS, type TankDebuff } from '../shared/npc-spells'

/**
 * Tanking Mode — parses chat-log lines about NPC melee and spells aimed at the player (pure, no state).
 *
 * The Zeal pipe abbreviates these to "X missed" (no dodge/parry/block/riposte), so the chat log
 * is the source in every tracking mode.
 */

export type IncomingResult = 'hit' | 'miss' | 'dodge' | 'parry' | 'block' | 'riposte' | 'absorb' | 'invulnerable'
export type BurstKind = 'flurry' | 'rampage' | 'riposte'

export type IncomingLine =
  | { kind: 'attack'; attacker: string; verb: string; result: IncomingResult; damage: number }
  | { kind: 'burst'; attacker: string; burst: BurstKind; victim?: string }
  | { kind: 'cast'; caster: string; state: 'begin' | 'interrupted' }
  /** damage 0 = resisted */
  | { kind: 'spell'; damage: number }

const HIT_RE     = /^(.+?) (\w+) YOU for (\d+) points? of damage\.?$/
const AVOID_RE   = /^(.+?) tries to (\w+) YOU, but (.+?)!?$/
const FLURRY_RE  = /^(.+?) executes a FLURRY of attacks on (.+?)!$/
const RAMPAGE_RE = /^(.+?) goes on a RAMPAGE(?: against (.+?))?!$/
// The NPC ripostes the player's swing; its free return swing follows as an ordinary attack line.
const NPC_RIPOSTE_RE = /^You (?:try|attempt) to .+, but (.+?) ripostes!$/

const CAST_RE        = /^(.+?) begins to cast a spell\.$/
const INTERRUPTED_RE = /^(.+?)'s casting is interrupted!$/
// "<landing message>  You have taken 529 points of damage." The other form, "You were hit by non-melee
// for N damage.", is only used for falling, lava and drowning, so it is deliberately not matched.
const SPELL_DMG_RE   = /(?:^|\s)You have taken (\d+) points? of damage\.$/
const RESIST_RE      = /^You resist the .+ spell!$/

/** "bashes" → "bash", "hits" → "hit", "slices" → "slice". */
function baseVerb(v: string): string {
  v = v.toLowerCase()
  return /(?:sh|ch|ss|x)es$/.test(v) ? v.slice(0, -2) : v.replace(/s$/, '')
}

function avoidResult(tail: string): IncomingResult | null {
  const m = /^YOU (dodge|parry|block|riposte)$/.exec(tail)
  if (m) return m[1] as IncomingResult
  if (/^miss(?:es)?$/.test(tail)) return 'miss'
  if (/\babsorbs? the blow$/.test(tail)) return 'absorb'
  if (/\bINVULNERABLE$/.test(tail)) return 'invulnerable'
  return null
}

export function parseIncoming(content: string): IncomingLine | null {
  // Cheap reject: this runs on every log line of a busy raid.
  if (content.includes(' YOU')) {
    let m = HIT_RE.exec(content)
    if (m) return { kind: 'attack', attacker: m[1].trim(), verb: baseVerb(m[2]), result: 'hit', damage: parseInt(m[3], 10) }
    m = AVOID_RE.exec(content)
    if (m) {
      const result = avoidResult(m[3].trim())
      if (result) return { kind: 'attack', attacker: m[1].trim(), verb: baseVerb(m[2]), result, damage: 0 }
    }
    return null
  }
  if (content.includes('FLURRY')) {
    const m = FLURRY_RE.exec(content)
    if (m) return { kind: 'burst', attacker: m[1].trim(), burst: 'flurry', victim: m[2].trim() }
  } else if (content.includes('RAMPAGE')) {
    const m = RAMPAGE_RE.exec(content)
    if (m) return { kind: 'burst', attacker: m[1].trim(), burst: 'rampage', victim: m[2]?.trim() }
  } else if (content.endsWith(' ripostes!')) {
    const m = NPC_RIPOSTE_RE.exec(content)
    if (m) return { kind: 'burst', attacker: m[1].trim(), burst: 'riposte' }
  } else if (content.endsWith(' begins to cast a spell.')) {
    const m = CAST_RE.exec(content)
    if (m) return { kind: 'cast', caster: m[1].trim(), state: 'begin' }
  } else if (content.endsWith("'s casting is interrupted!")) {
    const m = INTERRUPTED_RE.exec(content)
    if (m) return { kind: 'cast', caster: m[1].trim(), state: 'interrupted' }
  } else if (content.includes('You have taken ')) {
    const m = SPELL_DMG_RE.exec(content)
    if (m) return { kind: 'spell', damage: parseInt(m[1], 10) }
  } else if (RESIST_RE.test(content)) {
    return { kind: 'spell', damage: 0 }
  }
  return null
}

const LANDS = new Map(TANK_DEBUFFS.map((d, i) => [d.text, i]))
const FADES = new Map<string, number[]>()
TANK_DEBUFFS.forEach((d, i) => d.fades.forEach(f => FADES.set(f, [...(FADES.get(f) ?? []), i])))

export type DebuffLine = { landed: TankDebuff } | { faded: TankDebuff[] }

/** Threat, attack speed and armor debuffs landing on / leaving the player. A line can also carry damage. */
export function parseTankDebuff(content: string): DebuffLine | null {
  const cut = content.indexOf('  You have taken ')
  const text = (cut > 0 ? content.slice(0, cut) : content).trim()
  const i = LANDS.get(text)
  if (i !== undefined) return { landed: TANK_DEBUFFS[i] }
  const faded = FADES.get(text)
  return faded ? { faded: faded.map(k => TANK_DEBUFFS[k]) } : null
}

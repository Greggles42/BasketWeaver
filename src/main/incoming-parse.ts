/**
 * Tanking Mode — parses chat-log lines about NPC melee aimed at the player (pure, no state).
 *
 * The Zeal pipe abbreviates these to "X missed" (no dodge/parry/block/riposte), so the chat log
 * is the source in every tracking mode.
 */

export type IncomingResult = 'hit' | 'miss' | 'dodge' | 'parry' | 'block' | 'riposte' | 'absorb' | 'invulnerable'
export type BurstKind = 'flurry' | 'rampage' | 'riposte'

export type IncomingLine =
  | { kind: 'attack'; attacker: string; verb: string; result: IncomingResult; damage: number }
  | { kind: 'burst'; attacker: string; burst: BurstKind; victim?: string }

const HIT_RE     = /^(.+?) (\w+) YOU for (\d+) points? of damage\.?$/
const AVOID_RE   = /^(.+?) tries to (\w+) YOU, but (.+?)!?$/
const FLURRY_RE  = /^(.+?) executes a FLURRY of attacks on (.+?)!$/
const RAMPAGE_RE = /^(.+?) goes on a RAMPAGE(?: against (.+?))?!$/
// The NPC ripostes the player's swing; its free return swing follows as an ordinary attack line.
const NPC_RIPOSTE_RE = /^You (?:try|attempt) to .+, but (.+?) ripostes!$/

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
  }
  return null
}

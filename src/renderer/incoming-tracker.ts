/**
 * Tanking Mode — turns NPC attack lines into rounds, cells and a swing prediction.
 * Pure state machine: no I/O, explicit millisecond timestamps.
 *
 * Server round order (EQMacEmu mob_ai.cpp): main hand 1-3 swings → flurry/rampage → off hand 1-2 →
 * kick/bash. Everything in a round is sent in one server tick, so lines arriving within BATCH_GAP_MS
 * of each other belong together. The log doesn't separate a flurry from the off-hand swings that
 * follow it, so the rest of a batch after a flurry/rampage line all counts as auxiliary.
 */

export type SwingResult = 'hit' | 'miss' | 'dodge' | 'parry' | 'block' | 'riposte' | 'absorb' | 'invulnerable'
export type BurstKind = 'flurry' | 'rampage' | 'riposte'

export interface SwingCell { result: SwingResult; damage: number }
/** Cells 5 and 6: one or more swings summed. `last` is the outcome shown when nothing landed. */
export interface SumCell { label: string; damage: number; hits: number; avoided: number; last: SwingResult; ts: number }

export interface IncomingView {
  attacker: string
  swings: readonly SwingCell[]      // cells 1-4
  special: SumCell | null           // cell 5
  aux: SumCell | null               // cell 6
  roundTs: number
  roundTotal: number
  maxHit: number                    // biggest hit from this attacker, for colour scaling
  intervalMs: number                // 0 while learning
  /** Predicted round times (ms); includes one that has just passed. */
  upcoming: number[]
}

export const BATCH_GAP_MS     = 150
export const ACTIVE_MS        = 6_000    // an attacker silent this long is no longer "hitting you"
export const CELL_HOLD_MS     = 1_500    // cells 5/6 survive a new round for at least this long
export const MAX_SWING_CELLS  = 4
const MIN_INTERVAL_MS  = 400
const MAX_INTERVAL_MS  = 10_000          // a heavily slowed NPC can take 7 s or more per round
const MAX_STARTS       = 12
const MIN_SUPPORT      = 3
const OVERDUE_LIMIT    = 3
const FORGET_MS        = 60_000
const SPECIAL_VERBS    = new Set(['kick', 'bash', 'backstab'])
const AUX_LABEL: Record<BurstKind, string> = { flurry: 'FLURRY', rampage: 'RAMPAGE', riposte: 'RIPOSTE' }

const gapTolerance = (gap: number): number => Math.min(Math.max(gap * 0.08, 60), 150)

/**
 * Smallest gap between round starts that recurs nearly as often as the most frequent one.
 * Looking at all pairs (not just neighbours) keeps an off hand running out of phase with the main
 * hand from producing a too-short interval. Returns 0 until MIN_SUPPORT gaps agree.
 */
export function estimateInterval(starts: readonly number[]): number {
  const gaps: number[] = []
  for (let i = 0; i < starts.length; i++) {
    for (let j = i + 1; j < starts.length; j++) {
      const g = starts[j] - starts[i]
      if (g >= MIN_INTERVAL_MS && g <= MAX_INTERVAL_MS) gaps.push(g)
    }
  }
  gaps.sort((a, b) => a - b)
  const clusters = gaps.map(g => gaps.filter(x => Math.abs(x - g) <= gapTolerance(g)))
  const best = Math.max(0, ...clusters.map(c => c.length))
  if (best < MIN_SUPPORT) return 0
  const first = clusters.findIndex(c => c.length >= best * 0.8 && c.length >= MIN_SUPPORT)
  // Among near-identical candidates take the best-supported one, then its median.
  let pick = clusters[first]
  for (let i = first + 1; i < gaps.length && gaps[i] - gaps[first] <= gapTolerance(gaps[first]); i++) {
    if (clusters[i].length > pick.length) pick = clusters[i]
  }
  return pick[pick.length >> 1]
}

interface AttackerState {
  name: string
  lastTs: number                    // last attack on the player
  batchId: number
  batchLastTs: number
  batchAux: string | null           // label once a flurry/rampage started in this batch
  batchHasRound: boolean
  riposteCredits: number
  riposteExpiry: number
  swings: SwingCell[]
  special: SumCell | null; specialBatch: number
  aux: SumCell | null;     auxBatch: number
  roundTs: number
  roundTotal: number
  maxHit: number
  starts: number[]
  intervalMs: number
  anchor: number
  offPhase: number
  disagree: number
}

export class IncomingTracker {
  private attackers = new Map<string, AttackerState>()
  private focusKey = ''
  /** Player name, to tell a rampage on us from one on somebody else. '' = unknown. */
  playerName = ''

  reset(): void { this.attackers.clear(); this.focusKey = '' }

  onMobDied(name: string): void { this.attackers.delete(name.trim().toLowerCase()) }

  /** Slowed (or hasted): the learned interval no longer applies. */
  onSpeedChanged(name: string): void {
    const s = this.attackers.get(name.trim().toLowerCase())
    if (s) { s.starts = []; s.intervalMs = 0; s.offPhase = 0; s.disagree = 0 }
  }

  onBurst(attacker: string, kind: BurstKind, victim: string | undefined, ts: number): void {
    // Named victim who isn't us: those swings never reach us, and our own round carries on normally.
    if (victim && this.playerName && victim.toLowerCase() !== this.playerName.toLowerCase()) return
    const s = this.state(attacker, ts)
    if (kind === 'riposte') {
      if (ts > s.riposteExpiry) s.riposteCredits = 0
      s.riposteCredits++
      s.riposteExpiry = ts + BATCH_GAP_MS
      return
    }
    this.touchBatch(s, ts)
    s.batchAux = AUX_LABEL[kind]
  }

  onAttack(attacker: string, verb: string, result: SwingResult, damage: number, ts: number): void {
    const s = this.state(attacker, ts)
    this.touchBatch(s, ts)
    s.lastTs = ts
    if (damage > s.maxHit) s.maxHit = damage

    if (s.riposteCredits > 0 && ts <= s.riposteExpiry) {
      s.riposteCredits--
      this.addAux(s, AUX_LABEL.riposte, result, damage, ts)
    } else if (s.batchAux) {
      if (!s.batchHasRound && ts - s.roundTs > CELL_HOLD_MS) {
        // Rampaged without being the main target: don't leave an old round next to it.
        s.batchHasRound = true
        s.swings = []; s.roundTotal = 0; s.roundTs = ts
      }
      this.addAux(s, s.batchAux, result, damage, ts)
    } else if (SPECIAL_VERBS.has(verb)) {
      s.special = s.special && s.specialBatch === s.batchId
        ? this.sum(s.special, result, damage)
        : { label: verb.toUpperCase(), damage, hits: +(result === 'hit'), avoided: +(result !== 'hit'), last: result, ts }
      s.specialBatch = s.batchId
    } else {
      if (!s.batchHasRound) { s.batchHasRound = true; this.startRound(s, ts) }
      if (s.swings.length < MAX_SWING_CELLS) s.swings.push({ result, damage })
      else this.addAux(s, 'EXTRA', result, damage, ts)
    }
    s.roundTotal += damage
  }

  /** What to draw, or null when nothing has attacked recently. */
  view(t: number, target: string): IncomingView | null {
    const active = (s?: AttackerState): s is AttackerState =>
      !!s && s.lastTs > 0 && t - s.lastTs <= Math.max(ACTIVE_MS, s.intervalMs * 2.5)
    const targetKey = target.trim().toLowerCase()
    let s = this.attackers.get(targetKey)
    if (active(s)) this.focusKey = targetKey
    else if (!active(s = this.attackers.get(this.focusKey))) {
      s = undefined
      for (const [key, c] of this.attackers) {
        if (active(c) && (!s || c.lastTs > s.lastTs)) { s = c; this.focusKey = key }
      }
    }
    if (!s) return null

    const upcoming: number[] = []
    if (s.intervalMs > 0 && t - s.anchor <= s.intervalMs * (OVERDUE_LIMIT + 0.5)) {
      const first = Math.max(1, Math.ceil((t - 300 - s.anchor) / s.intervalMs))
      for (let k = first; k < first + 16; k++) upcoming.push(s.anchor + k * s.intervalMs)
    }
    return {
      attacker: s.name, swings: s.swings, special: s.special, aux: s.aux,
      roundTs: s.roundTs, roundTotal: s.roundTotal, maxHit: s.maxHit, intervalMs: s.intervalMs, upcoming,
    }
  }

  private state(name: string, ts: number): AttackerState {
    const key = name.trim().toLowerCase()
    let s = this.attackers.get(key)
    if (s) return s
    for (const [k, old] of this.attackers) if (ts - old.batchLastTs > FORGET_MS) this.attackers.delete(k)
    s = {
      name: name.trim(), lastTs: 0, batchId: 0, batchLastTs: ts, batchAux: null, batchHasRound: false,
      riposteCredits: 0, riposteExpiry: 0, swings: [], special: null, specialBatch: -1, aux: null, auxBatch: -1,
      roundTs: -Infinity, roundTotal: 0, maxHit: 0, starts: [], intervalMs: 0, anchor: 0, offPhase: 0, disagree: 0,
    }
    this.attackers.set(key, s)
    return s
  }

  private touchBatch(s: AttackerState, ts: number): void {
    if (ts - s.batchLastTs > BATCH_GAP_MS) { s.batchId++; s.batchAux = null; s.batchHasRound = false }
    s.batchLastTs = ts
  }

  private sum(c: SumCell, result: SwingResult, damage: number): SumCell {
    c.damage += damage
    if (result === 'hit') c.hits++; else c.avoided++
    c.last = result
    return c
  }

  private addAux(s: AttackerState, label: string, result: SwingResult, damage: number, ts: number): void {
    const c = s.aux
    const sameBatch = s.auxBatch === s.batchId
    // Same batch always sums. A different kind arriving while the old one is still being read merges
    // instead of wiping it; a repeat of the same kind is a new event and replaces it.
    if (c && (sameBatch || (c.label !== label && ts - c.ts < CELL_HOLD_MS))) {
      if (c.label !== label) c.label = 'MIXED'
      this.sum(c, result, damage)
    } else {
      s.aux = { label, damage, hits: +(result === 'hit'), avoided: +(result !== 'hit'), last: result, ts }
    }
    s.auxBatch = s.batchId
  }

  private startRound(s: AttackerState, ts: number): void {
    let fresh = true
    const T = s.intervalMs
    if (T > 0) {
      const delta = ts - s.anchor
      const k = Math.round(delta / T)
      const onPhase = k >= 1 && Math.abs(delta - k * T) <= Math.max(T * 0.15, 100)
      if (onPhase || delta > T) {          // due, or the NPC was held up (stun, range) and has restarted
        s.anchor = ts; s.offPhase = 0
      } else if (++s.offPhase >= 2) {
        s.anchor = ts; s.offPhase = 0
      } else {
        fresh = false                      // off hand running out of phase: still the same round
      }
      const matches = s.starts.some(p => Math.abs(ts - p - T) <= Math.max(T * 0.1, 100))
      s.disagree = matches ? 0 : s.disagree + 1
    } else {
      s.anchor = ts
    }

    s.starts.push(ts)
    if (s.starts.length > MAX_STARTS) s.starts.shift()
    if (s.disagree >= 3) { s.starts = s.starts.slice(-4); s.disagree = 0; s.anchor = ts; s.intervalMs = 0; fresh = true }
    s.intervalMs = estimateInterval(s.starts) || s.intervalMs

    if (!fresh) return
    s.swings = []; s.roundTotal = 0; s.roundTs = ts
    if (s.special && ts - s.special.ts >= CELL_HOLD_MS) s.special = null
    if (s.aux && ts - s.aux.ts >= CELL_HOLD_MS) s.aux = null
  }
}

import { NPC_CAST_TIMES, TANK_DEBUFF_SPELLS, type DebuffEffects, type TankDebuff } from '../shared/npc-spells'

/**
 * Tanking Mode — turns NPC attack lines into rounds, cells and a swing prediction.
 * Pure state machine: no I/O, explicit millisecond timestamps.
 *
 * Server round order (EQMacEmu mob_ai.cpp): main hand 1-3 swings → flurry/rampage → off hand 1-2 →
 * kick/bash. Everything in a round is sent in one server tick, so lines arriving within BATCH_GAP_MS
 * of each other belong together. The log doesn't separate a flurry from the off-hand swings that
 * follow it, so the rest of a batch after a flurry/rampage line all counts as auxiliary.
 *
 * Casting: the NPC skips its whole attack step but its attack timer keeps running, so a round that
 * comes due during a cast happens as soon as the cast ends, and the timer restarts from there.
 * The log names neither the spell nor its length; the possible lengths come from the Quarm database.
 */

export type SwingResult = 'hit' | 'miss' | 'dodge' | 'parry' | 'block' | 'riposte' | 'absorb' | 'invulnerable' | 'resist'
export type BurstKind = 'flurry' | 'rampage' | 'riposte'

export interface SwingCell { result: SwingResult; damage: number }
/** Cells 5 and 6: one or more swings summed. `last` is the outcome shown when nothing landed. */
export interface SumCell { label: string; damage: number; hits: number; avoided: number; last: SwingResult; ts: number }

/** A debuff to show; `until` (ms) only when the time left is known exactly. */
export interface DebuffView extends DebuffEffects { until?: number }

export interface CastView {
  caster: string
  startTs: number
  /** Earliest the cast can end, given the spells this NPC has. 0 = unknown NPC. */
  soonestTs: number
  /** Latest it can end. 0 = unknown NPC. */
  latestTs: number
  /** Set for a moment after the cast was interrupted. */
  interrupted: boolean
}

export interface IncomingView {
  attacker: string
  swings: readonly SwingCell[]      // cells 1-4
  special: SumCell | null           // cell 5
  aux: SumCell | null               // cell 6
  roundTs: number
  roundTotal: number
  maxHit: number                    // biggest hit from this attacker, for colour scaling
  intervalMs: number                // 0 while learning
  /** Your target's cast if it is casting, otherwise the attacker's. */
  cast: CastView | null
  /** Predicted round times (ms); includes one that has just passed. */
  upcoming: number[]
}

export const BATCH_GAP_MS     = 150
export const ACTIVE_MS        = 6_000    // an attacker silent this long is no longer "hitting you"
export const CELL_HOLD_MS     = 1_500    // cells 5/6 survive a new round for at least this long
export const MAX_SWING_CELLS  = 4
export const INTERRUPT_SHOW_MS = 1_200
const UNKNOWN_CAST_MS  = 10_000          // give up on a cast of unknown length after this long
const CAST_SLACK_MS    = 300             // server ticks and network lag
const PIPE_LAG_MS      = 1_000           // the pipe's buff list can trail the log line by this much
const MIN_INTERVAL_MS  = 400
const MAX_INTERVAL_MS  = 10_000          // a heavily slowed NPC can take 7 s or more per round
const MAX_STARTS       = 12
const MIN_SUPPORT      = 3
const OVERDUE_LIMIT    = 3
const TICK_MS          = 6_000
const FORGET_MS        = 60_000
const SPECIAL_VERBS    = new Set(['kick', 'bash', 'backstab'])
const AUX_LABEL: Record<BurstKind, string> = { flurry: 'FLURRY', rampage: 'RAMPAGE', riposte: 'RIPOSTE' }

const gapTolerance = (gap: number): number => Math.min(Math.max(gap * 0.08, 60), 150)

/**
 * Smallest gap between round starts that recurs nearly as often as the most frequent one.
 * Looking at all pairs (not just neighbours) keeps an off hand running out of phase with the main
 * hand from producing a too-short interval. Returns 0 until MIN_SUPPORT gaps agree.
 * @param segs a number per start; gaps are only taken within one segment (a cast shifts the timer)
 */
export function estimateInterval(starts: readonly number[], segs?: readonly number[]): number {
  const gaps: number[] = []
  for (let i = 0; i < starts.length; i++) {
    for (let j = i + 1; j < starts.length; j++) {
      if (segs && segs[i] !== segs[j]) continue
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
  segs: number[]                    // parallel to starts
  intervalMs: number
  anchor: number
  offPhase: number
  disagree: number
  castStart: number                 // 0 = not casting
  castTimes: readonly number[]      // possible lengths, ascending; empty = unknown
  castEnd: number                   // when the last cast ended, 0 = none
  interruptTs: number
  castSinceRound: boolean           // a cast may have held up the next round
}

export class IncomingTracker {
  private attackers = new Map<string, AttackerState>()
  private focusKey = ''
  /** Player name, to tell a rampage on us from one on somebody else. '' = unknown. */
  playerName = ''

  private debuffs = new Map<string, { debuff: TankDebuff; ts: number; until: number }>()
  /** Harmful spells in the player's buff list, from the Zeal pipe. null = no pipe, go by the log. */
  private buffList: { name: string; until?: number }[] | null = null

  constructor(private castTimesOf: (npc: string) => readonly number[] | undefined = n => NPC_CAST_TIMES.get(n)) {}

  onDebuff(d: TankDebuff, ts: number, target: string): void {
    const cast = this.casterOfSpell(ts, target)          // landing also ends the cast
    if (d.needsCast && !cast) return
    this.debuffs.set(d.text, { debuff: d, ts, until: ts + d.sec * 1000 })
  }
  onDebuffFaded(ds: readonly TankDebuff[]): void { for (const d of ds) this.debuffs.delete(d.text) }
  /** Forgets what the log showed. The buff list stays: it is what the player really has. */
  clearDebuffs(): void { this.debuffs.clear() }

  onBuffList(buffs: { name: string; ticks: number }[] | null, ts: number): void {
    this.buffList = buffs?.map(b => ({ name: b.name, until: b.ticks > 0 ? ts + b.ticks * TICK_MS : undefined })) ?? null
  }

  activeDebuffs(t: number): DebuffView[] {
    const list = this.buffList
    for (const [k, d] of this.debuffs) {
      // Cured or dispelled without a message: it's no longer in the buff list.
      const gone = list && t - d.ts > PIPE_LAG_MS && !d.debuff.spells.some(s => list.some(b => b.name === s))
      if (gone || t >= d.until) this.debuffs.delete(k)
    }
    const logged = [...this.debuffs.values()].map(d => d.debuff)
    if (!list) return logged
    const fromList = list.map((b): DebuffView => {
      const fx = TANK_DEBUFF_SPELLS.get(b.name) ?? {}
      // Different spells can share a name (Barb of Tallon); the landing message tells them apart.
      const exact = fx.upTo ? logged.find(d => !d.upTo && d.spells.includes(b.name)) : undefined
      const { threat, slow, armor, upTo } = exact ?? fx
      return { threat, slow, armor, upTo, until: b.until }
    })
    return [...fromList, ...logged.filter(d => !d.spells.some(s => list.some(b => b.name === s)))]
  }

  /** Zeal pipe: this NPC's spell went off, whoever it hit. */
  onSpellLanded(caster: string, ts: number): void {
    const s = this.attackers.get(caster.trim().toLowerCase())
    if (s && this.castCanBeDone(s, ts)) this.endCast(s, ts)
  }

  /** Someone nearby started casting or was interrupted. Only NPCs hitting you, or your target, matter. */
  onCast(name: string, begin: boolean, ts: number, target: string): void {
    const key = name.trim().toLowerCase()
    if (!this.attackers.has(key) && key !== target.trim().toLowerCase()) return
    if (!begin) {
      const s = this.attackers.get(key)
      if (s?.castStart) { this.endCast(s, ts); s.interruptTs = ts }
      return
    }
    const times = this.castTimesOf(key) ?? []
    const slow = times.filter(c => c > 0)
    if (times.length > 0 && slow.length === 0) return      // only has instant spells: nothing to interrupt
    const s = this.state(name, ts)
    s.castStart = ts; s.castTimes = slow; s.interruptTs = 0; s.castSinceRound = true
  }

  /** A spell hit the player (damage 0 = resisted). */
  onSpell(damage: number, ts: number, target: string): void {
    const s = this.casterOfSpell(ts, target) ?? this.pick(ts, target)
    if (!s) return
    const result: SwingResult = damage > 0 ? 'hit' : 'resist'
    const c = s.special
    if (c && ts - c.ts < CELL_HOLD_MS && (c.label !== 'SPELL' || ts - c.ts <= BATCH_GAP_MS)) {
      if (c.label !== 'SPELL') c.label = 'MIXED'
      this.sum(c, result, damage)
    } else {
      s.special = { label: 'SPELL', damage, hits: +(damage > 0), avoided: +(damage === 0), last: result, ts }
    }
    s.specialBatch = -1
  }

  reset(): void { this.attackers.clear(); this.focusKey = '' }

  onMobDied(name: string): void { this.attackers.delete(name.trim().toLowerCase()) }

  /** Slowed (or hasted): the learned interval no longer applies. */
  onSpeedChanged(name: string): void {
    const s = this.attackers.get(name.trim().toLowerCase())
    if (s) { s.starts = []; s.segs = []; s.intervalMs = 0; s.offPhase = 0; s.disagree = 0 }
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

    const riposte = s.riposteCredits > 0 && ts <= s.riposteExpiry
    // It can't swing while casting. Swings right at the start belong to the round before the cast.
    if (s.castStart && !riposte && ts - s.castStart > BATCH_GAP_MS) this.endCast(s, ts)
    if (riposte) {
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
    for (const c of this.attackers.values()) this.settleCast(c, t)
    const s = this.pick(t, target)
    if (!s) return null

    const upcoming: number[] = []
    const T = s.intervalMs
    if (T > 0) {
      // A round that comes due during a cast waits for it to end; later rounds follow from there.
      const release = s.castStart ? this.soonestEnd(s, t) || t : s.castSinceRound ? s.castEnd : 0
      const anchor = release > s.anchor + T ? release - T : s.anchor
      if (t - anchor <= T * (OVERDUE_LIMIT + 0.5)) {
        const first = Math.max(1, Math.ceil((t - 300 - anchor) / T))
        for (let k = first; k < first + 16; k++) upcoming.push(anchor + k * T)
      }
    }
    const targetState = this.attackers.get(target.trim().toLowerCase())
    const cast = (targetState && this.castView(targetState, t)) ?? this.castView(s, t)
    return {
      attacker: s.name, swings: s.swings, special: s.special, aux: s.aux,
      roundTs: s.roundTs, roundTotal: s.roundTotal, maxHit: s.maxHit, intervalMs: s.intervalMs, upcoming, cast,
    }
  }

  /** The attacker the panel follows: your target if it is hitting you, else whoever is, else a casting target. */
  private pick(t: number, target: string): AttackerState | undefined {
    const active = (s?: AttackerState): s is AttackerState => !!s && s.lastTs > 0 &&
      (s.castStart > 0 || t - Math.max(s.lastTs, s.castEnd) <= Math.max(ACTIVE_MS, s.intervalMs * 2.5))
    const targetKey = target.trim().toLowerCase()
    let s = this.attackers.get(targetKey)
    if (active(s)) { this.focusKey = targetKey; return s }
    if (active(s = this.attackers.get(this.focusKey))) return s
    s = undefined
    for (const [key, c] of this.attackers) {
      if (active(c) && (!s || c.lastTs > s.lastTs)) { s = c; this.focusKey = key }
    }
    if (s) return s
    const tgt = this.attackers.get(targetKey)
    return tgt && (tgt.castStart > 0 || (tgt.castEnd > 0 && t - tgt.castEnd <= CELL_HOLD_MS)) ? tgt : undefined
  }

  private endCast(s: AttackerState, ts: number): void { s.castStart = 0; s.castEnd = ts }

  /** Ends a cast that must be over by now; nothing in the log says so when it lands on someone else. */
  private settleCast(s: AttackerState, t: number): void {
    if (!s.castStart) return
    const longest = s.castTimes.length > 0 ? s.castTimes[s.castTimes.length - 1] : UNKNOWN_CAST_MS
    if (t > s.castStart + longest + CAST_SLACK_MS) this.endCast(s, s.castStart + longest)
  }

  /** Shortest cast this NPC has that could still be running, as an end time. 0 = unknown. */
  private soonestEnd(s: AttackerState, t: number): number {
    if (s.castTimes.length === 0) return 0
    const c = s.castTimes.find(ms => s.castStart + ms + CAST_SLACK_MS >= t)
    return Math.max(t, s.castStart + (c ?? 0))
  }

  private castView(s: AttackerState, t: number): CastView | null {
    if (s.castStart) {
      return {
        caster: s.name, startTs: s.castStart, soonestTs: this.soonestEnd(s, t), interrupted: false,
        latestTs: s.castTimes.length > 0 ? s.castStart + s.castTimes[s.castTimes.length - 1] : 0,
      }
    }
    return s.interruptTs > 0 && t - s.interruptTs <= INTERRUPT_SHOW_MS
      ? { caster: s.name, startTs: s.interruptTs, soonestTs: 0, latestTs: 0, interrupted: true } : null
  }

  /** False for a spell too early to be the current cast, such as a proc. */
  private castCanBeDone(s: AttackerState, ts: number): boolean {
    return s.castStart > 0 && ts - s.castStart >= (s.castTimes.length > 0 ? s.castTimes[0] : BATCH_GAP_MS) - CAST_SLACK_MS
  }

  /** The NPC whose cast can have finished just now; its cast is marked as ended. */
  private casterOfSpell(ts: number, target: string): AttackerState | undefined {
    const done = (s?: AttackerState): boolean => !!s && this.castCanBeDone(s, ts)
    const t = this.attackers.get(target.trim().toLowerCase())
    const s = done(t) ? t : [...this.attackers.values()].find(done)
    if (s) this.endCast(s, ts)
    return s
  }

  private state(name: string, ts: number): AttackerState {
    const key = name.trim().toLowerCase()
    let s = this.attackers.get(key)
    if (s) return s
    for (const [k, old] of this.attackers) if (ts - old.batchLastTs > FORGET_MS) this.attackers.delete(k)
    s = {
      name: name.trim(), lastTs: 0, batchId: 0, batchLastTs: ts, batchAux: null, batchHasRound: false,
      riposteCredits: 0, riposteExpiry: 0, swings: [], special: null, specialBatch: -1, aux: null, auxBatch: -1,
      roundTs: -Infinity, roundTotal: 0, maxHit: 0, starts: [], segs: [], intervalMs: 0, anchor: 0, offPhase: 0, disagree: 0,
      castStart: 0, castTimes: [], castEnd: 0, interruptTs: 0, castSinceRound: false,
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
    let shifted = s.castSinceRound           // gap to the previous start isn't a plain interval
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
      if (onPhase) shifted = false
      const matches = s.starts.some(p => Math.abs(ts - p - T) <= Math.max(T * 0.1, 100))
      s.disagree = matches || shifted ? 0 : s.disagree + 1
    } else {
      s.anchor = ts
    }

    s.castSinceRound = s.castStart > 0       // still casting: this round began just before the cast
    const seg = s.segs[s.segs.length - 1] ?? 0
    s.starts.push(ts); s.segs.push(shifted ? seg + 1 : seg)
    if (s.starts.length > MAX_STARTS) { s.starts.shift(); s.segs.shift() }
    if (s.disagree >= 3) { s.starts = s.starts.slice(-4); s.segs = s.segs.slice(-4); s.disagree = 0; s.anchor = ts; s.intervalMs = 0; fresh = true }
    s.intervalMs = estimateInterval(s.starts, s.segs) || s.intervalMs

    if (!fresh) return
    s.swings = []; s.roundTotal = 0; s.roundTs = ts
    if (s.special && ts - s.special.ts >= CELL_HOLD_MS) s.special = null
    if (s.aux && ts - s.aux.ts >= CELL_HOLD_MS) s.aux = null
  }
}

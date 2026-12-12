/**
 * Pieces shared verbatim by both overlay styles (animation/screen helper classes + tiny constants).
 * Everything style-specific (palettes, drawing) stays in overlay-refined.ts / overlay-highcontrast.ts.
 */

import type { GradeResult } from './rhythm-engine'

// ── Tuning constants ──────────────────────────────────────────
export const COMBAT_IDLE_TIMEOUT_MS = 10_000

export const EVADE_STRIP_H = 20      // height (px) of the Rogue Mode evade/hide cooldown strip, pinned to the top of the highway

export const now = () => performance.now()

/** Highest total damage within any rolling `windowMs` window of a
 *  [elapsedMs, damage] log — used for the Rogue Mode "best burst" stat
 *  (mirrors RhythmEngine.getBestWindowDamage for the monk-mode equivalent). */
export function bestWindowDamage(log: Array<[number, number]>, windowMs = 1000): number {
  if (log.length === 0) return 0
  const sorted = [...log].sort((a, b) => a[0] - b[0])
  let best = 0, sum = 0, left = 0
  for (let right = 0; right < sorted.length; right++) {
    sum += sorted[right][1]
    while (sorted[left][0] < sorted[right][0] - windowMs) { sum -= sorted[left][1]; left++ }
    if (sum > best) best = sum
  }
  return best
}

// Audio debounce keys for the debuff alert sounds — cleared on mob death /
// combat end so the next encounter's first alert always plays.
export const DEBUFF_ALERT_SOUND_NAMES = ['rooted', 'tashed', 'slowed', 'snared', 'enrage', 'enraged']

// ── Tiny animation objects ───────────────────────────────────
export class Banner {
  static FADE_IN = 300; static FADE_OUT = 500
  text: string; color: string; duration: number; born = now()
  bigNumber?: string
  large: boolean
  constructor(text: string, color: string, duration = 4000, bigNumber?: string, large = false) {
    this.text = text; this.color = color; this.duration = duration; this.bigNumber = bigNumber; this.large = large
  }
  get alpha() {
    const age = now() - this.born
    if (age < Banner.FADE_IN) return age / Banner.FADE_IN
    const rem = this.duration - age
    if (rem <= 0) return 0
    if (rem < Banner.FADE_OUT) return rem / Banner.FADE_OUT
    return 1
  }
  get expired() { return now() - this.born >= this.duration }
}

export class GradeScreen {
  static FADE_IN = 400; static HOLD = 5000; static FADE_OUT = 500
  result: GradeResult; born = now(); dismissed = false
  constructor(result: GradeResult) { this.result = result }
  dismiss() { this.dismissed = true }
  get alpha() {
    if (this.dismissed) return 0
    const age = now() - this.born
    const total = GradeScreen.FADE_IN + GradeScreen.HOLD + GradeScreen.FADE_OUT
    if (age < GradeScreen.FADE_IN) return age / GradeScreen.FADE_IN
    if (age > total) return 0
    const rem = total - age
    if (rem < GradeScreen.FADE_OUT) return rem / GradeScreen.FADE_OUT
    return 1
  }
  get expired() {
    if (this.dismissed) return true
    const age = now() - this.born
    return age > GradeScreen.FADE_IN + GradeScreen.HOLD + GradeScreen.FADE_OUT
  }
  get remainingMs() {
    if (this.dismissed) return 0
    const total = GradeScreen.FADE_IN + GradeScreen.HOLD + GradeScreen.FADE_OUT
    return Math.max(0, total - (now() - this.born))
  }
}

export interface RogueSummaryResult {
  mobName: string
  fightDuration: number  // ms
  netDps: number
  backstabDps: number
  hits: number
  misses: number
  bestOneSecondDamage: number
}

export class RogueSummaryScreen {
  static FADE_IN = 400; static HOLD = 5000; static FADE_OUT = 500
  result: RogueSummaryResult; born = now()
  constructor(result: RogueSummaryResult) { this.result = result }
  get alpha() {
    const age = now() - this.born
    const total = RogueSummaryScreen.FADE_IN + RogueSummaryScreen.HOLD + RogueSummaryScreen.FADE_OUT
    if (age < RogueSummaryScreen.FADE_IN) return age / RogueSummaryScreen.FADE_IN
    if (age > total) return 0
    const rem = total - age
    if (rem < RogueSummaryScreen.FADE_OUT) return rem / RogueSummaryScreen.FADE_OUT
    return 1
  }
  get expired() {
    const age = now() - this.born
    return age > RogueSummaryScreen.FADE_IN + RogueSummaryScreen.HOLD + RogueSummaryScreen.FADE_OUT
  }
  get remainingMs() {
    const total = RogueSummaryScreen.FADE_IN + RogueSummaryScreen.HOLD + RogueSummaryScreen.FADE_OUT
    return Math.max(0, total - (now() - this.born))
  }
}

// A tumbling rectangular fragment used by the weave-window "explode" animation —
// visually distinct from the round gold hit particles (Particle above). `kind`
// picks the fill/stroke color at draw time (weave green vs rogue-mode backstab red).
export interface Shard { x:number; y:number; vx:number; vy:number; life:number; ttl:number; size:number; rot:number; vr:number; kind: 'weave' | 'backstab' | 'evade' }

const hexRgbCache = new Map<string, string>()
/** "#rrggbb" + alpha -> "rgba(r,g,b,a)"; the hex->rgb part is memoised (called many times per frame). "rgba(" prefixes pass through. */
export function rgbaHex(hex: string, a: number): string {
  if (hex.startsWith('rgba')) return hex
  let rgb = hexRgbCache.get(hex)
  if (rgb === undefined) {
    rgb = `${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)}`
    hexRgbCache.set(hex, rgb)
  }
  return `rgba(${rgb},${a.toFixed(3)})`
}

/**
 * Rhythm engine — runs synchronously on the renderer's rAF loop.
 * Direct port of rhythm_engine.py; uses performance.now() (ms) throughout.
 *
 * NOTE: All times are in milliseconds (performance.now()), whereas the Python
 * version uses seconds (time.perf_counter()). Config threshold constants that
 * were seconds are converted on first use via cfgS() helpers below.
 */

import type { ConfigType } from '../shared/config'

export interface Note {
  noteId: number
  targetTime: number    // ms (performance.now())
  swingTime: number     // ms — when the mainhand swing closed this round
  state: 'active' | 'hit' | 'clipped' | 'missed'
  hitTime: number | null
}

export interface GradeResult {
  grade: string
  mobName: string       // name of the target that died (set by caller)
  pctInGreen: number    // 0–1, fraction of mainhand rounds that had a weave attempt
  roundsWeaved: number         // mainhand rounds where a fist attempt occurred (log-based)
  keystrokeRoundsWeaved: number // mainhand rounds where a keystroke landed in the window
  totalRounds: number          // total mainhand rounds completed
  weaveAttempts: number        // total fist punch attempts (log events, hit or miss)
  weaveLanded: number          // fist attacks that dealt damage
  weaveErrors: number          // every mistimed weave attempt flagged (clipping swings + mistimed key presses)
  clippedRounds: number        // weaves that landed too late and clipped the next 2H swing
  keystrokeGrading: boolean    // which mode produced pctInGreen/grade
  totalFistDamage: number
  fightDuration: number // ms (total wall-clock duration)
  addedDps: number      // damage per second from fist attacks
  totalDps: number      // total melee DPS (mainhand + fist + misc) for the fight
  totalDamage: number   // raw total damage dealt during the fight
  avgReactionMs: number | null  // ms from mainhand crush to first fist attempt, per round
  outOfRangeMs: number  // ms accumulated out-of-range during the fight
  engagedMs: number     // ms actually in melee range (fightDuration - outOfRangeMs)
  bestOneSecondDamage: number  // highest total damage dealt in any rolling 1s window
}

const GRADE_THRESHOLDS: Array<[number, string]> = [
  [0.95, 'S'],
  [0.85, 'A'],
  [0.75, 'B'],
  [0.60, 'C'],
  [0.45, 'D'],
]

/** Config values are stored in seconds; multiply by 1000 for ms comparisons. */
const s = (sec: number) => sec * 1000

export class RhythmEngine {
  cfg: ConfigType
  notes: Note[] = []
  private nextId = 0

  inCombat = false
  private combatStartTime = 0.0

  roundOpen = false
  lastCrushTime = 0.0
  private lastRoundCloseTime = 0.0
  private roundSkipCalibration = false

  nextSwingTime = 0.0
  swingTimerValid = false

  private nextNoteTime = 0.0
  private notesAnchored = false
  private lastKnownInterval = 0.0

  private roundFistDamages: number[] = []

  private roundMainhandDamage = 0
  /** Set in closeRound() to the total mainhand damage dealt that round; cleared by overlay. */
  public roundEndDamage: number | null = null

  fistAttemptCount = 0
  fistAttackCount = 0
  totalFistDamage = 0
  totalMeleeDamage = 0   // mainhand + fist combined

  // ── Leaderboard tracking ──────────────────────────────────────
  totalOutOfRangeMs = 0
  private outOfRangeStart: number | null = null
  disciplinesUsed: Set<string> = new Set()

  // ── DPS time-series ───────────────────────────────────────────
  /** [ms since combatStart, damage] pairs, appended on every damage event. */
  private damageLog: Array<[number, number]> = []

  get liveDps(): number {
    if (!this.inCombat || this.combatStartTime <= 0) return 0
    const now = performance.now()
    const currentOorMs = this.outOfRangeStart !== null ? Math.max(0, now - this.outOfRangeStart) : 0
    const elapsed = Math.max(0, (now - this.combatStartTime) - this.totalOutOfRangeMs - currentOorMs) / 1000
    return elapsed > 0 ? this.totalFistDamage / elapsed : 0
  }

  get liveTotalDps(): number {
    if (!this.inCombat || this.combatStartTime <= 0) return 0
    const now = performance.now()
    const currentOorMs = this.outOfRangeStart !== null ? Math.max(0, now - this.outOfRangeStart) : 0
    const elapsed = Math.max(0, (now - this.combatStartTime) - this.totalOutOfRangeMs - currentOorMs) / 1000
    return elapsed > 0 ? this.totalMeleeDamage / elapsed : 0
  }

  roundCount = 0
  roundsWithWeave = 0
  keystrokeRoundsWithWeave = 0
  /** Weaves that landed too late in the interval and clipped the next 2H swing (each counts against the grade). */
  clippedRounds = 0
  // Credit given to the most recently closed round, so a late weave can retro-credit it or a clip can revoke it.
  private lastRoundValid = false
  private lastRoundWeaved = false
  private lastRoundKeyed = false
  /** Distinct weave swings flagged as clips (each gets feedback; clippedRounds counts lost 2H swings). */
  clipEvents = 0
  /** Every flagged mistimed weave attempt (clipping swing or mistimed key press), each counted once. */
  weaveErrors = 0
  private lastErrorPressTs = -1e9
  private lastErrorSwingTs = -1e9
  private intervalClipped = false  // a clip was already counted for the current 2H interval (one per lost swing)
  private intervalFistTs = 0        // reactionTs of the first weave swing since the last 2H round opened
  private roundHadKeystroke = false
  private roundHadFistAttempt = false

  private reactionTimeSum = 0
  private reactionTimeCount = 0
  private lastMainhandTs = 0         // timestamp of most recent new mainhand round opening
  private roundReactionCounted = false  // true once we've recorded a reaction time for the current round

  // ── Rolling interval calibration ─────────────────────────────
  private measuredIntervals: number[] = []
  private static readonly CALIB_BUFFER = 4   // fast convergence: 3 samples needed, 4th evicts oldest
  /** Set in closeRound() when the calibrated interval shifts >50ms; cleared by caller. */
  public calibrationEvent: { interval: number } | null = null

  constructor(cfg: ConfigType) {
    this.cfg = cfg
  }

  // ── Public API ───────────────────────────────────────────────

  onCombatStart(ts: number): void {
    if (this.inCombat) return
    this.inCombat = true
    this.combatStartTime = ts
    this.resetScore()

    // Preserve the current PUNCH_INTERVAL (from last calibration or HASTE_DETECTED)
    // rather than resetting to predictedInterval.  predictedInterval derives from
    // HASTE_PCT which may be stale (e.g. 0 at startup), causing the display to show
    // wrong haste for ~6 seconds until auto-calibration rebuilds 3 samples.
    // The calibration buffer (measuredIntervals) is also preserved across fights:
    // if haste hasn't changed the old measurements are still valid, giving instant
    // calibration continuity.  If haste HAS changed, the 8% change-detection in
    // closeRound() will flush stale entries on the first divergent measurement.
    const interval    = this.cfg.PUNCH_INTERVAL         // keep calibrated value
    const halfWindow  = this.computeWindowWidth(interval) / 2
    this.cfg.GOOD_WINDOW    = halfWindow
    this.lastKnownInterval  = interval   // seconds, matching PUNCH_INTERVAL units

    // lastRoundCloseTime stays 0 (set by resetScore) so the first closeRound()
    // produces no measurement — combatStart is not a swing boundary.
    this.nextSwingTime      = ts + s(interval)
    this.nextNoteTime       = ts + s(interval) + s(halfWindow) + s(this.cfg.TARGET_OFFSET)
    this.notesAnchored      = true
    this.swingTimerValid    = true
  }

  /** Resume combat after a spurious end event (false MOB_DIED / COMBAT_END mid-fight).
   *  Restores inCombat and re-arms the swing timer WITHOUT resetting damage stats or
   *  combatStartTime, so the full fight's DPS calculation remains intact. */
  resumeCombat(ts: number): void {
    if (this.inCombat) return
    this.inCombat = true
    // combatStartTime intentionally unchanged — full fight duration preserved.
    // Bootstrap to ts if it was never set (first fight, no prior onCombatStart).
    if (this.combatStartTime <= 0) this.combatStartTime = ts
    // Do NOT call resetScore() — keep accumulated damage stats
    // Preserve measuredIntervals and PUNCH_INTERVAL from the last calibration.
    // If the haste hasn't changed (most common case: false MOB_DIED mid-fight),
    // old measurements are still valid and calibration stays converged instantly.
    // If haste genuinely changed, closeRound()'s 8% change-detection will flush
    // the buffer on the first divergent measurement.
    // Only reset the round-close anchor so the first closeRound() after resume
    // doesn't measure an interval that spans the combat gap.
    this.calibrationEvent    = null
    this.lastRoundCloseTime  = 0
    this.roundHadKeystroke   = false
    this.roundHadFistAttempt = false
    const interval   = this.cfg.PUNCH_INTERVAL   // keep calibrated value
    const halfWindow = this.computeWindowWidth(interval) / 2
    this.cfg.GOOD_WINDOW     = halfWindow
    this.nextSwingTime   = ts + s(interval)
    this.nextNoteTime    = ts + s(interval) + s(halfWindow) + s(this.cfg.TARGET_OFFSET)
    this.notesAnchored   = true
    this.swingTimerValid = true
    this.roundOpen       = false
    this.lastKnownInterval = interval
  }

  onCombatEnd(ts: number): GradeResult {
    if (!this.inCombat) return this.makeGrade()
    // Close any open OOR period before computing engagedMs
    if (this.outOfRangeStart !== null) {
      this.totalOutOfRangeMs += Math.max(0, ts - this.outOfRangeStart)
      this.outOfRangeStart = null
    }
    this.inCombat = false
    this.roundOpen = false
    this.notesAnchored = false
    this.swingTimerValid = false
    for (const note of this.notes) {
      if (note.state === 'active') {
        note.state = 'missed'
      }
    }
    return this.makeGrade()
  }

  onMainhandCrush(ts: number, damage: number, _hit: boolean, skipCalibration = false): void {
    if (damage > 0) this.totalMeleeDamage += damage
    if (!this.inCombat) return
    if (damage > 0) this.damageLog.push([ts - this.combatStartTime, damage])

    if (this.roundOpen) {
      if (damage > 0) this.roundMainhandDamage += damage
      if (__DEV__) console.debug(`[calib] mainhand crush (same round): damage=${damage} hit=${_hit} skipCalibration=${skipCalibration}`)
      this.lastCrushTime = ts
    } else {
      if (__DEV__) {
        const sinceLast = this.lastCrushTime > 0 ? ((ts - this.lastCrushTime) / 1000).toFixed(3) : 'n/a'
        console.debug(`[calib] mainhand crush (new round): damage=${damage} hit=${_hit} skipCalibration=${skipCalibration} sinceLastCrush=${sinceLast}s`)
      }
      // 2H swings lost to a clip/cascade: every predicted slot that passed with no 2H round was a weave
      // opportunity the player never got. Count them as failed rounds (the first is already a clip).
      if (this.intervalClipped && this.swingTimerValid && this.nextSwingTime > 0 && this.cfg.PUNCH_INTERVAL > 0) {
        const lost = Math.round((ts - this.nextSwingTime) / s(this.cfg.PUNCH_INTERVAL))
        if (lost > 0) { this.roundCount += lost; this.clippedRounds += Math.max(0, lost - 1) }
      }
      this.roundOpen = true
      this.roundSkipCalibration = skipCalibration
      this.lastCrushTime = ts
      this.lastMainhandTs = ts
      this.roundReactionCounted = false
      this.roundHadFistAttempt = false
      this.roundHadKeystroke   = false
      this.intervalClipped = false
      this.intervalFistTs = 0
      this.roundFistDamages = []
      this.roundMainhandDamage = damage > 0 ? damage : 0
      // swingTimerValid intentionally kept — the predicted swing just happened as expected.
      // Cleared only by onOutOfRange or combat end.
    }
  }

  /**
   * Returns true if this fist attack was identified as a mainhand clip.
   * reactionTs: renderer performance.now() at IPC receipt — same clock as lastMainhandTs.
   *             Must be passed separately because ts is latency-compensated for scoring.
   */
  onFistAttack(ts: number, damage: number, hit: boolean, reactionTs: number): boolean {
    if (!this.inCombat) return false

    // A second, separate weave swing within one 2H interval also clips the upcoming 2H swing: the first
    // weave already used the offhand's turn. Extras of the same weave (flurry, Wu, double attack) land
    // within ms of it, so only a swing a good fraction of the offhand delay later counts.
    const sepMs = Math.max(400, this.effectiveOffhandDelay * 500)
    const doubleWeave = this.intervalFistTs > 0 && reactionTs - this.intervalFistTs > sepMs
    if (this.isClip(ts) || doubleWeave) {
      this.noteErrorEvent(reactionTs, false)
      this.countClip()
      for (let i = this.notes.length - 1; i >= 0; i--) {
        const note = this.notes[i]
        if (note.state === 'hit') {
          note.state = 'clipped'
          break
        }
      }
      return true
    }
    if (this.intervalFistTs === 0) this.intervalFistTs = reactionTs

    // A weave swing after the round closed (> ROUND_CLUSTER_WINDOW after the 2H swing) but early enough
    // not to clip the next 2H swing is still a correctly timed weave for the round just closed.
    if (!this.roundOpen && this.lastRoundValid && !this.intervalClipped) {
      if (!this.lastRoundWeaved) { this.roundsWithWeave++; this.lastRoundWeaved = true }
      if (!this.lastRoundKeyed)  { this.keystrokeRoundsWithWeave++; this.lastRoundKeyed = true }
    }

    this.fistAttemptCount++
    this.roundHadFistAttempt = true
    // Record reaction time once per round: time from mainhand crush to first fist attempt.
    // Both timestamps use renderer performance.now() so the clocks match.
    if (this.lastMainhandTs > 0 && !this.roundReactionCounted && reactionTs >= this.lastMainhandTs) {
      this.reactionTimeSum += reactionTs - this.lastMainhandTs
      this.reactionTimeCount++
      this.roundReactionCounted = true
    }
    if (hit && damage > 0) {
      this.totalFistDamage += damage
      this.totalMeleeDamage += damage
      this.fistAttackCount++
      this.roundFistDamages.push(damage)
      this.damageLog.push([reactionTs - this.combatStartTime, damage])
    }
    return false
  }

  /** Register a mistimed weave attempt for feedback and the summary count. Presses are separate attempts
   *  if > 250 ms apart. A swing is the same attempt as a press flagged within the last 500 ms (the swing
   *  follows its key by 150-350 ms), and its extra hits land within 400 ms of it. */
  private noteErrorEvent(ts: number, isPress: boolean): void {
    if (isPress) {
      if (ts - this.lastErrorPressTs <= 250) return
      this.lastErrorPressTs = ts
    } else {
      if (ts - this.lastErrorPressTs <= 500 || ts - this.lastErrorSwingTs <= 400) { this.lastErrorSwingTs = ts; return }
      this.lastErrorSwingTs = ts
    }
    this.weaveErrors++
    this.clipEvents++
  }

  /** A weave key press at a time that will clip the next 2H swing: after the weave window has closed, but
   *  not within 250 ms of the predicted swing (a press right after the 2H swing can reach us before its
   *  swing event does). Returns true if flagged; the press then earns no score. */
  onWeaveKeyAttempt(ts: number): boolean {
    if (!this.inCombat || !this.swingTimerValid || this.roundOpen || this.nextSwingTime <= 0) return false
    const window = this.cfg.CLIP_AUTO ? s(this.effectiveOffhandDelay) : s(this.cfg.CLIP_DETECTION_WINDOW)
    const bad = (ts > this.nextSwingTime - window && ts < this.nextSwingTime - 250) || ts > this.nextSwingTime + 300
    if (!bad) return false
    this.noteErrorEvent(ts, true)
    this.countClip()
    return true
  }

  /** Count one clip per lost 2H swing and revoke the credit the interval's weave had earned. */
  private countClip(): void {
    if (this.intervalClipped) return
    this.intervalClipped = true
    this.clippedRounds++
    if (this.roundOpen) {
      // Round not closed yet: it hasn't been credited, so just stop it from being credited.
      this.roundHadFistAttempt = false
      this.roundHadKeystroke = false
    } else if (this.lastRoundValid) {
      if (this.lastRoundWeaved) { this.roundsWithWeave--; this.lastRoundWeaved = false }
      if (this.lastRoundKeyed)  { this.keystrokeRoundsWithWeave--; this.lastRoundKeyed = false }
    }
  }

  onMiscDamage(damage: number): void {
    if (!this.inCombat || damage <= 0) return
    this.totalMeleeDamage += damage
    this.damageLog.push([performance.now() - this.combatStartTime, damage])
  }

  /** Accumulate damage sourced from the log file (used in hybrid mode). */
  onLogDamage(damage: number, source: 'mainhand' | 'fist' | 'misc'): void {
    if (damage <= 0) return
    const now = performance.now()
    if (source === 'mainhand') {
      this.totalMeleeDamage += damage
      if (this.inCombat) {
        this.damageLog.push([now - this.combatStartTime, damage])
        // Track per-round mainhand damage so huge-round detection works in hybrid mode
        if (this.roundOpen) this.roundMainhandDamage += damage
      }
    } else if (source === 'fist') {
      if (!this.inCombat) return
      this.totalFistDamage  += damage
      this.totalMeleeDamage += damage
      this.fistAttackCount++
      this.damageLog.push([now - this.combatStartTime, damage])
      // Track per-round fist damage so huge-round detection includes weave hits
      if (this.roundOpen) this.roundFistDamages.push(damage)
    } else {
      if (!this.inCombat) return
      this.totalMeleeDamage += damage
      this.damageLog.push([now - this.combatStartTime, damage])
    }
  }

  onOutOfRange(ts: number): void {
    this.swingTimerValid = false
    this.notesAnchored = false
    this.cancelActiveNotes()
    if (this.inCombat && this.outOfRangeStart === null) {
      this.outOfRangeStart = ts
    }
  }

  onReturnInRange(ts: number): void {
    if (this.outOfRangeStart !== null) {
      this.totalOutOfRangeMs += Math.max(0, ts - this.outOfRangeStart)
      this.outOfRangeStart = null
      // Reset the round-close anchor so the next closeRound() produces no measurement.
      // Without this, the interval measured after returning includes the OOR gap:
      //   measured = lastCrushTime_before_OOR + OOR_duration + swing_tick_after_return
      // At high haste (e.g. 80%, 1.11s interval) a brief OOR of ~0.67s inflates the
      // measured interval to ~1.79s, which the coarse calibration reads as ~12% haste.
      this.lastRoundCloseTime = 0
    }
  }

  /**
   * Return per-second time-averaged DPS samples for the completed fight.
   * Each index i represents second (i+1). DPS is compensated by treating
   * the first `compensationSec` seconds as if `compensationSec` seconds have
   * elapsed — this smooths out the initial spike where small elapsed time
   * inflates the DPS value.
   */
  getDpsSamples(compensationSec = 15): number[] {
    if (this.damageLog.length === 0) return []
    const maxMs  = this.damageLog[this.damageLog.length - 1][0]
    const maxSec = Math.ceil(maxMs / 1000)
    const samples: number[] = []
    let cumDamage = 0
    let logIdx    = 0
    for (let t = 1; t <= maxSec; t++) {
      const tMs = t * 1000
      while (logIdx < this.damageLog.length && this.damageLog[logIdx][0] <= tMs) {
        cumDamage += this.damageLog[logIdx][1]
        logIdx++
      }
      const denom = Math.max(t, compensationSec * (1 - Math.exp(-3 * t / compensationSec)))
      samples.push(cumDamage / denom)
    }
    return samples
  }

  /**
   * Highest total damage dealt within any rolling `windowMs` window of the
   * fight — i.e. best burst damage. Computed via a sliding-window sum over
   * the raw (unbucketed) damage log, so it isn't diluted by second-boundary
   * bucketing the way getDpsSamples() is.
   */
  getBestWindowDamage(windowMs = 1000): number {
    if (this.damageLog.length === 0) return 0
    const log = [...this.damageLog].sort((a, b) => a[0] - b[0])
    let best = 0, sum = 0, left = 0
    for (let right = 0; right < log.length; right++) {
      sum += log[right][1]
      while (log[left][0] < log[right][0] - windowMs) {
        sum -= log[left][1]
        left++
      }
      if (sum > best) best = sum
    }
    return best
  }

  /**
   * Score a weapon-swap attempt (mouse click or SPACE).
   * Returns ['HIT', pts] | [null, 0]
   */
  registerClick(ts: number): [string | null, number] {
    // Score nearest active note within window
    let best: Note | null = null
    let bestDelta = Infinity

    for (const note of this.notes) {
      if (note.state !== 'active') continue
      const delta = Math.abs(ts - note.targetTime)
      if (delta <= s(this.cfg.GOOD_WINDOW) && delta < bestDelta) {
        best = note
        bestDelta = delta
      }
    }

    if (!best) return [null, 0]

    this.roundHadKeystroke = true
    best.state   = 'hit'
    best.hitTime = ts
    return ['HIT', 0]
  }

  get predictedInterval(): number {
    return (this.cfg.BASE_WEAPON_DELAY / 10.0) / (1.0 + this.cfg.HASTE_PCT / 100.0)
  }

  get effectiveOffhandDelay(): number {
    // Derive from current PUNCH_INTERVAL using the weapon delay ratio — this is algebraically
    // equivalent to the haste formula but doesn't depend on HASTE_PCT being accurately known.
    // Both mainhand and offhand share the same haste multiplier, so the ratio is constant.
    return this.cfg.PUNCH_INTERVAL * this.cfg.OFFHAND_WEAPON_DELAY / this.cfg.BASE_WEAPON_DELAY
  }

  /** Full weave window width in seconds for a given swing interval.
   *  When WEAVE_WINDOW_MS is set the manual value is used directly (can exceed the
   *  auto-calculated window).  Dynamic weaving (applyDynamicWeaveWindow) may still
   *  clamp the window down to the real available time when a weapon-swap signal fires. */
  computeWindowWidth(interval: number, effectiveDelay = this.effectiveOffhandDelay): number {
    if (this.cfg.WEAVE_WINDOW_MS > 0) return this.cfg.WEAVE_WINDOW_MS / 1000
    return Math.max(0.2, interval - effectiveDelay)
  }

  adjustInterval(delta: number): void {
    this.cfg.PUNCH_INTERVAL = Math.max(0.5, Math.min(12.0, this.cfg.PUNCH_INTERVAL + delta))
  }

  /** Returns true if ts falls within any note's scoring window.
   *  Includes recently auto-missed notes so a punch that arrives a frame after
   *  the window closes still registers as in-window for positive-audio feedback.
   *  Also includes notes already scored 'hit' by the weave keypress (keystroke grading): the
   *  swing event arrives after the key, and must still count as in-window. */
  isInWeaveWindow(ts: number): boolean {
    return this.notes.some(n =>
      (n.state === 'active' || n.state === 'missed' || n.state === 'hit') &&
      Math.abs(ts - n.targetTime) <= s(this.cfg.GOOD_WINDOW))
  }

  /**
   * Record a weave key press for log-grading mode without touching note state or scoring.
   * Sets roundHadKeystroke so the attempt is counted at round close.
   * Returns true if the keystroke landed in the window (and was newly recorded).
   */
  noteKeystrokeInWindow(ts: number): boolean {
    if (!this.inCombat || this.roundHadKeystroke) return false
    if (this.isInWeaveWindow(ts)) {
      this.roundHadKeystroke = true
      return true
    }
    return false
  }

  /**
   * Record a bandolier-swap weave attempt for inferred DW mode.
   * Caller has already confirmed the swap is inside the weave window.
   * Sets roundHadKeystroke so the attempt is counted at round close, without
   * touching note state or scoring counters.
   */
  noteInferredWeaveAttempt(): void {
    if (!this.inCombat || this.roundHadKeystroke) return
    this.roundHadKeystroke = true
  }

  /**
   * Call every frame. Closes open rounds, pre-generates notes, auto-misses expired notes.
   */
  update(now: number): void {
    if (!this.inCombat) return

    // Detect interval change — discard stale pre-generated notes
    const currentInterval = this.cfg.PUNCH_INTERVAL
    if (Math.abs(currentInterval - this.lastKnownInterval) > 0.10) {
      this.cancelActiveNotes()
      this.notesAnchored = false
      this.lastKnownInterval = currentInterval
    }

    // Close round once no new crush arrives within cluster window
    if (this.roundOpen && now > this.lastCrushTime + s(this.cfg.ROUND_CLUSTER_WINDOW)) {
      this.closeRound()
    }

    // Pre-generate upcoming notes for highway runway (10 rounds ahead — extras start off-screen and scroll in)
    if (this.notesAnchored) {
      const interval  = s(this.cfg.PUNCH_INTERVAL)
      const lookahead = now + 10.0 * interval
      while (this.nextNoteTime <= lookahead) {
        const note: Note = { noteId: this.nextId++, targetTime: this.nextNoteTime,
          swingTime: this.nextNoteTime - s(this.cfg.GOOD_WINDOW),
          state: 'active', hitTime: null }
        this.notes.push(note)
        this.nextNoteTime += interval
      }
    }

    // Auto-miss notes whose window has passed
    for (const note of this.notes) {
      if (note.state === 'active' && now > note.targetTime + s(this.cfg.GOOD_WINDOW)) {
        note.state = 'missed'
      }
    }

    // Purge old notes
    const cutoff = s(this.cfg.GOOD_WINDOW + 2.0)
    if (this.notes.some(n => now - n.targetTime >= cutoff)) {   // no allocation unless something expired
      this.notes = this.notes.filter(n => now - n.targetTime < cutoff)
    }
  }

  makeGrade(): GradeResult {
    const useKeystroke = this.cfg.KEYSTROKE_GRADING
    const weavedRounds = useKeystroke ? this.keystrokeRoundsWithWeave : this.roundsWithWeave
    const pctInGreen   = this.roundCount > 0 ? weavedRounds / this.roundCount : 0.0

    let grade = 'F'
    for (const [threshold, letter] of GRADE_THRESHOLDS) {
      if (pctInGreen >= threshold) { grade = letter; break }
    }

    const fightDuration = this.combatStartTime > 0
      ? performance.now() - this.combatStartTime : 0.0
    const outOfRangeMs = this.totalOutOfRangeMs
    const engagedMs    = Math.max(0, fightDuration - outOfRangeMs)

    const addedDps = engagedMs > 0
      ? this.totalFistDamage / (engagedMs / 1000) : 0.0
    const totalDps = engagedMs > 0
      ? this.totalMeleeDamage / (engagedMs / 1000) : 0.0

    const avgReactionMs = this.reactionTimeCount > 0
      ? this.reactionTimeSum / this.reactionTimeCount
      : null

    return { grade, mobName: '', pctInGreen,
      roundsWeaved: this.roundsWithWeave,
      keystrokeRoundsWeaved: this.keystrokeRoundsWithWeave,
      totalRounds: this.roundCount,
      weaveAttempts: this.fistAttemptCount, weaveLanded: this.fistAttackCount, clippedRounds: this.clippedRounds, weaveErrors: this.weaveErrors,
      totalFistDamage: this.totalFistDamage, fightDuration, addedDps, totalDps,
      totalDamage: this.totalMeleeDamage, avgReactionMs,
      keystrokeGrading: useKeystroke, outOfRangeMs, engagedMs,
      bestOneSecondDamage: this.getBestWindowDamage(1000) }
  }

  // ── Internal ─────────────────────────────────────────────────

  private closeRound(): void {
    this.roundOpen = false
    const roundEnd = this.lastCrushTime
    const prevInterval = this.cfg.PUNCH_INTERVAL

    let interval: number
    if (this.lastRoundCloseTime > 0) {
      const measured = (roundEnd - this.lastRoundCloseTime) / 1000  // seconds
      // Accept plausible single-swing durations only. Cap at 130% of the unhasted
      // weapon delay — a skipped/OOR swing appears as ≥2× the real interval and
      // would otherwise drag the median too low.
      const maxPlausible = (this.cfg.BASE_WEAPON_DELAY / 10) * 1.3
      // Minimum plausible interval = weapon at a 225% haste cap (base / 3.25).
      // Any measured gap shorter than this must be a riposte or other non-swing event
      // that slipped through — reject it before it can pollute the rolling median.
      // Must stay well above any haste % actually achievable in-game: a raid character
      // stacking spell + item + AA haste can realistically clear 125%+, and setting this
      // too tight censors the fast (correct) swings while keeping the slow ones, which
      // biases the rolling median down and stops calibration from ever reaching the true
      // value — it plateaus noticeably below actual haste instead of converging to it.
      const minPlausible = (this.cfg.BASE_WEAPON_DELAY / 10) / 3.25
      const inRange = measured >= minPlausible && measured <= maxPlausible
      if (!this.roundSkipCalibration && inRange) {
        // Change detection: if the new measurement diverges from the running median
        // by more than 8%, a genuine haste or weapon-swap event has occurred.
        // Discard stale samples so calibration converges in ~3 swings instead of
        // slowly drifting over a full buffer rotation.
        if (this.measuredIntervals.length >= 3) {
          const currentMedian = RhythmEngine.median(this.measuredIntervals)
          if (Math.abs(measured - currentMedian) / currentMedian > 0.08) {
            if (__DEV__) {
              console.debug(`[calib] flushed buffer: measured=${measured.toFixed(3)}s diverged ` +
                `${(Math.abs(measured - currentMedian) / currentMedian * 100).toFixed(1)}% from median=${currentMedian.toFixed(3)}s`)
            }
            this.measuredIntervals = []
          }
        }
        this.measuredIntervals.push(measured)
        if (this.measuredIntervals.length > RhythmEngine.CALIB_BUFFER)
          this.measuredIntervals.shift()
      }
      if (__DEV__) {
        const reason = this.roundSkipCalibration
          ? 'skipCalibration (bandolier weave)'
          : !inRange
            ? (measured < minPlausible ? `too short (< ${minPlausible.toFixed(3)}s, likely riposte/offhand bleed-through)` : `too long (> ${maxPlausible.toFixed(3)}s, likely OOR/skipped swing)`)
            : 'accepted'
        console.debug(`[calib] round close: measured=${measured.toFixed(3)}s reason=${reason} ` +
          `buffer=[${this.measuredIntervals.map(v => v.toFixed(3)).join(', ')}]`)
      }
      // Rolling median: robust to outliers — up to (n/2 - 1) bad values can't corrupt the result.
      // Use 3+ samples for stability; fall back to current PUNCH_INTERVAL while building up.
      const raw = this.measuredIntervals.length >= 3
        ? RhythmEngine.median(this.measuredIntervals)
        : this.cfg.PUNCH_INTERVAL
      if (raw < minPlausible) {
        if (__DEV__) console.debug(`[calib] median ${raw.toFixed(3)}s below minPlausible — buffer reset, keeping PUNCH_INTERVAL=${this.cfg.PUNCH_INTERVAL.toFixed(3)}s`)
        this.measuredIntervals = []
        interval = this.cfg.PUNCH_INTERVAL
      } else {
        interval = raw
      }
    } else {
      interval = this.predictedInterval
      if (__DEV__) console.debug(`[calib] first round after (re)anchor — using predictedInterval=${interval.toFixed(3)}s`)
    }

    // Signal a calibration banner when the interval shifts by more than 50 ms.
    if (Math.abs(interval - this.cfg.PUNCH_INTERVAL) > 0.05) {
      this.calibrationEvent = { interval }
      if (__DEV__) {
        console.debug(`[calib] AUTO-CALIBRATE: ${prevInterval.toFixed(3)}s -> ${interval.toFixed(3)}s ` +
          `(${((this.cfg.BASE_WEAPON_DELAY / 10 / interval - 1) * 100).toFixed(1)}% haste)`)
      }
    }

    this.lastRoundCloseTime = roundEnd
    this.cfg.PUNCH_INTERVAL = interval

    const windowWidth = this.computeWindowWidth(interval)
    const halfWindow  = windowWidth / 2.0
    this.cfg.GOOD_WINDOW = halfWindow

    // TARGET_OFFSET (Settings → Timing) shifts where the scoring window sits, to absorb server-side delay.
    const noteTarget = roundEnd + s(halfWindow) + s(this.cfg.TARGET_OFFSET)
    const note: Note = { noteId: this.nextId++, targetTime: noteTarget,
      swingTime: roundEnd, state: 'active', hitTime: null }
    this.notes.push(note)

    this.nextNoteTime = noteTarget + s(interval)
    this.notesAnchored = true

    this.nextSwingTime   = roundEnd + s(interval)
    this.swingTimerValid = true

    // A confirmed fist attack in the log proves the player pressed the weave key —
    // credit keystroke grading too so log-confirmed weaves are never lost even if
    // the uiohook key detection missed the press.
    if (this.roundHadFistAttempt) this.roundHadKeystroke = true

    this.roundCount++
    if (this.roundHadFistAttempt) this.roundsWithWeave++
    if (this.roundHadKeystroke)   this.keystrokeRoundsWithWeave++
    this.lastRoundValid  = true
    this.lastRoundWeaved = this.roundHadFistAttempt
    this.lastRoundKeyed  = this.roundHadKeystroke

    const fistTotal = this.roundFistDamages.reduce((s, d) => s + d, 0)
    this.roundFistDamages = []
    this.roundEndDamage = this.roundMainhandDamage + fistTotal
    this.roundMainhandDamage = 0
  }

  /** Clear the rolling interval buffer — call after a /mystats haste update so
   *  stale measurements from the old haste level don't pollute calibration. */
  resetCalibration(): void {
    this.measuredIntervals = []
    this.calibrationEvent  = null
  }

  private static median(arr: number[]): number {
    const sorted = [...arr].sort((a, b) => a - b)
    const mid = Math.floor(sorted.length / 2)
    return sorted.length % 2 !== 0
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2
  }

  private cancelActiveNotes(): void {
    this.notes = this.notes.filter(n => n.state !== 'active')
  }

  private isClip(ts: number): boolean {
    const window = this.cfg.CLIP_AUTO
      ? s(this.effectiveOffhandDelay)
      : s(this.cfg.CLIP_DETECTION_WINDOW)
    return (
      this.swingTimerValid &&
      !this.roundOpen &&
      // From one offhand delay before the predicted 2H swing onward, with no 2H round open. There is
      // deliberately no upper bound: after a clip the 2H swing is held back and a cascade of weaves can
      // run many intervals past the predicted time. Out-of-range and combat end clear swingTimerValid.
      ts > this.nextSwingTime - window
    )
  }

  /** Hard reset — wipes all state as if the app just launched. */
  reset(): void {
    this.inCombat = false
    this.combatStartTime = 0.0
    this.measuredIntervals = []   // hard reset clears calibration buffer too
    this.resetScore()
  }

  private resetScore(): void {
    this.fistAttemptCount = 0; this.fistAttackCount = 0; this.totalFistDamage = 0; this.totalMeleeDamage = 0
    this.reactionTimeSum = 0; this.reactionTimeCount = 0; this.lastMainhandTs = 0; this.roundReactionCounted = false
    this.roundCount = 0; this.roundsWithWeave = 0; this.keystrokeRoundsWithWeave = 0
    this.clippedRounds = 0; this.lastRoundValid = false; this.lastRoundWeaved = false; this.lastRoundKeyed = false; this.intervalClipped = false; this.intervalFistTs = 0; this.clipEvents = 0; this.weaveErrors = 0; this.lastErrorPressTs = -1e9; this.lastErrorSwingTs = -1e9
    this.roundHadFistAttempt = false; this.roundHadKeystroke = false
    this.notes = []; this.nextId = 0
    this.roundOpen = false; this.notesAnchored = false
    this.lastRoundCloseTime = 0.0; this.nextSwingTime = 0.0
    this.swingTimerValid = false
    this.roundFistDamages = []
    this.roundMainhandDamage = 0; this.roundEndDamage = null
    this.lastKnownInterval = this.cfg.PUNCH_INTERVAL   // keep calibrated value
    // measuredIntervals intentionally preserved — if haste hasn't changed between
    // fights the old buffer gives instant calibration continuity.  closeRound()'s
    // 8% change-detection will flush if a genuine haste change occurred.
    this.calibrationEvent = null
    this.totalOutOfRangeMs = 0; this.outOfRangeStart = null
    this.disciplinesUsed = new Set()
    this.damageLog = []
  }
}

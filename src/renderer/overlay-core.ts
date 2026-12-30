/**
 * Basketweaver overlay — shared core.
 *
 * Everything that is not drawing: game-event handling, weave / DW-no-roll feedback, rogue tracking,
 * buffs, history, leaderboard records, the frame loop and Weave Trace hooks. The two overlay styles
 * (overlay-refined.ts, overlay-highcontrast.ts) extend this and only supply layout, palette, banner
 * wording and the draw* methods — so a behaviour fix is made once and applies to both.
 */

import { Config, baseHeight, tankOnly, type ConfigType } from '../shared/config'
import { lookupMobAc } from '../shared/mob-ac'
import { EvType, type GameEvent, type HitRecord } from '../shared/events'
import { RhythmEngine, type GradeResult } from './rhythm-engine'
import { AudioManager } from './audio-manager'
import type { EncounterRecord } from '../shared/leaderboard-types'
import { activeDiscipline, computeDiscReuseSeconds, DISCIPLINE_COLORS, DISCIPLINE_FILLS, MEND_REUSE_SEC, WARRIOR_STANCE_MS, type DisciplineKey } from '../shared/discipline-timers'
import { BackstabTimer } from './backstab-timer'
import { EvadeTimer } from './evade-timer'
import type { TankDebuff } from '../shared/npc-spells'
import { IncomingTracker, type BurstKind, type SwingResult } from './incoming-tracker'
import { drawTankPanel, type TankPalette } from './tank-panel'
import { trace, traceRecording, setRunwaySnapshotProvider } from './weave-trace'
import { COMBAT_IDLE_TIMEOUT_MS, now, bestWindowDamage, DEBUFF_ALERT_SOUND_NAMES, Banner, GradeScreen, RogueSummaryScreen, Shard, rgbaHex } from './overlay-anim'

export type BannerKind =
  | 'weaponMode' | 'swingTimer' | 'maxHit' | 'cursor' | 'oor' | 'weapon' | 'offhand' | 'message' | 'haste'
  | 'avatar' | 'savagery' | 'whirlwind' | 'stonestance' | 'evasive' | 'defensive' | 'evade' | 'monsterCrit' | 'crit'
  | 'swapBackstab' | 'swapDps' | 'autoCal' | 'hugeRound' | 'copied' | 'clipboardError'
export interface BannerArgs {
  name?: string; delay?: number; hastePct?: number; interval?: number
  text?: string; color?: string; success?: boolean; backstabCrit?: boolean
}

export interface Notice { text: string; color: string; alpha: number }

/** Banners about weaving or the player's own swing timing: noise when the weave track is hidden. */
const WEAVE_BANNERS: ReadonlySet<BannerKind> = new Set(['weaponMode', 'swingTimer', 'weapon', 'offhand', 'autoCal'])

export abstract class OverlayCore {
  // ── Style hooks (the only things the two overlay styles supply) ──────────
  /** Called once per frame after update(); the style paints everything. */
  protected abstract draw(): void
  protected abstract computeLayout(): void
  protected abstract hzCenter(): [number, number]
  protected abstract spawnWeaveExplosion(): void
  protected abstract spawnBackstabExplosion(): void
  protected abstract spawnEvadeExplosion(): void
  /** Hit sparks at the hit zone — styles without particles leave this empty. */
  protected spawnParticles(_x: number, _y: number): void {}
  /** Style-owned animations that must keep the loop at full rate (particles, queued big banners). */
  protected extraAnimating(): boolean { return false }
  /** Per-frame advance of style-owned animations. */
  protected updateVisuals(_dt: number): void {}
  /** Crit / huge-round banners; a style may queue them so two never overlap. */
  protected pushBigBanner(b: Banner): void { this.banners.push(b) }
  /** Wording + colour of every status banner (defaults are the Refined style). */
  protected bannerStyle(kind: BannerKind, a: BannerArgs): { text: string; color: string } {
    const d = (a.delay ?? 0) / 10
    switch (kind) {
      case 'weaponMode':    return { text: 'Weapon detected — weave mode', color: '#ff9d3b' }
      case 'swingTimer':    return { text: 'Swing Timer Mode', color: '#ff9d3b' }
      case 'maxHit':        return { text: 'MAX HIT', color: '#ffd700' }
      case 'cursor':        return { text: 'Item on cursor — weapon swap blocked', color: '#ff9d3b' }
      case 'oor':           return { text: 'Out of range / no LoS — swing timer desynced', color: '#ff9d3b' }
      case 'weapon':        return { text: `Weapon: ${a.name}  (delay ${d.toFixed(1)}s)`, color: '#5aeb96' }
      case 'offhand':       return { text: `Offhand: ${a.name}  (delay ${d.toFixed(1)}s)`, color: '#5aeb96' }
      case 'message':       return { text: a.text ?? '', color: a.color ?? '#ffffff' }
      case 'haste':         return { text: `Haste sync: ${(a.interval ?? 0).toFixed(2)}s  (${(a.hastePct ?? 0).toFixed(0)}% haste)`, color: '#5aeb96' }
      case 'avatar':        return { text: 'Avatar ON', color: '#a855f7' }
      case 'savagery':      return { text: a.text ?? '', color: '#f97316' }
      case 'whirlwind':     return { text: 'Whirlwind', color: '#c084fc' }
      case 'stonestance':   return { text: 'Stonestance', color: '#9ca3af' }
      case 'evasive':       return { text: 'Evasive', color: '#38bdf8' }
      case 'defensive':     return { text: 'Defensive', color: '#facc15' }
      case 'evade':         return { text: a.text ?? '', color: a.success ? '#5ad4ff' : '#8189a8' }
      case 'monsterCrit':   return { text: 'Monster Crit', color: '#ff4444' }
      case 'crit':          return { text: 'Crit', color: a.backstabCrit ? '#ff4444' : '#ffffff' }
      case 'swapBackstab':  return { text: 'Swap to BACKSTAB weapon!', color: '#ff9d3b' }
      case 'swapDps':       return { text: 'Swap back to DPS weapon', color: '#ff9d3b' }
      case 'autoCal':       return { text: `Auto-calibrated: ${(a.interval ?? 0).toFixed(2)}s  (${(a.hastePct ?? 0).toFixed(0)}% haste)`, color: '#ffc844' }
      case 'hugeRound':     return { text: 'Huge Round!!!', color: '#ffd700' }
      case 'copied':        return { text: 'Copied!', color: '#5aeb96' }
      case 'clipboardError':return { text: 'Clipboard error!', color: '#ff4040' }
    }
  }
  protected pushStyled(kind: BannerKind, durationMs: number, a: BannerArgs = {}, sub?: string, big = false): void {
    if (this.tankOnly && WEAVE_BANNERS.has(kind)) return
    const s = this.bannerStyle(kind, a)
    const b = new Banner(s.text, s.color, durationMs, sub)
    if (big) this.pushBigBanner(b); else this.banners.push(b)
  }

  constructor(canvas: HTMLCanvasElement) {
    setRunwaySnapshotProvider(() => this.traceRunway())
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')!
    this.cfg = Config
    this.rhythm = new RhythmEngine(Config)
    this.audio = new AudioManager(Config)
    this.audio.preload()
    this.backstab = new BackstabTimer(this.cfg.ROGUE_SWAP_WARN_MS)
    this.evade = new EvadeTimer()
    // Subclass constructors call computeLayout() once their own fields exist.
  }

  /** Tanking Mode: NPC melee aimed at the player. Independent of weave / rogue combat state. */
  readonly incoming = new IncomingTracker()

  /** Live target from the Zeal pipe; null without it. */
  private zealTarget: string | null = null
  /** The pipe knows the target at once; otherwise it is whoever the player last swung at. */
  private get tankTarget(): string { return this.zealTarget ?? this.currentTarget }

  /** Tanking Mode with the weave track hidden: no track, footer, grade, or weave sounds and banners. */
  protected get tankOnly(): boolean { return tankOnly(this.cfg) }

  /** The one notification the slim strip has room for: big alerts, then other alerts, then hit numbers. */
  private stripNotice(): Notice | null {
    let best: Banner | null = null, bestRank = -1
    for (const b of this.banners) {
      const rank = b.large ? 2 : b.bigNumber === undefined ? 1 : 0
      if (rank >= bestRank) { best = b; bestRank = rank }      // newest of the most important kind
    }
    if (best) return { text: best.text.replace(/\n/g, ' ') + (best.bigNumber ? ` ${best.bigNumber}` : ''), color: best.color, alpha: best.alpha }
    if (this.wuProcFlash > 0) return { text: `${this.wuProcLabel}  ${this.wuProcSub}`, color: '#ffd700', alpha: Math.min(1, this.wuProcFlash * 2.5) }
    if (this.quadAttackFlash > 0)   return { text: 'QUAD ATK',   color: '#ff7d3b', alpha: this.quadAttackFlash }
    if (this.tripleAttackFlash > 0) return { text: 'TRIPLE ATK', color: '#ff8c3c', alpha: this.tripleAttackFlash }
    if (!this.inCombat && !this.logSelected) return { text: 'No log file selected', color: '#a0a8d2', alpha: 0.6 }
    if (!this.inCombat && now() - this.lastLogActivityTs > 15_000) return { text: 'Log not updating', color: '#a0a8d2', alpha: 0.4 }
    return null
  }

  /** Tank only: DPS and target AC on the left, notifications in the rest. Takes the place of track and footer. */
  protected drawStatusStrip(y: number, p: TankPalette): void {
    const ctx = this.ctx
    const w = this.canvas.width, h = baseHeight(this.cfg) - y, cy = y + h / 2
    ctx.fillStyle = p.track; ctx.fillRect(0, y, w, h)
    this.drawDiscFill(y, h)
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
    const ac = lookupMobAc(this.currentTarget)
    let x = 10
    for (const [label, value] of [['DPS', `${this.dpsDisplayTotal}`], ['AC', ac === 'ambiguous' ? '--*' : `${ac ?? '--'}`]]) {
      ctx.font = `600 9px ${p.font}`;  ctx.fillStyle = this.disc ? p.text : p.dim;  ctx.fillText(label, x, cy); x += ctx.measureText(label).width + 4
      ctx.font = `700 12px ${p.font}`; ctx.fillStyle = p.text; ctx.fillText(value, x, cy)
      x += Math.max(28, ctx.measureText(value).width) + 8      // fixed minimum, so the row doesn't jitter
    }
    const n = this.stripNotice()
    if (!n) return
    const room = w - 8 - x
    let size = 15
    do { ctx.font = `600 ${size}px ${p.bannerFont}` } while (ctx.measureText(n.text).width > room && --size > 8)
    let text = n.text
    while (text.length > 1 && ctx.measureText(text).width > room) text = text.replace(/.…?$/u, '…').replace(/^…$/, '')
    ctx.textAlign = 'center'
    ctx.fillStyle = rgbaHex(n.color, n.alpha)
    ctx.fillText(text, x + room / 2, cy)
    ctx.textAlign = 'left'
  }

  /**
   * Rogue Mode messages, newest first. The top of its track belongs to the evade strip and the middle to the
   * countdown, so they get their own spots (drawRogueNotices in each style) instead of the usual banner stack.
   */
  protected rogueNotices(big: boolean): Notice[] {
    const list = this.banners.filter(b => !b.large && (b.bigNumber !== undefined) === big).reverse()
      .map(b => ({ text: b.text.replace(/\n/g, ' ') + (b.bigNumber ? ` ${b.bigNumber}` : ''), color: b.color, alpha: b.alpha }))
    if (big) return list
    // One swap message at most, and only while that swap is still called for.
    const swapIn = this.bannerStyle('swapBackstab', {}), swapOut = this.bannerStyle('swapDps', {})
    const rest = list.filter(n => n.text !== swapIn.text && n.text !== swapOut.text)
    const swap = this.backstab.isReadyButNotSwapped ? { ...swapIn, alpha: 1 }
      : list.find(n => (n.text === swapIn.text && this.backstab.shouldPromptSwapIn)
          || (n.text === swapOut.text && this.backstab.shouldPromptSwapOut))
    return swap ? [swap, ...rest] : rest
  }

  /** Left edge for Rogue Mode text: clear of the hit line, unless the line sits too far right to leave room. */
  protected get rogueTextX(): number {
    const x = this.hzX + this.cfg.HIT_ZONE_VISUAL_OFFSET + 14
    return x < this.canvas.width * 0.35 ? x : 10
  }

  /** Notices side by side, centred between x0 and x1. Shrinks to fit, then leaves out the oldest. */
  protected drawNoticeRow(items: readonly Notice[], x0: number, x1: number, y: number, size: number, font: string, plate: string): void {
    const ctx = this.ctx, GAP = 14, MIN = 9
    const row = [...items]
    const width = (): number => row.reduce((s, n) => s + ctx.measureText(n.text).width, GAP * (row.length - 1))
    for (let px = size; row.length > 0; ) {
      ctx.font = `700 ${px}px ${font}`
      if (width() <= x1 - x0 || (row.length === 1 && px === MIN)) break
      if (px > MIN) px--
      else { row.pop(); px = size }
    }
    if (row.length === 0) return
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
    let x = Math.max(x0, (x0 + x1 - width()) / 2)
    // Backing, so the backstab marker scrolling past doesn't cut through the words
    ctx.globalAlpha = Math.max(...row.map(n => n.alpha)) * 0.85
    ctx.fillStyle = plate; ctx.fillRect(x - 4, y - 7, Math.min(width(), x1 - x0) + 8, 14)
    ctx.globalAlpha = 1
    for (const n of row) {
      ctx.fillStyle = rgbaHex(n.color, n.alpha)
      ctx.fillText(n.text, x, y, x1 - x0)
      x += ctx.measureText(n.text).width + GAP
    }
  }

  /** End of a fight: the weave grade, or just the numbers when the player isn't weaving. */
  private showFightResult(r: GradeResult): void {
    if (!this.tankOnly) { this.gradeScreen = new GradeScreen(r); return }
    this.pushStyled('message', 5000, { text: `Fight over: ${Math.round(r.totalDps)} DPS`, color: '#5aa8eb' })
  }

  /** White on the High Visibility fill, where the discipline's own colour would blend in. */
  private pushDiscBanner(kind: 'whirlwind' | 'stonestance' | 'evasive' | 'defensive'): void {
    const s = this.bannerStyle(kind, {})
    this.banners.push(new Banner(s.text, this.cfg.HIGH_VIS_DISCIPLINES ? '#ffffff' : s.color, 3000))
  }

  protected updateDisc(): void {
    this.disc = this.cfg.HIGH_VIS_DISCIPLINES ? activeDiscipline({
      innerflame: this.innerflameUntil, whirlwind: this.whirlwindUntil, stonestance: this.stonestanceUntil,
      evasive: this.evasiveUntil, defensive: this.defensiveUntil,
    }, now()) : null
  }

  /** One horizontal band of the discipline meter. Called right after each area paints its own background, so
   *  the bands join into one fill and everything else is drawn on top of it. */
  protected drawDiscFill(y: number, h: number): void {
    if (!this.disc) return
    const ctx = this.ctx, EDGE = 3
    const x = this.canvas.width * this.disc.frac
    ctx.fillStyle = DISCIPLINE_FILLS[this.disc.key];  ctx.fillRect(0, y, x, h)
    ctx.fillStyle = DISCIPLINE_COLORS[this.disc.key]; ctx.fillRect(x - EDGE, y, EDGE, h)
  }

  /** Dark backing under a marker or weave box, so its colour doesn't mix with the discipline fill. */
  protected discPlate(x: number, y: number, w: number, h: number, alpha: number): void {
    if (!this.disc) return
    this.ctx.fillStyle = `rgba(0,0,0,${alpha})`; this.ctx.fillRect(x, y, w, h)
  }

  /** Draws the Tanking Mode panel in the extra height below the normal overlay. */
  protected drawIncoming(palette: TankPalette): void {
    if (!this.cfg.TANKING_MODE) return
    const t = now()
    drawTankPanel(this.ctx, { x: 0, y: baseHeight(this.cfg), w: this.cfg.WINDOW_WIDTH, h: this.cfg.TANK_PANEL_HEIGHT },
      this.incoming.view(t, this.tankTarget), this.incoming.activeDebuffs(t), t, this.hzX + this.cfg.HIT_ZONE_VISUAL_OFFSET, this.speed,
      this.disc ? { ...palette, dim: palette.text } : palette, this.disc ? (y, h) => this.drawDiscFill(y, h) : undefined)
  }

  private handleIncoming(ev: GameEvent): void {
    const d = ev.data ?? {}
    switch (ev.type) {
      case EvType.INCOMING_ATTACK:
        this.incoming.onAttack(d.attacker as string, d.verb as string, d.result as SwingResult, d.damage as number, ev.ts)
        break
      case EvType.INCOMING_BURST:
        this.incoming.playerName = this.charName || this.cfg.LEADERBOARD_CHARACTER_NAME
        this.incoming.onBurst(d.attacker as string, d.kind as BurstKind, d.victim as string | undefined, ev.ts)
        break
      case EvType.INCOMING_CAST:
        this.incoming.onCast(d.caster as string, d.state === 'begin', ev.ts, this.tankTarget)
        break
      case EvType.INCOMING_SPELL: this.incoming.onSpell(d.damage as number, ev.ts, this.tankTarget); break
      case EvType.TANK_DEBUFF:
        if (d.landed) this.incoming.onDebuff(d.landed as TankDebuff, ev.ts, this.tankTarget)
        else this.incoming.onDebuffFaded(d.faded as TankDebuff[])
        break
      case EvType.TANK_BUFFS:  this.incoming.onBuffList(d.buffs as { name: string; ticks: number }[] | null, ev.ts); break
      case EvType.TANK_TARGET: this.zealTarget = d.name as string | null; break
      case EvType.TANK_SPELL_LANDED: this.incoming.onSpellLanded(d.caster as string, ev.ts); break
      case EvType.MOB_SLOWED:   this.incoming.onSpeedChanged((d.mobName as string) ?? ''); break
      case EvType.MOB_DIED:     this.incoming.onMobDied((d.mobName as string) ?? ''); break
      case EvType.COMBAT_END:                              // you died, zoned or logged in
        if (/\bYou have been slain\b/i.test((d.line as string) ?? '')) this.incoming.clearDebuffs()
        this.incoming.reset()
        break
      case EvType.ZONE_CHANGED: this.incoming.reset(); break
    }
  }

  protected canvas: HTMLCanvasElement
  protected ctx: CanvasRenderingContext2D
  protected cfg: ConfigType
  protected rhythm: RhythmEngine
  readonly audio: AudioManager

  protected hzX = 80
  protected runway = 392
  protected highwayY = 24
  protected highwayH = 0
  protected speed = 0; private targetSpeed = 0

  // Visual state
  protected hitFlash = 0
  protected missFlash = 0       // soft "—" chip when a weave passes unused
  protected dwNoRollFlash = 0   // '— DW no roll' text where the miss text sits (set by playDwNoRollCue)
  protected clipWarn = 0        // harsh red wash on actual clip
  protected wuProcFlash = 0     // Technique of Master Wu proc indicator, by the target icon
  protected wuProcLabel = ''
  protected wuProcSub   = ''
  protected tripleAttackFlash = 0    // small top-right icon, independent of banners/wuProc
  protected quadAttackFlash   = 0    // same, for a 4-in-a-row cluster
  protected multiAttackHits: number[] = []  // mainhand-crush timestamps in the current round
  protected multiAttackRoundStart = 0       // ts of the round's first hit — round is capped to 100ms from here
  protected multiAttackFlushTimer: ReturnType<typeof setTimeout> | null = null
  protected dwPendingTs = 0    // timestamp when weave key landed in window; cleared by fist or timer
  protected lastMainhandSwingTs = 0      // last mainhand swing (hit or miss) — DW no-roll only arms shortly after one
  protected dwArmedForMainhandTs = -1     // mainhand swing the no-roll check was already armed for (one check per round)
  protected weaveShards: Shard[] = []
  // Which round's swingTime the fade/explode state below belongs to — lets a new
  // round's box start fresh (fully visible) without an explicit round-change hook.
  protected weaveFadeAnchorSwingTime = -1
  protected weaveBoxExplodeTs = 0   // performance.now() of explosion; 0 = this round's box hasn't exploded
  protected static readonly WEAVE_FADE_MS = 150   // how fast the exploded box's fill disappears
  protected banners: Banner[] = []
  protected gradeScreen: GradeScreen | null = null
  protected copyFlash: { text: string; color: string; born: number } | null = null
  protected lastGradeResult: import('./rhythm-engine').GradeResult | null = null
  protected fightHistory: GradeResult[] = []
  // ── Rogue Mode ────────────────────────────────────────────────
  protected backstab: BackstabTimer
  protected evade: EvadeTimer
  // Backstab/evade flashes are deliberately NOT anchored to readyAt like
  // weaveFadeAnchorSwingTime/weaveBoxExplodeTs are for the (short-cycle)
  // mainhand weave window — on Rogue Mode's much longer cooldowns that anchor
  // pattern left the box/strip fill invisible for the rest of the cycle after
  // every explosion. These are simple one-shot timestamps instead: the box is
  // always drawn at full opacity, and the flash is a separate decaying overlay.
  protected backstabFlashT = 0
  protected backstabFlashRect: { x: number; y: number; w: number; h: number } | null = null
  protected evadeFlashT = 0
  protected rogueInCombat = false
  protected rogueFightStartTs = 0
  protected rogueDamageTotal = 0
  protected rogueBackstabDamageTotal = 0
  protected rogueBackstabHits = 0
  protected rogueBackstabMisses = 0
  protected rogueSummaryScreen: RogueSummaryScreen | null = null
  /** [elapsedMs since rogueFightStartTs, damage] pairs, for the best-1s-burst stat. */
  protected rogueDamageLog: Array<[number, number]> = []
  /** Timestamp (performance.now()) of the last landed backstab — used to detect
   *  a double backstab (two landed hits in quick succession) and to attribute a
   *  CRIT_HIT to a backstab rather than a standard swing. */
  protected lastBackstabHitTs = 0
  /** Highest single backstab hit recorded this session, per weapon name.
   *  Session-scoped (not persisted) — resets on app restart, not per-fight. */
  protected rogueBackstabMaxByWeapon: Map<string, number> = new Map()
  protected dpsDisplayTotal   = 0
  protected dpsDisplayFist    = 0
  protected dpsLastUpdate     = 0
  protected lastFrameTime = 0
  protected lastOhSnapTs = 0
  protected lastCombatActivity = 0
  protected combatStartTs = 0
  protected swingTimerEverValid = false
  protected lastFistHitTs = 0
  protected lastFistAttackTs = 0
  protected hasteCalibrated = false  // true when haste% was derived from measured swings, not /mystats
  protected oorLastSoundTs = 0
  protected consecutiveCrushesWithoutFist = 0
  protected audioMutedRapidAttack = false
  // ── Fist-only / swing-timer mode ─────────────────────────────
  /** True when the player is punching without any detected mainhand weapon swings.
   *  Audio is silenced and fist timing drives the swing timer instead. */
  protected fistOnlyMode = false
  protected combatFistCount  = 0   // fist attempts since combat start
  protected combatCrushCount = 0   // mainhand crush events since combat start
  protected static readonly FIST_ONLY_THRESHOLD = 5  // fist attempts before declaring fist-only
  protected rapidAttackMuteUntil = 0
  protected static readonly RAPID_CRUSH_THRESHOLD = 4
  protected static readonly RAPID_MUTE_MS = 6000
  avatarActive = false
  savageryActive = false
  savageryVariant: 'savagery' | 'ferocity' = 'savagery'
  protected weaveBandolierActive = false
  protected lastKnownMainhand = ''
  protected lastKnownAtkRating = 0
  protected avatarFightMs = 0;     private avatarFightStart:      number | null = null
  protected savageryFightMs = 0;   private savageryFightStart:    number | null = null
  protected innerflameFlightMs = 0; private innerflameFlightStart: number | null = null
  protected innerflameUntil  = 0   // performance.now() expiry; 0 = inactive
  protected whirlwindUntil   = 0   // performance.now() expiry; 0 = inactive
  protected stonestanceUntil = 0   // performance.now() expiry; 0 = inactive
  protected evasiveUntil     = 0   // performance.now() expiry; 0 = inactive
  protected defensiveUntil   = 0   // performance.now() expiry; 0 = inactive
  /** High Visibility Disciplines: the discipline being shown as a full-overlay meter, set at the start of each frame. */
  protected disc: { key: DisciplineKey; frac: number } | null = null
  // The server uses ONE shared reuse timer for all disciplines: performance.now()
  // timestamp when any discipline becomes usable again. Persists through death/zone.
  protected discReadyAt = 0
  // Monk Mend skill reuse (independent of the discipline timer): performance.now()
  // timestamp when Mend is usable again. Persists through death/zone.
  protected mendReadyAt = 0
  // ── Time-weighted average haste% across the fight ─────────────
  // Haste can change mid-fight (clicky, disc, or auto-calibration correcting a
  // wrong initial read) — track how long each value held so the displayed and
  // leaderboard-reported haste% reflect the whole fight, not just the latest value.
  protected hasteFightWeightedMs = 0
  protected hasteSegStart: number | null = null
  protected hasteSegValue = 0

  pinned = true
  charName = ''
  logSelected = false
  protected lastLogActivityTs = 0
  /** The overlay was just pointed at a log: restart the "log not updating" timer. */
  markLogActive(): void { this.lastLogActivityTs = now() }  // updated on log-selected or any game event
  protected currentTarget = ''
  protected lastEnrageAlertMob = ''
  protected lastEnrageAlertTs  = 0
  protected lastTankDeathTs  = 0
  protected lastRootAlertMob = ''
  protected lastRootAlertTs  = 0
  protected lastTashAlertMob = ''
  protected lastTashAlertTs  = 0
  protected lastSlowAlertMob = ''
  protected lastSlowAlertTs  = 0
  protected lastSnareAlertMob = ''
  protected lastSnareAlertTs  = 0
  protected topCrits:      HitRecord[] = []
  protected topHugeRounds: HitRecord[] = []
  // Post-combat glide: keep weave windows scrolling for 3 s after mob dies
  protected postCombatGlideUntil = 0
  protected postCombatNextSwing  = 0
  protected postCombatLastCrush  = 0
  protected postCombatRoundOpen  = false

  get inCombat(): boolean { return this.cfg.ROGUE_MODE_ENABLED ? this.rogueInCombat : this.rhythm.inCombat }

  /** Nothing is animating or fighting: a repaint would look identical, so the loop can run slowly. */
  protected isIdleFrame(t: number): boolean {
    return !(this.cfg.TANKING_MODE && (this.incoming.view(t, this.tankTarget) || this.incoming.activeDebuffs(t).length > 0)) &&
      !this.cfg.ROGUE_MODE_ENABLED && !this.rhythm.inCombat && t > this.postCombatGlideUntil &&
      this.banners.length === 0 && !this.gradeScreen && !this.rogueSummaryScreen && !this.copyFlash &&
      this.weaveShards.length === 0 && !this.extraAnimating() &&
      this.hitFlash <= 0 && this.missFlash <= 0 && this.dwNoRollFlash <= 0 && this.clipWarn <= 0 && this.wuProcFlash <= 0 &&
      this.tripleAttackFlash <= 0 && this.quadAttackFlash <= 0
  }

  start(): void {
    const ACTIVE = 1000 / 60
    const IDLE = 1000 / 15
    this.lastFrameTime = now()
    const loop = (ts: number) => {
      requestAnimationFrame(loop)
      if (document.hidden) return
      const target = this.isIdleFrame(ts) ? IDLE : ACTIVE
      const elapsed = ts - this.lastFrameTime
      if (elapsed < target - 0.5) return
      const dt = Math.min(elapsed / 1000, 0.1)
      // Carry the remainder instead of resetting to `ts`: on a 144Hz (or 75Hz) display the old reset
      // skipped every other tick and rendered ~48fps (~37fps) instead of 60.
      this.lastFrameTime = ts - (elapsed % target)
      this.update(dt); this.draw()
    }
    requestAnimationFrame(loop)
  }

  showBanner(text: string, color: string, duration?: number, large = false): void {
    this.banners.push(new Banner(text, color, duration, undefined, large))
  }

  // Delays the banner until any active post-fight summary screen has finished
  // (grade screen / rogue summary), so the rank alert doesn't compete with it.
  showRankBanner(text: string, color: string, duration = 6000, onShow?: () => void): void {
    const remaining = Math.max(this.gradeScreen?.remainingMs ?? 0, this.rogueSummaryScreen?.remainingMs ?? 0)
    const fire = () => { this.showBanner(text, color, duration, true); onShow?.() }
    if (remaining > 0) setTimeout(fire, remaining)
    else fire()
  }

  // Weave miss feedback is per mainhand round, not per swing: the miss chip and whiff sound only
  // fire when every weave swing in the round missed. A miss is held for a short grace period
  // so a later weave hit in the same round can cancel it. See weaveMissFeedback().
  protected weaveRoundId = 0
  protected weaveHitRoundId = -1
  protected weaveMissPendingRoundId = -1
  protected weavePendingWhiff = false
  protected static readonly WEAVE_ROUND_GRACE_MS = 400
  // Zeal Full: a round's swings share one server tick and arrive within ~1-2ms of each other (Weave Trace),
  // so a weave miss only needs a short wait for a sibling swing that might still land.
  protected static readonly WEAVE_TAGGED_GRACE_MS = 40

  // Zeal Full tags each swing with a round number (see ZealReader.swingRound). Then no timer is
  // used at all: a weave miss is held until the round ends — the next mainhand swing or the end
  // of combat — and only fires if no weave swing in that round landed.
  protected weaveTagged = false
  protected weaveHeld: { id: number; whiff: boolean } | null = null

  protected weaveMissFeedback(whiff: boolean): void {
    const id = this.weaveRoundId
    trace('weave-miss-feedback', { whiff, round: id, tagged: this.weaveTagged, hitAlreadyThisRound: this.weaveHitRoundId === id }, true)
    if (this.weaveHitRoundId === id) return          // a weave swing already landed this round
    if (this.weaveTagged) {
      this.weaveHeld = { id, whiff: whiff || (this.weaveHeld?.id === id && this.weaveHeld.whiff) }
      // Don't wait for the next mainhand round (up to a full swing interval) to report a missed
      // weave: a round's swings share a server tick so any later hit arrives within ms. The
      // round-end flush stays as the fallback.
      setTimeout(() => { if (this.weaveHeld?.id === id) this.flushWeaveHeld() }, OverlayCore.WEAVE_TAGGED_GRACE_MS)
      return
    }
    if (whiff) this.weavePendingWhiff = true
    if (this.weaveMissPendingRoundId === id) return  // already waiting on this round
    this.weaveMissPendingRoundId = id
    setTimeout(() => {
      const wantWhiff = this.weavePendingWhiff
      if (this.weaveMissPendingRoundId === id) { this.weavePendingWhiff = false; this.weaveMissPendingRoundId = -1 }
      if (this.weaveHitRoundId === id) return        // a hit landed during the grace period
      this.missFlash = 1
      trace('weave-miss-fired', { path: 'grace-timer', round: id, wantWhiff, fistSoundOnMiss: this.cfg.FIST_SOUND_ON_MISS }, true)
      if (wantWhiff && this.cfg.FIST_SOUND_ON_MISS) this.audio.play(this.weaveMissSound())
    }, OverlayCore.WEAVE_ROUND_GRACE_MS)
  }

  // Zeal Full tags swings with the server tick (data.tick, Zeal's `t`) and hand. A round's swings
  // share a tick, so the audio plays once per sound, hand and tick instead of once per swing.
  // Scoring, damage and visuals still count every swing. Untagged events (Log/Hybrid) always play.
  protected recentCueKeys: string[] = []
  // Weave-swing time before the swing currently being handled. lastFistAttackTs is overwritten
  // at the top of the FIST_ATTACK handler, but dynamic weaving starts the green box at
  // (previous weave swing + offhand delay) — measuring it after the overwrite pushes its start
  // past the window end for a late swing, and the explosion silently does nothing.
  protected prevFistAttackTs = 0

  protected playCueOncePerTick(name: string, ev: GameEvent, force = false): void {
    const tick = ev.data?.tick
    if (typeof tick === 'number') {
      const key = name + ':' + String(ev.data?.hand ?? '') + ':' + tick
      if (this.recentCueKeys.includes(key)) return
      this.recentCueKeys.push(key)
      if (this.recentCueKeys.length > 16) this.recentCueKeys.shift()
    }
    if (force) this.audio.playForce(name)
    else this.audio.play(name)
  }

  /** Round over (Zeal Full): fire the held weave-miss feedback if the whole round missed. */
  protected flushWeaveHeld(): void {
    const h = this.weaveHeld
    if (!h) return
    this.weaveHeld = null
    if (this.weaveHitRoundId === h.id) return
    this.missFlash = 1
    trace('weave-miss-fired', { path: 'round-flush', round: h.id, wantWhiff: h.whiff, fistSoundOnMiss: this.cfg.FIST_SOUND_ON_MISS }, true)
    if (h.whiff && this.cfg.FIST_SOUND_ON_MISS) this.audio.play(this.weaveMissSound())
  }

  /** Sound for a weave miss per WEAVE_AUDIO_MODE: 'allHit' plays the hit sound so the beat stays even. */
  protected weaveMissSound(): string {
    return this.cfg.WEAVE_AUDIO_MODE === 'allHit' ? 'punch' : 'whiff'
  }

  // ── IPC entry ───────────────────────────────────────────────
  handleGameEvent(ev: GameEvent): void {
    this.audio.setTrigger(ev)   // lets the audio debug log say which event caused each cue
    // evTs is on the MAIN process clock; clockOffsetMs = evTs - this renderer's performance.now() at receipt
    // (≈ the offset between the two clocks plus a ms or two of IPC latency).
    if (traceRecording()) trace('event-recv', { type: ev.type, evTs: ev.ts, clockOffsetMs: Math.round(ev.ts - performance.now()), data: ev.data }, true)
    try { this.handleGameEventInner(ev) } finally { this.audio.setTrigger(null) }
  }

  protected handleGameEventInner(ev: GameEvent): void {
    this.lastLogActivityTs = now()
    const ts = ev.ts
    if (this.cfg.TANKING_MODE) this.handleIncoming(ev)
    switch (ev.type) {
      case EvType.COMBAT_START:
        if (this.cfg.ROGUE_MODE_ENABLED) {
          if (!this.rogueInCombat) {
            this.rogueInCombat = true
            this.rogueFightStartTs = now()
            this.rogueDamageTotal = 0
            this.rogueBackstabDamageTotal = 0
            this.rogueBackstabHits = 0
            this.rogueBackstabMisses = 0
            this.rogueDamageLog = []
            this.backstab.onCombatStart()
            this.audio.play('combat_start')
            this.rogueSummaryScreen = null
            this.combatStartTs = now()
          }
          this.lastCombatActivity = ts
          break
        }
        if (!this.rhythm.inCombat) {
          this.postCombatGlideUntil = 0
          this.fistOnlyMode = false
          this.combatFistCount = 0
          this.combatCrushCount = 0
          this.rhythm.onCombatStart(now())
          this.audio.play('combat_start')
          this.gradeScreen = null
          this.clearRapidAttackMute()
          this.combatStartTs = now()
          this.swingTimerEverValid = false
          this.dpsDisplayTotal = 0; this.dpsDisplayFist = 0; this.dpsLastUpdate = 0
          const t0 = now()
          this.avatarFightMs = 0;      this.avatarFightStart      = this.avatarActive          ? t0 : null
          this.savageryFightMs = 0;    this.savageryFightStart    = this.savageryActive         ? t0 : null
          this.innerflameFlightMs = 0; this.innerflameFlightStart = this.innerflameUntil > t0  ? t0 : null
          this.hasteFightWeightedMs = 0; this.hasteSegStart = t0; this.hasteSegValue = this.cfg.HASTE_PCT
          // Re-seed disciplinesUsed for any disc already active when combat starts
          // (resetScore cleared the set; BUFF_CHANGED fired before first swing)
          if (this.innerflameUntil > t0) this.rhythm.disciplinesUsed.add('innerflame')
          if (this.whirlwindUntil  > t0) this.rhythm.disciplinesUsed.add('whirlwind')
          if (this.stonestanceUntil > t0) this.rhythm.disciplinesUsed.add('stonestance')
          if (this.evasiveUntil    > t0) this.rhythm.disciplinesUsed.add('evasive')
          if (this.defensiveUntil  > t0) this.rhythm.disciplinesUsed.add('defensive')
        }
        this.lastCombatActivity = ts
        break
      case EvType.MOB_DIED: {
        this.flushWeaveHeld()
        // The target is gone — a pending weave can't swing at it, so it's not a failed dual-wield roll.
        this.dwPendingTs = 0
        this.audio.resetDebounce(DEBUFF_ALERT_SOUND_NAMES)
        if (this.cfg.ROGUE_MODE_ENABLED) {
          if (this.rogueInCombat) {
            this.finishRogueFight((ev.data?.mobName as string) ?? '')
          }
          break
        }
        if (this.rhythm.inCombat) {
          this.postCombatGlideUntil = now() + 3000
          this.postCombatNextSwing  = this.rhythm.nextSwingTime
          this.postCombatLastCrush  = this.rhythm.lastCrushTime
          this.postCombatRoundOpen  = this.rhythm.roundOpen
          const result = this.rhythm.onCombatEnd(ts)
          result.mobName = (ev.data?.mobName as string) ?? ''
          this.audio.play('combat_end')
          this.lastGradeResult = result
          this.pushHistory(result)
          this.sendLeaderboardRecord(result)
          this.showFightResult(result)
        }
        this.clearRapidAttackMute()
        break
      }
      case EvType.COMBAT_END:
        this.flushWeaveHeld()
        // The target is gone — a pending weave can't swing at it, so it's not a failed dual-wield roll.
        this.dwPendingTs = 0
        this.audio.resetDebounce(DEBUFF_ALERT_SOUND_NAMES)
        if (/\bYou have been slain\b/i.test((ev.data?.line as string) ?? '')) this.clearDisciplineBuffs()
        if (this.cfg.ROGUE_MODE_ENABLED) {
          if (this.rogueInCombat) {
            this.rogueInCombat = false
            this.backstab.onCombatEnd()
          }
          break
        }
        if (this.rhythm.inCombat) {
          this.postCombatGlideUntil = now() + 3000
          this.postCombatNextSwing  = this.rhythm.nextSwingTime
          this.postCombatLastCrush  = this.rhythm.lastCrushTime
          this.postCombatRoundOpen  = this.rhythm.roundOpen
          this.rhythm.onCombatEnd(ts)
        }
        this.clearRapidAttackMute()
        break
      case EvType.MAINHAND_CRUSH: {
        const crushTs = now()
        this.lastMainhandSwingTs = crushTs
        if (!this.cfg.INFERRED_DW_CHECKS && this.lastWeaveKeyTs > 0 && this.dwPendingTs === 0
            && crushTs - this.lastWeaveKeyTs >= 0 && crushTs - this.lastWeaveKeyTs <= OverlayCore.DW_KEY_LEAD_MS) {
          this.armDwNoRoll(this.lastWeaveKeyTs)   // key press beat its mainhand swing event
        }
        const damage = (ev.data?.damage as number) ?? 0
        const hit    = (ev.data?.hit    as boolean) ?? false
        if (ev.data?.target) this.currentTarget = ev.data.target as string
        this.combatCrushCount++
        if (hit) this.checkTripleAttack(crushTs)
        if (this.fistOnlyMode) {
          // Weapon detected mid-fight — exit swing-timer mode
          this.fistOnlyMode = false
          this.pushStyled('weaponMode', 3000)
        }
        // Resume if combat ended spuriously mid-fight (preserves damage stats)
        if (!this.rhythm.inCombat) {
          this.postCombatGlideUntil = 0
          this.rhythm.resumeCombat(crushTs)
        }
        // A mainhand hit means the player is back in range — close any open OOR period
        this.rhythm.onReturnInRange(crushTs)
        const zealRound = ev.data?.round as number | undefined
        if (typeof ev.data?.tick === 'number') this.trackZealSwingTick(ev.data.tick)
        if (typeof zealRound === 'number') {
          // Zeal Full: the round id comes from the hand tags. A new one closes the previous round.
          this.weaveTagged = true
          if (zealRound !== this.weaveRoundId) this.flushWeaveHeld()
          this.weaveRoundId = zealRound
        } else if (!this.rhythm.roundOpen) {
          this.weaveRoundId++   // a new mainhand round starts a new weave round
        }
        this.rhythm.onMainhandCrush(crushTs, damage, hit, this.weaveBandolierActive)
        this.lastCombatActivity = crushTs
        this.consecutiveCrushesWithoutFist++
        if (!this.tankOnly && this.consecutiveCrushesWithoutFist >= OverlayCore.RAPID_CRUSH_THRESHOLD) {
          this.audioMutedRapidAttack = true
          this.rapidAttackMuteUntil = crushTs + OverlayCore.RAPID_MUTE_MS
          this.audio.setTemporaryMute(true)
        }
        if (!this.tankOnly) this.playCueOncePerTick('crush', ev, true)
        this.oorLastSoundTs = 0
        break
      }
      case EvType.FIST_ATTACK: {
        const fistNow = now()
        const damage  = (ev.data?.damage as number)  ?? 0
        const hit     = (ev.data?.hit    as boolean) ?? false
        const fistRound = ev.data?.round as number | undefined
        this.weaveTagged = typeof fistRound === 'number'
        if (typeof fistRound === 'number') this.weaveRoundId = fistRound
        if (hit) this.weaveHitRoundId = this.weaveRoundId
        this.lastCombatActivity = ts
        this.prevFistAttackTs = this.lastFistAttackTs   // the weave box is measured as it was BEFORE this swing
        this.lastFistAttackTs = fistNow

        // ── Fist-only / swing-timer detection ──────────────────
        if (this.combatCrushCount === 0) this.combatFistCount++
        if (!this.fistOnlyMode && this.combatCrushCount === 0
            && this.combatFistCount >= OverlayCore.FIST_ONLY_THRESHOLD) {
          this.fistOnlyMode = true
          this.pushStyled('swingTimer', 4000)
          window.debugAPI.logEvent({
            kind: 'anomaly', level: 'warn', category: 'swing-timer-mode',
            message: `Swing Timer Mode entered — ${this.combatFistCount} fist attacks with 0 mainhand crushes seen; ` +
              `no mainhand weapon detected, weave credit is suspended and fist swings are being treated as the primary attack`,
          })
        }

        if (this.fistOnlyMode) {
          // No mainhand weapon detected — treat fist as the primary attack.
          // Route through onMainhandCrush so the swing timer calibrates from fist timing.
          // Audio and weave visuals are suppressed; the highway acts as a punch-round timer.
          this.rhythm.onReturnInRange(fistNow)
          this.rhythm.onMainhandCrush(fistNow, damage, hit, false)
          break
        }

        // ── Normal weave mode ───────────────────────────────────
        const adjTs  = fistNow - this.cfg.LATENCY_COMPENSATION * 1000
        const clipsBefore = this.rhythm.clipEvents
        const isClip = this.rhythm.onFistAttack(adjTs, damage, hit, fistNow)
        if (traceRecording()) trace('fist-eval', { adjTs: Math.round(adjTs * 100) / 100, fistNow: Math.round(fistNow * 100) / 100, isClip, inWindow: this.rhythm.isInWeaveWindow(adjTs), hit, damage, round: fistRound, positiveAudio: this.cfg.POSITIVE_AUDIO_IN_WINDOW, fistSoundOnMiss: this.cfg.FIST_SOUND_ON_MISS, tagged: this.weaveTagged, hitAlreadyThisRound: this.weaveHitRoundId === this.weaveRoundId }, true)
        this.dwPendingTs = 0  // offhand swing confirmed — cancel any pending DW no-roll timer
        this.consecutiveCrushesWithoutFist = 0
        if (this.audioMutedRapidAttack) this.clearRapidAttackMute()
        if (this.tankOnly) break   // damage is counted; there is no weave to give feedback on
        const [hzx, hzy] = this.hzCenter()
        if (isClip) {
          this.clipFeedback(this.rhythm.clipEvents > clipsBefore)
        } else if (this.cfg.POSITIVE_AUDIO_IN_WINDOW && this.rhythm.isInWeaveWindow(adjTs)) {
          // Good timing → punch sound regardless of mob hit/miss.
          // Mob hit: full visual (hitFlash + particles).
          // Mob miss: show miss text but still play punch (not whiff) — timing was correct.
          this.playCueOncePerTick('punch', ev)
          if (hit && damage > 0) {
            this.lastFistHitTs = fistNow
            this.hitFlash = 1
            this.spawnParticles(hzx, hzy)
            // Weave landed while the window was on target — break the green box apart.
            if (this.cfg.WEAVE_EXPLODE_ENABLED) this.spawnWeaveExplosion()
          } else {
            this.weaveMissFeedback(false)
          }
        } else if (this.cfg.POSITIVE_AUDIO_IN_WINDOW) {
          // Bad timing → whiff regardless of mob hit/miss
          // Log-confirmed: hit status is known, play immediately (no defer needed)
          this.weaveMissFeedback(true)
        } else if (hit) {
          this.lastFistHitTs = fistNow
          this.playCueOncePerTick('punch', ev)
          this.hitFlash = 1
          this.spawnParticles(hzx, hzy)
          // Weave landed while the window was on target — break the green box apart.
          if (this.cfg.WEAVE_EXPLODE_ENABLED && this.rhythm.isInWeaveWindow(adjTs)) this.spawnWeaveExplosion()
        } else {
          this.weaveMissFeedback(true)
        }
        break
      }
      case EvType.MISC_DAMAGE: {
        const damage = (ev.data?.damage as number) ?? 0
        if (this.cfg.ROGUE_MODE_ENABLED) {
          this.rogueDamageTotal += damage
          if (damage > 0) this.rogueDamageLog.push([now() - this.rogueFightStartTs, damage])
        } else {
          this.rhythm.onMiscDamage(damage)
        }
        this.lastCombatActivity = ts
        break
      }
      case EvType.LOG_DAMAGE: {
        const lgNow  = now()
        const damage = (ev.data?.damage as number) ?? 0
        const source = (ev.data?.source as 'mainhand' | 'fist' | 'misc' | 'backstab') ?? 'misc'
        if (this.cfg.ROGUE_MODE_ENABLED) {
          if (!this.rogueInCombat) {
            this.rogueInCombat = true
            this.rogueFightStartTs = lgNow
            this.rogueDamageTotal = 0
            this.rogueBackstabDamageTotal = 0
            this.rogueBackstabHits = 0
            this.rogueBackstabMisses = 0
            this.rogueDamageLog = []
            this.backstab.onCombatStart()
          }
          this.lastCombatActivity = lgNow
          this.rogueDamageTotal += damage
          if (source === 'backstab') {
            this.rogueBackstabDamageTotal += damage
            // This is the hybrid-mode path's authoritative backstab-landed signal (see
            // log-reader's damageOnly comment) — BACKSTAB_ATTACK(hit:true) never fires
            // here, so the hit count and cooldown reset must happen off this event too.
            this.rogueBackstabHits++
            // Capture readiness before onBackstabAttack() unconditionally flips the
            // state to 'cooldown' — the explosion only fires for a backstab that
            // landed while actually ready, not a clipped/early attempt.
            const wasBackstabReady = this.backstab.state === 'ready'
            this.backstab.onBackstabAttack(lgNow)
            if (damage > 0) {
              if (this.cfg.ROGUE_MAX_HIT_TRACKING_ENABLED) {
                const weaponKey = this.lastKnownMainhand || 'Unknown'
                const prevMax = this.rogueBackstabMaxByWeapon.get(weaponKey) ?? 0
                if (damage >= prevMax) {
                  this.rogueBackstabMaxByWeapon.set(weaponKey, damage)
                  this.pushStyled('maxHit', 2500, {}, damage.toLocaleString())
                }
              }
            }
            if (this.lastBackstabHitTs > 0 && lgNow - this.lastBackstabHitTs < 200) {
              this.wuProcFlash = 1
              this.wuProcLabel = 'Double Backstab'
              this.wuProcSub   = damage.toLocaleString()
            }
            this.lastBackstabHitTs = lgNow
            this.hitFlash = 1
            const [hzx, hzy] = this.hzCenter()
            this.spawnParticles(hzx, hzy)
            this.audio.play('punch')
            if (this.cfg.WEAVE_EXPLODE_ENABLED && wasBackstabReady) this.spawnBackstabExplosion()
          }
          if (damage > 0) this.rogueDamageLog.push([lgNow - this.rogueFightStartTs, damage])
          break
        }
        this.rhythm.onReturnInRange(lgNow)
        // Ensure combat is tracked even if ZealReader's COMBAT_START arrives late
        if (!this.rhythm.inCombat) this.rhythm.onCombatStart(lgNow)
        this.lastCombatActivity = lgNow
        // In hybrid/damageOnly tracking mode, mainhand crush hits arrive here as
        // LOG_DAMAGE(source:'mainhand') instead of a separate MAINHAND_CRUSH event —
        // Triple/Quadruple Attack detection needs this hook too, or it never fires
        // for anyone using hybrid tracking.
        if (source === 'mainhand') this.checkTripleAttack(lgNow)
        this.rhythm.onLogDamage(damage, source === 'backstab' ? 'misc' : source)
        break
      }
      case EvType.BACKSTAB_ATTACK: {
        const damage = (ev.data?.damage as number) ?? 0
        const hit    = (ev.data?.hit as boolean) ?? false
        if (!this.cfg.ROGUE_MODE_ENABLED) {
          // Not in Rogue Mode's dedicated backstab UI, but the damage still
          // needs to count toward normal DPS — mirrors how hybrid mode's
          // LOG_DAMAGE(source: 'backstab') is handled just above.
          if (hit && damage > 0) {
            const bsLogNow = now()
            this.rhythm.onReturnInRange(bsLogNow)
            if (!this.rhythm.inCombat) this.rhythm.onCombatStart(bsLogNow)
            this.lastCombatActivity = bsLogNow
            this.rhythm.onLogDamage(damage, 'misc')
          }
          break
        }
        if (ev.data?.target) this.currentTarget = ev.data.target as string
        const bsNow = now()
        if (!this.rogueInCombat) {
          this.rogueInCombat = true
          this.rogueFightStartTs = bsNow
          this.rogueDamageTotal = 0
          this.rogueBackstabDamageTotal = 0
          this.rogueBackstabHits = 0
          this.rogueBackstabMisses = 0
          this.rogueDamageLog = []
          this.backstab.onCombatStart()
        }
        // Capture readiness before onBackstabAttack() unconditionally flips the
        // state to 'cooldown' — the explosion only fires for a backstab that
        // landed while actually ready, not a clipped/early attempt.
        const wasBackstabReady = this.backstab.state === 'ready'
        this.backstab.onBackstabAttack(bsNow)
        this.lastCombatActivity = bsNow
        if (hit) {
          this.rogueBackstabHits++
          if (damage > 0) {
            this.rogueDamageTotal += damage
            this.rogueBackstabDamageTotal += damage
            this.rogueDamageLog.push([bsNow - this.rogueFightStartTs, damage])

            // Max-hit tracking: was this the hardest backstab landed this
            // session with the currently-equipped weapon? User-togglable in Settings.
            if (this.cfg.ROGUE_MAX_HIT_TRACKING_ENABLED) {
              const weaponKey = this.lastKnownMainhand || 'Unknown'
              const prevMax = this.rogueBackstabMaxByWeapon.get(weaponKey) ?? 0
              if (damage >= prevMax) {
                this.rogueBackstabMaxByWeapon.set(weaponKey, damage)
                this.pushStyled('maxHit', 2500, {}, damage.toLocaleString())
              }
            }
          }
          // Double backstab: two landed hits close enough together that they can
          // only be the same instantaneous proc, not two separate cooldown cycles.
          // Reuses the Technique of Master Wu proc indicator by the target icon
          // (visual only — no audio cue for this one).
          if (this.lastBackstabHitTs > 0 && bsNow - this.lastBackstabHitTs < 200) {
            this.wuProcFlash = 1
            this.wuProcLabel = 'Double Backstab'
            this.wuProcSub   = damage.toLocaleString()
          }
          this.lastBackstabHitTs = bsNow
          this.hitFlash = 1
          const [hzx, hzy] = this.hzCenter()
          this.spawnParticles(hzx, hzy)
          this.audio.play('punch')
          if (this.cfg.WEAVE_EXPLODE_ENABLED && wasBackstabReady) this.spawnBackstabExplosion()
        } else {
          this.rogueBackstabMisses++
          this.missFlash = 1
          if (this.cfg.FIST_SOUND_ON_MISS) this.audio.play('whiff')
        }
        break
      }
      case EvType.CURSOR_BLOCKED:
        this.audio.play('error')
        this.pushStyled('cursor', 3000)
        break
      case EvType.OUT_OF_RANGE: {
        this.rhythm.onOutOfRange(ts)
        this.pushStyled('oor', 3000)
        const t = now()
        if (this.rhythm.inCombat && t - this.oorLastSoundTs > 1500) {
          this.oorLastSoundTs = t
          this.audio.play('out_of_range')
        }
        break
      }
      case EvType.WEAPON_DETECTED: {
        const name     = (ev.data?.name     as string)  ?? ''
        const delay    = (ev.data?.delay    as number)  ?? 20
        const announce = (ev.data?.announce as boolean) ?? true
        this.lastKnownMainhand = name
        this.cfg.BASE_WEAPON_DELAY = delay
        // Always recompute — this.cfg is a separate instance from the main process's,
        // synced only through these events, so skipping this on a quiet (non-announce)
        // re-swap would freeze PUNCH_INTERVAL/GOOD_WINDOW on a stale weapon once both
        // loadouts in a weave rotation have been announced (see applyMemWeapon in
        // zeal-reader.ts). Only the banner + calibration reset are announce-gated.
        const newInterval = this.rhythm.predictedInterval
        const fistDelay   = this.rhythm.effectiveOffhandDelay
        this.cfg.GOOD_WINDOW    = Math.max(0.2, newInterval - fistDelay) / 2
        this.cfg.PUNCH_INTERVAL = newInterval
        if (announce) {
          this.rhythm.resetCalibration()
          this.pushStyled('weapon', 4000, { name, delay })
        }
        break
      }
      case EvType.OFFHAND_WEAPON_DETECTED: {
        const name     = (ev.data?.name     as string)  ?? ''
        const delay    = (ev.data?.delay    as number)  ?? this.cfg.OFFHAND_WEAPON_DELAY
        const announce = (ev.data?.announce as boolean) ?? true
        this.applyDynamicWeaveWindow(delay, name)
        if (announce) this.pushStyled('offhand', 4000, { name, delay })
        break
      }
      case EvType.WARNING_BANNER: {
        const message = (ev.data?.message as string) ?? ''
        const color = (ev.data?.level as string) === 'info' ? '#5aa8eb' : '#eb5a5a'
        this.pushStyled('message', 6000, { text: message, color })
        break
      }
      case EvType.HASTE_DETECTED: {
        const hastePct = (ev.data?.haste_pct as number) ?? 0
        this.trackHasteChange(hastePct)
        this.cfg.HASTE_PCT = hastePct
        if (this.cfg.ROGUE_MODE_ENABLED) {
          this.backstab.onHasteChanged(hastePct)
          break
        }
        const interval = (ev.data?.interval  as number) ?? this.rhythm.predictedInterval
        this.cfg.PUNCH_INTERVAL = interval
        const fistDelay   = this.rhythm.effectiveOffhandDelay
        this.cfg.GOOD_WINDOW = Math.max(0.2, interval - fistDelay) / 2
        this.rhythm.resetCalibration()
        this.hasteCalibrated = false
        this.audio.play('combat_start')
        this.pushStyled('haste', 4000, { interval, hastePct })
        break
      }
      case EvType.WEAVE_SIGNAL: {
        const offhandDelay = (ev.data?.offhandDelay as number) ?? this.cfg.OFFHAND_WEAPON_DELAY
        this.applyDynamicWeaveWindow(offhandDelay)
        const fistNow = now()
        const adjTs   = fistNow - this.cfg.LATENCY_COMPENSATION * 1000
        const clipsBefore = this.rhythm.clipEvents
        const isClip  = this.rhythm.onFistAttack(adjTs, 0, false, fistNow)
        this.lastCombatActivity = ts
        this.consecutiveCrushesWithoutFist = 0
        this.lastFistAttackTs = fistNow
        if (this.audioMutedRapidAttack) this.clearRapidAttackMute()
        if (isClip) {
          this.clipFeedback(this.rhythm.clipEvents > clipsBefore)
        } else if (!this.tankOnly) {
          this.missFlash = 1
          if (this.cfg.FIST_SOUND_ON_MISS) {
            setTimeout(() => {
              if (now() - this.lastFistHitTs > 300) this.audio.play('whiff')
            }, 150)
          }
        }
        break
      }
      case EvType.DISC_TIMER: {
        const rem = (ev.data?.remainingSec as number) ?? 0
        this.discReadyAt = rem > 0 ? now() + rem * 1000 : 0
        break
      }
      case EvType.MEND_USED: {
        this.mendReadyAt = now() + MEND_REUSE_SEC * 1000
        break
      }
      case EvType.BUFF_CHANGED: {
        const buff   = ev.data?.buff   as string
        const active = ev.data?.active as boolean
        if (buff === 'avatar') {
          this.avatarActive = active
          if (this.rhythm.inCombat) {
            // Only (re)start the timer if it wasn't already running — a duplicate
            // "active" event (buff refreshed/recast before it faded) must not reset
            // the start time, or all time accumulated since the original cast is lost.
            if (active) { if (this.avatarFightStart === null) this.avatarFightStart = now() }
            else if (this.avatarFightStart !== null) { this.avatarFightMs += now() - this.avatarFightStart; this.avatarFightStart = null }
          }
          if (active) { this.pushStyled('avatar', 4000); this.audio.playFileSound('avatar') }
        }
        if (buff === 'savagery') {
          this.savageryActive = active
          const variant = (ev.data?.variant as 'savagery' | 'ferocity') ?? this.savageryVariant
          this.savageryVariant = variant
          if (this.rhythm.inCombat) {
            if (active) { if (this.savageryFightStart === null) this.savageryFightStart = now() }
            else if (this.savageryFightStart !== null) { this.savageryFightMs += now() - this.savageryFightStart; this.savageryFightStart = null }
          }
          if (active) {
            const label = variant === 'ferocity' ? 'Ferocity ON' : 'Savagery ON'
            this.pushStyled('savagery', 4000, { text: label }); this.audio.playFileSound('savagery')
          }
        }
        if (buff === 'innerflame') {
          const t = now()
          this.innerflameUntil = active ? t + 12000 : 0
          if (active) { this.discReadyAt = t + computeDiscReuseSeconds('innerflame', this.cfg.CHARACTER_LEVEL) * 1000 }
          if (this.rhythm.inCombat) {
            if (active) {
              if (this.innerflameFlightStart === null) this.innerflameFlightStart = t
              this.rhythm.disciplinesUsed.add('innerflame')
            }
            else if (this.innerflameFlightStart !== null) { this.innerflameFlightMs += t - this.innerflameFlightStart; this.innerflameFlightStart = null }
          }
        }
        if (buff === 'whirlwind') {
          const t = now()
          this.whirlwindUntil = active ? t + 12000 : 0
          if (active) {
            this.discReadyAt = t + computeDiscReuseSeconds('whirlwind', this.cfg.CHARACTER_LEVEL) * 1000
            this.pushDiscBanner('whirlwind')
            if (this.rhythm.inCombat) this.rhythm.disciplinesUsed.add('whirlwind')
          }
        }
        if (buff === 'stonestance') {
          const t = now()
          this.stonestanceUntil = active ? t + 12000 : 0
          if (active) {
            this.discReadyAt = t + computeDiscReuseSeconds('stonestance', this.cfg.CHARACTER_LEVEL) * 1000
            this.pushDiscBanner('stonestance')
            if (this.rhythm.inCombat) this.rhythm.disciplinesUsed.add('stonestance')
          }
        }
        if (buff === 'evasive' || buff === 'defensive') {
          const t = now()
          const until = active ? t + WARRIOR_STANCE_MS : 0
          if (buff === 'evasive') this.evasiveUntil = until
          else this.defensiveUntil = until
          if (active) {
            this.discReadyAt = t + computeDiscReuseSeconds(buff, this.cfg.CHARACTER_LEVEL) * 1000
            this.pushDiscBanner(buff)
            if (this.rhythm.inCombat) this.rhythm.disciplinesUsed.add(buff)
          }
        }
        break
      }
      case EvType.BANDOLIER_CHANGED: {
        const isWeaveSet    = (ev.data?.isWeaveSet as boolean) ?? false
        const isBackstabSet = (ev.data?.isBackstabSet as boolean) ?? false
        this.weaveBandolierActive = isWeaveSet
        if (this.cfg.ROGUE_MODE_ENABLED) {
          this.backstab.onBandolierChanged(isBackstabSet)
          break
        }
        // Inferred DW mode: arm the no-roll timer when the weave bandolier loads and
        // the swap falls inside the current weave window.
        if (isWeaveSet && this.cfg.INFERRED_DW_CHECKS
            && this.rhythm.inCombat && this.rhythm.isInWeaveWindow(ts)) {
          this.armDwNoRoll(ts)
          this.rhythm.noteInferredWeaveAttempt()
        }
        break
      }
      case EvType.EVADE_USED: {
        const kind    = (ev.data?.kind as 'hide' | 'evade') ?? 'hide'
        const success = (ev.data?.success as boolean) ?? false
        const wasReady = this.evade.state === 'ready'
        const cooldownMs = Math.max(1000, (7 - this.cfg.ROGUE_HASTENED_STEALTH_RANK) * 1000)
        this.evade.onAbilityUsed(ts, cooldownMs)
        if (this.cfg.ROGUE_MODE_ENABLED && this.cfg.ROGUE_EVADE_TRACKING_ENABLED) {
          const label = kind === 'hide'
            ? (success ? 'Hidden' : 'Hide Failed')
            : (success ? 'Evaded' : 'Evade Failed')
          this.pushStyled('evade', 2000, { text: label, success })
          if (this.cfg.WEAVE_EXPLODE_ENABLED && wasReady) this.spawnEvadeExplosion()
        }
        break
      }
      case EvType.STATS_UPDATE: {
        const atk = ev.data?.atkRating as number | undefined
        if (atk != null) this.lastKnownAtkRating = atk
        break
      }
      case EvType.CRIT_HIT: {
        const damage = (ev.data?.damage as number) ?? 0
        const target = (ev.data?.target as string) || this.currentTarget
        const big = damage > this.cfg.CRIT_DAMAGE_THRESHOLD
        // A crit notification line immediately follows the backstab damage
        // line in the log, so a crit arriving right after a landed backstab
        // is that backstab critting — distinguish it from a standard-swing crit.
        const isBackstabCrit = this.cfg.ROGUE_MODE_ENABLED &&
          this.lastBackstabHitTs > 0 && now() - this.lastBackstabHitTs < 400
        if (big) {
          this.audio.playFileSound('epic', true)
          this.pushStyled('monsterCrit', 3000, {}, damage.toLocaleString(), true)
          this.recordHit(this.topCrits, damage, target)
        } else if (this.cfg.SHOW_ALL_CRITS) {
          this.audio.playFileSound('hit_tick', true)
          this.pushStyled('crit', 2000, { backstabCrit: isBackstabCrit }, damage.toLocaleString(), true)
        }
        break
      }
      case EvType.WU_PROC: {
        const roundTotalDamage = (ev.data?.roundTotalDamage as number) ?? 0
        const extraHits = (ev.data?.extraHits as { skill: string; damage: number }[]) ?? []
        this.wuProcFlash = 1
        this.wuProcLabel = `Wu +${extraHits.length}`
        this.wuProcSub   = roundTotalDamage.toLocaleString()
        // Notification always shows (even an all-miss round), but the sound
        // cue only fires once the round clears the configured damage floor.
        if (roundTotalDamage >= this.cfg.WU_DAMAGE_THRESHOLD && Math.random() * 100 < this.cfg.WU_PROC_CHANCE) {
          this.audio.playRandomKungfu()
        }
        break
      }
      case EvType.MOB_ENRAGED: {
        if (this.cfg.ENRAGE_ALERT_MODE === 'off') break
        const mobName = (ev.data?.mobName as string) ?? ''
        const key = mobName.toLowerCase()
        const isCurrentTarget = key === this.currentTarget.toLowerCase()
        // Hybrid mode runs two log readers over the same file, which can emit
        // this event twice for the same line — suppress an immediate repeat
        // for the same mob so the warning doesn't double-fire.
        const duplicate = key === this.lastEnrageAlertMob && now() - this.lastEnrageAlertTs < 1000
        if (isCurrentTarget && !duplicate) {
          this.lastEnrageAlertMob = key
          this.lastEnrageAlertTs  = now()
          this.banners.push(new Banner('⚠ ENRAGED', '#ff4444', 4000))
          if (this.cfg.ENRAGE_ALERT_MODE === 'voice') this.audio.playFileSoundDebounced('enraged', this.cfg.DEBUFF_AUDIO_DEBOUNCE_MS, true)
          else if (this.cfg.ENRAGE_ALERT_MODE === 'beep') this.audio.playForceDebounced('enrage', this.cfg.DEBUFF_AUDIO_DEBOUNCE_MS)
        }
        break
      }
      case EvType.TANK_DIED: {
        if (!this.cfg.TANK_DEATH_MONITOR) break
        // Hybrid mode can emit the same line twice — suppress an immediate repeat.
        if (now() - this.lastTankDeathTs < 1000) break
        this.lastTankDeathTs = now()
        const tankName = (ev.data?.tankName as string) ?? 'Tank'
        this.banners.push(new Banner(`⚠ TANK DOWN: ${tankName}`, '#ff3030', 6000, undefined, true))
        this.audio.playForce('tank_down')
        break
      }
      case EvType.MOB_ROOTED: {
        if (this.cfg.ROOT_ALERT_MODE === 'off') break
        const mobName = (ev.data?.mobName as string) ?? ''
        const key = mobName.toLowerCase()
        const isCurrentTarget = key === this.currentTarget.toLowerCase()
        // Hybrid mode runs two log readers over the same file, which can emit
        // this event twice for the same line — suppress an immediate repeat
        // for the same mob so the banner doesn't double-fire.
        const duplicate = key === this.lastRootAlertMob && now() - this.lastRootAlertTs < 1000
        if (isCurrentTarget && !duplicate) {
          this.lastRootAlertMob = key
          this.lastRootAlertTs  = now()
          this.banners.push(new Banner('🌿 ROOTED', '#8bc34a', 4000))
          this.audio.playFileSoundDebounced('rooted', this.cfg.DEBUFF_AUDIO_DEBOUNCE_MS, true)
        }
        break
      }
      case EvType.MOB_TASHED: {
        if (this.cfg.TASH_ALERT_MODE === 'off') break
        const mobName = (ev.data?.mobName as string) ?? ''
        const key = mobName.toLowerCase()
        const isCurrentTarget = key === this.currentTarget.toLowerCase()
        // Hybrid mode runs two log readers over the same file, which can emit
        // this event twice for the same line — suppress an immediate repeat
        // for the same mob so the banner doesn't double-fire.
        const duplicate = key === this.lastTashAlertMob && now() - this.lastTashAlertTs < 1000
        if (isCurrentTarget && !duplicate) {
          this.lastTashAlertMob = key
          this.lastTashAlertTs  = now()
          this.banners.push(new Banner('🔮 TASHED', '#b388ff', 4000))
          this.audio.playFileSoundDebounced('tashed', this.cfg.DEBUFF_AUDIO_DEBOUNCE_MS, true)
        }
        break
      }
      case EvType.MOB_SLOWED: {
        if (this.cfg.SLOW_ALERT_MODE === 'off') break
        const mobName = (ev.data?.mobName as string) ?? ''
        const key = mobName.toLowerCase()
        const isCurrentTarget = key === this.currentTarget.toLowerCase()
        // Hybrid mode runs two log readers over the same file, which can emit
        // this event twice for the same line — suppress an immediate repeat
        // for the same mob so the banner doesn't double-fire.
        const duplicate = key === this.lastSlowAlertMob && now() - this.lastSlowAlertTs < 1000
        if (isCurrentTarget && !duplicate) {
          this.lastSlowAlertMob = key
          this.lastSlowAlertTs  = now()
          this.banners.push(new Banner('🐌 SLOWED', '#42a5f5', 4000))
          this.audio.playFileSoundDebounced('slowed', this.cfg.DEBUFF_AUDIO_DEBOUNCE_MS, true)
        }
        break
      }
      case EvType.MOB_SNARED: {
        if (this.cfg.SNARE_ALERT_MODE === 'off') break
        const mobName = (ev.data?.mobName as string) ?? ''
        const key = mobName.toLowerCase()
        const isCurrentTarget = key === this.currentTarget.toLowerCase()
        // Hybrid mode runs two log readers over the same file, which can emit
        // this event twice for the same line — suppress an immediate repeat
        // for the same mob so the banner doesn't double-fire.
        const duplicate = key === this.lastSnareAlertMob && now() - this.lastSnareAlertTs < 1000
        if (isCurrentTarget && !duplicate) {
          this.lastSnareAlertMob = key
          this.lastSnareAlertTs  = now()
          this.banners.push(new Banner('🕸 SNARED', '#26a69a', 4000))
          this.audio.playFileSoundDebounced('snared', this.cfg.DEBUFF_AUDIO_DEBOUNCE_MS, true)
        }
        break
      }
    }
  }

  handleKey(key: string): void {
    switch (key) {
      case 'Escape': window.electronAPI?.quit(); break
      case ' ': this.gradeScreen?.dismiss(); break
      case 'ArrowUp':   this.rhythm.adjustInterval(+0.25); break
      case 'ArrowDown': this.rhythm.adjustInterval(-0.25); break
      case 'r': case 'R': this.resetTrack(); this.incoming.reset(); this.incoming.clearDebuffs(); break
      case 'v': case 'V': this.copyToClipboard(); break
    }
  }

  /** A weave landed too late (or too early, before the 2H swing came back up) and clipped the 2H swing. Feedback fires once per lost
   *  swing (`fresh`); the engine has already counted it against the grade. */
  protected clipFeedback(fresh: boolean): void {
    if (!fresh || this.tankOnly) return
    this.clipWarn = 1
    this.audio.play('error')
    this.pushStyled('message', 1500, { text: 'WEAVE CLIPPED', color: '#ff4040' })
    trace('weave-clip', { clipped: this.rhythm.clippedRounds, events: this.rhythm.clipEvents }, true)
  }

  /** Arm the "DW no roll" check. Deliberately strict — it only arms when the weave key is pressed
   *  shortly after a mainhand swing round, no weave swing has already landed since that mainhand
   *  swing, and no check is already pending/armed for this round (key mashing arms once). It then
   *  fires if no weave swing arrives within DW_ROLL_FAIL_DELAY_MS. A press may land up to
   *  DW_KEY_LEAD_MS before its mainhand swing is delivered (pipe/log latency) — that case is
   *  re-checked when the swing arrives (see the MAINHAND_CRUSH handler). */
  protected static readonly DW_KEY_LEAD_MS = 250
  protected static readonly DW_SWING_AFTER_MAINHAND_MS = 120
  protected lastWeaveKeyTs = 0

  protected dwWeaveDebug(message: string, data: Record<string, unknown>): void {
    window.debugAPI.logEvent({ kind: 'classify', level: 'debug', category: 'weave-key', message, data })
    trace('dw-check', { message, ...data }, true)
  }

  protected armDwNoRoll(ts: number): void {
    if (this.tankOnly) return
    const sinceMainhand = ts - this.lastMainhandSwingTs
    let reason = ''
    if (this.lastMainhandSwingTs <= 0)                                   reason = 'no mainhand swing seen yet'
    else if (sinceMainhand > this.cfg.DW_KEY_AFTER_MAINHAND_MS)          reason = `pressed ${Math.round(sinceMainhand)}ms after the mainhand swing (limit ${this.cfg.DW_KEY_AFTER_MAINHAND_MS}ms)`
    else if (sinceMainhand < -OverlayCore.DW_KEY_LEAD_MS)                      reason = `pressed ${Math.round(-sinceMainhand)}ms before the mainhand swing`
    else if (this.lastFistAttackTs >= this.lastMainhandSwingTs)         reason = 'a weave swing already landed this round'
    else if (this.lastFistAttackTs > ts)                                 reason = 'a weave swing already landed after this key press'
    else if (this.dwPendingTs > 0)                                       reason = 'a no-roll check is already pending'
    else if (this.dwArmedForMainhandTs === this.lastMainhandSwingTs)     reason = 'already armed for this round'
    if (reason) {
      this.dwWeaveDebug(`weave key press not armed for DW no-roll: ${reason}`, { sinceMainhandMs: Math.round(sinceMainhand) })
      return
    }
    this.dwArmedForMainhandTs = this.lastMainhandSwingTs
    // The weave swing follows the MAINHAND swing by ~200-330ms (first round of a fight included), not just the
    // key press — so a press that landed on/before the mainhand swing (the usual pull) is timed from just after
    // that swing, otherwise the no-roll check fires before the swing could possibly have been delivered.
    this.dwPendingTs = Math.max(ts, this.lastMainhandSwingTs + OverlayCore.DW_SWING_AFTER_MAINHAND_MS)
    this.dwWeaveDebug('weave key press armed DW no-roll check', { sinceMainhandMs: Math.round(sinceMainhand) })
  }

  /** Called when the player's configured weave key is pressed (global hook via main process).
   *  Plays an audio confirmation and scores the attempt in the rhythm engine, so a
   *  dual-wield roll failure (nothing in the log) still counts toward keystroke grading. */
  handleWeaveKeyPressed(ts: number): void {
    if (this.tankOnly) return
    trace('key-recv', { inCombat: this.rhythm.inCombat, keystrokeGrading: this.cfg.KEYSTROKE_GRADING, inferredDw: this.cfg.INFERRED_DW_CHECKS }, true)
    if (!this.rhythm.inCombat) {
      this.dwWeaveDebug('weave key pressed outside combat — ignored', {})
      return
    }
    this.lastWeaveKeyTs = ts
    // A press that will clip the next 2H swing is an error whether or not a swing follows: flag it and
    // skip scoring / DW no-roll arming.
    const errBefore = this.rhythm.clipEvents
    if (this.rhythm.onWeaveKeyAttempt(ts)) {
      this.clipFeedback(this.rhythm.clipEvents > errBefore)
      return
    }
    if (this.cfg.KEYSTROKE_GRADING) {
      const [hit] = this.rhythm.registerClick(ts)
      // Arm DW timer from key press only when not using inferred bandolier detection
      void hit
      if (!this.cfg.INFERRED_DW_CHECKS) this.armDwNoRoll(ts)
    } else {
      // Log-grading mode: record keystroke; if it lands in window, arm the DW timer
      this.rhythm.noteKeystrokeInWindow(ts)
      if (!this.cfg.INFERRED_DW_CHECKS) this.armDwNoRoll(ts)
    }
  }

  /** The "DW no roll" notification, per DW_NO_ROLL_MODE: on = soft chirp, hit = punch, miss = whiff
   *  (each plus the text banner), off = nothing. */
  protected playDwNoRollCue(): void {
    const mode = this.cfg.DW_NO_ROLL_MODE
    if (mode === 'off') return
    const wam = this.cfg.WEAVE_AUDIO_MODE
    const sound = wam === 'allHit' ? 'punch' : wam === 'noRollWhiff' ? 'whiff'
      : mode === 'hit' ? 'punch' : mode === 'miss' ? 'whiff' : 'dw_ok'
    this.audio.play(sound)
    this.dwNoRollFlash = 1
  }

  resetTrack(): void {
    if (this.rhythm.inCombat) this.rhythm.onCombatEnd(now())
    this.postCombatGlideUntil = 0
    this.gradeScreen = null
    this.lastGradeResult = null
    this.combatStartTs = 0
    this.swingTimerEverValid = false
    this.dwPendingTs = 0
  }

  /** Tanking Mode or its hide-track option changed: drop whatever belonged to the old layout. */
  onLayoutChanged(): void {
    this.incoming.reset()
    if (!this.tankOnly) return
    this.gradeScreen = null
    this.weaveHeld = null
    this.dwPendingTs = 0
    this.clearRapidAttackMute()
  }

  /** Called when Rogue Mode is toggled on/off mid-session (Settings or tray) so
   *  state starts clean regardless of whether a fight is in progress. */
  resetRogueMode(): void {
    this.rogueInCombat = false
    this.rogueDamageTotal = 0
    this.rogueBackstabDamageTotal = 0
    this.rogueBackstabHits = 0
    this.rogueBackstabMisses = 0
    this.rogueDamageLog = []
    this.rogueSummaryScreen = null
    this.backstab = new BackstabTimer(this.cfg.ROGUE_SWAP_WARN_MS)
  }

  protected finishRogueFight(mobName: string): void {
    this.rogueInCombat = false
    this.backstab.onCombatEnd()
    this.audio.play('combat_end')
    const fightDuration = Math.max(1, now() - this.rogueFightStartTs)
    const seconds = fightDuration / 1000
    this.rogueSummaryScreen = new RogueSummaryScreen({
      mobName,
      fightDuration,
      netDps:      this.rogueDamageTotal / seconds,
      backstabDps: this.rogueBackstabDamageTotal / seconds,
      hits:        this.rogueBackstabHits,
      misses:      this.rogueBackstabMisses,
      bestOneSecondDamage: bestWindowDamage(this.rogueDamageLog, 1000),
    })
  }

  protected recordHit(list: HitRecord[], damage: number, target: string): void {
    const date = new Date().toLocaleString('en-US', {
      month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    })
    list.push({ damage, target: target || 'Unknown', date })
    list.sort((a, b) => b.damage - a.damage)
    if (list.length > 10) list.length = 10
    window.electronAPI?.sendTopRecords(this.topCrits, this.topHugeRounds)
  }

  protected pushHistory(result: GradeResult): void {
    this.fightHistory.unshift(result)
    if (this.fightHistory.length > 5) this.fightHistory.length = 5
    const entries = this.fightHistory.map(r => {
      const mob    = r.mobName || 'Unknown'
      const weaved = r.keystrokeGrading ? r.keystrokeRoundsWeaved : r.roundsWeaved
      const reactShort = r.avgReactionMs != null ? `${r.avgReactionMs.toFixed(0)}ms` : '—'
      const reactFull  = r.avgReactionMs != null ? ` | Avg reaction: ${r.avgReactionMs.toFixed(0)}ms` : ''
      const label = `${r.grade}  ${weaved}/${r.totalRounds} rnds  ${r.weaveAttempts}att/${r.weaveLanded}hit  +${r.addedDps.toFixed(0)}dps  ${reactShort}  [${mob}]`
      const full  = `Basketweaver: ${r.grade} ${weaved}/${r.totalRounds} rounds weaved${r.keystrokeGrading ? ' (key)' : ''} | ` +
        `Bonus attacks: ${r.weaveAttempts} attempts ${r.weaveLanded} landed | ` +
        `Added DPS: ${r.addedDps.toFixed(0)}${reactFull}`
      return { label, full }
    })
    window.electronAPI?.sendFightHistory(entries)
  }

  protected sendLeaderboardRecord(result: GradeResult): void {
    if (result.fightDuration < 10_000) return
    const record: EncounterRecord = {
      grade:                    result.grade,
      mobName:                  result.mobName,
      pctInGreen:               result.pctInGreen,
      roundsWeaved:             result.roundsWeaved,
      keystrokeRoundsWeaved:    result.keystrokeRoundsWeaved,
      totalRounds:              result.totalRounds,
      weaveAttempts:            result.weaveAttempts,
      weaveLanded:              result.weaveLanded,
      keystrokeGrading:         result.keystrokeGrading,
      totalFistDamage:          result.totalFistDamage,
      fightDuration:            result.fightDuration,
      addedDps:                 result.addedDps,
      totalDps:                 result.totalDps,
      totalDamage:              result.totalDamage,
      avgReactionMs:            result.avgReactionMs,
      id:                       crypto.randomUUID(),
      timestamp:                Date.now(),
      characterName:            this.cfg.LEADERBOARD_CHARACTER_NAME,
      characterClass:           this.cfg.ROGUE_MODE_ENABLED ? 'Rogue' : 'Monk',
      serverName:               'Project Quarm',
      appVersion:               '',   // stamped authoritatively by the main process
      weapons: {
        mainhand: this.lastKnownMainhand || 'Unknown',
        offhand:  this.cfg.OFFHAND_WEAPON_NAME || 'Unknown',
      },
      atkRating:       this.lastKnownAtkRating,
      hastePct:        this.displayHastePct,
      engagedMs:       result.engagedMs,
      outOfRangeMs:    result.outOfRangeMs,
      disciplinesUsed: Array.from(this.rhythm.disciplinesUsed),
      buffsActive: this.flushBuffs(result.fightDuration),
      dpsSamples: this.rhythm.getDpsSamples(),
    }
    window.electronAPI?.sendLeaderboardRecord(record)
  }

  /** Close the current haste segment and open a new one at `newHaste`.
   *  Called whenever HASTE_PCT is about to change so the weighted-time buffer
   *  captures how long the previous value actually held. */
  protected trackHasteChange(newHaste: number): void {
    const t = now()
    if (this.hasteSegStart !== null) {
      this.hasteFightWeightedMs += this.hasteSegValue * (t - this.hasteSegStart)
    }
    this.hasteSegStart = t
    this.hasteSegValue = newHaste
  }

  // ── Zeal Full: exact haste from the pipe's own swing clock ──────────────
  // Every melee message carries Zeal's GetTickCount64 (`tick`), so mainhand-round spacing is known to the
  // millisecond. Over a clean run of N rounds, haste = baseDelay / (span / N) - 1, error ~ 16ms / N —
  // far tighter than the rolling-median calibration, and EQ haste is a whole percent so it is rounded.
  private zealTick = { last: 0, start: 0, n: 0 }
  protected zealHasteLockUntil = 0
  protected trackZealSwingTick(tick: number): void {
    const z = this.zealTick
    if (this.weaveBandolierActive) { z.last = 0; z.n = 0; return }   // weave-set mainhand has a different delay
    if (z.last === 0 || tick <= z.last) { z.last = tick; z.start = tick; z.n = 0; return }
    const dt = tick - z.last
    if (dt < 300) return                                   // 2nd attack of the same round (double attack)
    const baseMs = this.cfg.BASE_WEAPON_DELAY * 100
    if (dt < baseMs / 3.25 || dt > baseMs * 1.3) { z.last = tick; z.start = tick; z.n = 0; return }   // gap / skipped swing
    if (z.n > 0) {
      const mean = (z.last - z.start) / z.n
      if (Math.abs(dt - mean) / mean > 0.04) { z.start = z.last; z.n = 0 }   // haste or weapon changed: new run
    }
    z.last = tick; z.n++
    if (z.n < 4) return
    const haste = Math.max(0, Math.round((baseMs / ((tick - z.start) / z.n) - 1) * 100))
    this.zealHasteLockUntil = now() + 8000
    if (Math.abs(haste - this.cfg.HASTE_PCT) < 0.5) return
    const prev = this.cfg.HASTE_PCT
    this.trackHasteChange(haste)
    this.cfg.HASTE_PCT = haste
    const interval = (this.cfg.BASE_WEAPON_DELAY / 10) / (1 + haste / 100)
    this.cfg.PUNCH_INTERVAL = interval
    this.cfg.GOOD_WINDOW = Math.max(0.2, interval - this.rhythm.effectiveOffhandDelay) / 2
    this.hasteCalibrated = true
    if (this.cfg.ROGUE_MODE_ENABLED) this.backstab.onHasteChanged(haste)
    if (Math.abs(haste - prev) >= 2) this.pushStyled('autoCal', 3000, { interval, hastePct: haste })
  }

  /** Time-weighted average haste% across the current (or just-ended) fight.
   *  Falls back to the instantaneous HASTE_PCT before the first combat start. */
  protected get displayHastePct(): number {
    if (this.combatStartTs <= 0) return this.cfg.HASTE_PCT
    const t = now()
    const elapsed = t - this.combatStartTs
    if (elapsed <= 0) return this.cfg.HASTE_PCT
    const weighted = this.hasteSegStart !== null
      ? this.hasteFightWeightedMs + this.hasteSegValue * (t - this.hasteSegStart)
      : this.hasteFightWeightedMs
    return weighted / elapsed
  }

  /** EQ clears nearly all buffs on death — the game doesn't always print a
   *  "fades" line for each one, so without this the overlay's own tracked
   *  state (and its header pills/banners) would keep showing Avatar/Savagery
   *  active after a death that actually stripped them. Flushes any in-progress
   *  fight-time accumulation first, same as a normal active:false would. */
  protected clearDisciplineBuffs(): void {
    const t = now()
    if (this.avatarActive) {
      this.avatarActive = false
      if (this.avatarFightStart !== null) { this.avatarFightMs += t - this.avatarFightStart; this.avatarFightStart = null }
    }
    if (this.savageryActive) {
      this.savageryActive = false
      if (this.savageryFightStart !== null) { this.savageryFightMs += t - this.savageryFightStart; this.savageryFightStart = null }
    }
    if (this.innerflameUntil > 0) {
      this.innerflameUntil = 0
      if (this.innerflameFlightStart !== null) { this.innerflameFlightMs += t - this.innerflameFlightStart; this.innerflameFlightStart = null }
    }
    this.whirlwindUntil = 0
    this.stonestanceUntil = 0
    this.evasiveUntil = 0
    this.defensiveUntil = 0
  }

  protected flushBuffs(fightDuration: number): { avatar: number; savagery: number; innerflame: number } {
    const endNow = now()
    const flush = (start: number | null, accum: number) =>
      start !== null ? accum + (endNow - start) : accum
    const frac = (ms: number) => Math.min(1, ms / Math.max(1, fightDuration))
    return {
      avatar:     frac(flush(this.avatarFightStart,      this.avatarFightMs)),
      savagery:   frac(flush(this.savageryFightStart,    this.savageryFightMs)),
      innerflame: frac(flush(this.innerflameFlightStart, this.innerflameFlightMs)),
    }
  }

  /** Monk Triple/Quadruple Attack detection: flags when 3 (or 4) mainhand-crush
   *  hits land within a single 100ms round. Offhand/dual-wield swings never
   *  reach this — they arrive as separate FIST_ATTACK events — and ripostes
   *  never reach this either, since log-reader excludes them before a
   *  MAINHAND_CRUSH event is ever emitted. On the 3rd hit we wait one more
   *  window before declaring Triple, so a 4th hit arriving just after can still
   *  escalate the flash to Quadruple instead of firing both.
   *
   *  The round is a hard 100ms cap from its *first* hit, not a sliding gap
   *  filter — a chain of hits each <100ms apart but spanning well past 100ms
   *  total is not one round, it's several, so it must never roll an old hit
   *  forward into the window used to judge a newer one. */
  protected checkTripleAttack(hitTs: number): void {
    if (!this.cfg.TRIPLE_ATTACK_DETECTION_ENABLED) return
    const WINDOW_MS = 100
    if (this.multiAttackHits.length === 0 || hitTs - this.multiAttackRoundStart > WINDOW_MS) {
      this.multiAttackHits = []
      this.multiAttackRoundStart = hitTs
    }
    this.multiAttackHits.push(hitTs)
    if (this.multiAttackHits.length >= 4) {
      if (this.multiAttackFlushTimer !== null) { clearTimeout(this.multiAttackFlushTimer); this.multiAttackFlushTimer = null }
      this.quadAttackFlash = 1
      this.multiAttackHits = []
      return
    }
    if (this.multiAttackHits.length === 3 && this.multiAttackFlushTimer === null) {
      this.multiAttackFlushTimer = setTimeout(() => {
        this.multiAttackFlushTimer = null
        if (this.multiAttackHits.length === 3) {
          this.tripleAttackFlash = 1
          this.multiAttackHits = []
        }
      }, WINDOW_MS)
    }
  }

  protected copyToClipboard(): void {
    const r = this.lastGradeResult ?? this.rhythm.makeGrade()
    const weaved  = r.keystrokeGrading ? r.keystrokeRoundsWeaved : r.roundsWeaved
    const react   = r.avgReactionMs !== null ? ` | Avg reaction: ${r.avgReactionMs.toFixed(0)}ms` : ''
    const text = `Basketweaver: ${r.grade} ${weaved}/${r.totalRounds} rounds weaved${r.keystrokeGrading ? ' (key)' : ''} | ` +
      `Bonus attacks: ${r.weaveAttempts} attempts ${r.weaveLanded} landed | ` +
      `Added DPS: ${r.addedDps.toFixed(0)}` + react
    navigator.clipboard.writeText(text).then(() => {
      this.copyFlash = { ...this.bannerStyle('copied', {}), born: now() }
    }).catch(() => {
      this.copyFlash = { ...this.bannerStyle('clipboardError', {}), born: now() }
    })
  }

  applyTargetPosition(pct: number): void {
    this.cfg.TARGET_POSITION_PCT = pct
    this.computeLayout()
  }

  toggleFistMissSound(): void { this.cfg.FIST_SOUND_ON_MISS = !this.cfg.FIST_SOUND_ON_MISS }

  /** Dynamic Weave Windows — update offhand delay and immediately recalculate
   *  the safe weave window width (visual + scoring) using the post-haste value. */
  applyDynamicWeaveWindow(delayTenths: number, name = ''): void {
    if (!this.cfg.DYNAMIC_WEAVING) return
    this.cfg.OFFHAND_WEAPON_DELAY = delayTenths
    this.cfg.OFFHAND_WEAPON_NAME  = name
    const effectiveDelay = delayTenths / 10 / (1 + this.cfg.HASTE_PCT / 100)
    const autoWidth = Math.max(0.1, this.cfg.PUNCH_INTERVAL - effectiveDelay)
    const baseWidth = this.cfg.WEAVE_WINDOW_MS > 0
      ? Math.min(this.cfg.WEAVE_WINDOW_MS / 1000, autoWidth)
      : autoWidth
    this.cfg.GOOD_WINDOW = baseWidth / 2
  }

  protected clearRapidAttackMute(): void {
    this.audioMutedRapidAttack = false
    this.consecutiveCrushesWithoutFist = 0
    this.audio.setTemporaryMute(false)
  }

  // ── Update loop ─────────────────────────────────────────────
  // ── Weave Trace ─────────────────────────────────────────────
  protected traceLastBeat = 0
  protected traceWindowOpen = false

  /** Runway snapshot for the Weave Trace. Every time is ms RELATIVE to the snapshot's `rt`
   *  (negative = in the past), so the swing timer and weave windows read directly. */
  protected traceRunway(): Record<string, unknown> {
    const t = now()
    const r = this.rhythm
    const gw = this.cfg.GOOD_WINDOW * 1000
    const rel = (ts: number): number | null => ts > 0 ? Math.round(ts - t) : null
    return {
      inCombat: r.inCombat, swingTimerValid: r.swingTimerValid, roundOpen: r.roundOpen, fistOnlyMode: this.fistOnlyMode,
      intervalMs: Math.round(this.cfg.PUNCH_INTERVAL * 1000), goodWindowMs: Math.round(gw),
      offhandDelayMs: Math.round(r.effectiveOffhandDelay * 1000),
      nextSwingIn: rel(r.nextSwingTime),
      lastCrushAt: rel(r.lastCrushTime),
      lastMainhandEventAt: rel(this.lastMainhandSwingTs),
      lastWeaveSwingAt: rel(this.lastFistAttackTs),
      lastWeaveKeyAt: rel(this.lastWeaveKeyTs),
      dwPendingSince: rel(this.dwPendingTs),
      inWindow: r.isInWeaveWindow(t),
      notes: r.notes.slice(-3).map(n => ({
        id: n.noteId, state: n.state,
        opensIn: Math.round(n.targetTime - gw - t), closesIn: Math.round(n.targetTime + gw - t),
      })),
      weaveRoundId: this.weaveRoundId, bandolierActive: this.weaveBandolierActive,
    }
  }

  /** 10 Hz runway heartbeat while in combat, plus weave-window open/close edges. */
  protected traceTick(t: number): void {
    const gw = this.cfg.GOOD_WINDOW * 1000
    const open = this.rhythm.inCombat && this.rhythm.notes.some(n => n.state === 'active' && Math.abs(t - n.targetTime) <= gw)
    if (open !== this.traceWindowOpen) {
      this.traceWindowOpen = open
      trace(open ? 'window-open' : 'window-close', {}, true)
    }
    if (this.rhythm.inCombat && t - this.traceLastBeat >= 100) {
      this.traceLastBeat = t
      trace('runway', {}, true)
    }
  }

  protected update(dt: number): void {
    const t = now()
    if (traceRecording()) this.traceTick(t)
    this.targetSpeed = this.runway / (4 * this.cfg.PUNCH_INTERVAL * 1000)
    if (this.speed === 0) this.speed = this.targetSpeed
    else this.speed += (this.targetSpeed - this.speed) * Math.min(1, dt * 12)

    if (this.cfg.ROGUE_MODE_ENABLED) {
      if (this.rogueInCombat && this.lastCombatActivity > 0
          && t - this.lastCombatActivity > COMBAT_IDLE_TIMEOUT_MS) {
        this.finishRogueFight('')
        this.lastCombatActivity = 0
      }
      this.backstab.update(t)
      this.evade.update(t)
      if (this.backstab.shouldPromptSwapIn && !this.backstab.swapInPromptShown) {
        this.backstab.swapInPromptShown = true
        this.pushStyled('swapBackstab', 2500)
      }
      if (this.backstab.shouldPromptSwapOut && !this.backstab.swapOutPromptShown) {
        this.backstab.swapOutPromptShown = true
        this.pushStyled('swapDps', 2500)
      }
    } else {
      if (this.rhythm.inCombat && this.lastCombatActivity > 0
          && t - this.lastCombatActivity > COMBAT_IDLE_TIMEOUT_MS) {
        this.postCombatGlideUntil = t + 3000
        this.postCombatNextSwing  = this.rhythm.nextSwingTime
        this.postCombatLastCrush  = this.rhythm.lastCrushTime
        this.postCombatRoundOpen  = this.rhythm.roundOpen
        const result = this.rhythm.onCombatEnd(t)
        this.audio.play('combat_end')
        this.showFightResult(result)
        this.lastCombatActivity = 0
      }

      if (this.rhythm.swingTimerValid) this.swingTimerEverValid = true
      if (this.rhythm.inCombat && !this.rhythm.swingTimerValid
          && !this.swingTimerEverValid
          && this.combatStartTs > 0 && t - this.combatStartTs > 5000) this.resetTrack()
      if (this.audioMutedRapidAttack && t > this.rapidAttackMuteUntil) this.clearRapidAttackMute()

      this.rhythm.update(t)
      if (this.rhythm.calibrationEvent && t < this.zealHasteLockUntil) {
        this.rhythm.calibrationEvent = null   // the pipe's exact swing ticks already set haste; don't let the coarse median nudge it
      }
      if (this.rhythm.calibrationEvent) {
        const iv           = this.rhythm.calibrationEvent.interval
        const derivedHaste = Math.max(0, (this.cfg.BASE_WEAPON_DELAY / 10 / iv - 1) * 100)
        this.trackHasteChange(derivedHaste)
        this.cfg.HASTE_PCT      = derivedHaste
        this.cfg.PUNCH_INTERVAL = iv
        const fistDelay         = this.rhythm.effectiveOffhandDelay
        this.cfg.GOOD_WINDOW    = Math.max(0.2, iv - fistDelay) / 2
        this.hasteCalibrated = true
        this.pushStyled('autoCal', 3000, { interval: iv, hastePct: derivedHaste })
        this.rhythm.calibrationEvent = null
      }
      if (this.rhythm.roundEndDamage !== null) {
        if (this.rhythm.roundEndDamage > this.cfg.HUGE_ROUND_THRESHOLD && t - this.lastOhSnapTs > 1000) {
          const rd = this.rhythm.roundEndDamage
          this.audio.playFileSound('oh_snap', true)
          this.pushStyled('hugeRound', 3000, {}, rd.toLocaleString(), true)
          this.recordHit(this.topHugeRounds, rd, this.currentTarget)
          this.lastOhSnapTs = t
        }
        this.rhythm.roundEndDamage = null
      }
      // Consume the round-close flag (no longer used for display — timer below handles it)

      // Timer-based DW no-roll: show indicator only after the offhand weapon had enough
      // time to swing but nothing appeared in the log.
      if (this.dwPendingTs > 0) {
        const offhandMs = this.cfg.DW_ROLL_FAIL_DELAY_MS
        if (t - this.dwPendingTs > offhandMs) {
          // Weave key pressed inside the weave window, but no weave swing followed: the player
          // timed it right and the game's dual-wield check didn't roll.
          this.playDwNoRollCue()
          trace('dw-no-roll-fired', { pressedMsAgo: Math.round(t - this.dwPendingTs), waitedMs: Math.round(offhandMs) }, true)
          window.debugAPI.logEvent({
            kind: 'anomaly', level: 'warn', category: 'dw-no-roll',
            message: `Weave key pressed in the weave window but no weave swing followed within ${Math.round(offhandMs)}ms (dual-wield check failed)`,
            data: { pressedMsAgo: Math.round(t - this.dwPendingTs), waitedMs: Math.round(offhandMs) },
          })
          this.dwPendingTs = 0
        }
      }
    }

    // Decay
    this.hitFlash    = Math.max(0, this.hitFlash    - dt * 3.5)
    this.missFlash   = Math.max(0, this.missFlash   - dt * 2)
    this.dwNoRollFlash = Math.max(0, this.dwNoRollFlash - dt * 0.9)
    this.clipWarn    = Math.max(0, this.clipWarn    - dt * 2)
    this.wuProcFlash = Math.max(0, this.wuProcFlash - dt * 0.3)
    this.tripleAttackFlash = Math.max(0, this.tripleAttackFlash - dt * 0.5)
    this.quadAttackFlash   = Math.max(0, this.quadAttackFlash   - dt * 0.5)

    this.updateVisuals(dt)

    // Weave-explosion shards
    for (const s of this.weaveShards) {
      s.life += dt; s.x += s.vx * dt; s.y += s.vy * dt
      s.vy += 280 * dt; s.vx *= Math.max(0, 1 - 1.6 * dt)
      s.rot += s.vr * dt
    }
    this.weaveShards = this.weaveShards.filter(s => s.life < s.ttl)

    this.banners = this.banners.filter(b => !b.expired)
    if (this.gradeScreen?.expired) this.gradeScreen = null
    if (this.rogueSummaryScreen?.expired) this.rogueSummaryScreen = null

    // DPS
    if (t - this.dpsLastUpdate >= 250) {
      if (this.cfg.ROGUE_MODE_ENABLED) {
        const elapsed = this.rogueInCombat ? Math.max(0.001, (t - this.rogueFightStartTs) / 1000) : 0
        this.dpsDisplayTotal = elapsed > 0 ? Math.trunc(this.rogueDamageTotal / elapsed) : 0
        this.dpsDisplayFist  = elapsed > 0 ? Math.trunc(this.rogueBackstabDamageTotal / elapsed) : 0
      } else {
        this.dpsDisplayTotal = Math.trunc(this.rhythm.liveTotalDps)
        this.dpsDisplayFist  = Math.trunc(this.rhythm.liveDps)
      }
      this.dpsLastUpdate = t
    }
  }

}

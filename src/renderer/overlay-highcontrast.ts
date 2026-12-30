/**
 * Basketweaver overlay — HIGH CONTRAST style.
 *
 * Drop-in replacement for src/renderer/overlay.ts. Pure black background,
 * vivid saturated colors, chunky shapes, big Archivo type. Designed for
 * streaming / low-vision use and as an alternate user-pickable style.
 *
 * Same public API as the existing Overlay class:
 *   new HighContrastOverlay(canvas).start()
 *   overlay.handleGameEvent(ev)
 *   overlay.handleKey(key)
 *   overlay.toggleOrientation() / etc.
 */

import { lookupMobAc } from '../shared/mob-ac'
import { DISCIPLINE_COLORS, MEND_COLOR, WARRIOR_STANCE_MS, formatCooldown, formatSeconds } from '../shared/discipline-timers'
import { EVADE_STRIP_H, now, Banner, GradeScreen, RogueSummaryScreen, rgbaHex } from './overlay-anim'
import { OverlayCore, type BannerKind, type BannerArgs } from './overlay-core'
import type { TankPalette } from './tank-panel'

// HC palette
const HC = {
  bg:        '#000000',
  accent:    '#ffee00',          // signature yellow
  text:      '#ffffff',
  textDim:   '#888888',
  combat:    '#ff5100',
  result:    '#ffee00',
  idle:      '#333333',
  weaveFill: 'rgba(0,220,255,',  // cyan family
  weaveStrk: 'rgba(150,240,255,',
  backstabFill:   'rgba(255,30,30,',   // rogue-mode backstab weave window
  backstabStroke: 'rgba(255,120,100,',
  evadeFill:   'rgba(0,160,255,',     // rogue-mode evade/hide cooldown strip, kept visually distinct from backstab's red
  evadeStroke: 'rgba(130,220,255,',
  evadeText:   '#5ad4ff',
  evadeReadyFill:   'rgba(0,230,120,',   // rogue-mode evade/hide strip once off cooldown and ready to use
  evadeReadyStroke: 'rgba(150,255,190,',
  swingBar:  'rgba(255,120,0,',
  hitZone:   '#ffee00',
  weaveDps:  '#ff7800',
  missChip:  'rgba(60,60,60,',
  missText:  'rgba(220,220,220,',
  clipWash:  'rgba(255,40,40,',
  clipChip:  'rgba(255,40,40,',
}

/** Tanking Mode panel in the same colours: orange = swings / damage, cyan = good, backstab red = threat. */
const TANK: TankPalette = {
  bg: HC.bg, track: '#000000', divider: '#555555', text: HC.text, dim: '#b0b0b0', hitLine: HC.hitZone,
  font: '"Archivo", sans-serif', numFont: '"Archivo", sans-serif', bannerFont: '"Archivo", sans-serif',
  hit: 'rgba(255,81,0,', hitStroke: 'rgba(255,120,0,', swing: HC.swingBar,
  cast: 'rgba(168,85,247,', castStroke: 'rgba(216,180,254,',
  good: HC.weaveFill, goodStroke: HC.weaveStrk,
  threat: HC.backstabFill, threatStroke: HC.backstabStroke,
  warn: HC.swingBar, warnStroke: 'rgba(255,238,0,',
  results: { miss: '#b0b0b0', dodge: HC.evadeText, parry: '#8fa8ff', block: '#5aeb96', riposte: HC.accent, magic: '#d8b4fe' },
}

const SUMMARY_COL2 = 240  // second column of the end-of-fight screens

export class HighContrastOverlay extends OverlayCore {
  constructor(canvas: HTMLCanvasElement) {
    super(canvas)
    this.computeLayout()
  }

  protected override extraAnimating(): boolean { return this.bigBannerQueue.length > 0 }
  protected override updateVisuals(_dt: number): void {
    if (this.bigBannerQueue.length && !this.banners.some(b => b.bigNumber !== undefined)) {
      const next = this.bigBannerQueue.shift()!
      next.born = now()
      this.banners.push(next)
    }
  }
  /** Crit / huge-round banners queue so two never overlap (HC style). */
  protected override pushBigBanner(b: Banner): void { this.queueBigBanner(b) }
  protected override bannerStyle(kind: BannerKind, a: BannerArgs): { text: string; color: string } {
    const d = (a.delay ?? 0) / 10; void d
    switch (kind) {
      case 'weaponMode':    return { text: 'WEAPON — WEAVE MODE', color: HC.combat }
      case 'swingTimer':    return { text: 'SWING TIMER MODE', color: HC.accent }
      case 'maxHit':        return { text: 'MAX HIT', color: '#ffee00' }
      case 'cursor':        return { text: 'CURSOR — SWAP BLOCKED', color: HC.combat }
      case 'oor':           return { text: 'OUT OF RANGE', color: HC.combat }
      case 'weapon':        return { text: `WEAPON: ${(a.name ?? '').toUpperCase()}`, color: HC.accent }
      case 'offhand':       return { text: `OFFHAND: ${(a.name ?? '').toUpperCase()}`, color: HC.accent }
      case 'message':       return { text: (a.text ?? '').toUpperCase(), color: a.color ?? '#ffffff' }
      case 'haste':         return { text: `HASTE ${(a.hastePct ?? 0).toFixed(0)}% · ${(a.interval ?? 0).toFixed(2)}s`, color: HC.accent }
      case 'avatar':        return { text: 'AVATAR ON', color: '#a855f7' }
      case 'savagery':      return { text: (a.text ?? '').toUpperCase(), color: '#f97316' }
      case 'whirlwind':     return { text: 'WHIRLWIND', color: '#c084fc' }
      case 'stonestance':   return { text: 'STONESTANCE', color: '#9ca3af' }
      case 'evasive':       return { text: 'EVASIVE', color: '#38bdf8' }
      case 'defensive':     return { text: 'DEFENSIVE', color: '#facc15' }
      case 'evade':         return { text: a.text ?? '', color: a.success ? HC.evadeText : HC.textDim }
      case 'monsterCrit':   return { text: 'MONSTER CRIT', color: '#ff4444' }
      case 'crit':          return { text: 'CRIT', color: a.backstabCrit ? '#ff4444' : '#ffffff' }
      case 'swapBackstab':  return { text: 'SWAP TO BACKSTAB WEAPON!', color: HC.accent }
      case 'swapDps':       return { text: 'SWAP BACK TO DPS WEAPON', color: HC.accent }
      case 'autoCal':       return { text: `AUTO-CAL: ${(a.interval ?? 0).toFixed(2)}s  (${(a.hastePct ?? 0).toFixed(0)}% HASTE)`, color: '#ff9f44' }
      case 'hugeRound':     return { text: 'HUGE ROUND!!!', color: '#ffd700' }
      case 'copied':        return { text: 'COPIED!', color: '#5aeb96' }
      case 'clipboardError':return { text: 'CLIPBOARD ERROR!', color: '#ff4040' }
    }
  }

  protected bigBannerQueue: Banner[] = []

  // ── Layout ──────────────────────────────────────────────────
  protected windowSize(): [number, number] {
    return [this.cfg.WINDOW_WIDTH, this.cfg.WINDOW_HEIGHT]
  }

  protected override computeLayout(): void {
    const [w, h] = this.windowSize()
    this.highwayY = 30
    this.highwayH = h - 30 - 30
    this.hzX = Math.max(10, Math.trunc(w * this.cfg.TARGET_POSITION_PCT / 100))
    this.runway = w - this.hzX - 10
    this.speed = this.runway / (4 * this.cfg.PUNCH_INTERVAL * 1000)
  }

  protected override hzCenter(): [number, number] {
    const vo = this.cfg.HIT_ZONE_VISUAL_OFFSET
    return [this.hzX + vo, this.highwayY + this.highwayH / 2]
  }

  protected projectAt(targetTime: number, t: number): [number, number] {
    const vo = this.cfg.HIT_ZONE_VISUAL_OFFSET
    return [Math.trunc(this.hzX + vo + (targetTime - t) * this.speed),
            this.highwayY + this.highwayH / 2]
  }

  /** Weave-window "explode" animation — the cyan weave box's border breaks apart
   *  into tumbling fragments that fly out onto the runway track, while the box's
   *  fill fades out over WEAVE_FADE_MS. Triggered when a weave lands while the
   *  window is on target. Shares the same trigger point for both standard and
   *  dynamic weaving since both route through FIST_ATTACK + isInWeaveWindow(). */
  protected override spawnWeaveExplosion(): void {
    // Box as it was drawn just before this swing; if that box had already ended (e.g. a second
    // weave swing in the round), fall back to the round's undelayed box so a hit in the green
    // window always explodes.
    const r = this.computeActiveWeaveBoxRect(now(), this.prevFistAttackTs) ?? this.computeActiveWeaveBoxRect(now(), 0)
    if (!r) return
    this.weaveFadeAnchorSwingTime = r.swingTime
    this.weaveBoxExplodeTs = now()
    this.spawnBoxShards(r, 'weave')
  }

  /** Rogue Mode equivalent of spawnWeaveExplosion() — pops the backstab-ready
   *  window box when a backstab lands while the ability was actually ready
   *  (not during its cooldown window, which the caller must have already ruled out).
   *  Anchored to the fixed hit-zone position rather than computeActiveBackstabBoxRect(),
   *  because by the time this runs the caller has already called onBackstabAttack(),
   *  which resets backstab.readyAt to the *next* cycle — recomputing the box from
   *  that mutated state would spawn the explosion off at the next cycle's starting
   *  position (the far edge of the track) instead of where the box actually was. */
  protected override spawnBackstabExplosion(): void {
    const windowMs = this.cfg.ROGUE_BACKSTAB_WINDOW_MS
    const speed = this.runway / Math.max(1, this.backstab.cooldownMsValue)
    const bw = Math.max(3, speed * windowMs)
    const hy = this.highwayY, hh = this.highwayH
    const topOffset = this.cfg.ROGUE_EVADE_TRACKING_ENABLED ? EVADE_STRIP_H : 0
    const vo = this.cfg.HIT_ZONE_VISUAL_OFFSET
    const r = { x: this.hzX + vo, y: hy + 16 + topOffset, w: bw, h: hh - 32 - topOffset }
    this.backstabFlashT = now()
    this.backstabFlashRect = r
    this.spawnBoxShards(r, 'backstab')
  }

  /** Evade-strip equivalent of spawnBackstabExplosion() — pops the evade/hide
   *  cooldown strip when the ability is used while it was actually ready. */
  protected override spawnEvadeExplosion(): void {
    const w = this.canvas.width
    const hy = this.highwayY
    const r = { x: 0, y: hy, w, h: EVADE_STRIP_H }
    this.evadeFlashT = now()
    this.spawnBoxShards(r, 'evade')
  }

  /** Sample fragments from all 4 edges of a box so it reads as the border
   *  breaking apart, not a burst from the center. Shared by both the weave
   *  window and Rogue Mode's backstab/evade window explosions. */
  protected spawnBoxShards(r: { x: number; y: number; w: number; h: number }, kind: 'weave' | 'backstab' | 'evade'): void {
    const edges: Array<() => { x: number; y: number; nx: number; ny: number }> = [
      () => ({ x: r.x + Math.random() * r.w, y: r.y,         nx: 0,  ny: -1 }),  // top
      () => ({ x: r.x + Math.random() * r.w, y: r.y + r.h,   nx: 0,  ny: 1  }),  // bottom
      () => ({ x: r.x,         y: r.y + Math.random() * r.h, nx: -1, ny: 0  }),  // left
      () => ({ x: r.x + r.w,   y: r.y + Math.random() * r.h, nx: 1,  ny: 0  }),  // right
    ]
    for (let i = 0; i < 18; i++) {
      const { x, y, nx, ny } = edges[i % 4]()
      const spd     = 60 + Math.random() * 110
      const tangent = (Math.random() - 0.5) * 50   // drift along the edge, not just straight out
      this.weaveShards.push({
        x, y,
        vx: nx * spd + -ny * tangent,
        vy: ny * spd +  nx * tangent,
        life: 0, ttl: 0.4 + Math.random() * 0.3,
        size: 3 + Math.random() * 5,
        rot: Math.random() * Math.PI * 2, vr: (Math.random() - 0.5) * 16,
        kind,
      })
    }
  }

  // ── Draw ────────────────────────────────────────────────────
  protected override draw(): void {
    const ctx = this.ctx
    const w = this.canvas.width, h = this.cfg.WINDOW_HEIGHT
    ctx.clearRect(0,0,w,this.canvas.height)
    this.updateDisc()
    ctx.fillStyle = HC.bg; ctx.fillRect(0,0,w,this.tankOnly ? this.canvas.height : h)
    this.drawDiscFill(0, h)

    // Top accent rule
    ctx.fillStyle = HC.accent; ctx.fillRect(0, 0, w, 2)

    this.drawHeader()
    if (this.tankOnly) { this.drawStatusStrip(30, TANK); this.drawIncoming(TANK); return }
    if (this.cfg.ROGUE_MODE_ENABLED) {
      this.drawRogueTrack()
      if (this.cfg.ROGUE_EVADE_TRACKING_ENABLED) this.drawEvadeStrip()
    } else {
      this.drawHighwayBox()
      this.drawDynamicWeaveWindows()
      this.drawHitZone()
      this.drawOffhandSwingTimer()
    }
    this.drawWeaveExplosion()
    this.drawMissChip()
    this.drawClipWarn()
    this.drawWuProc()
    this.drawMultiAttackIcon()
    this.drawFooter()
    this.drawNoLogNotice()
    this.drawBanners()
    if (this.gradeScreen) this.drawGradeScreen(this.gradeScreen)
    if (this.rogueSummaryScreen) this.drawRogueSummaryScreen(this.rogueSummaryScreen)

    // Bottom accent rule
    ctx.fillStyle = HC.accent; ctx.fillRect(0, h - 2, w, 2)
    this.drawIncoming(TANK)
  }

  private drawNoLogNotice(): void {
    if (this.rhythm.inCombat || this.gradeScreen || this.rogueInCombat || this.rogueSummaryScreen) return
    const t = now()
    const stale = this.logSelected && (t - this.lastLogActivityTs) > 15_000
    if (!this.logSelected || stale) {
      const line1 = this.logSelected ? 'Log not updating' : 'No log file selected'
      const line2 = this.logSelected ? 'Is EQ running?' : 'Right-click tray → Select Log'
      const pulse = (1 + Math.sin(t / 2000 * Math.PI)) / 2
      const alpha = 0.20 + pulse * 0.35
      const ctx = this.ctx
      const w = this.canvas.width
      const cy = this.highwayY + this.highwayH / 2
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = '700 10px "JetBrains Mono", monospace'
      ctx.fillStyle = `rgba(220,220,220,${alpha.toFixed(3)})`
      ctx.fillText(line1, w / 2, cy - 7)
      ctx.font = '400 9px "JetBrains Mono", monospace'
      ctx.fillStyle = `rgba(180,180,180,${(alpha * 0.75).toFixed(3)})`
      ctx.fillText(line2, w / 2, cy + 7)
      ctx.textAlign = 'left'
    }
  }

  private drawOffhandSwingTimer(): void {
    if (!this.cfg.SHOW_OFFHAND_TIMER) return
    const rhy = this.rhythm
    if (!rhy.inCombat) return
    const t          = now()
    const offhandSec = rhy.effectiveOffhandDelay
    if (offhandSec <= 0) return

    const ctx  = this.ctx
    const w    = this.canvas.width
    const barH = 3
    const barY = this.highwayY + this.highwayH - barH

    ctx.fillStyle = 'rgba(0,0,0,0.6)'
    ctx.fillRect(0, barY, w, barH)

    if (this.lastFistAttackTs <= 0) return

    const elapsed  = (t - this.lastFistAttackTs) / 1000
    const fraction = Math.max(0, 1 - elapsed / offhandSec)
    if (fraction <= 0) return

    const barW = Math.max(1, Math.trunc(w * fraction))
    let color: string
    if (fraction > 0.5) {
      color = 'rgba(0,160,220,0.65)'
    } else if (fraction > 0.15) {
      color = 'rgba(0,210,255,0.80)'
    } else {
      color = 'rgba(150,245,255,0.95)'
    }

    ctx.fillStyle = color
    ctx.fillRect(0, barY, barW, barH)
  }

  private drawInnerflameBar(y: number, h: number): void {
    const frac = this.innerflameUntil > 0 ? Math.max(0, (this.innerflameUntil - now()) / 12000) : 0
    if (frac <= 0) return
    const w = this.canvas.width
    const alpha = 0.65 + frac * 0.30
    this.ctx.fillStyle = `rgba(232,144,32,${alpha.toFixed(2)})`
    this.ctx.fillRect(0, y, Math.trunc(w * frac), h)
  }

  private drawWhirlwindBar(y: number, h: number): void {
    const frac = this.whirlwindUntil > 0 ? Math.max(0, (this.whirlwindUntil - now()) / 12000) : 0
    if (frac <= 0) return
    const w = this.canvas.width
    const alpha = 0.65 + frac * 0.30
    this.ctx.fillStyle = `rgba(192,132,252,${alpha.toFixed(2)})`
    this.ctx.fillRect(0, y, Math.trunc(w * frac), h)
  }

  /** Warrior Evasive / Defensive. Only one can be active, and never alongside a
   *  Monk discipline, so it shares Innerflame's row. */
  private drawWarriorStanceBar(y: number, h: number): void {
    const until = Math.max(this.evasiveUntil, this.defensiveUntil)
    const frac = until > 0 ? Math.max(0, (until - now()) / WARRIOR_STANCE_MS) : 0
    if (frac <= 0) return
    const color = this.evasiveUntil > this.defensiveUntil ? DISCIPLINE_COLORS.evasive : DISCIPLINE_COLORS.defensive
    this.ctx.fillStyle = this.rgba(color, 0.65 + frac * 0.30)
    this.ctx.fillRect(0, y, Math.trunc(this.canvas.width * frac), h)
  }

  private drawStonestanceBar(y: number, h: number): void {
    const frac = this.stonestanceUntil > 0 ? Math.max(0, (this.stonestanceUntil - now()) / 12000) : 0
    if (frac <= 0) return
    const w = this.canvas.width
    const alpha = 0.65 + frac * 0.30
    this.ctx.fillStyle = `rgba(150,150,160,${alpha.toFixed(2)})`
    this.ctx.fillRect(0, y, Math.trunc(w * frac), h)
  }

  /** Header chip for a tracked discipline: solid block while the short
   *  active-buff window runs, then — instead of disappearing — a dimmer
   *  translucent block showing the remaining reuse/recast cooldown (mm:ss)
   *  until it's usable again. Returns the advanced buffX for the next chip,
   *  unchanged if this one drew nothing (discipline ready / never used). */
  private drawDisciplineChip(ctx: CanvasRenderingContext2D, buffX: number, name: string, color: string, until: number, readyAt: number): number {
    const t = now()
    let label: string; let dim: boolean
    if (until > 0 && t < until) {
      label = name; dim = false
    } else if (readyAt > t) {
      label = `${name} ${formatCooldown(readyAt - t)}`; dim = true
    } else {
      return buffX
    }
    ctx.font = '800 9px "Archivo", sans-serif'
    const lw = ctx.measureText(label).width + 10
    ctx.fillStyle = dim ? this.rgba(color, 0.35) : color
    ctx.fillRect(buffX, 8, lw, 16)
    ctx.fillStyle = dim ? this.rgba('#ffffff', 0.85) : '#000'
    ctx.textAlign = 'center'
    ctx.fillText(label, buffX + lw / 2, 20)
    ctx.textAlign = 'left'
    return buffX + lw + 4
  }

  /** Header chip for a running Evasive / Defensive. They last three minutes, so it also counts down the
   *  seconds in larger type. The name is shortened when the header is short of room. */
  private drawStanceChip(ctx: CanvasRenderingContext2D, buffX: number, name: string, color: string, until: number): number {
    const left = until - now()
    if (left <= 0) return buffX
    const secs = formatSeconds(left)
    const nameFont = '800 9px "Archivo", sans-serif', secsFont = '800 14px "Archivo", sans-serif'
    ctx.font = secsFont
    const sw = ctx.measureText('000s').width      // fixed, so the chips after it don't shift as it counts
    ctx.font = nameFont
    if (buffX + ctx.measureText(name).width + sw + 14 > this.canvas.width - 114) name = name.slice(0, 3)
    const nw = ctx.measureText(name).width, bw = nw + sw + 14
    ctx.fillStyle = color; ctx.fillRect(buffX, 8, bw, 16)
    ctx.fillStyle = '#000'
    ctx.fillText(name, buffX + 5, 20)
    ctx.font = secsFont
    ctx.fillText(secs, buffX + nw + 9, 21)
    return buffX + bw + 4
  }

  private drawHeader(): void {
    const ctx = this.ctx
    const w = this.canvas.width
    ctx.textBaseline = 'alphabetic'

    // Character name — bold condensed
    ctx.font = '800 15px "Archivo Narrow", "Archivo", sans-serif'
    ctx.fillStyle = HC.text
    let nx = 10
    // A very long name is cut short while the Evasive / Defensive countdown needs the space
    const nameEnd = Math.max(this.evasiveUntil, this.defensiveUntil) > now() ? w - 215 : w
    for (const ch of (this.charName || '—').toUpperCase()) {
      if (nx > nameEnd) break
      ctx.fillText(ch, nx, 20)
      nx += ctx.measureText(ch).width + 1.5
    }

    // Phase chip — start after the name, with a minimum gap
    const chipX = Math.max(86, Math.ceil(nx) + 8)
    const phase = this.inCombat ? 'COMBAT' : (this.gradeScreen || this.rogueSummaryScreen) ? 'RESULT' : 'IDLE'
    const color = phase === 'COMBAT' ? HC.combat : phase === 'RESULT' ? HC.result : HC.idle
    ctx.fillStyle = color
    ctx.fillRect(chipX, 8, 68, 16)
    ctx.font = '800 10px "Archivo", sans-serif'
    ctx.fillStyle = color === HC.result ? '#000' : '#fff'
    ctx.textAlign = 'center'
    ctx.fillText(phase, chipX + 34, 20)
    ctx.textAlign = 'left'

    // Rogue Mode indicator — sits right after the phase chip, before buff icons
    let afterPhaseX = chipX + 68 + 6
    if (this.cfg.ROGUE_MODE_ENABLED) {
      ctx.font = '800 9px "Archivo", sans-serif'
      const rw = ctx.measureText('ROG').width + 10
      ctx.fillStyle = '#ff4d4d'
      ctx.fillRect(afterPhaseX, 8, rw, 16)
      ctx.fillStyle = '#fff'
      ctx.textAlign = 'center'
      ctx.fillText('ROG', afterPhaseX + rw / 2, 20)
      ctx.textAlign = 'left'
      afterPhaseX += rw + 4
    }

    // Buff indicators (Avatar, Savagery)
    let buffX = afterPhaseX
    // First, so other chips can't push the countdown off its spot
    buffX = this.drawStanceChip(ctx, buffX, 'EVASIVE', DISCIPLINE_COLORS.evasive, this.evasiveUntil)
    buffX = this.drawStanceChip(ctx, buffX, 'DEFENSIVE', DISCIPLINE_COLORS.defensive, this.defensiveUntil)
    ctx.font = '800 9px "Archivo", sans-serif'
    if (this.avatarActive) {
      ctx.fillStyle = '#a855f7'
      ctx.fillRect(buffX, 8, 32, 16)
      ctx.fillStyle = '#fff'
      ctx.textAlign = 'center'
      ctx.fillText('AVT', buffX + 16, 20)
      ctx.textAlign = 'left'
      buffX += 36
    }
    if (this.savageryActive) {
      const label = this.savageryVariant === 'ferocity' ? 'FERO' : 'SAV'
      ctx.fillStyle = '#f97316'
      ctx.fillRect(buffX, 8, 32, 16)
      ctx.fillStyle = '#fff'
      ctx.textAlign = 'center'
      ctx.fillText(label, buffX + 16, 20)
      ctx.textAlign = 'left'
      buffX += 36
    }
    buffX = this.drawDisciplineChip(ctx, buffX, 'INNERFLAME', DISCIPLINE_COLORS.innerflame, this.innerflameUntil, 0)
    buffX = this.drawDisciplineChip(ctx, buffX, 'WHIRLWIND',  DISCIPLINE_COLORS.whirlwind, this.whirlwindUntil, 0)
    buffX = this.drawDisciplineChip(ctx, buffX, 'STONESTANCE', DISCIPLINE_COLORS.stonestance, this.stonestanceUntil, 0)
    // One shared cooldown chip, shown once no discipline's active window is running.
    if (now() >= Math.max(this.innerflameUntil, this.whirlwindUntil, this.stonestanceUntil, this.evasiveUntil, this.defensiveUntil)) {
      buffX = this.drawDisciplineChip(ctx, buffX, 'DISC', '#94a3b8', 0, this.discReadyAt)
    }
    buffX = this.drawDisciplineChip(ctx, buffX, 'MEND', MEND_COLOR, 0, this.mendReadyAt)

    // Stats right
    ctx.font = '800 15px "Archivo", sans-serif'
    ctx.fillStyle = HC.text
    ctx.textAlign = 'right'
    // Gives way when the chips need the room
    if (buffX < w - 108) ctx.fillText(`${this.cfg.PUNCH_INTERVAL.toFixed(2)}s`, w - 60, 20)
    ctx.fillStyle = this.hasteCalibrated && !this.disc ? '#ff9f44' : HC.accent
    ctx.fillText(`${this.cfg.HASTE_PCT.toFixed(0)}%`, w - 10, 20)
    ctx.textAlign = 'left'

    if (this.disc) return
    this.drawInnerflameBar(27, 3)
    this.drawWarriorStanceBar(27, 3)
    this.drawWhirlwindBar(24, 3)
    this.drawStonestanceBar(21, 3)
  }

  /** Small, independent top-right icon for Triple/Quadruple Attack procs — drawn
   *  under the haste% readout, deliberately outside the banners/wuProc stack so
   *  a Huge Round or Crit banner never overrides it. */
  private drawMultiAttackIcon(): void {
    const quad   = this.quadAttackFlash > 0
    const triple = !quad && this.tripleAttackFlash > 0
    if (!quad && !triple) return
    const ctx = this.ctx
    const w = this.canvas.width
    const a = Math.min(1, quad ? this.quadAttackFlash : this.tripleAttackFlash)
    const label = quad ? 'QUAD ATK' : 'TRIPLE ATK'
    const color = quad ? '#ff5050' : '#ff9f44'
    const y = 38
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle'
    ctx.font = '800 9px "Archivo", sans-serif'
    const tw = ctx.measureText(label).width
    const padX = 6, boxW = tw + padX * 2, boxH = 14
    ctx.fillStyle = this.rgba(color, 0.9 * a)
    ctx.fillRect(w - 10 - boxW, y - boxH / 2, boxW, boxH)
    ctx.fillStyle = this.rgba('#000', a)
    ctx.fillText(label, w - 10 - padX, y)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
  }

  private drawHighwayBox(): void {
    const ctx = this.ctx
    const w = this.canvas.width
    ctx.strokeStyle = HC.text; ctx.lineWidth = 2
    ctx.strokeRect(4, this.highwayY, w - 8, this.highwayH)
  }

  /** Computes the currently-active weave window box's geometry fresh, independent
   *  of whatever drawDynamicWeaveWindows() last rendered. Used by spawnWeaveExplosion()
   *  so the explosion can't go stale or silently no-op if the box wasn't (re)drawn
   *  on the exact frame before the hit arrived — it mirrors the same math the
   *  renderer uses for the k=0 / "current round" box, computed on demand. */
  private computeActiveWeaveBoxRect(t: number, lastFistTs = this.lastFistAttackTs): { x: number; y: number; w: number; h: number; swingTime: number } | null {
    const gliding = !this.rhythm.inCombat && t < this.postCombatGlideUntil
    if (!this.rhythm.inCombat && !gliding) return null
    const intervalMs = this.cfg.PUNCH_INTERVAL * 1000
    const offhandMs  = this.rhythm.effectiveOffhandDelay * 1000
    const weaveMs    = this.cfg.WEAVE_WINDOW_MS > 0
      ? this.cfg.WEAVE_WINDOW_MS
      : Math.max(50, (this.cfg.PUNCH_INTERVAL - this.rhythm.effectiveOffhandDelay) * 1000)

    const nextSwing = gliding
      ? (this.postCombatRoundOpen ? this.postCombatLastCrush + intervalMs : this.postCombatNextSwing)
      : (this.rhythm.roundOpen    ? this.rhythm.lastCrushTime + intervalMs : this.rhythm.nextSwingTime)
    if (nextSwing <= 0) return null

    let swingTime = nextSwing
    while (swingTime - intervalMs > t - intervalMs) swingTime -= intervalMs

    const safeEnd   = swingTime + weaveMs
    const windowEnd = swingTime + intervalMs

    let winStart = swingTime
    if (this.cfg.DYNAMIC_WEAVING && this.cfg.WEAVE_WINDOW_MS <= 0) {
      const offhandReadyTs = lastFistTs > 0 ? lastFistTs + offhandMs : 0
      const nextReady = offhandReadyTs > 0 ? offhandReadyTs : t - 1
      winStart = Math.max(swingTime, nextReady)
    }
    if (winStart >= windowEnd || winStart >= safeEnd) return null

    const hy = this.highwayY, hh = this.highwayH

    const [wx]  = this.projectAt(winStart, t)
    const [sfx] = this.projectAt(safeEnd,  t)
    return { x: wx, y: hy + 6, w: Math.max(3, sfx - wx), h: hh - 12, swingTime }
  }

  /** Fade multiplier (1 = fully visible, 0 = gone) for the currently-active weave
   *  box's fill/stroke. Resets to fully visible whenever `swingTime` changes (a new
   *  round's box), so an exploded box stays hidden only for the remainder of its own
   *  round rather than forever. */
  private weaveBoxFade(swingTime: number, t: number): number {
    if (this.weaveFadeAnchorSwingTime !== swingTime) {
      this.weaveFadeAnchorSwingTime = swingTime
      this.weaveBoxExplodeTs = 0
    }
    if (this.weaveBoxExplodeTs <= 0) return 1
    return Math.max(0, 1 - (t - this.weaveBoxExplodeTs) / HighContrastOverlay.WEAVE_FADE_MS)
  }

  private drawDynamicWeaveWindows(): void {
    const t = now()
    const gliding = !this.rhythm.inCombat && t < this.postCombatGlideUntil
    if (!this.rhythm.inCombat && !gliding) return
    const ctx = this.ctx
    const intervalMs = this.cfg.PUNCH_INTERVAL * 1000
    const offhandMs  = this.rhythm.effectiveOffhandDelay * 1000
    const weaveMs    = this.cfg.WEAVE_WINDOW_MS > 0
      ? this.cfg.WEAVE_WINDOW_MS
      : Math.max(50, (this.cfg.PUNCH_INTERVAL - this.rhythm.effectiveOffhandDelay) * 1000)

    const nextSwing = gliding
      ? (this.postCombatRoundOpen ? this.postCombatLastCrush + intervalMs : this.postCombatNextSwing)
      : (this.rhythm.roundOpen    ? this.rhythm.lastCrushTime + intervalMs : this.rhythm.nextSwingTime)
    if (nextSwing <= 0) return

    let firstSwing = nextSwing
    while (firstSwing - intervalMs > t - intervalMs) firstSwing -= intervalMs

    const offhandReadyTs = this.lastFistAttackTs > 0
      ? this.lastFistAttackTs + offhandMs
      : 0
    const nextReady  = offhandReadyTs > 0 ? offhandReadyTs : t - 1
    const orderSet   = this.lastFistAttackTs > 0

    const w = this.canvas.width
    const hy = this.highwayY, hh = this.highwayH
    ctx.save()
    ctx.beginPath()
    ctx.rect(5, hy, w - 10, hh)
    ctx.clip()

    // Static mode: draw green windows for all visible swings, no red zones
    if (!this.cfg.DYNAMIC_WEAVING) {
      for (let k = 0; k < 30; k++) {
        const swingTime = firstSwing + k * intervalMs
        const safeEnd   = swingTime + weaveMs
        const [sx]      = this.projectAt(swingTime, t)
        if (sx > w) break
        if (sx < -10) continue
        this.discPlate(sx - 3, hy + 2, 7, hh - 4, 0.6)
        ctx.fillStyle = `${HC.swingBar}0.85)`
        ctx.fillRect(sx - 2, hy + 2, 5, hh - 4)
        const [sfx] = this.projectAt(safeEnd, t)
        if (sfx > sx) {
          const gw = Math.max(3, sfx - sx)
          let fade = 1
          if (k === 0) fade = this.weaveBoxFade(swingTime, t)
          this.discPlate(sx, hy + 6, gw, hh - 12, fade)
          ctx.fillStyle   = `${HC.weaveFill}${0.85 * fade})`
          ctx.fillRect(sx, hy + 6, gw, hh - 12)
          ctx.strokeStyle = `${HC.weaveStrk}${1.0 * fade})`
          ctx.lineWidth = 1.5
          ctx.strokeRect(sx + 0.5, hy + 6.5, gw - 1, hh - 13)
        }
      }
      ctx.restore()
      return
    }

    // Orange markers: draw every visible swing so they fill the track.
    // Weave windows: draw the next eligible window + anticipated 2nd-round window.
    const [tzx] = this.hzCenter()   // swing target line — the discouraged (red) zone must not scroll past it
    let windowsDrawn = 0
    let projectedNextReady = nextReady  // projected offhand ready time for window lookahead

    for (let k = 0; k < 30; k++) {
      const swingTime = firstSwing + k * intervalMs
      const safeEnd   = swingTime + weaveMs    // deadline to punch and stay ready for next swing
      const windowEnd = swingTime + intervalMs  // full window extent = next mainhand swing
      const winStart  = this.cfg.WEAVE_WINDOW_MS > 0 ? swingTime : Math.max(swingTime, projectedNextReady)

      const [sx] = this.projectAt(swingTime, t)

      if (sx > w) break
      if (sx < -10) continue

      this.discPlate(sx - 3, hy + 2, 7, hh - 4, 0.6)
      ctx.fillStyle = `${HC.swingBar}0.85)`
      ctx.fillRect(sx - 2, hy + 2, 5, hh - 4)

      if (windowsDrawn < 2 && winStart < windowEnd) {
        const isAnticipated = windowsDrawn === 1
        if (isAnticipated) ctx.globalAlpha = 0.45

        const [wx  ] = this.projectAt(winStart,  t)
        const [sfx ] = this.projectAt(safeEnd,   t)
        const [wndx] = this.projectAt(windowEnd, t)
        const hasWait = projectedNextReady > swingTime

        // Wait zone
        if (hasWait) {
          const waitW = Math.max(0, wx - sx)
          if (waitW > 0) {
            ctx.fillStyle = 'rgba(80,100,180,0.28)'
            ctx.fillRect(sx, hy + 6, waitW, hh - 12)
          }
        }

        // Green safe zone (winStart → safeEnd)
        if (winStart < safeEnd) {
          const greenW = Math.max(3, sfx - wx)
          let fade = 1
          if (!isAnticipated) fade = this.weaveBoxFade(swingTime, t)
          this.discPlate(wx, hy + 6, greenW, hh - 12, fade)
          ctx.fillStyle   = `${HC.weaveFill}${0.85 * fade})`
          ctx.fillRect(wx, hy + 6, greenW, hh - 12)
          ctx.strokeStyle = `${HC.weaveStrk}${1.0 * fade})`
          ctx.lineWidth = 1.5
          ctx.strokeRect(wx + 0.5, hy + 6.5, greenW - 1, hh - 13)
        }

        // Discouraged zone (safeEnd → windowEnd) — clamped so it never scrolls
        // past the swing target once safeEnd itself has already passed it.
        if (orderSet && wndx > tzx) {
          const clampedSfx = Math.max(sfx, tzx)
          const discW = Math.max(2, wndx - clampedSfx)
          this.discPlate(clampedSfx, hy + 6, discW, hh - 12, 0.45)
          ctx.fillStyle   = 'rgba(200,40,20,0.30)'
          ctx.fillRect(clampedSfx, hy + 6, discW, hh - 12)
          ctx.strokeStyle = 'rgba(255,60,40,0.60)'
          ctx.lineWidth = 1.5
          ctx.strokeRect(clampedSfx + 0.5, hy + 6.5, discW - 1, hh - 13)
        }

        // Cyan ready-line
        if (hasWait && wx > sx && wx < sfx) {
          ctx.strokeStyle = 'rgba(80,220,255,0.95)'
          ctx.lineWidth = 2
          ctx.beginPath(); ctx.moveTo(wx, hy + 2); ctx.lineTo(wx, hy + hh - 2); ctx.stroke()
        }

        if (isAnticipated) ctx.globalAlpha = 1.0
        if (winStart < safeEnd) projectedNextReady = winStart + offhandMs
        windowsDrawn++
      }
    }
    ctx.restore()
  }

  /** Tumbling border fragments from spawnWeaveExplosion(), clipped to the runway
   *  track so they visually break apart on the highway rather than flying over
   *  the header/footer chrome. */
  private drawWeaveExplosion(): void {
    if (this.weaveShards.length === 0) return
    const ctx = this.ctx
    const w = this.canvas.width
    const hy = this.highwayY, hh = this.highwayH
    ctx.save()
    ctx.beginPath()
    ctx.rect(5, hy, w - 10, hh)
    ctx.clip()
    for (const s of this.weaveShards) {
      const a = Math.max(0, 1 - s.life / s.ttl)
      const fill   = s.kind === 'backstab' ? HC.backstabFill   : s.kind === 'evade' ? HC.evadeFill   : HC.weaveFill
      const stroke = s.kind === 'backstab' ? HC.backstabStroke : s.kind === 'evade' ? HC.evadeStroke : HC.weaveStrk
      ctx.save()
      ctx.translate(s.x, s.y)
      ctx.rotate(s.rot)
      ctx.fillStyle = `${fill}${a})`
      ctx.strokeStyle = `${stroke}${a})`
      ctx.lineWidth = 1
      ctx.fillRect(-s.size / 2, -s.size / 2, s.size, s.size)
      ctx.strokeRect(-s.size / 2, -s.size / 2, s.size, s.size)
      ctx.restore()
    }
    ctx.restore()
  }

  private drawHitZone(): void {
    const ctx = this.ctx
    const [hzx] = this.hzCenter()
    // Rogue mode reserves a band at the top of the highway for the evade/hide
    // strip (drawn separately in drawEvadeStrip()) — keep the marker below it
    // so it never visually overlaps/obscures that strip.
    const topOffset = (this.cfg.ROGUE_MODE_ENABLED && this.cfg.ROGUE_EVADE_TRACKING_ENABLED) ? EVADE_STRIP_H : 0
    const hy = this.highwayY + topOffset, hh = this.highwayH - topOffset
    const w = this.canvas.width

    // Thick yellow bar
    ctx.fillStyle = HC.accent
    ctx.fillRect(hzx - 2, hy, 4, hh)
    ctx.fillRect(hzx - 6, hy - 2, 12, 4)
    ctx.fillRect(hzx - 6, hy + hh - 2, 12, 4)

    // Flash burst across highway when a weave lands
    if (this.hitFlash > 0) {
      ctx.fillStyle = `rgba(255,238,0,${this.hitFlash * 0.25})`
      ctx.fillRect(4, hy, w - 8, hh)
      ctx.strokeStyle = `rgba(255,255,255,${this.hitFlash})`
      ctx.lineWidth = 2
      ctx.strokeRect(hzx - 6, hy + 2, 12, hh - 4)
    }
  }

  private drawMissChip(): void {
    if (this.missFlash <= 0 && this.dwNoRollFlash <= 0) return
    const ctx = this.ctx
    const hy = this.highwayY
    const [hzx] = this.hzCenter()
    // The DW no-roll chip takes the miss chip's place (a weave that never swung), wider for its longer label.
    const noRoll = this.dwNoRollFlash > 0
    const chipW = noRoll ? 76 : 52, chipH = 12
    const cx = hzx - chipW / 2
    const a = noRoll ? Math.min(1, this.dwNoRollFlash) : this.missFlash
    ctx.fillStyle = noRoll ? `rgba(70,40,0,${a})` : `${HC.missChip}${a})`
    ctx.fillRect(cx, hy - chipH - 2, chipW, chipH)
    ctx.font = '700 9px "Archivo", sans-serif'
    ctx.fillStyle = noRoll ? `rgba(255,160,0,${a})` : `${HC.missText}${a})`
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText(noRoll ? '— DW NO ROLL' : '— MISS', hzx, hy - chipH / 2 - 2)
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  }

  private drawClipWarn(): void {
    if (this.clipWarn <= 0) return
    const ctx = this.ctx
    const w = this.canvas.width
    const [hzx] = this.hzCenter()
    const hy = this.highwayY, hh = this.highwayH

    ctx.fillStyle = `${HC.clipWash}${this.clipWarn * 0.32})`
    ctx.fillRect(4, hy, w - 8, hh)
    ctx.strokeStyle = `rgba(255,60,60,${this.clipWarn})`
    ctx.lineWidth = 2
    ctx.strokeRect(4, hy, w - 8, hh)

    ctx.fillStyle = `${HC.clipChip}${this.clipWarn})`
    ctx.fillRect(hzx - 3, hy, 6, hh)
    ctx.fillRect(hzx - 7, hy - 2, 14, 4)
    ctx.fillRect(hzx - 7, hy + hh - 2, 14, 4)
    ctx.fillRect(w - 80, hy - 11, 70, 12)
    ctx.font = '800 9px "Archivo", sans-serif'
    ctx.fillStyle = '#000'
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText('CLIPPED', w - 45, hy - 5)
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  }

  private drawWuProc(): void {
    if (this.wuProcFlash <= 0) return
    const ctx = this.ctx
    const [hzx, hzy] = this.hzCenter()
    // Fade in fast, hold, then fade out — avoids an abrupt linear-decay pop-in.
    const a = Math.min(1, this.wuProcFlash * 2.5)
    const chipW = 92, chipH = 32
    const chipX = hzx - 16 - chipW
    const chipY = hzy - chipH / 2
    ctx.fillStyle = `rgba(40,30,0,${(a * 0.6).toFixed(2)})`
    ctx.fillRect(chipX, chipY, chipW, chipH)
    ctx.strokeStyle = `rgba(255,215,0,${(a * 0.8).toFixed(2)})`
    ctx.lineWidth = 1.5
    ctx.strokeRect(chipX, chipY, chipW, chipH)
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle'
    ctx.font = '700 13px "Archivo", sans-serif'
    ctx.fillStyle = `rgba(255,215,0,${a.toFixed(2)})`
    ctx.fillText(this.wuProcLabel, hzx - 24, hzy - 8)
    ctx.font = '700 12px "JetBrains Mono", monospace'
    ctx.fillStyle = `rgba(255,235,120,${a.toFixed(2)})`
    ctx.fillText(this.wuProcSub, hzx - 24, hzy + 8)
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  }

  private drawFooter(): void {
    const ctx = this.ctx
    const w = this.canvas.width, h = this.cfg.WINDOW_HEIGHT
    ctx.textBaseline = 'alphabetic'

    if (!this.disc) {
      this.drawInnerflameBar(h - 30, 3)
      this.drawWarriorStanceBar(h - 30, 3)
      this.drawWhirlwindBar(h - 33, 3)
      this.drawStonestanceBar(h - 36, 3)
    }
    const label = this.disc ? HC.text : HC.textDim

    // Left/center-aligned trio across the footer; 4th stat anchored right.
    ctx.textAlign = 'left'

    const rogue = this.cfg.ROGUE_MODE_ENABLED

    // Left stat — WEAVES, or BACKSTABS in Rogue Mode
    ctx.font = '600 9px "Archivo", sans-serif'
    ctx.fillStyle = label
    ctx.fillText(rogue ? 'BACKSTABS' : 'WEAVES', 10, h - 18)
    ctx.font = '800 15px "Archivo", sans-serif'
    ctx.fillStyle = HC.text
    const leftVal = rogue
      ? `${this.rogueBackstabHits}`
      : `${this.rhythm.inCombat ? this.rhythm.roundsWithWeave : 0}`
    ctx.fillText(leftVal, 10, h - 5)

    ctx.textAlign = 'center'

    // AC
    const targetAc = lookupMobAc(this.currentTarget)
    const acVal = targetAc === 'ambiguous' ? '--*' : targetAc !== undefined ? `${targetAc}` : '--'
    ctx.font = '600 9px "Archivo", sans-serif'
    ctx.fillStyle = label
    ctx.fillText('AC', w * (5 / 16), h - 18)
    ctx.font = '800 15px "Archivo", sans-serif'
    ctx.fillStyle = HC.text
    ctx.fillText(acVal, w * (5 / 16), h - 5)

    // NET DPS
    ctx.font = '600 9px "Archivo", sans-serif'
    ctx.fillStyle = label
    ctx.fillText('NET DPS', w * (9 / 16), h - 18)
    ctx.font = '800 15px "Archivo", sans-serif'
    ctx.fillStyle = HC.text
    ctx.fillText(`${this.dpsDisplayTotal}`, w * (9 / 16), h - 5)

    // Right stat — WEAVE DPS, or BACKSTAB DPS in Rogue Mode
    ctx.font = '600 9px "Archivo", sans-serif'
    ctx.fillStyle = label
    ctx.fillText(rogue ? 'BACKSTAB' : 'WEAVE', w * (7 / 8), h - 18)
    ctx.font = '800 15px "Archivo", sans-serif'
    ctx.fillStyle = rogue ? HC.hitZone : this.disc ? HC.text : HC.weaveDps
    ctx.fillText(rogue ? `${this.dpsDisplayFist}` : `+${this.dpsDisplayFist}`, w * (7 / 8), h - 5)
    ctx.textAlign = 'left'
  }

  private queueBigBanner(banner: Banner): void {
    if (this.banners.some(b => b.bigNumber !== undefined)) {
      this.bigBannerQueue.push(banner)
    } else {
      this.banners.push(banner)
    }
  }

  private wrapCache = new Map<string, string[]>()
  private wrapBannerText(text: string, maxW: number): string[] {
    const ctx = this.ctx
    // Banners are re-laid-out every frame while visible; the result only depends on text, width and font.
    const key = `${ctx.font}|${maxW}|${text}`
    const hit = this.wrapCache.get(key)
    if (hit) return hit
    if (this.wrapCache.size > 64) this.wrapCache.clear()
    const out: string[] = []
    this.wrapCache.set(key, out)
    for (const para of text.split('\n')) {
      let line = ''
      for (const word of para.split(' ')) {
        const test = line ? `${line} ${word}` : word
        if (line && ctx.measureText(test).width > maxW) {
          out.push(line)
          line = word
        } else {
          line = test
        }
      }
      out.push(line)
    }
    return out
  }

  private drawBanners(): void {
    const ctx = this.ctx
    const w = this.canvas.width
    let y = this.highwayY + 14
    const rogue = this.cfg.ROGUE_MODE_ENABLED
    if (rogue) {
      this.drawRogueNotices()
      if (this.cfg.ROGUE_EVADE_TRACKING_ENABLED) y += EVADE_STRIP_H
    }
    for (const b of this.banners) {
      if (rogue && !b.large) continue
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.font = b.large ? '800 22px "Archivo", sans-serif' : '800 11px "Archivo", sans-serif'
      ctx.fillStyle = this.rgba(b.color, b.alpha)
      const lineH = b.large ? 26 : 14
      for (const line of this.wrapBannerText(b.text, w - 24)) {
        ctx.fillText(line, w / 2, y)
        y += lineH
      }
      if (b.bigNumber) {
        ctx.font = '800 36px "Archivo Narrow", "Archivo", sans-serif'
        ctx.fillStyle = this.rgba(b.color, b.alpha)
        ctx.fillText(b.bigNumber, w / 2, y + 18)
        y += 42
      }
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
    }
  }

  // ── Rogue Mode ─────────────────────────────────────────────
  /** Projects a timestamp onto the highway scaled to the full (haste-adjusted)
   *  backstab cooldown, so the whole cooldown is visible crossing the track —
   *  independent of mainhand's PUNCH_INTERVAL-based speed/projectAt. */
  private rogueProjectAt(targetTime: number, t: number, speed: number): [number, number] {
    const vo = this.cfg.HIT_ZONE_VISUAL_OFFSET
    return [Math.trunc(this.hzX + vo + (targetTime - t) * speed), this.highwayY + this.highwayH / 2]
  }

  private drawRogueTrack(): void {
    const ctx = this.ctx
    const w = this.canvas.width
    const hy = this.highwayY, hh = this.highwayH
    ctx.strokeStyle = HC.text; ctx.lineWidth = 2
    ctx.strokeRect(4, hy, w - 8, hh)

    const bs = this.backstab
    const ready = bs.state === 'ready'
    const t = now()
    const windowMs = this.cfg.ROGUE_BACKSTAB_WINDOW_MS
    // Reserve a band at the top of the highway for the evade/hide strip (drawn
    // separately, after this) so the two tracks never visually overlap.
    const topOffset = this.cfg.ROGUE_EVADE_TRACKING_ENABLED ? EVADE_STRIP_H : 0
    // Scale the whole highway to the current (haste-adjusted) cooldown length,
    // so the next backstab's timing is visible across the full track, not just
    // a short lookahead — the window then keeps scrolling past the marker at
    // this same speed once it opens.
    const speed = this.runway / Math.max(1, bs.cooldownMsValue)

    ctx.save()
    ctx.beginPath()
    ctx.rect(6, hy + 2, w - 12, hh - 4)
    ctx.clip()

    if (bs.state === 'cooldown' || bs.state === 'ready') {
      const readyAt = bs.readyAtMs
      const boxEnd  = readyAt + windowMs
      const [sx] = this.rogueProjectAt(readyAt, t, speed)
      const [ex] = this.rogueProjectAt(boxEnd, t, speed)
      const bw = Math.max(3, ex - sx)
      ctx.fillStyle   = `${HC.backstabFill}0.9)`
      ctx.fillRect(sx, hy + 16 + topOffset, bw, hh - 32 - topOffset)
      ctx.strokeStyle = `${HC.backstabStroke}1.0)`
      ctx.lineWidth = 1.5
      ctx.strokeRect(sx + 0.5, hy + 16.5 + topOffset, bw - 1, hh - 33 - topOffset)
      ctx.fillStyle = `${HC.swingBar}1.0)`
      ctx.fillRect(sx - 1.5, hy + topOffset - 2, 4, hh - topOffset + 4)
    }
    // Brief white flash at the point of impact — decoupled from the box's own
    // opacity (see backstabFlashT comment) so it doesn't leave the box hidden
    // for the rest of the cooldown after it fires.
    if (this.backstabFlashRect) {
      const flashA = Math.max(0, 1 - (t - this.backstabFlashT) / HighContrastOverlay.WEAVE_FADE_MS)
      if (flashA > 0) {
        const r = this.backstabFlashRect
        ctx.fillStyle = `rgba(255,255,255,${0.65 * flashA})`
        ctx.fillRect(r.x, r.y, r.w, r.h)
      } else {
        this.backstabFlashRect = null
      }
    }
    ctx.restore()

    // Stationary yellow target marker, same look as mainhand swing tracking
    this.drawHitZone()

    const seconds = bs.remainingMs / 1000
    const label = ready ? 'BACKSTAB READY' : seconds.toFixed(1) + 'S'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = ready ? '800 14px "Archivo Narrow", "Archivo", sans-serif' : '800 16px "Archivo Narrow", "Archivo", sans-serif'
    ctx.fillStyle = ready ? HC.hitZone : HC.text
    // With the evade strip there is only one line left, shared with the messages (drawRogueNotices).
    const labelW = ctx.measureText(label).width
    this.rogueLabelEnd = this.rogueTextX + labelW
    if (topOffset) {
      ctx.textAlign = 'left'
      ctx.fillStyle = HC.bg; ctx.fillRect(this.rogueTextX - 3, hy + 4 + topOffset, labelW + 6, 16)
      ctx.fillStyle = ready ? HC.hitZone : HC.text
    }
    ctx.fillText(label, topOffset ? this.rogueTextX : w / 2, hy + 12 + topOffset)
    ctx.textAlign = 'left'
  }

  private rogueLabelEnd = 0

  /** Messages right of the countdown when the evade strip takes the first line, otherwise below it. */
  private drawRogueNotices(): void {
    const w = this.canvas.width, hy = this.highwayY, font = '"Archivo Narrow", "Archivo", sans-serif'
    if (this.cfg.ROGUE_EVADE_TRACKING_ENABLED) {
      this.drawNoticeRow([...this.rogueNotices(false), ...this.rogueNotices(true)],
        this.rogueLabelEnd + 14, w - 10, hy + 12 + EVADE_STRIP_H, 13, font, HC.bg)
      return
    }
    this.drawNoticeRow(this.rogueNotices(true), w / 2 + 60, w - 10, hy + 12, 15, font, HC.bg)
    this.drawNoticeRow(this.rogueNotices(false), this.rogueTextX, w - 10, hy + this.highwayH - 10, 13, font, HC.bg)
  }

  /** Evade/Hide cooldown strip — pinned to the top of the Rogue Mode highway,
   *  deliberately a different shape (fixed left-to-right fill bar, not a
   *  scrolling box) and color (cyan vs. backstab's red) from drawRogueTrack()
   *  so the two are never confused at a glance. Fixed-duration cooldown, not
   *  haste-scaled, so a simple fill fraction is all that's needed — there's no
   *  landing-timing precision to visualize like the backstab weave window.
   *  Turns solid green once ready, so "online again" reads at a glance, and
   *  stays green until the next Hide/Evade attempt consumes it. */
  private drawEvadeStrip(): void {
    const ctx = this.ctx
    const w = this.canvas.width
    const hy = this.highwayY
    const ev = this.evade
    const ready = ev.state === 'ready' || ev.state === 'idle'
    const t = now()

    ctx.save()
    ctx.beginPath()
    ctx.rect(0, hy, w, EVADE_STRIP_H)
    ctx.clip()

    ctx.fillStyle = HC.bg
    ctx.fillRect(0, hy, w, EVADE_STRIP_H)

    const pct = ev.progressPct
    const fill   = ready ? HC.evadeReadyFill   : HC.evadeFill
    const stroke = ready ? HC.evadeReadyStroke : HC.evadeStroke
    ctx.fillStyle = `${fill}${ready ? 1 : 0.6})`
    ctx.fillRect(0, hy, w * pct, EVADE_STRIP_H)
    ctx.strokeStyle = `${stroke}1)`
    ctx.lineWidth = 1.5
    ctx.strokeRect(0.5, hy + 0.5, w - 1, EVADE_STRIP_H - 1)

    // Brief white flash at the moment the ability is used — decoupled from the
    // strip's own opacity (see evadeFlashT comment) so it doesn't go dark for
    // the rest of the cooldown after it fires.
    const flashA = this.evadeFlashT > 0 ? Math.max(0, 1 - (t - this.evadeFlashT) / HighContrastOverlay.WEAVE_FADE_MS) : 0
    if (flashA > 0) {
      ctx.fillStyle = `rgba(255,255,255,${0.6 * flashA})`
      ctx.fillRect(0, hy, w, EVADE_STRIP_H)
    }

    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '800 10px "Archivo Narrow", "Archivo", sans-serif'
    ctx.fillStyle = ready ? '#00210f' : HC.text
    const seconds = ev.remainingMs / 1000
    const label = ready ? 'EVADE/HIDE READY' : `EVADE/HIDE ${seconds.toFixed(1)}S`
    ctx.fillText(label, w / 2, hy + EVADE_STRIP_H / 2)
    ctx.restore()
    ctx.textAlign = 'left'
  }

  private drawRogueSummaryScreen(rs: RogueSummaryScreen): void {
    const ctx = this.ctx
    const w = this.canvas.width, h = this.cfg.WINDOW_HEIGHT
    const a = rs.alpha
    if (a <= 0) return
    const r = rs.result
    ctx.fillStyle = `rgba(0,0,0,${a})`; ctx.fillRect(0, 0, w, h)

    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
    ctx.font = '700 10px "Archivo", sans-serif'
    ctx.fillStyle = this.rgba(HC.textDim, a)
    ctx.fillText((r.mobName || 'FIGHT COMPLETE').toUpperCase(), 16, h / 2 - 28, w - 32)

    ctx.font = '800 18px "Archivo Narrow", "Archivo", sans-serif'
    ctx.fillStyle = this.rgba(HC.text, a)
    ctx.fillText(`NET ${Math.round(r.netDps)} DPS`, 16, h / 2)

    ctx.font = '800 15px "Archivo Narrow", "Archivo", sans-serif'
    ctx.fillStyle = this.rgba(HC.hitZone, a)
    ctx.fillText(`BACKSTAB ${Math.round(r.backstabDps)} DPS`, 16, h / 2 + 24)

    ctx.font = '600 9px "Archivo", sans-serif'
    ctx.fillStyle = this.rgba(HC.textDim, a)
    ctx.fillText(`${r.hits} BACKSTABS LANDED`, SUMMARY_COL2, h / 2)
    ctx.fillText(`1S BURST: ${Math.round(r.bestOneSecondDamage).toLocaleString()}`, SUMMARY_COL2, h / 2 + 24)
  }

  private drawGradeScreen(gs: GradeScreen): void {
    const ctx = this.ctx
    const w = this.canvas.width, h = this.cfg.WINDOW_HEIGHT
    const a = gs.alpha
    if (a <= 0) return
    const g = gs.result
    ctx.fillStyle = `rgba(0,0,0,${a})`; ctx.fillRect(0, 0, w, h)

    const colors: Record<string,string> = { S:'#ffd700', A:'#78ff78', B:'#50b4ff', C:'#ffc850', D:'#c87850', F:'#b43c3c' }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.font = '800 56px "Archivo Narrow", "Archivo", sans-serif'
    ctx.fillStyle = this.rgba(colors[g.grade] || '#fff', a)
    ctx.fillText(g.grade, 48, h / 2)

    ctx.textAlign = 'left'
    const rowH = 18
    ctx.font = '800 14px "Archivo", sans-serif'
    ctx.fillStyle = this.rgba(HC.text, a)
    const weaved = (g as any).keystrokeGrading ? (g as any).keystrokeRoundsWeaved : (g as any).roundsWeaved
    const clipped = (g as any).weaveErrors ?? 0
    ctx.fillText(`${weaved}/${(g as any).totalRounds} WEAVES LANDED${clipped ? `  (${clipped} ERRORS)` : ''}`, 96, h / 2 - rowH)
    ctx.font = '600 12px "Archivo", sans-serif'
    ctx.fillText(`NET ${Math.round((g as any).totalDps ?? 0)} DPS`, 96, h / 2)
    ctx.fillStyle = this.rgba(HC.weaveDps, a)
    ctx.fillText(`+${Math.round(g.addedDps)} FROM WEAVING`, 96, h / 2 + rowH)

    ctx.fillStyle = this.rgba(HC.textDim, a)
    ctx.font = '600 10px "Archivo", sans-serif'
    const r = (g as any).avgReactionMs
    ctx.fillText(`${r != null ? Math.round(r) : '—'}MS REACT`, SUMMARY_COL2, h / 2)
    ctx.fillText(`1S BURST: ${Math.round((g as any).bestOneSecondDamage ?? 0).toLocaleString()}`, SUMMARY_COL2, h / 2 + rowH)

    ctx.textAlign = 'right'
    let copied = false
    if (this.copyFlash) {
      const age = now() - this.copyFlash.born
      const flashAlpha = age < 1400 ? 1 - Math.max(0, (age - 900) / 500) : 0
      if (flashAlpha > 0) {
        copied = true
        ctx.font = '700 10px "Archivo", sans-serif'
        ctx.fillStyle = this.rgba(this.copyFlash.color, a * flashAlpha)
        ctx.fillText(this.copyFlash.text, w - 10, h - 10)
      } else {
        this.copyFlash = null
      }
    }
    if (!copied) {
      ctx.font = '600 9px "Archivo", sans-serif'
      ctx.fillStyle = this.rgba(HC.accent, a)
      ctx.fillText('[ V ] COPY  ·  [ SPACE ] DISMISS', w - 10, h - 10)
    }
    ctx.textAlign = 'left'
  }

  private rgba(hex: string, a: number): string { return rgbaHex(hex, a) }
}

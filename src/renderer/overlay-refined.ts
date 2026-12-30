/**
 * Basketweaver overlay — REFINED ARCADE style.
 *
 * Drop-in replacement for src/renderer/overlay.ts. Renders the dark/rhythm-game
 * look with cleaner type, subtler grid, tighter header, soft-miss feedback,
 * and the existing harsh CLIPPED feedback when the player swings through a
 * weave window.
 *
 * Same public API as the existing Overlay class:
 *   new RefinedOverlay(canvas).start()
 *   overlay.handleGameEvent(ev)
 *   overlay.handleKey(key)
 *   overlay.toggleOrientation() / toggleHighContrast() / etc.
 */

import { DISCIPLINE_COLORS, MEND_COLOR, WARRIOR_STANCE_MS, formatCooldown, formatSeconds } from '../shared/discipline-timers'
import { lookupMobAc } from '../shared/mob-ac'
import { EVADE_STRIP_H, now, GradeScreen, RogueSummaryScreen, rgbaHex } from './overlay-anim'
import { OverlayCore } from './overlay-core'
import type { TankPalette } from './tank-panel'

const HEADER_H = 24
const FOOTER_H = 24
// Refined Arcade palette
const PAL = {
  bg:           '#0b0d17',
  highway:      '#10132a',
  headerFooter: '#0e1020',
  divider:      '#1a1e38',
  text:         '#d8dbf0',
  textDim:      '#8189a8',
  hitZone:      '#ffc828',
  hitFlash:     '#ffe678',
  weaveFill:    'rgba(90,235,150,',   // append "<a>)"
  weaveStroke:  'rgba(160,255,200,',
  backstabFill:   'rgba(220,40,40,',   // append "<a>)" — rogue-mode backstab weave window
  backstabStroke: 'rgba(255,90,70,',
  evadeFill:    'rgba(30,170,220,',   // append "<a>)" — rogue-mode evade/hide cooldown strip, kept visually distinct from backstab's red
  evadeStroke:  'rgba(120,225,255,',
  evadeText:    '#5ad4ff',
  evadeReadyFill:   'rgba(34,197,94,',    // append "<a>)" — evade/hide strip once off cooldown and ready to use
  evadeReadyStroke: 'rgba(134,239,172,',
  swingBar:     'rgba(255,140,30,',
  combat:       '#ff7d3b',
  result:       '#ffd700',
  idle:         '#596080',
  weaveText:    '#ff9d3b',
  missText:     'rgba(135,143,170,',
  clipText:     'rgba(255,140,140,',
  clipWash:     'rgba(255,60,60,',
  centerLine:   '#232a55',
}

/** Tanking Mode panel in the same colours: orange = swings / damage, green = good, backstab red = threat. */
const TANK: TankPalette = {
  bg: PAL.bg, track: PAL.highway, divider: PAL.divider, text: PAL.text, dim: PAL.textDim, hitLine: PAL.hitZone,
  font: '"JetBrains Mono", monospace', numFont: '"Space Grotesk", sans-serif', bannerFont: '"Inter", sans-serif',
  hit: 'rgba(255,125,59,', hitStroke: 'rgba(255,157,59,', swing: PAL.swingBar,
  cast: 'rgba(168,85,247,', castStroke: 'rgba(192,132,252,',
  good: PAL.weaveFill, goodStroke: PAL.weaveStroke,
  threat: PAL.backstabFill, threatStroke: PAL.backstabStroke,
  warn: PAL.swingBar, warnStroke: 'rgba(255,200,68,',
  results: { miss: PAL.textDim, dodge: PAL.evadeText, parry: '#8fa8ff', block: '#5aeb96', riposte: PAL.hitZone, magic: '#c084fc' },
}

const SUMMARY_COL2 = 240  // second column of the end-of-fight screens

interface Particle { x:number; y:number; vx:number; vy:number; life:number; ttl:number; size:number }

// ── Main class ────────────────────────────────────────────────
export class RefinedOverlay extends OverlayCore {
  constructor(canvas: HTMLCanvasElement) {
    super(canvas)
    this.computeLayout()
  }

  protected override extraAnimating(): boolean { return this.particles.length > 0 }
  protected override updateVisuals(dt: number): void {
    for (const p of this.particles) {
      p.life += dt; p.x += p.vx * dt; p.y += p.vy * dt
      p.vy += 360 * dt; p.vx *= Math.max(0, 1 - 2 * dt)
    }
    this.particles = this.particles.filter(p => p.life < p.ttl)
  }

  protected particles: Particle[] = []

  protected windowSize(): [number, number] {
    return [this.cfg.WINDOW_WIDTH, this.cfg.WINDOW_HEIGHT]
  }

  protected override computeLayout(): void {
    const [w, h] = this.windowSize()
    this.highwayY = HEADER_H
    this.highwayH = h - HEADER_H - FOOTER_H
    this.hzX = Math.max(10, Math.trunc(w * this.cfg.TARGET_POSITION_PCT / 100))
    this.runway = w - this.hzX - 8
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

  protected override spawnParticles(x: number, y: number): void {
    for (let i = 0; i < 10; i++) {
      const ang = Math.random() * Math.PI * 2
      const spd = 50 + Math.random() * 80
      this.particles.push({
        x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
        life: 0, ttl: 0.7 + Math.random() * 0.4, size: 1 + Math.random() * 2,
      })
    }
  }

  /** Weave-window "explode" animation — the green weave box's border breaks apart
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
    const r = { x: this.hzX + vo, y: hy + 14 + topOffset, w: bw, h: hh - 28 - topOffset }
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

    // Backgrounds
    ctx.fillStyle = PAL.bg; ctx.fillRect(0,0,w,this.tankOnly ? this.canvas.height : h)
    this.drawHeader()
    if (this.tankOnly) { this.drawStatusStrip(HEADER_H, TANK); this.drawIncoming(TANK); return }
    this.drawFooter()
    if (this.cfg.ROGUE_MODE_ENABLED) {
      this.drawRogueTrack()
      if (this.cfg.ROGUE_EVADE_TRACKING_ENABLED) this.drawEvadeStrip()
    } else {
      this.drawHighway()
      this.drawDynamicWeaveWindows()
      this.drawHitZone()
      this.drawOffhandSwingTimer()
    }
    this.drawParticles()
    this.drawWeaveExplosion()
    this.drawMissFlash()
    this.drawClipWarn()
    this.drawWuProc()
    this.drawMultiAttackIcon()
    this.drawNoLogNotice()
    this.drawBanners()
    if (this.gradeScreen) this.drawGradeScreen(this.gradeScreen)
    if (this.rogueSummaryScreen) this.drawRogueSummaryScreen(this.rogueSummaryScreen)
    this.drawIncoming(TANK)
  }

  private drawNoLogNotice(): void {
    if (this.rhythm.inCombat || this.gradeScreen || this.rogueInCombat || this.rogueSummaryScreen) return
    const t = now()
    const stale = this.logSelected && (t - this.lastLogActivityTs) > 15_000
    if (!this.logSelected || stale) {
      const line1 = this.logSelected ? 'Log not updating' : 'No log file selected'
      const line2 = this.logSelected ? 'Is EQ running?' : 'Right-click tray → Select Log'
      // Gentle pulse: 0→1→0 on a ~4s half-cycle
      const pulse = (1 + Math.sin(t / 2000 * Math.PI)) / 2
      const alpha = 0.15 + pulse * 0.30
      const ctx = this.ctx
      const w = this.canvas.width
      const cy = this.highwayY + this.highwayH / 2
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = '600 10px "JetBrains Mono", monospace'
      ctx.fillStyle = `rgba(160,168,210,${alpha.toFixed(3)})`
      ctx.fillText(line1, w / 2, cy - 7)
      ctx.font = '400 9px "JetBrains Mono", monospace'
      ctx.fillStyle = `rgba(130,138,180,${(alpha * 0.75).toFixed(3)})`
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

    ctx.fillStyle = 'rgba(14,16,30,0.55)'
    ctx.fillRect(0, barY, w, barH)

    if (this.lastFistAttackTs <= 0) return

    const elapsed  = (t - this.lastFistAttackTs) / 1000
    const fraction = Math.max(0, 1 - elapsed / offhandSec)
    if (fraction <= 0) return

    const barW = Math.max(1, Math.trunc(w * fraction))
    let color: string
    if (fraction > 0.5) {
      color = 'rgba(40,110,190,0.60)'
    } else if (fraction > 0.15) {
      color = 'rgba(60,175,240,0.75)'
    } else {
      color = 'rgba(100,235,255,0.90)'
    }

    ctx.fillStyle = color
    ctx.fillRect(0, barY, barW, barH)
  }

  private drawHighway(): void {
    const ctx = this.ctx
    const w = this.canvas.width
    const hy = this.highwayY, hh = this.highwayH
    ctx.fillStyle = PAL.highway; ctx.fillRect(0, hy, w, hh)
    this.drawDiscFill(hy, hh)

    // Subtle vertical scan grid
    ctx.strokeStyle = 'rgba(255,255,255,0.02)'; ctx.lineWidth = 1
    for (let x = 0; x < w; x += 24) {
      ctx.beginPath(); ctx.moveTo(x + 0.5, hy); ctx.lineTo(x + 0.5, hy + hh); ctx.stroke()
    }
    // Center line from hit zone outward
    ctx.strokeStyle = PAL.centerLine
    const cy = hy + hh / 2
    ctx.beginPath(); ctx.moveTo(this.hzX, cy); ctx.lineTo(w, cy); ctx.stroke()
  }

  /** Header chip for a tracked discipline: bright while the short active-buff
   *  window runs, then — instead of disappearing — switches to a dim chip
   *  showing the remaining reuse/recast cooldown (mm:ss) until it's usable
   *  again. Returns the advanced buffX for the next chip, unchanged if this
   *  one drew nothing (discipline ready / never used). */
  private drawDisciplineChip(ctx: CanvasRenderingContext2D, buffX: number, name: string, color: string, until: number, readyAt: number): number {
    const t = now()
    let label: string; let alpha: number
    if (until > 0 && t < until) {
      label = name; alpha = 0.22
    } else if (readyAt > t) {
      label = `${name} ${formatCooldown(readyAt - t)}`; alpha = 0.10
    } else {
      return buffX
    }
    const bw = ctx.measureText(label).width + 10
    this.chipPlate(buffX, bw)
    ctx.fillStyle = this.rgba(color, alpha)
    this.roundRect(buffX, 5, bw, 14, 7); ctx.fill()
    ctx.fillStyle = alpha < 0.22 ? this.rgba(color, 0.65) : color
    ctx.fillText(label, buffX + 5, 12)
    return buffX + bw + 4
  }

  /** Header chip for a running Evasive / Defensive. They last three minutes, so it also counts down the
   *  seconds in larger type. The name is shortened when the header is short of room. */
  private drawStanceChip(ctx: CanvasRenderingContext2D, buffX: number, name: string, color: string, until: number): number {
    const left = until - now()
    if (left <= 0) return buffX
    const secs = formatSeconds(left)
    const nameFont = '600 9px "JetBrains Mono", monospace', secsFont = '700 12px "JetBrains Mono", monospace'
    ctx.font = secsFont
    const sw = ctx.measureText('000s').width      // fixed, so the chips after it don't shift as it counts
    ctx.font = nameFont
    if (buffX + ctx.measureText(name).width + sw + 14 > this.canvas.width - 110) name = name.slice(0, 3)
    const nw = ctx.measureText(name).width, bw = nw + sw + 14
    this.chipPlate(buffX, bw)
    ctx.fillStyle = this.rgba(color, 0.22)
    this.roundRect(buffX, 5, bw, 14, 7); ctx.fill()
    ctx.fillStyle = color
    ctx.fillText(name, buffX + 5, 12)
    ctx.font = secsFont; ctx.fillStyle = '#ffffff'
    ctx.fillText(secs, buffX + nw + 9, 12)
    ctx.font = nameFont
    return buffX + bw + 4
  }

  /** Dark backing that keeps a header chip readable on the High Visibility Disciplines fill. */
  private chipPlate(x: number, w: number): void {
    if (!this.disc) return
    this.ctx.fillStyle = PAL.bg
    this.roundRect(x, 5, w, 14, 7); this.ctx.fill()
  }

  private drawInnerflameBar(y: number, h: number): void {
    const frac = this.innerflameUntil > 0 ? Math.max(0, (this.innerflameUntil - now()) / 12000) : 0
    if (frac <= 0) return
    const w = this.canvas.width
    const ctx = this.ctx
    const alpha = 0.55 + frac * 0.35
    ctx.fillStyle = `rgba(232,144,32,${alpha.toFixed(2)})`
    ctx.fillRect(0, y, Math.trunc(w * frac), h)
  }

  private drawWhirlwindBar(y: number, h: number): void {
    const frac = this.whirlwindUntil > 0 ? Math.max(0, (this.whirlwindUntil - now()) / 12000) : 0
    if (frac <= 0) return
    const w = this.canvas.width
    const ctx = this.ctx
    const alpha = 0.55 + frac * 0.35
    ctx.fillStyle = `rgba(192,132,252,${alpha.toFixed(2)})`
    ctx.fillRect(0, y, Math.trunc(w * frac), h)
  }

  /** Warrior Evasive / Defensive. Only one can be active, and never alongside a
   *  Monk discipline, so it shares Innerflame's row. */
  private drawWarriorStanceBar(y: number, h: number): void {
    const until = Math.max(this.evasiveUntil, this.defensiveUntil)
    const frac = until > 0 ? Math.max(0, (until - now()) / WARRIOR_STANCE_MS) : 0
    if (frac <= 0) return
    const color = this.evasiveUntil > this.defensiveUntil ? DISCIPLINE_COLORS.evasive : DISCIPLINE_COLORS.defensive
    this.ctx.fillStyle = this.rgba(color, 0.55 + frac * 0.35)
    this.ctx.fillRect(0, y, Math.trunc(this.canvas.width * frac), h)
  }

  private drawStonestanceBar(y: number, h: number): void {
    const frac = this.stonestanceUntil > 0 ? Math.max(0, (this.stonestanceUntil - now()) / 12000) : 0
    if (frac <= 0) return
    const w = this.canvas.width
    const ctx = this.ctx
    const alpha = 0.55 + frac * 0.35
    ctx.fillStyle = `rgba(150,150,160,${alpha.toFixed(2)})`
    ctx.fillRect(0, y, Math.trunc(w * frac), h)
  }

  private drawHeader(): void {
    const ctx = this.ctx
    const w = this.canvas.width
    ctx.fillStyle = PAL.headerFooter; ctx.fillRect(0, 0, w, HEADER_H)
    this.drawDiscFill(0, HEADER_H)
    ctx.fillStyle = PAL.divider;      ctx.fillRect(0, HEADER_H - 1, w, 1)
    if (!this.disc) {
      this.drawInnerflameBar(HEADER_H - 2, 2)
      this.drawWarriorStanceBar(HEADER_H - 2, 2)
      this.drawWhirlwindBar(HEADER_H - 4, 2)
      this.drawStonestanceBar(HEADER_H - 6, 2)
    }

    ctx.font = '600 12px "Inter", sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = PAL.text
    ctx.fillText(this.charName || '—', 10, HEADER_H / 2)

    // Phase pill — start after the name, with a minimum gap
    const nameW = ctx.measureText(this.charName || '—').width
    const pillX = Math.max(58, Math.ceil(nameW) + 18)

    const phase = this.inCombat
      ? (this.fistOnlyMode && !this.tankOnly ? 'WAITING' : 'COMBAT')
      : (this.gradeScreen || this.rogueSummaryScreen) ? 'RESULT' : 'IDLE'
    const color = phase === 'COMBAT' ? PAL.combat
      : phase === 'WAITING'  ? '#38bdf8'
      : phase === 'RESULT' ? PAL.result : PAL.idle
    ctx.font = '600 9px "JetBrains Mono", monospace'
    const pw = ctx.measureText(phase).width + 12
    this.chipPlate(pillX, pw)
    ctx.fillStyle = this.rgba(color, 0.15)
    this.roundRect(pillX, 5, pw, 14, 7); ctx.fill()
    ctx.fillStyle = color
    ctx.fillText(phase, pillX + 6, 12)

    // Rogue Mode indicator — sits right after the phase pill, before buff icons
    let afterPhaseX = pillX + pw + 5
    if (this.cfg.ROGUE_MODE_ENABLED) {
      const rogLabel = 'ROG'
      const rw = ctx.measureText(rogLabel).width + 10
      this.chipPlate(afterPhaseX, rw)
      ctx.fillStyle = this.rgba('#ff4d4d', 0.18)
      this.roundRect(afterPhaseX, 5, rw, 14, 7); ctx.fill()
      ctx.fillStyle = '#ff4d4d'
      ctx.fillText(rogLabel, afterPhaseX + 5, 12)
      afterPhaseX += rw + 4
    }

    // Buff indicators (Avatar, Savagery)
    let buffX = afterPhaseX
    // First, so other chips can't push the countdown off its spot
    buffX = this.drawStanceChip(ctx, buffX, 'EVASIVE', DISCIPLINE_COLORS.evasive, this.evasiveUntil)
    buffX = this.drawStanceChip(ctx, buffX, 'DEFENSIVE', DISCIPLINE_COLORS.defensive, this.defensiveUntil)
    ctx.font = '600 9px "JetBrains Mono", monospace'
    if (this.avatarActive) {
      const bw = ctx.measureText('AVT').width + 10
      this.chipPlate(buffX, bw)
      ctx.fillStyle = this.rgba('#a855f7', 0.18)
      this.roundRect(buffX, 5, bw, 14, 7); ctx.fill()
      ctx.fillStyle = '#a855f7'
      ctx.fillText('AVT', buffX + 5, 12)
      buffX += bw + 4
    }
    if (this.savageryActive) {
      const label = this.savageryVariant === 'ferocity' ? 'FERO' : 'SAV'
      const bw = ctx.measureText(label).width + 10
      this.chipPlate(buffX, bw)
      ctx.fillStyle = this.rgba('#f97316', 0.18)
      this.roundRect(buffX, 5, bw, 14, 7); ctx.fill()
      ctx.fillStyle = '#f97316'
      ctx.fillText(label, buffX + 5, 12)
      buffX += bw + 4
    }
    buffX = this.drawDisciplineChip(ctx, buffX, 'INNERFLAME', DISCIPLINE_COLORS.innerflame, this.innerflameUntil, 0)
    buffX = this.drawDisciplineChip(ctx, buffX, 'WHIRLWIND',  DISCIPLINE_COLORS.whirlwind, this.whirlwindUntil, 0)
    buffX = this.drawDisciplineChip(ctx, buffX, 'STONESTANCE', DISCIPLINE_COLORS.stonestance, this.stonestanceUntil, 0)
    // One shared cooldown chip, shown once no discipline's active window is running.
    if (now() >= Math.max(this.innerflameUntil, this.whirlwindUntil, this.stonestanceUntil, this.evasiveUntil, this.defensiveUntil)) {
      buffX = this.drawDisciplineChip(ctx, buffX, 'DISC', '#94a3b8', 0, this.discReadyAt)
    }
    buffX = this.drawDisciplineChip(ctx, buffX, 'MEND', MEND_COLOR, 0, this.mendReadyAt)

    // Right-side
    ctx.textAlign = 'right'
    ctx.font = '600 11px "JetBrains Mono", monospace'
    ctx.fillStyle = PAL.text
    // Gives way when the chips need the room
    if (buffX < w - 105) ctx.fillText(`${this.cfg.PUNCH_INTERVAL.toFixed(2)}s`, w - 70, HEADER_H / 2)
    ctx.font = '500 10px "JetBrains Mono", monospace'
    ctx.fillStyle = this.hasteCalibrated ? '#ffc844' : this.disc ? PAL.text : PAL.textDim
    ctx.fillText(`${this.cfg.HASTE_PCT.toFixed(0)}%`, w - 10, HEADER_H / 2)
    ctx.textAlign = 'left'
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
    const color = quad ? '#ff5050' : '#ff8c3c'
    const y = HEADER_H + 14
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle'
    ctx.font = '700 9px "JetBrains Mono", monospace'
    const tw = ctx.measureText(label).width
    const padX = 6, boxW = tw + padX * 2, boxH = 14
    ctx.fillStyle = this.rgba(color, 0.22 * a)
    this.roundRect(w - 10 - boxW, y - boxH / 2, boxW, boxH, 7); ctx.fill()
    ctx.fillStyle = this.rgba(color, a)
    ctx.fillText(label, w - 10 - padX, y)
    ctx.textAlign = 'left'
  }

  /** Draws a "LABEL  value" pair as one unit centered on centerX, at footer baseline fy. */
  private drawFooterStat(centerX: number, fy: number, label: string, value: string, valueColor: string): void {
    const ctx = this.ctx
    ctx.font = '600 11px "JetBrains Mono", monospace'
    const valueW = ctx.measureText(value).width
    ctx.font = '500 9px "JetBrains Mono", monospace'
    const labelW = ctx.measureText(label).width
    this.drawFooterStatAt(centerX - (labelW + 6 + valueW) / 2, fy, label, value, valueColor)
  }

  /** Draws a "LABEL  value" pair left-anchored at x, at footer baseline fy. */
  private drawFooterStatAt(x: number, fy: number, label: string, value: string, valueColor: string): void {
    const ctx = this.ctx
    ctx.textAlign = 'left'
    ctx.font = '500 9px "JetBrains Mono", monospace'
    ctx.fillStyle = this.disc ? PAL.text : PAL.textDim
    ctx.fillText(label, x, fy)
    const labelW = ctx.measureText(label).width
    ctx.font = '600 11px "JetBrains Mono", monospace'
    ctx.fillStyle = valueColor
    ctx.fillText(value, x + labelW + 6, fy)
  }

  private drawFooter(): void {
    const ctx = this.ctx
    const w = this.canvas.width, h = this.cfg.WINDOW_HEIGHT
    ctx.fillStyle = PAL.headerFooter; ctx.fillRect(0, h - FOOTER_H, w, FOOTER_H)
    this.drawDiscFill(h - FOOTER_H, FOOTER_H)
    ctx.fillStyle = PAL.divider;      ctx.fillRect(0, h - FOOTER_H, w, 1)
    if (!this.disc) {
      this.drawInnerflameBar(h - FOOTER_H, 2)
      this.drawWarriorStanceBar(h - FOOTER_H, 2)
      this.drawWhirlwindBar(h - FOOTER_H + 2, 2)
      this.drawStonestanceBar(h - FOOTER_H + 4, 2)
    }
    ctx.textBaseline = 'middle'

    const fy = h - FOOTER_H / 2

    // Four categories centered in four equal columns, evenly spaced across the footer.
    const targetAc = lookupMobAc(this.currentTarget)
    const acVal = targetAc === 'ambiguous' ? '--*' : targetAc !== undefined ? `${targetAc}` : '--'

    if (this.cfg.ROGUE_MODE_ENABLED) {
      // BACKSTABS, AC, NET DPS, BACKSTAB DPS
      this.drawFooterStatAt(10, fy, 'BACKSTABS', `${this.rogueBackstabHits}`, PAL.text)
      this.drawFooterStat(w * (5 / 16), fy, 'AC', acVal, PAL.text)
      this.drawFooterStat(w * (9 / 16), fy, 'NET DPS', `${this.dpsDisplayTotal}`, PAL.text)
      this.drawFooterStat(w * (7 / 8), fy, 'BACKSTAB DPS', `${this.dpsDisplayFist}`, PAL.hitZone)
    } else {
      // WEAVES, AC, NET DPS, WEAVED DPS
      this.drawFooterStatAt(10, fy, 'WEAVES',
        `${this.rhythm.inCombat ? this.rhythm.roundsWithWeave : 0}`, PAL.text)
      this.drawFooterStat(w * (5 / 16), fy, 'AC', acVal, PAL.text)
      this.drawFooterStat(w * (9 / 16), fy, 'NET DPS', `${this.dpsDisplayTotal}`, PAL.text)
      this.drawFooterStat(w * (7 / 8), fy, 'WEAVED DPS', `+${this.dpsDisplayFist}`, this.disc ? PAL.text : PAL.weaveText)
    }

    ctx.textAlign = 'left'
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
    return { x: wx, y: hy + 10, w: Math.max(3, sfx - wx), h: hh - 20, swingTime }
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
    return Math.max(0, 1 - (t - this.weaveBoxExplodeTs) / RefinedOverlay.WEAVE_FADE_MS)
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
    if (nextSwing <= 0) return   // no reference yet (very start of combat)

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
        this.discPlate(sx - 2.5, hy, 6, hh, 0.6)
        ctx.fillStyle = `${PAL.swingBar}0.75)`
        ctx.fillRect(sx - 1.5, hy - 4, 4, hh + 8)
        const [sfx] = this.projectAt(safeEnd, t)
        if (sfx > sx) {
          const gw = Math.max(3, sfx - sx)
          let fade = 1
          if (k === 0) fade = this.weaveBoxFade(swingTime, t)
          this.discPlate(sx, hy + 10, gw, hh - 20, fade)
          ctx.fillStyle   = `${PAL.weaveFill}${0.85 * fade})`
          ctx.fillRect(sx, hy + 10, gw, hh - 20)
          ctx.strokeStyle = `${PAL.weaveStroke}${1.0 * fade})`
          ctx.lineWidth = 1.25
          ctx.strokeRect(sx + 0.5, hy + 10.5, gw - 1, hh - 21)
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

      if (sx > w + 30) break
      if (sx < this.hzX - w) continue

      this.discPlate(sx - 2.5, hy, 6, hh, 0.6)
      ctx.fillStyle = `${PAL.swingBar}0.75)`
      ctx.fillRect(sx - 1.5, hy - 4, 4, hh + 8)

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
            ctx.fillStyle = 'rgba(100,120,180,0.22)'
            ctx.fillRect(sx, hy + 10, waitW, hh - 20)
          }
        }

        // Green safe zone (winStart → safeEnd)
        if (winStart < safeEnd) {
          const greenW = Math.max(3, sfx - wx)
          let fade = 1
          if (!isAnticipated) fade = this.weaveBoxFade(swingTime, t)
          this.discPlate(wx, hy + 10, greenW, hh - 20, fade)
          ctx.fillStyle   = `${PAL.weaveFill}${0.85 * fade})`
          ctx.fillRect(wx, hy + 10, greenW, hh - 20)
          ctx.strokeStyle = `${PAL.weaveStroke}${1.0 * fade})`
          ctx.lineWidth = 1.25
          ctx.strokeRect(wx + 0.5, hy + 10.5, greenW - 1, hh - 21)
        }

        // Discouraged zone (safeEnd → windowEnd) — clamped so it never scrolls
        // past the swing target once safeEnd itself has already passed it.
        if (orderSet && wndx > tzx) {
          const clampedSfx = Math.max(sfx, tzx)
          const discW = Math.max(2, wndx - clampedSfx)
          this.discPlate(clampedSfx, hy + 10, discW, hh - 20, 0.45)
          ctx.fillStyle   = 'rgba(140,30,20,0.22)'
          ctx.fillRect(clampedSfx, hy + 10, discW, hh - 20)
          ctx.strokeStyle = 'rgba(200,50,30,0.45)'
          ctx.lineWidth = 1.25
          ctx.strokeRect(clampedSfx + 0.5, hy + 10.5, discW - 1, hh - 21)
        }

        // Cyan ready-line
        if (hasWait && wx > sx && wx < sfx) {
          ctx.strokeStyle = 'rgba(80,210,255,0.90)'
          ctx.lineWidth = 1.5
          ctx.beginPath(); ctx.moveTo(wx, hy + 6); ctx.lineTo(wx, hy + hh - 6); ctx.stroke()
        }

        if (isAnticipated) ctx.globalAlpha = 1.0
        if (winStart < safeEnd) projectedNextReady = winStart + offhandMs
        windowsDrawn++
      }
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
    const flash = this.hitFlash

    // Sweep flash across highway
    if (flash > 0) {
      ctx.fillStyle = this.rgba(PAL.hitFlash, flash * 0.18)
      ctx.fillRect(hzx, hy + 6, this.runway, hh - 12)
    }
    // Yellow vertical bar with end caps
    ctx.strokeStyle = flash > 0 ? this.rgba(PAL.hitFlash, 0.85 + flash * 0.15) : PAL.hitZone
    ctx.lineWidth = flash > 0 ? 3 : 2
    ctx.beginPath(); ctx.moveTo(hzx, hy + 4); ctx.lineTo(hzx, hy + hh - 4); ctx.stroke()
    ctx.fillStyle = flash > 0 ? PAL.hitFlash : PAL.hitZone
    ctx.fillRect(hzx - 5, hy + 2, 10, 3)
    ctx.fillRect(hzx - 5, hy + hh - 5, 10, 3)
  }

  private drawParticles(): void {
    const ctx = this.ctx
    for (const p of this.particles) {
      const a = Math.max(0, 1 - p.life / p.ttl)
      ctx.fillStyle = this.rgba('#ffd700', a)
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill()
    }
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
      const fill   = s.kind === 'backstab' ? PAL.backstabFill   : s.kind === 'evade' ? PAL.evadeFill   : PAL.weaveFill
      const stroke = s.kind === 'backstab' ? PAL.backstabStroke : s.kind === 'evade' ? PAL.evadeStroke : PAL.weaveStroke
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

  private drawMissFlash(): void {
    if (this.missFlash <= 0 && this.dwNoRollFlash <= 0) return
    const ctx = this.ctx
    const [hzx] = this.hzCenter()
    const hy = this.highwayY
    ctx.font = '600 9px "JetBrains Mono", monospace'
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    if (this.missFlash > 0) {
      ctx.fillStyle = `${PAL.missText}${this.missFlash})`
      ctx.fillText('— missed', hzx + 32, hy + 12)
    }
    if (this.dwNoRollFlash > 0) {
      // Same spot as the miss text: a DW no-roll is a weave that never swung.
      ctx.fillStyle = `rgba(255,160,0,${Math.min(1, this.dwNoRollFlash)})`
      ctx.fillText('— DW no roll', hzx + 32, hy + 12)
    }
    ctx.textAlign = 'left'
  }

  private drawClipWarn(): void {
    if (this.clipWarn <= 0) return
    const ctx = this.ctx
    const [hzx, hzy] = this.hzCenter()
    const hy = this.highwayY, hh = this.highwayH
    const w = this.canvas.width
    // Red wash
    ctx.fillStyle = `${PAL.clipWash}${this.clipWarn * 0.28})`
    ctx.fillRect(0, hy, w, hh)
    // Strobe on hit-zone bar
    ctx.strokeStyle = `rgba(255,80,80,${this.clipWarn})`
    ctx.lineWidth = 3
    ctx.beginPath(); ctx.moveTo(hzx, hy + 4); ctx.lineTo(hzx, hy + hh - 4); ctx.stroke()
    // Expanding ring
    ctx.strokeStyle = `rgba(255,80,80,${this.clipWarn * 0.7})`
    ctx.lineWidth = 1.5
    const rr = 6 + (1 - this.clipWarn) * 26
    ctx.beginPath(); ctx.arc(hzx, hzy, rr, 0, Math.PI * 2); ctx.stroke()
    // Tag
    ctx.font = '700 10px "JetBrains Mono", monospace'
    ctx.fillStyle = `${PAL.clipText}${this.clipWarn})`
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText('CLIPPED', hzx + 36, hy + 14)
    ctx.textAlign = 'left'
  }

  private drawWuProc(): void {
    if (this.wuProcFlash <= 0) return
    const ctx = this.ctx
    const [hzx, hzy] = this.hzCenter()
    // Fade in fast, hold, then fade out — avoids an abrupt linear-decay pop-in.
    const a = Math.min(1, this.wuProcFlash * 2.5)
    const chipW = 86, chipH = 30
    const chipX = hzx - 12 - chipW
    const chipY = hzy - chipH / 2
    ctx.fillStyle = `rgba(40,30,0,${(a * 0.55).toFixed(2)})`
    this.roundRect(chipX, chipY, chipW, chipH, 6); ctx.fill()
    ctx.strokeStyle = `rgba(255,215,0,${(a * 0.7).toFixed(2)})`
    ctx.lineWidth = 1.5
    this.roundRect(chipX, chipY, chipW, chipH, 6); ctx.stroke()
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle'
    ctx.font = '700 13px "JetBrains Mono", monospace'
    ctx.fillStyle = `rgba(255,215,0,${a.toFixed(2)})`
    ctx.fillText(this.wuProcLabel, hzx - 20, hzy - 8)
    ctx.font = '700 12px "JetBrains Mono", monospace'
    ctx.fillStyle = `rgba(255,235,120,${a.toFixed(2)})`
    ctx.fillText(this.wuProcSub, hzx - 20, hzy + 8)
    ctx.textAlign = 'left'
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
    let y = HEADER_H + 6
    const rogue = this.cfg.ROGUE_MODE_ENABLED
    if (rogue) {
      this.drawRogueNotices()
      if (this.cfg.ROGUE_EVADE_TRACKING_ENABLED) y += EVADE_STRIP_H + 8
    }
    for (const b of this.banners) {
      if (rogue && !b.large) continue
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.font = b.large ? '700 22px "Inter", sans-serif' : '500 11px "Inter", sans-serif'
      ctx.fillStyle = this.rgba(b.color, b.alpha)
      const lineH = b.large ? 26 : 14
      for (const line of this.wrapBannerText(b.text, w - 24)) {
        ctx.fillText(line, w / 2, y)
        y += lineH
      }
      if (b.bigNumber) {
        ctx.font = '700 34px "Space Grotesk", sans-serif'
        ctx.fillStyle = this.rgba(b.color, b.alpha)
        ctx.fillText(b.bigNumber, w / 2, y + 17)
        y += 40
      }
      ctx.textAlign = 'left'
    }
  }

  private drawGradeScreen(gs: GradeScreen): void {
    const ctx = this.ctx
    const w = this.canvas.width, h = this.cfg.WINDOW_HEIGHT
    const a = gs.alpha
    if (a <= 0) return
    const g = gs.result
    ctx.fillStyle = this.rgba('#0a0c16', a); ctx.fillRect(0, 0, w, h)
    const colors: Record<string,string> = { S:'#ffd700', A:'#78ff78', B:'#50b4ff', C:'#ffc850', D:'#c87850', F:'#b43c3c' }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.font = '700 48px "Space Grotesk", sans-serif'
    ctx.fillStyle = this.rgba(colors[g.grade] || '#fff', a)
    ctx.fillText(g.grade, 48, h / 2)

    ctx.textAlign = 'left'
    const rowH = 18
    ctx.font = '600 12px "JetBrains Mono", monospace'
    ctx.fillStyle = this.rgba(PAL.text, a)
    const weaved = (g as any).keystrokeGrading ? (g as any).keystrokeRoundsWeaved : (g as any).roundsWeaved
    const clipped = (g as any).weaveErrors ?? 0
    ctx.fillText(`${weaved}/${(g as any).totalRounds} weaves landed${clipped ? `  (${clipped} errors)` : ''}`, 96, h / 2 - rowH)
    ctx.font = '500 11px "JetBrains Mono", monospace'
    ctx.fillText(`net ${Math.round((g as any).totalDps ?? 0)} dps`, 96, h / 2)
    ctx.fillStyle = this.rgba(PAL.weaveText, a)
    ctx.fillText(`+${Math.round(g.addedDps)} from weaving`, 96, h / 2 + rowH)

    ctx.fillStyle = this.rgba(PAL.textDim, a)
    ctx.font = '500 10px "JetBrains Mono", monospace'
    const r = (g as any).avgReactionMs
    ctx.fillText(`${r != null ? Math.round(r) : '—'}ms react`, SUMMARY_COL2, h / 2)
    ctx.fillText(`1s burst: ${Math.round((g as any).bestOneSecondDamage ?? 0).toLocaleString()}`, SUMMARY_COL2, h / 2 + rowH)

    ctx.textAlign = 'right'
    let copied = false
    if (this.copyFlash) {
      const age = now() - this.copyFlash.born
      const flashAlpha = age < 1400 ? 1 - Math.max(0, (age - 900) / 500) : 0
      if (flashAlpha > 0) {
        copied = true
        ctx.font = '600 10px "JetBrains Mono", monospace'
        ctx.fillStyle = this.rgba(this.copyFlash.color, a * flashAlpha)
        ctx.fillText(this.copyFlash.text, w - 10, h - 10)
      } else {
        this.copyFlash = null
      }
    }
    if (!copied) {
      ctx.font = '500 9px "JetBrains Mono", monospace'
      ctx.fillStyle = this.rgba(PAL.textDim, a)
      ctx.fillText('[ V ] copy  ·  [ space ] dismiss', w - 10, h - 10)
    }
    ctx.textAlign = 'left'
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
    ctx.fillStyle = PAL.highway; ctx.fillRect(0, hy, w, hh)
    this.drawDiscFill(hy, hh)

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
    ctx.rect(5, hy, w - 10, hh)
    ctx.clip()

    if (bs.state === 'cooldown' || bs.state === 'ready') {
      const readyAt = bs.readyAtMs
      const boxEnd  = readyAt + windowMs
      const [sx] = this.rogueProjectAt(readyAt, t, speed)
      const [ex] = this.rogueProjectAt(boxEnd, t, speed)
      const bw = Math.max(3, ex - sx)
      ctx.fillStyle   = `${PAL.backstabFill}0.85)`
      ctx.fillRect(sx, hy + 14 + topOffset, bw, hh - 28 - topOffset)
      ctx.strokeStyle = `${PAL.backstabStroke}1.0)`
      ctx.lineWidth = 1.25
      ctx.strokeRect(sx + 0.5, hy + 14.5 + topOffset, bw - 1, hh - 29 - topOffset)
      ctx.fillStyle = `${PAL.swingBar}0.9)`
      ctx.fillRect(sx - 1.5, hy + topOffset - 4, 4, hh - topOffset + 8)
    }
    // Brief white flash at the point of impact — decoupled from the box's own
    // opacity (see backstabFlashT comment) so it doesn't leave the box hidden
    // for the rest of the cooldown after it fires.
    if (this.backstabFlashRect) {
      const flashA = Math.max(0, 1 - (t - this.backstabFlashT) / RefinedOverlay.WEAVE_FADE_MS)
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

    // Countdown / status text — kept small so it doesn't fight the track visuals
    const seconds = bs.remainingMs / 1000
    const label = ready ? 'BACKSTAB READY' : seconds.toFixed(1) + 's'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = ready ? '700 14px "Space Grotesk", sans-serif' : '700 16px "Space Grotesk", sans-serif'
    ctx.fillStyle = ready ? PAL.hitZone : PAL.text
    ctx.fillText(label, w / 2, hy + 10 + topOffset)
    ctx.textAlign = 'left'
  }

  /** Hit numbers to the right of the countdown, other messages on the line below it. */
  private drawRogueNotices(): void {
    const w = this.canvas.width
    const topOffset = this.cfg.ROGUE_EVADE_TRACKING_ENABLED ? EVADE_STRIP_H : 0
    this.drawNoticeRow(this.rogueNotices(true), w / 2 + 66, w - 8, this.highwayY + 11 + topOffset, 16, '"Space Grotesk", sans-serif', PAL.highway)
    this.drawNoticeRow(this.rogueNotices(false), this.rogueTextX, w - 10, this.highwayY + this.highwayH - 10, 12, '"Inter", sans-serif', PAL.highway)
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

    ctx.fillStyle = PAL.headerFooter
    ctx.fillRect(0, hy, w, EVADE_STRIP_H)

    const pct = ev.progressPct
    const fill   = ready ? PAL.evadeReadyFill   : PAL.evadeFill
    const stroke = ready ? PAL.evadeReadyStroke : PAL.evadeStroke
    ctx.fillStyle = `${fill}${ready ? 1 : 0.55})`
    ctx.fillRect(0, hy, w * pct, EVADE_STRIP_H)
    ctx.strokeStyle = `${stroke}1)`
    ctx.lineWidth = 1
    ctx.strokeRect(0.5, hy + 0.5, w - 1, EVADE_STRIP_H - 1)

    // Brief white flash at the moment the ability is used — decoupled from the
    // strip's own opacity (see evadeFlashT comment) so it doesn't go dark for
    // the rest of the cooldown after it fires.
    const flashA = this.evadeFlashT > 0 ? Math.max(0, 1 - (t - this.evadeFlashT) / RefinedOverlay.WEAVE_FADE_MS) : 0
    if (flashA > 0) {
      ctx.fillStyle = `rgba(255,255,255,${0.6 * flashA})`
      ctx.fillRect(0, hy, w, EVADE_STRIP_H)
    }

    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '700 10px "Space Grotesk", sans-serif'
    ctx.fillStyle = ready ? '#00210f' : PAL.text
    const seconds = ev.remainingMs / 1000
    const label = ready ? 'EVADE/HIDE READY' : `EVADE/HIDE ${seconds.toFixed(1)}s`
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
    ctx.fillStyle = this.rgba('#0a0c16', a); ctx.fillRect(0, 0, w, h)

    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
    ctx.font = '600 11px "JetBrains Mono", monospace'
    ctx.fillStyle = this.rgba(PAL.textDim, a)
    ctx.fillText(r.mobName || 'Fight complete', 16, h / 2 - 28, w - 32)

    ctx.font = '700 20px "Space Grotesk", sans-serif'
    ctx.fillStyle = this.rgba(PAL.text, a)
    ctx.fillText(`NET ${Math.round(r.netDps)} dps`, 16, h / 2)

    ctx.font = '700 16px "Space Grotesk", sans-serif'
    ctx.fillStyle = this.rgba(PAL.hitZone, a)
    ctx.fillText(`BACKSTAB ${Math.round(r.backstabDps)} dps`, 16, h / 2 + 24)

    ctx.font = '500 10px "JetBrains Mono", monospace'
    ctx.fillStyle = this.rgba(PAL.textDim, a)
    ctx.fillText(`${r.hits} backstabs landed`, SUMMARY_COL2, h / 2)
    ctx.fillText(`1s burst: ${Math.round(r.bestOneSecondDamage).toLocaleString()}`, SUMMARY_COL2, h / 2 + 24)
  }

  // ── Tiny utils ──────────────────────────────────────────────
  private rgba(hex: string, a: number): string { return rgbaHex(hex, a) }
  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const ctx = this.ctx
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y,     x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x,     y + h, r)
    ctx.arcTo(x,     y + h, x,     y,     r)
    ctx.arcTo(x,     y,     x + w, y,     r)
    ctx.closePath()
  }
}

/** Tanking Mode panel — drawn below the normal overlay by both styles, each with its own palette. */

import type { CastView, DebuffView, IncomingView, SumCell, SwingResult } from './incoming-tracker'

/** Colours ending in "rgba(r,g,b," take an alpha, like the fills and strokes in the overlay styles' own palettes. */
export interface TankPalette {
  bg: string; track: string; divider: string; text: string; dim: string; hitLine: string
  font: string          // labels
  numFont: string       // damage numbers
  bannerFont: string    // notifications in the tank-only strip
  hit: string;    hitStroke: string      // damage taken
  swing: string                          // predicted NPC rounds (same as the weave track's swing bars)
  cast: string;   castStroke: string
  good: string;   goodStroke: string     // interrupted
  threat: string; threatStroke: string   // threat debuffs
  warn: string;   warnStroke: string     // slow / armor debuffs
  results: { miss: string; dodge: string; parry: string; block: string; riposte: string; magic: string }
}
export interface TankRect { x: number; y: number; w: number; h: number }

const RESULT: Record<Exclude<SwingResult, 'hit'>, { word: string; color: keyof TankPalette['results'] }> = {
  miss:         { word: 'MISS',    color: 'miss' },
  dodge:        { word: 'DODGE',   color: 'dodge' },
  parry:        { word: 'PARRY',   color: 'parry' },
  block:        { word: 'BLOCK',   color: 'block' },
  riposte:      { word: 'RIPOSTE', color: 'riposte' },
  absorb:       { word: 'ABSORB',  color: 'magic' },
  invulnerable: { word: 'INVULN',  color: 'magic' },
  resist:       { word: 'RESIST',  color: 'magic' },
}
const ALERT_H = 20      // casting / debuff strip across the top
const CELLS_H = 44
const GAP = 3

/** @param hitX x of the weave track's hit line; @param speed its px-per-ms, so both tracks line up
 *  @param backdrop paints a discipline meter over the panel's background; cells and alerts then get a solid backing */
export function drawTankPanel(ctx: CanvasRenderingContext2D, r: TankRect, v: IncomingView | null, debuffs: readonly DebuffView[],
                              t: number, hitX: number, speed: number, p: TankPalette, backdrop?: (y: number, h: number) => void): void {
  ctx.save()
  ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip()
  ctx.fillStyle = p.bg;      ctx.fillRect(r.x, r.y, r.w, r.h)
  backdrop?.(r.y, r.h)
  ctx.fillStyle = p.divider; ctx.fillRect(r.x, r.y, r.w, 1)
  ctx.textBaseline = 'middle'

  if (backdrop && (v?.cast || debuffs.length > 0)) { ctx.fillStyle = p.bg; ctx.fillRect(r.x, r.y + 1, r.w, ALERT_H - 1) }
  drawAlerts(ctx, { x: r.x, y: r.y + 1, w: r.w, h: ALERT_H - 1 }, v?.cast ?? null, v?.attacker ?? '', debuffs, t, p)

  const cw = (r.w - GAP * 9) / 6
  const cy = r.y + ALERT_H + 3, ch = CELLS_H - 4
  for (let i = 0; i < 6; i++) {
    // Extra gap before cells 5 and 6 sets them apart from the round's own swings.
    const x = r.x + GAP + i * (cw + GAP) + (i >= 4 ? GAP : 0) + (i >= 5 ? GAP : 0)
    const swing = i < 4 ? v?.swings[i] : undefined
    const sum = i === 4 ? v?.special : i === 5 ? v?.aux : undefined
    const caption = i < 4 ? String(i + 1) : i === 4 ? (sum?.label ?? 'SPECIAL') : (sum?.label ?? 'AUX')
    const bornTs = sum ? sum.ts : v?.roundTs ?? 0
    const cell = swing ?? (sum ? { result: sum.hits > 0 ? 'hit' as const : sum.last, damage: sum.damage } : undefined)
    if (backdrop) { ctx.fillStyle = p.bg; ctx.fillRect(x, cy, cw, ch) }
    drawCell(ctx, x, cy, cw, ch, caption, cell, sum ?? undefined, v?.maxHit ?? 0, t - bornTs, p)
  }

  drawTrack(ctx, { x: r.x, y: r.y + ALERT_H + CELLS_H + 2, w: r.w, h: r.h - ALERT_H - CELLS_H - 2 }, v, t, hitX, speed, p, backdrop)
  ctx.restore()
}

/**
 * All debuffs as one line, most important first: ["THREAT -95% 1:48", "SLOWED 40%", "ARMOR -900"].
 * Each kind shows its worst value and that debuff's time left.
 */
function debuffParts(ds: readonly DebuffView[], t: number): string[] {
  const parts: string[] = []
  for (const [kind, text] of [['threat', 'THREAT -#%'], ['slow', 'SLOWED #%'], ['armor', 'ARMOR -#']] as const) {
    const d = ds.reduce<DebuffView | null>((m, c) => (c[kind] ?? 0) > (m?.[kind] ?? 0) ? c : m, null)
    if (!d) continue
    const left = d.until !== undefined ? Math.max(0, Math.ceil((d.until - t) / 1000)) : Infinity
    const time = left < 3600 ? ` ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : ''
    parts.push(text.replace('#', `${d.upTo ? '≤' : ''}${d[kind]}`) + time)
  }
  return parts
}

/** Cast on the left, debuffs on the right; either one alone takes the full width. */
function drawAlerts(ctx: CanvasRenderingContext2D, r: TankRect, cast: CastView | null, attacker: string,
                    debuffs: readonly DebuffView[], t: number, p: TankPalette): void {
  ctx.textAlign = 'center'
  const cy = r.y + r.h / 2 + 0.5
  if (!cast && debuffs.length === 0) {
    ctx.font = `600 8px ${p.font}`; ctx.fillStyle = p.dim
    ctx.fillText('CASTING  /  DEBUFFS', r.x + r.w / 2, cy)
    return
  }
  const pulse = (1 + Math.sin(t / 110)) / 2
  const castW = cast ? (debuffs.length > 0 ? Math.round(r.w * 0.46) : r.w) : 0

  if (cast) {
    ctx.fillStyle = cast.interrupted ? `${p.good}0.45)` : `${p.cast}0.22)`
    ctx.fillRect(r.x, r.y, castW, r.h)
    if (!cast.interrupted && cast.latestTs > 0) {
      const frac = Math.min(1, (t - cast.startTs) / (cast.latestTs - cast.startTs))
      ctx.fillStyle = `${p.cast}0.50)`; ctx.fillRect(r.x, r.y, castW * frac, r.h)
    }
    outline(ctx, r.x, r.y, castW, r.h, cast.interrupted ? `${p.goodStroke}1)` : `${p.castStroke}${(0.45 + pulse * 0.55).toFixed(2)})`)
    const who = cast.caster !== attacker || debuffs.length === 0 ? `  ${cast.caster}` : ''
    ctx.font = `700 12px ${p.font}`; ctx.fillStyle = '#ffffff'
    ctx.fillText(cast.interrupted ? 'INTERRUPTED' : `CASTING ${((t - cast.startTs) / 1000).toFixed(1)}s${who}`,
      r.x + castW / 2, cy, castW - 10)
  }

  if (debuffs.length > 0) {
    const x = r.x + castW, w = r.w - castW
    // Threat loss is the one that gets people killed, so it goes first and sets the colour.
    const parts = debuffParts(debuffs, t)
    const threat = debuffs.some(d => d.threat)
    // Threat is a filled, pulsing bar; the rest a steady tint.
    ctx.fillStyle = threat ? `${p.threat}${(0.55 + pulse * 0.25).toFixed(2)})` : `${p.warn}0.30)`
    ctx.fillRect(x, r.y, w, r.h)
    outline(ctx, x, r.y, w, r.h, `${threat ? p.threatStroke : p.warnStroke}1)`)
    ctx.font = `700 12px ${p.font}`; ctx.fillStyle = threat ? '#ffffff' : `${p.warnStroke}1)`
    // Short of room (next to a cast): drop the times first, then the least important.
    const fits = (): boolean => ctx.measureText(parts.join('  ')).width <= w - 8
    if (!fits()) parts.forEach((s, i) => { parts[i] = s.replace(/ \d+:\d\d$/, '') })
    while (parts.length > 1 && !fits()) parts.pop()
    ctx.fillText(parts.join('  '), x + w / 2, cy, w - 8)
  }
}

function outline(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.strokeStyle = color; ctx.lineWidth = 1.25
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
}

function drawCell(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, caption: string,
                  cell: { result: SwingResult; damage: number } | undefined, sum: SumCell | undefined,
                  maxHit: number, ageMs: number, p: TankPalette): void {
  ctx.textAlign = 'center'
  const cx = x + w / 2
  if (!cell) {
    outline(ctx, x, y, w, h, p.divider)
  } else if (cell.result === 'hit') {
    const strength = maxHit > 0 ? Math.min(1, cell.damage / maxHit) : 1
    ctx.fillStyle = `${p.hit}${(0.10 + strength * 0.32).toFixed(2)})`
    ctx.fillRect(x, y, w, h)
    outline(ctx, x, y, w, h, `${p.hitStroke}${(0.35 + strength * 0.5).toFixed(2)})`)
  } else {
    ctx.save()
    const color = p.results[RESULT[cell.result].color]
    ctx.fillStyle = color
    ctx.globalAlpha = 0.08; ctx.fillRect(x, y, w, h)
    ctx.globalAlpha = 0.40; outline(ctx, x, y, w, h, color)
    ctx.restore()
  }
  // Brief flash so a new swing is noticed without reading it.
  if (cell && ageMs >= 0 && ageMs < 180) {
    ctx.fillStyle = `rgba(255,255,255,${(0.22 * (1 - ageMs / 180)).toFixed(3)})`
    ctx.fillRect(x, y, w, h)
  }

  ctx.font = `600 8px ${p.font}`
  ctx.fillStyle = cell?.result === 'hit' ? p.text : p.dim
  ctx.fillText(caption, cx, y + 7, w - 4)
  if (!cell) return

  const main = cell.result === 'hit' ? String(cell.damage) : RESULT[cell.result].word
  ctx.font = cell.result === 'hit' ? `700 18px ${p.numFont}` : `700 12px ${p.font}`
  ctx.fillStyle = cell.result === 'hit' ? p.text : p.results[RESULT[cell.result].color]
  const several = sum && sum.hits + sum.avoided > 1
  ctx.fillText(main, cx, y + (several ? 20 : 24), w - 6)
  if (several) {
    ctx.font = `600 8px ${p.font}`
    ctx.fillStyle = cell.result === 'hit' ? p.text : p.dim
    ctx.fillText(`${sum.hits} hit ${sum.avoided} avoid`, cx, y + h - 7, w - 4)
  }
}

function drawTrack(ctx: CanvasRenderingContext2D, r: TankRect, v: IncomingView | null, t: number,
                   hitX: number, speed: number, p: TankPalette, backdrop?: (y: number, h: number) => void): void {
  ctx.fillStyle = p.track; ctx.fillRect(r.x, r.y, r.w, r.h)
  backdrop?.(r.y, r.h)
  const mid = r.y + r.h - 7
  if (!v) {
    ctx.textAlign = 'center'; ctx.font = `600 9px ${p.font}`; ctx.fillStyle = p.dim
    ctx.fillText('No incoming attacks (needs chat log)', r.x + r.w / 2, r.y + r.h / 2)
    return
  }
  if (v.cast && !v.cast.interrupted && v.cast.caster === v.attacker) {
    // No swings until the cast ends: shade that stretch of the track.
    const end = Math.min(r.x + r.w, hitX + Math.max(0, v.cast.soonestTs - t) * speed)
    ctx.fillStyle = `${p.cast}0.30)`
    ctx.fillRect(hitX, mid - 6, Math.max(3, end - hitX), 12)
  }
  for (const at of v.upcoming) {
    const x = hitX + (at - t) * speed
    if (x > r.x + r.w) break
    const past = at < t
    ctx.fillStyle = `${p.swing}${past ? 0.25 : 0.85})`
    ctx.fillRect(Math.round(x) - 2, mid - 5, 4, 10)
  }
  ctx.fillStyle = p.hitLine; ctx.fillRect(Math.round(hitX) - 1, mid - 6, 2, 12)

  ctx.font = `600 9px ${p.font}`
  const top = r.y + 6
  ctx.textAlign = 'right'; ctx.fillStyle = p.text
  const right = `${v.intervalMs > 0 ? `${(v.intervalMs / 1000).toFixed(2)}s` : 'learning…'}  round ${v.roundTotal}`
  ctx.fillText(right, r.x + r.w - 5, top)
  const rightW = ctx.measureText(right).width
  ctx.textAlign = 'left'; ctx.fillStyle = p.dim
  ctx.fillText(v.attacker, r.x + 5, top, r.w - rightW - 20)
}

/** Tanking Mode panel — drawn below the normal overlay by both styles, each with its own palette. */

import type { IncomingView, SumCell, SwingResult } from './incoming-tracker'

export interface TankPalette { bg: string; track: string; divider: string; text: string; dim: string; hitLine: string; font: string }
export interface TankRect { x: number; y: number; w: number; h: number }

const RESULT: Record<Exclude<SwingResult, 'hit'>, { word: string; color: string }> = {
  miss:         { word: 'MISS',    color: '#a3a9bd' },
  dodge:        { word: 'DODGE',   color: '#38d6f0' },
  parry:        { word: 'PARRY',   color: '#6fa3ff' },
  block:        { word: 'BLOCK',   color: '#4ade80' },
  riposte:      { word: 'RIPOSTE', color: '#ffc828' },
  absorb:       { word: 'ABSORB',  color: '#c084fc' },
  invulnerable: { word: 'INVULN',  color: '#c084fc' },
}
const CELLS_H = 44
const GAP = 3

/** @param hitX x of the weave track's hit line; @param speed its px-per-ms, so both tracks line up */
export function drawTankPanel(ctx: CanvasRenderingContext2D, r: TankRect, v: IncomingView | null, t: number,
                              hitX: number, speed: number, p: TankPalette): void {
  ctx.save()
  ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip()
  ctx.fillStyle = p.bg;      ctx.fillRect(r.x, r.y, r.w, r.h)
  ctx.fillStyle = p.divider; ctx.fillRect(r.x, r.y, r.w, 1)
  ctx.textBaseline = 'middle'

  const cw = (r.w - GAP * 9) / 6
  const cy = r.y + 4, ch = CELLS_H - 4
  for (let i = 0; i < 6; i++) {
    // Extra gap before cells 5 and 6 sets them apart from the round's own swings.
    const x = r.x + GAP + i * (cw + GAP) + (i >= 4 ? GAP : 0) + (i >= 5 ? GAP : 0)
    const swing = i < 4 ? v?.swings[i] : undefined
    const sum = i === 4 ? v?.special : i === 5 ? v?.aux : undefined
    const caption = i < 4 ? String(i + 1) : i === 4 ? (sum?.label ?? 'SPECIAL') : (sum?.label ?? 'AUX')
    const bornTs = sum ? sum.ts : v?.roundTs ?? 0
    const cell = swing ?? (sum ? { result: sum.hits > 0 ? 'hit' as const : sum.last, damage: sum.damage } : undefined)
    drawCell(ctx, x, cy, cw, ch, caption, cell, sum ?? undefined, v?.maxHit ?? 0, t - bornTs, p)
  }

  drawTrack(ctx, { x: r.x, y: r.y + CELLS_H + 3, w: r.w, h: r.h - CELLS_H - 3 }, v, t, hitX, speed, p)
  ctx.restore()
}

function drawCell(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, caption: string,
                  cell: { result: SwingResult; damage: number } | undefined, sum: SumCell | undefined,
                  maxHit: number, ageMs: number, p: TankPalette): void {
  ctx.textAlign = 'center'
  const cx = x + w / 2
  if (!cell) {
    ctx.strokeStyle = p.divider; ctx.lineWidth = 1
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
  } else if (cell.result === 'hit') {
    const strength = maxHit > 0 ? Math.min(1, cell.damage / maxHit) : 1
    ctx.fillStyle = `rgba(235,45,45,${(0.3 + strength * 0.6).toFixed(2)})`
    ctx.fillRect(x, y, w, h)
  } else {
    ctx.save()
    ctx.fillStyle = ctx.strokeStyle = RESULT[cell.result].color
    ctx.globalAlpha = 0.14; ctx.fillRect(x, y, w, h)
    ctx.globalAlpha = 0.8;  ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
    ctx.restore()
  }
  // Brief flash so a new swing is noticed without reading it.
  if (cell && ageMs >= 0 && ageMs < 180) {
    ctx.fillStyle = `rgba(255,255,255,${(0.35 * (1 - ageMs / 180)).toFixed(3)})`
    ctx.fillRect(x, y, w, h)
  }

  ctx.font = `600 8px ${p.font}`
  ctx.fillStyle = cell?.result === 'hit' ? '#ffffff' : p.dim
  ctx.fillText(caption, cx, y + 7, w - 4)
  if (!cell) return

  const main = cell.result === 'hit' ? String(cell.damage) : RESULT[cell.result].word
  ctx.font = `700 ${cell.result === 'hit' ? 17 : 13}px ${p.font}`
  ctx.fillStyle = cell.result === 'hit' ? '#ffffff' : RESULT[cell.result].color
  ctx.fillText(main, cx, y + (sum ? 20 : 24), w - 6)
  if (sum) {
    ctx.font = `600 8px ${p.font}`
    ctx.fillStyle = cell.result === 'hit' ? '#ffffff' : p.dim
    ctx.fillText(`${sum.hits} hit ${sum.avoided} avoid`, cx, y + h - 7, w - 4)
  }
}

function drawTrack(ctx: CanvasRenderingContext2D, r: TankRect, v: IncomingView | null, t: number,
                   hitX: number, speed: number, p: TankPalette): void {
  ctx.fillStyle = p.track; ctx.fillRect(r.x, r.y, r.w, r.h)
  const mid = r.y + r.h - 7
  if (!v) {
    ctx.textAlign = 'center'; ctx.font = `600 9px ${p.font}`; ctx.fillStyle = p.dim
    ctx.fillText('No incoming melee (needs chat log)', r.x + r.w / 2, r.y + r.h / 2)
    return
  }
  for (const at of v.upcoming) {
    const x = hitX + (at - t) * speed
    if (x > r.x + r.w) break
    const past = at < t
    ctx.fillStyle = past ? 'rgba(235,45,45,0.3)' : 'rgba(255,80,70,0.95)'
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

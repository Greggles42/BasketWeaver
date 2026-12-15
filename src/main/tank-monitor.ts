/**
 * Tank Death Monitoring — pure state machine (no I/O, explicit timestamps).
 *
 * Fed by raid-chat complete-heal chain lines ("D&D 333 CH - Name - 100%"):
 *  - a name healed continuously for >= ESTABLISH_MS becomes the tank;
 *  - once a tank is set, SWAP_CASTS consecutive chain casts on a different
 *    name switch monitoring to that name;
 *  - a "<name> has been slain by" line for the tank reports its death.
 */

export const ESTABLISH_MS    = 10_000   // chain must run this long on one name to establish a tank
export const SWAP_CASTS      = 3        // consecutive casts on another name before switching tanks
export const CANDIDATE_GAP_MS = 30_000  // max silence between casts while still establishing
export const TANK_IDLE_MS    = 300_000  // forget the tank after this long without any chain cast

export class TankMonitor {
  private tank: string | null = null
  private lastCastTs = 0
  private candidate: { name: string; firstTs: number; lastTs: number } | null = null
  private swap: { name: string; count: number } | null = null

  get currentTank(): string | null { return this.tank }

  reset(): void {
    this.tank = null
    this.candidate = null
    this.swap = null
    this.lastCastTs = 0
  }

  onChainCast(name: string, ts: number): void {
    name = name.trim()
    if (!name) return
    this.expireIfIdle(ts)
    this.lastCastTs = ts
    const key = name.toLowerCase()

    if (this.tank) {
      if (key === this.tank.toLowerCase()) { this.swap = null; return }
      if (this.swap && this.swap.name.toLowerCase() === key) this.swap.count++
      else this.swap = { name, count: 1 }
      if (this.swap.count >= SWAP_CASTS) {
        this.tank = name
        this.swap = null
        this.candidate = null
      }
      return
    }

    const c = this.candidate
    if (c && c.name.toLowerCase() === key && ts - c.lastTs <= CANDIDATE_GAP_MS) {
      c.lastTs = ts
      if (ts - c.firstTs >= ESTABLISH_MS) {
        this.tank = name
        this.candidate = null
        this.swap = null
      }
    } else {
      this.candidate = { name, firstTs: ts, lastTs: ts }
    }
  }

  /** Returns the tank's name if `name` is the established tank (and clears it), else null. */
  onSlain(name: string, ts: number): string | null {
    this.expireIfIdle(ts)
    if (!this.tank || name.trim().toLowerCase() !== this.tank.toLowerCase()) return null
    const dead = this.tank
    this.reset()
    return dead
  }

  private expireIfIdle(ts: number): void {
    if (this.lastCastTs && ts - this.lastCastTs > TANK_IDLE_MS) this.reset()
  }
}

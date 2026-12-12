/**
 * Opt-in recorder for the Weave Trace (see shared/weave-trace-types.ts). Inactive by default:
 * every record() call is a single boolean check until the user starts a recording in Settings.
 */
import { performance } from 'perf_hooks'
import type { TraceEntry, TraceSource } from '../shared/weave-trace-types'

const MAX_ENTRIES = 400_000

class WeaveTrace {
  private buf: TraceEntry[] = []
  private on = false
  private startedAt = 0
  private dropped = 0

  get active(): boolean { return this.on }
  get count(): number { return this.buf.length }
  get startedAtEpoch(): number { return this.startedAt }
  get droppedCount(): number { return this.dropped }

  static epochNow(): number { return performance.timeOrigin + performance.now() }

  start(): void {
    this.buf = []
    this.dropped = 0
    this.startedAt = WeaveTrace.epochNow()
    this.on = true
    this.record('main', 'trace-start', {})
  }

  stop(): void {
    if (!this.on) return
    this.record('main', 'trace-stop', {})
    this.on = false
  }

  record(src: TraceSource, kind: string, data?: Record<string, unknown>, t?: number): void {
    if (!this.on) return
    this.push({ t: t ?? WeaveTrace.epochNow(), src, kind, data })
  }

  /** Renderer-originated entry (already stamped in the renderer). */
  recordEntry(entry: TraceEntry): void {
    if (!this.on) return
    this.push(entry)
  }

  private push(e: TraceEntry): void {
    this.buf.push(e)
    if (this.buf.length > MAX_ENTRIES) {
      // Keep the most recent entries — drop the oldest 10% in one go (cheaper than shift()).
      const cut = Math.floor(MAX_ENTRIES / 10)
      this.buf.splice(0, cut)
      this.dropped += cut
    }
  }

  /** Entries sorted onto one timeline. */
  getSorted(): TraceEntry[] {
    return this.buf.slice().sort((a, b) => a.t - b.t)
  }
}

export const weaveTrace = new WeaveTrace()

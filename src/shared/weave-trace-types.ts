/**
 * High-granularity "weave trace" (Settings → Weave Trace). Opt-in, in-memory only, written to
 * disk when the user exports it. Every entry carries `t`, an epoch-milliseconds timestamp with
 * sub-millisecond resolution (performance.timeOrigin + performance.now()). Main and renderer
 * processes share the system clock, so entries from both sort onto one timeline; renderer
 * entries additionally carry the overlay's own clock (`rt`) and the runway state, which is what
 * the weave windows are drawn against.
 */
export type TraceSource = 'pipe' | 'main' | 'renderer'

export interface TraceEntry {
  t: number                      // epoch ms (float)
  src: TraceSource
  kind: string
  data?: Record<string, unknown>
}

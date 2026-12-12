/**
 * Renderer side of the opt-in Weave Trace (see shared/weave-trace-types.ts). When no recording
 * is running every call here is a single boolean check. Entries are stamped with an epoch-ms
 * time (comparable with the main process's pipe/classification entries) and, when requested,
 * the overlay's runway state — the clock the weave windows are actually drawn against.
 */
let recording = false
let runwayProvider: (() => Record<string, unknown>) | null = null

export const epochNow = (): number => performance.timeOrigin + performance.now()

export function setTraceRecording(on: boolean): void { recording = on }
export function traceRecording(): boolean { return recording }

/** The active overlay registers how to snapshot its runway (swing timer + weave windows). */
export function setRunwaySnapshotProvider(fn: () => Record<string, unknown>): void { runwayProvider = fn }

export function trace(kind: string, data: Record<string, unknown> = {}, withRunway = false): void {
  if (!recording) return
  const payload: Record<string, unknown> = { rt: Math.round(performance.now() * 100) / 100, ...data }
  if (withRunway && runwayProvider) {
    try { payload.runway = runwayProvider() } catch { /* never let tracing break the overlay */ }
  }
  window.debugAPI.trace({ t: epochNow(), src: 'renderer', kind, data: payload })
}

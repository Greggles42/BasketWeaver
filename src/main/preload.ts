/**
 * Preload script — the bridge between the renderer and the main process.
 * Exposes a safe, typed API on window.electronAPI.
 */

import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type GameEvent, type HitRecord } from '../shared/events'
import type { DebugEntryInput } from '../shared/debug-monitor-types'

contextBridge.exposeInMainWorld('electronAPI', {
  // ── Main → renderer ─────────────────────────────────────
  onGameEvent: (cb: (ev: GameEvent) => void) =>
    ipcRenderer.on(IPC.GAME_EVENT, (_e, ev: GameEvent) => cb(ev)),

  onLogSelected: (cb: (path: string) => void) =>
    ipcRenderer.on(IPC.LOG_SELECTED, (_e, path: string) => cb(path)),

  onCharacterDetected: (cb: (name: string) => void) =>
    ipcRenderer.on(IPC.CHARACTER_DETECTED, (_e, name: string) => cb(name)),

  onToggleAudio: (cb: () => void) =>
    ipcRenderer.on(IPC.TOGGLE_AUDIO, () => cb()),

  onSetTargetPosition: (cb: (pct: number) => void) =>
    ipcRenderer.on(IPC.SET_TARGET_POSITION, (_e, pct: number) => cb(pct)),

  onResetTrack: (cb: () => void) =>
    ipcRenderer.on(IPC.RESET_TRACK, () => cb()),

  onToggleDynamicWeaving: (cb: () => void) =>
    ipcRenderer.on(IPC.TOGGLE_DYNAMIC_WEAVING, () => cb()),

  onToggleOffhandTimer: (cb: () => void) =>
    ipcRenderer.on(IPC.TOGGLE_OFFHAND_TIMER, () => cb()),

  onTogglePin: (cb: () => void) =>
    ipcRenderer.on(IPC.TOGGLE_PIN, () => cb()),

  onSetClickThrough: (cb: (enabled: boolean) => void) =>
    ipcRenderer.on(IPC.SET_CLICK_THROUGH, (_e, enabled: boolean) => cb(enabled)),

  onClearBuffs: (cb: () => void) =>
    ipcRenderer.on(IPC.CLEAR_BUFFS, () => cb()),

  onToggleBuffSound: (cb: () => void) =>
    ipcRenderer.on(IPC.TOGGLE_BUFF_SOUND, () => cb()),

  onToggleRogueMode: (cb: (enabled: boolean) => void) =>
    ipcRenderer.on(IPC.TOGGLE_ROGUE_MODE, (_e, enabled: boolean) => cb(enabled)),

  onSetOffhandDelay: (cb: (delay: number, name: string) => void) =>
    ipcRenderer.on(IPC.SET_OFFHAND_DELAY, (_e, data: { delay: number; name: string }) => cb(data.delay, data.name)),

  onSetVolumes: (cb: (master: number, proc: number, epic: number, wu: number, debounceMs: number) => void) =>
    ipcRenderer.on(IPC.SET_VOLUMES, (_e, d: { master: number; proc: number; epic: number; wu: number; debounceMs: number }) =>
      cb(d.master, d.proc, d.epic, d.wu, d.debounceMs)),

  // One message for every schema setting the overlay mirrors (live changes AND startup/reload sync).
  onConfigPatch: (cb: (patch: Record<string, unknown>) => void) =>
    ipcRenderer.on(IPC.CONFIG_PATCH, (_e, patch: Record<string, unknown>) => cb(patch)),

  onSetPunchInterval: (cb: (interval: number) => void) =>
    ipcRenderer.on(IPC.SET_PUNCH_INTERVAL, (_e, interval: number) => cb(interval)),

  onSetBaseWeaponDelay: (cb: (delay: number) => void) =>
    ipcRenderer.on(IPC.SET_BASE_WEAPON_DELAY, (_e, delay: number) => cb(delay)),

  onWeaveKeyPressed: (cb: (ts: number) => void) =>
    ipcRenderer.on('weave-key-pressed', (_e, ts: number) => cb(ts)),

  sendFightHistory: (fights: { label: string, full: string }[]) =>
    ipcRenderer.send(IPC.FIGHT_HISTORY_UPDATE, fights),

  sendTopRecords: (crits: HitRecord[], hugeRounds: HitRecord[]) =>
    ipcRenderer.send(IPC.TOP_RECORDS_UPDATE, { crits, hugeRounds }),

  sendLeaderboardRecord: (record: unknown) =>
    ipcRenderer.send(IPC.LEADERBOARD_RECORD, record),

  onLeaderboardRank: (cb: (mobName: string, rank: number) => void) =>
    ipcRenderer.on(IPC.LEADERBOARD_RANK, (_e, d: { mobName: string; rank: number }) => cb(d.mobName, d.rank)),

  // ── Renderer → main ─────────────────────────────────────
  quit: () => ipcRenderer.send(IPC.QUIT),

  moveWindow: (dx: number, dy: number) =>
    ipcRenderer.send('move-window-delta', dx, dy),

  replyStatus: (inCombat: boolean) =>
    ipcRenderer.send(IPC.STATUS_REPLY, { inCombat }),

  captureMouse: () => ipcRenderer.send(IPC.CAPTURE_MOUSE),
  releaseMouse: () => ipcRenderer.send(IPC.RELEASE_MOUSE),
})

// Separate namespace (not electronAPI) so it's easy to tell apart from the
// game-event bridge above — purely diagnostic, fire-and-forget.
contextBridge.exposeInMainWorld('debugAPI', {
  logEvent: (entry: DebugEntryInput) => ipcRenderer.send(IPC.DEBUG_LOG_EVENT, entry),
  trace: (entry: unknown) => ipcRenderer.send(IPC.WEAVE_TRACE_ENTRY, entry),
  onTraceState: (cb: (on: boolean) => void) =>
    ipcRenderer.on(IPC.WEAVE_TRACE_STATE, (_e, on: boolean) => cb(on)),
})

// Listen for status requests from tray
ipcRenderer.on(IPC.REQUEST_STATUS, () => {
  // The renderer will reply via replyStatus when it receives this
  // We dispatch a custom event so the overlay can respond
  window.dispatchEvent(new CustomEvent('request-status'))
})

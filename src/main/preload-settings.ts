/**
 * Preload for the Settings window — exposes a typed settings API to the renderer.
 */
import { contextBridge, ipcRenderer } from 'electron'

// Use string literals to avoid a shared chunk with the overlay preload,
// which would break the preload sandbox module resolution.
contextBridge.exposeInMainWorld('settingsAPI', {
  getSettings: (): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('settings-get'),

  setSetting: (key: string, value: unknown): void =>
    ipcRenderer.send('settings-set', { key, value }),

  close: (): void =>
    ipcRenderer.send('close-settings'),

  onCharacterWeaponsLoaded: (cb: (ws: Record<string, unknown>) => void): void => {
    ipcRenderer.on('character-weapons-loaded', (_e, ws) => cb(ws))
  },

  onCharacterDetected: (cb: (name: string) => void): void => {
    ipcRenderer.on('character-detected', (_e, name) => cb(name))
  },

  onModesChanged: (cb: (state: unknown) => void): void => {
    ipcRenderer.on('modes-changed', (_e, state) => cb(state))
  },

  onZealUpdateAvailable: (cb: (info: { installed: string; latest: string }) => void): void => {
    ipcRenderer.on('zeal-update-available', (_e, info) => cb(info))
  },

  startWeaveKeyLearn: (): void =>
    ipcRenderer.send('weave-key-learn-start'),

  cancelWeaveKeyLearn: (): void =>
    ipcRenderer.send('weave-key-learn-cancel'),

  onWeaveKeyLearned: (cb: (result: { keycode: number; display: string } | null) => void): void => {
    ipcRenderer.on('weave-key-learned', (_e, result) => cb(result))
  },

  getLogCharacters: (): Promise<string[]> =>
    ipcRenderer.invoke('get-log-characters'),

  getZealStatus: (): Promise<{
    pipeConnected: boolean; characterName: string; msSinceLastSwingData: number | null
    eqProcessFound: boolean; lastPipeError: string | null; scanError: string | null
  }> =>
    ipcRenderer.invoke('zeal-status-get'),

  openZealLog: (): Promise<string | null> =>
    ipcRenderer.invoke('zeal-log-open'),

  copyZealDiagnostics: (): Promise<boolean> =>
    ipcRenderer.invoke('zeal-diagnostics-copy'),

  exportDebugReport: (): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke('debug-export'),

  weaveTraceSet: (on: boolean): Promise<{ active: boolean; count: number }> =>
    ipcRenderer.invoke('weave-trace-set', on),

  weaveTraceStatus: (): Promise<{ active: boolean; count: number }> =>
    ipcRenderer.invoke('weave-trace-status'),

  weaveTraceExport: (): Promise<{ ok: boolean; path?: string; error?: string; count?: number }> =>
    ipcRenderer.invoke('weave-trace-export'),

  triggerAction: (action: string): void =>
    ipcRenderer.send('settings-action', action),
})

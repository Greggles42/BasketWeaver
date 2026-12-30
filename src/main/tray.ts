/**
 * System tray icon for Basketweaver.
 * Port of tray_icon.py, using Electron's native Tray + Menu API.
 */

import { Tray, Menu, MenuItem, nativeImage, BrowserWindow, ipcMain, clipboard, app } from 'electron'
import * as path from 'path'
import { IPC, type HitRecord } from '../shared/events'
import { Config } from '../shared/config'
import { overlayFlags } from '../shared/flags'
import type { ModeFlags } from '../shared/character-modes'


let recentFights: { label: string, full: string }[] = []
let topCrits:     HitRecord[] = []
let topHugeRounds: HitRecord[] = []

export function updateFightHistory(fights: { label: string, full: string }[]): void {
  recentFights = fights
}

export function updateTopRecords(crits: HitRecord[], hugeRounds: HitRecord[]): void {
  topCrits      = crits
  topHugeRounds = hugeRounds
}

export function createTray(win: BrowserWindow, onQuit: () => void, onSave: () => void = () => {}, onSelectLog: () => void = () => {}, onResetPosition: () => void = () => {}, onOpenSettings: () => void = () => {}, onOpenLeaderboard: () => void = () => {}, onSetModes: (patch: Partial<ModeFlags>) => void = () => {}): Tray {
  // Create a simple 16×16 canvas-based tray icon
  const icon = buildTrayIcon()
  const tray = new Tray(icon)
  tray.setToolTip('Basketweaver')

  // Ask the renderer for its current combat state and wait for the reply before
  // popping up the menu, so "Status: IN COMBAT / IDLE" reflects reality instead of
  // a default value baked into the menu before the (async) reply could ever arrive.
  // A short timeout bounds the wait in case the renderer is unresponsive.
  function requestStatus(): Promise<boolean> {
    return new Promise((resolve) => {
      if (win.isDestroyed()) { resolve(false); return }
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        ipcMain.removeListener(IPC.STATUS_REPLY, onReply)
        resolve(false)
      }, 250)
      const onReply = (_e: Electron.IpcMainEvent, data: { inCombat: boolean }) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(data.inCombat)
      }
      ipcMain.once(IPC.STATUS_REPLY, onReply)
      win.webContents.send(IPC.REQUEST_STATUS)
    })
  }

  function rebuild() {
    requestStatus().then(inCombat => {
      try {
        tray.popUpContextMenu(buildMenu(inCombat))
      } catch (err) {
        console.error('[Basketweaver] Tray menu error:', err)
      }
    })
  }

  function buildMenu(inCombat: boolean): Menu {
    const cfg = Config

    // ── Offhand delay submenu (16–28, every integer) ──────
    const offhandDelays = Array.from({ length: 13 }, (_, i) => 16 + i)
    const offhandLabel  = cfg.OFFHAND_WEAPON_NAME
      ? `Offhand Delay  [${cfg.OFFHAND_WEAPON_NAME}  ${(cfg.OFFHAND_WEAPON_DELAY / 10).toFixed(1)}s]`
      : `Offhand Delay  [${(cfg.OFFHAND_WEAPON_DELAY / 10).toFixed(1)}s]`
    const offhandItems = offhandDelays.map(d => new MenuItem({
      label:   `${(d / 10).toFixed(1)}s  (delay ${d})`,
      type:    'radio',
      checked: cfg.OFFHAND_WEAPON_DELAY === d,
      click:   () => {
        cfg.OFFHAND_WEAPON_DELAY = d
        cfg.OFFHAND_WEAPON_NAME  = ''
        onSave()
        win.webContents.send(IPC.SET_OFFHAND_DELAY, { delay: d, name: '' })
      },
    }))

    return Menu.buildFromTemplate([
      // ── Settings ─────────────────────────────────────────
      { label: 'Settings…',  click: () => onOpenSettings() },
      { type: 'separator' },
      // ── Status ───────────────────────────────────────────
      { label: `Status: ${inCombat ? 'IN COMBAT' : 'IDLE'}`, enabled: false },
      { type: 'separator' },
      // ── Actions ──────────────────────────────────────────
      { label: 'Select Log File…',      click: () => onSelectLog() },
      { label: 'Reset Track',           click: () => win.webContents.send(IPC.RESET_TRACK) },
      { label: 'Clear Buffs (AVT/SAV)', click: () => win.webContents.send(IPC.CLEAR_BUFFS) },
      {
        label:   'Buff Notification Sounds',
        type:    'checkbox',
        checked: Config.BUFF_SOUND_ENABLED,
        click:   () => {
          Config.BUFF_SOUND_ENABLED = !Config.BUFF_SOUND_ENABLED
          win.webContents.send(IPC.APPLY_FLAGS, overlayFlags(Config))
          onSave()
        },
      },
      { label: 'Reset Window Position', click: () => onResetPosition() },
      {
        label:   'Freeze Window Position',
        type:    'checkbox',
        checked: Config.WINDOW_PINNED,
        click:   () => {
          Config.WINDOW_PINNED = !Config.WINDOW_PINNED
          win.webContents.send(IPC.APPLY_FLAGS, overlayFlags(Config))
          onSave()
        },
      },
      {
        label:   'Rogue Mode (Backstab Tracking) [Alpha]',
        type:    'checkbox',
        checked: Config.ROGUE_MODE_ENABLED,
        click:   () => onSetModes({ ROGUE_MODE_ENABLED: !Config.ROGUE_MODE_ENABLED }),
      },
      {
        label:   'Tanking Mode (Incoming Damage)',
        type:    'checkbox',
        checked: Config.TANKING_MODE,
        click:   () => onSetModes({ TANKING_MODE: !Config.TANKING_MODE }),
      },
      {
        label:   'Tanking Mode: Hide Weave Track',
        type:    'checkbox',
        enabled: Config.TANKING_MODE,
        checked: Config.TANK_HIDE_TRACK,
        click:   () => onSetModes({ TANK_HIDE_TRACK: !Config.TANK_HIDE_TRACK }),
      },
      {
        label: 'Recent Fights',
        submenu: recentFights.length === 0
          ? [{ label: 'No fights recorded yet', enabled: false }]
          : recentFights.map(({ label, full }) => ({
              label,
              click: () => clipboard.writeText(full),
            })),
      },
      {
        label: 'Top Crits',
        submenu: topCrits.length === 0
          ? [{ label: 'No crits recorded yet', enabled: false }]
          : topCrits.map((r, i) => ({
              label: `#${i + 1}  ${r.damage.toLocaleString()}  [${r.target || 'Unknown'}]  ${r.date}`,
              enabled: false,
            })),
      },
      {
        label: 'Top Huge Rounds',
        submenu: topHugeRounds.length === 0
          ? [{ label: 'No huge rounds recorded yet', enabled: false }]
          : topHugeRounds.map((r, i) => ({
              label: `#${i + 1}  ${r.damage.toLocaleString()}  [${r.target || 'Unknown'}]  ${r.date}`,
              enabled: false,
            })),
      },
      { type: 'separator' },
      // ── Weapon submenus ───────────────────────────────────
      { label: offhandLabel,       submenu: offhandItems },
      { type: 'separator' },
      // ── Toggles ───────────────────────────────────────────
      {
        label:   'Audio',
        type:    'checkbox',
        checked: Config.AUDIO_ENABLED,
        click:   () => {
          Config.AUDIO_ENABLED = !Config.AUDIO_ENABLED
          win.webContents.send(IPC.APPLY_FLAGS, overlayFlags(Config))
          onSave()
        },
      },
      { type: 'separator' },
      { label: 'Leaderboard...', click: onOpenLeaderboard },
      { label: `Basketweaver v${app.getVersion()}`, enabled: false },
      { label: 'Quit Basketweaver', click: onQuit },
    ] as Electron.MenuItemConstructorOptions[])
  }

  tray.on('right-click', rebuild)
  tray.on('click', rebuild)

  return tray
}

/** Load the app icon as a nativeImage for the system tray. */
function buildTrayIcon(): Electron.NativeImage {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '../../src/icon/basketweaver-icon-256.png')
  return nativeImage.createFromPath(iconPath)
}

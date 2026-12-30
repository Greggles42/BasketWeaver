/**
 * Basketweaver — Electron main process.
 *
 * Responsibilities:
 *   • Create the transparent, frameless, always-on-top overlay window
 *   • Tail the EQ log file and forward GameEvents to the renderer via IPC
 *   • Host the system tray
 *   • Handle file picker, opacity, and window resize requests
 */

import { app, BrowserWindow, ipcMain, dialog, screen, shell, clipboard } from 'electron'
import * as path from 'path'
import * as os   from 'os'
import { performance } from 'perf_hooks'
import { Config, overlayHeight } from '../shared/config'
import { IPC, EvType, type GameEvent, type HitRecord } from '../shared/events'

// Build-time constants injected by electron-vite define (see electron.vite.config.ts).
declare const __LEADERBOARD_WORKER_URL__: string
declare const __LEADERBOARD_API_KEY__:    string
import { LogReader } from './log-reader'
import { ZealReader } from './zeal-reader'
import { LeaderboardManager } from './leaderboard-manager'
import { fetchLatestZealVersion, isZealOutdated } from './zeal-update-check'
import { createTray, updateFightHistory, updateTopRecords } from './tray'
import { autoUpdater } from 'electron-updater'
import type { EncounterRecord } from '../shared/leaderboard-types'
import { debugMonitor } from './debug-monitor'
import { overlayFlags } from '../shared/flags'
import { CHARACTER_MODES, changeFlags, characterFromLog, cleanModes, findCharacter, modeOf, type ModeFlags } from '../shared/character-modes'
import { weaveTrace } from './weave-trace'
import { SETTINGS, SETTING_KEYS, OVERLAY_SETTING_KEYS, coerceSetting } from '../shared/settings-schema'
import { appendCappedLog, flushCappedLogs } from './capped-log'
import type { TraceEntry } from '../shared/weave-trace-types'
import type { DebugEntryInput } from '../shared/debug-monitor-types'

// ── Persist last-used log path ────────────────────────────────

import * as fs   from 'fs'

/** Current values of every schema setting the overlay window mirrors (its Config copy starts at defaults). */
function overlayPatch(): Record<string, unknown> {
  return Object.fromEntries(OVERLAY_SETTING_KEYS.map(k => [k, (Config as Record<string, unknown>)[k]]))
}

let configDirCache: string | null = null
function configDir(): string {
  if (configDirCache) return configDirCache
  const d = path.join(process.env.APPDATA ?? os.homedir(), 'Basketweaver')
  fs.mkdirSync(d, { recursive: true })
  configDirCache = d
  return d
}

/**
 * Strip the real Windows username out of any file-path string before a debug
 * report leaves the machine (it gets attached to Discord/GitHub reports) —
 * everything else in the report (log line content, mob/target names, weapon
 * names) is inherent to diagnosing the issue and is left as-is.
 */
function redact(text: string): string {
  const username = os.userInfo().username || process.env.USERNAME || ''
  if (!username) return text
  return text.split(username).join('<user>')
}

/**
 * Assembles the "Export Debug Report" payload: app/OS/Zeal version info, a
 * snapshot of the settings most likely to explain a classification/scoring
 * dispute, and every entry currently in the debug-monitor ring buffer.
 */
function buildDebugReport(): Record<string, unknown> {
  const zealStatus = isZealSource() && activeZealReader
    ? activeZealReader.getStatus()
    : null
  return {
    generatedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    packaged: app.isPackaged,
    platform: `${process.platform} ${os.release()} (${process.arch})`,
    tracking: {
      TRACKING_SOURCE: Config.TRACKING_SOURCE,
      zealVersion: zealStatus?.zealVersion ?? null,
      pipeConnected: zealStatus?.pipeConnected ?? null,
    },
    config: {
      MAINHAND_ATTACK_TYPE: Config.MAINHAND_ATTACK_TYPE,
      OFFHAND_CRUSH_ENABLED: Config.OFFHAND_CRUSH_ENABLED,
      WEAVE_BANDOLIER_ACTIVE: Config.WEAVE_BANDOLIER_ACTIVE,
      PUNCH_INTERVAL: Config.PUNCH_INTERVAL,
      GOOD_WINDOW: Config.GOOD_WINDOW,
      KEYSTROKE_GRADING: Config.KEYSTROKE_GRADING,
      ROGUE_MODE_ENABLED: Config.ROGUE_MODE_ENABLED,
      TANKING_MODE: Config.TANKING_MODE,
      TANK_HIDE_TRACK: Config.TANK_HIDE_TRACK,
      BASE_WEAPON_NAME: Config.BASE_WEAPON_NAME,
      BASE_WEAPON_DELAY: Config.BASE_WEAPON_DELAY,
      OFFHAND_WEAPON_NAME: Config.OFFHAND_WEAPON_NAME,
      OFFHAND_WEAPON_DELAY: Config.OFFHAND_WEAPON_DELAY,
      LATENCY_COMPENSATION: Config.LATENCY_COMPENSATION,
    },
    entries: debugMonitor.getAll(),
  }
}

function loadLastLog(): string {
  try {
    const p = path.join(configDir(), 'last_log.txt')
    if (fs.existsSync(p)) {
      const v = fs.readFileSync(p, 'utf8').trim()
      if (fs.existsSync(v)) return v
    }
  } catch {}
  return ''
}

function saveLastLog(logPath: string): void {
  try {
    fs.writeFileSync(path.join(configDir(), 'last_log.txt'), logPath, 'utf8')
  } catch {}
}

// ── Per-character weapon sets ─────────────────────────────────

interface WeaponSet {
  BASE_WEAPON_DELAY:   number
  BASE_WEAPON_NAME:    string
  MAINHAND_ATTACK_TYPE: string
  OFFHAND_WEAPON_DELAY: number
  OFFHAND_WEAPON_NAME:  string
}

const CHAR_WEAPONS_FILE = () => path.join(configDir(), 'character-weapons.json')

function loadAllCharacterWeapons(): Record<string, WeaponSet> {
  try {
    const p = CHAR_WEAPONS_FILE()
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {}
  return {}
}

function saveCharacterWeapons(): void {
  const charName = Config.LEADERBOARD_CHARACTER_NAME
  if (!charName) return
  try {
    const all = loadAllCharacterWeapons()
    all[charName] = {
      BASE_WEAPON_DELAY:    Config.BASE_WEAPON_DELAY,
      BASE_WEAPON_NAME:     Config.BASE_WEAPON_NAME,
      MAINHAND_ATTACK_TYPE: Config.MAINHAND_ATTACK_TYPE,
      OFFHAND_WEAPON_DELAY: Config.OFFHAND_WEAPON_DELAY,
      OFFHAND_WEAPON_NAME:  Config.OFFHAND_WEAPON_NAME,
    }
    fs.writeFileSync(CHAR_WEAPONS_FILE(), JSON.stringify(all, null, 2), 'utf8')
  } catch (err) {
    console.error('[CharWeapons] Failed to save:', err)
    debugMonitor.logAnomaly('warn', 'settings', 'Failed to save per-character weapon settings', { err: String(err) })
  }
}

function applyCharacterWeapons(charName: string, skipReaderRestart = false): void {
  const all = loadAllCharacterWeapons()
  const ws = all[charName]
  if (!ws) return

  const prevAttackType = Config.MAINHAND_ATTACK_TYPE
  Config.BASE_WEAPON_DELAY    = ws.BASE_WEAPON_DELAY
  Config.BASE_WEAPON_NAME     = ws.BASE_WEAPON_NAME
  Config.MAINHAND_ATTACK_TYPE = ws.MAINHAND_ATTACK_TYPE as 'crush' | 'slash' | 'pierce' | 'punch'
  Config.OFFHAND_WEAPON_DELAY = ws.OFFHAND_WEAPON_DELAY
  Config.OFFHAND_WEAPON_NAME  = ws.OFFHAND_WEAPON_NAME

  // Notify overlay renderer
  win?.webContents.send(IPC.SET_BASE_WEAPON_DELAY, ws.BASE_WEAPON_DELAY)
  win?.webContents.send(IPC.SET_OFFHAND_DELAY, { delay: ws.OFFHAND_WEAPON_DELAY, name: ws.OFFHAND_WEAPON_NAME })

  // Refresh settings window if open — it will re-read SETTINGS_GET on next open,
  // but if already open send a reload signal so weapon fields update immediately.
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('character-weapons-loaded', ws)
  }

  // Restart the log reader only when the attack type changed and not already restarting.
  // handleLogSelected always restarts the reader itself so we skip it there.
  if (!skipReaderRestart) {
    if (ws.MAINHAND_ATTACK_TYPE !== prevAttackType) {
      if (Config.TRACKING_SOURCE === 'zealfull') {
        startZealFullReader()
      } else if (Config.TRACKING_SOURCE === 'hybrid') {
        startHybridReader()
      } else if (lastLogPath) {
        startReader(lastLogPath)
      }
    } else if (activeLogReader) {
      activeLogReader.updateAttackType(Config.MAINHAND_ATTACK_TYPE)
      activeDamageReader?.updateAttackType(Config.MAINHAND_ATTACK_TYPE)
    }
  }

  console.log(`[CharWeapons] Loaded weapons for ${charName}: ${ws.BASE_WEAPON_NAME} / ${ws.OFFHAND_WEAPON_NAME}`)
}

// ── Persist user settings ─────────────────────────────────────

const SETTINGS_FILE = () => path.join(configDir(), 'settings.json')

let savedWindowPos: { x: number; y: number } | null = null

let settingsLoaded = false

function loadSettings(): void {
  try {
    const p = SETTINGS_FILE()
    // Recover from an interrupted write: a leftover .tmp is only used if the main file is unreadable.
    let raw: string | null = null
    for (const candidate of [p, p + '.tmp']) {
      try {
        if (!fs.existsSync(candidate)) continue
        const text = fs.readFileSync(candidate, 'utf8')
        JSON.parse(text)
        raw = text
        break
      } catch {}
    }
    if (raw !== null) {
      const saved = JSON.parse(raw)
      if (typeof saved.OFFHAND_WEAPON_DELAY === 'number') Config.OFFHAND_WEAPON_DELAY = saved.OFFHAND_WEAPON_DELAY
      if (typeof saved.OFFHAND_WEAPON_NAME  === 'string') Config.OFFHAND_WEAPON_NAME  = saved.OFFHAND_WEAPON_NAME
      if (typeof saved.BASE_WEAPON_NAME     === 'string') Config.BASE_WEAPON_NAME     = saved.BASE_WEAPON_NAME
      if (saved.OVERLAY_STYLE === 'refined' || saved.OVERLAY_STYLE === 'highcontrast') {
        Config.OVERLAY_STYLE = saved.OVERLAY_STYLE
      } else if (saved.OVERLAY_STYLE === 'standard') {
        Config.OVERLAY_STYLE = 'refined'  // migrate old 'standard' setting to 'refined'
      }
      if (saved.TRACKING_SOURCE === 'log' || saved.TRACKING_SOURCE === 'hybrid' || saved.TRACKING_SOURCE === 'zealfull') {
        Config.TRACKING_SOURCE = saved.TRACKING_SOURCE
      } else if (saved.TRACKING_SOURCE === 'zeal') {
        Config.TRACKING_SOURCE = 'hybrid'  // migrate old 'zeal' setting to 'hybrid'
      }
      if (typeof saved.windowX === 'number' && typeof saved.windowY === 'number') {
        savedWindowPos = { x: saved.windowX, y: saved.windowY }
      }
      if (typeof saved.DYNAMIC_WEAVING    === 'boolean') Config.DYNAMIC_WEAVING    = saved.DYNAMIC_WEAVING
      if (typeof saved.SHOW_OFFHAND_TIMER === 'boolean') Config.SHOW_OFFHAND_TIMER = saved.SHOW_OFFHAND_TIMER
      if (typeof saved.VOLUME_MASTER         === 'number')  Config.VOLUME_MASTER         = saved.VOLUME_MASTER
      if (typeof saved.VOLUME_PROC           === 'number')  Config.VOLUME_PROC           = saved.VOLUME_PROC
      if (typeof saved.VOLUME_EPIC           === 'number')  Config.VOLUME_EPIC           = saved.VOLUME_EPIC
      if (typeof saved.VOLUME_WU             === 'number')  Config.VOLUME_WU             = saved.VOLUME_WU
      if (typeof saved.BUFF_SOUND_ENABLED         === 'boolean') Config.BUFF_SOUND_ENABLED         = saved.BUFF_SOUND_ENABLED
      if (saved.ROOT_ALERT_MODE === 'off' || saved.ROOT_ALERT_MODE === 'voice') Config.ROOT_ALERT_MODE = saved.ROOT_ALERT_MODE
      else if (saved.ROOT_ALERT_MODE === 'on') Config.ROOT_ALERT_MODE = 'voice'  // migrate old value
      if (saved.TASH_ALERT_MODE === 'off' || saved.TASH_ALERT_MODE === 'voice') Config.TASH_ALERT_MODE = saved.TASH_ALERT_MODE
      else if (saved.TASH_ALERT_MODE === 'on') Config.TASH_ALERT_MODE = 'voice'  // migrate old value
      if (saved.SLOW_ALERT_MODE === 'off' || saved.SLOW_ALERT_MODE === 'voice') Config.SLOW_ALERT_MODE = saved.SLOW_ALERT_MODE
      else if (saved.SLOW_ALERT_MODE === 'on') Config.SLOW_ALERT_MODE = 'voice'  // migrate old value
      if (saved.SNARE_ALERT_MODE === 'off' || saved.SNARE_ALERT_MODE === 'voice') Config.SNARE_ALERT_MODE = saved.SNARE_ALERT_MODE
      else if (saved.SNARE_ALERT_MODE === 'on') Config.SNARE_ALERT_MODE = 'voice'  // migrate old value
      if (saved.ENRAGE_ALERT_MODE === 'off' || saved.ENRAGE_ALERT_MODE === 'voice' || saved.ENRAGE_ALERT_MODE === 'beep') {
        Config.ENRAGE_ALERT_MODE = saved.ENRAGE_ALERT_MODE
      } else if (typeof saved.ENRAGE_SOUND_ENABLED === 'boolean') {
        Config.ENRAGE_ALERT_MODE = saved.ENRAGE_SOUND_ENABLED ? 'beep' : 'off'  // migrate old boolean setting
      }
      // Five per-debuff repeat intervals were merged into one; adopt the old Root value (all five were 3000 by default).
      if (typeof saved.DEBUFF_AUDIO_DEBOUNCE_MS !== 'number' && typeof saved.ROOT_AUDIO_DEBOUNCE_MS === 'number') {
        Config.DEBUFF_AUDIO_DEBOUNCE_MS = saved.ROOT_AUDIO_DEBOUNCE_MS
      }
      if (typeof saved.AUDIO_ENABLED              === 'boolean') Config.AUDIO_ENABLED              = saved.AUDIO_ENABLED
      if (typeof saved.WINDOW_PINNED              === 'boolean') Config.WINDOW_PINNED              = saved.WINDOW_PINNED
      if (typeof saved.CLICK_THROUGH_ENABLED      === 'boolean') Config.CLICK_THROUGH_ENABLED      = saved.CLICK_THROUGH_ENABLED
      if (saved.ALWAYS_ON_TOP_MODE === 'standard' || saved.ALWAYS_ON_TOP_MODE === 'elevated' || saved.ALWAYS_ON_TOP_MODE === 'aggressive') {
        Config.ALWAYS_ON_TOP_MODE = saved.ALWAYS_ON_TOP_MODE
      }
      if (typeof saved.LEADERBOARD_CHARACTER_NAME  === 'string')  Config.LEADERBOARD_CHARACTER_NAME  = saved.LEADERBOARD_CHARACTER_NAME
      if (typeof saved.AUTO_DETECT_LOG             === 'boolean') Config.AUTO_DETECT_LOG             = saved.AUTO_DETECT_LOG
      if (Array.isArray(saved.IGNORED_CHARACTERS)) {
        Config.IGNORED_CHARACTERS = saved.IGNORED_CHARACTERS.filter((v: unknown) => typeof v === 'string')
      }
      Config.CHARACTER_MODES = cleanModes(saved.CHARACTER_MODES)
      if (typeof saved.ROGUE_MODE_ENABLED      === 'boolean') Config.ROGUE_MODE_ENABLED      = saved.ROGUE_MODE_ENABLED
      if (typeof saved.ROGUE_BACKSTAB_SET_NAME === 'string')  Config.ROGUE_BACKSTAB_SET_NAME = saved.ROGUE_BACKSTAB_SET_NAME
      if (typeof saved.ROGUE_MAX_HIT_TRACKING_ENABLED === 'boolean') Config.ROGUE_MAX_HIT_TRACKING_ENABLED = saved.ROGUE_MAX_HIT_TRACKING_ENABLED
      if (typeof saved.ROGUE_EVADE_TRACKING_ENABLED === 'boolean') Config.ROGUE_EVADE_TRACKING_ENABLED = saved.ROGUE_EVADE_TRACKING_ENABLED
      if (typeof saved.ROGUE_HASTENED_STEALTH_RANK === 'number') Config.ROGUE_HASTENED_STEALTH_RANK = Math.min(3, Math.max(0, saved.ROGUE_HASTENED_STEALTH_RANK))
      if (typeof saved.WEAVE_KEY_CODE     === 'number') Config.WEAVE_KEY_CODE     = saved.WEAVE_KEY_CODE
      if (typeof saved.WEAVE_KEY_DISPLAY  === 'string') Config.WEAVE_KEY_DISPLAY  = saved.WEAVE_KEY_DISPLAY
      if (typeof saved.BASE_WEAPON_DELAY === 'number') Config.BASE_WEAPON_DELAY = saved.BASE_WEAPON_DELAY
      if (saved.MAINHAND_ATTACK_TYPE === 'crush' || saved.MAINHAND_ATTACK_TYPE === 'slash' ||
          saved.MAINHAND_ATTACK_TYPE === 'pierce' || saved.MAINHAND_ATTACK_TYPE === 'punch') {
        Config.MAINHAND_ATTACK_TYPE = saved.MAINHAND_ATTACK_TYPE
      }
      // Everything described in shared/settings-schema.ts loads generically (validated + clamped); the
      // explicit lines above are only the settings with migrations or side effects.
      if (typeof saved.WINDOW_OPACITY === 'number') Config.WINDOW_OPACITY = Math.min(1, Math.max(0.3, saved.WINDOW_OPACITY))
      if (typeof saved.TARGET_POSITION_PCT === 'number') Config.TARGET_POSITION_PCT = Math.min(95, Math.max(2, saved.TARGET_POSITION_PCT))
      for (const key of SETTING_KEYS) {
        const v = coerceSetting(SETTINGS[key], saved[key])
        if (v !== undefined) (Config as Record<string, unknown>)[key] = v
      }
    }
  } catch {}
  defaultFlags = currentFlags()
  settingsLoaded = true
}

// Saving rewrites ~60 keys and rebuilds the Jump List, and used to run on every slider tick / window move.
// Calls now coalesce into one write ≤300ms later (it reads Config at write time, so it always saves the
// latest values); flushSettings() writes immediately on window close / quit.
let saveTimer: ReturnType<typeof setTimeout> | null = null
export function saveSettings(): void {
  if (!settingsLoaded || saveTimer) return
  saveTimer = setTimeout(() => { saveTimer = null; writeSettingsNow() }, 300)
}
function flushSettings(): void {
  if (!saveTimer) return
  clearTimeout(saveTimer); saveTimer = null
  writeSettingsNow()
}

function writeSettingsNow(): void {
  // Never persist before the saved file has been read — otherwise built-in defaults
  // (TRACKING_SOURCE 'log') would overwrite the user's last-used source.
  if (!settingsLoaded) return
  try {
    const pos = win ? win.getPosition() : null
    const data: Record<string, unknown> = {
      OFFHAND_WEAPON_DELAY: Config.OFFHAND_WEAPON_DELAY,
      OFFHAND_WEAPON_NAME:  Config.OFFHAND_WEAPON_NAME,
      BASE_WEAPON_DELAY:    Config.BASE_WEAPON_DELAY,
      BASE_WEAPON_NAME:     Config.BASE_WEAPON_NAME,
      OVERLAY_STYLE:        Config.OVERLAY_STYLE,
      WINDOW_OPACITY:       Config.WINDOW_OPACITY,
      TARGET_POSITION_PCT:  Config.TARGET_POSITION_PCT,
      TRACKING_SOURCE:      Config.TRACKING_SOURCE,
      DYNAMIC_WEAVING:      Config.DYNAMIC_WEAVING,
      SHOW_OFFHAND_TIMER:   Config.SHOW_OFFHAND_TIMER,
      VOLUME_MASTER:         Config.VOLUME_MASTER,
      VOLUME_PROC:           Config.VOLUME_PROC,
      VOLUME_EPIC:           Config.VOLUME_EPIC,
      VOLUME_WU:             Config.VOLUME_WU,
      BUFF_SOUND_ENABLED:        Config.BUFF_SOUND_ENABLED,
      AUDIO_ENABLED:             Config.AUDIO_ENABLED,
      WINDOW_PINNED:             Config.WINDOW_PINNED,
      CLICK_THROUGH_ENABLED:     Config.CLICK_THROUGH_ENABLED,
      ALWAYS_ON_TOP_MODE:        Config.ALWAYS_ON_TOP_MODE,
      LEADERBOARD_CHARACTER_NAME: Config.LEADERBOARD_CHARACTER_NAME,
      IGNORED_CHARACTERS:         Config.IGNORED_CHARACTERS,
      CHARACTER_MODES:            Config.CHARACTER_MODES,
      ROGUE_BACKSTAB_SET_NAME:    Config.ROGUE_BACKSTAB_SET_NAME,
      ROGUE_MAX_HIT_TRACKING_ENABLED: Config.ROGUE_MAX_HIT_TRACKING_ENABLED,
      ROGUE_EVADE_TRACKING_ENABLED: Config.ROGUE_EVADE_TRACKING_ENABLED,
      ROGUE_HASTENED_STEALTH_RANK: Config.ROGUE_HASTENED_STEALTH_RANK,
      MAINHAND_ATTACK_TYPE:       Config.MAINHAND_ATTACK_TYPE,
      AUTO_DETECT_LOG:            Config.AUTO_DETECT_LOG,
      WEAVE_KEY_CODE:             Config.WEAVE_KEY_CODE,
      WEAVE_KEY_DISPLAY:          Config.WEAVE_KEY_DISPLAY,
    }
    for (const key of SETTING_KEYS) data[key] = (Config as Record<string, unknown>)[key]   // schema-driven keys
    Object.assign(data, defaultFlags)   // Config holds the active character's values; those live in CHARACTER_MODES
    if (pos) { data.windowX = pos[0]; data.windowY = pos[1] }
    // Atomic write (tmp + rename) so a crash/kill mid-write can't leave a truncated file that
    // fails to parse on next launch and silently resets the tracking source to the default.
    const file = SETTINGS_FILE()
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8')
    fs.renameSync(tmp, file)
  } catch {}
  updateUserTasks()
}

/** Rebuilds the Windows taskbar/Start Menu Jump List. Jump List "Tasks" have no
 *  native checkbox/checked-state rendering (unlike the tray's Menu/MenuItem),
 *  so toggle items fake it with a "[x]"/"[ ]" prefix — this must be re-run any
 *  time one of those Config values changes so the prefix stays accurate. */
function updateUserTasks(): void {
  if (process.platform !== 'win32') return
  // Unpackaged (dev) runs launch electron.exe, which needs the app folder as its first argument.
  const appArg = app.isPackaged ? '' : `"${app.getAppPath()}" `
  // Jump List icons must be .ico/.exe/.dll (not PNG). In dev process.execPath is electron.exe, which
  // would show the default Electron icon, so point at the bundled .ico in both modes.
  const taskIcon = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.ico')
    : path.join(app.getAppPath(), 'src/icon/basketweaver.ico')
  const task = (args: string, title: string, description: string): Electron.Task => ({
    program:     process.execPath,
    arguments:   appArg + args,
    iconPath:    taskIcon,
    iconIndex:   0,
    title,
    description,
  })
  const check = (on: boolean) => on ? '[x]' : '[ ]'
  app.setUserTasks([
    task('--open-settings',         'Settings…',             'Open Basketweaver settings'),
    task('--select-log',            'Select Log File…',      'Choose the EQ log file to track'),
    task('--reset-track',           'Reset Track',           'Reset the current fight track'),
    task('--clear-buffs',           'Clear Buffs (AVT/SAV)', 'Clear Avatar/Savagery buff indicators'),
    task('--toggle-buff-sound',     `${check(Config.BUFF_SOUND_ENABLED)} Buff Notification Sounds`, 'Toggle buff notification sounds'),
    task('--reset-window-position', 'Reset Window Position', 'Move the overlay back to its default position'),
    task('--toggle-window-pin',     `${check(Config.WINDOW_PINNED)} Freeze Window Position`, 'Toggle locking the overlay window position'),
    task('--toggle-rogue-mode',     `${check(Config.ROGUE_MODE_ENABLED)} Rogue Mode (Backstab Tracking) [Alpha]`, 'Toggle Rogue Mode backstab tracking'),
    task('--toggle-audio',          `${check(Config.AUDIO_ENABLED)} Audio`, 'Toggle overlay audio'),
    task('--open-leaderboard',      'Leaderboard...',        'Open the Basketweaver leaderboard'),
    task('--quit',                  'Quit Basketweaver',     'Quit Basketweaver'),
  ])
}

export function setOverlayStyle(style: 'refined' | 'highcontrast'): void {
  Config.OVERLAY_STYLE = style
  saveSettings()
  if (!win) return
  // Re-apply pass-through after reload (renderer will re-capture on next hover)
  win.setIgnoreMouseEvents(true, { forward: true })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    win.loadURL(`${devUrl}?overlayStyle=${style}`)
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'), { query: { overlayStyle: style } })
  }
}

/** Returns true if the window center will land inside any display's work area. */
function isPosVisible(x: number, y: number): boolean {
  const w = Config.WINDOW_WIDTH
  const h = overlayHeight(Config)
  const cx = x + w / 2
  const cy = y + h / 2
  return screen.getAllDisplays().some(d => {
    const { x: dx, y: dy, width: dw, height: dh } = d.workArea
    return cx >= dx && cx <= dx + dw && cy >= dy && cy <= dy + dh
  })
}

/** Resize the overlay after its mode changed. It grows downward; near the bottom of the screen it moves up
 *  just enough to fit, and moves back down by up to that amount when it shrinks again. */
let tankShiftUp = 0
function applyOverlaySize(): void {
  if (!win) return
  const b = win.getBounds()
  const height = overlayHeight(Config)
  if (b.height === height) return
  let y = b.y
  if (height > b.height) {
    const { workArea } = screen.getDisplayMatching(b)
    const up = Math.max(0, Math.min(y - workArea.y, y + height - (workArea.y + workArea.height)))
    y -= up
    tankShiftUp += up
  } else {
    const down = Math.min(tankShiftUp, b.height - height)
    y += down
    tankShiftUp -= down
  }
  win.setBounds({ x: b.x, y, width: b.width, height })
}

// ── Modes (weave / rogue / tank), optionally per character ────

/** The user's toggles for characters without a mode of their own. Config holds the values in effect. */
let defaultFlags: ModeFlags = currentFlags()

function currentFlags(): ModeFlags {
  return { ROGUE_MODE_ENABLED: Config.ROGUE_MODE_ENABLED, TANKING_MODE: Config.TANKING_MODE, TANK_HIDE_TRACK: Config.TANK_HIDE_TRACK }
}

function modeState(): Record<string, unknown> {
  return { active: identifiedCharacterName, flags: currentFlags(), characters: Config.CHARACTER_MODES }
}

/** Put the active character's mode (or the defaults) into effect everywhere. */
function applyModes(): void {
  const key = findCharacter(Config.CHARACTER_MODES, identifiedCharacterName)
  Object.assign(Config, key ? CHARACTER_MODES[Config.CHARACTER_MODES[key]].flags : defaultFlags)
  win?.webContents.send(IPC.CONFIG_PATCH, { TANKING_MODE: Config.TANKING_MODE, TANK_HIDE_TRACK: Config.TANK_HIDE_TRACK })
  sendFlags()
  applyOverlaySize()
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(IPC.MODES_CHANGED, modeState())
}

/** A toggle was flipped (Settings, tray or Jump List). */
function setModes(patch: Partial<ModeFlags>): void {
  const next = changeFlags(currentFlags(), patch)
  const key = findCharacter(Config.CHARACTER_MODES, identifiedCharacterName)
  if (key) Config.CHARACTER_MODES[key] = modeOf(next)
  else defaultFlags = next
  applyModes()
  saveSettings()
}

/** The active character is known: apply its ignore setting and mode. */
function identifyCharacter(name: string): void {
  if (!name) return
  identifiedCharacterName = name
  updateOverlayAlwaysOnTop()
  applyModes()
}

export function resetWindowPosition(): void {
  if (!win) return
  tankShiftUp = 0
  const { x: dx, y: dy, width: dw, height: dh } = screen.getPrimaryDisplay().workArea
  const [w, h] = win.getSize()
  const nx = Math.trunc(dx + (dw - w) / 2)
  const ny = Math.trunc(dy + dh - h - 80)
  win.setPosition(nx, ny)
  saveSettings()
}

export function createSettingsWindow(): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.focus()
    return
  }

  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '../../src/icon/basketweaver-icon-256.png')

  settingsWin = new BrowserWindow({
    width:  540,
    height: 740,
    title:  'Basketweaver Settings',
    icon:   iconPath,
    resizable:   false,
    minimizable: true,
    maximizable: false,
    skipTaskbar: false,
    webPreferences: {
      preload:          path.join(__dirname, '../preload/settings.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
  })

  // Keep above the DPS overlay, which is also always-on-top and can otherwise
  // reclaim the topmost z-order (e.g. when a setting change re-asserts it via
  // updateOverlayAlwaysOnTop), blocking clicks on whatever it visually covers.
  // Must match the overlay's highest possible level ('screen-saver', used by
  // ALWAYS_ON_TOP_MODE 'elevated'/'aggressive' — see applyAlwaysOnTop) rather
  // than 'floating', which those modes outrank, or Settings becomes unclickable
  // underneath the overlay.
  settingsWin.setAlwaysOnTop(true, 'screen-saver')

  settingsWin.setMenu(null)

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    // Derive the settings page URL from the index URL
    const base = devUrl.replace(/[?#].*$/, '').replace(/\/[^/]*\.html$/, '')
    settingsWin.loadURL(`${base}/settings.html`)
  } else {
    settingsWin.loadFile(path.join(__dirname, '../renderer/settings.html'))
  }

  settingsWin.on('closed', () => {
    settingsWin = null
    learnKeyHandler = null
  })
}

// ── Zeal update check ──────────────────────────────────────────
// Compares the Zeal version detected in-game (via "/zeal version" — see
// zeal-reader.ts) against GitHub's latest release. Both pieces of info arrive
// independently and asynchronously (network fetch vs. the player eventually
// running the command), so this just re-checks cheaply on a timer rather than
// threading a callback through both.

let latestZealVersion: string | null = null
let zealUpdateNotified = false
let zealUpdateCheckTimer: ReturnType<typeof setInterval> | null = null

async function refreshLatestZealVersion(): Promise<void> {
  const version = await fetchLatestZealVersion()
  if (version) latestZealVersion = version
}

function maybeNotifyZealOutdated(): void {
  if (zealUpdateNotified || !latestZealVersion || !activeZealReader) return
  const installed = activeZealReader.getStatus().zealVersion
  if (!installed || !isZealOutdated(installed, latestZealVersion)) return

  zealUpdateNotified = true
  const message = `Zeal update available: you have v${installed}, latest is v${latestZealVersion}`
  debugMonitor.logAnomaly('warn', 'zeal-version', message, { installed, latest: latestZealVersion })
  win?.webContents.send(IPC.GAME_EVENT, {
    type: EvType.WARNING_BANNER, ts: performance.now(),
    data: { message, code: 'zeal-outdated', level: 'info' },
  })
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('zeal-update-available', { installed, latest: latestZealVersion })
  }
}

function startZealUpdateCheck(): void {
  if (zealUpdateCheckTimer) return
  refreshLatestZealVersion().then(maybeNotifyZealOutdated)
  // Cheap no-network recheck every 30s (covers the installed version showing up
  // after the GitHub fetch already completed); re-fetches GitHub every 6 hours.
  let ticks = 0
  zealUpdateCheckTimer = setInterval(() => {
    ticks++
    if (ticks % 720 === 0) {  // 720 * 30s = 6h
      refreshLatestZealVersion().then(maybeNotifyZealOutdated)
    } else {
      maybeNotifyZealOutdated()
    }
  }, 30_000)
}

// ── Auto log detection ────────────────────────────────────────

let autoDetectTimer: ReturnType<typeof setInterval> | null = null
const autoDetectPrevSizes = new Map<string, number>()

function normalizePath(p: string): string {
  return path.normalize(p).toLowerCase()
}

function startAutoDetect(): void {
  stopAutoDetect()
  if (Config.TRACKING_SOURCE === 'zealfull') return   // the pipe's character picks the log
  const dir = lastLogPath ? path.dirname(lastLogPath) : null
  if (!dir) return

  autoDetectTimer = setInterval(() => {
    const currentNorm = normalizePath(lastLogPath)
    try {
      const files = fs.readdirSync(dir).filter(f => /^eqlog_.+\.txt$/i.test(f))
      for (const file of files) {
        const fullPath = path.join(dir, file)
        try {
          const stat = fs.statSync(fullPath)
          const prev = autoDetectPrevSizes.get(fullPath) ?? stat.size
          autoDetectPrevSizes.set(fullPath, stat.size)
          if (stat.size > prev && normalizePath(fullPath) !== currentNorm) {
            console.log(`[AutoDetect] Switching to active log: ${fullPath}`)
            handleLogSelected(fullPath)
            // Restart watcher with the new directory (may be same dir, but clears stale sizes)
            startAutoDetect()
            return
          }
        } catch {}
      }
    } catch {}
  }, 2000)
}

function stopAutoDetect(): void {
  if (autoDetectTimer) {
    clearInterval(autoDetectTimer)
    autoDetectTimer = null
  }
  autoDetectPrevSizes.clear()
}

// ── App lifecycle ─────────────────────────────────────────────

let win:          BrowserWindow | null = null
let settingsWin:  BrowserWindow | null = null
// Held for the app's lifetime: Electron can garbage-collect an unreferenced Tray and the icon silently vanishes.
let appTray: Electron.Tray | null = null
let leaderboardWin: BrowserWindow | null = null
let stopLog:       (() => void) | null  = null
let stopDamageLog: (() => void) | null  = null
let stopZeal:      (() => void) | null  = null
let activeZealReader: ZealReader | null = null
let activeLogReader: import('./log-reader').LogReader | null = null
let activeDamageReader: import('./log-reader').LogReader | null = null   // hybrid's second reader — also needs attack-type updates
let lastLogPath = ''
// The character identified from the log filename / Zeal pipe — distinct from
// Config.LEADERBOARD_CHARACTER_NAME, which the user can freely edit in Settings
// for leaderboard-submission purposes. Only this drives the ignore-list check.
let identifiedCharacterName = ''

// Most recent zone name from "You have entered X." — used to disambiguate
// raid bosses whose NPC name is reused across two distinct encounters.
let currentZoneName = ''

let leaderboardManager: LeaderboardManager

function createWindow(): void {
  const { x: dx, y: dy, width: dw, height: dh } = screen.getPrimaryDisplay().workArea
  const w = Config.WINDOW_WIDTH
  const h = overlayHeight(Config)

  const defaultX = Math.trunc(dx + (dw - w) / 2)
  const defaultY = Math.trunc(dy + dh - h - 80)
  const usePos = savedWindowPos && isPosVisible(savedWindowPos.x, savedWindowPos.y)
    ? savedWindowPos
    : { x: defaultX, y: defaultY }

  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '../../src/icon/basketweaver-icon-256.png')

  win = new BrowserWindow({
    width:  w,
    height: h,
    x: usePos.x,
    y: usePos.y,
    icon: iconPath,
    title: 'Basketweaver',

    // Overlay properties
    frame:       false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: false,  // keep in taskbar so users can find it
    resizable:   false,
    movable:     false,

    // Renderer options
    webPreferences: {
      preload:        path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration:  false,
      autoplayPolicy:   'no-user-gesture-required',
    },
  })

  // Set initial opacity
  win.setOpacity(Config.WINDOW_OPACITY)
  updateOverlayAlwaysOnTop()

  // Load the renderer — electron-vite sets ELECTRON_RENDERER_URL in dev mode
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    win.loadURL(`${devUrl}?overlayStyle=${Config.OVERLAY_STYLE}`)
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'), { query: { overlayStyle: Config.OVERLAY_STYLE } })
  }

  win.on('moved', () => saveSettings())
  win.on('close', () => flushSettings())
  win.on('closed', () => { win = null; stopAlwaysOnTopReassert() })
}

// ── Reader management ─────────────────────────────────────────

function stopAllReaders(): void {
  if (stopLog)       { stopLog();       stopLog       = null }
  if (stopDamageLog) { stopDamageLog(); stopDamageLog = null }
  if (stopZeal)      { stopZeal();      stopZeal      = null }
  activeLogReader = null
  activeDamageReader = null
  activeZealReader = null
}

/** Push the overlay's on/off state (audio, buff sound, pin, rogue, dynamic weaving, offhand timer) as absolute values. */
function sendFlags(): void {
  win?.webContents.send(IPC.APPLY_FLAGS, overlayFlags(Config))
}

// COMBAT_START is emitted on nearly every swing/damage line and the overlay only needs it to start a fight or
// refresh a 10s idle timer — so forward at most one per 400ms, and never swallow the first one after a fight ends.
let lastCombatStartForwardedAt = 0
function forwardEvent(ev: GameEvent): void {
  if (ev.type === EvType.COMBAT_START) {
    const t = performance.now()
    if (t - lastCombatStartForwardedAt < 400) return
    lastCombatStartForwardedAt = t
  } else if (ev.type === EvType.MOB_DIED || ev.type === EvType.COMBAT_END) {
    lastCombatStartForwardedAt = 0
  }
  // Weave Trace: every classified event as the main process hands it to the overlay. `evTs` is the
  // reader's own timestamp (main-process performance.now clock); `t` is the epoch send time.
  if (weaveTrace.active) weaveTrace.record('main', 'event-out', { type: ev.type, evTs: ev.ts, data: ev.data })
  // When a weapon is detected, update the active log reader's attack-type regexes
  // so miss patterns stay in sync (e.g. switching to a slash weapon mid-session).
  if (ev.type === EvType.WEAPON_DETECTED && activeLogReader) {
    activeLogReader.updateAttackType(Config.MAINHAND_ATTACK_TYPE)
    activeDamageReader?.updateAttackType(Config.MAINHAND_ATTACK_TYPE)
  }
  // Mainhand and offhand weapon auto-detection (from /mystats "Melee Primary"/"Melee
  // Secondary" lines) update Config directly in the reader; persist and refresh the
  // Settings window here so a reopened window shows the detected weapon immediately.
  if ((ev.type === EvType.WEAPON_DETECTED || ev.type === EvType.OFFHAND_WEAPON_DETECTED)) {
    saveCharacterWeapons()
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send('character-weapons-loaded', {
        BASE_WEAPON_DELAY:    Config.BASE_WEAPON_DELAY,
        BASE_WEAPON_NAME:     Config.BASE_WEAPON_NAME,
        MAINHAND_ATTACK_TYPE: Config.MAINHAND_ATTACK_TYPE,
        OFFHAND_WEAPON_DELAY: Config.OFFHAND_WEAPON_DELAY,
        OFFHAND_WEAPON_NAME:  Config.OFFHAND_WEAPON_NAME,
      })
    }
  }
  if (ev.type === EvType.ZONE_CHANGED) {
    currentZoneName = String(ev.data?.zone ?? '')
  }
  win?.webContents.send(IPC.GAME_EVENT, ev)
}

function startReader(logPath: string): void {
  stopAllReaders()
  lastLogPath = logPath
  Config.TRACKING_SOURCE = 'log'
  saveSettings()

  const reader = new LogReader(logPath, Config, forwardEvent)
  activeLogReader = reader
  stopLog = reader.start()
  saveLastLog(logPath)
  console.log(`[Basketweaver] Tailing: ${logPath}`)
}

function startHybridReader(): void {
  stopAllReaders()
  Config.TRACKING_SOURCE = 'hybrid'
  saveSettings()

  // Zeal handles timing/state; strip damage from its hit events so that
  // the damageOnly log reader below is the sole source for DPS values.
  function forwardZealEvent(ev: GameEvent): void {
    if (ev.type === EvType.MAINHAND_CRUSH || ev.type === EvType.FIST_ATTACK || ev.type === EvType.BACKSTAB_ATTACK) {
      ev = { ...ev, data: { ...ev.data, damage: 0 } }
    } else if (ev.type === EvType.MISC_DAMAGE) {
      return  // suppressed; log reader emits LOG_DAMAGE for these
    }
    forwardEvent(ev)
  }

  const zealReader = new ZealReader(Config, forwardZealEvent, (name) => {
    identifyCharacter(name)
    // ZealReader already populated Config.LEADERBOARD_CHARACTER_NAME (if the
    // user hadn't already set one). Propagate it to the overlay/settings
    // renderers — each runs its own Config instance — and persist it, so
    // leaderboard uploads have a character name even when no log file was
    // ever manually selected.
    win?.webContents.send(IPC.CHARACTER_DETECTED, Config.LEADERBOARD_CHARACTER_NAME)
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send(IPC.CHARACTER_DETECTED, Config.LEADERBOARD_CHARACTER_NAME)
    }
    saveSettings()
  }, configDir())
  activeZealReader = zealReader
  stopZeal = zealReader.start()

  if (lastLogPath) {
    // missOnly + noBandolier: log handles misses; Zeal pipe owns bandolier detection
    const missReader = new LogReader(lastLogPath, Config, forwardEvent,
      { missOnly: true, noBandolier: true })
    activeLogReader = missReader
    stopLog = missReader.start()

    // damageOnly: log is the authoritative source for all damage values
    const damageReader = new LogReader(lastLogPath, Config, forwardEvent,
      { damageOnly: true, noGlobal: true })
    activeDamageReader = damageReader
    stopDamageLog = damageReader.start()
  }
  console.log('[Basketweaver] Hybrid tracking active (Zeal hits + Log misses + Log damage)')
}

/** Newest eqlog_<name>_*.txt in `dir` (by mtime), or '' when there is none. */
function findCharacterLog(dir: string, name: string): string {
  if (!dir || !name) return ''
  const prefix = `eqlog_${name}_`.toLowerCase()
  let best = '', bestMtime = 0
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.toLowerCase().startsWith(prefix) || !/\.txt$/i.test(f)) continue
      const full = path.join(dir, f)
      try {
        const m = fs.statSync(full).mtimeMs
        if (m > bestMtime) { bestMtime = m; best = full }
      } catch {}
    }
  } catch {}
  return best
}

/** Zeal Full's only use of the chat log: debuff alerts and Technique of Master Wu, which the pipe can't see.
 *  Swings, damage and crits still come only from the pipe (`noDamage`), so nothing is double counted.
 *  `explicitPath` (user picked a file) wins; otherwise the log of the pipe's character in the last-used log folder. */
function startZealLogSidecar(name: string, explicitPath = ''): void {
  if (stopDamageLog) { stopDamageLog(); stopDamageLog = null }
  activeDamageReader = null
  let target = explicitPath
  if (!target) {
    const dir = lastLogPath ? path.dirname(lastLogPath) : path.dirname(loadLastLog() || '')
    target = findCharacterLog(dir === '.' ? '' : dir, name)
  }
  if (!target || !fs.existsSync(target)) {
    const message = `Debuff alerts / Master Wu need the chat log — none found${name ? ` for ${name}` : ''}. Use Settings > Select Log File.`
    debugMonitor.logAnomaly('warn', 'zeal-log-sidecar', message, { name, dir: lastLogPath ? path.dirname(lastLogPath) : '' })
    win?.webContents.send(IPC.GAME_EVENT, { type: EvType.WARNING_BANNER, ts: performance.now(), data: { message, level: 'warn' } })
    return
  }
  lastLogPath = target
  saveLastLog(target)
  const reader = new LogReader(target, Config, forwardEvent, { noDamage: true })
  activeDamageReader = reader
  stopDamageLog = reader.start()
  console.log(`[Basketweaver] Zeal Full: reading ${path.basename(target)} for debuff alerts / Master Wu`)
  debugMonitor.logAnomaly('debug', 'zeal-log-sidecar', `Reading ${path.basename(target)} for debuff alerts / Master Wu`, { target })
  win?.webContents.send(IPC.GAME_EVENT, { type: EvType.WARNING_BANNER, ts: performance.now(), data: { message: `Debuffs / Wu: ${path.basename(target)}`, level: 'info' } })
}

/** Zeal Full: the Zeal pipe is the data source for everything swing-related — swing hand
 *  (mainhand/offhand), hits, misses and damage all come from the pipe's melee messages (Zeal 1.5.2+,
 *  "/pipemelee on"), so nothing needs to be inferred from timing. The chat log is only tailed for
 *  debuff alerts and Master Wu (see startZealLogSidecar). */
function startZealFullReader(): void {
  stopAllReaders()
  Config.TRACKING_SOURCE = 'zealfull'
  saveSettings()

  let announcedName = ''
  let sidecarName = ''
  const zealReader = new ZealReader(Config, forwardEvent, (name) => {
    identifyCharacter(name)
    // No log file names the character here, so the pipe's character IS the active player: it also
    // drives the leaderboard name (as a log filename does in Log mode) and that character's weapons.
    // Zeal itself only fills LEADERBOARD_CHARACTER_NAME when empty, which left the overlay stuck on
    // whichever name was saved.
    Config.LEADERBOARD_CHARACTER_NAME = name
    applyCharacterWeapons(name, true)
    win?.webContents.send(IPC.CHARACTER_DETECTED, name)
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send(IPC.CHARACTER_DETECTED, name)
    }
    // The overlay shows "No log file selected" until it is told a source exists; the banner reads
    // "Log: Zeal - <character whose pipe was detected>" and follows a character switch.
    if (announcedName !== name) {
      announcedName = name
      win?.webContents.send(IPC.LOG_SELECTED, `Zeal - ${name}`)
    }
    saveSettings()
    // Last: applyCharacterWeapons above may restart this whole reader (attack type changed), which would
    // tear a sidecar started earlier down again. Only the still-active reader may start it.
    if (sidecarName !== name && activeZealReader === zealReader) { sidecarName = name; startZealLogSidecar(name) }
  }, configDir(), { full: true })
  activeZealReader = zealReader
  stopZeal = zealReader.start()
  console.log('[Basketweaver] Zeal Full tracking active (Zeal pipe + log sidecar for debuffs/Wu)')
}

function isZealSource(): boolean {
  return Config.TRACKING_SOURCE === 'hybrid' || Config.TRACKING_SOURCE === 'zealfull'
}

export function setTrackingSource(source: 'log' | 'hybrid' | 'zealfull'): void {
  if (source === 'zealfull') {
    startZealFullReader()
  } else if (source === 'hybrid') {
    startHybridReader()
  } else {
    if (lastLogPath) {
      startReader(lastLogPath)
    } else {
      stopAllReaders()
      Config.TRACKING_SOURCE = 'log'
      saveSettings()
    }
  }
}

// ── File picker ───────────────────────────────────────────────

async function pickLogFile(): Promise<string | null> {
  if (!win) return null
  const result = await dialog.showOpenDialog(win, {
    title:      'Select EverQuest Log File',
    properties: ['openFile'],
    filters: [
      { name: 'Text log files', extensions: ['txt'] },
      { name: 'Log files',      extensions: ['log'] },
      { name: 'All files',      extensions: ['*']   },
    ],
  })
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

// ── Ignored characters / overlay always-on-top ──────────────────

function isCharacterIgnored(name: string): boolean {
  if (!name) return false
  const n = name.trim().toLowerCase()
  return Config.IGNORED_CHARACTERS.some(c => c.trim().toLowerCase() === n)
}

let alwaysOnTopReassertTimer: ReturnType<typeof setInterval> | null = null

function stopAlwaysOnTopReassert(): void {
  if (alwaysOnTopReassertTimer) {
    clearInterval(alwaysOnTopReassertTimer)
    alwaysOnTopReassertTimer = null
  }
}

/** Apply the overlay's always-on-top state per the configured mode. */
function applyAlwaysOnTop(enable: boolean): void {
  if (!win) return
  if (!enable) {
    stopAlwaysOnTopReassert()
    win.setAlwaysOnTop(false)
    return
  }
  const level = Config.ALWAYS_ON_TOP_MODE === 'standard' ? undefined : 'screen-saver'
  if (level) win.setAlwaysOnTop(true, level)
  else win.setAlwaysOnTop(true)

  if (Config.ALWAYS_ON_TOP_MODE === 'aggressive') {
    if (!alwaysOnTopReassertTimer) {
      alwaysOnTopReassertTimer = setInterval(() => {
        if (win && !win.isDestroyed()) win.setAlwaysOnTop(true, 'screen-saver')
      }, 2000)
    }
  } else {
    stopAlwaysOnTopReassert()
  }
}

/** Keep the overlay's always-on-top state in sync with the active character and mode. */
function updateOverlayAlwaysOnTop(): void {
  if (!win) return
  applyAlwaysOnTop(!isCharacterIgnored(identifiedCharacterName))
}

/** Handle a newly selected log file, respecting the current tracking mode. */
function handleLogSelected(p: string): void {
  lastLogPath = p
  saveLastLog(p)
  if (Config.TRACKING_SOURCE === 'zealfull') {
    // The pipe owns identity and swings; a picked log only feeds debuff alerts / Master Wu.
    startZealLogSidecar('', p)
    return
  }
  const name = characterFromLog(p)
  if (name) {
    identifyCharacter(name)
    Config.LEADERBOARD_CHARACTER_NAME = name
    applyCharacterWeapons(name, true)
  }
  if (Config.TRACKING_SOURCE === 'hybrid') {
    startHybridReader()
  } else {
    startReader(p)
  }
  win?.webContents.send(IPC.LOG_SELECTED, p)
}

// ── Leaderboard upload (shared by the live-fight path and the retry queue) ──

const MAX_UPLOAD_ATTEMPTS = 20
const UPLOAD_RETRY_INTERVAL_MS = 5 * 60 * 1000   // 5 minutes
const UPLOAD_RETRY_INITIAL_DELAY_MS = 30 * 1000  // let network/DB settle after launch

/**
 * Attempt to upload one record. `attempted` tells the caller whether a real
 * network request was made (vs. skipped for opt-out / missing key / not on
 * the allowlist) — only genuinely attempted uploads should be marked
 * uploaded/pending, since the other skip reasons won't resolve by retrying.
 */
async function attemptLeaderboardUpload(record: EncounterRecord): Promise<{ ok: boolean; rank?: number; attempted: boolean }> {
  if (Config.LEADERBOARD_OPT_OUT) {
    leaderboardManager.log(`[Leaderboard] Skipping upload for "${record.mobName}" (user opted out)`)
    return { ok: false, attempted: false }
  }
  if (!record.characterName) {
    leaderboardManager.log(`[Leaderboard] Skipping upload for "${record.mobName}" (no character name on record)`)
    return { ok: false, attempted: false }
  }
  if (!__LEADERBOARD_WORKER_URL__ || !__LEADERBOARD_API_KEY__) {
    leaderboardManager.log(`[Leaderboard] Skipping upload for "${record.mobName}" (build is missing worker URL/API key)`)
    return { ok: false, attempted: false }
  }
  if (!LeaderboardManager.isOnlineEligible(record.mobName)) {
    leaderboardManager.log(`[Leaderboard] Skipping upload for "${record.mobName}" (not on allowlist)`)
    return { ok: false, attempted: false }
  }
  const result = await leaderboardManager.upload(record, __LEADERBOARD_WORKER_URL__, __LEADERBOARD_API_KEY__)
  leaderboardManager.log(`[Leaderboard] Upload ${result.ok ? 'OK' : 'FAILED'} for "${record.mobName}" (v${record.appVersion}, char "${record.characterName}"` +
    `${result.rank ? `, rank #${result.rank}` : ''})`)
  if (result.ok) {
    leaderboardManager.markUploaded(record.id)
  } else {
    leaderboardManager.markUploadFailed(record.id)
  }
  return { ok: result.ok, rank: result.rank, attempted: true }
}

/** Sweep local records for anything still owed an upload attempt (previous
 *  attempts hit a network/HTTP error) and retry them one at a time. */
async function retryPendingUploads(): Promise<void> {
  const pending = leaderboardManager.getPendingUploads(MAX_UPLOAD_ATTEMPTS)
  for (const record of pending) {
    const result = await attemptLeaderboardUpload(record)
    if (result.ok && result.rank && result.rank <= 3) {
      win?.webContents.send(IPC.LEADERBOARD_RANK, { mobName: record.mobName, rank: result.rank })
    }
  }
}

function startLeaderboardRetryLoop(): void {
  setTimeout(() => { retryPendingUploads() }, UPLOAD_RETRY_INITIAL_DELAY_MS)
  setInterval(() => { retryPendingUploads() }, UPLOAD_RETRY_INTERVAL_MS)
}

// ── IPC handlers ──────────────────────────────────────────────

function setupIPC(): void {
  ipcMain.on(IPC.QUIT, () => app.quit())

  ipcMain.on(IPC.FIGHT_HISTORY_UPDATE, (_e, fights: { label: string, full: string }[]) => updateFightHistory(fights))

  ipcMain.on(IPC.TOP_RECORDS_UPDATE, (_e, data: { crits: HitRecord[], hugeRounds: HitRecord[] }) => {
    updateTopRecords(data.crits, data.hugeRounds)
  })

  ipcMain.on('move-window-delta', (_e, dx: number, dy: number) => {
    if (!win) return
    const [x, y] = win.getPosition()
    win.setPosition(x + dx, y + dy)
  })

  // Mouse pass-through: by default the overlay ignores mouse input so clicks
  // go to the game underneath. When the renderer detects hover it captures
  // temporarily, then releases after mouseup or mouseleave.
  ipcMain.on(IPC.CAPTURE_MOUSE, () => win?.setIgnoreMouseEvents(false))
  ipcMain.on(IPC.RELEASE_MOUSE, () => win?.setIgnoreMouseEvents(true, { forward: true }))

  // Status reply from renderer (used by tray menu refresh)
  ipcMain.handle(IPC.GET_LOG_CHARACTERS, () => {
    const dir = lastLogPath ? path.dirname(lastLogPath) : null
    if (!dir) return []
    try {
      const files = fs.readdirSync(dir).filter(f => /^eqlog_.+\.txt$/i.test(f))
      const names = new Set<string>()
      for (const file of files) {
        const m = file.match(/^eqlog_([^_]+)_/i)
        if (m) names.add(m[1])
      }
      return [...names].sort((a, b) => a.localeCompare(b))
    } catch {
      return []
    }
  })

  ipcMain.handle(IPC.ZEAL_STATUS_GET, () => {
    if (!isZealSource() || !activeZealReader) {
      return {
        pipeConnected: false, characterName: '', msSinceLastSwingData: null,
        eqProcessFound: false, lastPipeError: null, scanError: null,
        zealVersion: null,
      }
    }
    return activeZealReader.getStatus()
  })

  ipcMain.handle(IPC.ZEAL_DIAGNOSTICS_COPY, () => {
    // One-click report path for "Zeal doesn't connect for me" — most affected users
    // never open Settings or know zeal-reader.log exists, so without this the only
    // report that reaches the developer is "it doesn't work," with none of the detail
    // (which error code, which OS build, packaged vs dev) needed to fix the real cause.
    const status = isZealSource() && activeZealReader
      ? activeZealReader.getStatus()
      : null
    const lines = [
      `Basketweaver ${app.getVersion()} (${app.isPackaged ? 'packaged' : 'dev'})`,
      `OS: ${process.platform} ${os.release()} (${process.arch})`,
      `TRACKING_SOURCE: ${Config.TRACKING_SOURCE}`,
      `eqProcessFound: ${status?.eqProcessFound ?? 'n/a (not in a Zeal tracking mode)'}`,
      `pipeConnected: ${status?.pipeConnected ?? 'n/a'}`,
      `scanError: ${status?.scanError ?? 'none'}`,
      `lastPipeError: ${status?.lastPipeError ?? 'none'}`,
      `zealVersion: ${status?.zealVersion ?? 'not detected'}`,
    ]
    clipboard.writeText(lines.join('\n'))
    return true
  })

  ipcMain.handle(IPC.ZEAL_LOG_OPEN, async () => {
    const logPath = path.join(configDir(), 'zeal-reader.log')
    flushCappedLogs()   // the file may be a few hundred ms behind
    if (!fs.existsSync(logPath)) {
      fs.writeFileSync(logPath, '', 'utf8')
    }
    const err = await shell.openPath(logPath)
    return err ? err : null
  })

  // Renderer-detected anomalies (overlay/audio) forwarded into the same ring buffer
  // that main-process classification tracing and anomaly detection write to.
  ipcMain.on(IPC.DEBUG_LOG_EVENT, (_e, entry: DebugEntryInput) => {
    debugMonitor.record(entry)
  })

  // ── Weave Trace (opt-in high-detail recording; Settings → Weave Trace) ──
  ipcMain.on(IPC.WEAVE_TRACE_ENTRY, (_e, entry: TraceEntry) => {
    if (entry && typeof entry.t === 'number' && typeof entry.kind === 'string') weaveTrace.recordEntry(entry)
  })
  ipcMain.handle(IPC.WEAVE_TRACE_STATUS, () => ({ active: weaveTrace.active, count: weaveTrace.count }))
  ipcMain.handle(IPC.WEAVE_TRACE_SET, (_e, on: boolean) => {
    if (on) weaveTrace.start(); else weaveTrace.stop()
    win?.webContents.send(IPC.WEAVE_TRACE_STATE, weaveTrace.active)
    return { active: weaveTrace.active, count: weaveTrace.count }
  })
  ipcMain.handle(IPC.WEAVE_TRACE_EXPORT, async (): Promise<{ ok: boolean; path?: string; error?: string; count?: number }> => {
    const entries = weaveTrace.getSorted()
    if (entries.length === 0) return { ok: false, error: 'nothing recorded' }
    const header = {
      generatedAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      trackingSource: Config.TRACKING_SOURCE,
      recordingStartedAtEpochMs: weaveTrace.startedAtEpoch,
      entryCount: entries.length,
      oldestEntriesDropped: weaveTrace.droppedCount,
      timeNote: "t = epoch ms (sub-ms). src 'pipe' = raw Zeal pipe data, 'main' = main-process classification, " +
        "'renderer' = overlay (rt = overlay clock; runway.* are ms relative to that entry's rt).",
      config: {
        MAINHAND_ATTACK_TYPE: Config.MAINHAND_ATTACK_TYPE, BASE_WEAPON_DELAY: Config.BASE_WEAPON_DELAY,
        OFFHAND_WEAPON_DELAY: Config.OFFHAND_WEAPON_DELAY, PUNCH_INTERVAL: Config.PUNCH_INTERVAL,
        GOOD_WINDOW: Config.GOOD_WINDOW, WEAVE_WINDOW_MS: Config.WEAVE_WINDOW_MS,
        LATENCY_COMPENSATION: Config.LATENCY_COMPENSATION, KEYSTROKE_GRADING: Config.KEYSTROKE_GRADING,
        INFERRED_DW_CHECKS: Config.INFERRED_DW_CHECKS, DW_ROLL_FAIL_DELAY_MS: Config.DW_ROLL_FAIL_DELAY_MS,
        DW_KEY_AFTER_MAINHAND_MS: Config.DW_KEY_AFTER_MAINHAND_MS, POSITIVE_AUDIO_IN_WINDOW: Config.POSITIVE_AUDIO_IN_WINDOW,
        FIST_SOUND_ON_MISS: Config.FIST_SOUND_ON_MISS, WEAVE_KEY_CODE: Config.WEAVE_KEY_CODE,
        OFFHAND_CRUSH_ENABLED: Config.OFFHAND_CRUSH_ENABLED, DYNAMIC_WEAVING: Config.DYNAMIC_WEAVING,
      },
    }
    const saveOptions = {
      title: 'Export Weave Trace',
      defaultPath: path.join(app.getPath('documents'), `basketweaver-weave-trace-${Date.now()}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }
    // Parent the dialog to the Settings window (where the button is). Parented to the overlay it can
    // open behind Settings and look like nothing happened.
    const parent = settingsWin && !settingsWin.isDestroyed() ? settingsWin : win
    if (parent && !parent.isDestroyed()) parent.focus()
    const result = parent ? await dialog.showSaveDialog(parent, saveOptions) : await dialog.showSaveDialog(saveOptions)
    if (result.canceled || !result.filePath) return { ok: false, error: 'canceled' }
    try {
      // One entry per line so the file can be grepped / diffed / read in order.
      const NL = String.fromCharCode(10)
      const body = '{"header":' + JSON.stringify(header) + ',' + NL + '"entries":[' + NL +
        entries.map(e => JSON.stringify(e)).join(',' + NL) + NL + ']}' + NL
      fs.writeFileSync(result.filePath, redact(body), 'utf8')
      return { ok: true, path: result.filePath, count: entries.length }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle(IPC.DEBUG_EXPORT, async (): Promise<{ ok: boolean; path?: string; error?: string }> => {
    const report = buildDebugReport()
    const saveOptions = {
      title: 'Export Debug Report',
      defaultPath: path.join(app.getPath('documents'), `basketweaver-debug-${Date.now()}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, saveOptions) : await dialog.showSaveDialog(saveOptions)
    if (result.canceled || !result.filePath) return { ok: false, error: 'canceled' }
    try {
      fs.writeFileSync(result.filePath, redact(JSON.stringify(report, null, 2)), 'utf8')
      return { ok: true, path: result.filePath }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle(IPC.SETTINGS_GET, () => ({
    ...Object.fromEntries(SETTING_KEYS.map(k => [k, (Config as Record<string, unknown>)[k]])),   // schema-driven keys
    APP_VERSION:              app.getVersion(),
    VOLUME_MASTER:            Config.VOLUME_MASTER,
    VOLUME_PROC:              Config.VOLUME_PROC,
    VOLUME_EPIC:              Config.VOLUME_EPIC,
    VOLUME_WU:                Config.VOLUME_WU,
    TRACKING_SOURCE:          Config.TRACKING_SOURCE,
    OVERLAY_STYLE:            Config.OVERLAY_STYLE,
    BASE_WEAPON_DELAY:        Config.BASE_WEAPON_DELAY,
    BASE_WEAPON_NAME:         Config.BASE_WEAPON_NAME,
    OFFHAND_WEAPON_DELAY:     Config.OFFHAND_WEAPON_DELAY,
    OFFHAND_WEAPON_NAME:      Config.OFFHAND_WEAPON_NAME,
    PUNCH_INTERVAL:           Config.PUNCH_INTERVAL,
    TARGET_POSITION_PCT:      Config.TARGET_POSITION_PCT,
    WINDOW_OPACITY:           Config.WINDOW_OPACITY,
    DYNAMIC_WEAVING:          Config.DYNAMIC_WEAVING,
    SHOW_OFFHAND_TIMER:       Config.SHOW_OFFHAND_TIMER,
    BUFF_SOUND_ENABLED:       Config.BUFF_SOUND_ENABLED,
    AUDIO_ENABLED:            Config.AUDIO_ENABLED,
    WINDOW_PINNED:            Config.WINDOW_PINNED,
    CLICK_THROUGH_ENABLED:    Config.CLICK_THROUGH_ENABLED,
    ALWAYS_ON_TOP_MODE:       Config.ALWAYS_ON_TOP_MODE,
    AUTO_DETECT_LOG:          Config.AUTO_DETECT_LOG,
    LEADERBOARD_CHARACTER_NAME: Config.LEADERBOARD_CHARACTER_NAME,
    IGNORED_CHARACTERS:         Config.IGNORED_CHARACTERS,
    CHARACTER_MODES:            Config.CHARACTER_MODES,
    ACTIVE_CHARACTER:           identifiedCharacterName,
    ROGUE_MODE_ENABLED:         Config.ROGUE_MODE_ENABLED,
    ROGUE_BACKSTAB_SET_NAME:    Config.ROGUE_BACKSTAB_SET_NAME,
    ROGUE_MAX_HIT_TRACKING_ENABLED: Config.ROGUE_MAX_HIT_TRACKING_ENABLED,
    ROGUE_EVADE_TRACKING_ENABLED: Config.ROGUE_EVADE_TRACKING_ENABLED,
    ROGUE_HASTENED_STEALTH_RANK: Config.ROGUE_HASTENED_STEALTH_RANK,
    MAINHAND_ATTACK_TYPE:         Config.MAINHAND_ATTACK_TYPE,
    WEAVE_KEY_CODE:               Config.WEAVE_KEY_CODE,
    WEAVE_KEY_DISPLAY:            Config.WEAVE_KEY_DISPLAY,
  }))

  ipcMain.on(IPC.SETTINGS_SET, (_e, { key, value }: { key: string; value: unknown }) => {
    // Schema-driven settings: validate → assign → mirror to the overlay → save.
    const def = SETTINGS[key]
    if (def) {
      const v = coerceSetting(def, value)
      if (v === undefined) return
      if (key === 'TANKING_MODE' || key === 'TANK_HIDE_TRACK') { setModes({ [key]: v as boolean }); return }
      ;(Config as Record<string, unknown>)[key] = v
      if (def.overlay) win?.webContents.send(IPC.CONFIG_PATCH, { [key]: v })
      saveSettings()
      return
    }
    switch (key) {
      case 'VOLUME_MASTER':
      case 'VOLUME_PROC':
      case 'VOLUME_EPIC':
      case 'VOLUME_WU':
        (Config as any)[key] = value
        win?.webContents.send(IPC.SET_VOLUMES, {
          master:     Config.VOLUME_MASTER,
          proc:       Config.VOLUME_PROC,
          epic:       Config.VOLUME_EPIC,
          wu:         Config.VOLUME_WU,
          debounceMs: Config.AUDIO_DEBOUNCE_MS,
        })
        break

      case 'TRACKING_SOURCE':
        setTrackingSource(value as 'log' | 'hybrid' | 'zealfull')
        return  // setTrackingSource already calls saveSettings

      case 'OVERLAY_STYLE':
        setOverlayStyle(value as 'refined' | 'highcontrast')
        return  // setOverlayStyle already calls saveSettings

      case 'OFFHAND_WEAPON_DELAY':
        Config.OFFHAND_WEAPON_DELAY = value as number
        win?.webContents.send(IPC.SET_OFFHAND_DELAY, { delay: value, name: Config.OFFHAND_WEAPON_NAME })
        saveCharacterWeapons()
        break

      case 'OFFHAND_WEAPON_NAME':
        Config.OFFHAND_WEAPON_NAME = value as string
        win?.webContents.send(IPC.SET_OFFHAND_DELAY, { delay: Config.OFFHAND_WEAPON_DELAY, name: value })
        saveCharacterWeapons()
        break

      case 'TARGET_POSITION_PCT':
        Config.TARGET_POSITION_PCT = value as number
        win?.webContents.send(IPC.SET_TARGET_POSITION, value)
        break

      case 'WINDOW_OPACITY':
        Config.WINDOW_OPACITY = value as number
        win?.setOpacity(value as number)
        break

      case 'AUDIO_ENABLED':
        Config.AUDIO_ENABLED = value as boolean
        sendFlags()
        break

      case 'BUFF_SOUND_ENABLED':
        Config.BUFF_SOUND_ENABLED = value as boolean
        sendFlags()
        break

      case 'DYNAMIC_WEAVING':
        Config.DYNAMIC_WEAVING = value as boolean
        sendFlags()
        break

      case 'SHOW_OFFHAND_TIMER':
        Config.SHOW_OFFHAND_TIMER = value as boolean
        sendFlags()
        break

      case 'WINDOW_PINNED':
        Config.WINDOW_PINNED = value as boolean
        sendFlags()
        break

      case 'CLICK_THROUGH_ENABLED':
        if (Config.CLICK_THROUGH_ENABLED !== value) {
          Config.CLICK_THROUGH_ENABLED = value as boolean
          win?.webContents.send(IPC.SET_CLICK_THROUGH, value)
        }
        break

      case 'ALWAYS_ON_TOP_MODE':
        if (Config.ALWAYS_ON_TOP_MODE !== value) {
          Config.ALWAYS_ON_TOP_MODE = value as 'standard' | 'elevated' | 'aggressive'
          updateOverlayAlwaysOnTop()
        }
        break

      case 'PUNCH_INTERVAL':
        Config.PUNCH_INTERVAL = value as number
        win?.webContents.send(IPC.SET_PUNCH_INTERVAL, value)
        break

      case 'BASE_WEAPON_DELAY':
        Config.BASE_WEAPON_DELAY = value as number
        win?.webContents.send(IPC.SET_BASE_WEAPON_DELAY, value)
        saveCharacterWeapons()
        break

      case 'BASE_WEAPON_NAME':
        Config.BASE_WEAPON_NAME = value as string
        saveCharacterWeapons()
        break

      case 'MAINHAND_ATTACK_TYPE':
        Config.MAINHAND_ATTACK_TYPE = value as 'crush' | 'slash' | 'pierce' | 'punch'
        // Restart reader to recompile verb patterns
        if (Config.TRACKING_SOURCE === 'zealfull') {
          startZealFullReader()
        } else if (Config.TRACKING_SOURCE === 'hybrid') {
          startHybridReader()
        } else if (lastLogPath) {
          startReader(lastLogPath)
        }
        saveCharacterWeapons()
        break

      case 'LEADERBOARD_CHARACTER_NAME':
        (Config as any)[key] = value
        break

      case 'IGNORED_CHARACTERS':
        Config.IGNORED_CHARACTERS = Array.isArray(value)
          ? (value as unknown[]).filter((v): v is string => typeof v === 'string')
          : []
        updateOverlayAlwaysOnTop()
        break

      case 'ROGUE_MODE_ENABLED':
        setModes({ ROGUE_MODE_ENABLED: value === true })
        break

      case 'CHARACTER_MODES':
        Config.CHARACTER_MODES = cleanModes(value)
        applyModes()
        break

      case 'ROGUE_BACKSTAB_SET_NAME':
        Config.ROGUE_BACKSTAB_SET_NAME = value as string
        break

      case 'AUTO_DETECT_LOG':
        Config.AUTO_DETECT_LOG = value as boolean
        if (Config.AUTO_DETECT_LOG) {
          startAutoDetect()
        } else {
          stopAutoDetect()
        }
        break

      case 'WEAVE_KEY_CODE':
        Config.WEAVE_KEY_CODE = value as number
        break

      case 'WEAVE_KEY_DISPLAY':
        Config.WEAVE_KEY_DISPLAY = value as string
        break

      default:
        // Simple Config update (BASE_WEAPON_DELAY, PUNCH_INTERVAL, TARGET_OFFSET,
        // LATENCY_COMPENSATION, CLIP_AUTO, CLIP_DETECTION_WINDOW, KEYSTROKE_GRADING, etc.)
        if (key in Config) (Config as any)[key] = value
    }
    saveSettings()
  })

  ipcMain.on(IPC.OPEN_SETTINGS, () => createSettingsWindow())
  ipcMain.on('close-settings', () => { learnKeyHandler = null; settingsWin?.close() })
  setupWeaveKeyLearnIPC()

  // Settings-window action buttons that mirror tray one-shot actions.
  ipcMain.on('settings-action', async (_e, action: string) => {
    switch (action) {
      case 'select-log': {
        const p = await pickLogFile()
        if (p) handleLogSelected(p)
        break
      }
      case 'reset-track':
        win?.webContents.send(IPC.RESET_TRACK)
        break
      case 'clear-buffs':
        win?.webContents.send(IPC.CLEAR_BUFFS)
        break
      case 'reset-window-position':
        resetWindowPosition()
        break
      case 'open-leaderboard':
        createLeaderboardWindow()
        break
    }
  })

  // ── Leaderboard IPC ───────────────────────────────────────────

  ipcMain.on(IPC.LEADERBOARD_RECORD, async (_e, record: EncounterRecord) => {
    // Stamp authoritatively — never trust a version string from the renderer.
    record.appVersion = app.getVersion()
    // Disambiguate raid bosses whose NPC name is reused by two encounters
    // (e.g. "Bertoxxulous") by appending the player's current zone.
    record.mobName = LeaderboardManager.qualifyMobName(record.mobName, currentZoneName)
    leaderboardManager.addRecord(record)
    // Forward to leaderboard window if open
    if (leaderboardWin && !leaderboardWin.isDestroyed()) {
      leaderboardWin.webContents.send(IPC.LEADERBOARD_DATA, leaderboardManager.getAll())
    }
    if (!Config.LEADERBOARD_CHARACTER_NAME) {
      leaderboardManager.log(`[Leaderboard] Skipping upload for "${record.mobName}" (no character name identified)`)
      return
    }
    const result = await attemptLeaderboardUpload(record)
    if (result.ok && result.rank && result.rank <= 3) {
      win?.webContents.send(IPC.LEADERBOARD_RANK, { mobName: record.mobName, rank: result.rank })
    }
  })

  ipcMain.handle(IPC.LEADERBOARD_GET, () => leaderboardManager.getAll())

  // Manual re-upload of an already-recorded local fight, triggered by the
  // "Upload" button in the leaderboard window. Unlike the automatic upload
  // path above, this is an explicit per-record user action, so it bypasses
  // the opt-out / character-identified gates (which exist to guard automatic
  // uploads, not a deliberate click) and uses the record's own stored
  // characterName rather than whatever character is live right now.
  // Returns the real result so the UI can show success/failure instead of
  // optimistically assuming the upload worked.
  ipcMain.handle(IPC.LEADERBOARD_UPLOAD_MANUAL, async (_e, id: string): Promise<{ ok: boolean; rank?: number; error?: string }> => {
    const record = leaderboardManager.getAll().find(r => r.id === id)
    if (!record) return { ok: false, error: 'Record not found' }
    if (!__LEADERBOARD_WORKER_URL__ || !__LEADERBOARD_API_KEY__) {
      return { ok: false, error: 'Build is missing worker URL/API key' }
    }
    if (!LeaderboardManager.isOnlineEligible(record.mobName)) {
      return { ok: false, error: `"${record.mobName}" is not on the community leaderboard allowlist` }
    }
    const result = await leaderboardManager.upload(record, __LEADERBOARD_WORKER_URL__, __LEADERBOARD_API_KEY__)
    leaderboardManager.log(`[Leaderboard] Manual upload ${result.ok ? 'OK' : 'FAILED'} for "${record.mobName}" (char "${record.characterName}"` +
      `${result.rank ? `, rank #${result.rank}` : ''})`)
    if (result.ok) {
      leaderboardManager.markUploaded(record.id)
      return { ok: true, rank: result.rank }
    }
    leaderboardManager.markUploadFailed(record.id)
    return { ok: false, error: 'Upload failed — see leaderboard-upload.log' }
  })

  // Dev-only hook so the rank banner/fanfare can be triggered on demand
  // (e.g. via the V8 inspector) without needing a real top-3 upload.
  if (__DEV__) {
    ;(global as any).__debugTriggerRank = (mobName: string, rank: number): void => {
      win?.webContents.send(IPC.LEADERBOARD_RANK, { mobName, rank })
    }
  }
}

export function createLeaderboardWindow(): void {
  if (leaderboardWin && !leaderboardWin.isDestroyed()) {
    leaderboardWin.focus()
    return
  }

  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '../../src/icon/basketweaver-icon-256.png')

  leaderboardWin = new BrowserWindow({
    width:  1380,
    height: 640,
    title:  'Basketweaver Leaderboard',
    icon:   iconPath,
    resizable:   true,
    minimizable: true,
    maximizable: true,
    skipTaskbar: false,
    webPreferences: {
      preload:          path.join(__dirname, '../preload/leaderboard.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
  })

  // Keep above the DPS overlay for the same reason as the settings window.
  leaderboardWin.setAlwaysOnTop(true, 'floating')

  leaderboardWin.setMenu(null)

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    const base = devUrl.replace(/[?#].*$/, '').replace(/\/[^/]*\.html$/, '')
    leaderboardWin.loadURL(`${base}/leaderboard.html`)
  } else {
    leaderboardWin.loadFile(path.join(__dirname, '../renderer/leaderboard.html'))
  }

  leaderboardWin.webContents.on('did-finish-load', () => {
    leaderboardWin?.webContents.send(IPC.LEADERBOARD_DATA, leaderboardManager.getAll())
    leaderboardWin?.webContents.send('leaderboard-config', {
      characterName:  Config.LEADERBOARD_CHARACTER_NAME,
      uploadEnabled:  !!(__LEADERBOARD_WORKER_URL__ && __LEADERBOARD_API_KEY__),
    })
  })

  leaderboardWin.on('closed', () => { leaderboardWin = null })
}

// ── Auto-updater ──────────────────────────────────────────────

function setupAutoUpdater(): void {
  // Only run in packaged builds — not during dev
  if (!app.isPackaged) return

  // Errors from checkForUpdates() only ever reached console.error, which is
  // invisible in a packaged GUI app — there's no way to tell a silent check
  // failure (network, GitHub API, malformed feed) apart from "no update yet"
  // without this. Written to %APPDATA%\Basketweaver\updater.log.
  const logPath = path.join(configDir(), 'updater.log')
  const logUpdate = (msg: string) => {
    try { appendCappedLog(logPath, `[${new Date().toISOString()}] ${msg}\n`) } catch {}
  }

  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false

  logUpdate(`checking for updates — current version ${app.getVersion()}`)

  autoUpdater.on('checking-for-update', () => logUpdate('checking-for-update'))
  autoUpdater.on('update-not-available', (info) => logUpdate(`update-not-available (latest=${info.version})`))

  autoUpdater.on('update-available', (info) => {
    logUpdate(`update-available: ${info.version}`)
    const current = app.getVersion()
    const next    = info.version
    dialog.showMessageBox({
      type:    'info',
      title:   'Update Available',
      message: `Basketweaver ${next} is available (you have ${current}).`,
      detail:  'Would you like to download and install it now?',
      buttons: ['Update Now', 'Later'],
      defaultId: 0,
      cancelId:  1,
    }).then(({ response }) => {
      if (response === 0) {
        autoUpdater.downloadUpdate()
      }
    })
  })

  autoUpdater.on('update-downloaded', () => {
    logUpdate('update-downloaded')
    dialog.showMessageBox({
      type:    'info',
      title:   'Update Ready',
      message: 'Update downloaded. Basketweaver will restart to apply it.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId:  1,
    }).then(({ response }) => {
      if (response === 0) {
        autoUpdater.quitAndInstall()
      }
    })
  })

  autoUpdater.on('error', (err) => {
    logUpdate(`error: ${err.message}`)
    console.error('[Updater] Error:', err.message)
    debugMonitor.logAnomaly('error', 'updater', `Updater error: ${err.message}`)
  })

  // Check silently — no dialog if already up to date
  autoUpdater.checkForUpdates().catch(err => {
    logUpdate(`checkForUpdates() rejected: ${err.message}`)
    console.error('[Updater] Check failed:', err.message)
    debugMonitor.logAnomaly('warn', 'updater', `Update check failed: ${err.message}`)
  })
}

// ── Weave key global monitor ──────────────────────────────────

// Passive (non-consuming) global keyboard hook via uiohook-napi.
// When the configured WEAVE_KEY_CODE is pressed, a 'weave-key-pressed'
// IPC message is sent to the renderer so it can play audio and record
// the attempt even if the dual-wield roll fails (no log entry).
// Loaded dynamically so a missing native binary never crashes startup.
//
// IMPORTANT: uiohook-napi keycodes are native scan-code-based and are
// completely different from DOM KeyboardEvent.keyCode values.  The learn
// flow must capture the uiohook keycode directly in the main process.

type UiohookType = {
  on(evt: string, cb: (e: { keycode: number }) => void): void
  removeListener(evt: string, cb: (e: { keycode: number }) => void): void
  start(): void
  stop(): void
}
type UiohookKeyType = Record<string, number>

let uIOhookInstance: UiohookType | null = null
let uIOhookKeyMap: UiohookKeyType = {}

// Digit keys (1–0) are absent from UiohookKey — map their scan codes manually.
const UIOHOOK_DIGIT_NAMES: Record<number, string> = {
  2: '1', 3: '2', 4: '3', 5: '4', 6: '5',
  7: '6', 8: '7', 9: '8', 10: '9', 11: '0',
}

// Reverse lookup: uiohook keycode → human-readable name
function uiohookKeyName(code: number): string {
  if (UIOHOOK_DIGIT_NAMES[code]) return UIOHOOK_DIGIT_NAMES[code]
  const entry = Object.entries(uIOhookKeyMap).find(([k, v]) => isNaN(Number(k)) && v === code)
  if (!entry) return `Key${code}`
  const name = entry[0]
  if (name.length === 1) return name           // single letter already fine
  return name
}

// One-shot learn handler — set while the settings window is in learn mode
let learnKeyHandler: ((e: { keycode: number }) => void) | null = null

function startWeaveKeyMonitor(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('uiohook-napi') as { uIOhook: UiohookType; UiohookKey: UiohookKeyType }
    uIOhookKeyMap = mod.UiohookKey
    const hook = mod.uIOhook
    hook.on('keydown', (event) => {
      // Learn mode: capture one keycode and send it back to the settings window
      if (learnKeyHandler) {
        learnKeyHandler(event)
        return
      }
      // Normal monitoring
      if (Config.WEAVE_KEY_CODE !== 0 && event.keycode === Config.WEAVE_KEY_CODE) {
        // Only the configured weave key is ever recorded — never other keystrokes.
        if (weaveTrace.active) weaveTrace.record('main', 'key-hook', { keycode: event.keycode })
        if (win && !win.isDestroyed()) {
          win.webContents.send('weave-key-pressed', performance.now())
        }
      }
    })
    hook.start()
    uIOhookInstance = hook
    console.log('[Basketweaver] Weave key monitor active')
  } catch (err) {
    console.warn('[Basketweaver] Weave key monitoring unavailable:', (err as Error).message)
    debugMonitor.logAnomaly('warn', 'weave-key', `Weave key monitoring unavailable: ${(err as Error).message}`)
  }
}

function setupWeaveKeyLearnIPC(): void {
  ipcMain.on('weave-key-learn-start', () => {
    if (!uIOhookInstance) {
      settingsWin?.webContents.send('weave-key-learned', null)
      return
    }
    learnKeyHandler = (event) => {
      learnKeyHandler = null
      const display = uiohookKeyName(event.keycode)
      Config.WEAVE_KEY_CODE    = event.keycode
      Config.WEAVE_KEY_DISPLAY = display
      saveSettings()
      settingsWin?.webContents.send('weave-key-learned', { keycode: event.keycode, display })
    }
  })

  ipcMain.on('weave-key-learn-cancel', () => {
    learnKeyHandler = null
  })
}

// ── App entry ─────────────────────────────────────────────────

function recomputeGoodWindow(): void {
  const fistDelay = Config.OFFHAND_WEAPON_DELAY / 10 / (1 + Config.HASTE_PCT / 100)
  Config.GOOD_WINDOW = Math.max(0.1, Config.PUNCH_INTERVAL - fistDelay) / 2
}

app.setName('Basketweaver')
if (process.platform === 'win32') app.setAppUserModelId('com.basketweaver.app')

// Single-instance lock: if a second instance is launched with --open-settings,
// forward the request to the running instance.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--open-settings'))           createSettingsWindow()
    if (argv.includes('--open-leaderboard'))         createLeaderboardWindow()
    if (argv.includes('--select-log'))               pickLogFile().then(p => { if (p) handleLogSelected(p) })
    if (argv.includes('--reset-track'))              win?.webContents.send(IPC.RESET_TRACK)
    if (argv.includes('--clear-buffs'))              win?.webContents.send(IPC.CLEAR_BUFFS)
    if (argv.includes('--reset-window-position'))    resetWindowPosition()
    if (argv.includes('--toggle-buff-sound')) {
      Config.BUFF_SOUND_ENABLED = !Config.BUFF_SOUND_ENABLED
      sendFlags()
      saveSettings()
    }
    if (argv.includes('--toggle-window-pin')) {
      Config.WINDOW_PINNED = !Config.WINDOW_PINNED
      sendFlags()
      saveSettings()
    }
    if (argv.includes('--toggle-rogue-mode')) {
      setModes({ ROGUE_MODE_ENABLED: !Config.ROGUE_MODE_ENABLED })
    }
    if (argv.includes('--toggle-audio')) {
      Config.AUDIO_ENABLED = !Config.AUDIO_ENABLED
      sendFlags()
      saveSettings()
    }
    if (argv.includes('--quit'))                     app.quit()
  })
}

app.whenReady().then(async () => {
  // A jump-list click spawns a brand new process; if it loses the single-instance
  // lock above, app.quit() was already requested but that's async — this process
  // keeps running JS until the event loop processes the quit. Without this guard,
  // whenReady() still resolves in the meantime and this duplicate instance would
  // briefly create its own window/tray/global input hook (uiohook), which is what
  // caused the input sluggishness: two competing global keyboard/mouse hooks.
  if (!gotLock) return
  loadSettings()
  recomputeGoodWindow()
  leaderboardManager = new LeaderboardManager(configDir())
  startLeaderboardRetryLoop()
  setupIPC()
  // In the log-based modes the last log names the character, so its mode applies from the first frame.
  if (Config.TRACKING_SOURCE !== 'zealfull') identifyCharacter(characterFromLog(loadLastLog()))
  createWindow()
  startWeaveKeyMonitor()
  startZealUpdateCheck()

  // Add quick-access items to the Windows taskbar/Start Menu right-click Jump
  // List (packaged only — in dev mode process.execPath is the bare Electron
  // binary, not the app). Re-run after any toggle changes so the checkbox-style
  // [x]/[ ] prefixes stay in sync — Jump List tasks have no native checkmark.
  updateUserTasks()

  // Create tray
  appTray = createTray(win!, () => app.quit(), saveSettings, async () => {
    const p = await pickLogFile()
    if (p) handleLogSelected(p)
  }, resetWindowPosition, createSettingsWindow, createLeaderboardWindow, setModes)

  // Check for updates (no-op in dev mode)
  setupAutoUpdater()

  // Start the log reader once the window is ready
  // Pass clicks through to the underlying game by default.
  // The renderer toggles this off while the mouse is over the canvas.
  win!.setIgnoreMouseEvents(true, { forward: true })

  win!.webContents.on('did-finish-load', () => {
    // Sync saved settings to renderer (renderer has its own Config instance)
    win!.webContents.send(IPC.SET_OFFHAND_DELAY, {
      delay: Config.OFFHAND_WEAPON_DELAY,
      name:  Config.OFFHAND_WEAPON_NAME,
    })
    win!.webContents.send(IPC.SET_BASE_WEAPON_DELAY, Config.BASE_WEAPON_DELAY)
    // All plain schema settings in one message (replaces ~25 per-setting sends); the overlay starts from defaults.
    win!.webContents.send(IPC.CONFIG_PATCH, overlayPatch())
    win!.webContents.send(IPC.SET_TARGET_POSITION, Config.TARGET_POSITION_PCT)
    // On/off state as absolute values: the overlay starts from defaults (sound on, pinned, rogue off ...).
    sendFlags()

    // Sync audio volumes and thresholds to renderer
    win!.webContents.send(IPC.SET_VOLUMES, {
      master:     Config.VOLUME_MASTER,
      proc:       Config.VOLUME_PROC,
      epic:       Config.VOLUME_EPIC,
      wu:         Config.VOLUME_WU,
      debounceMs: Config.AUDIO_DEBOUNCE_MS,
    })
    // Sync click-through state
    if (Config.CLICK_THROUGH_ENABLED) win!.webContents.send(IPC.SET_CLICK_THROUGH, true)
    win!.webContents.send(IPC.WEAVE_TRACE_STATE, weaveTrace.active)   // overlay reloads (style switch) keep recording

    if (Config.TRACKING_SOURCE === 'zealfull') {
      // The Zeal pipe drives swings; the last-used log folder is only needed for debuff alerts / Master Wu.
      const logPath = loadLastLog()
      if (logPath) lastLogPath = logPath
      startZealFullReader()
      return
    }
    if (Config.TRACKING_SOURCE === 'hybrid') {
      const logPath = loadLastLog()
      if (logPath) {
        lastLogPath = logPath
        saveLastLog(logPath)
        win?.webContents.send(IPC.LOG_SELECTED, logPath)
      }
      startHybridReader()
      if (Config.AUTO_DETECT_LOG) startAutoDetect()
      return
    }
    const logPath = loadLastLog()
    if (logPath) {
      startReader(logPath)
      win?.webContents.send(IPC.LOG_SELECTED, logPath)
    } else {
      // Prompt for file
      pickLogFile().then(p => {
        if (p) {
          identifyCharacter(characterFromLog(p))
          startReader(p)
          win?.webContents.send(IPC.LOG_SELECTED, p)
        }
      })
    }
    if (Config.AUTO_DETECT_LOG) startAutoDetect()
  })
})

app.on('before-quit', () => { flushSettings(); flushCappedLogs(); appTray?.destroy() })

app.on('window-all-closed', () => {
  stopAllReaders()
  stopAutoDetect()
  uIOhookInstance?.stop()
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

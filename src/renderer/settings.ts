/**
 * Settings window renderer logic.
 */

import { CHARACTER_MODES, findCharacter, type CharacterMode, type CharacterModeMap, type ModeFlags } from '../shared/character-modes'

declare global {
  interface Window {
    settingsAPI: {
      getSettings(): Promise<Record<string, unknown>>
      setSetting(key: string, value: unknown): void
      close(): void
      onCharacterWeaponsLoaded?(cb: (ws: Record<string, unknown>) => void): void
      onCharacterDetected?(cb: (name: string) => void): void
      onModesChanged?(cb: (state: ModeState) => void): void
      onZealUpdateAvailable?(cb: (info: { installed: string; latest: string }) => void): void
      startWeaveKeyLearn(): void
      cancelWeaveKeyLearn(): void
      onWeaveKeyLearned(cb: (result: { keycode: number; display: string } | null) => void): void
      getLogCharacters(): Promise<string[]>
      getZealStatus(): Promise<{
        pipeConnected: boolean; characterName: string; msSinceLastSwingData: number | null
        eqProcessFound: boolean; lastPipeError: string | null; scanError: string | null
        zealVersion: string | null
      }>
      openZealLog(): Promise<string | null>
      copyZealDiagnostics(): Promise<boolean>
      exportDebugReport(): Promise<{ ok: boolean; path?: string; error?: string }>
      weaveTraceSet(on: boolean): Promise<{ active: boolean; count: number }>
      weaveTraceStatus(): Promise<{ active: boolean; count: number }>
      weaveTraceExport(): Promise<{ ok: boolean; path?: string; error?: string; count?: number }>
      triggerAction(action: string): void
    }
  }
}

// ── Constants (mirror tray.ts) ────────────────────────────────

type AttackType = 'crush' | 'slash' | 'pierce' | 'punch'
const WEAPON_PRESETS: Record<string, { delay: number; attackType: AttackType }> = {
  "Fiery Staff of Zha":                      { delay: 20, attackType: 'crush' },
  "Mithril Shod Staff":                      { delay: 20, attackType: 'crush' },
  "Runed Fighters Staff":                    { delay: 20, attackType: 'crush' },
  "Skull Staff of Geoffrey":                 { delay: 20, attackType: 'crush' },
  "Ironbound Quarterstaff":                  { delay: 25, attackType: 'crush' },
  "Bo Staff of Transcendence":               { delay: 28, attackType: 'crush' },
  "Rune Etched Bamboo Bo":                   { delay: 28, attackType: 'crush' },
  "Wu's Quivering Staff":                    { delay: 28, attackType: 'crush' },
  "Screamstaff":                             { delay: 29, attackType: 'crush' },
  "Abashi's Rod of Disempowerment":          { delay: 30, attackType: 'crush' },
  "Caen's Bo Staff of Fury":                 { delay: 30, attackType: 'crush' },
  "Peacebringer":                            { delay: 30, attackType: 'crush' },
  "Staff of Transcendence":                  { delay: 30, attackType: 'crush' },
  "The Arm of Quellious":                    { delay: 30, attackType: 'crush' },
  "Tranquil Staff":                          { delay: 30, attackType: 'crush' },
  "Greatstaff of the Four Winds":            { delay: 31, attackType: 'crush' },
  "Cleaver of Souls":                        { delay: 34, attackType: 'crush' },
  "Staff of Flowing Water":                  { delay: 34, attackType: 'crush' },
  "Bo Staff of Trorsmang":                   { delay: 35, attackType: 'crush' },
  "Efreeti Ice Staff":                       { delay: 35, attackType: 'crush' },
  "Soldiers Practice Cudgel":                { delay: 35, attackType: 'crush' },
  "Tae Ew Two Hand Hammer":                  { delay: 35, attackType: 'crush' },
  "Wrath of Mithaniel":                      { delay: 35, attackType: 'crush' },
  "Amygdalan War Staff":                     { delay: 36, attackType: 'crush' },
  "Astral Maul":                             { delay: 36, attackType: 'crush' },
  "Exquisite Velium Brawl Stick":            { delay: 36, attackType: 'crush' },
  "Rod of Mourning":                         { delay: 36, attackType: 'crush' },
  "Tae Ew War Maul":                         { delay: 36, attackType: 'crush' },
  "Vanazir, Dreamer's Despair":              { delay: 36, attackType: 'crush' },
  "Vius Maul":                               { delay: 36, attackType: 'crush' },
  "White Fire Maul":                         { delay: 36, attackType: 'crush' },
  "Wrapped Velium Brawl Stick":              { delay: 36, attackType: 'crush' },
  "Carved Velium Brawl Stick":               { delay: 37, attackType: 'crush' },
  "Massive Velium Brawl Stick":              { delay: 37, attackType: 'crush' },
  "Staff of Battle":                         { delay: 37, attackType: 'crush' },
  "Etched Velium Brawl Stick":              { delay: 38, attackType: 'crush' },
  "Gaudralek, Sword of the Sky":             { delay: 38, attackType: 'slash' },
  "Meljeldin, Bane of Giants":               { delay: 38, attackType: 'slash' },
  "Runestone Maul":                          { delay: 38, attackType: 'crush' },
  "Heavy Velium Brawl Stick":                { delay: 39, attackType: 'crush' },
  "Petrified Heartwood Flamberge":           { delay: 39, attackType: 'slash' },
  "Aggression":                              { delay: 40, attackType: 'crush' },
  "Bloodied Berserker's Blade":              { delay: 40, attackType: 'slash' },
  "Bruiser's Beatstick":                     { delay: 40, attackType: 'crush' },
  "Feartouched Greatsword":                  { delay: 40, attackType: 'slash' },
  "Great Maul of Slaughter":                 { delay: 40, attackType: 'crush' },
  "Greatsword of the Disciple":              { delay: 40, attackType: 'slash' },
  "Imbued Fighters Staff":                   { delay: 40, attackType: 'crush' },
  "Scythe of Shadows":                       { delay: 40, attackType: 'slash' },
  "Ton Po's Bo Stick of Understanding":      { delay: 40, attackType: 'crush' },
  "Yttrium War Hammer":                      { delay: 40, attackType: 'crush' },
  "Rocksmasher":                             { delay: 41, attackType: 'crush' },
  "Facesmasher":                             { delay: 42, attackType: 'crush' },
  "Palladius' Axe of Slaughter":             { delay: 42, attackType: 'slash' },
  "The Sword of Ssraeshza":                  { delay: 42, attackType: 'slash' },
  "Frostreaver":                             { delay: 43, attackType: 'slash' },
  "Herbalists Spade":                        { delay: 43, attackType: 'crush' },
  "Scalecracker":                            { delay: 43, attackType: 'crush' },
  "Shovel of the Harvest":                   { delay: 43, attackType: 'crush' },
  "Ancient Prismatic Brawl Stick":           { delay: 44, attackType: 'crush' },
  "Petrified Rod":                           { delay: 44, attackType: 'crush' },
  "Priceless Velium Brawl Stick":            { delay: 44, attackType: 'crush' },
  "Premier Brawl Stick of Secundae":         { delay: 44, attackType: 'crush' },
  "Primal Velium Brawl Stick":              { delay: 44, attackType: 'crush' },
  "Emaciated Maul of the Overseer":          { delay: 45, attackType: 'crush' },
  "Norge`tal":                               { delay: 45, attackType: 'slash' },
  "Twisted Steel Bastard Sword":             { delay: 45, attackType: 'slash' },
  "Blackstone Maul":                         { delay: 53, attackType: 'crush' },
}

const OFFHAND_PRESETS: Record<string, number> = {
  "Epic Fists":                              16,
  "Dragonrib Club":                          17,
  "Baton of Flame":                          17,
  "Horns of Chaos":                          18,
  "Fist of Nature":                          18,
  "Sceptre of Destruction":                  18,
  "Wurmscale Fistwraps":                     18,
  "Essence Mace":                            18,
  "Bone Spiked Crusher":                     18,
  "Velium Maul of Superiority":              18,
  "Acrylia Handled Broadsword":              19,
  "Fangs of Vyzh`dra":                       19,
  "Fist of Acrylia":                         19,
  "Gharn's Rock of Smashing":                19,
  "Fist of Glowing Acrylia":                 19,
  "Howling Orb":                             19,
  "Sap Encrusted Branch":                    19,
  "Skybreaker":                              19,
  "Fist of Pummeling Prowess":               19,
  "Possessed Sacrificial Club":              19,
  "Blade of Carnage":                        20,
  "Glowing Mithril Ulak":                    20,
  "Priceless Velium Fist Wraps":             20,
  "Primal Velium Fist Wraps":                20,
  "Fist of Mithril":                         22,
  "Ancient Prismatic Fist Wraps":            20,
  "Premier Fist Wraps of Secundae":          20,
  "Etched Bone Ulak":                        20,
  "Primal Velium Battlehammer":              20,
  "Ancient Prismatic Staff":                 20,
  "Priceless Velium Battlehammer":           20,
  "Ancient Prismatic Mace":                  20,
  "Ancient Prismatic Battlehammer":          20,
  "Premier Battlehammer of Secundae":        20,
  "Premier Mace of Secundae":                20,
  "Hammer of the Ironfrost":                 20,
  "Yttrium Spiked Gloves":                   20,
  "Grats Bloodfrenzy":                       20,
  "Bloodfrenzy":                             20,
  "Braid of Golden Hair":                    21,
  "Blackout":                                22,
  "Vius Handwraps":                          22,
  "Astral Handwraps":                        22,
  "White Fire Handwraps":                    22,
  "Wu's Fist of Mastery":                    22,
  "Neb's Warbone":                           23,
  "Vyzh`dra's Render of Souls":              24,
  "Ribcracker":                              25,
  "Ans Fiel`Tian":                           28,
  "Sarnak Lightning Caller":                 28,
  "Skullcrusher":                            28,
  "Skullcrusher of Kragg":                   28,
  "Longsword of Freedom":                    29,
  "Sabertooth":                              29,
  "Fist of Zek":                             30,
  "Jagged Long Sword":                       30,
  "Katana of Endurance":                     30,
  "Smolder":                                 30,
  "Sword of Primordial Power":               30,
  "Honorable Longsword":                     30,
  "Onyx Gavel":                              30,
  "Katana of Enduring Stone":                31,
  "Katana of Flowing Water":                 33,
  "Green Jade Axe":                          34,
  "Scimitar of the Emerald Dawn":            34,
  "Fist of Lightning":                       18,
  "Horns of Ferocity":                       18,
  "Exquisite Puresteel Wraps":               19,
  "The Rhythm of Xegony":                    19,
  "Shinai of the Ancients":                  20,
  "Hammer of Crushing Waves":                20,
  "Earthen Fist":                            20,
  "Battle Fists":                            20,
  "The Rotting Fist":                        20,
  "Valorous Quarterstaff":                   20,
  "Cudgel of Wrecking":                      21,
  "Club of Slime":                           21,
  "Grandmasters Mace":                       22,
  "Ethereal Destroyer":                      22,
  "Waning Light Katar":                      22,
  "Mace of the Ancients":                    23,
  "Hammer of the Timeweaver":                24,
  "Tri-Plated Golden Hackle Hammer":         24,
  "Hands of Immobile Flame":                 26,
  "Knotted Knuckles":                        27,
  "Wu's Tranquil Fist":                      27,
  "Paebala Warbone":                         27,
  "Stone Etched Mallet":                     28,
  "Stave of Shielding":                      28,
  "Gold Inlaid Ulak":                        28,
  "Whitened Treant Fists":                   28,
  "Sparkling Shortsword":                    18,
  "Ifir, Dagger of Fire":                    19,
  "Twin-blade of Sorrow":                    19,
  "Ivory Hilted Cleaver":                    19,
  "Light Woodsman's Blade":                  19,
  "Gold Runed Mithril Knife":                19,
  "Reinforced Mephit Talon":                 19,
  "Edge of Eternity":                        20,
  "Dagger of Distraction":                   20,
  "Gleaming Obsidian Shard":                 20,
  "Double Edged Stormblade":                 20,
  "Jagged Shard of Frozen Flame":            20,
  "Shamshir of the Disciple":                20,
  "Ichorflow":                               20,
  "Knife of Justice":                        20,
  "Claw of Vyzh`dra":                        20,
  "Ishinaear Xiall":                         20,
  "Whip of the Earthcrafter":                20,
  "Tendonslicer":                            20,
  "Gembladed Axe":                           21,
  "Tolan's Longsword of the Glade":          21,
  "Trident of the Deep Sea":                 22,
  "Timespinner, Blade of the Hunter":        22,
  "Bone Bladed Scimitar":                    23,
  "Sword of the Shissar":                    23,
  "Flameforge Hammer":                       27,
  "Blade of the Seneschal":                  32,
  "Longsword of Light":                      36,
}

// Unique sorted swing intervals derived from weapon presets (delay / 10)
const INTERVALS: number[] = [
  ...new Set(Object.values(WEAPON_PRESETS).map(w => w.delay / 10)),
].sort((a, b) => a - b)
const TARGET_OFFSETS = [0, 25, 50, 75, 100, 125, 150, 200, 250]     // ms
const LATENCY_VALUES = [0, 25, 50, 75, 100, 125, 150, 200]           // ms
const CLIP_WINDOWS   = [250, 500, 750, 1000, 1250, 1500, 2000]       // ms
const TARGET_POSITIONS = [10, 14, 18, 22, 26, 30, 35, 40]

// ── Helpers ───────────────────────────────────────────────────

/**
 * Populate a <select> element with [label, value] pairs and select the
 * matching option (within tolerance for floating-point comparisons).
 */
function populateSelect(
  id: string,
  options: [string, number][],
  currentVal: number,
  tolerance = 0.001,
): void {
  const sel = document.getElementById(id) as HTMLSelectElement | null
  if (!sel) return
  sel.innerHTML = ''
  for (const [label, val] of options) {
    const opt = document.createElement('option')
    opt.value = String(val)
    opt.textContent = label
    if (Math.abs(val - currentVal) < tolerance) opt.selected = true
    sel.appendChild(opt)
  }
}

/**
 * Wire a range slider to display its value and fire onChange.
 * fmt: function that converts the raw number to a display string.
 */
function setupSlider(
  id: string,
  valId: string,
  initial: number,
  fmt: (v: number) => string,
  onChange: (v: number) => void,
): void {
  const slider = document.getElementById(id) as HTMLInputElement | null
  const valEl  = document.getElementById(valId) as HTMLElement | null
  if (!slider) return
  slider.value = String(Math.round(initial))
  if (valEl) valEl.textContent = fmt(initial)
  slider.addEventListener('input', () => {
    const v = Number(slider.value)
    if (valEl) valEl.textContent = fmt(v)
    onChange(v)
  })
}

/** Wire a checkbox to send key/value over settingsAPI. */
function setupToggle(id: string, key: string, currentVal: boolean): void {
  const cb = document.getElementById(id) as HTMLInputElement | null
  if (!cb) return
  cb.checked = currentVal
  cb.addEventListener('change', () => {
    window.settingsAPI.setSetting(key, cb.checked)
  })
}

/** Wire a <select> to send key/value over settingsAPI. */
function setupSelect(id: string, key: string, currentVal: string): void {
  const sel = document.getElementById(id) as HTMLSelectElement | null
  if (!sel) return
  sel.value = currentVal
  sel.addEventListener('change', () => {
    window.settingsAPI.setSetting(key, sel.value)
  })
}

/** Wire a debounce-ms number input to send key/value over settingsAPI. */
function setupDebounceInput(id: string, key: string, currentVal: unknown): void {
  const el = document.getElementById(id) as HTMLInputElement | null
  if (!el) return
  el.value = String((currentVal as number) ?? 3000)
  el.addEventListener('change', () => {
    const v = parseInt(el.value, 10)
    if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting(key, v)
  })
}

interface ModeState { active: string; flags: ModeFlags; characters: CharacterModeMap }

/**
 * "Characters" section: one row per character with its mode and whether the overlay ignores it (is not kept
 * on top). Names come from the eqlog_*.txt files in the log folder, plus any with saved settings or typed in.
 * Also keeps the Rogue / Tanking checkboxes in step, as the main process may change them (tray, character switch).
 */
async function initCharacters(s: Record<string, unknown>): Promise<void> {
  const listEl  = document.getElementById('charList') as HTMLElement | null
  const inputEl = document.getElementById('charNameInput') as HTMLInputElement | null
  if (!listEl) return
  const list = listEl
  let modes   = { ...(s.CHARACTER_MODES as CharacterModeMap) }
  let ignored = [...((s.IGNORED_CHARACTERS as string[]) ?? [])]
  let active  = (s.ACTIVE_CHARACTER as string) ?? ''
  const extra: string[] = []
  const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

  const detected = await window.settingsAPI.getLogCharacters().catch(() => [] as string[])

  function render(): void {
    const names: string[] = []
    for (const n of [active, ...extra, ...[...detected, ...Object.keys(modes), ...ignored].sort((a, b) => a.localeCompare(b))]) {
      if (n.trim() && !names.some(x => same(x, n))) names.push(n)
    }
    // Redrawn after every change, so keep the keyboard focus where it was.
    const at = [...list.querySelectorAll('select, input')].indexOf(document.activeElement as HTMLElement)
    list.replaceChildren(...names.map(row))
    if (at >= 0) list.querySelectorAll<HTMLElement>('select, input')[at]?.focus()
  }

  function row(name: string): HTMLElement {
    const el = document.createElement('div')
    el.className = 'char-row'
    const label = document.createElement('span')
    label.className = 'name'
    label.textContent = name
    if (same(name, active)) {
      el.classList.add('active')
      const badge = document.createElement('span')
      badge.className = 'badge'
      badge.textContent = 'ACTIVE'
      label.appendChild(badge)
    }

    const sel = document.createElement('select')
    sel.dataset.tip = 'Weave: the weave track. Rogue: the backstab track. Tank only: incoming damage, with the weave track hidden. ' +
      'Tank + Weave / Tank + Rogue: incoming damage below the track. Default: whatever the checkboxes on this tab say.'
    sel.add(new Option('Default', ''))
    for (const [id, m] of Object.entries(CHARACTER_MODES)) sel.add(new Option(m.label, id))
    const key = findCharacter(modes, name)
    sel.value = key ? modes[key] : ''
    sel.addEventListener('change', () => {
      const k = findCharacter(modes, name) ?? name
      if (sel.value) modes[k] = sel.value as CharacterMode
      else delete modes[k]
      window.settingsAPI.setSetting('CHARACTER_MODES', modes)
    })

    const ign = document.createElement('label')
    ign.dataset.tip = 'While this character is logged in, the overlay is not kept on top of the game window.'
    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.checked = ignored.some(c => same(c, name))
    cb.addEventListener('change', () => {
      ignored = ignored.filter(c => !same(c, name))
      if (cb.checked) ignored.push(name)
      window.settingsAPI.setSetting('IGNORED_CHARACTERS', ignored)
    })
    ign.append(cb, ' Ignore')
    el.append(label, sel, ign)
    return el
  }

  function add(): void {
    const name = inputEl?.value.trim()
    if (!inputEl || !name) return
    inputEl.value = ''
    extra.unshift(name)
    render()
  }
  document.getElementById('btnAddChar')?.addEventListener('click', add)
  inputEl?.addEventListener('keydown', e => { if (e.key === 'Enter') add() })

  const boxes: [string, keyof ModeFlags][] =
    [['rogueModeEnabled', 'ROGUE_MODE_ENABLED'], ['tankingMode', 'TANKING_MODE'], ['tankHideTrack', 'TANK_HIDE_TRACK']]
  window.settingsAPI.onModesChanged?.(st => {
    active = st.active
    modes = { ...st.characters }
    for (const [id, key] of boxes) {
      const cb = document.getElementById(id) as HTMLInputElement | null
      if (cb) cb.checked = st.flags[key]
    }
    showModeOptions()
    render()
  })
  render()
}

/** Options that only matter in Rogue / Tanking Mode stay hidden until it is on. */
function showModeOptions(): void {
  for (const [id, cls] of [['rogueModeEnabled', '.rogue-opt'], ['tankingMode', '.tank-opt']]) {
    const on = (document.getElementById(id) as HTMLInputElement | null)?.checked
    document.querySelectorAll<HTMLElement>(cls).forEach(el => { el.style.display = on ? '' : 'none' })
  }
}

// ── Init ──────────────────────────────────────────────────────

async function init(): Promise<void> {
  const s = await window.settingsAPI.getSettings()

  // ── Tabs ──
  const tabBtns = document.querySelectorAll<HTMLButtonElement>(".tab-btn")
  const tabPanels = document.querySelectorAll<HTMLElement>(".tab-panel")
  const scrollBody = document.querySelector<HTMLElement>(".scroll-body")
  tabBtns.forEach(btn => btn.addEventListener("click", () => {
    tabBtns.forEach(b => b.classList.toggle("active", b === btn))
    tabPanels.forEach(p => p.classList.toggle("active", p.dataset.tab === btn.dataset.tab))
    if (scrollBody) scrollBody.scrollTop = 0
  }))

  // Version
  const verEl = document.getElementById('appVersion')
  if (verEl) verEl.textContent = 'v' + s.APP_VERSION

  // ── Volume sliders ──────────────────────────────────────────
  setupSlider('volumeMaster', 'volumeMasterVal',
    (s.VOLUME_MASTER as number) * 100,
    v => v + '%',
    v => window.settingsAPI.setSetting('VOLUME_MASTER', v / 100),
  )

  setupSlider('volumeProc', 'volumeProcVal',
    (s.VOLUME_PROC as number) * 100,
    v => v + '%',
    v => window.settingsAPI.setSetting('VOLUME_PROC', v / 100),
  )

  setupSlider('volumeEpic', 'volumeEpicVal',
    (s.VOLUME_EPIC as number) * 100,
    v => v + '%',
    v => window.settingsAPI.setSetting('VOLUME_EPIC', v / 100),
  )

  setupSlider('volumeWu', 'volumeWuVal',
    (s.VOLUME_WU as number) * 100,
    v => v + '%',
    v => window.settingsAPI.setSetting('VOLUME_WU', v / 100),
  )

  setupSlider('wuProcChance', 'wuProcChanceVal',
    s.WU_PROC_CHANCE as number,
    v => v + '%',
    v => window.settingsAPI.setSetting('WU_PROC_CHANCE', v),
  )

  // ── Threshold inputs ────────────────────────────────────────
  const critEl = document.getElementById('critThreshold') as HTMLInputElement | null
  if (critEl) {
    critEl.value = String(s.CRIT_DAMAGE_THRESHOLD)
    critEl.addEventListener('change', () => {
      const v = parseInt(critEl.value, 10)
      if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting('CRIT_DAMAGE_THRESHOLD', v)
    })
  }

  const hugeEl = document.getElementById('hugeRoundThreshold') as HTMLInputElement | null
  if (hugeEl) {
    hugeEl.value = String(s.HUGE_ROUND_THRESHOLD)
    hugeEl.addEventListener('change', () => {
      const v = parseInt(hugeEl.value, 10)
      if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting('HUGE_ROUND_THRESHOLD', v)
    })
  }

  const wuDamageEl = document.getElementById('wuDamageThreshold') as HTMLInputElement | null
  if (wuDamageEl) {
    wuDamageEl.value = String(s.WU_DAMAGE_THRESHOLD)
    wuDamageEl.addEventListener('change', () => {
      const v = parseInt(wuDamageEl.value, 10)
      if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting('WU_DAMAGE_THRESHOLD', v)
    })
  }

  // ── Show/hide the debug tools (off by default) ───────────────
  {
    const cb = document.getElementById('showDebugOptions') as HTMLInputElement | null
    const apply = (on: boolean): void => { document.body.classList.toggle('show-debug', on) }
    const initial = (s.SHOW_DEBUG_OPTIONS as boolean | undefined) ?? false
    if (cb) {
      cb.checked = initial
      cb.addEventListener('change', () => {
        apply(cb.checked)
        window.settingsAPI.setSetting('SHOW_DEBUG_OPTIONS', cb.checked)
      })
    }
    apply(initial)
  }

  // ── Grey out settings the selected tracking source never uses ────
  // Which source feeds which feature (verified against the readers): debuff alerts and Technique of
  // Master Wu read the chat log in every mode (Zeal Full tails it as a sidecar); the mainhand attack verb and "offhand same
  // attack type" only matter to log parsing; "Weave Off Delay" is only read by the Zeal reader.
  const MODE_LABEL: Record<string, string> = { log: 'Log File', hybrid: 'Hybrid', zealfull: 'Zeal Full' }
  const MODE_HELP: Record<string, string> = {
    log:      'Reads your EverQuest chat log file. Works everywhere; needs the log file selected (auto-detected by default).',
    hybrid:   'Recommended with Zeal: swings and weaves come from the Zeal pipe, misses/damage/debuffs from the chat log.',
    zealfull: 'Swings, hands, hits and misses come from the Zeal pipe (needs "/pipemelee on", Zeal 1.5.2+). The chat log is only read for debuff alerts and Master Wu — it is found automatically from your character name, or use Select Log File.',
  }
  function applyTrackingAvailability(mode: string): void {
    const help = document.getElementById('trackingModeHelp')
    if (help) help.textContent = MODE_HELP[mode] ?? ''
    document.querySelectorAll<HTMLElement>('[data-modes]').forEach(el => {
      const allowed = (el.dataset.modes ?? '').split(',')
      // Always-visible chip saying where the setting applies (only for settings that are not used in every mode).
      if (allowed.length < 3) {
        const host = el.classList.contains('section') ? el.querySelector<HTMLElement>('.section-title') : el.querySelector<HTMLElement>('label')
        if (host && !host.querySelector('.mode-chip')) {
          const chip = document.createElement('span')
          chip.className = 'mode-chip'
          chip.textContent = allowed.map(m => MODE_LABEL[m] ?? m).join(' · ') + ' only'
          host.appendChild(chip)
        }
      }
      const off = !allowed.includes(mode)
      el.classList.toggle('mode-disabled', off)
      el.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button').forEach(c => { c.disabled = off })
      // Whole sections get a note beside their title (they have no tooltip of their own).
      const title = el.classList.contains('section') ? el.querySelector<HTMLElement>('.section-title') : null
      if (title) {
        let note = title.querySelector<HTMLElement>('.mode-note')
        if (!note) { note = document.createElement('span'); note.className = 'mode-note hint'; title.appendChild(note) }
        note.textContent = off ? `— not used in ${MODE_LABEL[mode] ?? mode} mode` : ''
      }
      const tip = el.dataset.tip
      if (tip !== undefined || el.dataset.tipOrig !== undefined) {
        const orig = el.dataset.tipOrig ?? tip ?? ''
        el.dataset.tipOrig = orig
        el.dataset.tip = off ? `${orig} (Not used in ${MODE_LABEL[mode] ?? mode} tracking mode.)` : orig
      }
    })
  }
  applyTrackingAvailability(s.TRACKING_SOURCE as string)

  // ── Tracking source radio ────────────────────────────────────
  const trackingGroup = document.getElementById('trackingSource')
  if (trackingGroup) {
    const radios = trackingGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]')
    for (const r of radios) {
      if (r.value === s.TRACKING_SOURCE) r.checked = true
      r.addEventListener('change', () => {
        if (r.checked) {
          window.settingsAPI.setSetting('TRACKING_SOURCE', r.value)
          updateZealStatusVisibility()
          applyTrackingAvailability(r.value)
        }
      })
    }
  }

  // ── Zeal pipe status (hybrid mode diagnostic) ─────────────────
  const zealStatusRow  = document.getElementById('zealStatusRow')  as HTMLElement | null
  const zealStatusDot  = document.getElementById('zealStatusDot')  as HTMLElement | null
  const zealStatusText = document.getElementById('zealStatusText') as HTMLElement | null
  const zealLogRow     = document.getElementById('zealLogRow')     as HTMLElement | null
  const btnOpenZealLog = document.getElementById('btnOpenZealLog') as HTMLButtonElement | null

  function isHybridSelected(): boolean {
    const v = trackingGroup?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value
    return v === 'hybrid' || v === 'zealfull'
  }

  function updateZealStatusVisibility(): void {
    if (zealStatusRow) zealStatusRow.style.display = isHybridSelected() ? 'flex' : 'none'
    if (zealLogRow)    zealLogRow.style.display    = isHybridSelected() ? 'flex' : 'none'
  }

  // ── Zeal update notice (checked against github.com/CoastalRedwood/Zeal) ──
  window.settingsAPI.onZealUpdateAvailable?.(({ installed, latest }) => {
    const row  = document.getElementById('zealUpdateRow')  as HTMLElement | null
    const text = document.getElementById('zealUpdateText') as HTMLElement | null
    if (!row || !text) return
    text.textContent = `v${latest} available (you have v${installed}) — github.com/CoastalRedwood/Zeal/releases`
    row.style.display = 'flex'
  })

  if (btnOpenZealLog) {
    btnOpenZealLog.addEventListener('click', async () => {
      const original = btnOpenZealLog.textContent
      const err = await window.settingsAPI.openZealLog()
      btnOpenZealLog.textContent = err ? `Failed: ${err}` : 'Opened'
      setTimeout(() => { btnOpenZealLog.textContent = original }, 2000)
    })
  }

  const btnCopyZealDiagnostics = document.getElementById('btnCopyZealDiagnostics') as HTMLButtonElement | null
  if (btnCopyZealDiagnostics) {
    btnCopyZealDiagnostics.addEventListener('click', async () => {
      const original = btnCopyZealDiagnostics.textContent
      await window.settingsAPI.copyZealDiagnostics()
      btnCopyZealDiagnostics.textContent = 'Copied!'
      setTimeout(() => { btnCopyZealDiagnostics.textContent = original }, 2000)
    })
  }

  const btnExportDebug = document.getElementById('btnExportDebug') as HTMLButtonElement | null
  if (btnExportDebug) {
    btnExportDebug.addEventListener('click', async () => {
      const original = btnExportDebug.textContent
      const res = await window.settingsAPI.exportDebugReport()
      if (res.ok) {
        btnExportDebug.textContent = `Saved: ${res.path}`
      } else if (res.error !== 'canceled') {
        btnExportDebug.textContent = `Failed: ${res.error}`
      }
      setTimeout(() => { btnExportDebug.textContent = original }, 3000)
    })
  }

  // ── Weave Trace (high-detail recording) ───────────────────────
  {
    const btnToggle = document.getElementById('btnWeaveTraceToggle') as HTMLButtonElement | null
    const btnExport = document.getElementById('btnWeaveTraceExport') as HTMLButtonElement | null
    const statusEl  = document.getElementById('weaveTraceStatus') as HTMLElement | null
    const resultEl  = document.getElementById('weaveTraceResult') as HTMLElement | null
    const render = (st: { active: boolean; count: number }): void => {
      if (btnToggle) btnToggle.textContent = st.active ? 'Stop Recording' : 'Start Recording'
      if (statusEl)  statusEl.textContent  = st.active ? `● recording — ${st.count.toLocaleString()} entries`
                                                       : (st.count > 0 ? `${st.count.toLocaleString()} entries recorded` : '')
      if (statusEl)  statusEl.style.color  = st.active ? '#e05555' : ''
    }
    const refresh = async (): Promise<void> => render(await window.settingsAPI.weaveTraceStatus())
    btnToggle?.addEventListener('click', async () => {
      const cur = await window.settingsAPI.weaveTraceStatus()
      const st = await window.settingsAPI.weaveTraceSet(!cur.active)
      render(st)
      if (resultEl) resultEl.textContent = st.active
        ? 'Recording started. Play, then click Stop Recording and Export Trace.'
        : 'Recording stopped. Click Export Trace to save it.'
    })
    btnExport?.addEventListener('click', async () => {
      if (resultEl) resultEl.textContent = 'Choose where to save the trace… (a Save dialog should be open)'
      const res = await window.settingsAPI.weaveTraceExport()
      if (resultEl) {
        resultEl.textContent = res.ok ? `Saved ${res.count?.toLocaleString() ?? ''} entries to ${res.path}`
          : res.error === 'canceled' ? 'Export canceled.' : `Export failed: ${res.error}`
      }
    })
    void refresh()
    setInterval(() => { void refresh() }, 1000)
  }

  // ── Quick Actions — mirror tray one-shot actions ──────────────
  function wireQuickAction(id: string, action: string, confirmedLabel = 'Done'): void {
    const btn = document.getElementById(id) as HTMLButtonElement | null
    if (!btn) return
    btn.addEventListener('click', () => {
      window.settingsAPI.triggerAction(action)
      const original = btn.textContent
      btn.textContent = confirmedLabel
      setTimeout(() => { btn.textContent = original }, 1200)
    })
  }
  wireQuickAction('btnSelectLog',            'select-log')
  wireQuickAction('btnResetTrack',           'reset-track',           'Reset')
  wireQuickAction('btnClearBuffs',           'clear-buffs',           'Cleared')
  wireQuickAction('btnResetWindowPosition',  'reset-window-position', 'Done')
  wireQuickAction('btnOpenLeaderboard',      'open-leaderboard',      'Opened')

  async function refreshZealStatus(): Promise<void> {
    if (!zealStatusRow || !zealStatusDot || !zealStatusText || zealStatusRow.style.display === 'none') return
    const status = await window.settingsAPI.getZealStatus()
    let color: string, text: string
    if (!status.pipeConnected) {
      color = '#e05555'
      if (status.scanError) {
        text = `Not connected — process scan failed: ${status.scanError}`
      } else if (!status.eqProcessFound) {
        text = 'Not connected — no eqgame.exe process found. Is EverQuest running?'
      } else if (status.lastPipeError) {
        if (status.lastPipeError.includes('ENOENT')) {
          text = 'Not connected — Zeal\'s data pipe was not found. Make sure Zeal is loaded (/zeal) and your build includes named-pipe support.'
        } else if (status.lastPipeError.includes('EACCES')) {
          text = 'Not connected — access denied. Try running Basketweaver as Administrator, or check antivirus/firewall.'
        } else {
          text = `Not connected — pipe error: ${status.lastPipeError}. Is Zeal loaded (/zeal)?`
        }
      } else {
        text = 'Not connected — is EverQuest running with Zeal loaded?'
      }
    } else if (status.msSinceLastSwingData === null) {
      color = '#e0a855'
      text = status.characterName
        ? `Connected as "${status.characterName}" — no swing data seen yet this session`
        : 'Connected — waiting on character identification'
    } else if (status.msSinceLastSwingData < 15_000) {
      color = '#55c46a'
      text = `Receiving swing data (${status.characterName}) — last seen ${(status.msSinceLastSwingData / 1000).toFixed(0)}s ago`
    } else {
      color = '#e0a855'
      const ago = status.msSinceLastSwingData > 120_000
        ? `${Math.round(status.msSinceLastSwingData / 60_000)}m`
        : `${Math.round(status.msSinceLastSwingData / 1000)}s`
      text = `Connected (${status.characterName}) — no swing data for ${ago} (normal if out of combat)`
    }
    if (status.zealVersion) {
      text += ` — Zeal ${status.zealVersion}`
    }
    zealStatusDot.style.background = color
    zealStatusText.textContent = text
  }

  updateZealStatusVisibility()
  refreshZealStatus()
  setInterval(refreshZealStatus, 2000)

  // ── Overlay style radio ──────────────────────────────────────
  const styleGroup = document.getElementById('overlayStyle')
  if (styleGroup) {
    const radios = styleGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]')
    for (const r of radios) {
      if (r.value === s.OVERLAY_STYLE) r.checked = true
      r.addEventListener('change', () => {
        if (r.checked) window.settingsAPI.setSetting('OVERLAY_STYLE', r.value)
      })
    }
  }

  // ── DW no-roll notification mode ─────────────────────────────
  const dwModeGroup = document.getElementById('dwNoRollMode')
  if (dwModeGroup) {
    const cur = (s.DW_NO_ROLL_MODE as string) ?? 'on'
    for (const r of dwModeGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
      if (r.value === cur) r.checked = true
      r.addEventListener('change', () => { if (r.checked) window.settingsAPI.setSetting('DW_NO_ROLL_MODE', r.value) })
    }
  }

  // ── Weave feedback audio mode ────────────────────────────────
  const weaveAudioGroup = document.getElementById('weaveAudioMode')
  if (weaveAudioGroup) {
    const cur = (s.WEAVE_AUDIO_MODE as string) ?? 'standard'
    for (const r of weaveAudioGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
      if (r.value === cur) r.checked = true
      r.addEventListener('change', () => { if (r.checked) window.settingsAPI.setSetting('WEAVE_AUDIO_MODE', r.value) })
    }
  }

  // ── Always-on-top mode radio ──────────────────────────────────
  const aotGroup = document.getElementById('alwaysOnTopMode')
  if (aotGroup) {
    const radios = aotGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]')
    for (const r of radios) {
      if (r.value === s.ALWAYS_ON_TOP_MODE) r.checked = true
      r.addEventListener('change', () => {
        if (r.checked) window.settingsAPI.setSetting('ALWAYS_ON_TOP_MODE', r.value)
      })
    }
  }

  // ── Weapon search helper ─────────────────────────────────────
  function setupWeaponSearch(
    searchId: string,
    dropdownId: string,
    currentId: string,
    customRowId: string,
    customInputId: string,
    customSecId: string,
    presets: Record<string, number | { delay: number; attackType: AttackType }>,
    currentDelay: number,
    delayKey: string,
    nameKey: string | null,
    savedName: string | null = null,
    onDelaySelected: ((delay: number, attackType?: AttackType) => void) | null = null,
  ): void {
    const searchEl     = document.getElementById(searchId)     as HTMLInputElement
    const dropdown     = document.getElementById(dropdownId)   as HTMLElement
    const currentEl    = document.getElementById(currentId)    as HTMLElement
    const customRow    = document.getElementById(customRowId)  as HTMLElement
    const customInput  = document.getElementById(customInputId) as HTMLInputElement
    const customSec    = document.getElementById(customSecId)  as HTMLElement

    // Prefer the saved name if it matches the current delay; fall back to first delay match.
    const getDelay = (v: number | { delay: number; attackType: AttackType }) =>
      typeof v === 'number' ? v : v.delay
    const currentName = (savedName && getDelay(presets[savedName]) === currentDelay)
      ? savedName
      : Object.entries(presets).find(([, v]) => getDelay(v) === currentDelay)?.[0] ?? null
    if (currentName) {
      currentEl.textContent = `${currentName}  (${(currentDelay / 10).toFixed(1)}s)`
    } else {
      currentEl.textContent = `${(currentDelay / 10).toFixed(1)}s (custom)`
      customRow.style.display = ''
      customInput.value = String(currentDelay)
      customSec.textContent = `= ${(currentDelay / 10).toFixed(1)}s`
    }

    const showDropdown = (query: string) => {
      const q = query.toLowerCase()
      const matches = Object.entries(presets).filter(([name]) => name.toLowerCase().includes(q))
      dropdown.innerHTML = ''
      if (matches.length === 0) { dropdown.classList.remove('open'); return }
      for (const [name, val] of matches) {
        const delay = getDelay(val)
        const attackType = typeof val === 'object' ? val.attackType : undefined
        const div = document.createElement('div')
        div.textContent = `${name}  (${(delay / 10).toFixed(1)}s)`
        div.addEventListener('mousedown', (e) => {
          e.preventDefault()
          searchEl.value = ''
          dropdown.classList.remove('open')
          currentEl.textContent = `${name}  (${(delay / 10).toFixed(1)}s)`
          customRow.style.display = 'none'
          window.settingsAPI.setSetting(delayKey, delay)
          if (nameKey) window.settingsAPI.setSetting(nameKey, name)
          if (onDelaySelected) onDelaySelected(delay, attackType)
        })
        dropdown.appendChild(div)
      }
      dropdown.classList.add('open')
    }

    searchEl.addEventListener('input', () => showDropdown(searchEl.value))
    searchEl.addEventListener('focus', () => { if (searchEl.value) showDropdown(searchEl.value) })
    searchEl.addEventListener('blur', () => { setTimeout(() => dropdown.classList.remove('open'), 150) })

    customInput.addEventListener('input', () => {
      const v = parseInt(customInput.value, 10)
      if (!isNaN(v) && v > 0) customSec.textContent = `= ${(v / 10).toFixed(1)}s`
    })
    customInput.addEventListener('change', () => {
      const v = parseInt(customInput.value, 10)
      if (!isNaN(v) && v > 0) {
        customSec.textContent = `= ${(v / 10).toFixed(1)}s`
        currentEl.textContent = `${(v / 10).toFixed(1)}s (custom)`
        window.settingsAPI.setSetting(delayKey, v)
        if (nameKey) window.settingsAPI.setSetting(nameKey, '')
      }
    })
  }

  // ── Mainhand swing interval select ──────────────────────────
  // Value 0 = "Auto": derive from weapon delay. Set up before mainhand search
  // so the weapon search callback can update the select.
  const intervalSel = document.getElementById('punchInterval') as HTMLSelectElement | null
  const currentWeaponDelay = { value: s.BASE_WEAPON_DELAY as number }

  function buildIntervalOpts(): [string, number][] {
    return [
      ['Auto (from weapon)', 0],
      ...INTERVALS.map(v => [`${v.toFixed(1)}s`, v] as [string, number]),
    ]
  }

  function populateIntervalSelect(matchInterval: number): void {
    if (!intervalSel) return
    const opts = buildIntervalOpts()
    const autoInterval = currentWeaponDelay.value / 10
    // Select "Auto" if the current interval matches the weapon's base interval
    const effectiveMatch = Math.abs(matchInterval - autoInterval) < 0.01 ? 0 : matchInterval
    populateSelect('punchInterval', opts, effectiveMatch)
  }

  function setIntervalFromWeapon(weaponDelay: number, attackType?: AttackType): void {
    currentWeaponDelay.value = weaponDelay
    const interval = weaponDelay / 10
    populateIntervalSelect(interval)
    window.settingsAPI.setSetting('PUNCH_INTERVAL', interval)
    if (attackType) {
      window.settingsAPI.setSetting('MAINHAND_ATTACK_TYPE', attackType)
      const sel = document.getElementById('mainhandAttackType') as HTMLSelectElement | null
      if (sel) sel.value = attackType
    }
  }

  populateIntervalSelect(s.PUNCH_INTERVAL as number)

  if (intervalSel) {
    intervalSel.addEventListener('change', () => {
      const v = Number(intervalSel.value)
      if (v === 0) {
        // Auto: derive from current weapon delay
        const interval = currentWeaponDelay.value / 10
        window.settingsAPI.setSetting('PUNCH_INTERVAL', interval)
      } else {
        window.settingsAPI.setSetting('PUNCH_INTERVAL', v)
      }
    })
  }

  setupWeaponSearch(
    'mainhandSearch', 'mainhandDropdown', 'mainhandCurrent',
    'mainhandCustomRow', 'mainhandCustom', 'mainhandCustomSec',
    WEAPON_PRESETS, s.BASE_WEAPON_DELAY as number,
    'BASE_WEAPON_DELAY', 'BASE_WEAPON_NAME',
    s.BASE_WEAPON_NAME as string | null ?? null,
    setIntervalFromWeapon,
  )

  setupWeaponSearch(
    'offhandSearch', 'offhandDropdown', 'offhandCurrent',
    'offhandCustomRow', 'offhandCustom', 'offhandCustomSec',
    OFFHAND_PRESETS, s.OFFHAND_WEAPON_DELAY as number,
    'OFFHAND_WEAPON_DELAY', 'OFFHAND_WEAPON_NAME',
    s.OFFHAND_WEAPON_NAME as string | null ?? null,
  )

  // ── Mainhand attack type dropdown ────────────────────────────
  const attackTypeSel = document.getElementById('mainhandAttackType') as HTMLSelectElement | null
  if (attackTypeSel) {
    attackTypeSel.value = (s.MAINHAND_ATTACK_TYPE as string) ?? 'crush'
    attackTypeSel.addEventListener('change', () => {
      window.settingsAPI.setSetting('MAINHAND_ATTACK_TYPE', attackTypeSel.value)
    })
  }

  // ── Character weapon set live-reload ─────────────────────────
  // When the user switches characters (auto-detect or manual log select), the main
  // process loads that character's saved weapons and sends this event so the display
  // updates without needing to close and reopen the settings window.
  window.settingsAPI.onCharacterWeaponsLoaded?.((ws) => {
    const mhDelay = ws.BASE_WEAPON_DELAY as number
    const mhName  = ws.BASE_WEAPON_NAME  as string
    const ohDelay = ws.OFFHAND_WEAPON_DELAY as number
    const ohName  = ws.OFFHAND_WEAPON_NAME  as string

    const mhCurrent = document.getElementById('mainhandCurrent')
    if (mhCurrent) {
      mhCurrent.textContent = mhName
        ? `${mhName}  (${(mhDelay / 10).toFixed(1)}s)`
        : `${(mhDelay / 10).toFixed(1)}s (custom)`
    }

    const ohCurrent = document.getElementById('offhandCurrent')
    if (ohCurrent) {
      ohCurrent.textContent = ohName
        ? `${ohName}  (${(ohDelay / 10).toFixed(1)}s)`
        : `${(ohDelay / 10).toFixed(1)}s (custom)`
    }

    if (attackTypeSel) attackTypeSel.value = (ws.MAINHAND_ATTACK_TYPE as string) ?? 'crush'
  })

  // ── Target offset select (stored in seconds, displayed in ms) ──
  const offsetOpts: [string, number][] = TARGET_OFFSETS.map(ms => [`${ms} ms`, ms / 1000])
  populateSelect('targetOffset', offsetOpts, s.TARGET_OFFSET as number)
  const offsetSel = document.getElementById('targetOffset') as HTMLSelectElement | null
  if (offsetSel) {
    offsetSel.addEventListener('change', () => {
      // value is in seconds (e.g. "0.025")
      window.settingsAPI.setSetting('TARGET_OFFSET', Number(offsetSel.value))
    })
  }

  // ── Latency comp select (stored in seconds, displayed in ms) ──
  const latencyOpts: [string, number][] = LATENCY_VALUES.map(ms => [`${ms} ms`, ms / 1000])
  populateSelect('latencyComp', latencyOpts, s.LATENCY_COMPENSATION as number)
  const latencySel = document.getElementById('latencyComp') as HTMLSelectElement | null
  if (latencySel) {
    latencySel.addEventListener('change', () => {
      window.settingsAPI.setSetting('LATENCY_COMPENSATION', Number(latencySel.value))
    })
  }

  // ── Clip window select ───────────────────────────────────────
  // -1 sentinel = Auto
  const clipCurrent = (s.CLIP_AUTO as boolean)
    ? -1
    : (s.CLIP_DETECTION_WINDOW as number) * 1000
  const clipOpts: [string, number][] = [
    ['Auto (offhand delay)', -1],
    ...CLIP_WINDOWS.map((ms): [string, number] => [`${ms} ms`, ms]),
  ]
  populateSelect('clipWindow', clipOpts, clipCurrent, 1)
  const clipSel = document.getElementById('clipWindow') as HTMLSelectElement | null
  if (clipSel) {
    clipSel.addEventListener('change', () => {
      const v = Number(clipSel.value)
      if (v === -1) {
        window.settingsAPI.setSetting('CLIP_AUTO', true)
      } else {
        window.settingsAPI.setSetting('CLIP_AUTO', false)
        window.settingsAPI.setSetting('CLIP_DETECTION_WINDOW', v / 1000)
      }
    })
  }

  // ── Weave window override ────────────────────────────────────
  const weaveWindowEl = document.getElementById('weaveWindowMs') as HTMLInputElement | null
  if (weaveWindowEl) {
    weaveWindowEl.value = String(s.WEAVE_WINDOW_MS ?? 500)
    weaveWindowEl.addEventListener('change', () => {
      const v = parseInt(weaveWindowEl.value, 10)
      if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting('WEAVE_WINDOW_MS', v)
    })
  }

  const characterLevelEl = document.getElementById('characterLevel') as HTMLInputElement | null
  if (characterLevelEl) {
    characterLevelEl.value = String(s.CHARACTER_LEVEL ?? 65)
    characterLevelEl.addEventListener('change', () => {
      const v = parseInt(characterLevelEl.value, 10)
      if (!isNaN(v) && v >= 1 && v <= 65) window.settingsAPI.setSetting('CHARACTER_LEVEL', v)
    })
  }

  const dwRollDelayEl = document.getElementById('dwRollFailDelayMs') as HTMLInputElement | null
  if (dwRollDelayEl) {
    dwRollDelayEl.value = String(s.DW_ROLL_FAIL_DELAY_MS ?? 250)
    dwRollDelayEl.addEventListener('change', () => {
      const v = parseInt(dwRollDelayEl.value, 10)
      if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting('DW_ROLL_FAIL_DELAY_MS', v)
    })
  }

  const dwKeyAfterMainhandEl = document.getElementById('dwKeyAfterMainhandMs') as HTMLInputElement | null
  if (dwKeyAfterMainhandEl) {
    dwKeyAfterMainhandEl.value = String(s.DW_KEY_AFTER_MAINHAND_MS ?? 1000)
    dwKeyAfterMainhandEl.addEventListener('change', () => {
      const v = parseInt(dwKeyAfterMainhandEl.value, 10)
      if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting('DW_KEY_AFTER_MAINHAND_MS', v)
    })
  }

  // ── Target position select ───────────────────────────────────
  const tgtPosOpts: [string, number][] = TARGET_POSITIONS.map(p => [`${p}%`, p])
  populateSelect('targetPosition', tgtPosOpts, s.TARGET_POSITION_PCT as number)
  const tgtPosSel = document.getElementById('targetPosition') as HTMLSelectElement | null
  if (tgtPosSel) {
    tgtPosSel.addEventListener('change', () => {
      window.settingsAPI.setSetting('TARGET_POSITION_PCT', Number(tgtPosSel.value))
    })
  }

  // ── Opacity slider ───────────────────────────────────────────
  setupSlider('opacity', 'opacityVal',
    Math.round((s.WINDOW_OPACITY as number) * 100),
    v => v + '%',
    v => window.settingsAPI.setSetting('WINDOW_OPACITY', v / 100),
  )

  // ── Boolean toggles ──────────────────────────────────────────
  setupToggle('audioEnabled',       'AUDIO_ENABLED',       s.AUDIO_ENABLED      as boolean)
  setupToggle('buffSoundEnabled',   'BUFF_SOUND_ENABLED',  s.BUFF_SOUND_ENABLED as boolean)
  setupSelect('rootAlertMode',   'ROOT_ALERT_MODE',   (s.ROOT_ALERT_MODE   as string) ?? 'voice')
  setupSelect('tashAlertMode',   'TASH_ALERT_MODE',   (s.TASH_ALERT_MODE   as string) ?? 'voice')
  setupSelect('slowAlertMode',   'SLOW_ALERT_MODE',   (s.SLOW_ALERT_MODE   as string) ?? 'voice')
  setupSelect('snareAlertMode',  'SNARE_ALERT_MODE',  (s.SNARE_ALERT_MODE  as string) ?? 'voice')
  setupSelect('enrageAlertMode', 'ENRAGE_ALERT_MODE', (s.ENRAGE_ALERT_MODE as string) ?? 'beep')

  setupDebounceInput('debuffAudioDebounceMs', 'DEBUFF_AUDIO_DEBOUNCE_MS', s.DEBUFF_AUDIO_DEBOUNCE_MS)
  setupToggle('fistMissSound',      'FIST_SOUND_ON_MISS',  s.FIST_SOUND_ON_MISS as boolean)
  setupToggle('dynamicWeaving',     'DYNAMIC_WEAVING',     s.DYNAMIC_WEAVING    as boolean)
  setupToggle('offhandTimer',       'SHOW_OFFHAND_TIMER',  s.SHOW_OFFHAND_TIMER as boolean)
  setupToggle('inferredDwChecks',   'INFERRED_DW_CHECKS',  s.INFERRED_DW_CHECKS as boolean)
  setupToggle('offhandCrush',       'OFFHAND_CRUSH_ENABLED', s.OFFHAND_CRUSH_ENABLED as boolean)
  setupToggle('keystrokeGrading',   'KEYSTROKE_GRADING',   s.KEYSTROKE_GRADING  as boolean)
  setupToggle('tankingMode',        'TANKING_MODE',        s.TANKING_MODE as boolean)
  setupToggle('tankHideTrack',      'TANK_HIDE_TRACK',     s.TANK_HIDE_TRACK as boolean)
  setupToggle('tankDeathMonitor',   'TANK_DEATH_MONITOR',  s.TANK_DEATH_MONITOR as boolean)

  // ── Weave key monitor (one key; 0 = off) ────────────────────
  {
    const display  = document.getElementById('weaveKeyDisplay') as HTMLElement | null
    const btnLearn = document.getElementById('btnLearnWeaveKey') as HTMLButtonElement | null
    const btnClear = document.getElementById('btnClearWeaveKey') as HTMLButtonElement | null
    let learning = false
    const showKey = (name: string): void => { if (display) display.textContent = name || 'Not set' }
    const endLearn = (): void => {
      learning = false
      btnLearn?.classList.remove('learning')
      if (btnLearn) btnLearn.textContent = 'Select Key'
    }
    showKey((s.WEAVE_KEY_DISPLAY as string) ?? '')
    btnLearn?.addEventListener('click', () => {
      if (learning) { window.settingsAPI.cancelWeaveKeyLearn(); endLearn(); return }
      learning = true
      btnLearn.classList.add('learning')
      btnLearn.textContent = 'Press a key… (click to cancel)'
      window.settingsAPI.startWeaveKeyLearn()
    })
    window.settingsAPI.onWeaveKeyLearned((result) => {
      endLearn()
      showKey(result ? result.display : 'Key monitor unavailable')
    })
    btnClear?.addEventListener('click', () => {
      if (learning) { window.settingsAPI.cancelWeaveKeyLearn(); endLearn() }
      window.settingsAPI.setSetting('WEAVE_KEY_CODE', 0)
      window.settingsAPI.setSetting('WEAVE_KEY_DISPLAY', '')
      showKey('')
    })
  }

  const weaveBandolierOffDelayEl = document.getElementById('weaveBandolierOffDelay') as HTMLInputElement | null
  if (weaveBandolierOffDelayEl) {
    weaveBandolierOffDelayEl.value = String(s.WEAVE_BANDOLIER_OFF_DELAY_MS ?? 400)
    weaveBandolierOffDelayEl.addEventListener('change', () => {
      const v = parseInt(weaveBandolierOffDelayEl.value, 10)
      if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting('WEAVE_BANDOLIER_OFF_DELAY_MS', v)
    })
  }

  const audioDebounceEl = document.getElementById('audioDebounceMs') as HTMLInputElement | null
  if (audioDebounceEl) {
    audioDebounceEl.value = String(s.AUDIO_DEBOUNCE_MS ?? 0)
    audioDebounceEl.addEventListener('change', () => {
      const v = parseInt(audioDebounceEl.value, 10)
      if (!isNaN(v) && v >= 0) window.settingsAPI.setSetting('AUDIO_DEBOUNCE_MS', v)
    })
  }
  setupToggle('windowPinned',       'WINDOW_PINNED',       s.WINDOW_PINNED      as boolean)
  setupToggle('clickThrough',       'CLICK_THROUGH_ENABLED', s.CLICK_THROUGH_ENABLED as boolean)
  // Click-through only takes effect while the window is frozen in place — reflect that in the UI.
  const windowPinnedEl = document.getElementById('windowPinned') as HTMLInputElement | null
  const clickThroughEl = document.getElementById('clickThrough') as HTMLInputElement | null
  if (windowPinnedEl && clickThroughEl) {
    const syncClickThroughEnabled = () => { clickThroughEl.disabled = !windowPinnedEl.checked }
    syncClickThroughEnabled()
    windowPinnedEl.addEventListener('change', syncClickThroughEnabled)
  }
  setupToggle('showAllCrits',          'SHOW_ALL_CRITS',             s.SHOW_ALL_CRITS             as boolean)
  setupToggle('highVisDisciplines',    'HIGH_VIS_DISCIPLINES',       s.HIGH_VIS_DISCIPLINES       as boolean)
  setupToggle('positiveAudioInWindow', 'POSITIVE_AUDIO_IN_WINDOW',   s.POSITIVE_AUDIO_IN_WINDOW   as boolean)
  setupToggle('autoDetectLog',         'AUTO_DETECT_LOG',            s.AUTO_DETECT_LOG            as boolean)
  setupToggle('tripleAttackDetection', 'TRIPLE_ATTACK_DETECTION_ENABLED', s.TRIPLE_ATTACK_DETECTION_ENABLED as boolean)
  setupToggle('weaveExplode', 'WEAVE_EXPLODE_ENABLED', s.WEAVE_EXPLODE_ENABLED as boolean)

  // ── Leaderboard settings ─────────────────────────────────────
  const lbCharName = document.getElementById('lbCharName') as HTMLInputElement | null

  if (lbCharName) lbCharName.value = (s.LEADERBOARD_CHARACTER_NAME as string) ?? ''

  lbCharName?.addEventListener('change', () => {
    window.settingsAPI.setSetting('LEADERBOARD_CHARACTER_NAME', lbCharName.value)
  })

  // Live-update if Zeal auto-detects a character while this window is open,
  // but don't clobber text the user is actively typing.
  window.settingsAPI.onCharacterDetected?.((name) => {
    if (lbCharName && document.activeElement !== lbCharName) lbCharName.value = name
  })

  setupToggle('leaderboardOptOut', 'LEADERBOARD_OPT_OUT', s.LEADERBOARD_OPT_OUT as boolean)

  // ── Rogue Mode ───────────────────────────────────────────────
  setupToggle('rogueModeEnabled', 'ROGUE_MODE_ENABLED', s.ROGUE_MODE_ENABLED as boolean)
  showModeOptions()
  await initCharacters(s)
  setupToggle('rogueMaxHitTrackingEnabled', 'ROGUE_MAX_HIT_TRACKING_ENABLED', s.ROGUE_MAX_HIT_TRACKING_ENABLED as boolean)
  setupToggle('rogueEvadeTrackingEnabled', 'ROGUE_EVADE_TRACKING_ENABLED', s.ROGUE_EVADE_TRACKING_ENABLED as boolean)
  const hastenedStealthGroup = document.getElementById('rogueHastenedStealthRank')
  if (hastenedStealthGroup) {
    const radios = hastenedStealthGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]')
    const rank = String(s.ROGUE_HASTENED_STEALTH_RANK ?? 0)
    for (const r of radios) {
      if (r.value === rank) r.checked = true
      r.addEventListener('change', () => {
        if (r.checked) window.settingsAPI.setSetting('ROGUE_HASTENED_STEALTH_RANK', parseInt(r.value, 10))
      })
    }
  }
  const rogueBackstabSetNameEl = document.getElementById('rogueBackstabSetName') as HTMLInputElement | null
  if (rogueBackstabSetNameEl) {
    rogueBackstabSetNameEl.value = (s.ROGUE_BACKSTAB_SET_NAME as string) ?? 'backstab'
    rogueBackstabSetNameEl.addEventListener('change', () => {
      window.settingsAPI.setSetting('ROGUE_BACKSTAB_SET_NAME', rogueBackstabSetNameEl.value.trim())
    })
  }
  const rogueBackstabWindowEl = document.getElementById('rogueBackstabWindowMs') as HTMLInputElement | null
  if (rogueBackstabWindowEl) {
    rogueBackstabWindowEl.value = String(s.ROGUE_BACKSTAB_WINDOW_MS ?? 300)
    rogueBackstabWindowEl.addEventListener('change', () => {
      const v = Math.min(800, Math.max(100, parseInt(rogueBackstabWindowEl.value, 10) || 300))
      rogueBackstabWindowEl.value = String(v)
      window.settingsAPI.setSetting('ROGUE_BACKSTAB_WINDOW_MS', v)
    })
  }

  // ── Close / Save & Close buttons ─────────────────────────────
  document.getElementById('btnClose')?.addEventListener('click', () => {
    window.settingsAPI.close()
  })
  document.getElementById('btnSave')?.addEventListener('click', () => {
    window.settingsAPI.close()
  })
}

// ── Tooltip ───────────────────────────────────────────────────
;(function setupTooltip(): void {
  const tipEl = document.getElementById('settings-tip') as HTMLElement | null
  if (!tipEl) return
  const tip: HTMLElement = tipEl   // nested functions below close over a definitely-non-null binding

  let current: HTMLElement | null = null

  function show(el: HTMLElement): void {
    tip.textContent = el.dataset.tip!
    tip.style.display = 'block'
    current = el
  }

  function hide(): void {
    tip.style.display = 'none'
    current = null
  }

  document.addEventListener('mousemove', (e: MouseEvent) => {
    if (tip.style.display === 'none') return
    const x = e.clientX + 14
    const y = e.clientY + 14
    const tw = tip.offsetWidth
    const th = tip.offsetHeight
    tip.style.left = (x + tw > window.innerWidth  ? window.innerWidth  - tw - 8 : x) + 'px'
    tip.style.top  = (y + th > window.innerHeight ? e.clientY - th - 8           : y) + 'px'
  })

  document.addEventListener('mouseover', (e: MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]')
    if (el && el !== current) show(el)
    else if (!el) hide()
  })

  document.addEventListener('mouseout', (e: MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]')
    if (!el) return
    const related = e.relatedTarget as HTMLElement | null
    if (!related || !el.contains(related)) hide()
  })
})()

init()

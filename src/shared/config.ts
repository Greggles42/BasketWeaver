/**
 * Central configuration for Basketweaver.
 * All tunable constants live here; patch at startup via CLI args or IPC.
 * This module is imported by both the main process and the renderer.
 */

export const Config = {
  // ── Window ──────────────────────────────────────────────────
  WINDOW_WIDTH:  376,
  WINDOW_HEIGHT: 104,
  WINDOW_OPACITY: 0.88,
  // 'standard'   — default OS-level topmost, set once when the overlay should be shown.
  // 'elevated'   — requests a higher topmost band ('screen-saver'), less likely to be
  //                bumped by other overlays that only request plain topmost.
  // 'aggressive' — elevated band, plus periodically re-asserts topmost so the overlay
  //                reclaims the front if another app steals it. Costs a bit more CPU
  //                and can cause visible z-order flicker if two apps both do this.
  ALWAYS_ON_TOP_MODE: 'standard' as 'standard' | 'elevated' | 'aggressive',

  // ── Layout ───────────────────────────────────────────────────
  HEADER_H:         22,
  FOOTER_H:         22,

  // ── Rhythm ───────────────────────────────────────────────────
  PUNCH_INTERVAL:       2.0,
  ROUND_CLUSTER_WINDOW: 0.5,

  // ── Scoring window (seconds, half-width from note target) ────
  GOOD_WINDOW: 0.80,

  // ── Manual weave window override ─────────────────────────────
  // Full window width in ms (0 = auto: derived from interval − offhand delay).
  // Dynamic weaving can still shrink the window below this value.
  WEAVE_WINDOW_MS: 500,

  // ── DW roll-fail feedback ────────────────────────────────────
  // "DW no roll" only arms when the weave key is pressed within DW_KEY_AFTER_MAINHAND_MS of a
  // mainhand swing, and fires if no weave swing is seen within DW_ROLL_FAIL_DELAY_MS of the press.
  // Measured from a Weave Trace: weave swings arrive 130–165ms after the key press (the weave set is
  // equipped for ~210ms), so anything under ~200ms flags real weaves as no-roll.
  DW_ROLL_FAIL_DELAY_MS: 250,
  DW_KEY_AFTER_MAINHAND_MS: 1000,
  // Settings window only: show the debug/diagnostic tools (debug report, weave trace, Zeal log).
  SHOW_DEBUG_OPTIONS: false,
  // What a "DW no roll" does: 'on' = soft chirp + text, 'hit' = hit (punch) sound + text, 'miss' = miss (whiff) sound + text, 'off' = nothing.
  DW_NO_ROLL_MODE: 'on' as 'on' | 'off' | 'hit' | 'miss',
  // Weave feedback sounds: 'standard' = distinct hit / miss / no-roll cues, 'allHit' = every weave cue
  // (miss and no-roll too) plays the hit sound for a steady beat, 'noRollWhiff' = a no-roll plays the miss whiff.
  WEAVE_AUDIO_MODE: 'standard' as 'standard' | 'allHit' | 'noRollWhiff',

  // ── Inferred DW checks ───────────────────────────────────────
  // When true, arms the DW no-roll timer from bandolier swap events (isWeaveSet=true)
  // instead of from the configured weave key. Works without a weave key and confirms
  // the swap actually happened rather than relying on a key press.
  INFERRED_DW_CHECKS: false,

  // ── Clip detection ───────────────────────────────────────────
  CLIP_DETECTION_WINDOW: 0.80,
  CLIP_AUTO: true,

  // ── Colors (CSS strings for canvas) ─────────────────────────
  C_GOOD:        '#50e68c',

  // ── Audio ────────────────────────────────────────────────────
  SAMPLE_RATE:  44100,
  FX_VOLUME:    0.62,
  FIST_SOUND_ON_MISS: true,
  POSITIVE_AUDIO_IN_WINDOW: false,  // punch sound on any in-window attempt; whiff on out-of-window

  // ── Audio volumes (0–1, 1.0 = unity) ─────────────────────────
  VOLUME_MASTER: 1.0,
  VOLUME_PROC:   1.0,
  VOLUME_EPIC:   1.0,
  VOLUME_WU:     0.7,

  // ── Audio debounce — minimum ms between repeated crush/punch/whiff sounds ──
  // 0 = disabled. Use ~50–150 ms to prevent double-firing in hybrid mode.
  AUDIO_DEBOUNCE_MS: 150,

  // ── Sound trigger thresholds ─────────────────────────────────
  CRIT_DAMAGE_THRESHOLD:  400,   // min crit damage for epic.wav
  HUGE_ROUND_THRESHOLD:   800,   // min round damage for oh_snap.wav
  WU_PROC_CHANCE:         100,   // % chance (0-100) the kungfu sound plays when Wu procs
  WU_DAMAGE_THRESHOLD:    200,   // min round damage for the kungfu sound to play (default mode: threshold-gated)

  // ── Runtime toggle states (tracked in main process) ──────────
  BUFF_SOUND_ENABLED: true,

  // ── Debuff alerts — each controls both the overlay banner and its sound.
  // "off" disables the alert entirely; otherwise the banner shows and the
  // named trigger plays. Enrage has two trigger choices: the enraged.mp3
  // voice line, or the original synthesized alarm beeps.
  ROOT_ALERT_MODE:   'voice' as 'off' | 'voice',
  TASH_ALERT_MODE:   'voice' as 'off' | 'voice',
  SLOW_ALERT_MODE:   'voice' as 'off' | 'voice',
  SNARE_ALERT_MODE:  'voice' as 'off' | 'voice',
  ENRAGE_ALERT_MODE: 'beep' as 'off' | 'voice' | 'beep',
  // Minimum ms between repeats of each debuff alert's sound. Resets when
  // the target dies or combat ends, so the next fight's first alert always plays.
  DEBUFF_AUDIO_DEBOUNCE_MS: 3000,   // min ms between repeats of any debuff/enrage alert sound
  AUDIO_ENABLED:      true,
  WINDOW_PINNED:      true,
  // Only takes effect while WINDOW_PINNED is also true — see onSetClickThrough in main.ts.
  CLICK_THROUGH_ENABLED: false,

  // ── Mainhand attack type ──────────────────────────────────────
  // Controls which EQ log verb triggers MAINHAND_CRUSH events.
  // Auto-set when a weapon is selected from the mainhand preset list.
  MAINHAND_ATTACK_TYPE: 'crush' as 'crush' | 'slash' | 'pierce' | 'punch',

  DYNAMIC_WEAVING: true,
  SHOW_OFFHAND_TIMER: true,
  OVERLAY_STYLE: 'refined' as 'refined' | 'highcontrast',
  TRACKING_SOURCE: 'log' as 'log' | 'hybrid' | 'zealfull',

  // ── Timing offsets ────────────────────────────────────────────
  TARGET_OFFSET:         0.000,
  LATENCY_COMPENSATION:  0.000,

  // ── Visual-only hit zone offset (pixels, does not affect timing) ──
  // Positive = shift hit zone right (horizontal) or down (vertical).
  HIT_ZONE_VISUAL_OFFSET: 0,

  // ── Target position (% from approach side, does not affect timing) ──
  // 18 = hit zone sits 18% from the left (H) / 82% from the top (V),
  // leaving ~82% of the highway as runway ahead of it.
  TARGET_POSITION_PCT: 18,

  // ── Grading mode ─────────────────────────────────────────────
  // When true, weave attempt grading is based on keystrokes that land in the
  // weave window rather than EQ log fist-attack events. This avoids dual-wield
  // proc failures counting as missed weaves.
  KEYSTROKE_GRADING: false,

  // ── Tank Death Monitoring ────────────────────────────────────
  // Identifies the tank from the raid's complete-heal chain and warns when
  // that tank is slain (threat may flip to a DPS).
  TANK_DEATH_MONITOR: true,

  // ── Tanking Mode ─────────────────────────────────────────────
  // Adds a panel below the overlay with the NPC's incoming melee, casts and debuffs, and its swing timer.
  TANKING_MODE: false,
  TANK_PANEL_HEIGHT: 92,
  // Tanking Mode for a character that doesn't weave: the track and footer give way to one slim notification strip.
  TANK_HIDE_TRACK: false,
  TANK_ONLY_HEIGHT: 52,      // header + strip, replaces WINDOW_HEIGHT

  // ── Weave key monitor ────────────────────────────────────────
  // Windows Virtual Key code of the key the player uses to initiate a weave
  // (0 = disabled). Matched against uiohook keydown events so the press is
  // detected even when EQ has focus. WEAVE_KEY_DISPLAY is the human-readable
  // label shown in settings (e.g. 'F5', 'Space', 'q').
  WEAVE_KEY_CODE:     0,
  WEAVE_KEY_DISPLAY:  '',
  SHOW_ALL_CRITS: true,
  // While a discipline runs, fill the whole overlay with its colour as a draining meter (replaces the thin timer lines).
  HIGH_VIS_DISCIPLINES: false,

  // ── Weapon / haste ────────────────────────────────────────────
  BASE_WEAPON_DELAY:    20,  // EQ tenths-of-seconds
  OFFHAND_WEAPON_DELAY: 16,  // EQ tenths-of-seconds (offhand/fist weapon)
  BASE_WEAPON_NAME:     '',  // display name for mainhand preset (avoids alphabetical tie-breaking)
  OFFHAND_WEAPON_NAME:  '',  // display name, set via tray Offhand Delay
  HASTE_PCT:             0.0,
  OFFHAND_CRUSH_ENABLED: false,  // treat 2nd crush in a round as offhand (blunt OH weapons like Ribcracker)
  TRIPLE_ATTACK_DETECTION_ENABLED: true,  // Monk: flag 3 mainhand crush hits landing within 100ms as a Triple Attack proc
  WEAVE_EXPLODE_ENABLED: true,  // pop the weave-window box into shards when a weave lands on target
  WEAVE_BANDOLIER_ACTIVE:       false, // runtime: true while a weave bandolier set is loaded (set name contains "weave" but not "2h"/"two hand")
  WEAVE_BANDOLIER_OFF_DELAY_MS: 400,   // ms to keep weave active after swap-back message (Zeal pipe arrives before hit)

  // ── Rogue Mode ──────────────────────────────────────────────
  // Replaces normal mainhand/offhand swing tracking with a backstab-cooldown
  // timer + weapon-swap prompts. Fixed 10s base cooldown, scaled by haste.
  ROGUE_MODE_ENABLED:        false,      // user toggle
  ROGUE_BACKSTAB_SET_NAME:   'backstab', // substring match (case-insensitive) against "Loading bandolier set <name>."
  ROGUE_BACKSTAB_SET_ACTIVE: false,      // runtime: true while the backstab bandolier set is loaded
  ROGUE_SWAP_WARN_MS:        1500,       // ms before backstab-ready to fire the "swap to backstab weapon" prompt
  ROGUE_BACKSTAB_WINDOW_MS:  300,        // width (ms) of the red backstab weave-window box, user-adjustable 100-800
  ROGUE_MAX_HIT_TRACKING_ENABLED: true,  // show/track a "new max hit" banner per weapon for landed backstabs

  // Evade/Hide reuse tracking — server reuse timer is HideReuseTime (8s base)
  // minus GetAA(209), minus a further 1s server-side quirk (see changelog.txt),
  // so the real reuse is (8 - AA209) - 1 seconds. The live server code reads
  // AA id 209 for that reduction, which is actually aaDeathPeace (Necromancer),
  // not Hastened Stealth (622, Shaman) despite the latter's "reduces hide/evade
  // reuse by 1s/rank" description — likely a server data/code bug. Either way,
  // the net effect at live is -1s of reuse per rank, which is what this setting
  // models; not detectable from the log, so it's user-selectable here (0-3).
  ROGUE_EVADE_TRACKING_ENABLED:  true,   // show the evade/hide cooldown strip alongside the backstab track
  ROGUE_HASTENED_STEALTH_RANK:  0,       // 0 (None) - 3 (max rank); each rank shaves 1s off the 8s base reuse

  // Mainhand 2H weapons — used for swing interval detection via /mystats
  WEAPON_PRESETS: {
    "Fiery Staff of Zha":                      { delay: 20, attackType: 'crush' },
    "Mithril Shod Staff":                      { delay: 20, attackType: 'crush' },
    "Runed Fighters Staff":                    { delay: 20, attackType: 'crush' },
    "Skull Staff of Geoffrey":                 { delay: 20, attackType: 'crush' },
    "Crow Footed Lance":                       { delay: 20, attackType: 'pierce' },
    "Staff of Agonizing Battle":               { delay: 20, attackType: 'crush' },
    "Ornate Greatblade":                       { delay: 23, attackType: 'slash' },
    "Greater Poleaxe of Sorrow":               { delay: 24, attackType: 'slash' },
    "Ironbound Quarterstaff":                  { delay: 25, attackType: 'crush' },
    "Kavilis Mosquito Lance":                  { delay: 25, attackType: 'pierce' },
    "Coral Hilted Tulwar":                     { delay: 25, attackType: 'slash' },
    "Bo Staff of Transcendence":               { delay: 28, attackType: 'crush' },
    "Rune Etched Bamboo Bo":                   { delay: 28, attackType: 'crush' },
    "Wu's Quivering Staff":                    { delay: 28, attackType: 'crush' },
    "War Marshall's Bladed Staff":             { delay: 28, attackType: 'slash' },
    "Screamstaff":                             { delay: 29, attackType: 'crush' },
    "Abashi's Rod of Disempowerment":          { delay: 30, attackType: 'crush' },
    "Caen's Bo Staff of Fury":                 { delay: 30, attackType: 'crush' },
    "Peacebringer":                            { delay: 30, attackType: 'crush' },
    "Staff of Transcendence":                  { delay: 30, attackType: 'crush' },
    "The Arm of Quellious":                    { delay: 30, attackType: 'crush' },
    "Tranquil Staff":                          { delay: 30, attackType: 'crush' },
    "Greatstaff of Thunder":                   { delay: 30, attackType: 'crush' },
    "Stone Etched War Sword":                  { delay: 30, attackType: 'slash' },
    "Huntsmans Cleaver":                       { delay: 30, attackType: 'slash' },
    "Greatstaff of the Four Winds":            { delay: 31, attackType: 'crush' },
    "Blade of War":                            { delay: 32, attackType: 'slash' },
    "Runed Lance of Gryme":                    { delay: 32, attackType: 'pierce' },
    "White Fire Warsword":                     { delay: 32, attackType: 'slash' },
    "Cleaver of Souls":                        { delay: 34, attackType: 'crush' },
    "Staff of Flowing Water":                  { delay: 34, attackType: 'crush' },
    "Bo Staff of Trorsmang":                   { delay: 35, attackType: 'crush' },
    "Efreeti Ice Staff":                       { delay: 35, attackType: 'crush' },
    "Soldiers Practice Cudgel":                { delay: 35, attackType: 'crush' },
    "Tae Ew Two Hand Hammer":                  { delay: 35, attackType: 'crush' },
    "Wrath of Mithaniel":                      { delay: 35, attackType: 'crush' },
    "Earthspined Staff":                       { delay: 35, attackType: 'crush' },
    "Basalt Greatsword of the Protector":      { delay: 35, attackType: 'slash' },
    "Darwols Cleaver":                         { delay: 35, attackType: 'slash' },
    "Obsidian Greatblade":                     { delay: 35, attackType: 'slash' },
    "Warders Ornate Broadsword":               { delay: 35, attackType: 'slash' },
    "Amygdalan War Staff":                     { delay: 36, attackType: 'crush' },
    "Astral Maul":                             { delay: 36, attackType: 'crush' },
    "Exquisite Velium Brawl Stick":            { delay: 36, attackType: 'crush' },
    "Rod of Mourning":                         { delay: 36, attackType: 'crush' },
    "Tae Ew War Maul":                         { delay: 36, attackType: 'crush' },
    "Vanazir, Dreamer's Despair":              { delay: 36, attackType: 'crush' },
    "Vius Maul":                               { delay: 36, attackType: 'crush' },
    "White Fire Maul":                         { delay: 36, attackType: 'crush' },
    "Wrapped Velium Brawl Stick":              { delay: 36, attackType: 'crush' },
    "Timeless Coral Greatsword":               { delay: 36, attackType: 'slash' },
    "Carved Velium Brawl Stick":               { delay: 37, attackType: 'crush' },
    "Massive Velium Brawl Stick":              { delay: 37, attackType: 'crush' },
    "Staff of Battle":                         { delay: 37, attackType: 'crush' },
    "Clawed Griffin Sword":                    { delay: 37, attackType: 'slash' },
    "Etched Velium Brawl Stick":               { delay: 38, attackType: 'crush' },
    "Gaudralek, Sword of the Sky":             { delay: 38, attackType: 'slash' },
    "Meljeldin, Bane of Giants":               { delay: 38, attackType: 'slash' },
    "Runestone Maul":                          { delay: 38, attackType: 'crush' },
    "Heavy Velium Brawl Stick":                { delay: 39, attackType: 'crush' },
    "Petrified Heartwood Flamberge":           { delay: 39, attackType: 'slash' },
    "Great Lance of Stone":                    { delay: 39, attackType: 'pierce' },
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
    "Blackend Greatsword":                     { delay: 40, attackType: 'slash' },
    "Rocksmasher":                             { delay: 41, attackType: 'crush' },
    "Facesmasher":                             { delay: 42, attackType: 'crush' },
    "Palladius' Axe of Slaughter":             { delay: 42, attackType: 'slash' },
    "The Sword of Ssraeshza":                  { delay: 42, attackType: 'slash' },
    "Blade of Angles":                         { delay: 42, attackType: 'slash' },
    "Great Sword of Pestilence":               { delay: 42, attackType: 'slash' },
    "Frostreaver":                             { delay: 43, attackType: 'slash' },
    "Herbalists Spade":                        { delay: 43, attackType: 'crush' },
    "Scalecracker":                            { delay: 43, attackType: 'crush' },
    "Shovel of the Harvest":                   { delay: 43, attackType: 'crush' },
    "Ancient Prismatic Brawl Stick":           { delay: 44, attackType: 'crush' },
    "Petrified Rod":                           { delay: 44, attackType: 'crush' },
    "Priceless Velium Brawl Stick":            { delay: 44, attackType: 'crush' },
    "Premier Brawl Stick of Secundae":         { delay: 44, attackType: 'crush' },
    "Primal Velium Brawl Stick":               { delay: 44, attackType: 'crush' },
    "Windblade":                               { delay: 44, attackType: 'slash' },
    "Shadowed Torment":                        { delay: 44, attackType: 'slash' },
    "Premier Claymore of Secundae":            { delay: 44, attackType: 'slash' },
    "Primal Velium Claidhmore":                { delay: 44, attackType: 'slash' },
    "Priceless Velium Claidhmore":             { delay: 44, attackType: 'slash' },
    "Ancient Prismatic Claymore":              { delay: 44, attackType: 'slash' },
    "Priceless Velium Battle Axe":             { delay: 44, attackType: 'slash' },
    "Emaciated Maul of the Overseer":          { delay: 45, attackType: 'crush' },
    "Norge`tal":                               { delay: 45, attackType: 'slash' },
    "Twisted Steel Bastard Sword":             { delay: 45, attackType: 'slash' },
    "Blackstone Maul":                         { delay: 53, attackType: 'crush' },
    "Plankton Laced Greatsword":               { delay: 65, attackType: 'slash' },
  } as Record<string, { delay: number; attackType: 'crush' | 'slash' | 'pierce' | 'punch' }>,

  // Offhand / fist weapons — used only for BWOH delay lookup, never for swing interval
  OFFHAND_PRESETS: {
    "Fangs of Vyzh`dra":                       19,
    "Fist of Acrylia":                         19,
    "Glowing Mithril Ulak":                    20,
    "Gharn's Rock of Smashing":                19,
    "Fist of Glowing Acrylia":                 19,
    "Horns of Chaos":                          18,
    "Fist of Nature":                          18,
    "Sceptre of Destruction":                  18,
    "Baton of Flame":                          17,
    "Blackout":                                22,
    "Wurmscale Fistwraps":                     18,
    "Essence Mace":                            18,
    "Priceless Velium Fist Wraps":             20,
    "Howling Orb":                             19,
    "Primal Velium Fist Wraps":                20,
    "Dragonrib Club":                          17,
    "Bone Spiked Crusher":                     18,
    "Fist of Mithril":                         22,
    "Ancient Prismatic Fist Wraps":            20,
    "Premier Fist Wraps of Secundae":          20,
    "Sap Encrusted Branch":                    19,
    "Skybreaker":                              19,
    "Fist of Pummeling Prowess":               19,
    "Wu's Fist of Mastery":                    22,
    "Etched Bone Ulak":                        20,
    "Neb's Warbone":                           23,
    "Possessed Sacrificial Club":              19,
    "Ribcracker":                              25,
    "Velium Maul of Superiority":              18,
    "Primal Velium Battlehammer":              20,
    "Ancient Prismatic Staff":                 20,
    "Priceless Velium Battlehammer":           20,
    "Ancient Prismatic Mace":                  20,
    "Vius Handwraps":                          22,
    "Ancient Prismatic Battlehammer":          20,
    "Premier Battlehammer of Secundae":        20,
    "Premier Mace of Secundae":                20,
    "Hammer of the Ironfrost":                 20,
    "Astral Handwraps":                        22,
    "Epic Fists":                              16,
    "White Fire Handwraps":                    22,
    "Acrylia Handled Broadsword":              19,
    "Blade of Carnage":                        20,
    "Grats Bloodfrenzy":                       20,
    "Bloodfrenzy":                             20,
    "Braid of Golden Hair":                    21,
    "Jagged Long Sword":                       30,
    "Vyzh`dra's Render of Souls":              24,
    "Ans Fiel`Tian":                           28,
    "Sarnak Lightning Caller":                 28,
    "Skullcrusher":                            28,
    "Skullcrusher of Kragg":                   28,
    "Longsword of Freedom":                    29,
    "Sabertooth":                              29,
    "Fist of Zek":                             30,
    "Katana of Endurance":                     30,
    "Smolder":                                 30,
    "Katana of Enduring Stone":                31,
    "Katana of Flowing Water":                 33,
    "Green Jade Axe":                          34,
    "Scimitar of the Emerald Dawn":            34,
    "Yttrium Spiked Gloves":                   20,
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
    "Sword of Primordial Power":               30,
    "Honorable Longsword":                     30,
    "Onyx Gavel":                              30,
    "Blade of the Seneschal":                  32,
    "Longsword of Light":                      36,
  } as Record<string, number>,

  // ── EQ log regex patterns ─────────────────────────────────────
  // Riposte lines must be checked first — they can match crush/fist patterns
  // but are not normal swing-timer events and would corrupt interval tracking.
  RIPOSTE_PATTERNS:      ['^You riposte\\b'],
  // "hit" is included because fire/water/air elemental illusions replace the
  // H2H skill verb (punch/strike) with the race's generic "hit" text.
  FIST_HIT_PATTERNS:     ['^You (?:punch|strike|hit)\\b'],
  FIST_MISS_PATTERNS:    ['^You try to (?:punch|strike|hit)\\b', '^You attempt to (?:punch|strike|hit)\\b'],
  // Damage sources counted toward net DPS but not swing-timer events.
  // Kick variants: hits count as MISC_DAMAGE, misses are consumed silently (damage=0 → no emit).
  FLYING_KICK_PATTERNS:  [
    '^You flying kick\\b',
    '^You kick\\b',
    '^You roundkick\\b',
    '^You eagle strike\\b',
    '^You dragon punch\\b',
    '^You tiger claw\\b',
    '^You try to kick\\b',
    '^You attempt to kick\\b',
    '^You try to roundkick\\b',
    '^You attempt to roundkick\\b',
    '^You try to eagle strike\\b',
    '^You attempt to eagle strike\\b',
    '^You try to dragon punch\\b',
    '^You attempt to dragon punch\\b',
    '^You try to tiger claw\\b',
    '^You attempt to tiger claw\\b',
  ],
  PROC_HIT_PATTERNS:     ['^You hit\\b', ' was hit by non-melee for '],
  OUT_OF_RANGE_PATTERNS:    ['Your target is too far away', 'You cannot see your target', "You can't hit them from here"],
  CURSOR_BLOCKED_PATTERNS:  ['You cannot swap items when holding something'],
  // Fight start is driven only by the player's own engagement — casting or landing/attempting
  // an attack — never by the mob hitting/casting on the player first (see ensureCombat() calls).
  COMBAT_START_PATTERNS: [
    '^You begin casting\\b',
  ],
  // Mob-death patterns — trigger grade screen + end-combat sound
  // ── Buff tracking patterns ────────────────────────────────────
  // Avatar (any tier: Avatar / Primal Avatar / Ancient: Ferine Avatar / Ancient: Feral Avatar)
  AVATAR_GAINED_PATTERNS: [
    'Your body screams with the power of an [Aa]vatar',
    'Your body screams with the power of a ferine [Aa]vatar',
    'Your body screams with the power of a feral [Aa]vatar',
  ],
  AVATAR_LOST_PATTERNS: [
    '^The Avatar departs\\.',
    '^The ferine Avatar departs\\.',
  ],
  // Savagery (Beastlord discipline) / Ferocity (Planes of Power upgrade)
  SAVAGERY_GAINED_PATTERNS: [
    'Your lips curl into a feral snarl as you descend into savagery',
    'Your lips curl into a feral snarl as you descend into ferocity',
  ],
  SAVAGERY_LOST_PATTERNS: [
    '^The savagery fades\\.',
    '^The ferocity fades\\.',
  ],
  // Innerflame (Monk discipline)
  INNERFLAME_GAINED_PATTERNS: [
    'Your muscles bulge with the force of will\\.',
  ],
  INNERFLAME_LOST_PATTERNS: [
    'Your strength of will fades\\.',
  ],

  // Whirlwind (Monk discipline)
  WHIRLWIND_GAINED_PATTERNS: [
    'Your instincts take over as you turn aside every attack\\.',
  ],
  WHIRLWIND_LOST_PATTERNS: [
    'Your fury fades\\.',
  ],

  // Stonestance (Monk discipline)
  STONESTANCE_GAINED_PATTERNS: [
    'Your body becomes one with the earth\\.',
  ],
  STONESTANCE_LOST_PATTERNS: [
    'You are no longer one with the earth\\.',
  ],

  // Evasive / Defensive (Warrior disciplines). Only the player's own use prints
  // "You assume ..."; everyone else's is "<Name> assumes ...". The ^ anchor also
  // rejects chat quoting the line. Both share one fade message (as do Aggressive
  // and Precision), which is fine: only one discipline can be active at a time.
  EVASIVE_GAINED_PATTERNS: [
    '^You assume an evasive fighting style\\.',
  ],
  DEFENSIVE_GAINED_PATTERNS: [
    '^You assume a defensive fighting style\\.',
  ],
  WARRIOR_STANCE_LOST_PATTERNS: [
    '^You return to your normal fighting style\\.',
  ],

  // /disc command output (server strings 504 / 393 in eqstr_en.txt). The message
  // reports the shared discipline reuse timer without naming a discipline.
  DISC_TIMER_PATTERNS: [
    '^You can use a new discipline in (\\d+) minutes? (\\d+) seconds?\\.',
  ],
  DISC_READY_PATTERNS: [
    '^You are ready to use a new discipline now\\.',
  ],

  // Monk Mend skill (server strings 349-352 in eqstr_en.txt). Success, critical,
  // worsen and fail all start the reuse timer. "Ability recovery time not yet
  // met." (used too early) deliberately does not match.
  MEND_PATTERNS: [
    '^You (?:magically )?mend your wounds and heal',
    '^You have worsened your wounds!',
    '^You have failed to mend your wounds\\.',
  ],

  // Character level — used only to compute the real server-side discipline
  // reuse/recast cooldown (see shared/discipline-timers.ts); nothing else in
  // the app tracks level/class.
  CHARACTER_LEVEL: 65,

  // Rogue Hide / in-combat Evade — both put the same reuse timer on cooldown
  // whether they land or fail, so success and fail each start the countdown.
  HIDE_SUCCESS_PATTERNS: [
    '^You have hidden yourself from view\\.',
  ],
  HIDE_FAIL_PATTERNS: [
    '^You failed to hide yourself\\.',
  ],
  EVADE_SUCCESS_PATTERNS: [
    '^You have momentarily ducked away from the main combat\\.',
  ],
  EVADE_FAIL_PATTERNS: [
    '^Your attempts at ducking clear of combat fail\\.',
  ],

  // ── Auto-detect active log ────────────────────────────────────
  // When enabled, monitors all eqlog_*.txt files in the log directory and
  // automatically switches to whichever file is actively growing.
  AUTO_DETECT_LOG: false,

  // ── Leaderboard ───────────────────────────────────────────────
  LEADERBOARD_CHARACTER_NAME: '',   // auto-populated from log filename or Zeal pipe
  LEADERBOARD_OPT_OUT: false,       // when true, fight records are never uploaded to the community leaderboard

  // ── Ignored characters ──────────────────────────────────────────
  // When the active character (LEADERBOARD_CHARACTER_NAME) matches one of these
  // names (case-insensitive), the overlay window is not kept always-on-top.
  IGNORED_CHARACTERS: [] as string[],

  // ── Per-character mode ──────────────────────────────────────────
  // Overrides the Rogue / Tanking / hide-track toggles while that character is active (shared/character-modes.ts).
  CHARACTER_MODES: {} as import('./character-modes').CharacterModeMap,

  // Critical hit notification lines — separate from the damage line
  CRIT_HIT_PATTERNS: [
    'You deliver a Crippling Blow',
    'You deliver a critical hit',
  ],

  // Silent-end patterns — stop combat tracking, no grade/sound
  COMBAT_END_PATTERNS: [
    '\\bYou have been slain\\b',    // you died
    '\\bYou have left the zone\\b',
    '^Welcome to EverQuest',
  ],
}

export type ConfigType = typeof Config

/** Tanking Mode without the weave track: only the header, a notification strip and the tank panel are shown. */
export function tankOnly(c: ConfigType): boolean { return c.TANKING_MODE && c.TANK_HIDE_TRACK }

/** Height of the part above the Tanking Mode panel. */
export function baseHeight(c: ConfigType): number { return tankOnly(c) ? c.TANK_ONLY_HEIGHT : c.WINDOW_HEIGHT }

/** Overlay window height: the normal overlay plus the Tanking Mode panel when it's on. */
export function overlayHeight(c: ConfigType): number {
  return baseHeight(c) + (c.TANKING_MODE ? c.TANK_PANEL_HEIGHT : 0)
}

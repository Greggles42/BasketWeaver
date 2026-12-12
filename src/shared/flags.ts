/** On/off state the overlay mirrors from the main process. Always sent as absolute values (never "toggle"),
 *  so the overlay, Settings window and tray can't drift apart. */
export interface OverlayFlags {
  audio: boolean
  buffSound: boolean
  pinned: boolean
  rogue: boolean
  dynamicWeaving: boolean
  offhandTimer: boolean
}

export function overlayFlags(c: {
  AUDIO_ENABLED: boolean; BUFF_SOUND_ENABLED: boolean; WINDOW_PINNED: boolean
  ROGUE_MODE_ENABLED: boolean; DYNAMIC_WEAVING: boolean; SHOW_OFFHAND_TIMER: boolean
}): OverlayFlags {
  return {
    audio: c.AUDIO_ENABLED, buffSound: c.BUFF_SOUND_ENABLED, pinned: c.WINDOW_PINNED,
    rogue: c.ROGUE_MODE_ENABLED, dynamicWeaving: c.DYNAMIC_WEAVING, offhandTimer: c.SHOW_OFFHAND_TIMER,
  }
}

import { describe, it, expect } from 'vitest'
import { Config } from '../src/shared/config'
import { SETTINGS, SETTING_KEYS, OVERLAY_SETTING_KEYS, coerceSetting } from '../src/shared/settings-schema'

describe('settings schema', () => {
  it('every schema key exists in Config (a typo would silently do nothing)', () => {
    for (const key of SETTING_KEYS) expect(Object.prototype.hasOwnProperty.call(Config, key), key).toBe(true)
  })

  it('every default in Config is acceptable to its own schema entry', () => {
    for (const key of SETTING_KEYS) {
      const v = (Config as Record<string, unknown>)[key]
      expect(coerceSetting(SETTINGS[key], v), `${key}=${String(v)}`).toBe(v)
    }
  })

  it('rejects wrong types and unknown enum values; clamps numbers', () => {
    expect(coerceSetting(SETTINGS.KEYSTROKE_GRADING, 'yes')).toBeUndefined()
    expect(coerceSetting(SETTINGS.DW_NO_ROLL_MODE, 'loud')).toBeUndefined()
    expect(coerceSetting(SETTINGS.DW_NO_ROLL_MODE, 'hit')).toBe('hit')
    expect(coerceSetting(SETTINGS.ROGUE_BACKSTAB_WINDOW_MS, 5000)).toBe(800)
    expect(coerceSetting(SETTINGS.ROGUE_BACKSTAB_WINDOW_MS, 1)).toBe(100)
    expect(coerceSetting(SETTINGS.CHARACTER_LEVEL, NaN)).toBeUndefined()
    expect(coerceSetting(SETTINGS.CHARACTER_LEVEL, 99)).toBe(65)
  })

  it('overlay keys are a subset of the schema', () => {
    for (const key of OVERLAY_SETTING_KEYS) expect(SETTINGS[key].overlay).toBe(true)
  })
})

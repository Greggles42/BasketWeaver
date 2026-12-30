import { describe, it, expect } from 'vitest'
import { CHARACTER_MODES, changeFlags, characterFromLog, cleanModes, findCharacter, modeOf, type CharacterMode } from '../src/shared/character-modes'
import { Config, overlayHeight, tankOnly } from '../src/shared/config'

const F = (m: CharacterMode) => CHARACTER_MODES[m].flags

describe('character modes', () => {
  it('every mode survives a round trip through its flags', () => {
    for (const m of Object.keys(CHARACTER_MODES) as CharacterMode[]) expect(modeOf(F(m))).toBe(m)
  })
  it('toggles move a character between modes', () => {
    expect(modeOf(changeFlags(F('weave'), { TANKING_MODE: true }))).toBe('tank-weave')
    expect(modeOf(changeFlags(F('tank-weave'), { TANK_HIDE_TRACK: true }))).toBe('tank')
    expect(modeOf(changeFlags(F('tank'), { TANKING_MODE: false }))).toBe('weave')
    expect(modeOf(changeFlags(F('rogue'), { TANKING_MODE: true }))).toBe('tank-rogue')
  })
  it('Rogue Mode and a hidden track exclude each other', () => {
    expect(modeOf(changeFlags(F('tank'), { ROGUE_MODE_ENABLED: true }))).toBe('tank-rogue')
    expect(changeFlags(F('tank-rogue'), { TANK_HIDE_TRACK: true })).toEqual(F('tank'))
  })
  it('names match regardless of case', () => {
    expect(findCharacter({ Gabbiz: 'tank' }, ' gabbiz ')).toBe('Gabbiz')
    expect(findCharacter({ Gabbiz: 'tank' }, 'Other')).toBeUndefined()
    expect(findCharacter({ Gabbiz: 'tank' }, '')).toBeUndefined()
  })
  it('drops invalid saved entries', () => {
    expect(cleanModes({ A: 'tank', B: 'nope', C: 3, D: 'toString', ' ': 'weave' })).toEqual({ A: 'tank' })
    for (const bad of [undefined, null, [], 'x']) expect(cleanModes(bad)).toEqual({})
  })
  it('reads the character from a log path', () => {
    expect(characterFromLog('C:\\EQ\\eqlog_Gabbiz_pq.proj.txt')).toBe('Gabbiz')
    expect(characterFromLog('C:/my_logs/eqlog_Gabbiz_pq.proj.txt')).toBe('Gabbiz')
    expect(characterFromLog('C:/EQ/notes.txt')).toBe('')
    expect(characterFromLog('')).toBe('')
  })
  it('only hides the track, and only shrinks the window, while tanking', () => {
    const h = (m: CharacterMode) => overlayHeight({ ...Config, ...F(m) })
    expect([h('weave'), h('rogue'), h('tank-weave'), h('tank')]).toEqual([104, 104, 196, 144])
    expect(tankOnly({ ...Config, TANKING_MODE: false, TANK_HIDE_TRACK: true })).toBe(false)
  })
})

import { describe, it, expect } from 'vitest'
import { LogReader } from '../src/main/log-reader'
import { ZealReader } from '../src/main/zeal-reader'
import { Config } from '../src/shared/config'
import { computeDiscReuseSeconds } from '../src/shared/discipline-timers'
import { EvType, type GameEvent } from '../src/shared/events'

function logBuffs(line: string, opts: object): unknown[] {
  const events: GameEvent[] = []
  const r = new LogReader('nonexistent.txt', Config, ev => events.push(ev), opts) as any
  r.processLine(`[Tue Dec 29 13:09:40 2026] ${line}`)
  return events.filter(e => e.type === EvType.BUFF_CHANGED).map(e => e.data)
}

describe.each([['full log', {}], ['missOnly', { missOnly: true, noBandolier: true }]])('warrior disciplines (%s)', (_n, opts) => {
  it("starts on the player's own use", () => {
    expect(logBuffs('You assume an evasive fighting style.', opts)).toEqual([{ buff: 'evasive', active: true }])
    expect(logBuffs('You assume a defensive fighting style.', opts)).toEqual([{ buff: 'defensive', active: true }])
  })
  it('clears both on the shared fade line', () => {
    expect(logBuffs('You return to your normal fighting style.', opts)).toEqual([
      { buff: 'evasive', active: false }, { buff: 'defensive', active: false },
    ])
  })
  it.each([
    'Juster assumes an evasive fighting style.',
    'Juster assumes a defensive fighting style.',
    "Juster says, 'You assume a defensive fighting style.'",
    'You assume an aggressive fighting style.',
  ])('ignores: %s', line => { expect(logBuffs(line, opts)).toEqual([]) })
})

describe('warrior disciplines (Zeal pipe)', () => {
  const zealBuffs = (text: string): unknown[] => {
    const events: GameEvent[] = []
    const r = new ZealReader(Config, ev => events.push(ev)) as any
    r.processTextPatterns(text, 0)
    return events.filter(e => e.type === EvType.BUFF_CHANGED).map(e => e.data)
  }
  it("only reacts to the player's own use", () => {
    expect(zealBuffs('You assume an evasive fighting style.')).toEqual([{ buff: 'evasive', active: true }])
    expect(zealBuffs('You assume a defensive fighting style.')).toEqual([{ buff: 'defensive', active: true }])
    expect(zealBuffs('Juster assumes a defensive fighting style.')).toEqual([])
    expect(zealBuffs('You return to your normal fighting style.')).toHaveLength(2)
  })
})

describe('warrior discipline reuse', () => {
  it('matches the server values', () => {
    expect(computeDiscReuseSeconds('evasive', 52)).toBe(900)
    expect(computeDiscReuseSeconds('evasive', 60)).toBe(468)
    expect(computeDiscReuseSeconds('evasive', 65)).toBe(468)
    expect(computeDiscReuseSeconds('defensive', 55)).toBe(900)
    expect(computeDiscReuseSeconds('defensive', 65)).toBe(630)
  })
})

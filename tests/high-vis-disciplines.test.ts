import { describe, expect, it } from 'vitest'
import { activeDiscipline, formatSeconds } from '../src/shared/discipline-timers'

const none = { stonestance: 0, whirlwind: 0, innerflame: 0, evasive: 0, defensive: 0 }

it('formatSeconds counts whole seconds, never below zero', () => {
  expect([180_000, 141_200, 400, -50].map(formatSeconds)).toEqual(['180s', '142s', '1s', '0s'])
})

describe('activeDiscipline', () => {
  it('is null when nothing runs or it has just expired', () => {
    expect(activeDiscipline(none, 5000)).toBeNull()
    expect(activeDiscipline({ ...none, innerflame: 5000 }, 5000)).toBeNull()
  })
  it('drains over the discipline\'s own duration', () => {
    expect(activeDiscipline({ ...none, innerflame: 12_000 }, 3000)).toEqual({ key: 'innerflame', frac: 0.75 })
    expect(activeDiscipline({ ...none, defensive: 180_000 }, 90_000)).toEqual({ key: 'defensive', frac: 0.5 })
  })
  it('shows the one that ends last if two are set', () => {
    expect(activeDiscipline({ ...none, whirlwind: 4000, evasive: 180_000 }, 1000)?.key).toBe('evasive')
  })
})

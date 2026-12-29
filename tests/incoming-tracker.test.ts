import { describe, it, expect } from 'vitest'
import { IncomingTracker, estimateInterval, type SwingResult } from '../src/renderer/incoming-tracker'
import { parseIncoming } from '../src/main/incoming-parse'

const mk = () => { const k = new IncomingTracker(); k.playerName = 'Gabbiz'; return k }
/** Feed raw log lines 1 ms apart, starting at ts. */
const feed = (k: IncomingTracker, ts: number, ...lines: string[]) => lines.forEach((l, i) => {
  const p = parseIncoming(l)
  if (p?.kind === 'attack') k.onAttack(p.attacker, p.verb, p.result, p.damage, ts + i)
  else if (p) k.onBurst(p.attacker, p.burst, p.victim, ts + i)
  else throw new Error(`unparsed: ${l}`)
})
const hit = (k: IncomingTracker, ts: number, mob = 'Mob', dmg = 100, result: SwingResult = 'hit') => k.onAttack(mob, 'hit', result, dmg, ts)

describe('cell routing', () => {
  it('puts each swing of a round in its own cell and clears them on the next round', () => {
    const k = mk()
    feed(k, 1000, 'Mob hits YOU for 50 points of damage.', 'Mob tries to hit YOU, but YOU dodge!', 'Mob kicks YOU for 9 points of damage.')
    let v = k.view(1010, '')!
    expect(v.swings).toEqual([{ result: 'hit', damage: 50 }, { result: 'dodge', damage: 0 }])
    expect(v.special).toMatchObject({ label: 'KICK', damage: 9 })
    expect(v.aux).toBeNull()
    expect(v.roundTotal).toBe(59)
    hit(k, 3000)
    v = k.view(3000, '')!
    expect(v.swings).toHaveLength(1)
    expect(v.special).toBeNull()
  })

  it('a lone kick does not start a round', () => {
    const k = mk(); hit(k, 1000)
    k.onAttack('Mob', 'kick', 'hit', 20, 1600)
    const v = k.view(1600, '')!
    expect(v.swings).toHaveLength(1); expect(v.roundTs).toBe(1000); expect(v.special!.damage).toBe(20)
  })

  it('flurry (Shadow of Ralthos): opening swings in 1-2, the rest summed in aux', () => {
    const k = mk()
    feed(k, 1000,
      'Shadow of Ralthos hits YOU for 610 points of damage.',
      'Shadow of Ralthos tries to hit YOU, but YOU block!',
      'Shadow of Ralthos executes a FLURRY of attacks on Gabbiz!',
      'Shadow of Ralthos bashes YOU for 262 points of damage.',
      'Shadow of Ralthos tries to hit YOU, but YOU riposte!',
      'Shadow of Ralthos hits YOU for 295 points of damage.')
    const v = k.view(1010, '')!
    expect(v.swings.map(s => s.result)).toEqual(['hit', 'block'])
    expect(v.aux).toMatchObject({ label: 'FLURRY', damage: 557, hits: 2, avoided: 1 })
  })

  it('rampage on us when not the main target is all aux and gives no interval', () => {
    const k = mk()
    for (let i = 0; i < 6; i++) feed(k, 1000 + i * 2000,
      'Keeper of Earth goes on a RAMPAGE against Gabbiz!', 'Keeper of Earth tries to hit YOU, but misses!', 'Keeper of Earth hits YOU for 330 points of damage.')
    const v = k.view(11010, '')!
    expect(v.swings).toHaveLength(0)
    expect(v.aux).toMatchObject({ label: 'RAMPAGE', damage: 330, hits: 1, avoided: 1 })
    expect(v.intervalMs).toBe(0)
  })

  it('a rampage on someone else leaves our round alone', () => {
    const k = mk()
    feed(k, 1000, 'Mob hits YOU for 50 points of damage.', 'Mob goes on a RAMPAGE against Aeolus!', 'Mob hits YOU for 60 points of damage.')
    const v = k.view(1010, '')!
    expect(v.swings).toHaveLength(2); expect(v.aux).toBeNull()
  })

  it('NPC ripostes go to aux, one swing per riposte, and never start a round', () => {
    const k = mk(); const m = 'A Twisted Tormentor', r = `You try to strike ${m}, but ${m} ripostes!`
    feed(k, 1000, r, `${m} hits YOU for 705 points of damage.`, r, `${m} hits YOU for 530 points of damage.`, `${m} hits YOU for 855 points of damage.`)
    const v = k.view(1010, '')!
    expect(v.aux).toMatchObject({ label: 'RIPOSTE', damage: 1235, hits: 2 })
    expect(v.swings).toEqual([{ result: 'hit', damage: 855 }])
  })

  it('an unanswered riposte expires instead of swallowing the next round', () => {
    const k = mk(); k.onBurst('Mob', 'riposte', undefined, 1000); hit(k, 1500)
    expect(k.view(1500, '')!.swings).toHaveLength(1)
  })

  it('a 5th swing overflows into aux', () => {
    const k = mk(); for (let i = 0; i < 5; i++) hit(k, 1000 + i)
    const v = k.view(1010, '')!
    expect(v.swings).toHaveLength(4); expect(v.aux).toMatchObject({ label: 'EXTRA', damage: 100 })
  })
})

describe('attacker choice', () => {
  it('prefers the target, sticks with the current attacker otherwise, and goes quiet', () => {
    const k = mk(); hit(k, 1000, 'Add'); hit(k, 1500, 'Boss')
    expect(k.view(1500, 'boss')!.attacker).toBe('Boss')
    expect(k.view(1500, 'Untouched')!.attacker).toBe('Boss')
    hit(k, 5000, 'Add')
    expect(k.view(5000, '')!.attacker).toBe('Boss')
    expect(k.view(8000, '')!.attacker).toBe('Add')
    expect(k.view(12000, '')).toBeNull()
  })
  it('drops a dead mob', () => {
    const k = mk(); hit(k, 1000, 'Boss'); k.onMobDied('boss')
    expect(k.view(1000, 'Boss')).toBeNull()
  })
})

describe('swing interval', () => {
  const jitter = (i: number) => [0, 25, -20, 10, -30, 15][i % 6]

  it('learns a steady interval and predicts the next round', () => {
    const k = mk()
    for (let i = 0; i < 3; i++) hit(k, 1000 + i * 1800)
    expect(k.view(4600, '')!.intervalMs).toBe(0)
    for (let i = 3; i < 10; i++) hit(k, 1000 + i * 1800 + jitter(i))
    const last = 1000 + 9 * 1800 + jitter(9)
    const v = k.view(last + 500, '')!
    expect(Math.abs(v.intervalMs - 1800)).toBeLessThan(40)
    expect(Math.abs(v.upcoming[0] - (last + 1800))).toBeLessThan(40)
  })

  it('ignores an out-of-phase off hand and keeps it in the same round', () => {
    const k = mk()
    for (let i = 0; i < 8; i++) { hit(k, 1000 + i * 2000 + jitter(i)); hit(k, 1700 + i * 2000 + jitter(i + 2), 'Mob', 40) }
    const v = k.view(15800, '')!
    expect(Math.abs(v.intervalMs - 2000)).toBeLessThan(60)
    expect(v.swings.map(s => s.damage).sort()).toEqual([100, 40])
  })

  it('survives missed rounds', () => {
    const k = mk()
    for (const i of [0, 1, 2, 3, 4, 7, 8, 9]) hit(k, 1000 + i * 1500)
    expect(Math.abs(k.view(14500, '')!.intervalMs - 1500)).toBeLessThan(30)
  })

  it('relearns after a slow message, and also when the speed changes silently', () => {
    for (const announced of [true, false]) {
      const k = mk(); let t = 1000
      for (let i = 0; i < 8; i++, t += 1200) hit(k, t)
      if (announced) k.onSpeedChanged('mob')
      for (let i = 0; i < 6; i++, t += 2900) hit(k, t)
      expect(Math.abs(k.view(t - 2900, '')!.intervalMs - 2900)).toBeLessThan(50)
    }
  })

  it('handles fast and heavily slowed NPCs', () => {
    for (const T of [500, 900, 7000]) {
      expect(Math.abs(estimateInterval(Array.from({ length: 12 }, (_, i) => i * T + jitter(i))) - T)).toBeLessThan(40)
    }
  })

  it('stops predicting once the NPC has been silent for more than 3 intervals', () => {
    const k = mk(); for (let i = 0; i < 6; i++) hit(k, 1000 + i * 1000)
    expect(k.view(8500, '')!.upcoming.length).toBeGreaterThan(0)
    expect(k.view(10000, '')!.upcoming).toHaveLength(0)
  })
})

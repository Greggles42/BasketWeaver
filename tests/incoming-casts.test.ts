import { describe, it, expect } from 'vitest'
import { IncomingTracker } from '../src/renderer/incoming-tracker'
import { parseIncoming, parseTankDebuff } from '../src/main/incoming-parse'
import { TANK_DEBUFFS } from '../src/shared/npc-spells'
import { ZealReader } from '../src/main/zeal-reader'
import { LogReader } from '../src/main/log-reader'
import { Config } from '../src/shared/config'
import { EvType, type GameEvent } from '../src/shared/events'

const mk = (times: number[] | undefined = [3000]) => new IncomingTracker(() => times)
const hit = (k: IncomingTracker, ts: number, mob = 'Mob') => k.onAttack(mob, 'hit', 'hit', 100, ts)
/** Rounds every T ms, the last one at the returned time. */
const learn = (k: IncomingTracker, T = 2000, n = 8) => { for (let i = 0; i < n; i++) hit(k, 1000 + i * T); return 1000 + (n - 1) * T }
const debuff = (re: RegExp) => TANK_DEBUFFS.find(d => re.test(d.text))!

describe('parsing casts and spells', () => {
  it('casts and interrupts', () => {
    expect(parseIncoming('A Shissar Revenant begins to cast a spell.')).toEqual({ kind: 'cast', caster: 'A Shissar Revenant', state: 'begin' })
    expect(parseIncoming("Gaukr Sandstorm's casting is interrupted!")).toEqual({ kind: 'cast', caster: 'Gaukr Sandstorm', state: 'interrupted' })
  })
  it('spell damage and resists, but not falling, lava or quoted text', () => {
    expect(parseIncoming('You writhe in the grip of agony.  You have taken 529 points of damage.')).toEqual({ kind: 'spell', damage: 529 })
    expect(parseIncoming('You have been struck by a shimmering strike of fire.  You have taken 1 point of damage.')).toEqual({ kind: 'spell', damage: 1 })
    expect(parseIncoming('You resist the Dragon Roar spell!')).toEqual({ kind: 'spell', damage: 0 })
    expect(parseIncoming('You were hit by non-melee for 114 damage.')).toBeNull()
    expect(parseIncoming("Bob says, 'ouch.  You have taken 5 points of damage.'")).toBeNull()
  })
  it('debuffs landing (with or without damage) and fading', () => {
    expect(parseTankDebuff('Your legs scream in pain.')).toMatchObject({ landed: { threat: 95 } })
    expect(parseTankDebuff('Agony assaults your soul.  You have taken 900 points of damage.')).toMatchObject({ landed: { threat: 60, slow: 40 } })
    expect(parseTankDebuff('You slow down.')).toMatchObject({ landed: { slow: 70, upTo: true } })
    expect(parseTankDebuff('Your legs feel better.')).toMatchObject({ faded: [{ text: 'Your legs scream in pain.' }] })
    expect(parseTankDebuff('Your feet move faster.')).toBeNull()
  })
})

describe('casting', () => {
  it('shows a cast by the target even if it has never hit you, and ignores other casters', () => {
    const k = mk()
    k.onCast('Somecleric', true, 1000, 'Mob'); expect(k.view(1000, 'Mob')).toBeNull()
    k.onCast('Mob', true, 1000, 'mob')
    expect(k.view(2000, 'Mob')!.cast).toMatchObject({ caster: 'Mob', soonestTs: 4000, latestTs: 4000, interrupted: false })
    expect(k.view(4400, 'Mob')!.cast).toBeNull()
  })
  it("prefers the target's cast while another mob is the one hitting you", () => {
    const k = mk(); hit(k, 1000, 'Add'); k.onCast('Boss', true, 1200, 'Boss')
    const v = k.view(1500, 'Boss')!
    expect(v.attacker).toBe('Add'); expect(v.cast!.caster).toBe('Boss')
  })
  it('ignores NPCs that only have instant spells', () => {
    const k = mk([0]); hit(k, 1000); k.onCast('Mob', true, 1300, 'Mob')
    expect(k.view(1400, 'Mob')!.cast).toBeNull()
  })
  it('holds the round that comes due during the cast until the cast ends', () => {
    const k = mk(); const last = learn(k)
    k.onCast('Mob', true, last + 1000, 'Mob')                 // ends at +4000, round due at +2000
    expect(k.view(last + 1500, 'Mob')!.upcoming.slice(0, 2)).toEqual([last + 4000, last + 6000])
    hit(k, last + 4000)
    const v = k.view(last + 4100, 'Mob')!
    expect(v.cast).toBeNull(); expect(v.intervalMs).toBe(2000)
    expect(v.upcoming.find(u => u > last + 4100)).toBe(last + 6000)
  })
  it('a cast that ends before the round is due does not move it', () => {
    const k = mk([500]); const last = learn(k)
    k.onCast('Mob', true, last + 200, 'Mob')
    expect(k.view(last + 400, 'Mob')!.upcoming.find(u => u > last + 400)).toBe(last + 2000)
  })
  it('an interrupt releases the held round at once', () => {
    const k = mk(); const last = learn(k)
    k.onCast('Mob', true, last + 1000, 'Mob'); k.onCast('Mob', false, last + 2500, 'Mob')
    const v = k.view(last + 2600, 'Mob')!
    expect(v.cast!.interrupted).toBe(true); expect(v.upcoming[0]).toBe(last + 2500)
    expect(k.view(last + 4000, 'Mob')!.cast).toBeNull()
  })
  it('steps to the next longer spell when the shorter one is ruled out', () => {
    const k = mk([1500, 5000]); hit(k, 900); k.onCast('Mob', true, 1000, 'Mob')
    expect(k.view(1500, 'Mob')!.cast!.soonestTs).toBe(2500)
    expect(k.view(3000, 'Mob')!.cast!.soonestTs).toBe(6000)
  })
  it('unknown NPC: the round waits at the hit line, and a swing ends the cast', () => {
    const k = new IncomingTracker(() => undefined); const last = learn(k)
    k.onCast('Mob', true, last + 1000, 'Mob')
    expect(k.view(last + 3000, 'Mob')!.upcoming[0]).toBe(last + 3000)
    hit(k, last + 3500); expect(k.view(last + 3500, 'Mob')!.cast).toBeNull()
  })
  it('swings sent with the cast line do not end the cast', () => {
    const k = mk(); k.onCast('Mob', true, 1000, 'Mob'); hit(k, 1002)
    expect(k.view(1500, 'Mob')!.cast).not.toBeNull()
  })
  it('keeps learning the right interval from an NPC that casts often', () => {
    const k = mk(); let t = 1000
    for (let c = 0; c < 6; c++) { hit(k, t); hit(k, t + 1800); hit(k, t + 3600); k.onCast('Mob', true, t + 4300, 'Mob'); t += 7300 }
    expect(k.view(t - 3000, 'Mob')!.intervalMs).toBe(1800)
  })
})

describe('spell damage in the special cell', () => {
  it('shows a nuke and ends the cast', () => {
    const k = mk(); hit(k, 1000); k.onCast('Mob', true, 1200, 'Mob'); k.onSpell(800, 4200, 'Mob')
    const v = k.view(4250, 'Mob')!
    expect(v.special).toMatchObject({ label: 'SPELL', damage: 800, hits: 1 }); expect(v.cast).toBeNull()
  })
  it("a spell landing too early for this cast is someone else's", () => {
    const k = mk(); hit(k, 1000); k.onCast('Mob', true, 1200, 'Mob'); k.onSpell(50, 1900, 'Mob')
    expect(k.view(1950, 'Mob')!.cast).not.toBeNull()
  })
  it('shows a resist, and adds up with a bash', () => {
    const k = mk(); hit(k, 1000); k.onSpell(0, 1100, 'Mob')
    expect(k.view(1100, 'Mob')!.special).toMatchObject({ last: 'resist', hits: 0 })
    const m = mk(); m.onAttack('Mob', 'bash', 'hit', 40, 1000); m.onSpell(300, 1500, 'Mob')
    expect(m.view(1500, 'Mob')!.special).toMatchObject({ label: 'MIXED', damage: 340 })
  })
})

describe('debuffs', () => {
  it('last until they fade or run out, and survive a panel reset', () => {
    const k = mk(); const a = debuff(/^Your legs scream/), b = debuff(/^You are caught in a raging/)
    k.onDebuff(a, 0, ''); k.onDebuff(b, 0, ''); k.reset()
    expect(k.activeDebuffs(1000)).toEqual([a, b])
    expect(k.activeDebuffs(b.sec * 1000)).toEqual([a])
    k.onDebuffFaded([a]); expect(k.activeDebuffs(40_000)).toEqual([])
  })
})

describe('ambiguous slow message', () => {
  const slow = debuff(/^You slow down/)
  it("ignores Selo's wearing off, but counts it right after an NPC's cast", () => {
    const k = mk(); hit(k, 1000); k.onDebuff(slow, 1500, 'Mob')
    expect(k.activeDebuffs(1500)).toEqual([])
    k.onCast('Mob', true, 2000, 'Mob'); k.onDebuff(slow, 5000, 'Mob')
    expect(k.activeDebuffs(5000)).toEqual([slow]); expect(k.view(5000, 'Mob')!.cast).toBeNull()
  })
})

describe('LogReader', () => {
  const lines = ['Mob begins to cast a spell.', 'Agony assaults your soul.  You have taken 900 points of damage.', 'The agony fades away.']
  const run = (on: boolean, opts: object[]) => {
    const evs: GameEvent[] = []
    for (const o of opts) {
      const r = new LogReader('unused', { ...Config, TANKING_MODE: on }, e => evs.push(e), o)
      for (const l of lines) (r as any).processLine(`[Mon Dec 28 21:23:00 2026] ${l}`)
      r.stop()
    }
    return evs.map(e => e.type).filter(t => t === EvType.INCOMING_CAST || t === EvType.INCOMING_SPELL || t === EvType.TANK_DEBUFF)
  }
  it('emits each line once in the hybrid pair and nothing when off', () => {
    const want = [EvType.INCOMING_CAST, EvType.INCOMING_SPELL, EvType.TANK_DEBUFF, EvType.TANK_DEBUFF]
    expect(run(true, [{}])).toEqual(want)
    expect(run(true, [{ missOnly: true, noBandolier: true }, { damageOnly: true, noGlobal: true }])).toEqual(want)
    expect(run(false, [{}])).toEqual([])
  })
})

describe('Zeal buff list', () => {
  const legs = debuff(/^Your legs scream/)
  it('shows debuffs the log never mentions, with the time left', () => {
    const k = mk(); k.onBuffList([{ name: 'Rage of Ssraeshza', ticks: 10 }], 1000)
    expect(k.activeDebuffs(1000)).toMatchObject([{ threat: 95, slow: 90, until: 61_000 }])
    k.onBuffList([], 2000); expect(k.activeDebuffs(2000)).toEqual([])
  })
  it('shows a debuff once when both sources have it, and drops it when cured silently', () => {
    const k = mk(); k.onBuffList([], 0); k.onDebuff(legs, 1000, '')
    expect(k.activeDebuffs(1100)).toHaveLength(1)                        // list trails the log a little
    k.onBuffList([{ name: legs.spells[0], ticks: 18 }], 1200); expect(k.activeDebuffs(5000)).toHaveLength(1)
    k.onBuffList([], 6000); expect(k.activeDebuffs(6000)).toEqual([])
  })
  it('tells same-named spells apart by the landing message', () => {
    const k = mk(); k.onBuffList([{ name: 'Barb of Tallon', ticks: 5 }], 0)
    expect(k.activeDebuffs(0)[0]).toMatchObject({ upTo: true, threat: 60, slow: 40 })
    k.onDebuff(debuff(/^The blood freezes/), 0, '')
    expect(k.activeDebuffs(0)).toHaveLength(1)
    expect(k.activeDebuffs(0)[0]).toMatchObject({ slow: 40, threat: undefined })
  })
  it('goes back to the log when the pipe is gone', () => {
    const k = mk(); k.onBuffList([{ name: 'Rage of Ssraeshza', ticks: 10 }], 0); k.onDebuff(legs, 0, ''); k.onBuffList(null, 100)
    expect(k.activeDebuffs(5000)).toEqual([legs])
  })
  it('a spell event ends the cast, but not a proc right after it began', () => {
    const k = mk(); hit(k, 1000); k.onCast('Mob', true, 1200, 'Mob')
    k.onSpellLanded('Mob', 1700); expect(k.view(1700, 'Mob')!.cast).not.toBeNull()
    k.onSpellLanded('Mob', 4200); expect(k.view(4200, 'Mob')!.cast).toBeNull()
  })
})

describe('ZealReader Tanking Mode', () => {
  const setup = (on = true) => {
    const evs: GameEvent[] = []
    const r = new ZealReader({ ...Config, TANKING_MODE: on }, e => evs.push(e), undefined, undefined, { full: true }) as any
    r.characterName = 'Gabbiz'
    const send = (type: number, data: unknown, character = 'Gabbiz') =>
      r.parsePipeMessage(JSON.stringify({ type, data_len: 1, character, data: JSON.stringify(data) }))
    return { evs, r, send }
  }
  const label = (type: number, value: string, ticks?: number) => ({ type, value, meta: ticks === undefined ? null : { ticks } })

  it('sends harmful buffs only, only on change, and only for the tracked character', () => {
    const { evs, send, r } = setup()
    const labels = [label(1, 'Gabbiz'), label(45, 'Aegolism', 900), label(46, 'Achilles Bite', 18), label(47, ''), label(135, 'Selo`s Consonant Chain')]
    send(1, labels); send(1, labels); send(1, [label(45, 'Achilles Bite', 5)], 'Otherbox')
    expect(evs.map(e => e.data)).toEqual([{ buffs: [{ name: 'Achilles Bite', ticks: 18 }, { name: 'Selo`s Consonant Chain', ticks: 0 }] }])
    r.clearTankState(); expect(evs[1].data).toEqual({ buffs: null })
  })
  it('sends the NPC target, and none for players, corpses or no target', () => {
    const { evs, send } = setup()
    send(3, { target_id: 5, target_name: 'a gnoll pup', target_type: 1 }); send(3, { target_id: 6, target_name: 'Lalune', target_type: 0 }); send(3, { zone: 1 })
    expect(evs.map(e => e.data)).toEqual([{ name: 'a gnoll pup' }, { name: '' }])
  })
  it('sends finished casts, and nothing at all when the mode is off', () => {
    const a = setup(); a.send(9, { spell_id: 1, source_id: 2, source_name: 'a gnoll pup', target_id: 3, success: false })
    expect(a.evs.map(e => [e.type, e.data])).toEqual([[EvType.TANK_SPELL_LANDED, { caster: 'a gnoll pup' }]])
    const b = setup(false); b.send(1, [label(46, 'Achilles Bite', 18)]); b.send(3, { target_name: 'x', target_type: 1 }); b.send(9, { source_name: 'x' })
    expect(b.evs).toEqual([])
  })
})

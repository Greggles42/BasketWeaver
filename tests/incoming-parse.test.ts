import { describe, it, expect } from 'vitest'
import { parseIncoming } from '../src/main/incoming-parse'
import { LogReader } from '../src/main/log-reader'
import { Config } from '../src/shared/config'
import { EvType, type GameEvent } from '../src/shared/events'

const atk = (attacker: string, verb: string, result: string, damage = 0) => ({ kind: 'attack', attacker, verb, result, damage })

describe('parseIncoming', () => {
  it.each([
    ['Shadow of Ralthos hits YOU for 610 points of damage.', atk('Shadow of Ralthos', 'hit', 'hit', 610)],
    ['A rat bites YOU for 1 point of damage.', atk('A rat', 'bite', 'hit', 1)],
    ['An undead guardian bashes YOU for 193 points of damage.', atk('An undead guardian', 'bash', 'hit', 193)],
    ['Praesertum Bikun punches YOU for 238 points of damage.', atk('Praesertum Bikun', 'punch', 'hit', 238)],
    ['X slices YOU for 5 points of damage.', atk('X', 'slice', 'hit', 5)],
    ['A temple guard tries to hit YOU, but misses!', atk('A temple guard', 'hit', 'miss')],
    ['A temple guard tries to hit YOU, but YOU dodge!', atk('A temple guard', 'hit', 'dodge')],
    ['A temple guard tries to hit YOU, but YOU parry!', atk('A temple guard', 'hit', 'parry')],
    ['A temple guard tries to hit YOU, but YOU block!', atk('A temple guard', 'hit', 'block')],
    ['A temple guard tries to bash YOU, but YOU riposte!', atk('A temple guard', 'bash', 'riposte')],
    ['A temple guard tries to hit YOU, but YOUR magical skin absorbs the blow!', atk('A temple guard', 'hit', 'absorb')],
    ['A temple guard tries to hit YOU, but  are INVULNERABLE!', atk('A temple guard', 'hit', 'invulnerable')],
    ['an ancient sentry executes a FLURRY of attacks on Gabbiz!', { kind: 'burst', attacker: 'an ancient sentry', burst: 'flurry', victim: 'Gabbiz' }],
    ['Emperor Ssraeshza  goes on a RAMPAGE against Aeolus!', { kind: 'burst', attacker: 'Emperor Ssraeshza', burst: 'rampage', victim: 'Aeolus' }],
    ['Quarm goes on a RAMPAGE!', { kind: 'burst', attacker: 'Quarm', burst: 'rampage', victim: undefined }],
    ['You try to crush A Twisted Tormentor, but A Twisted Tormentor ripostes!', { kind: 'burst', attacker: 'A Twisted Tormentor', burst: 'riposte' }],
  ])('%s', (line, expected) => { expect(parseIncoming(line)).toEqual(expected) })

  it.each([
    'A Twisted Tormentor hits Peeple for 855 points of damage.',
    'Peeple tries to crush A Twisted Tormentor, but A Twisted Tormentor ripostes!',
    'You crush A Twisted Tormentor for 200 points of damage.',
    'YOU were injured by falling.',
    "Bob tells the raid, 'RAMPAGE on me'",
  ])('ignores: %s', line => { expect(parseIncoming(line)).toBeNull() })
})

describe('LogReader Tanking Mode', () => {
  const run = (on: boolean, optsList: object[], lines: string[]) => {
    const events: GameEvent[] = []
    const cfg = { ...Config, TANKING_MODE: on }
    for (const o of optsList) {
      const r = new LogReader('unused', cfg, ev => events.push(ev), o)
      for (const l of lines) (r as any).processLine(`[Mon Dec 28 21:23:00 2026] ${l}`)
      r.stop()
    }
    return events
  }
  const lines = [
    'Shadow of Ralthos hits YOU for 610 points of damage.',
    'Shadow of Ralthos executes a FLURRY of attacks on Gabbiz!',
    'Shadow of Ralthos tries to hit YOU, but YOU riposte!',
  ]
  const incoming = (evs: GameEvent[]) => evs.filter(e => e.type === EvType.INCOMING_ATTACK || e.type === EvType.INCOMING_BURST)

  it('emits nothing when off', () => { expect(incoming(run(false, [{}], lines))).toHaveLength(0) })
  it('emits one event per line in log mode, the hybrid pair and the Zeal Full sidecar', () => {
    expect(incoming(run(true, [{}], lines))).toHaveLength(3)
    expect(incoming(run(true, [{ missOnly: true, noBandolier: true }, { damageOnly: true, noGlobal: true }], lines))).toHaveLength(3)
    expect(incoming(run(true, [{ noDamage: true }], lines))).toHaveLength(3)
  })
  it('still banks the riposte counter-attack credit', () => {
    const evs = run(true, [{ damageOnly: true }], [lines[2], 'You crush Shadow of Ralthos for 200 points of damage.'])
    expect(evs.find(e => e.type === EvType.LOG_DAMAGE)?.data).toMatchObject({ damage: 200, source: 'misc' })
  })
})

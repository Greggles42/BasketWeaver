import { describe, it, expect, vi } from 'vitest'
import { TankMonitor, ESTABLISH_MS, CANDIDATE_GAP_MS, TANK_IDLE_MS } from '../src/main/tank-monitor'
import { LogReader } from '../src/main/log-reader'
import { Config } from '../src/shared/config'
import { EvType, type GameEvent } from '../src/shared/events'

describe('TankMonitor', () => {
  it('establishes a tank only after the chain runs >= 10s', () => {
    const m = new TankMonitor()
    m.onChainCast('Crunchzilla', 0)
    m.onChainCast('Crunchzilla', ESTABLISH_MS - 1)
    expect(m.currentTank).toBeNull()
    m.onChainCast('Crunchzilla', ESTABLISH_MS)
    expect(m.currentTank).toBe('Crunchzilla')
  })

  it('restarts the candidate after a long gap', () => {
    const m = new TankMonitor()
    m.onChainCast('A', 0)
    m.onChainCast('A', CANDIDATE_GAP_MS + 1)
    m.onChainCast('A', CANDIDATE_GAP_MS + 1 + ESTABLISH_MS - 1)
    expect(m.currentTank).toBeNull()
  })

  it('keeps the tank through sporadic casts', () => {
    const m = new TankMonitor()
    m.onChainCast('A', 0); m.onChainCast('A', 10_000)
    m.onChainCast('A', 100_000)
    expect(m.currentTank).toBe('A')
  })

  const established = () => { const m = new TankMonitor(); m.onChainCast('A', 0); m.onChainCast('A', 10_000); return m }

  it('swaps after 3 consecutive casts on a new name, not 2', () => {
    const m = established()
    m.onChainCast('B', 11_000); m.onChainCast('B', 12_000)
    expect(m.currentTank).toBe('A')
    m.onChainCast('B', 13_000)
    expect(m.currentTank).toBe('B')
  })

  it('a cast on the tank interrupts a pending swap', () => {
    const m = established()
    m.onChainCast('B', 11_000); m.onChainCast('B', 12_000)
    m.onChainCast('A', 13_000)
    m.onChainCast('B', 14_000)
    expect(m.currentTank).toBe('A')
  })

  it('reports tank death case-insensitively and clears the tank', () => {
    const m = established()
    expect(m.onSlain('a', 20_000)).toBe('A')
    expect(m.currentTank).toBeNull()
    expect(m.onSlain('a', 21_000)).toBeNull()
  })

  it('ignores deaths of non-tanks', () => {
    const m = established()
    expect(m.onSlain('Someone', 20_000)).toBeNull()
    expect(m.currentTank).toBe('A')
  })

  it('forgets the tank after the idle window', () => {
    const m = established()
    expect(m.onSlain('A', 10_000 + TANK_IDLE_MS + 1)).toBeNull()
  })
})

describe('LogReader tank death', () => {
  const run = (opts: { noGlobal?: boolean } = {}, enabled = true) => {
    vi.useFakeTimers()
    const events: GameEvent[] = []
    const cfg = { ...Config, TANK_DEATH_MONITOR: enabled }
    const r = new LogReader('nonexistent.txt', cfg, ev => events.push(ev), opts) as any
    return { events, L: (t: string) => r.processLine(`[Sat Oct 17 22:56:01 2026] ${t}`) }
  }
  it('emits TANK_DIED when the chain-healed tank is slain', () => {
    const spy = vi.spyOn(performance, 'now')
    spy.mockReturnValue(0)
    const { events, L } = run()
    spy.mockReturnValue(0);      L("Jill tells the raid,  'D&D 111 CH - Crunchzilla - 100%'")
    spy.mockReturnValue(11_000); L("Cword tells the raid,  'D&D 222 CH  - Crunchzilla - 100%'")
    spy.mockReturnValue(30_000); L('Crunchzilla has been slain by a hill giant!')
    spy.mockRestore()
    const ev = events.find(e => e.type === EvType.TANK_DIED)
    expect(ev?.data).toEqual({ tankName: 'Crunchzilla', killer: 'a hill giant' })
  })

  it('does not emit when disabled or noGlobal', () => {
    for (const [opts, enabled] of [[{}, false], [{ noGlobal: true }, true]] as const) {
      const spy = vi.spyOn(performance, 'now')
      const { events, L } = run(opts, enabled)
      spy.mockReturnValue(0);      L("Jill tells the raid,  'D&D 111 CH - Crunchzilla - 100%'")
      spy.mockReturnValue(11_000); L("Cword tells the raid,  'D&D 222 CH  - Crunchzilla - 100%'")
      spy.mockReturnValue(30_000); L('Crunchzilla has been slain by a hill giant!')
      spy.mockRestore()
      expect(events.some(e => e.type === EvType.TANK_DIED)).toBe(false)
    }
  })
})

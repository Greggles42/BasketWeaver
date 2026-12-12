import { describe, it, expect, vi } from 'vitest'
import { LogReader } from '../src/main/log-reader'
import { Config } from '../src/shared/config'
import { EvType, type GameEvent } from '../src/shared/events'

// Zeal Full tails the chat log with { noDamage: true } for Master Wu / debuffs only.
describe('Zeal Full log sidecar', () => {
  it('emits WU_PROC from a kick + strike round and never LOG_DAMAGE', async () => {
    vi.useFakeTimers()
    const events: GameEvent[] = []
    const r = new LogReader('nonexistent.txt', Config, ev => events.push(ev), { noDamage: true }) as any
    const L = (t: string) => r.processLine(`[Sat Dec 12 13:09:40 2026] ${t}`)
    L('You kick Sentry of Justice for 139 points of damage.')
    L('You strike Sentry of Justice for 60 points of damage.')
    L('You try to strike Sentry of Justice, but miss!')
    L('You crush Sentry of Justice for 300 points of damage.')
    vi.advanceTimersByTime(2000)
    console.log(events.map(e => e.type))
    expect(events.some(e => e.type === EvType.LOG_DAMAGE)).toBe(false)
    expect(events.some(e => e.type === EvType.WU_PROC)).toBe(true)
  })
})

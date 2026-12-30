import { describe, expect, it } from 'vitest'
import { BackstabTimer } from '../src/renderer/backstab-timer'

describe('BackstabTimer swap-back prompt', () => {
  it('waits for a backstab on the backstab set', () => {
    const t = new BackstabTimer()
    t.onBackstabAttack(performance.now())
    expect(t.shouldPromptSwapOut).toBe(false) // on the DPS set

    t.onBandolierChanged(true) // equipped early, cooldown still running
    expect(t.shouldPromptSwapOut).toBe(false)

    t.onBackstabAttack(performance.now())
    expect(t.shouldPromptSwapOut).toBe(true)

    t.onBandolierChanged(false)
    expect(t.shouldPromptSwapOut).toBe(false)
  })
})

/**
 * Characterization test: replay the swing events from two recorded Weave Traces through the RhythmEngine
 * on a synthetic clock and snapshot the resulting round/weave/interval bookkeeping. Refactors of the
 * engine (or of what feeds it) must not change these numbers unless the change is intended.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { RhythmEngine } from '../src/renderer/rhythm-engine'
import { Config } from '../src/shared/config'

interface Rec { ms: number; k: 'event' | 'key'; type?: string; data?: Record<string, unknown> }

function replay(name: string): Record<string, unknown> {
  const recs: Rec[] = JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'))
  // Fresh copy of the config so tests don't leak into each other.
  const cfg = JSON.parse(JSON.stringify(Config)) as typeof Config
  cfg.BASE_WEAPON_DELAY = 30
  cfg.OFFHAND_WEAPON_DELAY = 25
  const eng = new RhythmEngine(cfg)
  const T0 = 100_000
  let bandolier = false
  let now = T0
  const advance = (to: number): void => { for (; now < to; now += 10) eng.update(now) }
  let combats = 0
  for (const r of recs) {
    const t = T0 + r.ms
    advance(t)
    now = Math.max(now, t)
    if (r.k === 'key') continue
    const d = r.data ?? {}
    switch (r.type) {
      case 'COMBAT_START': if (!eng.inCombat) { eng.onCombatStart(t); combats++ } break
      case 'MAINHAND_CRUSH':
        if (!eng.inCombat) { eng.onCombatStart(t); combats++ }
        eng.onMainhandCrush(t, (d.damage as number) ?? 0, (d.hit as boolean) ?? false, bandolier)
        break
      case 'FIST_ATTACK':
        if (!eng.inCombat) { eng.onCombatStart(t); combats++ }
        eng.onFistAttack(t, (d.damage as number) ?? 0, (d.hit as boolean) ?? false, t)
        break
      case 'BANDOLIER_CHANGED': bandolier = (d.isWeaveSet as boolean) ?? false; break
      case 'MISC_DAMAGE': eng.onMiscDamage((d.damage as number) ?? 0); break
      case 'MOB_DIED': if (eng.inCombat) eng.onCombatEnd(t); break
    }
  }
  return {
    events: recs.filter(r => r.k === 'event').length,
    combats,
    roundCount: eng.roundCount,
    roundsWithWeave: eng.roundsWithWeave,
    intervalMs: Math.round(cfg.PUNCH_INTERVAL * 1000),
  }
}

describe('RhythmEngine replay of recorded Weave Traces', () => {
  it('trace A', () => { expect(replay('trace-a')).toMatchSnapshot() })
  it('trace B', () => { expect(replay('trace-b')).toMatchSnapshot() })
})

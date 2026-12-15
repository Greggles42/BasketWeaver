/**
 * Audio synthesis using the Web Audio API.
 * Replaces numpy/pygame audio from audio_manager.py.
 *
 * All sounds are procedurally generated — no external files required.
 * schedule_tick() uses AudioContext.currentTime for precision scheduling,
 * equivalent to the Python spin-wait approach.
 */

import type { ConfigType } from '../shared/config'
import type { GameEvent } from '../shared/events'
import { trace } from './weave-trace'

export class AudioManager {
  private ctx: AudioContext | null = null
  enabled = true
  buffSoundEnabled = true
  masterVolume = 1.0
  procVolume   = 1.0
  epicVolume   = 1.0
  wuVolume     = 1.0
  private tempMuted = false
  private cfg: ConfigType
  private fileBuffers: Map<string, AudioBuffer> = new Map()
  private fileGains:   Map<string, number>      = new Map()
  private lastPlayTime: Map<string, number>     = new Map()
  private static readonly DEBOUNCED_SOUNDS = new Set(['crush', 'punch', 'whiff'])
  private lastAudioFailureReportTs = 0

  constructor(cfg: ConfigType) {
    this.cfg = cfg
  }

  /** Forwards an audio failure into the main-process debug ring buffer, throttled
   *  to one report per 5s so a repeating failure (e.g. a dead AudioContext) doesn't
   *  flood the buffer. */
  private reportAudioFailure(message: string, err: unknown): void {
    const now = performance.now()
    if (now - this.lastAudioFailureReportTs < 5000) return
    this.lastAudioFailureReportTs = now
    window.debugAPI.logEvent({
      kind: 'anomaly', level: 'warn', category: 'audio',
      message: `${message}: ${String(err)}`,
    })
  }

  private getCtx(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: this.cfg.SAMPLE_RATE })
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume()
    }
    return this.ctx
  }

  // ── Sound synthesis helpers ───────────────────────────────────

  /** Create an AudioBuffer from a Float32Array of samples [-1, 1]. */
  private makeBuffer(samples: Float32Array): AudioBuffer {
    const ctx = this.getCtx()
    const buf = ctx.createBuffer(1, samples.length, this.cfg.SAMPLE_RATE)
    buf.getChannelData(0).set(samples)
    return buf
  }

  /** Apply a simple attack/release envelope in place. */
  private applyEnvelope(arr: Float32Array, attackSec = 0.005, releaseSec = 0.15): void {
    const sr  = this.cfg.SAMPLE_RATE
    const atk = Math.min(Math.floor(attackSec * sr), arr.length)
    const rel = Math.min(Math.floor(releaseSec * sr), arr.length)
    for (let i = 0; i < atk; i++) arr[i] *= i / atk
    for (let i = 0; i < rel; i++) arr[arr.length - 1 - i] *= i / rel
  }

  private sine(freq: number, durSec: number, vol: number): Float32Array {
    const sr  = this.cfg.SAMPLE_RATE
    const n   = Math.floor(durSec * sr)
    const out = new Float32Array(n)
    const twoPiF = 2 * Math.PI * freq / sr
    for (let i = 0; i < n; i++) out[i] = Math.sin(twoPiF * i) * vol
    return out
  }

  private add(...arrays: Float32Array[]): Float32Array {
    const n   = arrays[0].length
    const out = new Float32Array(n)
    for (const arr of arrays) {
      for (let i = 0; i < Math.min(n, arr.length); i++) out[i] += arr[i]
    }
    return out
  }

  // ── Sound constructors ────────────────────────────────────────

  private makeDwOk(): AudioBuffer {
    // Two-note ascending chirp (E5 → G5): distinct from 'good' (single A4) and from the punch's
    // low thud. Deliberately quiet (~40% of the old level, well under the punch) — it only
    // confirms "weave registered, but the game's dual-wield check didn't roll".
    const sr  = this.cfg.SAMPLE_RATE
    const vol = this.cfg.FX_VOLUME * 0.4
    const noteLen = Math.floor(0.07 * sr)
    const gap     = Math.floor(0.04 * sr)  // offset between notes
    const total   = noteLen + gap
    const out = new Float32Array(total)
    const e5 = 2 * Math.PI * 659.25 / sr
    const g5 = 2 * Math.PI * 783.99 / sr
    for (let i = 0; i < noteLen; i++) {
      const env = Math.exp(-i / sr * 30)
      out[i]       += Math.sin(e5 * i) * vol * 0.7 * env
      out[i + gap] += Math.sin(g5 * i) * vol * 0.7 * env
    }
    this.applyEnvelope(out, 0.008, 0.05)   // slower attack = soft "tink", not a click
    return this.makeBuffer(out)
  }

  private makeCombatStart(): AudioBuffer {
    const sr  = this.cfg.SAMPLE_RATE
    const dur = 0.28
    const vol = this.cfg.FX_VOLUME
    const n   = Math.floor(dur * sr)
    const out = new Float32Array(n)
    let phase = 0
    for (let i = 0; i < n; i++) {
      const freq = 300 + (660 * i / n)       // linear sweep 300→960
      phase += 2 * Math.PI * freq / sr
      out[i] = Math.sin(phase) * vol
    }
    this.applyEnvelope(out, 0.005, 0.10)
    return this.makeBuffer(out)
  }

  private makeCrush(): AudioBuffer {
    const sr   = this.cfg.SAMPLE_RATE
    const dur  = 0.09
    const vol  = this.cfg.FX_VOLUME
    const n    = Math.floor(dur * sr)
    const crack = new Float32Array(n)
    const wood  = new Float32Array(n)
    const thump = new Float32Array(n)
    const noise = new Float32Array(n)
    const twoPi = 2 * Math.PI
    let seed = 3
    for (let i = 0; i < n; i++) {
      const t = i / sr
      crack[i] = Math.sin(twoPi * 2600 * t) * Math.exp(-t * 140) * vol * 0.65
      wood[i]  = Math.sin(twoPi * 800  * t) * Math.exp(-t * 60)  * vol * 0.45
      thump[i] = Math.sin(twoPi * 150  * t) * Math.exp(-t * 40)  * vol * 0.35
      seed = (1664525 * seed + 1013904223) & 0x7fffffff
      noise[i] = ((seed / 0x3fffffff) - 1.0) * Math.exp(-t * 250) * vol * 0.25
    }
    const out = this.add(crack, wood, thump, noise)
    this.applyEnvelope(out, 0.0005, 0.04)
    return this.makeBuffer(out)
  }

  private makePunch(): AudioBuffer {
    const sr   = this.cfg.SAMPLE_RATE
    const dur  = 0.12
    const vol  = this.cfg.FX_VOLUME
    const n    = Math.floor(dur * sr)
    const thud  = new Float32Array(n)
    const slap  = new Float32Array(n)
    const noise = new Float32Array(n)
    const filt  = new Float32Array(n)
    const twoPi = 2 * Math.PI
    let seed = 17
    for (let i = 0; i < n; i++) {
      const t = i / sr
      thud[i] = Math.sin(twoPi * 100 * t) * Math.exp(-t * 30) * vol * 0.65
      slap[i] = Math.sin(twoPi * 350 * t) * Math.exp(-t * 90) * vol * 0.40
      seed = (1664525 * seed + 1013904223) & 0x7fffffff
      noise[i] = ((seed / 0x3fffffff) - 1.0) * Math.exp(-t * 150) * vol * 0.30
    }
    filt[0] = noise[0]
    for (let i = 1; i < n; i++) filt[i] = 0.12 * noise[i] + 0.88 * filt[i - 1]
    const out = this.add(thud, slap, filt)
    this.applyEnvelope(out, 0.0005, 0.06)
    return this.makeBuffer(out)
  }

  private makeWhiff(): AudioBuffer {
    const sr  = this.cfg.SAMPLE_RATE
    const dur = 0.13
    const vol = this.cfg.FX_VOLUME * 0.125
    const n   = Math.floor(dur * sr)
    const noise = new Float32Array(n)
    let seed = 77
    for (let i = 0; i < n; i++) {
      seed = (1664525 * seed + 1013904223) & 0x7fffffff
      noise[i] = ((seed / 0x3fffffff) - 1.0) * vol
    }
    // Two-stage low-pass with a sweeping cutoff to get a whoosh character
    const lp1 = new Float32Array(n)
    const lp2 = new Float32Array(n)
    lp1[0] = noise[0]; lp2[0] = noise[0]
    for (let i = 1; i < n; i++) {
      const t      = i / n
      const alpha1 = 0.18 + 0.18 * (1 - t)   // wider at start, narrows at end
      lp1[i] = alpha1 * noise[i] + (1 - alpha1) * lp1[i - 1]
      lp2[i] = 0.04  * noise[i] + 0.96        * lp2[i - 1]
    }
    // Bandpass approximation: difference of two low-passes
    const out = new Float32Array(n)
    for (let i = 0; i < n; i++) out[i] = lp1[i] - lp2[i] * 0.6
    // Soft descending tone underneath for pitch sense
    let phase = 0
    for (let i = 0; i < n; i++) {
      const t    = i / n
      const freq = 280 - 180 * t          // sweeps 280 → 100 Hz
      phase += 2 * Math.PI * freq / sr
      out[i] += Math.sin(phase) * vol * 0.18 * (1 - t)
    }
    this.applyEnvelope(out, 0.002, 0.06)
    return this.makeBuffer(out)
  }

  private makeError(): AudioBuffer {
    const vol = this.cfg.FX_VOLUME * 0.50
    // Two dissonant tones played simultaneously — harsh "wrong" sound
    const low  = this.sine(220.0, 0.18, vol * 0.7)
    const high = this.sine(311.1, 0.18, vol * 0.6)  // Eb — dissonant tritone above A
    const out  = this.add(low, high)
    // Extra roughness: slight amplitude modulation via a low-freq component
    const mod = this.sine(7.0, 0.18, 1.0)
    for (let i = 0; i < out.length; i++) out[i] *= 0.75 + 0.25 * mod[i]
    this.applyEnvelope(out, 0.003, 0.08)
    return this.makeBuffer(out)
  }

  private makeOutOfRange(): AudioBuffer {
    const vol = this.cfg.FX_VOLUME * 0.35
    const notes: Array<[number, number]> = [[880.0, 0.07], [440.0, 0.10]]
    const chunks: Float32Array[] = []
    for (const [freq, dur] of notes) {
      const chunk = this.sine(freq, dur, vol)
      this.applyEnvelope(chunk, 0.003, 0.04)
      chunks.push(chunk)
    }
    const totalLen = chunks.reduce((s, c) => s + c.length, 0)
    const out = new Float32Array(totalLen)
    let offset = 0
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
    return this.makeBuffer(out)
  }

  /** A single brass-like note built from a few decaying harmonics (rather
   *  than a bare sine), used by makeFanfare() for a horn-line timbre. */
  private brassNote(freq: number, durSec: number, vol: number): Float32Array {
    const sr = this.cfg.SAMPLE_RATE
    const n  = Math.floor(durSec * sr)
    const out = new Float32Array(n)
    const twoPi = 2 * Math.PI
    for (let i = 0; i < n; i++) {
      const t = i / sr
      out[i] = (
        Math.sin(twoPi * freq       * t) * 1.00 +
        Math.sin(twoPi * freq * 2   * t) * 0.45 +
        Math.sin(twoPi * freq * 3   * t) * 0.25 +
        Math.sin(twoPi * freq * 4   * t) * 0.12
      ) * vol * 0.32
    }
    return out
  }

  /** Short triumphant horn line for a top-3 community leaderboard placement:
   *  a rising major arpeggio (C5–E5–G5) into a held, brighter C6. */
  private makeFanfare(): AudioBuffer {
    const vol = this.cfg.FX_VOLUME
    const notes: Array<[number, number]> = [
      [523.25, 0.11],   // C5
      [659.25, 0.11],   // E5
      [783.99, 0.11],   // G5
      [1046.50, 0.38],  // C6 — held final note
    ]
    const chunks = notes.map(([freq, dur]) => {
      const chunk = this.brassNote(freq, dur, vol)
      this.applyEnvelope(chunk, 0.004, dur > 0.2 ? 0.20 : 0.015)
      return chunk
    })
    const totalLen = chunks.reduce((s, c) => s + c.length, 0)
    const out = new Float32Array(totalLen)
    let offset = 0
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
    return this.makeBuffer(out)
  }

  /** Urgent two-tone alarm for a target enraging — alternates a high/low pair
   *  twice so it reads distinctly as a warning rather than a proc/buff chime. */
  private makeEnrage(): AudioBuffer {
    const vol = this.cfg.FX_VOLUME
    const notes: Array<[number, number]> = [
      [880.0, 0.12], [587.33, 0.12], [880.0, 0.12], [587.33, 0.16],
    ]
    const chunks = notes.map(([freq, dur]) => {
      const chunk = this.sine(freq, dur, vol * 0.8)
      this.applyEnvelope(chunk, 0.004, 0.03)
      return chunk
    })
    const totalLen = chunks.reduce((s, c) => s + c.length, 0)
    const out = new Float32Array(totalLen)
    let offset = 0
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
    return this.makeBuffer(out)
  }

  /** Urgent two-tone alarm (3 cycles) for Tank Death Monitoring. */
  private makeTankDown(): AudioBuffer {
    const vol = this.cfg.FX_VOLUME
    const notes: Array<[number, number]> = []
    for (let i = 0; i < 3; i++) notes.push([1046.5, 0.14], [698.46, 0.14])
    const chunks = notes.map(([freq, dur]) => {
      const chunk = this.sine(freq, dur, vol * 0.9)
      this.applyEnvelope(chunk, 0.004, 0.03)
      return chunk
    })
    const totalLen = chunks.reduce((s, c) => s + c.length, 0)
    const out = new Float32Array(totalLen)
    let offset = 0
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
    return this.makeBuffer(out)
  }

  private makeCombatEnd(): AudioBuffer {
    const vol = this.cfg.FX_VOLUME
    const notes: Array<[number, number]> = [[392.0, 0.12], [329.63, 0.12], [261.63, 0.22]]
    const chunks: Float32Array[] = []
    for (const [freq, dur] of notes) {
      const chunk = this.sine(freq, dur, vol)
      this.applyEnvelope(chunk, 0.003, 0.06)
      chunks.push(chunk)
    }
    const totalLen = chunks.reduce((s, c) => s + c.length, 0)
    const out = new Float32Array(totalLen)
    let offset = 0
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
    return this.makeBuffer(out)
  }

  // ── Cached buffers ────────────────────────────────────────────

  private buffers: Map<string, AudioBuffer> = new Map()

  private getBuffer(name: string): AudioBuffer {
    if (!this.buffers.has(name)) {
      switch (name) {
        case 'combat_start': this.buffers.set(name, this.makeCombatStart()); break
        case 'crush':        this.buffers.set(name, this.makeCrush());       break
        case 'punch':        this.buffers.set(name, this.makePunch());       break
        case 'combat_end':   this.buffers.set(name, this.makeCombatEnd());   break
        case 'out_of_range': this.buffers.set(name, this.makeOutOfRange()); break
        case 'whiff':        this.buffers.set(name, this.makeWhiff());      break
        case 'error':        this.buffers.set(name, this.makeError());      break
        case 'dw_ok':        this.buffers.set(name, this.makeDwOk());      break
        case 'fanfare':      this.buffers.set(name, this.makeFanfare());   break
        case 'enrage':       this.buffers.set(name, this.makeEnrage());    break
        case 'tank_down':    this.buffers.set(name, this.makeTankDown());  break
        default: throw new Error(`Unknown sound: ${name}`)
      }
    }
    return this.buffers.get(name)!
  }

  // ── Public API ────────────────────────────────────────────────

  /** Pre-generate all sound buffers so the first call has no latency. */
  preload(): void {
    for (const name of ['combat_start', 'crush', 'punch', 'whiff', 'combat_end', 'out_of_range', 'error', 'dw_ok', 'fanfare', 'enrage', 'tank_down']) {
      try { this.getBuffer(name) } catch {}
    }
  }

  setTemporaryMute(muted: boolean): void {
    this.tempMuted = muted
  }

  // Swing-feedback cues (weave hit / weave miss / mainhand hit). Two of these within
  // RAPID_CUE_MS of each other is worth a debug line: it means several swings or
  // misclassified specials are each triggering feedback instead of one per round.
  private static readonly CUE_SOUNDS = new Set(['whiff', 'punch', 'crush'])
  private static readonly RAPID_CUE_MS = 1000
  private lastCueName = ''
  private lastCueTs = 0
  private lastCueTrigger = ''
  // The game event currently being handled by the overlay (null outside handleGameEvent), and
  // the most recent one — so a cue can say what caused it. Sounds fired from timers (e.g. the
  // delayed whiff) run outside any event and are reported as "deferred" plus the last event.
  private currentTrigger: string | null = null
  private lastEventTrigger = ''

  /** Called by the overlay around each handleGameEvent(); pass null when the handler returns. */
  setTrigger(ev: GameEvent | null): void {
    if (!ev) { this.currentTrigger = null; return }
    const d = ev.data ?? {}
    const parts: string[] = [ev.type]
    if (d.hit !== undefined)    parts.push(`hit=${d.hit}`)
    if (d.damage !== undefined) parts.push(`dmg=${d.damage}`)
    if (d.round !== undefined)  parts.push(`round=${d.round}`)
    if (d.line !== undefined)   parts.push(`line="${String(d.line).slice(0, 80)}"`)
    this.currentTrigger = parts.join(' ')
    this.lastEventTrigger = this.currentTrigger
  }

  private cueTrigger(): string {
    return this.currentTrigger
      ?? (this.lastEventTrigger ? `deferred/timer (last event: ${this.lastEventTrigger})` : 'no game event (timer/keystroke)')
  }

  private noteRapidCue(name: string): void {
    if (!AudioManager.CUE_SOUNDS.has(name)) return
    const now = performance.now()
    const gap = now - this.lastCueTs
    const trigger = this.cueTrigger()
    if (this.lastCueTs > 0 && gap < AudioManager.RAPID_CUE_MS) {
      window.debugAPI.logEvent({
        kind: 'classify', level: 'debug', category: 'audio-rapid',
        message: `${name} played ${Math.round(gap)}ms after ${this.lastCueName} — ` +
          `${name} triggered by [${trigger}]; ${this.lastCueName} was triggered by [${this.lastCueTrigger}]`,
        data: { sound: name, previous: this.lastCueName, gapMs: Math.round(gap), trigger, previousTrigger: this.lastCueTrigger },
      })
    }
    this.lastCueName = name
    this.lastCueTs = now
    this.lastCueTrigger = trigger
  }

  private static readonly TRACED_SOUNDS = new Set(['whiff', 'punch', 'crush', 'dw_ok', 'error'])

  play(name: string, when?: number): void {
    const traced = AudioManager.TRACED_SOUNDS.has(name)
    if (!this.enabled || this.tempMuted) {
      if (traced) trace('audio', { name, played: false, reason: !this.enabled ? 'audio disabled' : 'temp-muted (rapid attack)' })
      return
    }
    if (this.cfg.AUDIO_DEBOUNCE_MS > 0 && AudioManager.DEBOUNCED_SOUNDS.has(name)) {
      const last = this.lastPlayTime.get(name) ?? 0
      const now  = performance.now()
      if (now - last < this.cfg.AUDIO_DEBOUNCE_MS) {
        if (traced) trace('audio', { name, played: false, reason: `debounced (${Math.round(now - last)}ms since last ${name})` })
        return
      }
      this.lastPlayTime.set(name, now)
    }
    if (traced) trace('audio', { name, played: true })
    this.noteRapidCue(name)
    try {
      const ctx  = this.getCtx()
      const src  = ctx.createBufferSource()
      src.buffer = this.getBuffer(name)
      const gain = ctx.createGain()
      gain.gain.value = this.masterVolume
      src.connect(gain)
      gain.connect(ctx.destination)
      src.start(when ?? ctx.currentTime)
    } catch (e) {
      console.warn(`[Audio] play(${name}) failed:`, e)
      this.reportAudioFailure(`play(${name}) failed`, e)
    }
  }

  /** Play a sound bypassing the temporary mute (rapid-attack suppression).
   *  Still respects the user's enabled toggle. Use for hit-confirmation
   *  sounds that should always fire when the user's attack lands. */
  playForce(name: string): void {
    if (!this.enabled) return
    const was = this.tempMuted
    this.tempMuted = false
    this.play(name)
    this.tempMuted = was
  }

  /** Play a synthesized sound bypassing the temp-mute, but only if at least
   *  debounceMs has passed since the last time this name played. Used for
   *  alerts that could otherwise spam (e.g. the enrage alarm). */
  playForceDebounced(name: string, debounceMs: number): void {
    if (!this.enabled) return
    if (debounceMs > 0) {
      const last = this.lastPlayTime.get(name) ?? 0
      const nowTs = performance.now()
      if (nowTs - last < debounceMs) return
      this.lastPlayTime.set(name, nowTs)
    }
    this.playForce(name)
  }

  /** Play a preloaded file buffer, but only if at least debounceMs has
   *  passed since the last time this name played. Used for alerts that
   *  could otherwise spam (e.g. the debuff voice lines). */
  playFileSoundDebounced(name: string, debounceMs: number, bypassBuffGate = false): void {
    if (!this.enabled) return
    if (debounceMs > 0) {
      const last = this.lastPlayTime.get(name) ?? 0
      const nowTs = performance.now()
      if (nowTs - last < debounceMs) return
      this.lastPlayTime.set(name, nowTs)
    }
    this.playFileSound(name, bypassBuffGate)
  }

  /** Clear debounce timers for the given sound names — call when combat
   *  ends or the target dies so the next encounter's first alert isn't
   *  suppressed by a debounce window left over from the previous fight. */
  resetDebounce(names: string[]): void {
    for (const n of names) this.lastPlayTime.delete(n)
  }

  private lastKungfuIndex = -1

  /** Plays one of the three Wu-proc kungfu sounds at random, excluding
   *  whichever one played last. True uniform random has a 1-in-3 chance of
   *  repeating back-to-back, which reads as "not random" even though it's
   *  correct — avoiding the immediate repeat is what actually feels random. */
  playRandomKungfu(): void {
    const choices = [0, 1, 2].filter(i => i !== this.lastKungfuIndex)
    const idx = choices[Math.floor(Math.random() * choices.length)]
    this.lastKungfuIndex = idx
    this.playFileSound(`kungfu${idx + 1}`, true)
  }

  /** Fetch and decode a .wav file, caching the result. gain defaults to 1.0. */
  async loadFile(name: string, url: string, gain = 1.0): Promise<void> {
    try {
      const ctx  = this.getCtx()
      const resp = await fetch(url)
      const buf  = await resp.arrayBuffer()
      const decoded = await ctx.decodeAudioData(buf)
      this.fileBuffers.set(name, decoded)
      this.fileGains.set(name, gain)
    } catch (e) {
      console.warn(`[Audio] loadFile(${name}) failed:`, e)
      this.reportAudioFailure(`loadFile(${name}) failed`, e)
    }
  }

  /** Play a preloaded file buffer. Respects enabled flag; buff gate skipped when bypassBuffGate is true. */
  playFileSound(name: string, bypassBuffGate = false): void {
    if (!this.enabled) return
    if (!bypassBuffGate && !this.buffSoundEnabled) return
    const buf = this.fileBuffers.get(name)
    if (!buf) return
    try {
      const ctx       = this.getCtx()
      const src       = ctx.createBufferSource()
      const gainNode  = ctx.createGain()
      const catVol = (name === 'epic' || name === 'oh_snap')
        ? this.epicVolume
        : name.startsWith('kungfu')
          ? this.wuVolume
          : (name === 'avatar' || name === 'savagery' || name === 'hit_tick')
            ? this.procVolume
            : 1.0
      gainNode.gain.value = (this.fileGains.get(name) ?? 1.0) * this.masterVolume * catVol
      src.buffer = buf
      src.connect(gainNode)
      gainNode.connect(ctx.destination)
      src.start(ctx.currentTime)
    } catch (e) {
      console.warn(`[Audio] playFileSound(${name}) failed:`, e)
      this.reportAudioFailure(`playFileSound(${name}) failed`, e)
    }
  }

  /** Absolute on/off (the main process owns the setting); also suspends/resumes the audio context. */
  setEnabled(on: boolean): void {
    if (this.enabled === on) return
    this.enabled = on
    if (this.ctx) { if (on) this.ctx.resume(); else this.ctx.suspend() }
  }
}

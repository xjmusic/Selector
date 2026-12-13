import { describe, expect, it } from 'vitest'
import { Audition } from './audition'
import { AUDITION_BLOCKED_NOTICE, auditionBlock, primaryButtonHeld } from './auditionGate'

describe('auditionBlock', () => {
  it('silences the audition while a session is live or starting', () => {
    expect(auditionBlock('playing')).toBe(AUDITION_BLOCKED_NOTICE)
    expect(auditionBlock('preparing')).toBe(AUDITION_BLOCKED_NOTICE)
  })

  it('lets it play during a set when it has a cue output of its own', () => {
    expect(auditionBlock('playing', true)).toBeNull()
    expect(auditionBlock('preparing', true)).toBeNull()
  })

  it('lets it play otherwise', () => {
    expect(auditionBlock('idle')).toBeNull()
    expect(auditionBlock('stopped')).toBeNull()
    expect(auditionBlock('error')).toBeNull()
  })
})

describe('Audition.setBlocked', () => {
  it('holds the reason and tells its listeners when it changes', () => {
    const audition = new Audition()
    let notified = 0
    audition.subscribe(() => notified++)
    expect(audition.blocked).toBeNull()
    audition.setBlocked('session')
    expect(audition.blocked).toBe('session')
    expect(notified).toBe(1)
    audition.setBlocked('session')
    expect(notified).toBe(1)
    audition.setBlocked(null)
    expect(audition.blocked).toBeNull()
    expect(notified).toBe(2)
  })

  it('refuses to start while blocked, before any audio output is opened', async () => {
    const audition = new Audition()
    audition.setBlocked('session')
    // No AudioContext exists in this environment: reaching for one would throw.
    await expect(audition.play()).resolves.toBeUndefined()
    audition.toggle()
    expect(audition.playing).toBe(false)
  })
})

describe('primaryButtonHeld', () => {
  it('reads the primary bit of PointerEvent.buttons', () => {
    expect(primaryButtonHeld(1)).toBe(true)
    expect(primaryButtonHeld(3)).toBe(true)
    // No button: the pointerup was lost.
    expect(primaryButtonHeld(0)).toBe(false)
    // Only the secondary button: the drag's own button has been released.
    expect(primaryButtonHeld(2)).toBe(false)
  })
})

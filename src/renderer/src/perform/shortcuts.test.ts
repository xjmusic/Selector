import { describe, expect, it } from 'vitest'
import { LOOP_ROLL_BEATS } from '../engine/deckCore'
import { PITCH_DIP_RATE, PITCH_PUSH_RATE, ROLL_BEATS, ROLL_LABELS, SHORTCUT_HELP, shortcutFor, type KeyInput } from './shortcuts'

const key = (code: string, extra: Partial<KeyInput> = {}): KeyInput => ({ code, key: '', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...extra })

describe('shortcutFor', () => {
  it('maps the deck keys to the playing deck, and to the other deck with Shift', () => {
    expect(shortcutFor(key('KeyQ'))).toEqual({ type: 'deck', deck: 'main', action: { kind: 'kill', band: 'low' }, momentary: false })
    expect(shortcutFor(key('KeyE', { shiftKey: true }))).toMatchObject({ deck: 'other', action: { kind: 'kill', band: 'high' } })
    expect(shortcutFor(key('KeyA'))).toMatchObject({ action: { kind: 'pitch', rate: PITCH_DIP_RATE }, momentary: true })
    expect(shortcutFor(key('KeyS'))).toMatchObject({ action: { kind: 'pitch', rate: PITCH_PUSH_RATE } })
    expect(shortcutFor(key('KeyD'))).toMatchObject({ action: { kind: 'brake' }, momentary: true })
    expect(shortcutFor(key('KeyF'))).toMatchObject({ action: { kind: 'echoOut' } })
    expect(shortcutFor(key('Digit4', { shiftKey: true, key: '$' }))).toMatchObject({ deck: 'other', action: { kind: 'roll', beats: 1 } })
  })

  it('leaves chords with Ctrl, Cmd or Alt to the shell', () => {
    expect(shortcutFor(key('Digit1', { ctrlKey: true }))).toBeNull()
    expect(shortcutFor(key('KeyR', { metaKey: true }))).toBeNull()
    expect(shortcutFor(key('KeyQ', { altKey: true }))).toBeNull()
  })

  it('maps the plan, zoom and help keys', () => {
    expect(shortcutFor(key('KeyR'))).toEqual({ type: 'reroll' })
    expect(shortcutFor(key('KeyR', { shiftKey: true }))).toBeNull()
    expect(shortcutFor(key('Equal'))).toEqual({ type: 'zoom', direction: 1 })
    expect(shortcutFor(key('Minus'))).toEqual({ type: 'zoom', direction: -1 })
    expect(shortcutFor(key('Slash', { shiftKey: true, key: '?' }))).toEqual({ type: 'help' })
    expect(shortcutFor(key('KeyL'))).toEqual({ type: 'side', tab: 'log' })
    expect(shortcutFor(key('KeyZ'))).toBeNull()
  })

  it('offers exactly the loop lengths the engine supports, dips below and pushes above normal speed', () => {
    expect([...ROLL_BEATS]).toEqual([...LOOP_ROLL_BEATS])
    expect(ROLL_LABELS).toHaveLength(ROLL_BEATS.length)
    expect(PITCH_DIP_RATE).toBeGreaterThanOrEqual(0.25)
    expect(PITCH_DIP_RATE).toBeLessThan(1)
    expect(PITCH_PUSH_RATE).toBeGreaterThan(1)
    expect(PITCH_PUSH_RATE).toBeLessThanOrEqual(2)
  })

  it('documents every deck key in the help', () => {
    const documented = SHORTCUT_HELP.flatMap((group) => group.items.flatMap((item) => item.keys))
    for (const k of ['Q', 'W', 'E', 'A', 'S', 'D', 'F', '1', '6', 'R', '?']) expect(documented).toContain(k)
  })
})

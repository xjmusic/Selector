import { describe, expect, it } from 'vitest'
import { controlKeepsKey, isTypeAheadKey, keyTargetKind, modalIsOpen } from './keyTarget'

const input = (type: string) => ({ tagName: 'INPUT', type })
const select = { tagName: 'SELECT', type: 'select-one' }

describe('keyTargetKind', () => {
  it('classifies what the focus is on', () => {
    expect(keyTargetKind(null)).toBe('none')
    expect(keyTargetKind({ tagName: 'BUTTON', type: 'button' })).toBe('none')
    expect(keyTargetKind({ tagName: 'DIV', isContentEditable: true })).toBe('text')
    expect(keyTargetKind({ tagName: 'TEXTAREA' })).toBe('text')
    expect(keyTargetKind(input('text'))).toBe('text')
    expect(keyTargetKind(input('number'))).toBe('text')
    expect(keyTargetKind(input('password'))).toBe('text')
    expect(keyTargetKind(input('range'))).toBe('range')
    expect(keyTargetKind(input('checkbox'))).toBe('toggle')
    expect(keyTargetKind(select)).toBe('select')
  })
})

describe('controlKeepsKey', () => {
  it('gives a text field every key', () => {
    for (const key of ['d', ' ', 'ArrowLeft', '1', 'Enter']) expect(controlKeepsKey(input('text'), key)).toBe(true)
  })

  it('gives a focused select only the keys that operate its list, so shortcuts keep working', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Escape', 'Home']) expect(controlKeepsKey(select, key)).toBe(true)
    // The performance keys (kill, brake, rolls, reroll) and Prepare's label keys.
    for (const key of ['q', 'd', 'D', 'r', '1', 'b', '?']) expect(controlKeepsKey(select, key)).toBe(false)
  })

  it('gives a slider its arrows and a checkbox its Space, nothing else', () => {
    expect(controlKeepsKey(input('range'), 'ArrowLeft')).toBe(true)
    expect(controlKeepsKey(input('range'), ' ')).toBe(false)
    expect(controlKeepsKey(input('range'), 'd')).toBe(false)
    expect(controlKeepsKey(input('checkbox'), ' ')).toBe(true)
    expect(controlKeepsKey(input('checkbox'), 'b')).toBe(false)
  })

  it('keeps nothing for buttons and the page itself', () => {
    expect(controlKeepsKey({ tagName: 'BUTTON' }, ' ')).toBe(false)
    expect(controlKeepsKey({ tagName: 'BODY' }, 'q')).toBe(false)
    expect(controlKeepsKey(null, 'q')).toBe(false)
  })
})

describe('isTypeAheadKey', () => {
  const plain = { ctrlKey: false, metaKey: false, altKey: false }
  it('is true for printable keys only', () => {
    expect(isTypeAheadKey({ ...plain, key: 'd' })).toBe(true)
    expect(isTypeAheadKey({ ...plain, key: 'Z' })).toBe(true)
    expect(isTypeAheadKey({ ...plain, key: '4' })).toBe(true)
    expect(isTypeAheadKey({ ...plain, key: ' ' })).toBe(false)
    expect(isTypeAheadKey({ ...plain, key: 'ArrowDown' })).toBe(false)
    expect(isTypeAheadKey({ ...plain, key: 'Enter' })).toBe(false)
    expect(isTypeAheadKey({ ...plain, ctrlKey: true, key: 'd' })).toBe(false)
  })
})

describe('modalIsOpen', () => {
  it('follows the presence of a modal scrim', () => {
    expect(modalIsOpen({ querySelector: (selector) => (selector === '.modal-scrim' ? {} : null) })).toBe(true)
    expect(modalIsOpen({ querySelector: () => null })).toBe(false)
  })
})

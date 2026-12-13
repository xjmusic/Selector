/**
 * Which key presses belong to the focused form control rather than to the
 * screen's shortcuts.
 *
 * A text field owns every key. A closed select, a slider or a checkbox owns
 * only the few keys it operates with; treating those as "typing" made every
 * shortcut die for as long as the control kept the focus (which a select does
 * after a choice is made), and let a performance key reach a select's
 * type-ahead and change its value instead.
 *
 * The target is read structurally so the rule can be tested without a DOM.
 */

interface ElementLike {
  tagName?: unknown
  type?: unknown
  isContentEditable?: unknown
}

const NAVIGATION_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])
/** Opening, choosing in and leaving a select's list. */
const SELECT_KEYS: ReadonlySet<string> = new Set([...NAVIGATION_KEYS, 'Enter', ' ', 'Escape', 'Tab'])
/** Input types that take no text; everything else (`text`, `number`, `password`, `search`, unknown types…) is typed into. */
const PRESS_INPUTS: ReadonlySet<string> = new Set(['button', 'submit', 'reset', 'file', 'color', 'image'])

export type KeyTargetKind = 'text' | 'select' | 'range' | 'toggle' | 'press' | 'none'

export function keyTargetKind(target: unknown): KeyTargetKind {
  if (typeof target !== 'object' || target === null) return 'none'
  const element = target as ElementLike
  if (element.isContentEditable === true) return 'text'
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : ''
  if (tag === 'TEXTAREA') return 'text'
  if (tag === 'SELECT') return 'select'
  if (tag !== 'INPUT') return 'none'
  const type = typeof element.type === 'string' ? element.type.toLowerCase() : 'text'
  if (type === 'range') return 'range'
  if (type === 'checkbox' || type === 'radio') return 'toggle'
  if (PRESS_INPUTS.has(type)) return 'press'
  return 'text'
}

/** True when the focused control uses this key itself, so a shortcut handler must leave the event alone. */
export function controlKeepsKey(target: unknown, key: string): boolean {
  switch (keyTargetKind(target)) {
    case 'text':
      return true
    case 'select':
      return SELECT_KEYS.has(key)
    case 'range':
      return NAVIGATION_KEYS.has(key)
    case 'toggle':
      // Space toggles; the arrows move within a radio group.
      return key === ' ' || NAVIGATION_KEYS.has(key)
    case 'press':
      return key === ' ' || key === 'Enter'
    case 'none':
      return false
  }
}

/**
 * True for a key that a closed select would feed to its type-ahead, changing
 * its value without the list ever opening. Selects whose change has an
 * immediate, audible effect cancel these.
 */
export function isTypeAheadKey(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey
}

/**
 * A dialog owns the keyboard while it is open: screen and shell shortcuts
 * underneath it must not fire, or they act on (or unmount) what the dialog is
 * asking about.
 */
export function modalIsOpen(root: { querySelector(selector: string): unknown } = document): boolean {
  return root.querySelector('.modal-scrim') !== null
}

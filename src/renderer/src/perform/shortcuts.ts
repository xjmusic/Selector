/**
 * Keyboard shortcuts of the Perform screen. Keys are matched by physical
 * position (`KeyboardEvent.code`), so the layout is the same on every keyboard
 * and Shift can select the other deck without changing which key it is.
 */
import type { Band } from '@shared/types'

/** Momentary pitch-dip and pitch-push rates: about three semitones either way, clearly audible, back in phase on release. */
export const PITCH_DIP_RATE = 0.84
export const PITCH_PUSH_RATE = 1.19
export const ROLL_BEATS: readonly number[] = [0.125, 0.25, 0.5, 1, 2, 4]
export const ROLL_LABELS: readonly string[] = ['1/8', '1/4', '1/2', '1', '2', '4']

export type DeckAction =
  | { kind: 'kill'; band: Band }
  | { kind: 'pitch'; rate: number }
  | { kind: 'brake' }
  | { kind: 'echoOut' }
  | { kind: 'roll'; beats: number }

export type ShortcutAction =
  | { type: 'deck'; deck: 'main' | 'other'; action: DeckAction; momentary: boolean }
  | { type: 'reroll' }
  | { type: 'zoom'; direction: 1 | -1 }
  | { type: 'help' }
  | { type: 'side'; tab: 'next' | 'log' }

const DECK_KEYS: Record<string, { action: DeckAction; momentary: boolean }> = {
  KeyQ: { action: { kind: 'kill', band: 'low' }, momentary: false },
  KeyW: { action: { kind: 'kill', band: 'mid' }, momentary: false },
  KeyE: { action: { kind: 'kill', band: 'high' }, momentary: false },
  KeyA: { action: { kind: 'pitch', rate: PITCH_DIP_RATE }, momentary: true },
  KeyS: { action: { kind: 'pitch', rate: PITCH_PUSH_RATE }, momentary: true },
  KeyD: { action: { kind: 'brake' }, momentary: true },
  KeyF: { action: { kind: 'echoOut' }, momentary: true },
  Digit1: { action: { kind: 'roll', beats: ROLL_BEATS[0] }, momentary: true },
  Digit2: { action: { kind: 'roll', beats: ROLL_BEATS[1] }, momentary: true },
  Digit3: { action: { kind: 'roll', beats: ROLL_BEATS[2] }, momentary: true },
  Digit4: { action: { kind: 'roll', beats: ROLL_BEATS[3] }, momentary: true },
  Digit5: { action: { kind: 'roll', beats: ROLL_BEATS[4] }, momentary: true },
  Digit6: { action: { kind: 'roll', beats: ROLL_BEATS[5] }, momentary: true },
}

export interface KeyInput {
  code: string
  key: string
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
}

/** The action a key press stands for, or null. Chords with Ctrl/Cmd/Alt belong to the shell and the OS. */
export function shortcutFor(input: KeyInput): ShortcutAction | null {
  if (input.ctrlKey || input.metaKey || input.altKey) return null
  const deckKey = DECK_KEYS[input.code]
  if (deckKey) return { type: 'deck', deck: input.shiftKey ? 'other' : 'main', ...deckKey }
  if (input.key === '?' || input.code === 'F1') return { type: 'help' }
  if (input.shiftKey) return null
  switch (input.code) {
    case 'KeyR':
      return { type: 'reroll' }
    case 'Equal':
    case 'NumpadAdd':
      return { type: 'zoom', direction: 1 }
    case 'Minus':
    case 'NumpadSubtract':
      return { type: 'zoom', direction: -1 }
    case 'KeyN':
      return { type: 'side', tab: 'next' }
    case 'KeyL':
      return { type: 'side', tab: 'log' }
    default:
      return null
  }
}

export interface ShortcutHelp {
  keys: string[]
  text: string
}

export const SHORTCUT_HELP: { title: string; items: ShortcutHelp[] }[] = [
  {
    title: 'The deck marked KEYS: the one whose bass you hear (hold Shift for the other deck)',
    items: [
      { keys: ['Q', 'W', 'E'], text: 'Kill switch Low / Mid / High (toggle)' },
      { keys: ['A'], text: 'Pitch dip while held' },
      { keys: ['S'], text: 'Pitch push while held' },
      { keys: ['D'], text: 'Brake while held' },
      { keys: ['F'], text: 'Echo out while held: the record drops away, its echoes ring on' },
      { keys: ['1', '2', '3', '4', '5', '6'], text: 'Loop roll ⅛ · ¼ · ½ · 1 · 2 · 4 beats while held' },
    ],
  },
  {
    title: 'The plan',
    items: [
      { keys: ['R'], text: 'Reroll the next record (until it is locked in)' },
      { keys: ['N'], text: 'Show the next-record decision' },
      { keys: ['L'], text: 'Show the decision log' },
    ],
  },
  {
    title: 'Timeline',
    items: [
      { keys: ['+', '−'], text: 'Zoom in / out (or scroll over the timeline)' },
      { keys: ['Drag'], text: 'Move a fade corner; hold Shift for ⅛-beat steps' },
    ],
  },
  {
    title: 'Knobs and faders',
    items: [
      { keys: ['Drag ↕'], text: 'Turn; hold Shift for fine' },
      { keys: ['Wheel'], text: 'Fine adjustment' },
      { keys: ['Double-click'], text: 'Back to neutral' },
      { keys: ['←', '→'], text: 'Step the focused control' },
    ],
  },
  {
    title: 'Help',
    items: [{ keys: ['?'], text: 'This overlay' }],
  },
]

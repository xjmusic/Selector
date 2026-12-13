/**
 * The touchable parts of a deck: knob, fader, momentary button. All of them
 * capture the pointer, so a drag or a hold survives the pointer leaving the
 * element, and release on every way a hold can end (up, cancel, lost capture,
 * blur, unmount): a momentary effect must never stick.
 */
import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { arcPath, clampToRange, knobAngle, polar, valueFromDrag, valueFromKey, valueFromWheel, type KnobRange } from './knobMath'

interface KnobProps {
  label: string
  value: number
  range: KnobRange
  /** CSS colour (a token reference) of the value arc. */
  color: string
  format(value: number): string
  onChange(value: number): void
  disabled?: boolean
  size?: number
  testId?: string
}

export function Knob({ label, value, range, color, format, onChange, disabled, size = 44, testId }: KnobProps) {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; value: number } | null>(null)
  const latest = useRef({ value, onChange, disabled })
  latest.current = { value, onChange, disabled }

  useEffect(() => {
    const element = ref.current
    if (!element) return
    // Not passive: the wheel turns the knob instead of scrolling the panel under it.
    const onWheel = (event: WheelEvent): void => {
      if (latest.current.disabled) return
      event.preventDefault()
      latest.current.onChange(valueFromWheel(latest.current.value, event.deltaY, range))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [range])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (disabled || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus()
    drag.current = { y: event.clientY, value }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Without capture the knob still follows the pointer while it stays over it.
    }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return
    onChange(valueFromDrag(drag.current.value, drag.current.y - event.clientY, range, event.shiftKey))
  }
  const end = (): void => {
    drag.current = null
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (disabled) return
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') onChange(valueFromKey(value, 1, range, event.shiftKey))
    else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') onChange(valueFromKey(value, -1, range, event.shiftKey))
    else if (event.key === 'Home' || event.key === 'Delete' || event.key === 'Backspace') onChange(range.neutral)
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  const c = size / 2
  const r = c - 4
  const angle = knobAngle(value, range)
  const neutralAngle = knobAngle(range.neutral, range)
  const tip = polar(c, c, r - 2, angle)
  const inner = polar(c, c, r * 0.35, angle)
  const off = value !== range.neutral
  return (
    <div className={`pf-knob${disabled ? ' is-disabled' : ''}${off ? ' is-off-neutral' : ''}`} style={{ '--knob-color': color } as CSSProperties}>
      <span className="pf-knob-label">{label}</span>
      <div
        ref={ref}
        className="pf-knob-dial"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={range.min}
        aria-valuemax={range.max}
        aria-valuenow={Number(value.toFixed(3))}
        aria-valuetext={format(value)}
        aria-disabled={disabled}
        title={`${label}: drag up/down · Shift or wheel for fine · double-click to reset`}
        data-testid={testId}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onDoubleClick={() => !disabled && onChange(range.neutral)}
        onKeyDown={onKeyDown}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <path className="pf-knob-track" d={arcPath(c, c, r, -135, 135)} />
          <path className="pf-knob-value" d={arcPath(c, c, r, neutralAngle, angle)} />
          <circle className="pf-knob-cap" cx={c} cy={c} r={r - 5} />
          <line className="pf-knob-pointer" x1={inner.x} y1={inner.y} x2={tip.x} y2={tip.y} />
        </svg>
      </div>
      <span className="pf-knob-readout num">{format(value)}</span>
    </div>
  )
}

interface FaderProps {
  label: string
  value: number
  range: KnobRange
  format(value: number): string
  onChange(value: number): void
  disabled?: boolean
  testId?: string
}

/** A vertical channel fader: the cap is where the pointer is, top = full. */
export function Fader({ label, value, range, format, onChange, disabled, testId }: FaderProps) {
  const ref = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const latest = useRef({ value, onChange, disabled })
  latest.current = { value, onChange, disabled }

  useEffect(() => {
    const element = ref.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      if (latest.current.disabled) return
      event.preventDefault()
      latest.current.onChange(valueFromWheel(latest.current.value, event.deltaY, range))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [range])

  const valueAt = (event: PointerEvent<HTMLDivElement>): number => {
    const rect = event.currentTarget.getBoundingClientRect()
    const inset = 7
    const t = 1 - (event.clientY - rect.top - inset) / Math.max(1, rect.height - inset * 2)
    return clampToRange(range.min + t * (range.max - range.min), range)
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (disabled || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus()
    dragging.current = true
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // See Knob.
    }
    onChange(valueAt(event))
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (dragging.current) onChange(valueAt(event))
  }
  const end = (): void => {
    dragging.current = false
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (disabled) return
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') onChange(valueFromKey(value, 1, range, event.shiftKey))
    else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') onChange(valueFromKey(value, -1, range, event.shiftKey))
    else if (event.key === 'Home') onChange(range.neutral)
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  const t = (clampToRange(value, range) - range.min) / (range.max - range.min)
  return (
    <div className={`pf-fader${disabled ? ' is-disabled' : ''}`}>
      <span className="pf-knob-label">{label}</span>
      <div
        ref={ref}
        className="pf-fader-track"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={range.min}
        aria-valuemax={range.max}
        aria-valuenow={Number(value.toFixed(3))}
        aria-valuetext={format(value)}
        aria-disabled={disabled}
        title={`${label}: drag · wheel for fine · double-click to reset`}
        data-testid={testId}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onDoubleClick={() => !disabled && onChange(range.neutral)}
        onKeyDown={onKeyDown}
      >
        <span className="pf-fader-fill" style={{ height: `${t * 100}%` }} />
        <span className="pf-fader-cap" style={{ bottom: `calc(${t} * (100% - 14px))` }} />
      </div>
      <span className="pf-knob-readout num">{format(value)}</span>
    </div>
  )
}

interface MomentaryProps {
  onPress(): void
  onRelease(): void
  /** Lit from outside as well, e.g. while a keyboard shortcut holds the same effect. */
  active?: boolean
  disabled?: boolean
  className?: string
  title?: string
  testId?: string
  children: ReactNode
}

/** A button that is on exactly while it is held. */
export function Momentary({ onPress, onRelease, active, disabled, className, title, testId, children }: MomentaryProps) {
  const held = useRef(false)
  const release = useRef(onRelease)
  release.current = onRelease

  const press = (): void => {
    if (held.current || disabled) return
    held.current = true
    onPress()
  }
  const letGo = (): void => {
    if (!held.current) return
    held.current = false
    release.current()
  }
  // Unmounting (the deck ended, the screen changed) while held must still release the effect.
  useEffect(
    () => () => {
      if (held.current) {
        held.current = false
        release.current()
      }
    },
    [],
  )

  return (
    <button
      type="button"
      className={`pf-pad${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
      disabled={disabled}
      title={title}
      aria-pressed={Boolean(active)}
      data-testid={testId}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Without capture, leaving the button fires pointerleave below instead.
        }
        press()
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onLostPointerCapture={letGo}
      onPointerLeave={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) letGo()
      }}
      onKeyDown={(event) => {
        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
          event.preventDefault()
          press()
        }
      }}
      onKeyUp={(event) => {
        if (event.key === ' ' || event.key === 'Enter') letGo()
      }}
      onBlur={letGo}
      // The hold is the gesture; a click would be a second, spurious activation.
      onClick={(event) => event.preventDefault()}
    >
      {children}
    </button>
  )
}

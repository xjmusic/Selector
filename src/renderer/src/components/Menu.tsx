import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './Icon'

export interface MenuAction {
  label: string
  onSelect(): void
  disabled?: boolean
  danger?: boolean
  /** Draws a separator above this item. */
  separated?: boolean
  /** Shown dimmed after the label: the keyboard shortcut that does the same. */
  hint?: string
}

interface Props {
  /** Accessible name of the trigger, e.g. "Actions for <title>". */
  label: string
  actions: MenuAction[]
  trigger?: ReactNode
  /** Classes of the trigger button, for a menu that hangs off a labelled button instead of the "more" icon. */
  triggerClassName?: string
  /** `data-tutorial` / `data-testid` of the trigger, so guides and tests can point at it. */
  triggerAnchor?: string
}

/**
 * A "more actions" button with a popover list. The popover is position: fixed
 * (computed from the trigger) so scrolling table containers cannot clip it.
 */
export function Menu({ label, actions, trigger, triggerClassName, triggerAnchor }: Props) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || !buttonRef.current || !menuRef.current) return
    const anchor = buttonRef.current.getBoundingClientRect()
    const menu = menuRef.current.getBoundingClientRect()
    const below = anchor.bottom + 4
    // Flip above the trigger when there is no room below; keep inside the right edge.
    const top = below + menu.height > window.innerHeight - 8 ? Math.max(8, anchor.top - menu.height - 4) : below
    const left = Math.max(8, Math.min(anchor.right - menu.width, window.innerWidth - menu.width - 8))
    setPosition({ top, left })
    // preventScroll: a scroll here would trip the close-on-scroll listener below.
    menuRef.current.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = (): void => setOpen(false)
    const onPointer = (event: MouseEvent): void => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close()
    }
    window.addEventListener('mousedown', onPointer)
    window.addEventListener('resize', close)
    // Capture: any scroll (the table's included) detaches the popover from its anchor.
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('mousedown', onPointer)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [open])

  const closeAndRefocus = (): void => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      closeAndRefocus()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')]
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown' ? index + 1 : index - 1
    items[(next + items.length) % items.length]?.focus()
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={triggerClassName ?? 'btn btn-ghost btn-sm btn-icon'}
        aria-label={label}
        data-tutorial={triggerAnchor}
        data-testid={triggerAnchor}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setPosition(null)
          setOpen((v) => !v)
        }}
      >
        {trigger ?? <Icon name="more" />}
      </button>
      {open && (
        <div
          ref={menuRef}
          className="menu"
          role="menu"
          aria-label={label}
          // Rendered invisibly for one layout pass so its size can be measured before placing it.
          style={position ? { top: position.top, left: position.left } : { top: 0, left: 0, visibility: 'hidden' }}
          onKeyDown={onMenuKeyDown}
        >
          {actions.map((action) => (
            <div key={action.label} role="none">
              {action.separated && <div className="menu-sep" role="separator" />}
              <button
                type="button"
                role="menuitem"
                className={`menu-item${action.danger ? ' menu-item-danger' : ''}`}
                disabled={action.disabled}
                onClick={() => {
                  closeAndRefocus()
                  action.onSelect()
                }}
              >
                {action.label}
                {action.hint && <span className="menu-hint">{action.hint}</span>}
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

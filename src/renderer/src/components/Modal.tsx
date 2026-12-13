import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'

interface ModalProps {
  title: string
  onClose(): void
  children: ReactNode
  footer: ReactNode
  /** Wraps body + footer in a form so Enter submits. */
  onSubmit?(): void
  /** 'wide' for content that needs two columns; the default suits confirmations and single fields. */
  width?: 'default' | 'wide'
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'

export function Modal({ title, onClose, children, footer, onSubmit, width = 'default' }: ModalProps) {
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = ref.current
    const preferred = dialog?.querySelector<HTMLElement>('[data-autofocus]') ?? dialog?.querySelector<HTMLElement>(FOCUSABLE)
    // The dialog's header and footer stay in view and only its body scrolls (see .modal), so
    // focusing a footer button cannot scroll the title away; preventScroll also keeps the body
    // at its top when the preferred element is inside it.
    preferred?.focus({ preventScroll: true })
    // Give focus back to whatever opened the dialog so keyboard users keep their place.
    return () => previous?.focus()
  }, [])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab' || !ref.current) return
    // Focus trap: Tab cycles inside the dialog while it is open.
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    onSubmit?.()
  }

  const content = (
    <>
      <div className="modal-body">{children}</div>
      <div className="modal-footer">{footer}</div>
    </>
  )

  return (
    <div
      className="modal-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div ref={ref} className={width === 'wide' ? 'modal modal-wide' : 'modal'} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <div className="modal-header">
          <h2 id={titleId}>{title}</h2>
        </div>
        {onSubmit ? (
          <form className="modal-form" onSubmit={submit}>
            {content}
          </form>
        ) : (
          content
        )}
      </div>
    </div>
  )
}

interface ConfirmProps {
  title: string
  message: ReactNode
  confirmLabel: string
  danger?: boolean
  onConfirm(): void
  onClose(): void
}

export function ConfirmDialog({ title, message, confirmLabel, danger, onConfirm, onClose }: ConfirmProps) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      onSubmit={onConfirm}
      footer={
        <>
          {/* Cancel takes focus for destructive actions so a stray Enter is harmless. */}
          <button type="button" className="btn" onClick={onClose} data-autofocus={danger ? '' : undefined}>
            Cancel
          </button>
          <button type="submit" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} data-autofocus={danger ? undefined : ''}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div>{message}</div>
    </Modal>
  )
}

interface PromptProps {
  title: string
  label: string
  initialValue?: string
  placeholder?: string
  confirmLabel: string
  onConfirm(value: string): void
  onClose(): void
}

export function PromptDialog({ title, label, initialValue = '', placeholder, confirmLabel, onConfirm, onClose }: PromptProps) {
  const [value, setValue] = useState(initialValue)
  const inputId = useId()
  const trimmed = value.trim()
  return (
    <Modal
      title={title}
      onClose={onClose}
      onSubmit={() => {
        if (trimmed) onConfirm(trimmed)
      }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!trimmed}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor={inputId}>
          {label}
        </label>
        <input
          id={inputId}
          className="input"
          value={value}
          placeholder={placeholder}
          maxLength={120}
          data-autofocus=""
          onChange={(event) => setValue(event.target.value)}
          onFocus={(event) => event.target.select()}
        />
      </div>
    </Modal>
  )
}

import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'

interface ModalProps {
  title: ReactNode
  description?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  onClose: () => void
  // False while something runs (e.g. saving): Escape, overlay click and the close button do nothing.
  dismissible?: boolean
  footer?: ReactNode
  children?: ReactNode
  role?: 'dialog' | 'alertdialog'
  bodyClassName?: string
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

export function Modal({
  title,
  description,
  size = 'md',
  onClose,
  dismissible = true,
  footer,
  children,
  role = 'dialog',
  bodyClassName,
}: ModalProps) {
  const titleId = useId()
  const descriptionId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)

  // Escape closes; the latest onClose/dismissible are read through a ref so the listener stays put.
  const closeRef = useRef({ onClose, dismissible })
  closeRef.current = { onClose, dismissible }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && closeRef.current.dismissible) closeRef.current.onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Focus the first control (an autoFocus child wins), and give focus back on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    if (dialog && !dialog.contains(document.activeElement)) {
      const first = dialog.querySelector<HTMLElement>(`.modal-body ${FOCUSABLE}, .modal-footer ${FOCUSABLE}`)
      ;(first ?? dialog).focus()
    }
    return () => previous?.focus?.()
  }, [])

  const sizeClass = size === 'sm' ? ' modal-sm' : size === 'lg' ? ' modal-lg' : ''

  return (
    <div className="modal-overlay" onClick={() => dismissible && onClose()}>
      <div
        ref={dialogRef}
        className={`modal${sizeClass}`}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-heading">
            <h2 id={titleId} className="modal-title">
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className="modal-description">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-icon"
            aria-label="Close"
            title="Close"
            onClick={onClose}
            disabled={!dismissible}
          >
            <X aria-hidden="true" />
          </button>
        </div>
        {children !== undefined && (
          <div className={`modal-body${bodyClassName ? ` ${bodyClassName}` : ''}`}>{children}</div>
        )}
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  )
}

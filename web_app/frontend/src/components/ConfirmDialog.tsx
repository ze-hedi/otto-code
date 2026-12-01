import type { ReactNode } from 'react'
import { Modal } from './Modal'

interface ConfirmDialogProps {
  title: string
  children: ReactNode
  // Names the action, e.g. "Delete project". Never "Yes" or "OK".
  confirmLabel: string
  danger?: boolean
  // While the action runs: buttons disabled, spinner on the confirm button, no dismissal.
  pending?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger = true,
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Modal
      title={title}
      size="sm"
      role="alertdialog"
      onClose={onCancel}
      dismissible={!pending}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel} disabled={pending} autoFocus>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}${pending ? ' is-loading' : ''}`}
            onClick={onConfirm}
            disabled={pending}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </Modal>
  )
}

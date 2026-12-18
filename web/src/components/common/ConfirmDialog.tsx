import { ConfirmDialogStyles } from './ConfirmDialogStyles';
import { use, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { PortalContainer } from '../../productRoot';
import { Dialog } from '@base-ui/react/dialog';
import RiCloseLine from 'open-design-ui/icons/close-line';
import { Alert } from 'open-design-ui/alert';
import { Button, type ButtonVariant } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  details?: ReactNode;
  error?: string | null;
  confirmLabel: string;
  loadingLabel?: string;
  cancelLabel: string;
  closeLabel: string;
  confirmVariant?: ButtonVariant;
  loading?: boolean;
  disablePointerDismissal?: boolean;
  testId?: string;
  popupAttrs?: Record<string, string | undefined>;
  finalFocusRef?: RefObject<HTMLElement | null>;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  details,
  error,
  confirmLabel,
  loadingLabel,
  cancelLabel,
  closeLabel,
  confirmVariant = 'danger',
  loading = false,
  disablePointerDismissal = false,
  testId = 'confirm-dialog',
  popupAttrs,
  finalFocusRef,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);

  // Ensure the safe Cancel button reliably receives focus even when opened from
  // a closing Popover whose own focus-return runs on the same frame.
  useEffect(() => {
    if (!open) return;
    let frame2 = 0;
    const frame1 = window.requestAnimationFrame(() => {
      if (popupRef.current && !popupRef.current.contains(document.activeElement)) {
        cancelBtnRef.current?.focus();
      }
      frame2 = window.requestAnimationFrame(() => {
        if (popupRef.current && !popupRef.current.contains(document.activeElement)) {
          cancelBtnRef.current?.focus();
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(frame1);
      if (frame2) window.cancelAnimationFrame(frame2);
    };
  }, [open]);

  // Guard against dismissing or mutating the canvas behind the modal when
  // disabling the focused control moves focus back to document.body.
  useEffect(() => {
    if (!open || !loading) return;
    const guard = (e: KeyboardEvent) => {
      // A pending action can open a second confirmation (e.g. discard a failed save).
      const dialog = e.target instanceof Element && e.target.closest('[role="alertdialog"]');
      if (dialog && dialog !== popupRef.current) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const target = e.target as Node | null;
      if (!popupRef.current || !target || !popupRef.current.contains(target)) {
        if (e.key !== 'Tab') {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    };
    window.addEventListener('keydown', guard, true);
    return () => window.removeEventListener('keydown', guard, true);
  }, [open, loading]);

  function handlePopupKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape' && !loading) return;
    if (e.key === 'Tab') {
      const first = e.currentTarget.querySelector<HTMLButtonElement>('.otv-modal-header button');
      const last = e.currentTarget.querySelector<HTMLButtonElement>('.otv-modal-footer button:last-child');
      if (e.shiftKey && e.target === first && last || !e.shiftKey && e.target === last && first) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
    if (e.key === 'Escape') e.preventDefault();
    // Keep canvas shortcuts behind the modal, including during the portal's first frame.
    e.stopPropagation();
  }

  return (
    <Dialog.Root
      open={open}
      modal={true}
      disablePointerDismissal={loading || disablePointerDismissal}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !loading) {
          onCancel();
        }
      }}
    >
      <Dialog.Portal container={use(PortalContainer)}>
        <ConfirmDialogStyles />
        <Dialog.Backdrop className="otv-modal-backdrop otv-confirm-backdrop" />
        <Dialog.Viewport className="otv-confirm-viewport">
          <Dialog.Popup
            ref={popupRef}
            onKeyDown={handlePopupKey}
            className="otv-modal otv-modal-sm otv-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            initialFocus={cancelBtnRef}
            finalFocus={finalFocusRef ?? true}
            data-testid={testId}
            {...popupAttrs}
          >
            <div className="otv-modal-header">
              <Dialog.Title className="otv-modal-title">{title}</Dialog.Title>
              <IconButton
                type="button"
                variant="ghost"
                size="xs"
                disabled={loading}
                aria-label={closeLabel}
                icon={<RiCloseLine size={16} aria-hidden="true" />}
                onClick={onCancel}
                data-testid={`${testId}-close`}
              />
            </div>

            <div className="otv-modal-body otv-confirm-body">
              {details}
              <Dialog.Description className="otv-confirm-description">
                {description}
              </Dialog.Description>
              {error && (
                <Alert
                  variant="error"
                  className="otv-confirm-error"
                  description={error}
                  data-testid={`${testId}-error`}
                />
              )}
            </div>

            <div className="otv-modal-footer">
              <Button
                ref={cancelBtnRef}
                type="button"
                variant="secondary"
                size="sm"
                disabled={loading}
                onClick={onCancel}
                data-testid={`${testId}-cancel`}
              >
                {cancelLabel}
              </Button>
              <Button
                type="button"
                variant={confirmVariant}
                size="sm"
                loading={loading}
                disabled={loading}
                onClick={onConfirm}
                data-testid={`${testId}-confirm`}
              >
                {loading && loadingLabel ? loadingLabel : confirmLabel}
              </Button>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

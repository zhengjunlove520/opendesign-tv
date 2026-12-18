import { Dialog } from '@base-ui/react/dialog';
import { use, type CSSProperties, type ReactNode } from 'react';
import { PortalContainer } from '../../productRoot';

export const ModalTitle = Dialog.Title;

export function ModalDialog({ children, onDismiss, onSettingsShortcut, testId, className, style, busy }: {
  children: ReactNode;
  onDismiss: () => void;
  onSettingsShortcut?: () => void;
  testId?: string;
  className?: string;
  style?: CSSProperties;
  busy?: boolean;
}) {
  // A portal has no destination during static rendering. Preserve the dialog
  // contents for server-side consumers, including workspace permission checks.
  if (import.meta.env.SSR) {
    return <Dialog.Root open><div role="dialog" className={className} style={style}>{children}</div></Dialog.Root>;
  }
  return (
    <Dialog.Root open disablePointerDismissal={busy} onOpenChange={open => { if (!open && !busy) onDismiss(); }}>
      <Dialog.Portal container={use(PortalContainer)}>
        <Dialog.Viewport className="otv-modal-backdrop" data-testid={testId}>
          <Dialog.Popup
            className={className ?? 'otv-modal'}
            style={style}
            aria-modal="true"
            finalFocus
            onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) return;
              event.stopPropagation();
              if (busy || event.defaultPrevented || event.nativeEvent.isComposing) return;
              if (onSettingsShortcut && (event.ctrlKey || event.metaKey) && event.key === ',') {
                event.preventDefault();
                onSettingsShortcut();
              }
            }}
          >
            {children}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

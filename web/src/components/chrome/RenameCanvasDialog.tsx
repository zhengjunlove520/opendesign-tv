import { ConfirmDialogStyles } from '../common/ConfirmDialogStyles';
import { use, useEffect, useRef, useState, type RefObject } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Button } from 'open-design-ui/button';
import type { CanvasDocument } from '@shared/types';
import { api } from '../../api/client';
import { PortalContainer } from '../../productRoot';
import { useAppStore } from '../../store/useAppStore';

interface Props {
  projectId: string;
  id: string;
  isZh: boolean;
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}

export function RenameCanvasDialog({ projectId, id, isZh, onClose, returnFocus }: Props) {
  const { flush, hasUnsavedChanges } = useAppStore(s => s.canvasSaves);
  const rename = useAppStore(s => s.renameCanvas);
  const [base, setBase] = useState<CanvasDocument>();
  const [value, setValue] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const key = `${projectId}:${id}`;
      await flush(key);
      if (controller.signal.aborted) return;
      if (hasUnsavedChanges(key)) {
        setError(true);
        return;
      }
      const canvas = await api.getCanvas(projectId, id, AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]));
      if (controller.signal.aborted) return;
      setBase(canvas);
      setValue(canvas.name);
    };
    void load().catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [projectId, id, flush, hasUnsavedChanges]);
  useEffect(() => { input.current?.select(); }, [base]);

  const disabled = saving || !base?.revision || !value.trim() || value.trim() === base.name;
  const submit = async () => {
    if (!base || disabled) return;
    setSaving(true);
    setError(false);
    try {
      const latest = await rename(base, value);
      if (!latest) return onClose();
      setBase(latest);
      setConflict(true);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <Dialog.Portal container={use(PortalContainer)}>
        <ConfirmDialogStyles />
        <Dialog.Backdrop className="otv-modal-backdrop otv-confirm-backdrop" />
        <Dialog.Viewport className="otv-confirm-viewport">
          <Dialog.Popup
            className="otv-modal otv-modal-sm otv-confirm-dialog"
            initialFocus={input}
            finalFocus={returnFocus}
            data-testid="rename-canvas"
            onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation(); }}
          >
            <form onSubmit={e => { e.preventDefault(); void submit(); }}>
              <div className="otv-modal-header">
                <Dialog.Title className="otv-modal-title">
                  {isZh ? '重命名画布' : 'Rename canvas'}
                </Dialog.Title>
              </div>
              <div className="otv-modal-body otv-confirm-body">
                <Dialog.Description className="otv-confirm-description" aria-live="polite">
                  {conflict
                    ? (isZh ? `画布已在别处更新。当前名称为「${base?.name}」。` : `Canvas changed elsewhere. Current name: “${base?.name}”.`)
                    : (isZh ? '只修改这张画布，项目名称不变。' : 'Only this canvas will be renamed.')}
                </Dialog.Description>
                <label>
                  {isZh ? '我的名称' : 'My name for this canvas'}
                  <input ref={input} className="otv-input" data-testid="canvas-name-input" value={value}
                    readOnly={!base || saving} onChange={e => setValue(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }} />
                </label>
                {error && <div role="alert">{isZh ? '无法同步画布，请确认更改已保存后重试。' : 'Could not sync the canvas. Save pending edits and try again.'}</div>}
              </div>
              <div className="otv-modal-footer">
                <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={onClose} data-testid="rename-cancel">
                  {conflict ? (isZh ? '保留当前名称' : 'Keep current name') : (isZh ? '取消' : 'Cancel')}
                </Button>
                <Button type="submit" variant="primary" size="sm" loading={saving} disabled={disabled} data-testid="rename-save">
                  {conflict ? (isZh ? '使用我的名称' : 'Use my name') : (isZh ? '保存' : 'Save')}
                </Button>
              </div>
            </form>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from 'open-design-ui/button';
import Check from 'open-design-ui/icons/check-line';
import Loader from 'open-design-ui/icons/loader-4-line';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { canvasKey, useAppStore, type AppState } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';

export function useEditorSave(projectId: string | null, canvasId: string | undefined, modal: AppState['modal'], close: () => void) {
  const saves = useAppStore(s => s.canvasSaves);
  const key = canvasKey(projectId ?? '', canvasId ?? '');
  const status = useSyncExternalStore(saves.subscribe, () => saves.statusFor(key));
  const [closing, setClosing] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const retry = useCallback(() => { void saves.flush(key); }, [key, saves]);
  const requestClose = useCallback(() => {
    setClosing(true);
    if (saves.statusFor(key) === 'error') setRecovery(true);
    else retry();
  }, [key, retry, saves]);
  useEffect(() => {
    if (!closing || useAppStore.getState().modal !== modal) return;
    const current = saves.statusFor(key);
    if (current === 'synced') close();
    else if (current === 'error') setRecovery(true);
  }, [closing, close, key, modal, saves, status]);
  function resume() {
    setClosing(false);
    setRecovery(false);
  }
  return { status, retry, requestClose, showRecovery: recovery && closing, resume };
}

export function EditorSaveStatus({ save }: { save: ReturnType<typeof useEditorSave> }) {
  const { editorSave: t, app } = useI18n();
  const saving = save.status === 'syncing';
  return <>
    {save.status === 'error' ? (
      <Button data-testid="editor-save-retry" size="xs" variant="secondary" onClick={save.retry}>{t.retryStatus}</Button>
    ) : (
      <span role="status" className="otv-ve-save-pill" data-saving={saving}>
        {saving ? <Loader size={12} className="otv-spin" aria-hidden="true" /> : <Check size={12} aria-hidden="true" />}
        {saving ? t.saving : t.saved}
      </span>
    )}
    <ConfirmDialog open={save.showRecovery} title={t.failed} description={t.description}
      confirmLabel={t.retry} cancelLabel={t.resume} closeLabel={app.close} confirmVariant="primary"
      loading={saving} loadingLabel={t.saving} onConfirm={save.retry} onCancel={save.resume}
      testId="editor-save-recovery" />
  </>;
}

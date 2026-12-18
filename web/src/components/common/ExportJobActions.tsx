import { useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { AssetItem, ProjectExportOptions, WorkflowJob } from '@shared/types';
import { api, JobCancelledError } from '../../api/client';
import { useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';
import type { StitchOptions } from '../../api/stitch-options';
import type { TranslationDict } from '../../i18n';

export function exportStage(job: WorkflowJob | undefined, copy: TranslationDict['exportTask']) {
  if (!job) return copy.preparing;
  if (job.status === 'queued') return copy.queued;
  if (job.kind === 'export') return job.progress > 1 ? copy.packing + ' · ' + job.progress + '%' : copy.packing;
  if (job.progress >= 95) return copy.finalizing;
  if (job.progress >= 85) return copy.captions;
  if (job.progress >= 75) return copy.combining;
  if (job.progress >= 30) return copy.encoding;
  return copy.preparing;
}

export function downloadExport(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function ExportCancel({ job }: { job?: WorkflowJob }) {
  const cancel = useAppStore(s => s.cancelJob);
  const t = useI18n();
  if (!job || job.cancellable === false || (job.status !== 'running' && job.status !== 'queued')) return null;
  return <Button type="button" size="xs" variant="secondary" data-testid={`export-cancel-${job.id}`} onClick={() => void cancel(job.id)}>
    {t.exportTask.cancel}
  </Button>;
}

type VideoResult = { asset?: AssetItem; downloadName?: string; exportOptions?: StitchOptions };
type BundleResult = { downloadUrl?: string; filename?: string; exportOptions?: ProjectExportOptions };

export function ExportJobActions({ job }: { job: WorkflowJob }) {
  const { exportTask: copy } = useI18n();
  const activeCanvas = useAppStore(s => s.activeCanvasId);
  const focus = useAppStore(s => s.requestFocusNode);
  const toast = useAppStore(s => s.pushToast);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const retry = job.status === 'error';
  if (!retry && job.status !== 'completed') return null;

  async function run() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      if (job.kind === 'export') {
        const { result } = await api.exportJobResult<BundleResult>(job);
        if (!result || (retry && !result.exportOptions)) throw new Error(copy.unavailable);
        const file = retry ? await api.exportProject(job.projectId, undefined, result.exportOptions) : result;
        if (!file.downloadUrl || !file.filename) throw new Error(copy.unavailable);
        downloadExport(file.downloadUrl, file.filename);
      } else {
        const { result } = await api.exportJobResult<VideoResult>(job);
        if (!result || (retry && !result.exportOptions)) throw new Error(copy.unavailable);
        const options = result.exportOptions;
        const video = retry ? await api.stitchCanvas(job.projectId, job.canvasId, options) : result;
        if (!video.asset) throw new Error(copy.unavailable);
        if (!retry || options?.downloadName || !job.nodeId) {
          downloadExport(api.getAssetFileUrl(job.projectId, video.asset), options?.downloadName || result.downloadName || video.asset.name);
        }
      }
    } catch (err) {
      if (!(err instanceof JobCancelledError)) toast(err instanceof Error ? err.message : copy.unavailable, 'error');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return <div className="otv-queue-actions">
    <Button size="xs" variant="secondary" disabled={busy} onClick={() => void run()} data-testid={`export-job-action-${job.id}`}>
      {retry ? copy.retry : job.kind === 'export' ? copy.bundle : copy.video}
    </Button>
    {!retry && job.nodeId && job.canvasId === activeCanvas && (
      <Button size="xs" variant="ghost" onClick={() => focus(job.nodeId!)}>{copy.locate}</Button>
    )}
  </div>;
}

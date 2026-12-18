import { ExportCancel, downloadExport, exportStage } from './common/ExportJobActions';
import { useState } from 'react';
import RiDownload2Line from 'open-design-ui/icons/download-2-line';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { MissingArchiveAsset, ProjectExportOptions } from '@shared/types';
import { MissingAssetsDialog } from './modals/MissingAssetsDialog';
import { api, ApiError, JobCancelledError } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { useI18n } from '../store/useI18n';
import { trackUiClick } from '../tracking/tracert';

export function ProjectDownload({ projectId, projectLabel, disabled, exportOptions }: {
  projectId: string;
  projectLabel?: string;
  disabled?: boolean;
  exportOptions?: ProjectExportOptions;
}) {
  const t = useI18n();
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<{ items: MissingArchiveAsset[]; options?: ProjectExportOptions } | null>(null);
  const [jobId, setJobId] = useState<string>();
  const locale = useAppStore(s => s.locale);
  const pushToast = useAppStore(s => s.pushToast);
  const job = useAppStore(s => s.jobs.find(j => j.projectId === projectId && j.kind === 'export' && !j.finishedAt && (!busy || j.id === jobId)));
  const label = locale === 'zh-CN' ? '下载项目包' : 'Download bundle';

  async function download(options = exportOptions) {
    if (disabled) {
      setMissing(null);
      pushToast(locale === 'zh-CN' ? '请等画布保存后再打包。' : 'Wait for the canvas to finish saving before exporting.', 'warning');
      return;
    }
    trackUiClick(projectLabel ? 'projects' : 'export_modal', 'download_bundle', {
      work_id: projectId,
    });
    setJobId(undefined);
    setBusy(true);
    try {
      const { downloadUrl, filename } = await api.exportProject(projectId, undefined, options, j => setJobId(j.id));
      setMissing(null);
      downloadExport(downloadUrl, filename);
    } catch (error) {
      if (error instanceof JobCancelledError || (error instanceof Error && error.name === 'AbortError')) return;
      if (error instanceof ApiError && error.status === 409) {
        const body = error.body as { code?: string; missingAssets?: MissingArchiveAsset[] } | undefined;
        if (body?.code === 'missing_archive_assets' && body.missingAssets?.length) {
          setMissing({ items: body.missingAssets, options });
          return;
        }
      }
      setMissing(null);
      pushToast(error instanceof Error ? error.message : 'Export failed', 'error');
    } finally {
      setBusy(false);
    }
  }

  const progress = busy || job ? exportStage(job, t.exportTask) : undefined;
  const trigger = projectLabel ? (
    <IconButton
      type="button"
      variant="ghost"
      size="sm"
      title={t.home.exportProject}
      aria-label={`${t.home.exportProject} ${projectLabel}`}
      disabled={disabled || busy || Boolean(job)}
      onClick={() => void download()}
      icon={progress ? <span>{progress}</span> : <RiDownload2Line size={13} aria-hidden="true" />}
    />
  ) : (
    <Button
      data-testid="export-bundle-download"
      type="button"
      variant="primary"
      size="sm"
      disabled={disabled || busy || Boolean(job)}
      onClick={() => void download()}
      icon={<RiDownload2Line size={14} aria-hidden="true" />}
    >
      <span>{progress ?? label}</span>
    </Button>
  );
  return (
    <>
      {trigger}
      <ExportCancel job={job} />
      {missing && (
        <MissingAssetsDialog items={missing.items} busy={busy}
          onClose={() => setMissing(null)} onRetry={() => void download(missing.options)} />
      )}
    </>
  );
}

import { BRAND } from '../shared/brand.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import {
  MAX_TEMPLATE_BUNDLE_BYTES,
  OPENTV_R2_BUNDLE_PREFIX,
  OPENTV_R2_PUBLIC_ORIGIN,
  r2TemplateBundleUrl,
  SHA256_PATTERN,
  TEMPLATE_SLUG_PATTERN,
  type TemplateBundleLock,
  type TemplateDownloadIndex,
} from '../shared/prism-templates.ts';
import type { WorkflowTemplate } from '../shared/types.ts';
import { parseLfsPointer } from './check-repository-storage.ts';

const execFileAsync = promisify(execFile);
const FIXED_ZIP_DATE = new Date('2026-01-01T00:00:00.000Z');

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export async function readTemplateDownloadIndex(indexPath: string): Promise<Record<string, TemplateBundleLock>> {
  if (!existsSync(indexPath)) return Object.create(null);
  const parsed = JSON.parse(await readFile(indexPath, 'utf8')) as Partial<TemplateDownloadIndex>;
  assert(
    parsed.schemaVersion === 1 && parsed.templates && typeof parsed.templates === 'object' && !Array.isArray(parsed.templates),
    `Invalid template download index: ${indexPath}`,
  );
  const out: Record<string, TemplateBundleLock> = Object.create(null);
  for (const [id, lock] of Object.entries(parsed.templates)) {
    assert(TEMPLATE_SLUG_PATTERN.test(id), `Invalid template slug in index: ${id}`);
    assert(lock && SHA256_PATTERN.test(lock.sha256), `Invalid sha256 for template: ${id}`);
    assert(
      Number.isSafeInteger(lock.bytes) && lock.bytes > 0 && lock.bytes <= MAX_TEMPLATE_BUNDLE_BYTES,
      `Invalid bytes for template: ${id}`,
    );
    out[id] = { ...lock };
  }
  return out;
}

async function collectBundleFiles(dir: string, prefix = ''): Promise<Array<{ name: string; data: Buffer }>> {
  const entries = (await readdir(path.join(dir, prefix), { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files: Array<{ name: string; data: Buffer }> = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, rel);
    if (entry.isDirectory()) {
      files.push(...(await collectBundleFiles(dir, rel)));
    } else if (entry.isFile()) {
      const data = await readFile(full);
      assert(!parseLfsPointer(data), `Unresolved Git LFS pointer in template bundle: ${rel}. Run git lfs pull first.`);
      files.push({ name: rel, data });
    }
  }
  return files;
}

export async function buildDeterministicZip(bundleDir: string): Promise<Buffer> {
  const files = await collectBundleFiles(bundleDir);
  assert(files.some((f) => f.name === 'project.json'), `Template bundle in ${bundleDir} must contain project.json`);
  const zip = new JSZip();
  for (const file of files) {
    zip.file(file.name, file.data, { binary: true });
  }
  // JSZip also creates parent directories with the current time.
  zip.forEach((_, entry) => {
    entry.date = FIXED_ZIP_DATE;
  });
  const buf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  assert(buf.length <= MAX_TEMPLATE_BUNDLE_BYTES, `Template bundle exceeds 50 MiB Prism/R2 limit (${buf.length} bytes)`);
  return buf;
}

export interface StagedTemplateEntry {
  id: string;
  card: WorkflowTemplate;
  bundle?: {
    sha256: string;
    bytes: number;
    url: string;
  };
}

export interface TemplateDeliveryManifest {
  schemaVersion: 1;
  commit: string;
  templates: StagedTemplateEntry[];
  withdrawn: string[];
}

export async function checkTemplateIndex(repoRoot: string): Promise<{
  total: number;
  inlineOnly: number;
  withLocalBundle: number;
  withHostedBundle: number;
}> {
  const workflowsDir = path.join(repoRoot, 'templates', 'workflows');
  const indexPath = path.join(repoRoot, 'templates', 'workflow-downloads.json');
  const hosted = await readTemplateDownloadIndex(indexPath);

  if (!existsSync(workflowsDir)) {
    assert.equal(Object.keys(hosted).length, 0, 'Orphan entries in workflow-downloads.json without templates/workflows/');
    return { total: 0, inlineOnly: 0, withLocalBundle: 0, withHostedBundle: 0 };
  }

  const dirs = (await readdir(workflowsDir, { withFileTypes: true }))
    .filter((d) => !d.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));
  const dirSet = new Set(dirs.map((d) => d.name));

  for (const id of Object.keys(hosted)) {
    assert(dirSet.has(id), `Orphan entry in workflow-downloads.json without templates/workflows/${id}`);
  }

  let inlineOnly = 0;
  let withLocalBundle = 0;
  let withHostedBundle = 0;

  for (const entry of dirs) {
    assert(TEMPLATE_SLUG_PATTERN.test(entry.name), `Invalid template directory name: ${entry.name}`);
    assert(entry.isDirectory(), `Expected directory at templates/workflows/${entry.name}`);
    const cardPath = path.join(workflowsDir, entry.name, 'template.json');
    assert(existsSync(cardPath), `Missing templates/workflows/${entry.name}/template.json`);
    const cardBuf = await readFile(cardPath);
    assert(!parseLfsPointer(cardBuf), `template.json must not be an LFS pointer: ${entry.name}`);
    const card = JSON.parse(cardBuf.toString('utf8')) as Partial<WorkflowTemplate>;
    assert.equal(card.id, entry.name, `template.json id must match folder name: ${entry.name}`);
    assert(typeof card.name === 'string' && card.name.trim(), `Missing template name: ${entry.name}`);
    assert(typeof card.aspectRatio === 'string', `Missing aspectRatio: ${entry.name}`);

    const hasLocalBundle = existsSync(path.join(workflowsDir, entry.name, 'bundle'));
    const hasHostedLock = Object.hasOwn(hosted, entry.name);
    if (hasLocalBundle) {
      assert(!hasHostedLock, `Template "${entry.name}" has both local bundle/ and workflow-downloads.json entry`);
      withLocalBundle += 1;
    } else if (hasHostedLock) {
      withHostedBundle += 1;
    } else {
      assert(
        Array.isArray(card.nodes) && card.nodes.length > 0,
        `Template "${entry.name}" has neither bundle/ nor inline workflow nodes`,
      );
      inlineOnly += 1;
    }
  }

  return { total: dirs.length, inlineOnly, withLocalBundle, withHostedBundle };
}

export async function publishBundleToR2(lock: { sha256: string; bytes: number }, bytes: Buffer): Promise<void> {
  const publicUrl = r2TemplateBundleUrl(lock.sha256);
  const head = await fetch(publicUrl, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (head.status === 404) {
    const endpoint = new URL(process.env.OPENTV_R2_ENDPOINT || process.env.MOTION_R2_ENDPOINT || '');
    const bucket = (process.env.OPENTV_R2_BUCKET || process.env.MOTION_R2_BUCKET || '').trim();
    assert(
      endpoint.protocol === 'https:' && endpoint.hostname.endsWith('.r2.cloudflarestorage.com'),
      'Configure OPENTV_R2_ENDPOINT to a valid Cloudflare R2 HTTPS endpoint',
    );
    assert(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket), `Invalid R2 bucket: ${bucket}`);

    const dir = await mkdtemp(path.join(tmpdir(), 'opentv-r2-upload-'));
    try {
      const file = path.join(dir, `${lock.sha256}.zip`);
      await writeFile(file, bytes);
      await execFileAsync('aws', [
        '--endpoint-url',
        endpoint.origin,
        '--region',
        'auto',
        's3api',
        'put-object',
        '--bucket',
        bucket,
        '--key',
        `${OPENTV_R2_BUNDLE_PREFIX}${lock.sha256}.zip`,
        '--body',
        file,
        '--if-none-match',
        '*',
        '--content-type',
        'application/zip',
        '--cache-control',
        'public, max-age=31536000, immutable',
      ]).catch((err: { stderr?: string }) => {
        if (!/PreconditionFailed|\(412\)/.test(err.stderr ?? '')) throw err;
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } else {
    assert.equal(head.status, 200, `Unexpected R2 public lookup HTTP ${head.status} for ${publicUrl}`);
  }

  // Public SHA-256 readback verification before any repository cleanup is permitted
  const verifyRes = await fetch(publicUrl, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
  assert.equal(verifyRes.status, 200, `Public R2 verification failed (HTTP ${verifyRes.status}): ${publicUrl}`);
  const stored = Buffer.from(await verifyRes.arrayBuffer());
  assert.equal(stored.length, lock.bytes, `Public R2 byte length mismatch for ${publicUrl}`);
  assert.equal(sha256(stored), lock.sha256, `Public R2 SHA-256 mismatch for ${publicUrl}`);
}

export async function stageTemplatesCatalog(
  repoRoot: string,
  outputDir: string,
  options: { uploadToR2?: boolean; cleanupBundles?: boolean } = {},
): Promise<{ manifest: TemplateDeliveryManifest; cleanedIds: string[] }> {
  await checkTemplateIndex(repoRoot);
  const workflowsDir = path.join(repoRoot, 'templates', 'workflows');
  const indexPath = path.join(repoRoot, 'templates', 'workflow-downloads.json');
  const hosted = await readTemplateDownloadIndex(indexPath);

  await mkdir(path.join(outputDir, 'objects'), { recursive: true });

  const entries = existsSync(workflowsDir)
    ? (await readdir(workflowsDir, { withFileTypes: true }))
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];

  const stagedEntries: StagedTemplateEntry[] = [];
  const cleanedIds: string[] = [];
  let indexMutated = false;

  for (const entry of entries) {
    const id = entry.name;
    const dir = path.join(workflowsDir, id);
    const card = JSON.parse(await readFile(path.join(dir, 'template.json'), 'utf8')) as WorkflowTemplate;
    const bundleDir = path.join(dir, 'bundle');
    let bundleMeta: StagedTemplateEntry['bundle'];

    if (existsSync(bundleDir) && (await lstat(bundleDir)).isDirectory()) {
      const zipBytes = await buildDeterministicZip(bundleDir);
      const lock = { sha256: sha256(zipBytes), bytes: zipBytes.length };
      await writeFile(path.join(outputDir, 'objects', `${lock.sha256}.zip`), zipBytes);
      if (options.uploadToR2) {
        await publishBundleToR2(lock, zipBytes);
      }
      const url = r2TemplateBundleUrl(lock.sha256, OPENTV_R2_PUBLIC_ORIGIN);
      bundleMeta = { ...lock, url };

      if (options.cleanupBundles) {
        await rm(bundleDir, { recursive: true, force: true });
        hosted[id] = { sha256: lock.sha256, bytes: lock.bytes, url };
        indexMutated = true;
        cleanedIds.push(id);
      }
    } else if (hosted[id]) {
      const lock = hosted[id];
      const url = lock.url || r2TemplateBundleUrl(lock.sha256, OPENTV_R2_PUBLIC_ORIGIN);
      bundleMeta = { sha256: lock.sha256, bytes: lock.bytes, url };
    }

    stagedEntries.push({
      id,
      card,
      ...(bundleMeta ? { bundle: bundleMeta } : {}),
    });
  }

  if (indexMutated) {
    const sorted = Object.fromEntries(Object.keys(hosted).sort().map((k) => [k, hosted[k]]));
    await writeFile(indexPath, `${JSON.stringify({ schemaVersion: 1, templates: sorted }, null, 2)}\n`, 'utf8');
  }

  const commit = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot })).stdout.trim();
  const manifest: TemplateDeliveryManifest = {
    schemaVersion: 1,
    commit,
    templates: stagedEntries,
    withdrawn: [],
  };
  await writeFile(path.join(outputDir, 'opentv-templates.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { manifest, cleanedIds };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const repoRoot = process.cwd();
  const cmd = process.argv[2];
  if (cmd === '--check-index') {
    const summary = await checkTemplateIndex(repoRoot);
    console.log(
      `Checked ${BRAND.displayName} templates: ${summary.total} total (${summary.inlineOnly} inline, ${summary.withLocalBundle} local-bundle, ${summary.withHostedBundle} r2-hosted)`,
    );
  } else if (cmd === '--stage-prism') {
    const outDir = process.argv[3];
    assert(outDir, 'Usage: template-publication.ts --stage-prism <output-dir>');
    const { manifest } = await stageTemplatesCatalog(repoRoot, path.resolve(outDir), {
      uploadToR2: false,
      cleanupBundles: false,
    });
    console.log(`Staged ${manifest.templates.length} ${BRAND.displayName} templates for Prism delivery into ${outDir}`);
  } else if (cmd === '--publish') {
    const outDir = process.argv[3] || path.join(tmpdir(), `opentv-publish-${Date.now()}`);
    const cleanup = process.argv.includes('--cleanup');
    const { manifest, cleanedIds } = await stageTemplatesCatalog(repoRoot, path.resolve(outDir), {
      uploadToR2: true,
      cleanupBundles: cleanup,
    });
    console.log(
      `Published ${manifest.templates.length} ${BRAND.displayName} templates to R2 (cleaned ${cleanedIds.length} local bundle dirs)`,
    );
  } else {
    throw new Error('Usage: template-publication.ts --check-index | --stage-prism <dir> | --publish <dir> [--cleanup]');
  }
}

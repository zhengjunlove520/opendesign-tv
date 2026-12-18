import { BRAND } from '../shared/brand.ts';
import { stubAgentReply } from './agents/loopback.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import JSZip from 'jszip';
import { createServer } from './fixtures/server.ts';
import { AgentRuntime, SessionProviderMismatchError } from '../server/agents/runtime.ts';
import { ProviderService } from '../server/providers/store.ts';
import { exportProjectZip, importProjectZip } from '../server/projects/archive.ts';
import { ProjectStore } from '../server/projects/store.ts';

const displayName = BRAND.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const future = new RegExp(`该项目由更新版本的 ${displayName} 创建，请升级后打开.*newer version of ${displayName}`);
const corrupt = /已损坏.*positive integer/;

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-schema-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(path.join(root, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Schema' });
  const asset = await store.saveAssetBuffer(project.id, {
    filename: 'script.txt',
    buffer: Buffer.from('test'),
  });
  const files = ['project.json', project.canvases[0].file, 'assets-index.json'];
  const paths = files.map((file) => path.join(project.rootDir, file));
  return { root, store, project, canvas, asset, files, paths };
}

async function json(file: string) {
  return JSON.parse(await readFile(file, 'utf8'));
}

test('new, duplicated and linked documents use v1 and legacy files upgrade only on save', async (t) => {
  const { root, store, project, canvas, asset, paths } = await fixture(t);
  for (const file of paths) {
    const data = await json(file);
    assert.equal(data.schemaVersion, 1);
    delete data.schemaVersion;
    await writeFile(file, JSON.stringify(data));
  }
  assert.equal((await store.getProject(project.id)).schemaVersion, 1);
  assert.equal((await store.getCanvas(project.id)).schemaVersion, 1);
  assert.equal((await store.listProjectAssets(project.id))[0].id, asset.id);
  for (const file of paths) assert.equal((await json(file)).schemaVersion, undefined);

  await store.updateCanvas(project.id, canvas.id, { name: 'Updated' });
  await store.registerExistingAsset(project.id, asset.relativePath);
  for (const file of paths) assert.equal((await json(file)).schemaVersion, 1);
  const copy = await store.duplicateCanvas(project.id, canvas.id);
  const copyFile = path.join(project.rootDir, 'canvases', copy.id + '.canvas.json');
  assert.equal((await json(copyFile)).schemaVersion, 1);
  await store.deleteCanvas(project.id, copy.id);
  assert.equal((await json(paths[0])).schemaVersion, 1);
  const linked = await store.linkFolder(path.join(root, 'external'));
  for (const file of ['project.json', linked.project.canvases[0].file]) {
    assert.equal((await json(path.join(linked.project.rootDir, file))).schemaVersion, 1);
  }
});

test('legacy ZIP export and import version every document without changing source files', async (t) => {
  const { store, project, files, paths, asset } = await fixture(t);
  const legacy = new JSZip();
  for (const [i, file] of paths.entries()) {
    const data = await json(file);
    delete data.schemaVersion;
    await writeFile(file, JSON.stringify(data));
    legacy.file(files[i], JSON.stringify(data));
  }
  const zip = await JSZip.loadAsync((await exportProjectZip(store, project.id)).buffer);
  const imported = await importProjectZip(store, await legacy.generateAsync({ type: 'nodebuffer' }));
  for (const [i, file] of files.entries()) {
    const archived = JSON.parse(await zip.file('schema/' + file)!.async('string'));
    assert.equal(archived.schemaVersion, 1);
    assert.equal((await json(paths[i])).schemaVersion, undefined);
    const saved = await json(path.join(imported.project.rootDir, file));
    assert.equal(saved.schemaVersion, 1);
    if (file === 'assets-index.json') {
      assert.equal(saved[asset.relativePath].id, asset.id);
      assert.equal(saved[asset.relativePath].projectId, imported.project.id);
    }
  }
});

test('future or invalid versions block writes, deletions and ZIP operations without side effects', async (t) => {
  const { store, project, asset, canvas, paths, files } = await fixture(t);
  await store.duplicateCanvas(project.id, canvas.id);
  const originals = await Promise.all(paths.map((file) => readFile(file, 'utf8')));
  for (const [i, file] of paths.entries()) {
    for (const version of [2, null, 0, -1, 1.5, '1', false]) {
      const error = version === 2 ? future : corrupt;
      const raw = JSON.stringify({ ...JSON.parse(originals[i]), schemaVersion: version });
      await writeFile(file, raw);
      if (i === 0) {
        await assert.rejects(store.updateProject(project.id, { name: 'Bad' }), error);
      } else if (i === 1) {
        await assert.rejects(store.updateCanvas(project.id, canvas.id, { nodes: [] }), error);
        await assert.rejects(store.createCanvas(project.id, { id: canvas.id }), error);
        await assert.rejects(store.deleteCanvas(project.id, canvas.id), error);
      } else {
        await assert.rejects(store.deleteAsset(project.id, asset.relativePath), error);
        assert.equal(await readFile(path.join(project.rootDir, asset.relativePath), 'utf8'), 'test');
      }
      await assert.rejects(exportProjectZip(store, project.id), error);
      const zip = new JSZip();
      files.forEach((name, j) => zip.file(name, i === j ? raw : originals[j]));
      await assert.rejects(importProjectZip(store, await zip.generateAsync({ type: 'nodebuffer' })), error);
      assert.deepEqual(await readdir(store.projectsRoot), [project.id]);
      assert.equal(await readFile(file, 'utf8'), raw);
    }
    await writeFile(file, originals[i]);
  }
});

test('project API surfaces version errors without hiding other compatible projects', async (t) => {
  const { root, store, project, paths } = await fixture(t);
  const other = await store.createProject({ name: 'Other' });
  const handle = await createServer({
    projectsDir: store.projectsRoot,
    configPath: path.join(root, 'config.json'),
    templatesPath: path.join(root, 'templates.json'),
    enableWatcher: false,
  });
  t.after(() => handle.close());
  for (const file of paths) {
    const original = await readFile(file, 'utf8');
    await writeFile(file, JSON.stringify({ ...JSON.parse(original), schemaVersion: 2 }));
    const response = await handle.app.request('/api/projects/' + project.id);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, future);
    if (file === paths[0]) {
      const list = await (await handle.app.request('/api/projects')).json();
      assert.match(list.warnings[0], future);
      assert.equal(list.projects[0].id, other.project.id);
    }
    await writeFile(file, original);
  }
});

test('linking checks inactive canvases and importing empty projects creates a v1 fallback', async (t) => {
  const { store, project, canvas, paths, asset } = await fixture(t);
  await store.duplicateCanvas(project.id, canvas.id);
  const metadata = await readFile(paths[0], 'utf8');
  await writeFile(paths[1], JSON.stringify({ ...canvas, schemaVersion: 2 }));
  await assert.rejects(store.linkFolder(project.rootDir), future);
  assert.equal(await readFile(paths[0], 'utf8'), metadata);

  const zip = new JSZip();
  zip.file('project.json', JSON.stringify({ ...project, canvases: [] }));
  const imported = await importProjectZip(store, await zip.generateAsync({ type: 'nodebuffer' }));
  const dest = imported.project.rootDir;
  assert.equal((await json(path.join(dest, imported.project.canvases[0].file))).schemaVersion, 1);
  const copy = await store.importAssetFile(
    imported.project.id,
    path.join(project.rootDir, asset.relativePath),
    { filename: 'copy.txt' },
  );
  const index = path.join(dest, 'assets-index.json');
  assert.equal((await json(index)).schemaVersion, 1);
  await store.deleteAsset(imported.project.id, copy.relativePath);
  assert.deepEqual(await json(index), { schemaVersion: 1 });
});

test('global assets skip only incompatible projects while scoped requests report the error', async (t) => {
  const { root, store, project, paths } = await fixture(t);
  const other = await store.createProject({ name: 'Other' });
  const asset = await store.saveAssetBuffer(other.project.id, {
    filename: 'other.txt',
    buffer: Buffer.from('other'),
  });
  const handle = await createServer({
    projectsDir: store.projectsRoot,
    configPath: path.join(root, 'config.json'),
    templatesPath: path.join(root, 'templates.json'),
    enableWatcher: false,
  });
  t.after(() => handle.close());
  for (const [raw, message] of [
    ['{"schemaVersion":2}', future],
    ['{', /Invalid JSON/],
    ['[]', /Expected a JSON object/],
    ['null', /Expected a JSON object/],
  ] as const) {
    await writeFile(paths[2], raw);
    const global = await handle.app.request('/api/assets');
    assert.equal(global.status, 200);
    const { assets } = await global.json();
    assert.equal(assets.length, 1);
    assert.equal(assets[0].id, asset.id);
    const scoped = await handle.app.request('/api/projects/' + project.id + '/assets');
    assert.equal(scoped.status, 400);
    assert.match((await scoped.json()).error, message);
  }
});

test('future asset indexes block buffer saves and file imports before any files are added', async (t) => {
  const { store, project, paths, asset } = await fixture(t);
  const index = '{"schemaVersion":2}';
  await writeFile(paths[2], index);
  const source = path.join(project.rootDir, asset.relativePath);
  const before = await readdir(path.dirname(source));
  const opts = { filename: 'extra.txt' };
  await assert.rejects(store.saveAssetBuffer(project.id, { ...opts, buffer: Buffer.from('extra') }), future);
  await assert.rejects(store.importAssetFile(project.id, source, opts), future);
  assert.deepEqual(await readdir(path.dirname(source)), before);
  assert.equal(await readFile(paths[2], 'utf8'), index);
});

test('linking an incompatible project or canvas leaves the folder layout untouched', async (t) => {
  const { root, store, project, canvas } = await fixture(t);
  const meta = path.join(root, 'project.json');
  await writeFile(meta, JSON.stringify({ ...project, schemaVersion: 2 }));
  const before = await readdir(root);
  await assert.rejects(store.linkFolder(root), future);
  assert.deepEqual(await readdir(root), before);

  const file = 'external.json';
  await writeFile(meta, JSON.stringify({ ...project, canvases: [{ ...project.canvases[0], file }] }));
  await writeFile(path.join(root, file), JSON.stringify({ ...canvas, schemaVersion: 2 }));
  const withCanvas = await readdir(root);
  await assert.rejects(store.linkFolder(root), future);
  assert.deepEqual(await readdir(root), withCanvas);
});

test('ZIP preflight checks referenced canvases outside the canvases directory before extraction', async (t) => {
  const { store, project, canvas } = await fixture(t);
  const file = 'other/board.json';
  const zip = new JSZip();
  zip.file('project.json', JSON.stringify({ ...project, canvases: [{ ...project.canvases[0], file }] }));
  zip.file(file, JSON.stringify({ ...canvas, schemaVersion: 2 }));
  await assert.rejects(importProjectZip(store, await zip.generateAsync({ type: 'nodebuffer' })), future);
  assert.deepEqual(await readdir(store.projectsRoot), [project.id]);
});

// Generated by c8153df with createProject, createSession, sendMessage (stub
// text response) and exportProjectZip. Extract its actual sessions/ directory
// for the in-place upgrade test independently of today's importer.
async function legacySessions(t: TestContext) {
  const { root, store } = await fixture(t);
  const archive = await readFile(new URL('./fixtures/c8153df/moonlight.opentv.zip', import.meta.url));
  const zip = await JSZip.loadAsync(archive);
  const file = 'sessions/sess-moon.json';
  const raw = await zip.file('moonlight/' + file)!.async('string');
  const original = JSON.parse(raw);
  const legacy = await store.createProject({ id: original.projectId, name: 'Moonlight' });
  const source = path.join(legacy.project.rootDir, file);
  await writeFile(source, raw);
  const providers = new ProviderService(path.join(root, 'config.json'));
  await stubAgentReply(t, 'Cut to the station.');
  // Keep the old ownerless fixture local. Sign in only to test a separate new conversation.
  const profile = path.join(process.env.AMR_HOME!, 'config.json');
  const credentials = await readFile(profile);
  const signIn = () => writeFile(profile, credentials);
  const signOut = () => rm(profile);
  await signOut();
  const runtime = new AgentRuntime({ projectStore: store, providers });
  return { store, runtime, archive, source, original, raw, project: legacy.project, signIn, signOut };
}

test('c8153df sessions open without writes and migrate on edit without forwarding history', async (t) => {
  const { runtime, project, source, original, raw } = await legacySessions(t);
  const { id } = original;
  const list = await runtime.listSessions(project.id);
  assert.deepEqual(list.map((s) => s.id), [id]);
  assert.equal(list[0].state, 'idle');
  assert.equal(list[0].permissionMode, 'auto');
  assert.deepEqual((await runtime.getSession(project.id, id))?.messages, original.messages);
  const agentDir = path.join(project.rootDir, 'agent');
  await assert.rejects(readdir(agentDir), { code: 'ENOENT' });

  // A failed first save leaves the original readable.
  await writeFile(agentDir, 'blocked');
  await assert.rejects(runtime.updateSession(project.id, id, { title: 'Unsaved' }));
  assert.equal((await runtime.getSession(project.id, id))?.title, original.title);
  await rm(agentDir);

  await assert.rejects(runtime.sendMessage(project.id, id, { content: 'What happens next?' }), SessionProviderMismatchError);
  await assert.rejects(readdir(agentDir), { code: 'ENOENT' });
  const edited = await runtime.updateSession(project.id, id, { title: 'Renamed' });
  assert.equal(edited?.title, 'Renamed');
  assert.deepEqual(edited?.messages, original.messages);
  assert.deepEqual(await runtime.listSessions(project.id), [edited]);
  assert.equal(await readFile(source, 'utf8'), raw);
  assert.ok(await runtime.deleteSession(project.id, id));
  assert.deepEqual(await runtime.listSessions(project.id), []);
  assert.equal(await runtime.getSession(project.id, id), null);
});

test('explicit backups include one portable copy per session and prefer the edited copy', async (t) => {
  const { store, runtime, project, original } = await legacySessions(t);
  const current = await runtime.createSession(project.id, { reasoning: 'medium', permissionMode: 'auto' });
  current.pinned = true;
  current.messages.push({ id: 'new', content: 'New shot', role: 'user', createdAt: current.createdAt });
  await runtime.saveSession(current);
  for (const edited of [false, true]) {
    if (edited) await runtime.updateSession(project.id, original.id, { title: 'Edited legacy session' });
    const sessions = await runtime.listSessions(project.id);
    assert.deepEqual(sessions.map((s) => s.id), [current.id, original.id]);
    assert.equal(sessions[1].title, edited ? 'Edited legacy session' : original.title);
    assert.deepEqual(sessions[1].messages, original.messages);
    const { buffer } = await exportProjectZip(store, project.id, 'backup-with-sessions');
    const zip = await JSZip.loadAsync(buffer);
    assert.deepEqual(Object.keys(zip.files).filter((f) => f.includes('/sessions/') && f.endsWith('.json')).sort(),
      sessions.map((s) => `moonlight/sessions/${s.id}.json`).sort());
    const imported = await importProjectZip(store, buffer);
    assert.notEqual(imported.project.id, project.id);
    assert.deepEqual(await runtime.listSessions(imported.project.id),
      sessions.map((s) => ({ ...s, projectId: imported.project.id })));
  }
});

test('a c8153df ZIP imported alongside its source can start a separate chat without inheriting history', async (t) => {
  const { store, runtime, project, original, archive, signIn, signOut } = await legacySessions(t);
  const { project: imported } = await importProjectZip(store, archive);
  assert.notEqual(imported.id, project.id);
  const [session] = await runtime.listSessions(imported.id);
  assert.equal(session.projectId, imported.id);
  assert.deepEqual(session.messages, original.messages);
  await assert.rejects(runtime.sendMessage(imported.id, session.id, { content: 'Next?' }), SessionProviderMismatchError);
  await signIn();
  assert.deepEqual(await runtime.listSessions(imported.id), []);
  assert.equal(await runtime.getSession(project.id, session.id), null);
  const fresh = await runtime.createSession(imported.id);
  const continued = await runtime.sendMessage(imported.id, fresh.id, { content: 'Next?' });
  assert.deepEqual(continued.messages.map(m => m.content), ['Next?', 'Cut to the station.']);
  await signOut();
  assert.equal(await runtime.getSession(imported.id, fresh.id), null);
  assert.deepEqual((await runtime.getSession(imported.id, session.id))?.messages, original.messages);
  assert.deepEqual((await runtime.getSession(project.id, session.id))?.messages, original.messages);
});

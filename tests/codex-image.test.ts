import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ProviderService } from '../server/providers/store.ts';
import { CODEX_IMAGE_MODEL, codexImageDescriptor } from '../shared/local-agent-models.ts';
import { evaluateCanvasNodeAvailability } from '../web/src/components/canvas/nodeModelAvailability.ts';
import { needsProviderSetupForNode } from '../web/src/utils/providerReadiness.ts';
import { createServer } from './fixtures/server.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';
import type { CanvasNode, LocalAgentInfo } from '../shared/types.ts';

const providerId = 'local-agent';
const model = CODEX_IMAGE_MODEL;

test('Codex image is opt-in, text-to-image only, with a distinct account quota label', () => {
  const cli: LocalAgentInfo = { id: 'codex', label: 'Codex', bin: 'codex', auth: 'ready', installed: true, supportsMcp: true, models: [] };
  assert.equal(codexImageDescriptor([]), undefined);
  assert.equal(codexImageDescriptor([{ ...cli, isCustom: true }]), undefined);
  assert.equal(codexImageDescriptor([{ ...cli, installed: false }]), undefined);
  assert.equal(codexImageDescriptor([{ ...cli, auth: 'missing' }])?.available, false);
  const descriptor = codexImageDescriptor([cli])!;
  assert.equal(descriptor.modality, 'image');
  assert.deepEqual(descriptor.supportedModes, ['text-to-image']);
  assert.match(descriptor.priceLabel!, /Codex/);
  assert.equal(descriptor.priceUsd, undefined);
  const node: CanvasNode = { id: 'img', type: 'image', position: { x: 0, y: 0 },
    data: { nodeType: 'image', label: 'Image', mode: 'text-to-image', status: 'idle', providerId, model } };
  const check = (agent: LocalAgentInfo) => evaluateCanvasNodeAvailability({
    node, models: [], providers: [], localAgents: [agent], accountStatus: null,
    modelsLoaded: true, modelWarnings: [], isZh: true, forExecution: true,
  });
  assert.equal(check(cli).ready, true);
  assert.equal(check({ ...cli, auth: 'missing' }).ready, false);
  assert.equal(needsProviderSetupForNode(node, null, [], true), false);
});

test('Codex provider uses only a fake app-server, accepts completed images and rejects unrelated paths or text', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-codex-image-'));
  const home = path.join(dir, 'home');
  const out = path.join(home, 'generated_images', 'mock-thread');
  await mkdir(out, { recursive: true });
  const saved = path.join(out, 'generated.png');
  const outside = path.join(dir, 'unrelated.png');
  const log = path.join(dir, 'calls.txt');
  await writeFile(saved, VALID_PNG_BUFFER);
  await writeFile(outside, VALID_PNG_BUFFER);
  // No invocation of a real CLI or access to user accounts, even on Windows.
  const script = path.join(dir, 'mock.cjs');
  const bin = process.platform === 'win32' ? path.join(dir, 'codex.cmd') : script;
  const original = { CODEX_BIN: process.env.CODEX_BIN, CODEX_HOME: process.env.CODEX_HOME };
  t.after(async () => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { force: true, recursive: true, maxRetries: 3 });
  });
  process.env.CODEX_HOME = home;
  process.env.CODEX_BIN = bin;
  if (bin !== script) await writeFile(bin, '@echo off\r\n"' + process.execPath + '" "%~dp0mock.cjs" %*\r\n');
  await writeFile(script, `#!/usr/bin/env node
const fs=require('node:fs'), log=${JSON.stringify(log)};
const emit=msg=>console.log(JSON.stringify(msg));
if(process.argv[2]!=='app-server') process.exit(1);
const notify=(method,params)=>emit({method,params});
require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
  const {id,method,params:p}=JSON.parse(line);
  if(method==='thread/start'){
    if(!p.ephemeral || p.sandbox!=='read-only'||p.approvalPolicy!=='never'||process.env.OPENTV_MCP_URL)process.exit(2);
    return emit({id,result:{thread:{id:'mock-thread'}}});
  }
  emit({id,result:{}});
  if(method!=='turn/start')return;
  fs.appendFileSync(log,'1');
  const text=p.input[0].text;
  const item={id:'1',type:'imageGeneration',status:'completed',failure:null};
  if(text.includes('FILE_OK'))item.savedPath=${JSON.stringify(saved)};
  else if(text.includes('OUTSIDE'))item.savedPath=${JSON.stringify(outside)};
  else if(text.includes('BAD_DATA'))item.result='ZmFrZQ==';
  else if(text.includes('TEXT_ONLY'))Object.assign(item,{type:'agentMessage',text:${JSON.stringify(outside)}});
  else if(text.includes('LOGIN'))return notify('turn/completed',{turn:{status:'failed',error:{message:'Not logged in'}}});
  else if(text.includes('9:16'))item.result=${JSON.stringify(VALID_PNG_BUFFER.toString('base64'))};
  notify('item/completed',{threadId:'mock-thread',item});
  notify('turn/completed',{turn:{status:'completed'}});
});
`);
  await chmod(script, 0o700);
  const service = new ProviderService(path.join(dir, 'config.json'));
  const req = { model, providerId, aspectRatio: '9:16', prompt: 'test', mode: 'text-to-image', signal: AbortSignal.timeout(25000) };
  const binding = await service.resolveNodeModelBinding({ nodeType: 'image', model, providerId });
  assert.equal(binding.model, model);
  assert.equal(binding.providerId, providerId);
  const result = await service.generateImage(req);
  assert.equal(result.modelId, model);
  assert.equal(result.providerId, providerId);
  assert.equal(result.outputs[0].mimeType, 'image/png');
  assert.deepEqual(result.outputs[0].buffer, VALID_PNG_BUFFER);
  const file = await service.generateImage({ ...req, prompt: 'FILE_OK', requiredProviderId: providerId });
  assert.deepEqual(file.outputs[0].buffer, VALID_PNG_BUFFER);
  for (const prompt of ['OUTSIDE', 'TEXT_ONLY', 'BAD_DATA']) {
    await assert.rejects(service.generateImage({ ...req, prompt }), /Codex/);
  }
  await assert.rejects(service.generateImage({ ...req, prompt: 'LOGIN' }), /登录/);
  await assert.rejects(service.generateImage({ ...req, referenceImages: [VALID_PNG_BUFFER] }), /文生图/);
  await assert.rejects(service.generateImage({ ...req, requiredProviderId: 'atlascloud' }), /Codex/);
  await assert.rejects(service.generateImage({ ...req, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(await readFile(log, 'utf8'), '111111');
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No external requests in this test'); });
  await writeFile(service.configPath, JSON.stringify({ providers: [] }));
  const handle = await createServer({ projectsDir: path.join(dir, 'projects'), configPath: service.configPath,
    templatesPath: path.join(dir, 'templates.json'), enableWatcher: false });
  try {
    const { project, canvas } = await handle.store.createProject({ name: 'Mock Codex image' });
    const node: CanvasNode = {
      id: 'frame', type: 'image', position: { x: 0, y: 0 },
      data: { label: 'Image', nodeType: 'image', status: 'idle', model, providerId,
        mode: 'text-to-image', prompt: 'test', aspectRatio: '9:16', resolution: '1K' },
    };
    await handle.store.updateCanvas(project.id, canvas.id, { nodes: [node] });
    const url = '/api/projects/' + project.id + '/canvases/' + canvas.id + '/nodes/frame/run?wait=1';
    const response = await handle.app.request(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(response.status, 200, (await response.text()).slice(0, 512));
    const saved = (await handle.store.getCanvas(project.id, canvas.id)).nodes[0].data;
    assert.equal(saved.status, 'completed');
    assert.equal(saved.model, model);
    assert.equal(saved.outputAssets?.[0].kind, 'image');
    assert.doesNotMatch(JSON.stringify(saved), /generated_images|data:image|mock-thread/);
    assert.equal(await readFile(log, 'utf8'), '1111111');
  } finally {
    await handle.close();
  }
});

import { nativeStrings } from '../src/i18n.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

export function testStartupLocale(desktopFixture) {
  for (const [scenario, systemLocale, config, expected] of [
    ['existing installation without a language keeps Chinese on an English OS', 'en-US', { settings: { theme: 'light' } }, 'zh-CN'],
    ['new installation on an English OS chooses English', 'en-US', null, 'en-US'],
    ['new installation on a Chinese OS chooses Chinese', 'zh-Hant', null, 'zh-CN'],
    ['explicit English survives an upgrade on a Chinese OS', 'zh-CN', { settings: { locale: 'en-US' } }, 'en-US'],
    ['unsupported system language falls back to English', 'fr-FR', null, 'en-US'],
    ['invalid locale in existing config keeps Chinese', 'fr-FR', { settings: { locale: 'invalid' } }, 'zh-CN'],
    ['existing empty settings keep Chinese', 'ko_KR', { settings: {} }, 'zh-CN'],
    ['old language field survives an upgrade', 'zh-CN', { preferences: { language: 'ko' } }, 'ko-KR'],
    ['canonical preference overrides the old locale field', 'zh-CN', { locale: 'ja', settings: { locale: 'en-US' } }, 'en-US'],
    ['an explicit system choice still follows the OS', 'ja-JP', { settings: { locale: 'system' } }, 'ja-JP'],
  ]) {
    test(scenario, async t => {
      const f = await desktopFixture(t, 'linux', false, 'silent', {}, null, { config, systemLocale });
      assert.ok(decodeURIComponent(f.splashes[0]).includes(nativeStrings[expected].starting));
      assert.deepEqual([...f.window.arguments], ['--opentv-startup-locale=' + expected, ...(config ? [] : ['--opentv-resume-locale'])]);
      const file = path.join(f.home, 'config.json');
      if (config) assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), config);
      else assert.equal(existsSync(file), false);
    });
  }

  test('Electron profile data alone preserves the previous default on upgrade', async t => {
    const f = await desktopFixture(t, 'win32', false, 'silent', {}, null, { config: null });
    assert.ok(decodeURIComponent(f.splashes[0]).includes(nativeStrings['zh-CN'].starting));
    assert.ok(f.menu.some(item => item.label === '编辑'));
  });

  for (const testApi of [false, true]) {
    test('old local storage alone identifies an upgrade before choosing a port (testApi=' + testApi + ')', async t => {
      const previousHome = await mkdtemp(path.join(os.tmpdir(), 'opentv-storage-'));
      t.after(() => rm(previousHome, { recursive: true, force: true }));
      const profile = path.join(previousHome, 'appData', testApi ? 'OpenTV Test' : 'OpenTV');
      const session = testApi ? path.join(profile, 'Partitions', 'opentv-candidate-test') : profile;
      await mkdir(path.join(session, 'Local Storage'), { recursive: true });
      const f = await desktopFixture(t, 'linux', false, 'silent', {}, null, { config: null, previousHome, testApi });
      assert.deepEqual([...f.window.arguments], ['--opentv-startup-locale=zh-CN']);
    });
  }

  test('fresh window arguments preserve the pin on a same-process renderer reload', async t => {
    const f = await desktopFixture(t, 'linux', false, 'silent', {}, null, { config: null });
    assert.deepEqual([...f.window.arguments], ['--opentv-startup-locale=en-US', '--opentv-resume-locale']);
  });

  test('first launch keeps its concrete language after an interrupted startup and OS change', async t => {
    const f = await desktopFixture(t, 'linux', false, 'silent', {}, null, { config: null });
    const again = await desktopFixture(t, 'linux', true, 'silent', {}, null, { config: null, previousHome: f.home });
    assert.ok(decodeURIComponent(again.splashes[0]).includes('Starting…'));
    assert.deepEqual([...again.window.arguments], ['--opentv-startup-locale=en-US', '--opentv-resume-locale']);
  });

  test('an unrelated config write cannot erase a pending first language', async t => {
    const f = await desktopFixture(t, 'linux', false, 'silent', {}, null, { config: null });
    const again = await desktopFixture(t, 'linux', true, 'silent', {}, null, {
      config: { settings: { theme: 'light' } }, previousHome: f.home,
    });
    assert.ok(decodeURIComponent(again.splashes[0]).includes('Starting…'));
  });

  test('the deferred uploader resolves the imported project and escapes both path segments', async () => {
    const { importedCanvasRoute } = await import('../src/import-bundle.ts');
    const project = { id: 'a/b', activeCanvasId: 'c d' };
    assert.equal(importedCanvasRoute({ project, canvas: { id: 'e/f' } }), '/projects/a%2Fb/canvas/e%2Ff');
    assert.equal(importedCanvasRoute({ project }), '/projects/a%2Fb/canvas/c%20d');
    assert.equal(importedCanvasRoute({ project: { id: 'p' } }), '/projects/p/canvas');
    assert.equal(importedCanvasRoute({}), undefined);
  });

  test('bundle loading waits for a file and reports a missing chunk in the selected language', async t => {
    let attempts = 0;
    const uploaded = [];
    const { importedCanvasRoute } = await import('../src/import-bundle.ts');
    const modules = {
      get ['./import-bundle.ts']() {
        if (++attempts === 1) throw new Error('chunk unavailable');
        return {
          importedCanvasRoute,
          async uploadBundle(origin, file) {
            uploaded.push([origin, file]);
            return { project: { id: 'p' } };
          },
        };
      },
    };
    const f = await desktopFixture(t, 'darwin', false, 'silent', {}, 'ja-JP', { modules });
    assert.equal(attempts, 0);
    const file = path.join(f.home, '项目 1.opendesign-tv.zip');
    await writeFile(file, 'fixture');
    const open = () => f.app.emit('open-file', { preventDefault() {} }, file);
    open();
    open();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    assert.deepEqual(f.errors, [nativeStrings['ja-JP'].importFailed('Error: chunk unavailable')]);
    assert.deepEqual(uploaded, [['http://localhost', file]]);
    assert.equal(f.navigations.at(-1), 'http://localhost/projects/p/canvas');
  });

  test('the splash follows the native locale before the workspace loads', async t => {
    for (const [locale, text] of [['en-US', 'Starting…'], ['zh-CN', '正在启动…'], ['ja-JP', '起動中…'], ['ko-KR', '시작 중…']]) {
      const { splashes } = await desktopFixture(t, 'linux', false, 'silent', {}, locale);
      assert.ok(decodeURIComponent(splashes[0]).includes(text));
    }
  });
}

import { CURRENT_MAC_HELPER, LEGACY_MAC_HELPERS, BRAND } from '../../shared/brand.ts';
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { resolveSidecarRuntimeBinary } from '../src/sidecar.ts';

test('the sidecar uses the current Helper under either installed bundle name', () => {
  for (const bundle of [...BRAND.legacy.macBundleNames, 'Renamed.app']) {
    const contents = path.resolve(bundle, 'Contents');
    const execPath = path.join(contents, 'MacOS', 'OpenTV');
    const helper = name => path.join(contents, 'Frameworks', name + '.app', 'Contents', 'MacOS', name);
    const resolve = paths => resolveSidecarRuntimeBinary({
      platform: 'darwin', execPath, env: {}, exists: candidate => paths.includes(candidate),
    });
    for (const legacy of LEGACY_MAC_HELPERS) {
      assert.equal(resolve([helper(legacy), helper(CURRENT_MAC_HELPER)]), helper(CURRENT_MAC_HELPER));
      assert.equal(resolve([helper(legacy)]), helper(legacy));
    }
  }
});

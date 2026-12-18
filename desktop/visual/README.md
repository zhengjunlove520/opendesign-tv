# Renderer screenshots and contract checks

The second Linux browser shard compares the built standalone renderer with the
checked-in PNGs. CI caches the Chromium headless shell separately from the
full-browser fallback, keyed by OS, architecture and the desktop lockfile's
Playwright version. The pinned shell uses a 1280 × 800
viewport, English locale, UTC, a fixed clock and synthetic API responses.
Unknown API requests fail the test. External requests are blocked. The About
version is masked. The comparison allows 0.1% different pixels at a per-pixel
threshold of 0.15. A missing baseline fails too.

From the repository root on Linux, install the root and desktop lockfiles, then run

```sh
npm run build
cd desktop
node_modules/.bin/playwright install --only-shell chromium
node_modules/.bin/playwright test -c visual/playwright.config.mjs
```

Review the expected, actual and diff PNGs in `.e2e-artifacts/visual` at the
repository root or in the failed browser job's diagnostics artifact. For an
intentional change, rerun the last command with `-g 'about' --update-snapshots`
(substitute the affected page), inspect the new image and commit it alongside
the UI change. Keep the Mac and Windows packaged smoke captures separate.

CI runs on Ubuntu 24.04. If local font rendering differs, open the failed
GitHub Actions run for the exact commit and download `browser-2-<attempt>`
within seven days. In the extracted `visual/` directory, compare the affected
page's `*-expected.png`, `*-actual.png` and `*-diff.png`. After confirming
the intended change, copy just that actual PNG over the matching file in
`desktop/visual/baselines/`, dropping the `-actual` suffix. Check that the
next CI run passes on the updated baseline.

## Wire contracts

From the repository root, run `npm --prefix desktop run test:updates` to exercise
the real preload, main and permission guide with in-memory Electron IPC. Update
the independent cases in `desktop/scripts/ipc-contract.test.mjs` when the bridge
changes. Preserve the stable and candidate build distinction.

Run `node --test tests/http-contract.test.ts` for the Hono route inventory and
representative JSON requests on both API prefixes. For intentional route
changes run `node --test --test-update-snapshots tests/http-contract.test.ts`
and review the snapshot diff for lost aliases or changed methods. Extend the
response assertions when clients rely on new fields. The snapshot covers
methods and paths, while payload checks cover selected client operations.

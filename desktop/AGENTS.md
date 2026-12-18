# desktop/AGENTS.md

Electron shell for OpenTV. It spawns `server/index.ts`, bundled as the
sidecar, on `127.0.0.1`. Root [AGENTS.md](../AGENTS.md) still applies. Read
[README.md](README.md) before changing networking, updates, storage or signing.

## Dependencies and checks

`desktop/` has its own `package-lock.json`. Install it separately and run the
same checks as CI's desktop step:

```bash
npm --prefix desktop ci --ignore-scripts
npm --prefix desktop run typecheck
npm --prefix desktop run test:updates
npm --prefix desktop run test:tools
node --experimental-strip-types --test desktop/scripts/startup.test.mjs
npm run build    # if web/dist is missing
(cd desktop && node scripts/build.mjs && node scripts/smoke-main.mjs && node --experimental-strip-types scripts/check-budgets.mjs)
```

`smoke-main.mjs` evaluates the bundled main process with a stubbed Electron, so
it opens no window. The `dev`, `pack:*` and `test:e2e` scripts launch Electron
or build installers.

## Main process startup budget

- `mainStartup` in [scripts/budgets.cjs](scripts/budgets.cjs) caps the bootstrap,
  main module and their static imports at 210,000 bytes. The baseline in
  [README.md](README.md#startup-budgets) leaves only a few KB of headroom.
- Anything reachable by a static `import` from `src/bootstrap.ts` or `src/main.ts`
  counts. Load features the first window does not need, such as diagnostics
  export or installer checks, with `await import()` at the point of use.
- Measure both builds when the change reaches the main process or sidecar:
  run the build and `check-budgets.mjs` above once as is and once with
  `OPENTV_API_ENV=test`. Test builds also require `OPENTV_TEST_ENDPOINTS`; use
  the `.example.invalid` placeholders from
  [README.md](README.md#api-environment) for a local measurement. Report both
  `mainStartup` values in the PR.
- A budget increase needs the new baseline in `desktop/README.md` and a reason
  in the PR. Do not raise a limit to make a change fit.
- Bundle checks do not prove the app starts. When the main process, preload,
  sidecar spawn, `electron-builder.yml` or native dependencies change, build with
  `npm --prefix desktop run pack:dir` and launch the packaged app once, or list
  that launch as untested in the PR so a reviewer can run it on macOS or Windows.

## Common mistakes

- **Identity.** Keep the `opendesign-tv://` protocol, app IDs, the `OpenTV` and
  `OpenTV Test` Electron profiles, keychain service names, `~/.opentv` data
  directories and R2 update paths. Installed builds and the updater depend on them.
- **Test channel isolation.** Candidate and test-channel builds use their own
  home, profile, logs and keychain service. See `resolveIsolatedDesktopHome` in
  [../server/config-path.ts](../server/config-path.ts). Never point test-channel
  code at the stable profile, `~/.opentv/config.json` or the stable keychain service.
- **Paths.** Users install under paths with spaces and non-ASCII characters, and
  Windows uses `\` separators and `USERPROFILE`. Use `path.join`, pass arguments
  as arrays to `spawn`, and never build shell command strings.
- **Proxies and certificates.** Corporate networks rely on the proxy and extra CA
  handling in `src/proxy-env.ts` and `src/extra-ca.ts`. Keep new network calls on
  those paths.
- **Upgrades.** Users update from earlier releases with existing profiles and
  settings. Startup does not migrate files, so new code must read the formats
  earlier releases wrote or fall back safely. Add a test with the old shape.
- **Release work.** Do not sign, notarize, publish, upload to R2 or trigger the
  release workflows from a change. Code owners review `src/`, `scripts/` and
  `electron-builder.yml`.

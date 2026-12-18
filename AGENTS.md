# AGENTS.md

Repository guidance for coding agents working in `nexu-io/opentv`. Read the product
name from `shared/brand.json`. Directory guides add rules for their own trees and
load automatically in tools that read nested `AGENTS.md` files:

- [desktop/AGENTS.md](desktop/AGENTS.md) — Electron main process, sidecar, packaging and startup budgets.
- [server/AGENTS.md](server/AGENTS.md) — Hono API, MCP, providers and test isolation from the user's home.
- [web/AGENTS.md](web/AGENTS.md) — React UI, i18n, API client and bundle budgets.
- [REVIEW.md](REVIEW.md) — what reviewers, human or AI, check first on a pull request.

## Architecture

- **Runtime**: Node `>= 22.19.0` running TypeScript directly via `--experimental-strip-types`. Keep `shared/`, `server/`, `mcp/`, and `tests/` strictly `erasableSyntaxOnly`-compatible (no TS `enum` or constructor parameter properties).
- **Layers**:
  - `shared/` — pure TS types, model/material presets, and tracking config/sanitization helpers (zero Node-only imports).
  - `server/` — Hono local API server, project store, workflow executor, media/FFmpeg wrapper, providers, and Streamable HTTP MCP (`/mcp`).
  - `mcp/index.ts` — standalone stdio MCP server (`stdout` must remain strictly JSON-RPC only).
  - `web/` — React 19 + Vite + Zustand + `react-router` v7 (HTML5 History routing, lazy pages/modals, split vendor chunks).
  - `desktop/` — Electron shell spawning `server/index.ts` as a local `127.0.0.1` sidecar. It has its own `package-lock.json`.
  - `packages/opentv/` — mounted OpenDesign product wrapper with its own `package-lock.json`.
- **Do not change identifiers that installed users depend on**: the `opendesign-tv://` protocol, `.opendesign-tv.zip` exports, desktop app IDs, data directories, keychain service names and R2 paths.

## Verification

Run the narrowest checks that cover the change, then the matching CI job's set.
`npm ci --include=optional` installs the root; desktop and the product package
need their own `npm --prefix <dir> ci`.

```bash
node scripts/precommit.mjs                 # about 3 s: staged JSON, conflict markers, harness quick verify
npm run verify                             # harness: changed-file lint, size and suppression ratchets
npm run typecheck                          # server and web
npm run lint:ui && npm run lint:icons      # UI changes
npm run test:offline                       # every offline Node and browser test (CI's core set)
node --experimental-strip-types --test tests/<file>.test.ts   # one file while iterating
npm run build                              # web bundle; desktop and browser tests read web/dist
npm run templates:check                    # templates/
npm run skills:check                       # skills/
npm --prefix desktop run typecheck && npm --prefix desktop run test:tools   # desktop/, see desktop/AGENTS.md
npm --prefix packages/opentv run build     # web/ or shared/ changes that reach the mounted product
```

The pre-commit check is opt-in: `git config core.hooksPath .githooks`. It checks
the staged blobs for whitespace errors, conflict markers and JSON syntax, and
passes staged workflows to `actionlint` if it is on `PATH`. `od-harness verify
--quick`, and `od-harness agents docs` when agent guides change, read the working
tree, so stage everything before relying on them. CI also runs
a pinned `actionlint` on every workflow, configured by `.github/actionlint.yaml`.

Use offline fixtures and synthetic data in tests. Never call paid cloud APIs,
log in with a real account, or write into the real home directory from a test.

## Harness

Run `npm run verify` before committing. It checks changed JS/TS files against
`oxlint-suppressions.json` and compares size and suppression counts with
`origin/main`. New code must add no violations. Do not add suppressions unless
the PR description explains why. CI blocks baseline growth even with a rationale.

- `od/no-cjk-literal` — Add copy to the [translation dictionaries](web/src/i18n/) and render it through [`useI18n()`](web/src/store/useI18n.ts).
- `od/no-locale-branch` — Use one key such as `t.app.home` for every locale and let [`getTranslations`](web/src/i18n/index.ts) select the dictionary.
- `od/no-swallowed-catch` — Handle the error or throw a meaningful exception as in [`parseTestEndpoints`](shared/test-endpoints.ts).
- `od/no-process-env` — Accept an environment argument from the caller as in [`toolchainDirs`](server/toolchain.ts).
- `od/no-raw-fetch` — Add web requests to the [API client](web/src/api/client.ts) using [`apiFetch`](web/src/api/transport.ts).

## Tracert Tracking & Analytics

When adding, modifying, or reviewing any analytics / telemetry event in OpenTV, **always read [`docs/TRACKING.md`](docs/TRACKING.md) first** — it is the single source of truth for event names, properties, privacy boundaries, and verification.

### Entry Points

- Config, UTM & sanitization: [`shared/tracking-config.json`](shared/tracking-config.json), [`shared/tracking-config.ts`](shared/tracking-config.ts)
- Compile-time UI click & exposure registry (SSOT): [`shared/tracking-registry.ts`](shared/tracking-registry.ts) (`UI_CLICK_REGISTRY`, `UI_VIEW_REGISTRY`, auto `ui_tier` & `nav_target`)
- Server & MCP (`@powerformer/lens/plugins/tracert/node`): [`server/tracking.ts`](server/tracking.ts) (`OpenTvTracker`, `extractRequestTrackingContext`, `saveInstallationAttribution`)
- Web & Electron Renderer (`@powerformer/lens/web`): [`web/src/tracking/tracert.ts`](web/src/tracking/tracert.ts) (`trackUiClick`, `trackEvent`, `buildAttributedOutboundUrl`, `trackOutboundClick`; lazily loaded as `vendor-tracking`)
- Attributed outbound CTA component: [`web/src/components/common/AttributedOutboundLink.tsx`](web/src/components/common/AttributedOutboundLink.tsx)
- Regression & E2E tests: [`tests/tracert-tracking.test.ts`](tests/tracert-tracking.test.ts)

### Mandatory Rules for New Events

1. **Never import `@powerformer/lens` or `@powerformer/tracert` directly in pages, components, or route handlers.** Always emit through `web/src/tracking/tracert.ts` (browser/desktop) or `OpenTvTracker` (server/MCP) so consent revocation, `DNT`/`Sec-GPC`, `X-Tracert-*` cross-end session propagation, `product: 'opentv'` stamping, and property sanitization stay enforced.
2. **Choose the single authoritative emitter (no double-counting).**
   - Put UI intent events (`element_clicked`) at shared action choke points (e.g. `web/src/store/useAppStore.ts`) rather than duplicating across individual buttons.
   - Put terminal business facts (`work_created`, `*_finished`, `tool_call_finished`) on the Node server / MCP choke points (`server/index.ts`, `server/mcp/tools.ts`).
   - Do not manually emit `page_view` / `page_engagement` / `page_performance` — they are collected automatically by `pageViews({ mode: 'history' })` and `webPerformance({ softNavigation: true })`.
3. **Zero PII or user content.** Never include prompts, scripts, dialogue, API keys, tokens, emails, local absolute paths, or raw stderr/exception text. Use `classifyTrackingError()` for bounded `error_category` values and rely on `sanitizeTrackingProperties()` as defense-in-depth.
4. **Preserve fail-closed & test isolation.** Unconfigured `spmA`, `OPENTV_TELEMETRY=0`, `DO_NOT_TRACK=1`, corrupt `config.json`, failed `/api/settings` bootstrap, CI, and `node --test` child processes must never send network requests or write the tracking identity file beside the user config / `localStorage` / `sessionStorage` UTM keys. Never send test traffic to `prod`; test against a local mock collector in `tests/tracert-tracking.test.ts` or run manual checks with `OPENTV_TRACERT_ENV=test`.
5. **Use shared UTM & outbound conversion helpers.** Never hand-build raw `open-design.ai` / `go.open-design.ai` CTA URLs in `web/src` — always use `AttributedOutboundLink` or `buildOpenDesignOutboundUrl` with a whitelisted `OpenTvHookId` so `od_entry_id` joins with `element_clicked.entry_id` and degrades cleanly on opt-out/DNT. Never overwrite an existing `first_touch` `utm_source` in the tracking identity file on ordinary startup.
6. **Register UI events in `shared/tracking-registry.ts` and update docs/tests in the same PR.** Every new `element_clicked` or `element_viewed` `(area, element)` pair MUST be declared in [`shared/tracking-registry.ts`](shared/tracking-registry.ts) with an explicit `tier` (`core` / `navigation` / `utility`) and grouped under bounded `option_value` where appropriate. Whenever you add or change an event, `area`/`element`, `hook_id`, or property, update [`docs/TRACKING.md`](docs/TRACKING.md) and add/update assertions in [`tests/tracert-tracking.test.ts`](tests/tracert-tracking.test.ts).

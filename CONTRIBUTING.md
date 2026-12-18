# Contributing to OpenTV

Thank you for your interest in contributing to **OpenTV** (`nexu-io/opentv`)! Whether you are fixing a bug, adding a model provider, publishing a director skill or template, or polishing the UI, this guide covers everything you need to get started and pass CI smoothly.

Before opening an issue or pull request:
- Search [existing issues](https://github.com/nexu-io/opentv/issues) and open PRs first. Discuss larger architectural changes in an issue or on [Discord](https://discord.com/invite/M7NnHS9gNa) before investing heavy implementation time.
- Report security vulnerabilities privately via [SECURITY.md](SECURITY.md) rather than a public issue.
- Follow our [Code of Conduct](CODE_OF_CONDUCT.md).

---

## Prerequisites

- **Node.js `>= 22.19.0`** (CI runs Node 24) and **npm**
- **FFmpeg** & **ffprobe** on `PATH` (for offline media fixture tests, include standard audio encoders: `libmp3lame`, `libopus`, `aac`, `vorbis`, `flac`)
- **Google Chrome / Chromium** (optional locally; required for headless browser E2E tests — set `CHROME_PATH` if not installed in a default system location)

---

## Local Development

Fork the repository, clone your fork, and create a topic branch from the latest `main`:

```sh
git clone https://github.com/<your-handle>/opentv.git
cd opentv
git checkout -b fix/my-change
npm ci --include=optional
```

Copy `.env.example` if you need local overrides, then start the dev server:

```sh
# Run both the local Hono API server and Vite frontend concurrently
npm run dev

# Or run individual entry points
npm run dev:server   # Local API + Streamable HTTP MCP server
npm run dev:web      # Vite React 19 frontend
npm run mcp          # Standalone stdio MCP server
```

For Electron desktop packaging and development, see [desktop/README.md](desktop/README.md).

---

## Repository Map

| Path | Purpose |
| --- | --- |
| `shared/` | Pure TypeScript types, model/material presets, asset URL helpers, and tracking sanitization (**zero Node-only imports**) |
| `server/` | Hono local API server, project store, workflow executor, FFmpeg media pipeline, model providers, skills store, and HTTP MCP (`/mcp`) |
| `web/` | React 19 + Vite + Zustand + React Router v7 frontend, infinite canvas, Video Editor & 3D Director workbenches, and `en`/`zh` i18n |
| `mcp/` | Standalone stdio MCP server (`stdout` must remain strictly JSON-RPC) |
| `desktop/` | Electron desktop shell spawning `server/index.ts` as a local `127.0.0.1` sidecar |
| `packages/opentv/` | Mounted OpenDesign product wrapper package |
| `skills/` | Curated native agent skills and `catalog.json` (see [docs/SKILL_MARKETPLACE.md](docs/SKILL_MARKETPLACE.md)) |
| `templates/` | Starter project/workflow templates and index metadata |
| `tests/` | Offline unit, integration, and headless Chrome regression tests |

---

## Common Contribution Tracks

- **Bug fixes & features**: Add a focused regression test in `tests/` using offline fixtures and synthetic data (never call paid cloud APIs in CI tests).
- **Agent skills (`skills/`)**: Follow [docs/SKILL_MARKETPLACE.md](docs/SKILL_MARKETPLACE.md) and run `npm run skills:sync` and `npm run skills:check`.
- **Templates (`templates/`)**: Keep assets within storage limits, verify redistribution rights, and run `npm run templates:check`.
- **Model providers (`shared/`, `server/providers/`)**: Add unit coverage under `tests/` (including `tests/agent-models/` when touching model routing/selection).
- **UI & copy changes (`web/`)**:
  - Use icons exclusively from `open-design-ui/icons` (verified by `npm run lint:icons`).
  - Pass `npm run lint:ui` (`odui-lint --changed`) with zero errors.
  - Keep `web/src/i18n/en.ts` and `web/src/i18n/zh.ts` in sync.
- **Analytics / tracking changes**: Read [AGENTS.md](AGENTS.md) and [docs/TRACKING.md](docs/TRACKING.md) first, and update `tests/tracert-tracking.test.ts` in the same PR.

---

## Repository Guardrails (CI Gates)

CI enforces several strict rules on every PR — checking them locally avoids surprise failures:

1. **Node strip-types compatibility (`erasableSyntaxOnly`)**: `shared/`, `server/`, `mcp/`, and `tests/` execute directly under Node `--experimental-strip-types`. Do **not** use TypeScript `enum`, `namespace`, or constructor parameter properties (`constructor(private x: number)`).
2. **Storage & symlink limits (`npm run storage:check`)**:
   - Ordinary Git blobs must be **`<= 1 MiB`** across the entire PR commit history (even if deleted in a later commit). Use Git LFS or R2 for larger media/bundles.
   - Never commit `node_modules` directories/symlinks or symlinks pointing to host-specific absolute paths.
3. **Secret scanning (`gitleaks`)**: CI scans both the working tree and every commit in the PR range. Never commit API keys, tokens, credentials, real user emails, or private local file paths.
4. **Media & license hygiene**: Only commit assets and dependencies with clear redistribution rights compatible with Apache-2.0.

---

## Verification Before Opening a PR

Run the checks relevant to your changes (full offline suite recommended before ready-for-review):

```sh
# Core checks
npm run typecheck
npm run lint:icons
npm run lint:ui
npm run build

# Offline test suite (matches CI)
npm run test:offline
# Or run targeted tests while iterating:
node --experimental-strip-types --test tests/unit.test.ts

# Repository, template & skill guardrails
npm run storage:check
npm run templates:check
npm run skills:check
```

If you modified `desktop/` or `packages/opentv/`, also run:

```sh
# Desktop checks
npm --prefix desktop ci --no-audit --no-fund
npm --prefix desktop run typecheck
npm --prefix desktop run test:updates
npm --prefix desktop run test:tools

# Mounted product checks
npm --prefix packages/opentv ci --include=optional --no-audit --no-fund
npm --prefix packages/opentv run build
npm --prefix packages/opentv test
npm --prefix packages/opentv run check
```

---

## Pull Request Guidelines

- Keep PRs focused on a single problem or feature and target `main`.
- Write PR titles and descriptions in **English** so all community contributors and maintainers can review them easily.
- Fill out `.github/pull_request_template.md`: explain the **Why**, summarize **What changed**, list exact **Validation** results (and note any skipped checks), and attach sanitized before/after screenshots for UI changes.
- **AI-assisted contributions**: Using coding agents (Claude Code, Codex, Cursor, etc. — see [AGENTS.md](AGENTS.md)) is welcome, provided you understand every line you submit, verify it locally, and ensure no secrets or unverified assumptions enter the diff.
- Wait for review feedback and all required CI checks to pass on the latest commit before merging.

---

## License

By contributing to OpenTV, you agree that your contributions will be licensed under the [Apache License 2.0](LICENSE).

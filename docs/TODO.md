# OpenTV Roadmap & Implementation Checklist

## Stage A — Contracts, Dependencies & Docs (`@architect`)
- [x] Inspect Node v26 / OpenGame dependency patterns and lock lean dependencies in `package.json`
- [x] Configure `.gitignore`, `.env.example`, `.env.local` (gitignored), `tsconfig.json`, `tsconfig.server.json`
- [x] Define canonical data contracts in `shared/types.ts`
- [x] Define curated AtlasCloud / OpenDesign model catalog, pricing & aliases in `shared/model-presets.ts`
- [x] Define 6-tab Material Square presets in `shared/material-presets.ts`
- [x] Write `docs/PRODUCT_SPEC.md`, `docs/REFERENCES.md`, `docs/TODO.md`

## Stage B — Core Backend, Dual-Mode Providers & Media Engine (`@backend`, `@providers`)
- [x] Local-folder project store (`project.json`, `canvases/*.canvas.json`, `assets/*`, `sessions/*`, `.opentv.zip` export/import, `linkFolder`)
- [x] `fs.watch` project folder synchronization + SSE `EventBus`
- [x] FFmpeg & ffprobe wrapper (`probeMedia`, `stitchClips` with aspect normalization + TTS/BGM audio mixing + sequential voiceover alignment)
- [x] Topological DAG & single-node workflow executor (`text`, `script`, `director`, `image`, `video`, `audio`, `editor`)
- [x] Dual-mode provider gateway: OpenDesign `vela` login + AtlasCloud (`User-Agent: OpenTV/1.0`, 631+ live models) + Fal + WaveSpeed + OpenAI-compatible
- [x] Local CLI Agent discovery (`codex`, `agy`, `claude`, `opencode`, `gemini`, `cursor-agent`) + Built-in Native Agent with function calling + `@` mention resolution
- [x] Stage B Gate: Unit tests + Live AtlasCloud Text & Image tests pass (`@verifier`)

## Stage C — MCP, Skills, Electron Desktop & Web Studio (`@mcp-desktop`, `@frontend-shell`, `@frontend-canvas`)
- [x] Atomic MCP tools + 4 MCP resources over Stdio (`mcp/index.ts`) and Streamable HTTP (`/mcp`)
- [x] Agent Skills (`skills/opentv-director`, `skills/opentv-short-drama`, `skills/opentv-comic-drama`)
- [x] Electron Desktop sidecar & native folder picker (`desktop/`)
- [x] Dark/Light theme tokens, i18n (`zh` / `en`), `ProjectTabBar`, `CanvasSubBar`, `HomeShell`, `SettingsModal`, Modals
- [x] `@xyflow/react` infinite canvas, 7 rich nodes, `NodeParamDock`, 5 Left Drawers, `StoryboardView`, `AgentPanel`
- [x] Stage C Gate: `npm run typecheck`, `tsc -p desktop/tsconfig.json --noEmit`, `npm run build`, and MCP/Agent/FFmpeg tests pass (`@verifier`)

## Stage D — Real Drama End-to-End Cases & Browser Verification (`@verifier`)
- [x] E2E Case 1: 9:16 Short Drama (`examples/short-drama-neon-rain/`) with real AtlasCloud models (`deepseek-v4.1-flash`, `nano-banana-3`, `h3-developer`, `happywan`, `gemini-2.5-flash-tts`) + FFmpeg `final.mp4` (`720x1280`, `10.229s`) + cost comparison report (`$0.3383`, 76% video savings vs Seedance 2.5)
- [x] E2E Case 2: Motion Comic (`examples/comic-drama-cyber-changan/`) driven by real Local Codex CLI Agent + MCP/local project + `gpt-image-2.5-flare`, `nano-banana-3`, `h3`, `magi-2`, `gemini-2.5-flash-tts` + FFmpeg `final.mp4` (`1280x720`, `10.39s`, 52.8% video savings)
- [x] Real Chromium / Puppeteer automated E2E verification across Dark & Light themes, 900px & 1440px viewports, 0 console/page errors
- [x] Capture verified UI & drama screenshots into `docs/assets/`

## Stage E & v2 Release-Readiness — 8-Reference Parity (`SC-01`..`SC-12`) & Public Hygiene
- [x] Add Apache-2.0 `LICENSE`, `puppeteer-core` devDependency, and `test:e2e` / `test:scenarios` / `verify:release` scripts
- [x] Add `StoryEntity`, `ConsistencyLock`, `NodeTake`, `WorkflowTemplate`, `UsageAnalyticsSummary`, and extended AtlasCloud models (`veed/lipsync`, `sync/lipsync-v3`, `atlascloud/*-upscaler`, `happywan/video-extend`, `h3-fast/reference-to-video`, `flux-3/first-last-frame-to-video`)
- [x] Implement `TemplateStore` (4 built-in + custom templates), `extractProjectEntities`, `ConsistencyLock` prompt/ref injection, `NodeTake` history (`v1 / v2`), real `AbortController` job cancellation, `buildSrtFromShots` soft `mov_text` subtitle muxing, and `/api/analytics/usage`
- [x] Expand MCP to 22 atomic tools (`opentv_extract_entities`, `opentv_list_templates`, `opentv_instantiate_template`, `opentv_cancel_job`) + updated `skills/opentv-*/SKILL.md`
- [x] Implement 50-step Undo/Redo (`Cmd/Ctrl+Z`), A/B Branch Compare, `UsageView` (`积分与成本`), `CommunityView` One-Click Remix, Storyboard Consistency Lock + Visual Multi-Track Timeline + Inline Shot/Voice Controls
- [x] Verify both `codex` and `agy` local CLIs live + `tests/reference-scenarios.test.ts` (`SC-01`..`SC-12`) + `npm run verify:release` (zero personal home paths, zero secret leaks)
- [x] Finalize `README.md`, `README.zh-CN.md`, `docs/REFERENCES.md`, `docs/TEST_CASES.md`, and `docs/TODO.md`

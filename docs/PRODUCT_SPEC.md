# OpenTV Product Specification

> **OpenTV** is a local-first, Agent-native, open-source infinite-canvas studio for AI video, vertical short dramas (短剧), and motion comics (漫剧).

---

## 1. Product Vision & Design Principles

1. **Local-First Ownership**: Every project is a real directory on disk (`~/OpenTVProjects/<projectId>` or any user-linked local folder). Project data and Agent conversations live in local JSON and media files. Shared `.opentv.zip` bundles include project settings, canvases, prompts and assets. Agent conversations stay on the sender’s device.
2. **1/10-Cost Production Economics**: Curated access to high-efficiency multimodal models alongside flagship models — e.g. `minimax/h3-developer/image-to-video` ($0.015/s) and `alibaba/happywan/image-to-video` ($0.045/s) vs flagship `bytedance/seedance-2.5` ($0.125/s), plus `google/nano-banana-3` ($0.017/img) and `openai/gpt-image-2.5-flare` ($0.003/img) — cutting short-drama & motion-comic production cost by 5×–10×.
3. **Dual-Mode Model Gateway**:
   - **Login Mode (OpenDesign Cloud)**: Automatic detection and login via `@powerformer/vela-cli`, fetching live OpenDesign media models when signed in.
   - **BYOK / Non-Login Mode**: First-class support for AtlasCloud (600+ live models across LLM, Image, Video, TTS, SFX, Music), Fal, WaveSpeed, and custom OpenAI-compatible endpoints.
4. **Agent-Native & MCP-First**:
   - **Built-in OpenTV Agent** with native tool calling, streaming SSE output, and `@model` / `@node` / `@asset` / `@file` mention chips.
   - **Local CLI Agent Bridge**: Discover and run `codex`, `agy` (Antigravity), `claude`, `opencode`, or custom CLI agents directly inside the project folder with MCP wired in.
   - **MCP tools** including [OpenDesign sign-in and status](MCP.md) exposed over both Stdio (`npm run mcp`) and Streamable HTTP (`/mcp`).
5. **Infinite Canvas ↔ Storyboard Dual View**:
   - Node-graph DAG authoring (`@xyflow/react`) with 7 node types (`text`, `script`, `image`, `video`, `director`, `editor`, `audio`), Material Square 6-tab presets, and a contextual floating Parameter Dock.
   - One-click switch to **Storyboard Mode** for shot-by-shot review, asset filtering, and deterministic **FFmpeg** stitching into playable `final.mp4`.

---

## 2. Project Folder Layout

```text
<projectRoot>/
├── project.json                  # ProjectMetadata (name, kind, aspectRatio, canvases[], totalCostUsd)
├── canvases/
│   ├── canvas-1.canvas.json      # CanvasDocument (nodes, edges, viewport)
│   └── canvas-2.canvas.json
├── assets/
│   ├── characters/               # Character reference sheets
│   ├── images/                   # Generated or uploaded keyframes / comic panels
│   ├── videos/                   # Generated shot clips & final stitched MP4s
│   ├── audio/                    # TTS dialogue, SFX, BGM stems
│   └── scripts/                  # Scripts, shotlists, SRT subtitles
├── sessions/                     # Legacy conversations and adaptation or remake data
└── agent/sessions/               # New and continued conversations
```

Project downloads and MCP exports exclude Agent conversations from both directories. They retain the adaptation snapshot and editable remake storyboard when present. OpenTV can still import conversations from older ZIPs. Opening a legacy conversation leaves the original file unchanged. When both copies exist, the runtime and explicit local backups prefer the current copy in `agent/sessions/`.

---

## 3. Core Node Types & DAG Execution

| Node Type | Role | Upstream Inputs | Outputs |
| --- | --- | --- | --- |
| `text` | Story premise, style bible, prompt snippet | Optional `text` | Prompt text |
| `script` | Structured shotlist (`ScriptShot[]`) | `text` / `director` | Shot list + dialogue |
| `director` | AI Director LLM that breaks a premise into shots & auto-wires canvas nodes | `text` / `script` | `ScriptShot[]` + spawned `image`/`video`/`audio`/`editor` nodes |
| `image` | Text-to-image or image-to-image / edit keyframe | `text`, `script`, reference `image` | Local PNG/JPG asset (`AssetRef`) |
| `video` | Text-to-video, I2V, first/last frame, or ref2v clip | `text`/`script`, 1st frame `image`, optional `end_frame` / `reference` images | Local MP4 clip (`AssetRef`) |
| `audio` | Character TTS dialogue, SFX, or BGM | `text`/`script` | Local MP3/WAV audio (`AssetRef`) |
| `editor` | FFmpeg timeline stitcher normalizing aspect ratio, mixing TTS + BGM, and exporting final MP4 | Multiple `video` clips + `audio` tracks | Final playable `MP4` (`category: 'final'`) |

---

## 4. UI Architecture (Web & Electron Desktop)

1. **Row 1 — Project Browser Tab Bar (`ProjectTabBar`)**: Home button, multi-project tabs with close (`×`), `+` New/Open Project, Dark/Light theme toggle, Feedback.
2. **Home Dashboard (`HomeShell`)**:
   - Left Nav (`首页`, `项目`, `资产`, `插件扩展`, `学院`, `创作精选`, `创作者挑战赛`, `积分与成本`, `会员中心`, User Avatar).
   - Center Home: Dismissible 1/10-cost announcement banner, `+ 新建画布创作` & `导入本地文件创作` cards, central **Agent Creation Composer** with 4 quick-start pills, searchable 4-column `最近项目` grid.
3. **Project Workspace**:
   - **Row 2 (`CanvasSubBar`)**: Inline-editable project title, multi-canvas tabs (`画布 1`, `+`), sync status badge, active jobs pill, `1/10价模型` indicator, live cost counter, `分享项目包`, `导出成片`.
   - **Left Tool Rail & Drawers**: `节点列表`, `素材广场` (`角色`, `风格`, `配色`, `构图`, `节奏`, `相机`), `资产库`, `添加节点`, `全部功能`, plus `设置`, `快捷键`, `?`.
   - **Center Canvas / Storyboard**: Empty-canvas 4-card onboarding, interactive DAG nodes, floating `NodeParamDock`, bottom-left toolbar with `节点画布 ↔ 故事板` switcher, and `StoryboardView`.
   - **Right / Floating Agent Panel**: Multi-session switcher, Agent & Model selectors, `@` mention autocomplete (`@model`, `@node`, `@asset`), streaming tool-call execution cards, and dock/floating/collapse modes.
4. **Electron Desktop Shell (`desktop/`)**: Sidecar process launching `server/index.ts` on loopback with native `hiddenInset` titlebar and OS folder picker IPC.

---

## 5. HTTP API & MCP Surface

- `GET /api/health` — Server status, version, ffmpeg/ffprobe availability.
- `GET /api/events` — Server-Sent Events stream (`canvas:updated`, `node:updated`, `job:progress`, `assets:updated`, `agent:delta`, `agent:tool`, `agent:done`).
- `GET/POST /api/projects`, `POST /api/projects/link`, `POST /api/projects/import`, `POST /api/projects/:id/export`.
- `GET/POST/PUT/DELETE /api/projects/:id/canvases[/:cid]`.
- `GET/POST /api/projects/:id/assets`, `GET /api/projects/:id/assets/file?path=...` (with Range support).
- `POST /api/projects/:id/canvases/:cid/run` & `POST /api/projects/:id/canvases/:cid/nodes/:nid/run` & `POST /api/projects/:id/canvases/:cid/stitch`.
- `GET/POST /api/providers`, `POST /api/providers/:id/test`, `GET /api/models`, `GET /api/account/status`, `POST /api/account/login`.
- `GET /api/agents`, `GET/POST /api/projects/:id/agent/sessions`, `POST /api/projects/:id/agent/sessions/:sid/messages`.
- `GET /api/mcp/config` & `POST /mcp` (Streamable HTTP JSON-RPC 2.0).

Long operations such as project import/export, asset upload, canvas and node runs, stitching, and agent messages return HTTP 202 with `{ jobId, job }`. Poll `GET /api/jobs/:jobId?projectId=:id` using the returned `job.projectId` (including for imports) and read `result` on completion. For exports, fetch `result.downloadUrl` to download the ZIP. Callers that need the final response directly can append `?wait=1` to the operation URL, for example `GET /api/projects/:id/export?wait=1` for the ZIP.

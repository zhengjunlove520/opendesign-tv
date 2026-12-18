# Local MiniMax H3

Open **Settings → Local H3** to detect an existing service, start setup, cancel a download or retry it. The desktop sidecar uses its own Node runtime. No system Node, Python package manager or compiler is required for desktop setup.

| Platform | Setup |
| --- | --- |
| Windows x64 with NVIDIA RTX 30 series or later, 8 GB VRAM or more | Launch Local H3. OpenTV downloads FreeVideo to `~/.opentv/local-h3/FreeVideo.exe`. In FreeVideo choose a ComfyUI folder and **Install & launch**. Rescan and connect if startup takes over 45 seconds. |
| Signed Apple Silicon desktop, macOS 15+, 24 GB unified memory or more | Choose a folder on an internal or external SSD containing (or intended to contain) `FL2VA/`. Allow 140 GiB including cached files. Start setup to verify existing files and download missing or damaged files. |
| Linux or a separately installed runtime | Start FreeVideo or ComfyUI on loopback port 8188, or SGLang on 30000 or 8000, then rescan and connect. |
| Low-VRAM Vulkan GPU (4 GB RAM + 6 GB VRAM: NVIDIA 20/30/40 series, AMD Radeon, Intel Arc) | Run `bash scripts/local-h3/setup-h3.sh --engine h3-ncnn [--mirror cn]` (or download the portable ZIP from [nihui/h3-ncnn-vulkan](https://github.com/nihui/h3-ncnn-vulkan/releases) + weights from `nihui-szyl/h3-ncnn` / ModelScope `nihuisyzl/h3-ncnn`), then rescan and connect. No Python, CUDA, or FFmpeg required. |

FreeVideo manages its own ComfyUI installation, models, updates and offline packs. Cancelling OpenTV setup after FreeVideo opens stops the readiness check. Use FreeVideo to manage its downloads. Stop local H3 or quit OpenTV to close a FreeVideo process launched by this desktop session. Separately launched services stay running. The h3.c installer only manages FL2VA. Ref2VA and FreeVideo model packs are separate.

Windows setup checks the pinned release size, SHA-256 and Windows Authenticode trust with the pinned FlashML LLC leaf certificate on each launch. OpenTV uses Windows PowerShell only for a fixed read-only signature query with no policy override. A blocked trust probe fails closed. OpenTV never searches the Desktop for programs to execute.

Downloads are streamed into sibling partial files. After cancellation select the same folder and retry. A server that ignores Range restarts that file. A digest failure discards the bad partial. Existing versions remain until a verified replacement is ready. After stopping setup, remove only unwanted `.part` or `.part.exe` files to discard partial downloads. Avoid deleting shared model folders.

## Interfaces

- `POST /api/local-h3/start` accepts `engine` (auto, freevideo, comfyui, h3c or h3-ncnn), optional `port`, `mirror` (default or cn) and an optional absolute `modelFolder` for h3.c / h3-ncnn. `cn` tries hf-mirror.com before Hugging Face with identical pins.
- `GET /api/local-h3/logs` returns live progress and the current session log. `POST /api/local-h3/cancel` cancels that process's setup. `POST /api/local-h3/stop` stops an owned FreeVideo process when the log response reports `managed: true`.
- MCP `opentv_local_h3_status` accepts `action` values `status`, `start` and `cancel`. Use the same server process for cancellation.
- Provider writes use the active sidecar configuration and the shared provider file lock. The source-tree registrar respects `--config`, `OPENTV_CONFIG_PATH` and `OPENTV_API_ENV=test`.

## Updating pins

- Review [FreeVideo releases](https://github.com/FlashML-org/FreeVideo/releases) and update the version, URL, byte count, release digest and SHA-256 of the DER signer certificate together in `server/providers/h3-freevideo.ts`. Confirm a valid Authenticode chain on Windows.
- `fl2va.json` records the [MiniMaxAI/MiniMax-H3](https://huggingface.co/MiniMaxAI/MiniMax-H3) revision, exact file sizes and SHA-256 digests. Use the Hugging Face model API with `blobs=true` for LFS digests. For small JSON files check the Git blob ID against that revision and hash the bytes. No upstream Python files are installed. Model use is subject to the upstream license.
- Mac packaging builds [antirez/h3.c](https://github.com/antirez/h3.c) from the pinned, hash-checked archive in `desktop/scripts/build-h3.mjs`. The bundle includes the Metal shader, MIT license and third-party BSD notice. The helper uses OpenTV's OpenH264 FFmpeg and must be signed by the app's team. Update the source-tree build revision in `setup-h3.sh` at the same time.
- The optional developer scripts require a source checkout, dependencies and Node 22.19+. `bash scripts/local-h3/setup-h3.sh --engine h3c --build-only` also requires the Apple SDK and build tools. `--offline-dir` validates an existing model without downloading. The desktop package excludes these scripts.

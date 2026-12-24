# GPU mode (Low-VRAM / No-VRAM UI)

Local LLMs (llama.cpp, vLLM, Ollama) share the GPU with the browser showing
the control UI. Every MB the browser's GPU process holds is model context lost.

**Settings › Appearance › GPU mode** (also: the GPU chip in the topbar / Simple
sidebar, `Ctrl/Cmd+Shift+G` cycles):

| Mode | What changes |
|---|---|
| `auto` (default) | `low` while the gateway reports a local model on the GPU, `full` otherwise. A "Low-VRAM · local LLM running" chip offers **Use full** (lasts until the model stops). |
| `full` | Everything on. |
| `low` | No WebGL backgrounds (lightning, terminal matrix), static SVG world map (no PIXI), 3D mesh off, no backdrop-filter blur (solid translucent fills), CSS animations off, rAF capped ~20 fps, autoplay video paused, no `will-change`. |
| `none` | `low` + no WebGL contexts at all (existing ones released via `WEBGL_lose_context`), CPU-backed 2D canvases (`willReadFrequently`), no filters / blend modes, rAF ~8 fps. |

The resolved mode is on `<html data-gpu-mode="full|low|none">` (plus the legacy
`low-power` class for low/none). Code: `ui/src/ui/perf/gpu-mode.ts`.

**Gateway signal:** `localRuntimes.gpuActivity` (RPC + broadcast event on change,
15 s poll) — `src/local-runtimes/gpu-activity.ts`. Read-only probes: llama.cpp
`:8090/:8091/health` (200 active, 503 loading), vLLM `:8010/health`, Ollama
`GET /api/ps` (`size_vram > 0`), `nvidia-smi --query-compute-apps` (LLM server
processes ≥ 256 MB), and the runtime manager's in-flight swap. Extra endpoints:
`INFINIBOT_LOCAL_LLM_PROBE_URLS=http://host:port/health,...`.

**Desktop app:** the renderer reports its preference to the main process
(`electron/gpu-mode.js`, `userData/gpu-mode.json`). `low`/`none` launches call
`app.disableHardwareAcceleration()` before `ready`; Appearance shows
**Restart app** when the running process doesn't match. `INFINIBOT_GPU_MODE`
overrides for support.

## Measured (2026-11-05, RTX 5090, headless Chrome on ANGLE/Vulkan)

`node --import tsx scripts/measure-gpu-mode-vram.mts --width 3840 --height 2160`
(browser GPU process VRAM from the `nvidia-smi` process table):

| Route | full | low | none |
|---|---|---|---|
| /mesh (4K) | 448 MB, 3 WebGL ctx | 27 MB, 0 | 27 MB, 0 |
| /dashboard (4K) | 358 MB, 1 WebGL ctx | 27 MB, 0 | 27 MB, 0 |
| /mesh (1080p) | 156 MB, 3 | 27 MB, 0 | 27 MB, 0 |
| /dashboard (1080p) | 116 MB, 1 | 27 MB, 0 | 27 MB, 0 |

27 MB is the floor of an idle Chrome GPU process (a plain document). Real
long-running windows grow far beyond these fresh-page numbers (5.5 GB was
observed), almost all of it WebGL/compositor memory that low/none never allocate.

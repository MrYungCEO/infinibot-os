# Local model runtimes (GPU swapping)

One GPU, several local model servers. The gateway's **local runtime manager**
(`src/local-runtimes/`) starts and stops them on demand so picking a model on
a stopped runtime swaps the GPU instead of failing with
"Temporary connection issue with vllm-local".

## Registry

Built in, no config needed:

| id | kind | what it manages |
| --- | --- | --- |
| `ollama` | `ollama` | The Ollama server at `models.providers.ollama.baseUrl` / `OLLAMA_HOST` / `127.0.0.1:11434`. Models load on demand. A swap unloads them (`keep_alive: 0`), and stops `ollama.service` too when the host permits it. |
| `vllm-qwen` | `systemd` | `~/.config/systemd/user/vllm-qwen.service`, auto-detected when the unit file exists. Serves provider `vllm-local`. Health: `<baseUrl>/models` (the unit binds `172.17.0.1:8010`). VRAM need = `--gpu-memory-utilization` × GPU total (drop-ins honoured). |

Only units and models listed in the registry are touched. Other GPU
processes (speaches TTS/STT, the desktop, browsers) are never stopped. If
they leave too little VRAM, the swap is refused up front with a clear error.

Owner overrides go in `infinibot.json`. The reload rule is "none", so no
restart is needed:

```json5
localRuntimes: {
  // enabled: false,                 // turn the manager off
  drainTimeoutSec: 120,              // then the swap is cancelled, not forced
  releaseTimeoutSec: 45,             // a stopped engine gets this long to leave the GPU
  ollamaNativeChat: true,            // false returns Ollama chat to /v1 (no settings, no engine speed)
  backgroundPriority: "interactive-first", // or "fifo"
  backgroundSwapIdleSec: 600,        // OCR may evict chat's runtime after this much chat idle
  backgroundWaitTimeoutSec: 1800,
  reservedVramMb: 512,
  runtimes: {
    "vllm-qwen": { idleStopMinutes: 30, startAtBoot: false, etaSec: 90, startupTimeoutSec: 420 },
    // ollama: false,                // drop a runtime
    // "my-vllm": { kind: "systemd", unit: "my-vllm.service", baseUrl: "http://127.0.0.1:8020/v1",
    //              providers: ["my-vllm"], models: ["m"], visionModels: [], vramFraction: 0.8 }
  },
}
```

`startAtBoot` defaults to false. The unit stays disabled; it is started
only when something needs it. The manager never runs `systemctl enable`.

## Swap flow

One engine owns the GPU. When a chat run, a Secure Mode default, an OCR job or the engine switch needs runtime X:

1. If X is healthy and no other engine holds the GPU, the request runs at once. Models under 1 GB, such as embedders, don't count as holding it.
2. Otherwise one swap runs at a time. Requests for the same runtime batch onto it, and other requests wait.
3. **Refuse early.** Before anything stops: missing offline weights, or a VRAM need that can't fit even after evicting (measured per process with `nvidia-smi`). The error gives a GPU memory share that would fit.
4. **Drain.** Wait for active runs and OCR leases on the old engine, up to `drainTimeoutSec`. On timeout the swap is cancelled and nothing stops. Only an explicit `force: true` continues, and that is logged as `forced`.
5. **Stop and prove it.** Stop the unit or unload Ollama, then poll until every process from the engine's cgroup has left `nvidia-smi` (`releaseTimeoutSec`, default 45). Without this proof the swap fails. Then wait for free VRAM to hold still.
6. **Start.** `systemctl --user start`, then poll until the server answers and lists a registry model. Crash loops fail fast with the journal's exception line. The exception is vLLM's "Error in memory profiling", raised when another process frees VRAM during its startup: the unit's `Restart=` gets up to 3 tries. Ollama: start the service if a swap stopped it, preload with the model's load profile, and confirm with `/api/ps`.
7. **Failure.** Stop the half-started unit and restore what was evicted. The error says "Back on Y" or, when the restore fails too, "No local engine is running". The failure stays on the runtime's status until it is next healthy.

**Ollama as a system service.** Unloading frees all its VRAM and needs no privilege, so that is the default on a host without permission. To really stop the service, the owner runs once:

```sh
sudo sh scripts/install-ollama-swap-permission.sh "$USER"
```

This adds a polkit rule for `ollama.service` only. The gateway checks it with `pkcheck` and calls `systemctl --no-ask-password`, so nothing can prompt. With `ollamaStopMode: "auto"` (the default) the rule alone turns service stops on. While the service is stopped, anything calling Ollama directly fails, including embeddings on `nomic-embed-text`. Set `ollamaStopMode: "unload"` to keep it running. The status field `stopMethod` shows which applies.

**Restart safety.** `<stateDir>/local-runtimes/state.json` holds the swap in progress, failures, last-used times and last model. The swap log reloads from `swaps.jsonl`. On boot, `recover()` keeps a target that came up, or stops it and restores the old engine.

**Idle policy.** A systemd runtime with `idleStopMinutes > 0` (vLLM default 30) is stopped once nothing has used it for that long. Ollama reloads on demand.

**Priority.** Background work (OCR, video analysis) never forces a swap while chat holds or recently used the GPU. A background lease on the same runtime pauses while an interactive turn holds it. For queue code there are hooks in `src/local-runtimes/runtime.ts`: `withInteractiveRuntime(id, fn)`, `onLocalRuntimeInteractive(cb)` (`busy`/`idle`), `isLocalRuntimeInteractiveBusy(id)` and `runtimeIdForEndpoint(url)`.

**Vision routing.** OCR uses an already-running systemd runtime that lists `visionModels`, when its host is verified local. Otherwise it waits for Ollama.

**Secure Mode.** A stopped registry runtime counts as "starts on demand" for the agent's own model or `secureMode.defaultModel`. Automatic picks prefer a model that is already running.

## Per-model settings

Each engine+model has one settings record over its shipped profile, in `<stateDir>/local-runtimes/model-settings.json`. Open it from the sliders icon in the chat model picker, or **Settings** in the Models list on `/ollama`. RPCs: `localRuntimes.models` (read), `localRuntimes.modelSettings.set` and `.reset` (write).

| Setting | Ollama | vLLM | Other OpenAI server |
| --- | --- | --- | --- |
| Context length | `num_ctx`, reloads | `--max-model-len`, restart | no |
| GPU layers | `num_gpu`, reloads | no | no |
| GPU memory share | no | `--gpu-memory-utilization`, restart | no |
| CPU threads | `num_thread`, reloads | no | no |
| Batch size | `num_batch`, reloads | `--max-num-batched-tokens`, restart | no |
| Keep loaded | `keep_alive` | no, use `idleStopMinutes` | no |
| Temperature, top P, seed, stop, presence and frequency penalty | yes | yes | yes |
| Top K, min P, repeat penalty | yes | yes (`repetition_penalty`) | no |
| Max output tokens | `num_predict` | `max_completion_tokens` | yes |
| Thinking | `think` | `chat_template_kwargs.enable_thinking` | no |
| System prompt | appended, or replaces | appended, or replaces | appended, or replaces |

Measured on 2026-11-01: on Ollama 0.33.2 and vLLM 0.29 a fixed seed repeated exactly, and each sampling option changed the output. On Ollama all four load options changed the `llama-server` launch. vLLM's stop strings and Ollama's stop strings are passed through but were not separately measured.

vLLM load settings go in a drop-in, `<unit>.service.d/infinibot-load.conf`, which re-declares `ExecStart`. The owner's unit is untouched, reset deletes the drop-in, and the values apply at the next engine start.

**Chat path.** Ollama chat uses native `/api/chat`, because `/v1` ignores `options`, `top_k`, `min_p`, `repeat_penalty` and `num_ctx`, and returns no timings. `run-controls.ts` is the one place settings reach a run, so chat, secure chat and agents share it.

**Context and the reload trap.** Ollama reloads when `num_ctx`, `num_gpu`, `num_thread` or `num_batch` differ from the loaded runner. So a model has one load profile, not one per caller: chat, OCR, manager preload and restore, the `/ollama` Load button, helpers and compaction summaries all send the same values through `ollamaLoadProfile()`. Only a deliberate settings change reloads. Measured with a saved 16384: chat, OCR, chat loaded in 0.00 s each, against 6.2 s and 6.5 s when OCR omitted `num_ctx`.

**Helpers.** Calls outside the agent runner (voice fast turn, image tools, goal judges, TTS summaries, discovery, ideas, Notion schema) go through `src/local-runtimes/local-complete.ts`, which uses native chat on local Ollama. Measured: 0.2 to 2 s with no reload, against 37 s plus 33 s to reload back on the old `/v1` path. External clients calling `/v1` directly still reload.

**Prompt budget.** A prompt that fits in `num_ctx` is kept whole. One that doesn't is silently cut to `num_ctx / 2`: the real 33.3k prompt was accepted whole at 33400 and cut to 16502 at 33000. Ollama returns no error, so the native stream refuses a prompt clearly over `num_ctx` and treats a cut as a context overflow, which compacts and retries. The engine also stops with `length` when the reply runs out of room.

**Compaction.** The agent's system prompt and 52 tools are 33.3k tokens and can't be compacted. On a local window under 131,072 the reserve is 4096 and kept history 6000, because the 20k defaults fire after every turn. Summaries run on the model itself. llama.cpp and other OpenAI servers get a hard error past their context instead of a cut.

## Shipped profiles

`src/local-runtimes/model-profiles.ts` holds tuned values per engine and model. Saved settings win field by field, and reset returns to the shipped values. Add a model only with measurements. Evidence: `docs/evidence/local-brains-1101/`.

| Engine | Model | Context | Batch | Keep loaded | Thinking |
| --- | --- | --- | --- | --- | --- |
| Ollama | `huihui_ai/Qwen3.8-abliterated` | 49152 | 2048 | 30m | off |
| Ollama | any other model, unmeasured | 49152 | server | 30m | server |

GPU layers stay automatic so Ollama can place the model around other GPU work. At 65536 the model spilled to the CPU once other work held 5 GB (12 tok/s against 55). At 98304 it fell to 5 tok/s. Raise context only on a free GPU.

`OLLAMA_NUM_PARALLEL` is a server setting. The runner has one slot, so a second conversation waits, and switching between agents with different prompts costs a full prompt evaluation (about 18 s).

llama.cpp models aren't in the registry. Add one as a provider with `api: "openai-completions"` and run a CUDA build with `--jinja`. `~/llama.cpp` on this host is CPU-only; `/usr/local/lib/ollama/llama-server` works with `GGML_BACKEND_PATH=/usr/local/lib/ollama/cuda_v13/libggml-cuda.so`. A slot can't exceed the model's trained context, so a model trained at 32768 can't hold the `main` agent's prompt.

## Speed

Each model call emits a `local_speed` agent notice, shown by `<ib-local-speed>` in webchat, secure chat and `/ollama`. The last result per model is in `model-speeds.json`, and shows in the picker and the settings panel. Final Ollama figures use `eval_count`/`eval_duration` and `prompt_eval_*`, labelled **engine**. Live figures, and all figures on other engines, are timed from the stream and labelled **measured**. Tokens per second is left out rather than guessed when a run has fewer than two chunks. A live count on vLLM counts stream chunks. The final count is the server's `usage`.

## Surfaces

- **Chat** (`/webchat`): the `runtime_status` agent notices render as a status line in place of the typing dots, for example "Starting vLLM Qwen3.8-27B… (≈90 s)" with a progress bar, "Switching GPU to Ollama…", or the failure text.
- **GPU widget** `<ib-gpu-runtimes>`: shown at the bottom of the chat model picker and on the `/ollama` page. It shows the engine switch, which runtime holds the GPU, VRAM, Start/Stop (Load/Unload for Ollama), live swap progress, and recent swaps. On `/ollama` it also lists models with their settings. If active runs block a change, it offers an explicit "End those runs and continue".
- **RPCs:** `localRuntimes.status` and `localRuntimes.log` (read), `localRuntimes.start {id, model?, force?, wait?}` and `localRuntimes.stop {id, force?, wait?}` (write). Each swap broadcasts a `localRuntimes.status` event.
- **Swap log:** `<stateDir>/local-runtimes/swaps.jsonl` plus the gateway log, subsystem `local-runtimes`.

# Chatterbox — high-quality local voice

[Chatterbox](https://github.com/resemble-ai/chatterbox) (Resemble AI, MIT) is a
GPU text-to-speech model that sounds much more natural than Kokoro. InfiniBot runs
**Chatterbox Turbo** as a small local server and uses it as a selectable native
voice engine. **Kokoro is always the fallback**: if Chatterbox is down, slower than
its timeout, or out of VRAM, replies are spoken by Kokoro instead.

## Install (Linux, NVIDIA GPU)

```bash
scripts/voice/chatterbox/install.sh
curl -s 127.0.0.1:8893/health
```

The installer:

- creates `~/.infinibot/chatterbox/venv` with `--system-site-packages`, so an
  existing CUDA torch is reused rather than installed a second time (Blackwell /
  RTX 50xx needs a CUDA 12.8+ build, i.e. `sm_120`).
- downloads only the Turbo weights it needs (~2.8 GB into `~/.cache/huggingface`).
- installs and starts the `chatterbox-tts` systemd **--user** unit on `127.0.0.1:8893`.

Useful commands:

```bash
systemctl --user status chatterbox-tts
journalctl --user -u chatterbox-tts -f
curl -s -X POST 127.0.0.1:8893/unload     # free the GPU; the next request reloads the model
```

Measured on an RTX 5090: ~2.8–4 GB VRAM, streaming time-to-first-audio ≈ 0.5–0.7 s,
real-time factor ≈ 0.25.

## Turn it on

- **UI:** Setup › Voice › *Your voice pipeline* → Voice = *Local* → *Local voice engine* = **Chatterbox**.
- **RPC:** `voice.pipeline.set { tts: { engine: "chatterbox" } }` (set it back to `"kokoro"` to switch off).
- **Config:** `voice.native.tts = "chatterbox"` in `infinibot.json`.

This makes Chatterbox the engine for chat read-aloud / voice mode (`/api/voice/tts`,
which streams sentence by sentence), the native voice provider, and `messages.tts` /
`tts.convert` (unless `messages.tts.provider` pins another provider). You can also pick
it explicitly with `tts.setProvider { provider: "chatterbox" }`.

## Settings (`messages.tts.chatterbox`)

| key            | default                  | notes                                                 |
| -------------- | ------------------------ | ----------------------------------------------------- |
| `baseUrl`      | `http://127.0.0.1:8893`  | or the `CHATTERBOX_API_URL` env var                    |
| `voice`        | `default`                | built-in voice, or the name of a clip in `voices/`    |
| `exaggeration` | `0.5`                    | emotion intensity (standard model only; Turbo ignores it) |
| `cfgWeight`    | `0.5`                    | pacing/guidance (standard model only)                 |
| `temperature`  | `0.8`                    | sampling temperature                                  |
| `timeoutMs`    | `20000`                  | after this, fall back to Kokoro                       |

The defaults are natural and conversational, not over-acted. Turbo also understands
inline tags such as `[laugh]`, `[chuckle]` and `[cough]`.

Server env (`chatterbox-tts.service`): `CHATTERBOX_MODEL=turbo|standard`,
`CHATTERBOX_IDLE_UNLOAD_S` (unload after N idle seconds so the GPU is free for LLMs),
and `CHATTERBOX_MIN_FREE_VRAM_MB` (refuse to load, which means Kokoro is used, when
less VRAM than this is free).

## Cloning a voice (only with the speaker's consent)

1. Get a clean **5–15 s** mono recording of the speaker, with no music and no other voices.
   Only use a voice whose owner gave you the clip and permission.
2. Save it as `~/.infinibot/chatterbox/voices/<name>.wav`.
3. Check that it is listed: `curl -s 127.0.0.1:8893/v1/audio/voices`.
4. Select it with `tts.setVoiceSettings { chatterboxVoice: "<name>" }`, or set
   `messages.tts.chatterbox.voice = "<name>"`.

Every clip Chatterbox generates carries Resemble's imperceptible Perth watermark.

## Fallback behaviour

Any network error, HTTP 5xx (503 = not enough VRAM) or timeout opens a 30 s circuit
breaker. During that window every TTS request goes straight to Kokoro, with no added
latency. Log lines show which engine spoke:

```
[tts] engine=chatterbox voice=default chars=… latencyMs=…
[tts] engine=kokoro (fallback: chatterbox: …)
[VoiceTts] engine=chatterbox chars=… ttfbMs=…
```

## Smooth calls (no stutter)

How the Voice-page call keeps speech fluid, and where to look when it isn't:

- **Pieces, not words.** The reply streams word by word, but the call
  synthesizes it in natural pieces (`ui/.../voice-robovoice/speech-chunker.ts`):
  a short opening clause first for fast first audio, then whole sentences.
  Short sentences are merged and run-ons are cut at a clause. If the model goes
  quiet mid-sentence for 450 ms (e.g. before a tool call), what's pending is spoken.
- **Gapless playback.** Every piece is WAV. It is decoded, trimmed of its own
  silence and scheduled on one Web Audio clock right after the previous piece,
  with a 10–80 ms natural pause (`gapless-audio.ts`). It all plays as one stream
  into one `<audio>` element, so the picked speaker still applies. At most 2
  syntheses are in flight per reply: one plays next and one is prefetched.
  After an underrun the start lead grows by 50 ms, up to 300 ms (adaptive
  jitter buffer).
- **First-audio budget + Kokoro race.** `/api/voice/tts` waits for
  Chatterbox's first audio bytes (past the WAV header), not just its headers.
  If a reply's first piece has no audio within
  `INFINIBOT_VOICE_FIRST_AUDIO_BUDGET_MS` (default 2500; later pieces
  `INFINIBOT_VOICE_LATER_AUDIO_BUDGET_MS`, default 6000), Kokoro is started
  **next to** the running Chatterbox synthesis. Whichever produces audio first
  is streamed and the other is cancelled. Chatterbox is not cancelled at the
  budget because the bundled Kokoro is the CPU image: measured 2026-11-26 at
  ~1.8 s for a 52-char line idle, and stalled for more than 15 s under CPU load,
  against ~0.7 s and ~1.3 s for Chatterbox. Response engine header:
  `chatterbox`, `chatterbox-late` (won the race), or `kokoro-fallback` (the
  rest of the reply then stays on Kokoro, so the voice never switches
  mid-reply). Nothing within `INFINIBOT_VOICE_TTS_UPSTREAM_TIMEOUT_MS`
  (default 15000) → 504 and the browser voice covers the piece. A stalled
  stream always ends the response; it never hangs. If Kokoro beats Chatterbox
  on two first pieces in a row, Chatterbox is skipped for 30 s.
  Why 2500 and not lower: the CPU Kokoro also takes the CPU that Chatterbox's
  token loop needs. Racing at 1500 ms under CPU load slowed Chatterbox from
  ~1.6 s to ~2.7 s, and Kokoro never won.
- **Cancel on hang-up / barge-in.** When the listener goes away, the gateway
  cancels the upstream request. The server takes its GPU lock per sentence chunk
  (FIFO), so an abandoned stream never holds the GPU.
- **Priority.** The unit uses `CPUWeight=1000`. A `--user` unit cannot lower
  its nice value: `Nice=-2` was silently ignored (the live process showed NI 0
  and cpu.weight 100 on 2026-11-26). The weight only ranks Chatterbox against
  its siblings in the user manager's `app.slice` (the gateway and other user
  units). It does **not** rank it against Docker containers such as Kokoro in
  `system.slice`, or against processes in session scopes. The GPU has no
  cross-process priority: under a synthetic fp16 matmul load a 52-char line
  went from ~0.7 s to ~1.2 s. Keep the model resident
  (`CHATTERBOX_IDLE_UNLOAD_S=0`, the default). The server also warms it on
  start-up.

Diagnose: the call's **Turn diagnostics** panel and system log show, per reply,
the engine, first-piece synth time, underruns (per reply / per call) and the
longest gap. The gateway logs one line per piece:
`[VoiceTts] engine=chatterbox turn=<id> seq=<n> first=1 chars=.. firstAudioMs=.. totalMs=..`
(or `engine=kokoro-fallback reason=...`). The Chatterbox journal logs one line
per request:
`request chars=.. chunks=.. queue_ms=.. first_audio_ms=.. total_ms=.. audio_s=.. rtf=..`.

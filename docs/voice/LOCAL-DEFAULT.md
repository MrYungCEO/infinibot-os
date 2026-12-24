# Voice setup: local voice + your own cloud keys

InfiniBot's voice pipeline is **speech-to-text → your agent → voice
(text-to-speech)**. Each half runs either **locally** (private, free) or with
**a cloud provider you hold a key for**. There is no InfiniBot cloud voice
service, sign-in, device linking or credit balance: the Robovoice plugin was
removed in November 2026.

Everything is on **Setup › Voice** (`<ib-voice-setup-panel>`):

| Area | What it does |
| --- | --- |
| Your voice pipeline | Pick speech-to-text and voice separately: Local, OpenAI, Groq, Deepgram (STT) / Local, OpenAI, ElevenLabs, Cartesia (TTS). Mixing is fine. |
| Local voice | **Start** brings the whole local pipeline up. You get live status for each part (*Not set up · Downloading x% · Starting · Warming up model · Ready · Stopped · Needs attention*), each with Start / Stop / Restart, plus a GPU and memory check, a self-test, and an option to start with InfiniBot. |
| Cloud voices | Paste a key, press **Test & save**. The key is checked with a free listing call, then stored in InfiniBot's API keys (the same store as Setup › API keys). |

Voice mode, chat read-aloud, the phone/mobile app and voice calls all go
through `/api/voice/stt` and `/api/voice/tts`, which route **per component**
from `~/.infinibot/voice.json` (`src/gateway/voice/runtime-status.ts`):
`provider: "native"` means local (Speaches/Kokoro in Docker, or the built-in
engine), and any other provider means cloud with a key.

## Local voice

* **First Start** (nothing installed) runs the one-click setup
  (`src/gateway/voice/local-setup/runner.ts`). It uses the built-in engine with
  no Docker by default, or the Docker GPU engine when this computer already
  has InfiniBot voice containers. Download progress streams live.
* **Later Starts** only start what is stopped: InfiniBot's own containers
  (`infinibot-speaches`, `infinibot-kokoro`, `infinibot-voice-*`, or the ones
  the setup record names) or the built-in engine. Unrelated containers are
  never touched, and `robovoice-*` containers in particular are never started
  or stopped.
* After a part starts it is **warmed** with a tiny real request: a short
  silent clip for speech-to-text, the word "Ready." for the voice. That way a
  full graphics card shows up now, not on your first sentence.
* When Speaches has a Kokoro model, it serves the voice too, so one container
  runs the whole pipeline.
* **Auto-start**: with "Start local voice when InfiniBot starts" on (the
  default, `voice.json` `autoStart`), the gateway starts the local pipeline on
  boot (`autoStartLocalVoice` in `src/gateway/voice/bootstrap.ts`). Boot never
  installs or downloads anything.

### When the graphics card is full

If speech-to-text fails with `CUDA failed with error out of memory`, the STT
route answers **503 `gpu_busy`** instead of 500. The answer says which
processes hold the GPU (container names are resolved from `/proc/<pid>/cgroup`)
and lists the ways out. Setup › Voice shows the same as buttons:

* **Use the processor instead**: the built-in engine on the CPU (`voice.local.gpuFix {fix:"cpu"}`).
* **Use a smaller speech model**: `Systran/faster-whisper-small` (about 0.5 GB instead of 1.6 GB), stored as `voice.json` `stt.localModel`.
* **Try again**: works once the other job has freed the GPU.

## Cloud keys

Keys are looked up in this order: `voice.json` `apiKey` (written by the old
wizard), then **InfiniBot API keys** (auth profiles `<provider>:default`),
then environment variables (`OPENAI_API_KEY`, `ELEVENLABS_API_KEY`,
`GROQ_API_KEY`, `DEEPGRAM_API_KEY`, `CARTESIA_API_KEY`). Keys are never logged
or sent back to the browser; status shows only `••••last4` and where the key
came from.

Validation endpoints are listing calls that are never billed: OpenAI and Groq
`/models`, ElevenLabs `/v1/voices`, Deepgram `/v1/projects`, Cartesia `/voices`.

## RPCs

`voice.local.pipeline | start | stop | restart | selfTest | gpuFix | autoStart`,
`voice.keys.status | set | delete`, `voice.pipeline.get | set`, and
`voice.setup.validateKey` (with `useSaved`). Status changes stream on
`voice.local.progress` as `{ ...setupState, pipeline }`.

## Migration from Robovoice

On gateway boot, legacy config migration `robovoice-removal`
(`src/config/legacy.migrations.part-4.ts`) removes:

* `plugins.entries.robovoice`, plus `robovoice` in `plugins.allow` and `plugins.deny`, and the extension path in `plugins.load.paths`;
* `voice.backend: "robovoice"` (so `auto` means local voice);
* `voice.robovoiceUrl`.

A config file is backed up (`*.bak`) before it is rewritten. Until then, a
leftover `plugins.entries.robovoice` is a warning, never a config error.
`voice.json` providers named `robovoice`, `speaches`, `kokoro` or `local`
normalise to local voice.

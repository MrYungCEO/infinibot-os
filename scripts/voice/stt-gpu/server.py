#!/usr/bin/env python3
"""
InfiniBot GPU speech-to-text server (OpenAI / Speaches compatible).

    POST /v1/audio/transcriptions   multipart: file, [model], [language], [prompt],
                                    [response_format=json|verbose_json|text], [temperature]
    GET  /v1/models                 the one loaded model
    GET  /health                    {"ok": true, device, model, ...}

Why it exists: the voice call STT ran on Speaches' CPU image with
faster-whisper-medium/int8, no language hint and no vocabulary, so brand names
came out as "King Leave Wall" / "Infinity Box" and each turn took 7-16 s on the
loaded host. Speaches also pins temperature=0 and never exposes
condition_on_previous_text, hallucination_silence_threshold or hotwords. This
server runs faster-whisper large-v3-turbo on the GPU with those set, and speaks
the same API so the gateway's Speaches path (and its stt-guard) work unchanged.

Decoding defaults (all overridable by env, see CONFIG below):
  - language "en" unless the request names one (skips detection, no
    mis-detected-language garbage on short clips)
  - condition_on_previous_text=False (no copying text into later windows = no loops)
  - temperature ladder 0 -> 0.2 -> 0.4 -> 0.6 with compression_ratio 2.4 /
    log_prob -1.0 / no_speech 0.6 thresholds (Whisper's own anti-loop fallback)
  - hallucination_silence_threshold=2.0 (skips invented text over long silences)
  - beam_size 5
  - initial_prompt = the owner's vocabulary when the request has no prompt;
    hotwords = the brand names
  - vad_filter off: the gateway already trims silence leniently (Speaches-style
    VAD used to strip whole clips). VAD is only used as a *post-filter*: the whole
    clip is decoded, then any segment lying entirely outside every Silero speech
    region (threshold 0.15, +-0.6 s padding) AND looks invented (avg_logprob < -0.5,
    "Thank you.", a URL, or the vocabulary read back) is dropped. Confident
    segments are always kept (2026-11-28: Silero missed real phone speech in two
    live turns when the filter ignored confidence).

If CUDA can't load (or runs out of memory at decode time) it falls back to a
CPU int8 copy of the same model rather than failing the call.
"""

from __future__ import annotations

import io
import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any, Optional

import uvicorn
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.responses import JSONResponse, PlainTextResponse
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio
from faster_whisper.vad import VadOptions, get_speech_timestamps

HERE = Path(__file__).resolve().parent


def env(name: str, default: str) -> str:
    v = os.environ.get(name, "").strip()
    return v or default


CONFIG = {
    "host": env("STT_HOST", "127.0.0.1"),
    "port": int(env("STT_PORT", "8003")),
    "model": env("STT_MODEL", "deepdml/faster-whisper-large-v3-turbo-ct2"),
    "model_dir": env("STT_MODEL_DIR", str(Path.home() / "models" / "stt-gpu")),
    "device": env("STT_DEVICE", "cuda"),
    "compute_type": env("STT_COMPUTE_TYPE", "float16"),
    "language": env("STT_LANGUAGE", "en"),
    "beam_size": int(env("STT_BEAM_SIZE", "5")),
    "vocabulary": env("STT_VOCABULARY", str(HERE / "vocabulary.json")),
    "hotwords": env("STT_HOTWORDS", "1") not in ("0", "false", "off"),
}

log = logging.getLogger("stt-gpu")
logging.basicConfig(level=logging.INFO, format="%(asctime)s [stt-gpu] %(message)s")


def load_vocabulary(path: str) -> dict[str, str]:
    try:
        data = json.loads(Path(path).read_text())
        return {
            "initialPrompt": str(data.get("initialPrompt") or "").strip(),
            "hotwords": str(data.get("hotwords") or "").strip(),
        }
    except Exception as err:  # vocabulary is optional
        log.warning("vocabulary %s not loaded: %s", path, err)
        return {"initialPrompt": "", "hotwords": ""}


VOCAB = load_vocabulary(CONFIG["vocabulary"])

# User-editable STT settings (Setup > Voice > Speech-to-text, or edit the file):
#   ~/.infinibot/voice-stt.json  {"language": "en" | "auto" | "<iso>", "vocabulary": ["Spectre", ...]}
# Re-read whenever the file changes, so edits apply to the next utterance - no restart.
SETTINGS_PATH = Path(env("STT_SETTINGS", str(Path.home() / ".infinibot" / "voice-stt.json")))
_settings_cache: dict[str, Any] = {"mtime": None, "value": {"language": None, "vocabulary": []}}


def user_settings() -> dict[str, Any]:
    try:
        mtime = SETTINGS_PATH.stat().st_mtime
    except OSError:
        return {"language": None, "vocabulary": []}
    if _settings_cache["mtime"] == mtime:
        return _settings_cache["value"]
    try:
        raw = json.loads(SETTINGS_PATH.read_text())
        lang = raw.get("language")
        lang = lang.strip() if isinstance(lang, str) and lang.strip() else None
        vocab: list[str] = []
        for v in raw.get("vocabulary") or []:
            if isinstance(v, str) and v.strip() and v.strip().lower() not in {x.lower() for x in vocab}:
                vocab.append(v.strip()[:60])
        value = {"language": lang, "vocabulary": vocab[:80]}
        log.info("settings %s loaded: language=%s, %d vocabulary terms", SETTINGS_PATH, lang, len(vocab))
    except Exception as err:
        log.warning("settings %s not loaded: %s", SETTINGS_PATH, err)
        value = _settings_cache["value"]
    _settings_cache.update(mtime=mtime, value=value)
    return value


# Whisper keeps only the last ~223 prompt tokens; ~600 chars stays well inside that.
PROMPT_MAX_CHARS = 600


def build_prompt(request_prompt: Optional[str]) -> Optional[str]:
    """The caller's prompt (the gateway's product vocabulary) or the file default,
    plus every user vocabulary term it doesn't already name."""
    base = (request_prompt or "").strip() or VOCAB["initialPrompt"]
    extra = [t for t in user_settings()["vocabulary"] if t.lower() not in base.lower()]
    if not extra:
        return base or None
    # User terms go LAST: Whisper truncates from the front, and the end of the prompt
    # weighs most.
    tail = ", ".join(extra) + "."
    head = base.rstrip(". ")
    room = PROMPT_MAX_CHARS - len(tail) - 2
    if room < len(head):
        head = head[-room:] if room > 0 else ""
        head = head[head.find(",") + 1 :].strip() if "," in head else head
    return f"{head}, {tail}".lstrip(", ") if head else tail


def build_hotwords() -> str:
    words = VOCAB["hotwords"].split()
    for t in user_settings()["vocabulary"]:
        if t.lower() not in {w.lower() for w in words}:
            words.append(t)
    return " ".join(words)[:400]


class Stats:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.requests = 0
        self.fallbacks = 0
        self.last: Optional[dict[str, Any]] = None
        self.recent: list[float] = []  # ms per second of audio, last 50

    def note(self, audio_s: float, ms: int, device: str, chars: int) -> None:
        with self.lock:
            self.requests += 1
            if device == "cpu-fallback":
                self.fallbacks += 1
            self.last = {
                "at": int(time.time() * 1000),
                "audioSec": round(audio_s, 2),
                "latencyMs": ms,
                "device": device,
                "chars": chars,
            }
            if audio_s >= 0.5:
                self.recent = (self.recent + [ms / audio_s])[-50:]

    def view(self) -> dict[str, Any]:
        with self.lock:
            r = sorted(self.recent)
            return {
                "requests": self.requests,
                "cpuFallbacks": self.fallbacks,
                "last": self.last,
                "msPerAudioSecP50": round(r[len(r) // 2]) if r else None,
            }


STATS = Stats()


class Engine:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.model: Optional[WhisperModel] = None
        self.cpu_model: Optional[WhisperModel] = None
        self.device = CONFIG["device"]
        self.compute_type = CONFIG["compute_type"]
        self.load_ms = 0
        # Set when the GPU is not answering (CPU fallback in use): shown on /health and
        # by the gateway / Voice setup page as a visible warning, never silently.
        self.warning: Optional[str] = None

    def _load(self, device: str, compute_type: str) -> WhisperModel:
        return WhisperModel(
            CONFIG["model"],
            device=device,
            compute_type=compute_type,
            download_root=CONFIG["model_dir"],
            local_files_only=True,
            cpu_threads=8,
        )

    def load(self) -> None:
        """Load on the GPU and prove it decodes (Blackwell + CTranslate2 4.7 rejects
        int8 cuBLAS kernels at decode time, not at load time); fall back step by step."""
        import numpy as np

        t0 = time.time()
        tries = [(CONFIG["device"], CONFIG["compute_type"])]
        if CONFIG["device"] != "cpu":
            for ct in ("float16", "float32"):
                if (CONFIG["device"], ct) not in tries:
                    tries.append((CONFIG["device"], ct))
        tries.append(("cpu", "int8"))
        for device, compute_type in tries:
            try:
                m = self._load(device, compute_type)
                list(m.transcribe(np.zeros(16000, dtype="float32"), language="en", beam_size=1)[0])
                self.model, self.device, self.compute_type = m, device, compute_type
                break
            except Exception as err:
                log.warning("%s/%s failed its self-check: %s", device, compute_type, str(err)[:200])
        if self.model is None:
            raise RuntimeError("no working STT device")
        self.load_ms = int((time.time() - t0) * 1000)
        if self.device == "cpu" and CONFIG["device"] != "cpu":
            self.warning = "GPU speech-to-text could not start; running on the CPU (slower). Check the GPU / VRAM."
        log.info("%s ready on %s/%s in %d ms", CONFIG["model"], self.device, self.compute_type, self.load_ms)

    def cpu(self) -> WhisperModel:
        if self.cpu_model is None:
            self.cpu_model = self._load("cpu", "int8")
        return self.cpu_model

    def transcribe(self, audio, opts: dict[str, Any]):
        with self.lock:
            assert self.model is not None
            try:
                segs, info = self.model.transcribe(audio, **opts)
                out = list(segs)
                if self.device != "cpu" and self.warning and self.warning.startswith("GPU decode failed"):
                    self.warning = None  # the GPU recovered
                return out, info, self.device
            except RuntimeError as err:
                if self.device == "cpu":
                    raise
                log.warning("GPU decode failed (%s) - retrying on CPU", str(err)[:160])
                self.warning = f"GPU decode failed ({str(err)[:80]}); this turn ran on the CPU fallback."
                segs, info = self.cpu().transcribe(audio, **opts)
                return list(segs), info, "cpu-fallback"


ENGINE = Engine()
app = FastAPI(title="InfiniBot GPU STT")


def decode_options(language: Optional[str], prompt: Optional[str], temperature: Optional[float]) -> dict[str, Any]:
    lang = (language or "").strip() or user_settings()["language"] or CONFIG["language"]
    if lang.lower() in ("auto", "detect", "none"):
        lang = None
    initial_prompt = build_prompt(prompt)
    # A caller asking for a hotter temperature (the gateway's loop retry) starts the
    # ladder there; otherwise Whisper's own fallback ladder runs from 0.
    t0 = max(0.0, min(1.0, temperature or 0.0))
    ladder = [t for t in (0.0, 0.2, 0.4, 0.6) if t >= t0 - 1e-6] or [t0]
    opts: dict[str, Any] = dict(
        language=lang,
        task="transcribe",
        beam_size=CONFIG["beam_size"],
        temperature=ladder,
        compression_ratio_threshold=2.4,
        log_prob_threshold=-1.0,
        no_speech_threshold=0.6,
        condition_on_previous_text=False,
        initial_prompt=initial_prompt,
        word_timestamps=True,  # required by hallucination_silence_threshold
        hallucination_silence_threshold=2.0,
        vad_filter=False,
    )
    hot = build_hotwords() if CONFIG["hotwords"] else ""
    if hot:
        opts["hotwords"] = hot
    return opts


# Silero threshold for the "is there any speech at all" gate. 0.15 is far below the
# usual 0.5: measured 2026-11-28 it found speech in every speech clip (incl. -28 dB
# quiet speech and phone/opus clips) and none in any silence/noise clip.
SPEECH_GATE_THRESHOLD = float(env("STT_SPEECH_GATE", "0.15"))


SPEECH_PAD_S = 0.6


def speech_regions(audio):
    """Silero speech regions in seconds (padded), or None when the gate is off / fails."""
    if SPEECH_GATE_THRESHOLD <= 0:
        return None
    try:
        sp = get_speech_timestamps(
            audio, VadOptions(threshold=SPEECH_GATE_THRESHOLD, min_speech_duration_ms=150)
        )
    except Exception as err:  # gate is best-effort: keep the text
        log.warning("vad gate failed: %s", err)
        return None
    return [(x["start"] / 16000 - SPEECH_PAD_S, x["end"] / 16000 + SPEECH_PAD_S) for x in sp]


ECHO_WORDS = {
    w.lower()
    for w in (VOCAB["initialPrompt"] + " " + VOCAB["hotwords"]).replace(",", " ").replace(".", " ").split()
}
HALLUCINATIONS = ("thank you", "thanks for watching", "thank you for watching", "subtitles by", "you")


def looks_invented(seg) -> bool:
    """A segment Whisper is unsure of, or a classic invented line / vocabulary echo."""
    if seg.avg_logprob < -0.5:
        return True
    t = seg.text.strip().lower().strip(".!?, ")
    if t in HALLUCINATIONS or t.startswith("www.") or t.endswith(".com"):
        return True
    words = [w.strip(".,!?").lower() for w in t.split()]
    echo = ECHO_WORDS | {w.lower() for t in user_settings()["vocabulary"] for w in t.split()}
    return len(words) >= 2 and sum(w in echo for w in words) / len(words) >= 0.75


def drop_non_speech(audio, segments):
    """Drop a decoded segment only when BOTH: it lies entirely outside every Silero
    speech region, AND it looks invented (low confidence, "Thank you.", a URL, or
    the vocabulary read back). A confident segment is always kept: Silero can miss
    real phone speech, and an empty turn is worse than a stray word.
    Returns (kept, dropped_texts)."""
    regions = speech_regions(audio)
    if regions is None:
        return segments, []
    kept, dropped = [], []
    for s in segments:
        outside = not any(s.start < e and s.end > b for b, e in regions)
        if outside and looks_invented(s):
            dropped.append(f"{s.text.strip()[:60]!r} lp={s.avg_logprob:.2f}")
        else:
            kept.append(s)
    return kept, dropped


@app.get("/health")
def health():
    return {
        "ok": ENGINE.model is not None,
        "model": CONFIG["model"],
        "device": ENGINE.device,
        "computeType": ENGINE.compute_type,
        "configuredDevice": CONFIG["device"],
        "language": user_settings()["language"] or CONFIG["language"],
        "vocabulary": bool(VOCAB["initialPrompt"]),
        "customVocabulary": len(user_settings()["vocabulary"]),
        "settingsPath": str(SETTINGS_PATH),
        "hotwords": bool(CONFIG["hotwords"] and VOCAB["hotwords"]),
        "beamSize": CONFIG["beam_size"],
        "loadMs": ENGINE.load_ms,
        "degraded": ENGINE.warning is not None,
        "warning": ENGINE.warning,
        "stats": STATS.view(),
    }


@app.get("/v1/models")
def models():
    return {"object": "list", "data": [{"id": CONFIG["model"], "object": "model", "owned_by": "infinibot"}]}


@app.post("/v1/audio/transcriptions")
async def transcriptions(
    file: UploadFile = File(...),
    model: Optional[str] = Form(None),  # accepted for API compatibility; the loaded model answers
    language: Optional[str] = Form(None),
    prompt: Optional[str] = Form(None),
    response_format: Optional[str] = Form("json"),
    temperature: Optional[float] = Form(None),
    vad_filter: Optional[str] = Form(None),  # ignored: the gateway trims silence itself
):
    t0 = time.time()
    raw = await file.read()
    try:
        audio = decode_audio(io.BytesIO(raw), sampling_rate=16000)
    except Exception as err:
        return JSONResponse({"error": f"could not decode audio: {err}"}, status_code=400)
    duration = float(len(audio)) / 16000.0
    if duration < 0.05:
        segments, info, device = [], None, ENGINE.device
    else:
        opts = decode_options(language, prompt, temperature)
        segments, info, device = ENGINE.transcribe(audio, opts)
    dropped: list[str] = []
    if segments:
        segments, dropped = drop_non_speech(audio, segments)
    text = "".join(s.text for s in segments).strip()
    ms = int((time.time() - t0) * 1000)
    STATS.note(duration, ms, device, len(text))
    log.info(
        "%.2fs audio -> %d chars in %d ms on %s%s (temps=%s)",
        duration,
        len(text),
        ms,
        device,
        f" [dropped non-speech: {'; '.join(dropped)}]" if dropped else "",
        sorted({round(s.temperature, 1) for s in segments}) if segments else [],
    )
    fmt = (response_format or "json").lower()
    if fmt == "text":
        return PlainTextResponse(text)
    if fmt == "verbose_json":
        return {
            "task": "transcribe",
            "language": getattr(info, "language", CONFIG["language"]) if info else CONFIG["language"],
            "duration": duration,
            "text": text,
            "segments": [
                {
                    "id": i,
                    "seek": s.seek,
                    "start": s.start,
                    "end": s.end,
                    "text": s.text,
                    "tokens": list(s.tokens),
                    "temperature": s.temperature,
                    "avg_logprob": s.avg_logprob,
                    "compression_ratio": s.compression_ratio,
                    "no_speech_prob": s.no_speech_prob,
                }
                for i, s in enumerate(segments)
            ],
        }
    return {"text": text}


def main() -> None:
    ENGINE.load()
    uvicorn.run(app, host=CONFIG["host"], port=CONFIG["port"], log_level="warning")


if __name__ == "__main__":
    main()

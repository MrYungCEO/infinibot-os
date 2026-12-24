"""
Chatterbox TTS — small OpenAI-compatible server for InfiniBot's local voice.

Endpoints
  GET  /health              status, model, device, VRAM, voices, defaults
  GET  /v1/models           OpenAI-style model list
  GET  /v1/audio/voices     {"voices": [...]}  ("default" = built-in voice)
  POST /v1/audio/speech     OpenAI body + chatterbox extras (see SpeechRequest)
  POST /unload              free the GPU (the next request reloads the model)

Streaming: `"stream": true` returns a chunked body that emits audio
sentence-by-sentence (wav = one RIFF header then PCM16; pcm = raw s16le;
mp3 = concatenated MP3 frames). First audio arrives after the first sentence,
not the whole reply.

Voices: drop a clean >5 s mono reference clip at voices/<name>.wav and request
voice=<name> (zero-shot clone). Only clone a voice you have the right to use.

Env
  CHATTERBOX_HOST / CHATTERBOX_PORT  bind (default 127.0.0.1:8893)
  CHATTERBOX_MODEL                   turbo (default) | standard
  CHATTERBOX_DEVICE                  cuda (default) | cpu
  CHATTERBOX_IDLE_UNLOAD_S           unload weights after N idle seconds (0 = keep resident)
  CHATTERBOX_MIN_FREE_VRAM_MB        refuse to load when less VRAM is free (default 3500)

GPU scheduling: one generation at a time through a FIFO lock taken per
sentence chunk (not per request), so pieces are served in arrival order and a
stream the client abandoned (hung up / barged in) never holds the GPU past the
chunk in progress. Every request logs queue wait, first audio, total and RTF.
"""

from __future__ import annotations

import asyncio
import io
import logging
import os
import re
import struct
import subprocess
import threading
import time
from pathlib import Path
from typing import Iterator, Optional

import numpy as np
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

HERE = Path(__file__).resolve().parent
VOICES_DIR = HERE / "voices"
VOICES_DIR.mkdir(exist_ok=True)
MODEL_KIND = os.getenv("CHATTERBOX_MODEL", "turbo").strip().lower()
DEVICE = os.getenv("CHATTERBOX_DEVICE", "cuda" if torch.cuda.is_available() else "cpu")
IDLE_UNLOAD_S = float(os.getenv("CHATTERBOX_IDLE_UNLOAD_S", "0") or 0)
MIN_FREE_VRAM_MB = float(os.getenv("CHATTERBOX_MIN_FREE_VRAM_MB", "3500") or 0)

# Natural conversational defaults (not over-acted). exaggeration / cfg_weight
# only apply to the standard model; Turbo ignores them.
DEFAULTS = dict(exaggeration=0.5, cfg_weight=0.5, temperature=0.8, top_p=0.95, repetition_penalty=1.2)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s chatterbox: %(message)s")
log = logging.getLogger("chatterbox")

class FifoLock:
    """A lock that hands out the GPU in arrival order (threading.Lock is not fair)."""

    def __init__(self) -> None:
        self._cv = threading.Condition()
        self._next_ticket = 0
        self._serving = 0

    def __enter__(self):
        with self._cv:
            ticket = self._next_ticket
            self._next_ticket += 1
            while ticket != self._serving:
                self._cv.wait()
        return self

    def __exit__(self, *exc):
        with self._cv:
            self._serving += 1
            self._cv.notify_all()
        return False

    def waiting(self) -> int:
        with self._cv:
            return self._next_ticket - self._serving


_model = None
_model_lock = FifoLock()  # one GPU generation at a time, first come first served
_last_used = time.time()
_cond_cache: dict[str, object] = {}


def _free_vram_mb() -> Optional[float]:
    if not torch.cuda.is_available():
        return None
    free, _total = torch.cuda.mem_get_info()
    return free / 2**20


def _local_snapshot(repo: str) -> Optional[str]:
    """Resolve an already-downloaded HF snapshot without hitting the network
    (from_pretrained's allow_patterns would pull ~1 GB of unused weights)."""
    try:
        from huggingface_hub import snapshot_download

        return snapshot_download(repo, local_files_only=True)
    except Exception:
        return None


def load_model():
    global _model
    if _model is not None:
        return _model
    if DEVICE == "cuda":
        free = _free_vram_mb()
        if free is not None and free < MIN_FREE_VRAM_MB:
            raise HTTPException(503, f"not enough free VRAM ({free:.0f} MB < {MIN_FREE_VRAM_MB:.0f} MB)")
    t0 = time.time()
    if MODEL_KIND == "standard":
        from chatterbox.tts import ChatterboxTTS as Cls

        repo = "ResembleAI/chatterbox"
    else:
        from chatterbox.tts_turbo import ChatterboxTurboTTS as Cls

        repo = "ResembleAI/chatterbox-turbo"
    snap = _local_snapshot(repo)
    _model = Cls.from_local(snap, DEVICE) if snap else Cls.from_pretrained(DEVICE)
    log.info("loaded %s on %s in %.1fs", MODEL_KIND, DEVICE, time.time() - t0)
    return _model


def unload_model():
    global _model
    with _model_lock:
        if _model is None:
            return False
        _model = None
        _cond_cache.clear()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        log.info("model unloaded")
        return True


def list_voices() -> list[str]:
    names = sorted(p.stem for p in VOICES_DIR.iterdir() if p.suffix.lower() in (".wav", ".mp3", ".flac"))
    return ["default", *names]


def voice_path(voice: str) -> Optional[Path]:
    if not voice or voice == "default":
        return None
    if not re.fullmatch(r"[\w.-]{1,64}", voice):
        return None
    for ext in (".wav", ".flac", ".mp3"):
        p = VOICES_DIR / f"{voice}{ext}"
        if p.exists():
            return p
    return None  # unknown names (e.g. OpenAI "alloy") → built-in voice


_SENT_RE = re.compile(r"(?<=[.!?…])\s+|\n+")


def split_text(text: str, max_chars: int = 260) -> list[str]:
    """Sentence chunks, merging tiny ones and hard-wrapping very long ones."""
    parts = [p.strip() for p in _SENT_RE.split(text.strip()) if p and p.strip()]
    out: list[str] = []
    for p in parts:
        while len(p) > max_chars:
            cut = p.rfind(",", 0, max_chars)
            cut = cut if cut > 40 else p.rfind(" ", 0, max_chars)
            cut = cut if cut > 0 else max_chars
            out.append(p[: cut + 1].strip())
            p = p[cut + 1 :].strip()
        if p:
            if out and len(out[-1]) < 25:
                out[-1] = f"{out[-1]} {p}"
            else:
                out.append(p)
    return out or [text.strip()]


class SpeechRequest(BaseModel):
    input: str = Field(..., min_length=1, max_length=8000)
    model: Optional[str] = None
    voice: Optional[str] = "default"
    response_format: str = "mp3"
    speed: float = 1.0
    stream: bool = False
    exaggeration: Optional[float] = None
    cfg_weight: Optional[float] = None
    temperature: Optional[float] = None
    top_p: Optional[float] = None
    repetition_penalty: Optional[float] = None


def _gen_kwargs(req: SpeechRequest) -> dict:
    kw = dict(
        temperature=req.temperature if req.temperature is not None else DEFAULTS["temperature"],
        repetition_penalty=req.repetition_penalty
        if req.repetition_penalty is not None
        else DEFAULTS["repetition_penalty"],
    )
    if MODEL_KIND == "standard":
        kw["exaggeration"] = req.exaggeration if req.exaggeration is not None else DEFAULTS["exaggeration"]
        kw["cfg_weight"] = req.cfg_weight if req.cfg_weight is not None else DEFAULTS["cfg_weight"]
    else:
        kw["top_p"] = req.top_p if req.top_p is not None else DEFAULTS["top_p"]
    return kw



# Chatterbox Turbo bug: reference clips load as float64 -> "expected scalar type Float but found Double"
# when cloning a voice. Force librosa to hand back float32.
import librosa as _lr
import numpy as _np
_orig_load = _lr.load
def _load_f32(*a, **k):
    y, sr = _orig_load(*a, **k)
    return _np.asarray(y, dtype=_np.float32), sr
_lr.load = _load_f32
_orig_resample = _lr.resample
def _resample_f32(*a, **k):
    return _np.asarray(_orig_resample(*a, **k), dtype=_np.float32)
_lr.resample = _resample_f32


def _apply_voice(model, voice: Optional[str], exaggeration: float):
    vp = voice_path(voice or "default")
    key = f"{vp}:{exaggeration}" if vp else "default"
    if key in _cond_cache:
        model.conds = _cond_cache[key]
        return
    if vp is None:
        if "default" not in _cond_cache:
            _cond_cache["default"] = model.conds
        model.conds = _cond_cache["default"]
        return
    model.prepare_conditionals(str(vp), exaggeration=exaggeration)
    _cond_cache[key] = model.conds


def synth_chunks(req: SpeechRequest) -> Iterator[np.ndarray]:
    """Yield audio per sentence chunk. The GPU lock is held only while a chunk
    is generated, so a suspended / abandoned generator never blocks others."""
    global _last_used
    chunks = split_text(req.input)
    exg = req.exaggeration if req.exaggeration is not None else DEFAULTS["exaggeration"]
    kw = _gen_kwargs(req)
    t_req = time.time()
    first_ms = None
    queue_ms = None
    audio_s = 0.0
    try:
        for i, chunk in enumerate(chunks):
            t_wait = time.time()
            with _model_lock:
                if queue_ms is None:
                    queue_ms = (time.time() - t_wait) * 1000
                model = load_model()
                _apply_voice(model, req.voice, exg)  # conds are shared model state: set under the lock
                t0 = time.time()
                with torch.inference_mode():
                    wav = model.generate(chunk, **kw)
                audio = wav.squeeze(0).detach().cpu().numpy().astype(np.float32)
                sr = model.sr
            gen_s = time.time() - t0
            audio_s += len(audio) / sr
            if first_ms is None:
                first_ms = (time.time() - t_req) * 1000
            log.info("chunk %d chars → %.2fs audio in %.2fs", len(chunk), len(audio) / sr, gen_s)
            _last_used = time.time()
            yield audio
    finally:
        total = time.time() - t_req
        log.info(
            "request chars=%d chunks=%d queue_ms=%.0f first_audio_ms=%s total_ms=%.0f audio_s=%.2f rtf=%.2f",
            len(req.input), len(chunks), queue_ms or 0, f"{first_ms:.0f}" if first_ms is not None else "-",
            total * 1000, audio_s, (total / audio_s) if audio_s else 0.0,
        )


def _sr() -> int:
    return int(getattr(_model, "sr", 24000))


def _pcm16(audio: np.ndarray) -> bytes:
    return (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def _wav_header(sr: int, data_len: int = 0xFFFFFFFF - 36) -> bytes:
    return b"RIFF" + struct.pack("<I", min(data_len + 36, 0xFFFFFFFF)) + b"WAVE" + b"fmt " + struct.pack(
        "<IHHIIHH", 16, 1, 1, sr, sr * 2, 2, 16
    ) + b"data" + struct.pack("<I", min(data_len, 0xFFFFFFFF))


def _ffmpeg(pcm: bytes, sr: int, fmt: str, speed: float) -> bytes:
    codec = {"mp3": ["-f", "mp3", "-b:a", "128k"], "opus": ["-f", "ogg", "-c:a", "libopus", "-b:a", "48k"],
             "aac": ["-f", "adts"], "flac": ["-f", "flac"], "wav": ["-f", "wav"], "pcm": ["-f", "s16le"]}[fmt]
    filt = ["-filter:a", f"atempo={max(0.5, min(2.0, speed))}"] if abs(speed - 1.0) > 1e-3 else []
    cmd = ["ffmpeg", "-loglevel", "error", "-f", "s16le", "-ar", str(sr), "-ac", "1", "-i", "pipe:0", *filt, *codec, "pipe:1"]
    return subprocess.run(cmd, input=pcm, capture_output=True, check=True).stdout


MIME = {"mp3": "audio/mpeg", "wav": "audio/wav", "pcm": "audio/pcm", "opus": "audio/ogg", "aac": "audio/aac", "flac": "audio/flac"}

app = FastAPI(title="Chatterbox TTS (InfiniBot)")


@app.on_event("startup")
async def _startup():
    def warm():
        try:
            for _ in synth_chunks(SpeechRequest(input="Warming up the voice.", response_format="wav")):
                pass
            log.info("warmup done")
        except Exception as e:  # keep serving /health even if warmup fails
            log.warning("warmup failed: %s", e)

    threading.Thread(target=warm, daemon=True).start()
    if IDLE_UNLOAD_S > 0:
        async def idle_loop():
            while True:
                await asyncio.sleep(30)
                if _model is not None and time.time() - _last_used > IDLE_UNLOAD_S:
                    unload_model()

        asyncio.create_task(idle_loop())


@app.get("/health")
def health():
    vram = None
    if torch.cuda.is_available():
        vram = dict(
            allocated_mb=round(torch.cuda.memory_allocated() / 2**20),
            reserved_mb=round(torch.cuda.memory_reserved() / 2**20),
            free_mb=round(_free_vram_mb() or 0),
        )
    return dict(status="healthy", engine="chatterbox", model=MODEL_KIND, device=DEVICE, loaded=_model is not None,
                vram=vram, voices=list_voices(), defaults=DEFAULTS,
                ignored_on_turbo=["exaggeration", "cfg_weight"] if MODEL_KIND != "standard" else [])


@app.get("/v1/models")
def models():
    return {"object": "list", "data": [{"id": f"chatterbox-{MODEL_KIND}", "object": "model", "owned_by": "resemble-ai"}]}


@app.get("/v1/audio/voices")
def voices():
    return {"voices": list_voices()}


@app.post("/unload")
def unload():
    return {"unloaded": unload_model()}


@app.post("/v1/audio/speech")
def speech(req: SpeechRequest):
    fmt = (req.response_format or "mp3").lower()
    if fmt not in MIME:
        raise HTTPException(400, f"unsupported response_format {fmt}")
    headers = {"X-TTS-Engine": f"chatterbox-{MODEL_KIND}", "Cache-Control": "no-cache"}

    if req.stream:
        def gen():
            first = True
            for audio in synth_chunks(req):
                pcm = _pcm16(audio)
                if fmt in ("wav", "pcm") and abs(req.speed - 1.0) < 1e-3:
                    if first and fmt == "wav":
                        yield _wav_header(_sr())
                    yield pcm
                else:
                    out = _ffmpeg(pcm, _sr(), "pcm" if fmt == "wav" else fmt, req.speed)
                    if first and fmt == "wav":
                        yield _wav_header(_sr())
                    yield out
                first = False

        return StreamingResponse(gen(), media_type=MIME[fmt], headers=headers)

    try:
        parts = list(synth_chunks(req))
    except HTTPException:
        raise
    except Exception as e:
        log.exception("synthesis failed")
        return JSONResponse({"error": str(e)}, status_code=500)
    gap = np.zeros(int(_sr() * 0.12), dtype=np.float32)
    audio = np.concatenate([x for p in parts for x in (p, gap)][:-1]) if parts else np.zeros(1, np.float32)
    pcm = _pcm16(audio)
    if fmt == "wav" and abs(req.speed - 1.0) < 1e-3:
        body = _wav_header(_sr(), len(pcm)) + pcm
    elif fmt == "pcm" and abs(req.speed - 1.0) < 1e-3:
        body = pcm
    else:
        body = _ffmpeg(pcm, _sr(), fmt, req.speed)
    headers["X-Audio-Duration"] = f"{len(audio) / _sr():.3f}"
    return Response(body, media_type=MIME[fmt], headers=headers)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.getenv("CHATTERBOX_HOST", "127.0.0.1"), port=int(os.getenv("CHATTERBOX_PORT", "8893")),
                log_level="info")

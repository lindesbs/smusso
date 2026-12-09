"""orchestrator-api: auth, ffmpeg conversion, ASR → LLM pipeline, static PWA hosting."""
import asyncio
import hmac
import os
import time
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .prompts import MODES, build_messages

API_TOKEN = os.getenv("API_SECRET_TOKEN", "")
ASR_URL = os.getenv("ASR_URL", "http://asr-service:8000")
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://llm-service:11434")
LLM_MODEL = os.getenv("LLM_MODEL", "qwen2.5:3b")
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "100"))
STATIC_DIR = Path(os.getenv("STATIC_DIR", "/app/pwa"))

if not API_TOKEN:
    raise RuntimeError("API_SECRET_TOKEN must be set")

app = FastAPI(title="orchestrator-api")
client = httpx.AsyncClient(timeout=httpx.Timeout(600, connect=5))


def require_auth(authorization: str = Header("")):
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(token.encode(), API_TOKEN.encode()):
        raise HTTPException(401, "Invalid or missing token", headers={"WWW-Authenticate": "Bearer"})


async def to_wav(data: bytes) -> bytes:
    """Any browser audio (webm/opus, mp4/aac, ...) → 16 kHz / 16-bit / mono PCM WAV."""
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
        "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    out, err = await proc.communicate(data)
    if proc.returncode != 0 or len(out) <= 44:
        raise HTTPException(400, f"Audio conversion failed: {err.decode(errors='replace')[-300:]}")
    return out


async def asr(wav: bytes) -> str:
    try:
        r = await client.post(f"{ASR_URL}/v1/audio/transcriptions",
                              files={"file": ("audio.wav", wav, "audio/wav")},
                              data={"model": "parakeet-tdt-0.6b-v3", "response_format": "json"})
        r.raise_for_status()
    except httpx.HTTPError as e:
        raise HTTPException(502, f"ASR service error: {e}")
    return r.json()["text"].strip()


async def llm(raw: str, mode: str) -> str:
    if mode == "raw" or not raw:
        return raw
    try:
        r = await client.post(f"{OLLAMA_URL}/api/chat", json={
            "model": LLM_MODEL,
            "stream": False,
            "keep_alive": -1,
            "options": {"temperature": 0},
            "messages": build_messages(mode, raw),
        })
        r.raise_for_status()
    except httpx.HTTPError as e:
        raise HTTPException(502, f"LLM service error: {e}")
    return r.json()["message"]["content"].strip()


def check_mode(mode: str):
    if mode not in MODES:
        raise HTTPException(422, f"mode must be one of {MODES}")


async def run_llm(raw: str, mode: str) -> tuple[str, int]:
    t = time.perf_counter()
    text = await llm(raw, mode)
    return text, round((time.perf_counter() - t) * 1000)


@app.get("/api/health", dependencies=[Depends(require_auth)])
async def health():
    async def ok(url):
        try:
            return (await client.get(url, timeout=3)).status_code == 200
        except httpx.HTTPError:
            return False

    asr_ready, tags_ok = await asyncio.gather(ok(f"{ASR_URL}/health"), ok(f"{OLLAMA_URL}/api/tags"))
    llm_ready = False
    if tags_ok:  # Ollama is up – is the model actually pulled?
        tags = (await client.get(f"{OLLAMA_URL}/api/tags", timeout=3)).json()
        llm_ready = any(m["name"] in (LLM_MODEL, f"{LLM_MODEL}:latest") for m in tags.get("models", []))
    return {"status": "ok", "asr_ready": asr_ready, "llm_ready": llm_ready, "model_llm": LLM_MODEL}


@app.post("/api/transcribe", dependencies=[Depends(require_auth)])
async def transcribe(file: UploadFile = File(...), mode: str = Form("clean")):
    check_mode(mode)
    data = await file.read()
    if len(data) > MAX_UPLOAD_MB * 1024 * 1024:
        raise HTTPException(413, "Audio file too large")
    t0 = time.perf_counter()
    wav = await to_wav(data)
    t1 = time.perf_counter()
    raw = await asr(wav)
    t2 = time.perf_counter()
    text, llm_ms = await run_llm(raw, mode)
    return {
        "text": text, "raw": raw, "mode": mode,
        "timings": {"convert_ms": round((t1 - t0) * 1000), "asr_ms": round((t2 - t1) * 1000),
                    "llm_ms": llm_ms, "total_ms": round((time.perf_counter() - t0) * 1000)},
    }


class ProcessRequest(BaseModel):
    raw: str
    mode: str = "clean"


@app.post("/api/process", dependencies=[Depends(require_auth)])
async def process(req: ProcessRequest):
    """Re-run post-processing on an existing raw transcript (change mode after recording)."""
    check_mode(req.mode)
    text, llm_ms = await run_llm(req.raw.strip(), req.mode)
    return {"text": text, "raw": req.raw, "mode": req.mode,
            "timings": {"asr_ms": 0, "llm_ms": llm_ms, "total_ms": llm_ms}}


if STATIC_DIR.is_dir():
    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="pwa")

"""Minimal OpenAI-compatible ASR wrapper around onnx-asr (Parakeet TDT 0.6B v3, INT8, CPU)."""
import io
import logging
import os
import threading
import time
import wave

import numpy as np
import onnx_asr
import onnxruntime as ort
from fastapi import FastAPI, File, Form, HTTPException, UploadFile

MODEL_NAME = os.getenv("ASR_MODEL", "nemo-parakeet-tdt-0.6b-v3")
QUANT = os.getenv("ASR_QUANTIZATION", "int8") or None
THREADS = int(os.getenv("OMP_NUM_THREADS", "0"))

opts = ort.SessionOptions()
if THREADS > 0:
    opts.intra_op_num_threads = THREADS
model = None


def load_with_retry():
    """Downloads the model from Hugging Face if missing (cached in HF_HOME volume); retries until it works."""
    global model
    while model is None:
        try:
            model = onnx_asr.load_model(MODEL_NAME, quantization=QUANT, sess_options=opts,
                                        providers=["CPUExecutionProvider"])
            logging.warning("ASR model %s loaded", MODEL_NAME)
        except Exception as e:  # network down, HF unreachable, ...
            logging.error("Loading ASR model failed (%s), retrying in 30 s", e)
            time.sleep(30)


threading.Thread(target=load_with_retry, daemon=True).start()
app = FastAPI(title="asr-service")


def read_wav(data: bytes) -> np.ndarray:
    """Expects 16 kHz / 16-bit / mono PCM WAV (the orchestrator converts via ffmpeg)."""
    with wave.open(io.BytesIO(data)) as w:
        if w.getframerate() != 16000 or w.getsampwidth() != 2 or w.getnchannels() != 1:
            raise HTTPException(400, "Audio must be 16 kHz, 16-bit, mono PCM WAV")
        frames = w.readframes(w.getnframes())
    return np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0


@app.get("/health")
def health():
    if model is None:
        raise HTTPException(503, "Model is loading/downloading")
    return {"status": "ok", "model": MODEL_NAME}


@app.post("/v1/audio/transcriptions")
async def transcriptions(file: UploadFile = File(...), model_: str = Form("", alias="model"),
                         response_format: str = Form("json")):
    try:
        audio = read_wav(await file.read())
    except (wave.Error, EOFError) as e:
        raise HTTPException(400, f"Invalid WAV: {e}")
    if model is None:
        raise HTTPException(503, "Model is loading/downloading")
    t0 = time.perf_counter()
    # shortcut: whole clip in one pass; for dictations >~15 min add onnx-asr VAD chunking (model.with_vad)
    text = model.recognize(audio, sample_rate=16000) if audio.size else ""
    dur = time.perf_counter() - t0
    if response_format == "text":
        return text
    return {"text": text, "duration": round(len(audio) / 16000, 2), "processing_time": round(dur, 3)}

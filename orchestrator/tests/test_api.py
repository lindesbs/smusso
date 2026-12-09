"""Run: cd orchestrator && API_SECRET_TOKEN=t STATIC_DIR=../pwa pytest -q  (needs ffmpeg on PATH)"""
import io
import os
import subprocess
import wave

os.environ.setdefault("API_SECRET_TOKEN", "t")
os.environ.setdefault("STATIC_DIR", os.path.join(os.path.dirname(__file__), "../../pwa"))

from fastapi.testclient import TestClient  # noqa: E402

from app import main  # noqa: E402

AUTH = {"Authorization": "Bearer t"}
seen = {}


async def fake_asr(wav: bytes) -> str:
    with wave.open(io.BytesIO(wav)) as w:
        seen["fmt"] = (w.getframerate(), w.getsampwidth(), w.getnchannels())
    return "ähm also das ist halt ein Test"


async def fake_llm(raw: str, mode: str) -> str:
    return raw if mode == "raw" else f"[{mode}] Das ist ein Test."


main.asr, main.llm = fake_asr, fake_llm
client = TestClient(main.app)


def webm_sample() -> bytes:
    return subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=440:d=1:sample_rate=48000",
         "-ac", "2", "-c:a", "libopus", "-f", "webm", "pipe:1"],
        check=True, capture_output=True).stdout


def test_auth_required():
    assert client.get("/api/health").status_code == 401
    assert client.get("/api/health", headers={"Authorization": "Bearer wrong"}).status_code == 401


def test_transcribe_converts_to_16k_mono_pcm():
    r = client.post("/api/transcribe", headers=AUTH, data={"mode": "clean"},
                    files={"file": ("a.webm", webm_sample(), "audio/webm")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert seen["fmt"] == (16000, 2, 1)
    assert body["raw"].startswith("ähm") and body["text"].startswith("[clean]")
    assert {"asr_ms", "llm_ms", "total_ms"} <= body["timings"].keys()


def test_raw_mode_skips_llm():
    r = client.post("/api/transcribe", headers=AUTH, data={"mode": "raw"},
                    files={"file": ("a.webm", webm_sample(), "audio/webm")})
    assert r.json()["text"] == r.json()["raw"]


def test_bad_audio_and_bad_mode():
    assert client.post("/api/transcribe", headers=AUTH, files={"file": ("a.webm", b"junk")}).status_code == 400
    assert client.post("/api/process", headers=AUTH, json={"raw": "x", "mode": "nope"}).status_code == 422


def test_reprocess():
    r = client.post("/api/process", headers=AUTH, json={"raw": "hallo", "mode": "email"})
    assert r.json()["text"] == "[email] Das ist ein Test."


def test_pwa_served_without_auth():
    assert client.get("/").status_code == 200
    assert client.get("/manifest.json").status_code == 200

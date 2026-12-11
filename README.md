# Smusso

[![Build & push images](https://github.com/lindesbs/smusso/actions/workflows/docker.yml/badge.svg)](https://github.com/lindesbs/smusso/actions/workflows/docker.yml)
![GPU optional](https://img.shields.io/badge/GPU-optional-success)
![Platforms](https://img.shields.io/badge/platform-amd64%20%7C%20arm64-blue)
![Self-hosted](https://img.shields.io/badge/self--hosted-100%25-informational)

**Smusso is a self-hosted dictation service that runs on plain CPUs (GPU optional) – a private alternative to Wispr Flow.**
You speak into a web app on your phone or desktop, and a few seconds later the clean,
punctuated text is in your clipboard, ready to paste anywhere. No GPU required, no cloud,
your audio never leaves your server.

## What it is for

Typing is slow, and raw speech-to-text output is messy: filler words ("uh", "ähm"),
self-corrections ("Tuesday, no, Thursday") and missing punctuation. Smusso fixes this in two steps:

1. **Speech recognition** with NVIDIA Parakeet TDT 0.6B v3 (multilingual incl. German and English,
   native punctuation and capitalization) – INT8 ONNX, runs fast on a normal CPU.
2. **Text polishing** with a small local LLM (Qwen 2.5 3B via Ollama) that removes fillers,
   resolves self-corrections and fixes grammar – while keeping your words and tone.

Typical uses: writing emails and messages by voice, capturing voice notes as bullet points,
dictating documentation – on a home server, NAS or small VPS, for one person.

## Features

- **Progressive Web App** – installable on iOS, Android and desktop; dark/light theme.
- **One-tap recording** with live audio level meter; desktop shortcuts:
  `Space` tap = start/stop, `Space` hold = push-to-talk, `Esc` = cancel.
- **Four processing modes** – choose before recording or re-run afterwards without re-recording:

  | Mode | Result |
  |---|---|
  | `clean` (default) | Fillers removed, self-corrections resolved, grammar/punctuation fixed, wording kept |
  | `raw` | Unmodified ASR transcript (skips the LLM, fastest) |
  | `structured` | Bullet points / short paragraphs for longer voice notes |
  | `email` | Polite, ready-to-send email draft |

- **Auto-copy** to clipboard, editable result, raw transcript and latency breakdown (ASR vs. LLM).
- **Local history** of the last 50 dictations (IndexedDB) with copy and delete.
- **No data loss** – the recording is stored locally before upload; if the server is unreachable,
  retry later (automatically when the browser goes back online).
- **Models download automatically** on first start and are cached in Docker volumes.

## Architecture

```
 PWA (browser) ──HTTPS──▶ orchestrator-api ──▶ asr-service  (Parakeet TDT 0.6B v3, INT8 ONNX)
   record, copy,          auth, ffmpeg →    └─▶ llm-service (Ollama, qwen2.5:3b Q4_K_M)
   history, retry         16 kHz mono WAV,
                          serves the PWA
```

| Service | Image | Purpose |
|---|---|---|
| `orchestrator-api` | `ghcr.io/lindesbs/smusso-orchestrator` | FastAPI gateway: bearer-token auth, audio conversion, pipeline, static PWA hosting. Only service with a published port. |
| `asr-service` | `ghcr.io/lindesbs/smusso-asr` | OpenAI-compatible `POST /v1/audio/transcriptions` using [onnx-asr](https://github.com/istupakov/onnx-asr). |
| `llm-service` | `ollama/ollama` | Text polishing; model is pulled automatically and kept in RAM (`OLLAMA_KEEP_ALIVE=-1`). |

## Requirements

- Docker with Docker Compose v2 (or Podman with the Docker-compatible socket).
- x86_64 CPU with AVX2 or ARM64. More physical cores = faster.
- RAM: ~4 GB free (≈1 GB ASR + ≈2.5 GB LLM with `qwen2.5:3b`; ≈1.5 GB with `qwen2.5:1.5b`).
- Disk: ~3 GB for models.
- **HTTPS** for any device other than `localhost` – browsers only allow microphone and clipboard
  access in a secure context (see [HTTPS](#https)).

## Quick start (server)

You only need `docker-compose.yml` and a `.env` file – images are pulled from GHCR.

```bash
mkdir smusso && cd smusso
curl -fsSLO https://raw.githubusercontent.com/lindesbs/smusso/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/lindesbs/smusso/main/.env.example -o .env
sed -i "s/^API_SECRET_TOKEN=.*/API_SECRET_TOKEN=$(openssl rand -hex 32)/" .env
docker compose up -d
docker compose logs -f   # first start downloads ~0.7 GB (ASR) + ~2 GB (LLM)
```

Open `http://<server>:8080` (or your HTTPS URL), tap ⚙︎ and enter the `API_SECRET_TOKEN`
from `.env` (`grep API_SECRET_TOKEN .env`). The token is stored in the browser, once per device.

**Update:** run `docker compose up -d` again – `pull_policy: always` fetches the latest images.

## Configuration (`.env`)

| Variable | Default | Description |
|---|---|---|
| `API_SECRET_TOKEN` | – (**required**) | Shared secret for all `/api/*` calls. Generate with `openssl rand -hex 32`. |
| `HTTP_PORT` | `8080` | Host port of the web app / API. |
| `OMP_NUM_THREADS` | `4` | ASR CPU threads – set to the number of **physical** cores. |
| `LLM_MODEL` | `qwen2.5:3b` | Ollama model for polishing. Use `qwen2.5:1.5b` on weak CPUs. Pulled automatically. |
| `ASR_MODEL` | `nemo-parakeet-tdt-0.6b-v3` | Any [onnx-asr](https://github.com/istupakov/onnx-asr) model name. Downloaded automatically. |
| `ASR_QUANTIZATION` | `int8` | ONNX quantization; empty = full precision (slower, more RAM). |
| `MAX_UPLOAD_MB` | `100` | Maximum audio upload size. |
| `COMPOSE_FILE` | – | Set to `docker-compose.yml:docker-compose.gpu.yml` to use an NVIDIA GPU (see [GPU acceleration](#gpu-acceleration-optional-nvidia)), or `docker-compose.yml:docker-compose.mac.yml` on Apple Silicon (see [Apple Silicon](#apple-silicon-mac)). |
| `IMAGE_PREFIX` | `ghcr.io/lindesbs/smusso` | Registry/prefix of the Smusso images (for forks or mirrors). |
| `IMAGE_TAG` | `latest` | Image tag. Pin to a commit SHA for reproducible deployments. |

## GPU acceleration (optional, NVIDIA)

Smusso runs on CPU by default. With an NVIDIA GPU, the LLM step runs on the GPU
(~2 s → ~0.3 s, and room for larger models such as `qwen2.5:7b`). Speech recognition stays on CPU –
it is already fast enough (~0.4 s).

1. Install the NVIDIA driver and the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html),
   then generate the CDI spec: `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`.
   Podman uses CDI out of the box; Docker needs Engine 28.2+ (or `"features": {"cdi": true}` in `daemon.json`).
2. Download the GPU override next to your `docker-compose.yml`:
   `curl -fsSLO https://raw.githubusercontent.com/lindesbs/smusso/main/docker-compose.gpu.yml`
3. Switch to GPU in `.env` and restart:

   ```bash
   COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml   # GPU; remove the line for CPU
   ```

   `docker compose up -d` – check with `docker compose exec llm-service ollama ps` (`PROCESSOR: 100% GPU`).

The very first request on a new GPU generation (e.g. RTX 50xx) can take ~1 min while CUDA compiles
kernels; the cache is stored in the model volume, so this happens only once.

## Apple Silicon (Mac)

Docker on macOS runs in a Linux VM without Metal/GPU access. To use the Apple GPU, run the LLM in
native Ollama on the Mac and keep ASR + orchestrator in Docker (images are built for `arm64`).

1. Install and start Ollama on the host, keep the model loaded, pull it:

   ```bash
   brew install ollama
   OLLAMA_KEEP_ALIVE=-1 ollama serve
   ollama pull qwen2.5:3b        # with ≥16 GB RAM qwen2.5:7b also fits; set LLM_MODEL accordingly
   ```

2. Download the Mac override next to your `docker-compose.yml`:
   `curl -fsSLO https://raw.githubusercontent.com/lindesbs/smusso/main/docker-compose.mac.yml`
3. Enable it in `.env` (needs Docker Compose ≥ 2.24) and run `docker compose up -d`:

   ```bash
   COMPOSE_FILE=docker-compose.yml:docker-compose.mac.yml
   OMP_NUM_THREADS=8   # more CPU threads for speech recognition
   ```

The container Ollama is not started; the orchestrator talks to `http://host.docker.internal:11434`.
If it cannot reach Ollama, start it with `OLLAMA_HOST=0.0.0.0 ollama serve`. Docker Desktop needs
only ~4–6 GB RAM now.

## Image tags

Every push to `main` runs the tests and, only if they pass, builds multi-arch images
(`linux/amd64`, `linux/arm64`) via GitHub Actions:

| Tag | Meaning |
|---|---|
| `ghcr.io/lindesbs/smusso-asr:latest`, `ghcr.io/lindesbs/smusso-orchestrator:latest` | Latest build of `main` |
| `…:<commit-sha>` | Immutable build of a specific commit, e.g. `IMAGE_TAG=42cefe3…` (full SHA) |

## HTTPS

Put a reverse proxy with TLS in front of port `8080`, for example with [Caddy](https://caddyserver.com):

```
dictate.example.com {
    reverse_proxy localhost:8080
}
```

For private use without a public domain, [Tailscale Serve](https://tailscale.com/kb/1312/serve)
(`tailscale serve --bg 8080`) gives you a valid HTTPS URL inside your tailnet.

## API

All `/api/*` endpoints require `Authorization: Bearer <API_SECRET_TOKEN>`.

| Endpoint | Description |
|---|---|
| `GET /api/health` | `{"status":"ok","asr_ready":true,"llm_ready":true,"model_llm":"qwen2.5:3b"}` |
| `POST /api/transcribe` | multipart: `file` (any audio format ffmpeg reads), `mode` = `clean`\|`raw`\|`structured`\|`email` |
| `POST /api/process` | JSON `{"raw": "...", "mode": "email"}` – re-process an existing transcript without ASR |

Response of `transcribe` / `process`:

```json
{
  "text": "I think we should ship on Tuesday.",
  "raw": "So um I think we should uh ship on Monday, no, Tuesday.",
  "mode": "clean",
  "timings": { "convert_ms": 60, "asr_ms": 370, "llm_ms": 2040, "total_ms": 2490 }
}
```

Example:

```bash
curl -H "Authorization: Bearer $TOKEN" -F file=@note.m4a -F mode=structured http://localhost:8080/api/transcribe
```

## Performance

Measured on a 16-thread desktop CPU, no GPU, 7 s German dictation:
ASR ≈ 0.4 s, LLM polishing ≈ 2 s (`qwen2.5:3b`), end-to-end ≈ 2.5 s. `raw` mode skips the LLM.
The first request after start is slower while the LLM loads into RAM.

## Development

```bash
git clone git@github.com:lindesbs/smusso.git && cd smusso
cp .env.example .env                      # set API_SECRET_TOKEN
docker compose up -d --build              # build from source instead of pulling

# orchestrator tests (ASR/LLM mocked, needs ffmpeg)
cd orchestrator && pip install -r requirements.txt pytest && pytest -q
```

Project layout:

```
asr/            ASR service (onnx-asr + FastAPI)
orchestrator/   API gateway (FastAPI, ffmpeg), LLM prompts in app/prompts.py, tests
pwa/            Progressive Web App (vanilla HTML/CSS/JS, service worker, manifest)
.github/        CI: test, build & push images to GHCR
LASTENHEFT.md   Original requirements specification (German)
```

## Limitations

- Single-user design: one shared token, no user accounts.
- Very long recordings (> ~15 min) are transcribed in one pass; no chunking yet.
- Small CPU LLMs occasionally over-edit; use `raw` mode or re-process with another mode.

## Troubleshooting

- **`asr_ready`/`llm_ready` stays `false`** – models are still downloading; check `docker compose logs -f`.
  Logs like `retrying in 30 s` mean the containers have no internet access.
- **Rootless Podman: containers lose internet after a network change (VPN/Wi-Fi)** – stop all
  containers, then restart Podman (`systemctl --user restart podman.service`) or reboot.
- **No microphone prompt / clipboard fails on mobile** – you are not on HTTPS.

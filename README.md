# Smusso – Self-hosted CPU-Diktierdienst

Wispr-Flow-Klon: PWA nimmt auf → `orchestrator-api` (ffmpeg → 16 kHz Mono WAV) → `asr-service`
(Parakeet TDT 0.6B v3, INT8 ONNX, CPU) → `llm-service` (Ollama, qwen2.5:3b Q4_K_M) → Text in die Zwischenablage.
Spezifikation: [LASTENHEFT.md](LASTENHEFT.md).

## Start (Server – nur `docker-compose.yml` + `.env` nötig)

```bash
cp .env.example .env          # API_SECRET_TOKEN setzen (openssl rand -hex 32), OMP_NUM_THREADS = physische Kerne
docker compose up -d          # zieht immer die neuesten Images (pull_policy: always)
```

Images werden bei jedem Push auf `main` von GitHub Actions gebaut (amd64 + arm64, nur wenn die Tests grün sind)
und nach `ghcr.io/lindesbs/smusso-{asr,orchestrator}` gepusht (`:latest` und `:<commit-sha>`).
Update auf dem Server: erneut `docker compose up -d`. Fester Stand: `IMAGE_TAG=<sha>` in `.env`.
Privates Repo → einmalig `docker login ghcr.io` (Token mit `read:packages`).
Erster Start lädt die Modelle (~0,7 GB ASR + ~2 GB LLM) automatisch in Volumes.

Lokal entwickeln: `docker compose up -d --build` (baut aus dem Quellcode statt zu ziehen).

PWA: `http://<server>:8080` → Token im Einstellungsdialog eingeben.
**Mikrofon & Zwischenablage funktionieren nur über HTTPS (oder localhost)** – für Handy/andere Rechner
einen Reverse-Proxy mit TLS davorschalten (Caddy, Traefik, Tailscale Serve …).

Schwächere CPU: `LLM_MODEL=qwen2.5:1.5b` in `.env`.

## API (alle `/api/*` mit `Authorization: Bearer <API_SECRET_TOKEN>`)

| Endpoint | Beschreibung |
|---|---|
| `GET /api/health` | `{status, asr_ready, llm_ready, model_llm}` |
| `POST /api/transcribe` | multipart: `file` (beliebiges Audioformat), `mode` = `clean`\|`raw`\|`structured`\|`email` → `{text, raw, mode, timings:{convert_ms, asr_ms, llm_ms, total_ms}}` |
| `POST /api/process` | JSON `{raw, mode}` → wie oben; Modus nachträglich ändern ohne erneute ASR |

`asr-service` bietet intern OpenAI-kompatibel `POST /v1/audio/transcriptions`.

## PWA-Bedienung

- Klick/Tap auf den Button = Start/Stopp. **Leertaste** kurz = Start/Stopp, gehalten = Push-to-Talk. **Esc** = Abbrechen.
- Ergebnis wird automatisch kopiert, ist editierbar, Rohtranskript + Latenzen aufklappbar.
- Verlauf: letzte 50 Diktate in IndexedDB.
- Offline-Puffer: Aufnahme wird vor dem Senden in IndexedDB gesichert; bei Fehler „Erneut senden“ (automatisch, sobald wieder online).

## Tests

```bash
cd orchestrator && pip install -r requirements.txt pytest && pytest -q   # ffmpeg nötig, ASR/LLM gemockt
```

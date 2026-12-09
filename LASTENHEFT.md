# Lastenheft: Self-Hosted CPU-Transkriptions- & Diktier-Service (Wispr-Flow-Klon)

## 1. Projektziel & Kontext
Entwicklung eines selbstgehosteten Diktier- und Transkriptionsdienstes für den persönlichen Einzelnutzerbetrieb. Das System besteht aus einem **CPU-optimierten Docker-Backend** (Speech-to-Text + LLM-basierte Textglättung) und einer **Progressive Web App (PWA)** für Desktop- und Mobilbrowser.

**Kernanforderung:** Da auf dem Zielserver **keine GPU** vorhanden ist, müssen sämtliche Modelle auf reinen CPU-Betrieb (x86_64 mit AVX2 oder ARM64, INT8/Q4-Quantisierung) sowie minimale Latenz ausgelegt sein.

---

## 2. Systemarchitektur & Tech-Stack

### 2.1 Backend-Architektur (Docker Compose)
Das Backend besteht aus drei isolierten Containern in einem gemeinsamen Docker-Netzwerk:
1. **`asr-service` (Speech-to-Text):**
   * **Modell:** `NVIDIA Parakeet TDT 0.6B v3` (INT8 ONNX-quantisiert, mehrsprachig inkl. Deutsch, native Interpunktion & Groß-/Kleinschreibung).
   * **Runtime:** ONNX Runtime / FastAPI-Wrapper mit OpenAI-kompatibler API (`/v1/audio/transcriptions`), z. B. basierend auf `onnx-asr` / `parakeet-tdt-0.6b-v3-fastapi-openai` oder `speaches`.
   * **Performance-Tuning:** `OMP_NUM_THREADS` konfigurierbar über `.env` (Empfehlung: Anzahl physischer CPU-Kerne).
2. **`llm-service` (Textglättung / Post-Processing):**
   * **Engine:** `Ollama` (CPU-Modus) oder `llama.cpp` Server.
   * **Modell:** `qwen2.5:3b` (Q4_K_M) als Standard; optional konfigurierbar auf `qwen2.5:1.5b` für ältere/schwächere CPUs.
   * **Performance-Tuning:** `OLLAMA_KEEP_ALIVE=-1` (Modell bleibt dauerhaft im RAM, keine Kaltstart-Latenz).
3. **`orchestrator-api` (Backend-Gateway & Static Hosting):**
   * **Sprache/Framework:** Python 3.11+ mit `FastAPI`, `httpx` (asynchron) und `ffmpeg` (System-Binary im Container).
   * **Aufgaben:** Authentifizierung prüfen, Audio per `ffmpeg` in `16 kHz, 16-bit, Mono PCM WAV` konvertieren, ASR-Request ausführen, Rohtranskript an LLM zur Glättung übergeben, Ergebnis als JSON zurückliefern und optional die statischen PWA-Dateien ausliefern.

### 2.2 Frontend-Architektur (PWA)
* **Stack:** Vanilla HTML5, CSS3 (modernes, responsives Dark/Light-UI ohne schwere Frameworks) und Vanilla JavaScript (ES6+), alternativ schlankes Vite-Setup.
* **Installierbarkeit:** Vollständige `manifest.json` sowie `sw.js` (Service Worker) für App-Installation auf iOS, Android und Desktop.

---

## 3. Funktionale Anforderungen

### 3.1 Audio-Erfassung (PWA)
* **Mikrofonzugriff:** Nutzung von `navigator.mediaDevices.getUserMedia({ audio: true })` mit `echoCancellation: true` und `noiseSuppression: true`.
* **Aufnahmeformat:** `MediaRecorder` mit `audio/webm;codecs=opus` (Fallback auf `audio/mp4` für Safari/iOS).
* **Steuerung:**
  * Großer zentraler Aufnahme-Button (Start/Stopp per Klick/Tap).
  * Desktop-Shortcut: Halten oder Umschalten per `Leertaste` (sofern kein Textfeld fokussiert ist) sowie `Escape` zum Abbrechen.
* **Visuelles Feedback:** Echtzeit-Audio-Pegelanzeige (Waveform oder Puls-Indikator) über die `Web Audio API` (`AnalyserNode`), damit der Nutzer sofort sieht, ob das Mikrofon aufnimmt.

### 3.2 Verarbeitungs-Modi
Der Nutzer kann in der PWA vor (oder nachträglich für) eine Aufnahme einen Verarbeitungsmodus wählen:
1. **`clean` (Standard / Wispr-Modus):** Entfernt Füllwörter (*„ähm“, „äh“, „halt“, „quasi“, „sozusagen“*), löst Selbstkorrekturen auf, korrigiert Grammatik und Zeichensetzung, behält aber Tonfall und Wortwahl des Sprechers exakt bei.
2. **`raw` (Rohtranskript):** Gibt das unveränderte Ergebnis des ASR-Modells zurück (überspringt den LLM-Schritt für maximale Geschwindigkeit).
3. **`structured` (Strukturiert / Stichpunkte):** Formatiert längere Sprachnotizen in übersichtliche Bulletpoints oder Absätze.
4. **`email` (Professionell):** Formuliert das Diktat in einen höflichen, versandfertigen E-Mail-Entwurf um.

### 3.3 Output, Zwischenablage & Verlauf (PWA)
* **Auto-Copy:** Sobald die API antwortet, wird der geglättete Text automatisch via `navigator.clipboard.writeText()` in die Zwischenablage kopiert (inklusive Toast-Benachrichtigung *„In Zwischenablage kopiert“* und manuellem Kopier-Button als Fallback).
* **Ergebnisanzeige:** Anzeige des geglätteten Textes (editierbar in einer `<textarea>`) sowie ein aufklappbarer Bereich für das Rohtranskript und die Verarbeitungszeit (ASR-Latenz vs. LLM-Latenz).
* **Lokaler Verlauf:** Speicherung der letzten 50 Diktate (Timestamp, Modus, geglätteter Text, Rohtranskript) in `IndexedDB` oder `localStorage` inklusive Löschfunktion und Ein-Klick-Kopieren.
* **Offline-Puffer (Resilienz):** Falls der Server kurzzeitig nicht erreichbar ist, bleibt die aufgenommene Audio-Blob-Datei im Arbeitsspeicher/IndexedDB erhalten, sodass ein erneuter Sendeversuch („Retry“) ohne Datenverlust möglich ist.

---

## 4. API-Spezifikation (`orchestrator-api`)

### 4.1 Authentifizierung
* Alle `/api/*`-Endpunkte erfordern den HTTP-Header:
  `Authorization: Bearer <API_SECRET_TOKEN>`
* Der Token wird in der `.env`-Datei des Servers definiert und in der PWA einmalig über ein Einstellungs-Modal eingegeben und im `localStorage` gespeichert.

### 4.2 Endpunkte

#### `GET /api/health`
Prüft die Erreichbarkeit von Orchestrator, ASR-Service und Ollama-Service.
* **Response (`200 OK`):**
  
```json
  {
    "status": "ok",
    "asr_ready": true,
    "llm_ready": true,
    "model_llm": "qwen2.5:3b"
  }
// Smusso PWA – recording, upload, clipboard, history, offline retry buffer.
const $ = (s) => document.querySelector(s);
const HISTORY_MAX = 50;
const HOLD_MS = 400; // Space held longer than this = push-to-talk, shorter = toggle

// ---------- IndexedDB (history + pending audio) ----------
const dbp = new Promise((resolve, reject) => {
  const req = indexedDB.open("smusso", 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore("history", { keyPath: "id", autoIncrement: true });
    req.result.createObjectStore("pending");
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function idb(store, mode, fn) {
  const db = await dbp;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const r = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(r?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const pendingGet = () => idb("pending", "readonly", (s) => s.get("current"));
const pendingSet = (v) => idb("pending", "readwrite", (s) => s.put(v, "current"));
const pendingDel = () => idb("pending", "readwrite", (s) => s.delete("current"));
const historyAll = () => idb("history", "readonly", (s) => s.getAll());
const historyDel = (id) => idb("history", "readwrite", (s) => s.delete(id));
const historyClear = () => idb("history", "readwrite", (s) => s.clear());
async function historyAdd(entry) {
  await idb("history", "readwrite", (s) => s.add(entry));
  const all = await historyAll();
  for (const e of all.slice(0, Math.max(0, all.length - HISTORY_MAX))) await historyDel(e.id);
}

// ---------- settings ----------
const settings = {
  get token() { return localStorage.getItem("smusso.token") || ""; },
  set token(v) { localStorage.setItem("smusso.token", v); },
  get autocopy() { return localStorage.getItem("smusso.autocopy") !== "0"; },
  set autocopy(v) { localStorage.setItem("smusso.autocopy", v ? "1" : "0"); },
  get mode() { return localStorage.getItem("smusso.mode") || "clean"; },
  set mode(v) { localStorage.setItem("smusso.mode", v); },
  get lang() { return localStorage.getItem("smusso.lang") || "auto"; },
  set lang(v) { localStorage.setItem("smusso.lang", v); },
};

// ---------- i18n ----------
const I18N = {
  en: {
    title: "Smusso – Dictation", settings: "Settings", modesLabel: "Processing mode",
    "mode.clean": "Clean", "mode.raw": "Raw", "mode.structured": "Bullet points", "mode.email": "Email",
    recStart: "Start recording", recStop: "Stop recording",
    idleHint: "Tap or press <kbd>Space</kbd> to record",
    pendingMsg: "Recording could not be sent.", retry: "Send again", discard: "Discard",
    result: "Result", copy: "Copy", reprocessAs: "Redo as:", rawDetails: "Raw transcript & timings",
    history: "History", clearAll: "Clear all", apiToken: "API token", language: "Language",
    langAuto: "System language", autocopy: "Copy automatically",
    shortcutsHint: "Tap Space = start/stop, hold = push-to-talk, <kbd>Esc</kbd> = cancel.",
    cancel: "Cancel", save: "Save", saved: "Saved",
    noToken: "No token", ready: "Ready", limited: "Limited", invalidToken: "Invalid token", offline: "Offline",
    isReady: "ready", notReady: "not ready",
    copied: "Copied to clipboard", autocopyBlocked: "Auto-copy blocked – tap “Copy”", copyFailed: "Copy failed",
    micDenied: "No microphone access: ", recCancelled: "Recording cancelled",
    recording: "Recording … (Esc = cancel)", processing: "Processing …",
    processingAs: (m) => `Processing as ${m} …`,
    done: "Done – tap or press Space for a new recording", doneShort: "Done", error: "Error: ",
    abortedSaved: "Cancelled – recording saved", unreachableSaved: "Server unreachable – recording saved",
    empty: "(empty)", noSpeech: "No speech detected",
    timings: (m, a, l, t) => `Mode: ${m} · ASR: ${a} ms · LLM: ${l} ms · Total: ${t} ms`,
    noDictations: "No dictations yet.", openInEditor: "Open in editor", deleteEntry: "Delete entry",
    confirmClear: "Delete the whole history?", discarded: "Recording discarded",
    pendingExists: "There is an unsent recording",
  },
  de: {
    title: "Smusso – Diktieren", settings: "Einstellungen", modesLabel: "Verarbeitungsmodus",
    "mode.clean": "Clean", "mode.raw": "Roh", "mode.structured": "Stichpunkte", "mode.email": "E-Mail",
    recStart: "Aufnahme starten", recStop: "Aufnahme stoppen",
    idleHint: "Tippen oder <kbd>Leertaste</kbd> zum Aufnehmen",
    pendingMsg: "Aufnahme konnte nicht gesendet werden.", retry: "Erneut senden", discard: "Verwerfen",
    result: "Ergebnis", copy: "Kopieren", reprocessAs: "Neu als:", rawDetails: "Rohtranskript & Zeiten",
    history: "Verlauf", clearAll: "Alles löschen", apiToken: "API-Token", language: "Sprache",
    langAuto: "Systemsprache", autocopy: "Automatisch kopieren",
    shortcutsHint: "Leertaste kurz drücken = Start/Stopp, gedrückt halten = Push-to-Talk, <kbd>Esc</kbd> = Abbrechen.",
    cancel: "Abbrechen", save: "Speichern", saved: "Gespeichert",
    noToken: "Kein Token", ready: "Bereit", limited: "Eingeschränkt", invalidToken: "Token ungültig", offline: "Offline",
    isReady: "bereit", notReady: "nicht bereit",
    copied: "In Zwischenablage kopiert", autocopyBlocked: "Auto-Kopieren blockiert – bitte „Kopieren“ tippen", copyFailed: "Kopieren fehlgeschlagen",
    micDenied: "Kein Mikrofonzugriff: ", recCancelled: "Aufnahme abgebrochen",
    recording: "Aufnahme läuft … (Esc = abbrechen)", processing: "Verarbeite …",
    processingAs: (m) => `Verarbeite als ${m} …`,
    done: "Fertig – tippen oder Leertaste für neue Aufnahme", doneShort: "Fertig", error: "Fehler: ",
    abortedSaved: "Abgebrochen – Aufnahme gespeichert", unreachableSaved: "Server nicht erreichbar – Aufnahme gespeichert",
    empty: "(leer)", noSpeech: "Keine Sprache erkannt",
    timings: (m, a, l, t) => `Modus: ${m} · ASR: ${a} ms · LLM: ${l} ms · Gesamt: ${t} ms`,
    noDictations: "Noch keine Diktate.", openInEditor: "Im Editor öffnen", deleteEntry: "Eintrag löschen",
    confirmClear: "Gesamten Verlauf löschen?", discarded: "Aufnahme verworfen",
    pendingExists: "Eine ungesendete Aufnahme ist vorhanden",
  },
};
let lang = "en";
// Missing key in the active language falls back to English.
const t = (k, ...a) => { const v = I18N[lang][k] ?? I18N.en[k] ?? k; return typeof v === "function" ? v(...a) : v; };
function applyI18n() {
  const sys = (navigator.language || "en").slice(0, 2).toLowerCase();
  lang = settings.lang !== "auto" ? settings.lang : sys;
  if (!(lang in I18N)) lang = "en";
  document.documentElement.lang = lang;
  document.title = t("title");
  document.querySelectorAll("[data-i18n]").forEach((e) => (e.textContent = t(e.dataset.i18n)));
  document.querySelectorAll("[data-i18n-html]").forEach((e) => (e.innerHTML = t(e.dataset.i18nHtml)));
  document.querySelectorAll("[data-i18n-aria]").forEach((e) => e.setAttribute("aria-label", t(e.dataset.i18nAria)));
}

// ---------- UI helpers ----------
let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2500);
}
const setStatus = (s) => ($("#status").textContent = s);
const setIdleStatus = () => ($("#status").innerHTML = t("idleHint")); // trusted constant, contains <kbd>
const currentMode = () => document.querySelector('input[name="mode"]:checked').value;
const modeLabel = (m) => t("mode." + m);

async function copy(text, auto = false) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t("copied"));
  } catch {
    toast(t(auto ? "autocopyBlocked" : "copyFailed"));
  }
}

// ---------- API ----------
class AuthError extends Error {}
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: `Bearer ${settings.token}` },
  });
  if (res.status === 401) throw new AuthError(t("invalidToken"));
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch {}
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function checkHealth() {
  const el = $("#health"), label = $("#health-label");
  if (!settings.token) { el.className = "health"; label.textContent = t("noToken"); label.title = ""; return; }
  try {
    const h = await api("/api/health");
    const ok = h.asr_ready && h.llm_ready;
    el.className = "health " + (ok ? "ok" : "warn");
    label.textContent = t(ok ? "ready" : "limited");
    label.title = `ASR: ${t(h.asr_ready ? "isReady" : "notReady")} · LLM (${h.model_llm}): ${t(h.llm_ready ? "isReady" : "notReady")}`;
  } catch (e) {
    el.className = "health err";
    label.textContent = t(e instanceof AuthError ? "invalidToken" : "offline");
    label.title = "";
  }
}

// ---------- recording ----------
let state = "idle"; // idle | starting | recording | busy
let rec, stream, audioCtx, rafId, stopAfterStart = false, cancelled = false;
let uploadAbort;

function pickMime() {
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

function setState(s) {
  state = s;
  document.body.classList.toggle("recording", s === "recording");
  document.body.classList.toggle("busy", s === "busy");
  $("#btn-record").setAttribute("aria-label", t(s === "recording" ? "recStop" : "recStart"));
}

async function startRecording() {
  if (state !== "idle") return;
  if (!settings.token) { openSettings(); return; }
  setState("starting");
  stopAfterStart = false;
  cancelled = false;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    setState("idle");
    setStatus(t("micDenied") + e.message);
    return;
  }
  const mimeType = pickMime();
  rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks = [];
  const mode = currentMode();
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    teardownAudio();
    if (cancelled) { setState("idle"); setStatus(t("recCancelled")); return; }
    const blob = new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" });
    submit({ blob, mode, ts: Date.now() });
  };
  rec.start();
  startMeter(stream);
  setState("recording");
  setStatus(t("recording"));
  if (stopAfterStart) stopRecording();
}

function stopRecording() {
  if (state === "starting") { stopAfterStart = true; return; }
  if (state !== "recording") return;
  setState("busy");
  setStatus(t("processing"));
  rec.stop();
}

function cancel() {
  if (state === "starting") { stopAfterStart = true; cancelled = true; return; }
  if (state === "recording") { cancelled = true; rec.stop(); return; }
  if (state === "busy" && uploadAbort) uploadAbort.abort();
}

function teardownAudio() {
  cancelAnimationFrame(rafId);
  stream?.getTracks().forEach((t) => t.stop());
  audioCtx?.close();
  audioCtx = null;
  $("#level-ring").style.transform = "";
  const c = $("#wave");
  c.getContext("2d").clearRect(0, 0, c.width, c.height);
}

function startMeter(stream) {
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  audioCtx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Uint8Array(analyser.fftSize);
  const canvas = $("#wave"), ctx = canvas.getContext("2d");
  const ring = $("#level-ring");
  const bars = new Array(100).fill(0);
  const color = getComputedStyle(document.documentElement).getPropertyValue("--rec") || "#e11d48";
  const loop = () => {
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += ((v - 128) / 128) ** 2;
    const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
    ring.style.transform = `scale(${1 + level * 0.35})`;
    bars.push(level); bars.shift();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = color;
    const w = canvas.width / bars.length, mid = canvas.height / 2;
    bars.forEach((l, i) => {
      const h = Math.max(2, l * canvas.height);
      ctx.fillRect(i * w + 1, mid - h / 2, w - 2, h);
    });
    rafId = requestAnimationFrame(loop);
  };
  loop();
}

// ---------- upload / retry ----------
function extFor(type) {
  return type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
}

async function submit(item) {
  setState("busy");
  setStatus(t("processing"));
  $("#pending").hidden = true;
  try { await pendingSet(item); } catch {} // persist first – no data loss if the tab dies
  const fd = new FormData();
  fd.append("file", item.blob, `audio.${extFor(item.blob.type)}`);
  fd.append("mode", item.mode);
  uploadAbort = new AbortController();
  try {
    const r = await api("/api/transcribe", { method: "POST", body: fd, signal: uploadAbort.signal });
    await pendingDel();
    await showResult(r, true);
    setStatus(t("done"));
  } catch (e) {
    if (e instanceof AuthError) openSettings();
    // 4xx (except auth) = unusable audio → don't keep retrying it
    if (e.status && e.status >= 400 && e.status < 500) {
      await pendingDel();
      setStatus(t("error") + e.message);
    } else {
      $("#pending").hidden = false;
      setStatus(t(e.name === "AbortError" ? "abortedSaved" : "unreachableSaved"));
    }
  } finally {
    uploadAbort = null;
    setState("idle");
  }
}

let lastRaw = "";
async function showResult(r, fresh) {
  lastRaw = r.raw;
  $("#result").hidden = false;
  $("#output").value = r.text;
  $("#raw").textContent = r.raw || t("empty");
  const tm = r.timings || {};
  $("#timings").textContent = t("timings", modeLabel(r.mode), tm.asr_ms ?? "–", tm.llm_ms ?? "–", tm.total_ms ?? "–");
  if (!r.text) { toast(t("noSpeech")); return; }
  if (settings.autocopy) await copy(r.text, true);
  if (fresh) {
    await historyAdd({ ts: Date.now(), mode: r.mode, text: r.text, raw: r.raw });
    renderHistory();
  }
}

async function reprocess(mode) {
  if (!lastRaw || state !== "idle") return;
  setState("busy");
  setStatus(t("processingAs", modeLabel(mode)));
  try {
    const r = await api("/api/process", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: lastRaw, mode }),
    });
    await showResult(r, true);
    setStatus(t("doneShort"));
  } catch (e) {
    if (e instanceof AuthError) openSettings();
    setStatus(t("error") + e.message);
  } finally {
    setState("idle");
  }
}

// ---------- history ----------
async function renderHistory() {
  const list = $("#history-list");
  const items = (await historyAll()).reverse();
  list.replaceChildren();
  if (!items.length) {
    const li = document.createElement("li");
    li.append(Object.assign(document.createElement("span"), { className: "empty", textContent: t("noDictations") }));
    list.append(li);
    return;
  }
  for (const e of items) {
    const li = document.createElement("li");
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${new Date(e.ts).toLocaleString(lang)} · ${modeLabel(e.mode)}`;
    const text = document.createElement("div");
    text.className = "text";
    text.textContent = e.text;
    text.title = t("openInEditor");
    text.onclick = () => showResult({ ...e, timings: {} }, false);
    const btns = document.createElement("div");
    btns.className = "btns";
    const c = Object.assign(document.createElement("button"), { className: "ghost small", textContent: t("copy") });
    c.onclick = () => copy(e.text);
    const d = Object.assign(document.createElement("button"), { className: "ghost small", textContent: "✕" });
    d.setAttribute("aria-label", t("deleteEntry"));
    d.onclick = async () => { await historyDel(e.id); renderHistory(); };
    btns.append(c, d);
    li.append(meta, text, btns);
    list.append(li);
  }
}

// ---------- settings dialog ----------
function openSettings() {
  $("#set-token").value = settings.token;
  $("#set-autocopy").checked = settings.autocopy;
  $("#set-lang").value = settings.lang;
  $("#settings").showModal();
}
$("#settings").addEventListener("close", () => {
  if ($("#settings").returnValue !== "save") return;
  settings.token = $("#set-token").value.trim();
  settings.autocopy = $("#set-autocopy").checked;
  if (settings.lang !== $("#set-lang").value) {
    settings.lang = $("#set-lang").value;
    applyI18n();
    setState(state); // re-label record button
    if (state === "idle") setIdleStatus();
    renderHistory();
  }
  checkHealth();
  toast(t("saved"));
});

// ---------- events ----------
$("#btn-record").addEventListener("click", (e) => {
  e.currentTarget.blur(); // keep Space reserved for our shortcut
  if (state === "idle") startRecording();
  else if (state === "recording" || state === "starting") stopRecording();
});
$("#btn-settings").onclick = openSettings;
$("#btn-copy").onclick = () => copy($("#output").value);
$("#btn-clear-history").onclick = async () => {
  if (confirm(t("confirmClear"))) { await historyClear(); renderHistory(); }
};
document.querySelectorAll("[data-reprocess]").forEach((b) => (b.onclick = () => reprocess(b.dataset.reprocess)));
document.querySelectorAll('input[name="mode"]').forEach((r) => {
  r.checked = r.value === settings.mode;
  r.onchange = () => (settings.mode = r.value);
});
$("#btn-retry").onclick = async () => { const p = await pendingGet(); if (p) submit(p); };
$("#btn-discard").onclick = async () => { await pendingDel(); $("#pending").hidden = true; setStatus(t("discarded")); };

const isTyping = (el) => el && (el.isContentEditable || ["TEXTAREA", "SELECT"].includes(el.tagName) ||
  (el.tagName === "INPUT" && !["radio", "checkbox", "button"].includes(el.type)));
let spaceDownAt = 0, startedByThisPress = false;
document.addEventListener("keydown", (e) => {
  if ($("#settings").open) return;
  if (e.key === "Escape") { cancel(); return; }
  if (e.code !== "Space" || isTyping(document.activeElement)) return;
  e.preventDefault();
  if (e.repeat) return;
  spaceDownAt = performance.now();
  startedByThisPress = state === "idle";
  if (startedByThisPress) startRecording();
  else if (state === "recording" || state === "starting") stopRecording();
});
document.addEventListener("keyup", (e) => {
  if (e.code !== "Space" || isTyping(document.activeElement) || $("#settings").open) return;
  e.preventDefault();
  if (startedByThisPress && performance.now() - spaceDownAt > HOLD_MS) stopRecording(); // push-to-talk release
  startedByThisPress = false;
});

// ---------- init ----------
(async () => {
  applyI18n();
  setState("idle");
  setIdleStatus();
  renderHistory();
  if (await pendingGet()) {
    $("#pending").hidden = false;
    setStatus(t("pendingExists"));
  }
  if (!settings.token) openSettings();
  checkHealth();
  setInterval(checkHealth, 30000);
  window.addEventListener("online", async () => {
    checkHealth();
    const p = await pendingGet();
    if (p && state === "idle") submit(p);
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
})();

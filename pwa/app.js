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
};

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
const currentMode = () => document.querySelector('input[name="mode"]:checked').value;
const MODE_LABEL = { clean: "Clean", raw: "Roh", structured: "Stichpunkte", email: "E-Mail" };

async function copy(text, auto = false) {
  try {
    await navigator.clipboard.writeText(text);
    toast("In Zwischenablage kopiert");
  } catch {
    toast(auto ? "Auto-Kopieren blockiert – bitte „Kopieren“ tippen" : "Kopieren fehlgeschlagen");
  }
}

// ---------- API ----------
class AuthError extends Error {}
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: `Bearer ${settings.token}` },
  });
  if (res.status === 401) throw new AuthError("Token ungültig");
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
  const el = $("#health");
  if (!settings.token) { el.className = "health"; el.title = "Kein Token"; return; }
  try {
    const h = await api("/api/health");
    const ok = h.asr_ready && h.llm_ready;
    el.className = "health " + (ok ? "ok" : "warn");
    el.title = `ASR: ${h.asr_ready ? "bereit" : "nicht bereit"} · LLM (${h.model_llm}): ${h.llm_ready ? "bereit" : "nicht bereit"}`;
  } catch (e) {
    el.className = "health err";
    el.title = e instanceof AuthError ? "Token ungültig" : "Server nicht erreichbar";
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
  $("#btn-record").setAttribute("aria-label", s === "recording" ? "Aufnahme stoppen" : "Aufnahme starten");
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
    setStatus("Kein Mikrofonzugriff: " + e.message);
    return;
  }
  const mimeType = pickMime();
  rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks = [];
  const mode = currentMode();
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    teardownAudio();
    if (cancelled) { setState("idle"); setStatus("Aufnahme abgebrochen"); return; }
    const blob = new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" });
    submit({ blob, mode, ts: Date.now() });
  };
  rec.start();
  startMeter(stream);
  setState("recording");
  setStatus("Aufnahme läuft … (Esc = abbrechen)");
  if (stopAfterStart) stopRecording();
}

function stopRecording() {
  if (state === "starting") { stopAfterStart = true; return; }
  if (state !== "recording") return;
  setState("busy");
  setStatus("Verarbeite …");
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
  setStatus("Verarbeite …");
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
    setStatus("Fertig – tippen oder Leertaste für neue Aufnahme");
  } catch (e) {
    if (e instanceof AuthError) openSettings();
    // 4xx (except auth) = unusable audio → don't keep retrying it
    if (e.status && e.status >= 400 && e.status < 500) {
      await pendingDel();
      setStatus("Fehler: " + e.message);
    } else {
      $("#pending").hidden = false;
      setStatus(e.name === "AbortError" ? "Abgebrochen – Aufnahme gespeichert" : "Server nicht erreichbar – Aufnahme gespeichert");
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
  $("#raw").textContent = r.raw || "(leer)";
  const t = r.timings || {};
  $("#timings").textContent =
    `Modus: ${MODE_LABEL[r.mode] || r.mode} · ASR: ${t.asr_ms ?? "–"} ms · LLM: ${t.llm_ms ?? "–"} ms · Gesamt: ${t.total_ms ?? "–"} ms`;
  if (!r.text) { toast("Keine Sprache erkannt"); return; }
  if (settings.autocopy) await copy(r.text, true);
  if (fresh) {
    await historyAdd({ ts: Date.now(), mode: r.mode, text: r.text, raw: r.raw });
    renderHistory();
  }
}

async function reprocess(mode) {
  if (!lastRaw || state !== "idle") return;
  setState("busy");
  setStatus(`Verarbeite als ${MODE_LABEL[mode]} …`);
  try {
    const r = await api("/api/process", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: lastRaw, mode }),
    });
    await showResult(r, true);
    setStatus("Fertig");
  } catch (e) {
    if (e instanceof AuthError) openSettings();
    setStatus("Fehler: " + e.message);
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
    li.innerHTML = '<span class="empty">Noch keine Diktate.</span>';
    list.append(li);
    return;
  }
  for (const e of items) {
    const li = document.createElement("li");
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${new Date(e.ts).toLocaleString("de-DE")} · ${MODE_LABEL[e.mode] || e.mode}`;
    const text = document.createElement("div");
    text.className = "text";
    text.textContent = e.text;
    text.title = "Im Editor öffnen";
    text.onclick = () => showResult({ ...e, timings: {} }, false);
    const btns = document.createElement("div");
    btns.className = "btns";
    const c = Object.assign(document.createElement("button"), { className: "ghost small", textContent: "Kopieren" });
    c.onclick = () => copy(e.text);
    const d = Object.assign(document.createElement("button"), { className: "ghost small", textContent: "✕" });
    d.setAttribute("aria-label", "Eintrag löschen");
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
  $("#settings").showModal();
}
$("#settings").addEventListener("close", () => {
  if ($("#settings").returnValue !== "save") return;
  settings.token = $("#set-token").value.trim();
  settings.autocopy = $("#set-autocopy").checked;
  checkHealth();
  toast("Gespeichert");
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
  if (confirm("Gesamten Verlauf löschen?")) { await historyClear(); renderHistory(); }
};
document.querySelectorAll("[data-reprocess]").forEach((b) => (b.onclick = () => reprocess(b.dataset.reprocess)));
document.querySelectorAll('input[name="mode"]').forEach((r) => {
  r.checked = r.value === settings.mode;
  r.onchange = () => (settings.mode = r.value);
});
$("#btn-retry").onclick = async () => { const p = await pendingGet(); if (p) submit(p); };
$("#btn-discard").onclick = async () => { await pendingDel(); $("#pending").hidden = true; setStatus("Aufnahme verworfen"); };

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
  renderHistory();
  if (await pendingGet()) {
    $("#pending").hidden = false;
    setStatus("Eine ungesendete Aufnahme ist vorhanden");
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

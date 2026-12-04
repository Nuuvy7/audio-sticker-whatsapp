const $ = (id) => document.getElementById(id);
let ready = false;
let assets = null;

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || typeof data.type !== "string") return;
  if (data.type === "WASM_EXT_READY") {
    ready = true;
    $("ext-status").textContent = `Ekstensi siap (v${data.version || "?"}) — tab WhatsApp Web harus sudah login.`;
    $("send").disabled = !(ready && assets);
  }
  if (data.type === "WASM_SEND_RESULT") {
    $("status").textContent = data.ok
      ? `Terkirim ke ${data.chatName || "chat"}.`
      : `Gagal: ${data.error || "unknown"}`;
  }
});
window.postMessage({ type: "WASM_PING" }, "*");

async function filePayload(file) {
  if (!file) return null;
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return { name: file.name, data: btoa(s) };
}

$("generate").addEventListener("click", async () => {
  const media = $("media").files[0];
  if (!media) { $("status").textContent = "Pilih file audio/video dulu."; return; }
  $("status").textContent = "Encode lokal…";
  $("generate").disabled = true;
  try {
    const req = {
      audio: await filePayload(media),
      cover: await filePayload($("cover").files[0]),
      start: Number($("start").value),
      duration: Number($("duration").value),
      hasVideo: media.type.startsWith("video/"),
    };
    const res = await fetch("/api/render", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    assets = json;
    const webp = `data:image/webp;base64,${json.webpBase64}`;
    const ogg = `data:audio/ogg;base64,${json.oggBase64}`;
    $("webp").src = webp;
    $("ogg").src = ogg;
    $("preview").hidden = false;
    $("send").disabled = !ready;
    $("status").textContent = `Selesai — ${json.durationSec.toFixed(1)}s, WebP 512x512 + Opus OGG 48 kHz.`;
  } catch (err) {
    $("status").textContent = `Gagal: ${err.message}`;
  } finally {
    $("generate").disabled = false;
  }
});

$("send").addEventListener("click", () => {
  if (!assets || !ready) return;
  $("status").textContent = "Kirim lewat WhatsApp Web…";
  window.postMessage({
    type: "WASM_SEND_STICKER",
    requestId: `local-${Date.now()}`,
    payload: {
      name: $("name").value || "Sticker Lokal",
      durationSec: assets.durationSec,
      webpBase64: assets.webpBase64,
      oggBase64: assets.oggBase64,
      target: "self",
    },
  }, "*");
});

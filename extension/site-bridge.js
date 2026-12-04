(() => {
  // Announce presence to whatsappaudiostickermaker.com
  window.postMessage({ type: "WASM_EXT_READY", version: "1.0.4" }, "*");

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;

    if (event.data.type === "WASM_PING") {
      window.postMessage({ type: "WASM_EXT_READY", version: "1.0.4" }, "*");
      return;
    }

    if (event.data.type === "WASM_SEND_STICKER") {
      const requestId = event.data.requestId;
      chrome.runtime.sendMessage(
        { type: "SEND_AUDIO_STICKER", payload: event.data.payload },
        (response) => {
          const err = chrome.runtime.lastError;
          window.postMessage(
            {
              type: "WASM_SEND_RESULT",
              requestId,
              ok: !err && Boolean(response?.ok),
              error: err ? err.message : response?.error || null,
              chatName: response?.chatName || null,
            },
            "*"
          );
        }
      );
    }
  });
})();

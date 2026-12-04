chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "SEND_AUDIO_STICKER") return false;

  handleSendSticker(message.payload)
    .then((res) => sendResponse(res))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    );

  return true; // keep channel open for async response
});

async function handleSendSticker(payload) {
  const tabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
  if (!tabs || tabs.length === 0) {
    await chrome.tabs.create({ url: "https://web.whatsapp.com/", active: true });
    return {
      ok: false,
      error:
        "WhatsApp Web was not open. We opened web.whatsapp.com — sign in, wait for your chats to load, then click Send to WhatsApp again.",
    };
  }

  const targetTab = tabs[0];
  if (!targetTab.id) {
    return { ok: false, error: "Could not access the WhatsApp Web tab." };
  }

  const results = await chrome.scripting.executeScript({
    target: { tabId: targetTab.id },
    world: "MAIN",
    func: deliverStickerInsideWhatsAppWeb,
    args: [payload],
  });

  const injectionError = results?.[0]?.error;
  if (injectionError) {
    return {
      ok: false,
      error: `Injection failed: ${
        injectionError instanceof Error
          ? injectionError.message
          : String(injectionError)
      }`,
    };
  }

  const outcome = results?.[0]?.result;
  if (!outcome) {
    return {
      ok: false,
      error: "No response from WhatsApp Web. Please refresh web.whatsapp.com.",
    };
  }
  return outcome;
}

/**
 * Executed in web.whatsapp.com MAIN world.
 */
async function deliverStickerInsideWhatsAppWeb(payload) {
  function resolveModule(name) {
    if (typeof window.importNamespace === "function") {
      try {
        const mod = window.importNamespace(name);
        if (mod) return mod;
      } catch {
        // fallback to window.require
      }
    }
    if (typeof window.require === "function") {
      return window.require(name);
    }
    throw new Error("WhatsApp Web is still loading. Wait a moment and retry.");
  }

  async function resolveModuleAsync(name) {
    try {
      return resolveModule(name);
    } catch {
      if (typeof window.requireLazy === "function") {
        await new Promise((resolve, reject) => {
          const t = setTimeout(
            () => reject(new Error(`Timed out loading ${name}`)),
            10000
          );
          window.requireLazy([name], () => {
            clearTimeout(t);
            resolve();
          });
        });
        return resolveModule(name);
      }
      throw new Error(`WhatsApp module ${name} unavailable.`);
    }
  }

  function resolveDefault(name) {
    const m = resolveModule(name);
    return m && m.default !== undefined ? m.default : m;
  }

  function resolveExport(mod, key) {
    if (!mod) return undefined;
    if (mod[key] !== undefined) return { owner: mod, value: mod[key] };
    if (mod.default && mod.default[key] !== undefined) {
      return { owner: mod.default, value: mod.default[key] };
    }
    return undefined;
  }

  function b64ToUint8(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function toBase64(val) {
    if (!val) return null;
    if (typeof val === "string") return val;
    const bytes = val instanceof Uint8Array ? val : new Uint8Array(val);
    let s = "";
    for (let i = 0; i < bytes.length; i++) {
      s += String.fromCharCode(bytes[i]);
    }
    return btoa(s);
  }

  function createSafeStub() {
    const fn = () => stub;
    const stub = new Proxy(fn, {
      get(_target, prop) {
        if (prop === "then") return undefined;
        if (prop === Symbol.toPrimitive) return () => "";
        return stub;
      },
      apply() {
        return stub;
      },
    });
    return stub;
  }

  let step = "init";
  try {
    // 1. Enable sound sticker AB props locally so audio isn't stripped on send
    step = "enable_flags";
    const soundProps = [
      "sound_stickers_consumption_enabled",
      "sound_stickers_creation_enabled",
      "sound_stickers_audio_playing_enabled",
    ];
    try {
      const abMod = resolveModule("WAWebABProps");
      const found = resolveExport(abMod, "getABPropConfigValue");
      if (
        found &&
        typeof found.value === "function" &&
        !found.value.__wasmPatched
      ) {
        const origFn = found.value;
        const patched = function (propName) {
          if (soundProps.includes(propName)) return true;
          return origFn.apply(this, arguments);
        };
        patched.__wasmPatched = true;
        found.owner.getABPropConfigValue = patched;
      }
    } catch {
      // continue if prop module differs
    }

    try {
      const gatingMod = resolveModule("WAWebSoundStickerGating");
      for (const fnName of [
        "isSoundStickerCreationEnabled",
        "isSoundStickerConsumptionEnabled",
        "isSoundStickerPlaybackEnabled",
        "isSoundStickersCreationEnabled",
        "isSoundStickersConsumptionEnabled",
        "isSoundStickersAudioPlayingEnabled",
      ]) {
        const g = resolveExport(gatingMod, fnName);
        if (g && typeof g.value === "function") {
          g.owner[fnName] = () => true;
        }
      }
    } catch {
      // optional gating override
    }

    // 2. Locate destination chat (open chat if requested, otherwise "Message Yourself")
    step = "locate_chat";
    const chatCollMod = resolveModule("WAWebChatCollection");
    const chatColl = resolveExport(chatCollMod, "ChatCollection")?.value;

    let chat = null;
    if (payload.target === "active") {
      chat = chatColl?.getActive?.() || null;
      if (!chat) {
        return {
          ok: false,
          error:
            "Open any chat in WhatsApp Web first, or switch destination to 'Message Yourself'.",
        };
      }
    } else {
      const meMod = resolveModule("WAWebUserPrefsMeUser");
      let firstWid = null;
      for (const getterName of [
        "getMaybeMePnUser",
        "getMeUserOrThrow",
        "getMaybeMeLidUser",
        "getMaybeMeUser",
        "getMeUser",
      ]) {
        try {
          const found = resolveExport(meMod, getterName);
          if (found && typeof found.value === "function") {
            const wid = found.value.call(found.owner);
            if (!wid) continue;
            firstWid = firstWid || wid;
            const foundChat =
              chatColl?.get?.(wid) ||
              chatColl?.get?.(String(wid._serialized || wid));
            if (foundChat) {
              chat = foundChat;
              break;
            }
          }
        } catch {
          // try next getter
        }
      }

      if (!chat && firstWid) {
        try {
          const findMod = await resolveModuleAsync("WAWebFindChatAction");
          const fn = resolveExport(findMod, "findOrCreateLatestChat");
          if (fn && typeof fn.value === "function") {
            const res = await fn.value.call(
              fn.owner,
              firstWid,
              "forwardSelectedModals"
            );
            chat = res?.chat || res || null;
          }
        } catch {
          // try models scan below
        }
      }

      if (!chat && chatColl?.getModelsArray) {
        chat =
          chatColl
            .getModelsArray()
            .find((c) => c?.isMe) || null;
      }
    }

    if (!chat) {
      return {
        ok: false,
        error:
          "Could not locate your 'Message Yourself' chat. Click your own chat in web.whatsapp.com or choose 'Open Chat Tab'.",
      };
    }

    // 3. Encrypt & upload the OGG Opus audio clip
    step = "upload_audio";
    const oggBytes = b64ToUint8(payload.oggBase64);
    const oggBlob = new Blob([oggBytes], { type: "audio/ogg; codecs=opus" });

    const mmsTypesMod = resolveModule("WAWebMmsMediaTypes");
    const MEDIA_TYPES =
      resolveExport(mmsTypesMod, "MEDIA_TYPES")?.value || mmsTypesMod;
    const audioType = MEDIA_TYPES?.AUDIO || "audio";

    let uploadOrigin = 1;
    try {
      const originMod = resolveModule("WAWebMediaGetUploadOriginForChat");
      if (typeof originMod === "function") {
        uploadOrigin = originMod(chat);
      } else if (typeof originMod?.default === "function") {
        uploadOrigin = originMod.default(chat);
      } else {
        const fn = resolveExport(originMod, "getUploadOriginForChat");
        if (fn && typeof fn.value === "function") {
          uploadOrigin = fn.value.call(fn.owner, chat);
        }
      }
    } catch {
      uploadOrigin = 1;
    }

    const noopQpl = createSafeStub();
    const uploadParams = {
      blob: oggBlob,
      type: audioType,
      signal: new AbortController().signal,
      uploadQpl: noopQpl,
      uploadOrigin,
      fileOrigin: undefined,
      userUploadAttemptCount: 0,
      forwardedFromWeb: false,
      isViewOnce: false,
      isHdPhoto: false,
    };

    let metrics = createSafeStub();
    try {
      const metricsMod = await resolveModuleAsync(
        "WAWebCreateMediaUploadMetrics"
      );
      const metricsFn =
        typeof metricsMod === "function"
          ? metricsMod
          : typeof metricsMod?.default === "function"
          ? metricsMod.default
          : resolveExport(metricsMod, "createMediaUploadMetrics")?.value;
      if (typeof metricsFn === "function") {
        const candidate = metricsFn(uploadParams);
        if (candidate) metrics = candidate;
      }
    } catch {
      // keep safe stub
    }

    let uploadRes;
    try {
      const mainUploadMod = await resolveModuleAsync(
        "WAWebUploadManagerMainThread"
      );
      const fn = resolveExport(mainUploadMod, "encryptAndUpload");
      if (!fn || typeof fn.value !== "function") {
        throw new Error("MainThread encryptAndUpload unavailable");
      }
      uploadRes = await fn.value.call(fn.owner, uploadParams, metrics);
    } catch {
      const fallbackMod = await resolveModuleAsync("WAWebUploadManager");
      const fn = resolveExport(fallbackMod, "encryptAndUpload");
      if (!fn || typeof fn.value !== "function") {
        throw new Error("UploadManager encryptAndUpload unavailable");
      }
      uploadRes = await fn.value.call(fn.owner, uploadParams, metrics);
    }

    const hashBuf = await crypto.subtle.digest("SHA-256", oggBytes);
    const filehash = toBase64(new Uint8Array(hashBuf));

    const stickerAudio = {
      deprecatedMms3Url: uploadRes.url || undefined,
      directPath: uploadRes.directPath,
      mediaKey: toBase64(uploadRes.mediaKey),
      mediaKeyTimestamp: uploadRes.mediaKeyTimestamp,
      filehash,
      encFilehash: toBase64(uploadRes.encFilehash),
      size: oggBytes.length,
      mimetype: "audio/ogg; codecs=opus",
      duration: Math.max(1, Math.round(Number(payload.durationSec) || 3)),
    };

    try {
      const soundUtilsMod = resolveModule("WAWebSoundStickerUtils");
      const isComplete = resolveExport(
        soundUtilsMod,
        "isCompleteStickerAudio"
      );
      if (
        isComplete &&
        typeof isComplete.value === "function" &&
        !isComplete.value.call(isComplete.owner, stickerAudio)
      ) {
        return {
          ok: false,
          error: "WhatsApp rejected the audio upload payload.",
        };
      }
    } catch {
      // proceed if helper changed
    }

    // 4. Send animated WebP + stickerAudio as a WhatsApp Sound Sticker
    step = "send_sticker";
    const webpBytes = b64ToUint8(payload.webpBase64);
    const webpBlob = new Blob([webpBytes], { type: "image/webp" });
    const Opaque = resolveDefault("WAWebMediaOpaqueData");
    const opaqueSticker = await Opaque.createFromData(webpBlob, "image/webp");
    const MediaPrep = resolveDefault("WAWebMediaPrep");

    const prep = new MediaPrep(
      "sticker",
      Promise.resolve({
        type: "sticker",
        mediaBlob: opaqueSticker,
        mimetype: "image/webp",
        size: webpBlob.size,
        fullWidth: 512,
        fullHeight: 512,
        isAnimated: true,
        emojis: ["🔊"],
      })
    );

    const sendRes = await prep.sendToChat({
      chat,
      options: { stickerAudio },
    });

    const resultMod = resolveModule("WAWebSendMsgResultAction");
    const SendMsgResult = resolveExport(resultMod, "SendMsgResult")?.value;
    const OK = SendMsgResult?.OK ?? "OK";
    if (sendRes?.messageSendResult && sendRes.messageSendResult !== OK) {
      return {
        ok: false,
        error: `WhatsApp send failed (${String(sendRes.messageSendResult)}).`,
      };
    }

    return {
      ok: true,
      chatName: chat.formattedTitle || chat.name || "Your WhatsApp Chat",
    };
  } catch (err) {
    return {
      ok: false,
      error: `[${step}] ${
        err instanceof Error
          ? err.message
          : "Unexpected error inside WhatsApp Web."
      }`,
    };
  }
}

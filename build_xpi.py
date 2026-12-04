#!/usr/bin/env python3
"""Build flat XPI for Zen/Firefox from extension/."""
import pathlib, zipfile
root = pathlib.Path(__file__).resolve().parent
src = root / "extension"
out = root / "audio-sticker-whatsapp-local@windflower.local.xpi"
files = ["manifest.json", "background.js", "site-bridge.js", "popup.html",
         "icons/icon16.png", "icons/icon48.png", "icons/icon128.png"]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for rel in files:
        z.write(src / rel, rel)
print(f"{out} ({out.stat().st_size} bytes)")

#!/usr/bin/env python3
"""Self-check: generate real WebP + Opus OGG locally, verify no site watermark."""
import base64, json, pathlib, subprocess, sys, tempfile
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import server

FF = server.FFMPEG
FP = server.FFPROBE
code = pathlib.Path(server.__file__).read_text()
assert "drawtext" not in code and "overlay" not in code.split("def render_assets")[1].split("class Handler")[0], \
    "render path must not draw an overlay"
assert "whatsappaudiostickermaker" not in code, "local generator must not embed site branding"

with tempfile.TemporaryDirectory() as td:
    d = pathlib.Path(td)
    audio = d / "in.ogg"
    cover = d / "cover.png"
    subprocess.run([FF, "-y", "-v", "error", "-f", "lavfi",
                    "-i", "sine=frequency=440:duration=2", "-c:a", "libopus", str(audio)], check=True)
    subprocess.run([FF, "-y", "-v", "error", "-f", "lavfi",
                    "-i", "color=c=red:s=300x300:d=1", "-frames:v", "1", str(cover)], check=True)
    res = server.render_assets(audio.read_bytes(), "ogg", cover.read_bytes(), "png", 0.2, 1.5)
    webp = base64.b64decode(res["webpBase64"])
    ogg = base64.b64decode(res["oggBase64"])
    (d / "out.webp").write_bytes(webp)
    (d / "out.ogg").write_bytes(ogg)
    streams = []
    for f in ("out.webp", "out.ogg"):
        info = json.loads(subprocess.run(
            [FP, "-v", "error", "-show_entries", "stream=codec_name,width,height,sample_rate",
             "-of", "json", str(d / f)],
            capture_output=True, text=True, check=True).stdout)
        streams.extend(info["streams"])
    assert any(s.get("codec_name") == "webp" and s.get("width") == 512 and s.get("height") == 512 for s in streams), streams
    assert any(s.get("codec_name") == "opus" and s.get("sample_rate") == "48000" for s in streams), streams
    assert b"whatsappaudiostickermaker" not in webp and b"whatsappaudiostickermaker" not in ogg
    assert round(res["durationSec"], 1) == 1.5
    print(f"OK webp={len(webp)}B ogg={len(ogg)}B streams={streams}")

#!/usr/bin/env python3
"""Local-only sound-sticker asset generator. No uploads, no watermark, no CDN."""
import argparse
import base64
import json
import pathlib
import shutil
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent
FFMPEG = shutil.which("ffmpeg") or "/home/flos/.hermes/tools/ffmpeg-9.0.1-linux-x64/bin/ffmpeg"
FFPROBE = str(pathlib.Path(FFMPEG).with_name("ffprobe"))
CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; media-src 'self' data: blob:; "
    "connect-src 'self'; frame-ancestors 'none'"
)
SAFE_EXT = {"mp3", "wav", "m4a", "ogg", "opus", "webm", "mp4", "mov", "aac", "flac"}

def decode_b64(value):
    return base64.b64decode(value, validate=True)

def encode_b64(path):
    return base64.b64encode(pathlib.Path(path).read_bytes()).decode("ascii")

def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode != 0:
        raise RuntimeError((p.stderr or p.stdout).strip()[-1200:])
    return p.stdout

def probe(path, entries):
    return run([FFPROBE, "-v", "error", "-show_entries", entries,
                "-of", "json", str(path)])

def render_assets(audio, audio_ext, cover, cover_ext, start, duration, has_video=False):
    """Return base64 WebP + Opus OGG generated entirely on this machine."""
    if audio_ext.lower() not in SAFE_EXT:
        raise ValueError("unsupported audio extension: " + audio_ext)
    start = max(0.0, min(float(start), 600.0))
    duration = max(0.4, min(float(duration), 10.0))
    out = {}
    with tempfile.TemporaryDirectory(prefix="audio-sticker-") as td:
        d = pathlib.Path(td)
        src = d / ("input." + audio_ext.lower())
        src.write_bytes(audio)
        ogg = d / "sticker.ogg"
        webp = d / "cover.webp"
        vf = "scale=512:512:force_original_aspect_ratio=increase,crop=512:512"
        # Audio: 48 kHz stereo Opus in OGG. Single input, no text filter, no metadata tag.
        run([FFMPEG, "-y", "-v", "error", "-i", str(src), "-ss", str(start),
             "-t", str(duration), "-vn", "-ac", "2", "-ar", "48000",
             "-c:a", "libopus", "-b:a", "96k", "-map_metadata", "-1", str(ogg)])
        # Cover: crop 512x512. User image wins; otherwise first frame of video; else plain colour.
        if cover:
            cov = d / ("cover_in." + (cover_ext or "png").lower())
            cov.write_bytes(cover)
            run([FFMPEG, "-y", "-v", "error", "-i", str(cov), "-vf", vf,
                 "-frames:v", "1", "-c:v", "libwebp", "-q:v", "90",
                 "-map_metadata", "-1", str(webp)])
        elif has_video:
            run([FFMPEG, "-y", "-v", "error", "-ss", str(start), "-i", str(src),
                 "-vf", vf, "-frames:v", "1", "-c:v", "libwebp", "-q:v", "90",
                 "-map_metadata", "-1", str(webp)])
        else:
            run([FFMPEG, "-y", "-v", "error", "-f", "lavfi",
                 "-i", "color=c=0x25D366:s=512x512:d=1", "-frames:v", "1",
                 "-c:v", "libwebp", "-q:v", "90", "-map_metadata", "-1", str(webp)])
        info = json.loads(probe(webp, "stream=width,height"))
        stream = info["streams"][0]
        if stream["width"] != 512 or stream["height"] != 512:
            raise RuntimeError("cover is not 512x512")
        out["webpBase64"] = encode_b64(webp)
        out["oggBase64"] = encode_b64(ogg)
        out["durationSec"] = duration
    return out

class Handler(BaseHTTPRequestHandler):
    server_version = "LocalAudioSticker/1.0"

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        files = {"/": ("index.html", "text/html; charset=utf-8"),
                 "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                 "/styles.css": ("styles.css", "text/css; charset=utf-8")}
        item = files.get(path)
        if not item:
            self._send(404, b'{"error":"not found"}')
            return
        self._send(200, (ROOT / item[0]).read_bytes(), item[1])

    def do_POST(self):
        if self.path.split("?", 1)[0] != "/api/render":
            self._send(404, b'{"error":"not found"}')
            return
        try:
            n = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(n))
            audio = decode_b64(req["audio"]["data"])
            audio_ext = pathlib.Path(req["audio"].get("name", "input.mp3")).suffix.lstrip(".") or "mp3"
            cover_raw = req.get("cover", {}).get("data")
            cover = decode_b64(cover_raw) if cover_raw else None
            cover_ext = pathlib.Path(req.get("cover", {}).get("name", "cover.png")).suffix.lstrip(".") or "png"
            result = render_assets(
                audio, audio_ext, cover, cover_ext,
                req.get("start", 0), req.get("duration", 5),
                bool(req.get("hasVideo")),
            )
            self._send(200, json.dumps(result).encode())
        except Exception as exc:
            self._send(400, json.dumps({"error": str(exc)}).encode())

    def log_message(self, fmt, *args):
        pass

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(f"Local audio sticker maker: http://127.0.0.1:{a.port} (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()

if __name__ == "__main__":
    main()

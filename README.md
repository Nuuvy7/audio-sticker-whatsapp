# audio-sticker-whatsapp

Recreate lokal untuk WhatsApp Audio Sticker Maker: generate WebP 512x512 + Opus OGG 48 kHz **di mesin sendiri**, lalu kirim lewat WhatsApp Web. Tanpa upload ke situs, tanpa worker pihak ketiga, tanpa watermark.

## Kenapa ini lebih aman

Situs asli menyimpan aset lewat `POST /api/stickers` dan punya jalur kirim via worker `wa-audio-sticker-worker.onrender.com` dengan pairing code. Kode `script9.js` juga memanggil `includeWatermark:!0` dan menggambar teks `whatsappaudiostickermaker.com` ke cover. Repo ini memotong dua jalur itu: tidak ada fetch keluar, tidak ada pairing, tidak ada overlay.

## Pakai

```sh
python3 server.py
```

Buka `http://127.0.0.1:8765`. Pilih audio/video, cover opsional, atur start + durasi (0.4-10s), klik **Generate**, lalu **Send to WhatsApp**. Server hanya listen di `127.0.0.1`.

Butuh ekstensi lokal: build dengan `python3 build_xpi.py`, lalu pasang `audio-sticker-whatsapp-local@windflower.local.xpi` ke Zen/Firefox (`about:debugging` → Load Temporary Add-on, atau sideload ke profil). Tab `https://web.whatsapp.com` harus sudah login dan chat_dimuat sebelum kirim.

## Cek

```sh
python3 tests/smoke_test.py
```

Test generates aset nyata pakai FFmpeg lokal lalu verifikasi `webp 512x512`, `opus 48000`, dan tidak ada string branding situs.

## Catatan

- Kirim tetap pakai modul internal WhatsApp Web lewat ekstensi; modul itu bisa berubah setelah WA Web update.
- Caption sengaja tidak diimplementasikan: caption juga teks overlay dan bukan bagian dari sticker audio inti. Tambahkan kalau memang diperlukan.
- FFmpeg dipakai dari PATH atau `/home/flos/.hermes/tools/ffmpeg-9.0.1-linux-x64/bin/ffmpeg`.

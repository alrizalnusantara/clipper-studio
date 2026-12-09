# Panduan Setup GitHub Actions — Daily Clipper Studio (24/7 Cloud)

Dengan GitHub Actions, `Daily Clipper Studio` berjalan **100% di cloud tiap hari jam 07:00 WIB** walaupun PC/laptop dalam keadaan mati.

---

## Langkah 1 — Buat Private Repository di GitHub
1. Buka https://github.com/new
2. Beri nama repo, misalnya **`clipper-studio`**
3. Pilih **Private** (wajib agar histori & konfigurasi aman), lalu klik **Create repository** (jangan centang README/.gitignore).

## Langkah 2 — Push Folder `clipper-studio` ke GitHub
Jalankan di PowerShell:
```powershell
cd "G:\My Drive\Personal\Project\clipper-studio"
git init
git branch -M main
git add .
git commit -m "init: clipper studio with GitHub Actions"
git remote add origin https://github.com/<USERNAME_GITHUB_KAMU>/clipper-studio.git
git push -u origin main
```
*(Tenang: `.env`, `client_secret.json`, `youtube_token.json`, dan folder `output/` sudah otomatis diabaikan oleh `.gitignore` sehingga tidak ikut ter-push.)*

## Langkah 3 — Tambahkan 3 GitHub Secrets
Buka repo kamu di GitHub → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**, lalu tambahkan:

| Nama Secret | Isinya |
| :--- | :--- |
| `GEMINI_API_KEY` | API key gratis dari https://aistudio.google.com/apikey (dipakai untuk memilih segmen viral dari transkrip) |
| `YT_CLIENT_SECRET_JSON` | Copy-paste seluruh isi file `client_secret.json` di folder ini |
| `YT_TOKEN_JSON` | Copy-paste seluruh isi file `youtube_token.json` di folder ini |
| `YT_COOKIES_TXT` *(opsional)* | Hanya diisi jika YouTube memblokir IP server GitHub saat download (`yt-dlp` butuh cookies Netscape format) |

## Langkah 4 — Test Run Manual di GitHub
1. Buka tab **Actions** di repo GitHub kamu.
2. Pilih workflow **Daily Clipper Studio** di sisi kiri.
3. Klik **Run workflow** (kamu bisa coba centang `dry_run = true` dulu untuk tes render tanpa upload, atau langsung `false` untuk langsung schedule ke YouTube).
4. Setelah jalan, workflow akan otomatis berjalan **setiap hari pukul 07:00 WIB (`00:00 UTC`)** walaupun PC mati!

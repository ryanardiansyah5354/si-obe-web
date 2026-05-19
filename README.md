# SI-OBE — Generator RPS

**Sistem Informasi Otomatisasi Bahan ajar & Evaluasi.**
Aplikasi web untuk menyusun **Rencana Pembelajaran Semester (RPS)** berbasis AI, selaras dengan KKNI.
Dikembangkan oleh **LPMPP Universitas Siliwangi** — Kapus Pengkajian dan Pengembangan Kurikulum.

## Sorotan

- Lima langkah terpandu: Identitas → CPMK → Rencana 16 Pertemuan → Tabel RPS → Komponen Penilaian
- Setiap langkah dapat di-generate dengan Claude AI (Anthropic)
- Modul ajar & instrumen-rubrik bisa diunduh sebagai file Word `.docx` asli (bukan trik HTML)
- **Bring-your-own-key** — setiap dosen memakai API key Anthropic miliknya sendiri, biaya pemakaian
  ditagih ke akun masing-masing. LPMPP tidak menanggung biaya pemakaian dan tidak perlu sistem login.

## Stack

- **Frontend:** Vite + React 18 + Tailwind CSS + lucide-react
- **Backend:** Express (proxy aman, key dosen diteruskan tanpa disimpan di server)
- **Word export:** library `docx` (server-side)
- **AI:** Claude Sonnet 4 (Anthropic)

---

## A. Menjalankan secara lokal

### 1. Prasyarat

- [Node.js](https://nodejs.org/) versi **18 atau lebih baru**

### 2. Install & jalankan

```powershell
cd "si-obe-web"
npm install
npm run dev
```

Buka [http://localhost:5173](http://localhost:5173). Saat pertama kali dibuka, akan muncul dialog
untuk memasukkan API key Anthropic — ikuti instruksi di dalamnya.

### 3. Build produksi (lokal)

```powershell
npm run build
npm start
```

Server tunggal akan berjalan di [http://localhost:3001](http://localhost:3001) yang melayani
file statis hasil build + endpoint `/api/*`.

---

## B. Deploy ke Railway (RECOMMENDED — agar dapat diakses semua dosen)

[Railway](https://railway.app) adalah platform hosting Node.js paling sederhana. Tersedia free tier
($5 kredit bulanan untuk proyek pribadi) dan paket Hobby ($5/bulan flat) yang sangat cukup untuk
aplikasi ini karena beban server ringan — kerja berat ada di Anthropic.

### Langkah-langkah

1. **Push kode ke GitHub**
   - Buat repo baru di [github.com/new](https://github.com/new), beri nama `si-obe-web`
   - Dari folder ini, jalankan:
     ```powershell
     git init
     git add .
     git commit -m "initial commit"
     git branch -M main
     git remote add origin https://github.com/<USERNAME>/si-obe-web.git
     git push -u origin main
     ```

2. **Daftar Railway & buat project**
   - Buka [railway.app](https://railway.app/), klik **Login with GitHub**
   - Klik **New Project** → **Deploy from GitHub repo** → pilih repo `si-obe-web`
   - Railway otomatis mendeteksi Node, menjalankan `npm ci`, `npm run build`, lalu `npm start`
   - Konfigurasi `railway.json` di repo ini sudah mengarahkan Railway:
     - build command: `npm ci && npm run build`
     - start command: `npm start`
     - health check: `GET /api/health`

3. **Generate public URL**
   - Buka tab **Settings** project di Railway → **Networking** → **Generate Domain**
   - Anda dapat URL seperti `si-obe-web-production.up.railway.app` — bagikan ke dosen

4. **(Opsional) Custom domain UNSIL**
   - Di **Settings → Networking**, klik **Custom Domain** dan masukkan misalnya `si-obe.unsil.ac.id`
   - Tambahkan record `CNAME` di DNS UNSIL sesuai instruksi Railway
   - Railway otomatis menerbitkan sertifikat SSL Let's Encrypt

### Catatan biaya & skala

- Server Express SI-OBE sangat ringan (proxy + DOCX builder). Free tier Railway cukup untuk
  hingga ratusan request per hari.
- **Biaya AI tidak melalui Railway** — setiap dosen memakai key Anthropic-nya sendiri,
  sehingga UNSIL tidak menanggung tagihan AI.
- Pantau pemakaian Railway di tab **Usage**. Bila request melonjak, tingkatkan ke paket Pro ($20/bulan).

---

## C. Alternatif: Render / Fly.io / VPS

Aplikasi ini standar Node.js dengan satu entry point (`server/index.js`), jadi siap dideploy
di platform mana pun yang dapat menjalankan Node ≥18.

- **Render**: `npm ci && npm run build` (Build) + `npm start` (Start). Otomatis mendeteksi `Procfile`.
- **Fly.io**: `flyctl launch` lalu `flyctl deploy`. Tambahkan secret `PORT` kalau perlu.
- **VPS (Ubuntu/Debian)**: install Node 18+, clone repo, jalankan `npm ci && npm run build && npm start`
  di balik Nginx + Certbot untuk SSL. Pakai `pm2` agar selalu hidup.

---

## D. Cara dosen memakai aplikasi

1. Buka URL SI-OBE (mis. `https://si-obe.unsil.ac.id`)
2. Dialog API key akan muncul — ikuti petunjuk:
   - Buka [console.anthropic.com](https://console.anthropic.com/), daftar/login (akun baru dapat kredit gratis untuk uji coba)
   - Tambahkan metode pembayaran di **Plans & Billing**
   - Buat key di menu **API Keys**, salin (dimulai dengan `sk-ant-`)
   - Tempel ke dialog SI-OBE, klik **Simpan**
3. Mulai menyusun RPS langkah demi langkah. Setiap tombol bertanda **AI** memanggil Claude.
4. Unduh modul ajar / instrumen sebagai `.docx` dari modal preview.

Key disimpan **hanya di browser dosen yang bersangkutan** (`localStorage`). Server SI-OBE meneruskan
key ke Anthropic untuk setiap panggilan tanpa pernah menyimpannya.

---

## Struktur Folder

```
si-obe-web/
├── server/index.js           # Express proxy + /api/export-docx
├── src/
│   ├── App.jsx               # Komponen utama (5 langkah generator)
│   ├── main.jsx
│   └── index.css
├── index.html
├── vite.config.js            # Vite + proxy /api → :3001
├── tailwind.config.js, postcss.config.js
├── package.json              # Engines: Node ≥18
├── railway.json              # Konfigurasi build & healthcheck Railway
├── Procfile                  # Untuk Render / Heroku-compatible host
├── .env.example
├── .gitignore
└── README.md
```

## Lisensi

Internal LPMPP Universitas Siliwangi.

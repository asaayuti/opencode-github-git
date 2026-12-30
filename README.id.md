# GitHub & Git (`opencode-github-git`)

[English](README.md) | **Bahasa Indonesia**

[![Release](https://img.shields.io/github/v/release/asaayuti/opencode-github-git)](https://github.com/asaayuti/opencode-github-git/releases/latest)
[![CI](https://github.com/asaayuti/opencode-github-git/actions/workflows/ci.yml/badge.svg)](https://github.com/asaayuti/opencode-github-git/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/asaayuti/opencode-github-git)](LICENSE)

Plugin **OpenCode Desktop** untuk menjelajahi file repositori GitHub, melihat riwayat commit Git (lokal & remote), mengelola branch (switch, create, delete) dan status workspace (pratinjau diff inline, stage/unstage, discard, serta aksi commit/push/release langsung), serta menelusuri Issues, Pull Requests, GitHub Actions, dan Releases dalam satu panel.

```bash
opencode plugin add github:asaayuti/opencode-github-git
```

<p align="center">
  <img src="assets/demo.gif" alt="Demo panel GitHub & Git di OpenCode Desktop (Git Log, Status, Issues, PR, Actions, Releases)" width="420" />
</p>

## Fitur

Panel **GitHub & Git** memiliki switcher atas **`Git | GitHub`** dengan tab section di bawahnya:

- **Git:** **`Status | Log`**
- **GitHub:** **`Code | Issues | PR | Actions | Releases`**

Halaman default saat panel pertama dibuka adalah **Git** dengan section aktif **Status**; setiap halaman mengingat section terakhirnya saat berpindah antara Git dan GitHub.

- **Branch switcher**
  - Pemilih branch global di header panel tampil di semua tab dan mengganti branch aktif (`git switch`, atau membuat branch lokal *tracking* untuk branch remote).
  - Tombol **`New branch`** di sebelah pemilih branch selalu tampil; tombol ini membuka prompt nama branch lalu membuat branch baru dari HEAD dan langsung berpindah ke sana. Nonaktif dengan tooltip sampai branch selesai dimuat dan repo memiliki commit.
  - Tombol **`Merge to master`** di sebelah pemilih branch selalu tampil; saat branch aktif bukan `master`, tombol ini menggabungkan branch aktif ke `master` setelah konfirmasi (`git switch master`, lalu `git merge --no-edit <branch>`). Membutuhkan working tree bersih, konflik dibiarkan untuk diselesaikan manual, tidak melakukan push, dan nonaktif dengan tooltip saat sudah di `master`, detached, atau branch belum tersedia.
  - Tombol **`Delete branch`** di sebelah pemilih branch selalu tampil; tombol ini menghapus branch aktif setelah konfirmasi dengan berpindah ke `master` (atau melepas HEAD ke `master` bila `master` sedang dicek-out di worktree lain) lalu menjalankan `git branch -d` (dengan konfirmasi kedua sebelum force delete branch yang belum ter-merge). Nonaktif dengan tooltip saat di `master`, detached HEAD, atau branch belum tersedia.
  - **Status**, **Log**, dan section **Branches** ikut me-refresh ke branch yang baru; error saat switch tampil di bawah header.
- **Code** *(GitHub, read-only)*
  - Menjelajahi isi repositori GitHub workspace aktif pada branch default lewat GitHub CLI (`gh api repos/<owner>/<repo>/contents`), bukan working tree lokal.
  - Daftar alfabetis dengan folder di atas, filter pencarian, paginasi **Show more**, breadcrumb yang bisa diklik + tombol **Back**, dan indikator branch default GitHub.
  - Klik file untuk membuka pratinjau read-only dengan nomor baris (maksimal 400 baris, 400 karakter per baris, 256 KiB; file biner terdeteksi dan pratinjau yang terpotong menampilkan catatan) serta tombol **Open on GitHub**; ikon GitHub di header membuka lokasi folder/file yang sedang aktif.
- **Log** (Git Log + Branches)
  - Menampilkan hingga 200 commit terbaru untuk scope **`Local`** dan **`Remote`**.
  - Baris ringkasan menampilkan nama repo, branch aktif, ref remote, serta status sinkronisasi (`ahead`/`behind`).
  - Section **`Branches`** yang bisa diciutkan/dibentangkan di atas daftar commit: memuat hingga 200 branch lokal dan 200 branch remote via `git for-each-ref` (tanpa ref simbolik `*/HEAD`), dengan sub-tab filter **`All`**, **`Local`**, dan **`Remote`**, badge **`Current`** / **`Remote`**, status upstream & ahead/behind, ringkasan commit terakhir, dan pencarian.
  - Mendukung **Switch / Checkout** (otomatis membuat branch lokal *tracking* untuk branch remote), **Create** branch baru dari `HEAD` (dengan validasi nama), dan **Delete** branch lokal dengan konfirmasi destruktif (`git branch -d`, serta konfirmasi kedua sebelum force delete `-D` untuk branch yang belum ter-merge).
  - Pencarian memfilter commit sekaligus branch.
  - Tombol **`Fetch`** untuk menjalankan `git fetch --prune` secara manual (tidak ada auto-fetch).
  - Tautan commit/repo ke GitHub bila URL remote mengarah ke `github.com`.
- **Status**
  - Membaca status repo dengan `git --no-optional-locks status --porcelain=v2 -z --branch`.
  - Mengelompokkan perubahan ke **`Conflicts`**, **`Staged`**, **`Changes`**, dan **`Untracked`**, dengan sub-tab filter (`All`, `Staged`, `Changes`, `Untracked`, `Conflicts`, dan `Stash`). Di filter **`All`**, klik header grup untuk mengecilkan atau membuka kembali section tersebut.
  - Mendukung **Stage / Unstage** per file (dengan **`Discard all`**, **`Stage all`**, **`Unstage all`**, **`Commit`**, **`Undo last commit`**, **`Rollback`**, **`Push`**, dan **`Release`** selalu tampil bersama di baris aksi commit di bawah field pesan, dinonaktifkan dengan tooltip saat tidak tersedia; scope **`Conflicts`** juga selalu tampil), **Discard** per file (dengan dialog konfirmasi destruktif `Dialog.ConfirmAsync`, tanpa menyentuh file staged maupun konflik), **Undo last commit** (`git reset --soft HEAD~1` dengan dialog konfirmasi dan peringatan jika commit sudah ada di remote; dinonaktifkan jika commit terakhir sudah di-push ke remote branch atau merupakan commit pertama; perubahan kembali ke Staged), **`Rollback`** (konfirmasi destruktif untuk `git reset --hard HEAD` + `git clean -fd`; menghapus permanen semua perubahan lokal staged, unstaged, untracked, dan konflik tetapi mempertahankan file yang di-ignore; dinonaktifkan jika belum ada commit atau tidak ada perubahan lokal), kotak input multiline **`Commit message`** (bisa diketik manual atau memakai tombol **`Generate message`** untuk membuat pesan Conventional Commit yang memahami konteks dari diff staged lewat model default server, lengkap dengan body opsional yang menjelaskan apa dan kenapa berubah, dengan fallback ringkasan lokal berbasis diff saat model tidak tersedia; placeholder menampilkan pratinjau saran lokal), **`Commit`** (wajib ada file staged dan commit message yang tidak kosong, diketik manual atau diisi lewat **`Generate message`**; tombol nonaktif jika belum ada yang staged atau field kosong; hanya meng-commit perubahan staged—tidak pernah otomatis men-stage perubahan unstaged maupun untracked—lalu menjalankan `git commit` langsung tanpa dialog; input dikosongkan setelah sukses), **`Push`** (menampilkan jumlah ahead; menjalankan `git push` langsung ke remote tujuan dari `branch.<name>.pushRemote`, `remote.pushDefault`, upstream, remote fork terdeteksi, atau `origin`; jika ada perubahan staged, wajib memiliki commit message yang tidak kosong untuk commit dulu, jika tidak hanya push commit yang sudah ada tanpa meng-commit perubahan unstaged), serta **`Release`** (tersedia di repo plugin OpenCode yang memiliki `plugin.toml`, tampil nonaktif dengan tooltip di repo lain; membutuhkan working tree bersih; menyarankan kenaikan SemVer dari commit konvensional sejak tag terakhir atau memakai versi manifest yang sudah disiapkan, mengonfirmasi versi lewat dialog, memperbarui `plugin.toml`/`package.json`/`CHANGELOG.md`, membuat commit `chore(release): vX.Y.Z` bila perlu, membuat annotated tag, push branch/tag, dan menerbitkan GitHub Release via `gh` bila remote GitHub tersedia). Tidak ada prompt yang dikirim ke sesi OpenCode aktif.
  - Klik baris file untuk membuka/menutup **pratinjau diff inline** (maksimal 200 baris, 400 karakter per baris; mendukung *rename*, *untracked*, konflik, deteksi file biner, dan catatan untuk direktori *untracked*).
  - Jika workspace belum berupa repository Git, tampilan Git menampilkan tombol **`Git init`** yang menjalankan `git init` langsung di workspace aktif.
  - Sub-tab **`Stash`** menampilkan hingga 50 stash lengkap dengan pratinjau diff inline (`git stash show -p --include-untracked`), **Save stash** (pesan opsional + toggle `+ Untracked`), **Apply**, **Pop**, dan **Drop** (dengan konfirmasi destruktif).
- **Issues**
  - Memuat issues buatan `@me` lewat `gh search issues --author @me --archived=false` (hingga 1.000 hasil).
  - Toggle **`Open`** / **`Closed`**, pengurutan **`Updated`** / **`Newest`**, jumlah komentar, dan chip label (maksimal 5 + `+N`).
  - Pencarian mencocokkan judul, repository, `#nomor`, author, dan nama label.
- **PR**
  - Memuat pull requests buatan `@me` lewat `gh search prs --author @me --archived=false` (hingga 1.000 hasil).
  - Tab **`Open`** / **`Draft`** / **`Closed`** (PR draft ditandai di tab **`Open`** sekaligus dikelompokkan di tab **`Draft`**), pengurutan **`Updated`** / **`Newest`**, dan pencarian berdasarkan judul, repository, `#nomor`, atau `draft`.
- **Actions** *(read-only)*
  - Memuat hingga 50 workflow run terbaru dari repository GitHub workspace aktif lewat `gh run list --repo <owner/repo>`.
  - Sub-tab filter **`All`**, **`Failed`**, **`Running`**, dan **`Success`**, serta pencarian berdasarkan workflow, judul, branch, event, SHA, atau status.
  - Klik baris run untuk membuka halaman run di GitHub.
- **Releases** *(read-only)*
  - Memuat hingga 50 rilis terbaru dari repository GitHub workspace aktif lewat `gh release list --repo <owner/repo>`.
  - Sub-tab filter **`All`**, **`Latest`**, **`Draft`**, dan **`Prerelease`**, chip badge status, serta pencarian berdasarkan tag, nama, atau status.
  - Klik baris rilis untuk membuka/menutup pratinjau *release notes* inline (`gh release view`) lengkap dengan tombol **`Open on GitHub`**.
- **Open in**
  - Tombol split native di header panel: tombol utama membuka workspace aktif di aplikasi yang terakhir dipilih, sedangkan chevron menampilkan daftar aplikasi terpasang dan **Copy path**.
- **Tautan repository & versi proyek di footer**
  - Menampilkan tautan cepat ke repository GitHub workspace aktif (`owner/repo`) dan branch saat ini (`HEAD (detached)` bila detached) di kiri, versi proyek aktif (dideteksi dari `package.json`, `plugin.toml`, `Cargo.toml`, `pyproject.toml`, atau fallback ke tag Git terbaru), dan versi plugin terpasang (`Plugin vX.Y.Z`) di kanan pada semua tab.
  - Menampilkan badge **Fork** saat repository GitHub aktif merupakan fork (dideteksi lewat `gh repo view`), termasuk bila remote GitHub lain seperti `fork` mengarah ke fork; repository induk/remote fork ditampilkan di tooltip badge.
- **Halaman About**
  - Versi plugin (`vX.Y.Z`), lisensi, prasyarat, serta tautan repository/releases/issues tersedia di **Settings → About → GitHub & Git**.
- **Auto-refresh**
  - Memantau `.git`, `.git/logs`, `.git/refs/heads`, `.git/refs/remotes`, dan `Workspace.FileChanged` dengan debounce 300 ms.
  - Perubahan commit/ref otomatis me-refresh **`Git Log`** (termasuk section **`Branches`** di dalamnya) dan **`Status`** secara *silent* (untuk section yang sudah pernah dimuat).
  - Perubahan file workspace atau `.git/index` otomatis me-refresh **`Status`** saja (termasuk diff yang sedang terbuka), dan mengantrekan ulang event yang masuk saat refresh masih berjalan.
  - Juga me-refresh **`Status`** secara *silent* saat panel difokuskan (`onFocus`) serta memakai fallback ringan setiap 3 detik **hanya** saat tab **`Status`** aktif dan jendela terlihat (tanpa me-render ulang UI bila tidak ada perubahan).
  - Mengabaikan file *noise* (`*.lock`, `objects/`, `COMMIT_EDITMSG`).
  - Mengantrekan refresh dan menjeda fallback saat jendela disembunyikan (`App.VisibilityChanged`), lalu langsung menjalankannya saat tampil kembali.
  - **`Code`** dimuat ulang dari GitHub saat berpindah ke tab dan lewat **`Refresh`**; **`PR`**, **`Issues`**, **`Actions`**, dan **`Releases`** tetap di-refresh secara manual lewat tombol **`Refresh`**.

## Prasyarat

- **OpenCode Desktop** dengan dukungan plugin GUI (`contract = "1.21"`).
- **`git`** tersedia di `PATH` (untuk fitur **Git Log** dan **Status**).
- **GitHub CLI (`gh`)** tersedia di `PATH` dan sudah login (`gh auth login`) untuk fitur **Code**, **PR**, **Issues**, **Actions**, dan **Releases**, serta untuk menerbitkan GitHub Release dari tombol **Release**.
- **Node.js** (hanya diperlukan bila membangun ulang `init.js` dari `src/`; tidak ada dependensi npm eksternal).

## Struktur File

```text
opencode-github-git/
├── package.json         # Metadata package dan export ./gui-experimental untuk opencode plugin add
├── plugin.toml          # Manifest plugin OpenCode (id, name, entry, contract, capabilities)
├── init.js              # Hasil bundle CommonJS tunggal yang dimuat oleh OpenCode Desktop (jangan diedit langsung)
├── scripts/
│   └── build.mjs        # Bundler Node murni tanpa dependensi eksternal (ESM)
└── src/
    ├── constants.js     # Konstanta, urutan section, metadata status, regex URL GitHub, dan konfigurasi watcher
    ├── utils.js         # Helper murni (warna label, parser URL repo GitHub, format tanggal & ringkasan sync)
    ├── parsers.js       # Klasifikasi path watcher serta parser git log, git status, dan diff preview
    ├── release.js       # Helper murni kenaikan SemVer, bagian changelog, dan update manifest
    ├── watchers.js      # Watcher perubahan Git/workspace, debounce 300 ms, antrean hidden, dan cleanup
    ├── services.js      # Orchestrator yang merangkai modul service di bawah
    ├── services/        # core, status, git-actions, git-release, git-log, github-search, github-actions, releases, branches, stash, code
    ├── render.js        # Orchestrator yang merangkai modul render di bawah
    ├── render/          # panel, status, git, prs-issues, actions, releases, branches, stash, code, about
    └── main.js          # Entry point plugin.defineWindow (registrasi store, service, watcher, panel, command)
```

## Cara Build

Runtime OpenCode Desktop memuat satu file CommonJS (`init.js`). Setelah mengubah file mana pun di dalam `src/`, jalankan build ulang:

```bash
node scripts/build.mjs
```

Untuk memeriksa apakah `init.js` sudah sinkron dengan sumber di `src/`:

```bash
node scripts/build.mjs --check
```

Jika ingin memverifikasi sintaks seluruh file sumber dan hasil bundle:

```bash
for file in src/*.js src/*/*.js init.js; do
  node --check "$file"
done
```

> **Catatan:** Jangan mengedit `init.js` secara langsung karena akan tertimpa setiap kali `node scripts/build.mjs` dijalankan.

## Cara Memasang di OpenCode Desktop

Pasang langsung dari GitHub menggunakan OpenCode CLI:

```bash
opencode plugin add github:asaayuti/opencode-github-git
```

Untuk mengikuti branch `master` agar otomatis mendapat pembaruan:

```bash
opencode plugin add github:asaayuti/opencode-github-git#master
```

Setelah itu reload plugin (atau jalankan `/reload`) di **OpenCode Desktop**, lalu buka panel melalui launcher **GitHub & Git** atau command **`Open GitHub & Git`**.

### Memperbarui & Menghapus

```bash
opencode plugin check
opencode plugin update github:asaayuti/opencode-github-git
opencode plugin remove github:asaayuti/opencode-github-git
```

*(Jika memasang dengan `#master`, gunakan `github:asaayuti/opencode-github-git#master` saat `remove`.)*

### Pengembangan Lokal

1. Clone repository ini ke folder lokal Anda:

   ```bash
   git clone https://github.com/asaayuti/opencode-github-git.git
   ```

2. Daftarkan path absolut folder repository ke array `plugins` di `~/.config/opencode/opencode.json`:

   ```json
   {
     "plugins": [
       "/path/to/opencode-github-git"
     ]
   }
   ```

   *(Ganti `/path/to/opencode-github-git` dengan lokasi hasil clone di mesin Anda.)*

3. Reload plugin (atau jalankan `/reload`) di **OpenCode Desktop**.

File `init.js` hasil build ikut disertakan di repository, jadi Anda tidak perlu menjalankan build ulang kecuali memodifikasi kode di `src/`.

## Izin & Privasi

Plugin ini mendeklarasikan `capabilities = ["process", "workspace-write", "embeds", "server-write"]` di `plugin.toml`:

- **`process`**: Menjalankan perintah lokal `git` dan GitHub CLI (`gh`) secara langsung (tanpa evaluasi shell dan tanpa mengunduh binary tambahan).
- **`workspace-write`**: Hanya digunakan saat Anda menekan **`Release`** di tab **Status**, untuk memperbarui versi di `plugin.toml`/`package.json` serta memperbarui atau membuat `CHANGELOG.md` lewat `Workspace.WriteFileAsync`.
- **`embeds`**: Digunakan untuk membuka link GitHub di browser embed OpenCode.
- **`server-write`**: Hanya digunakan oleh **Generate message** untuk memanggil endpoint `/api/experimental/generate/text` di server OpenCode lokal guna saran pesan commit stateless; Commit, Push, Git init, Release, dan Merge to master tetap berjalan langsung tanpa mengirim prompt ke sesi.
- **Tanpa server pihak ketiga**: Tidak ada telemetri, analitik, maupun panggilan HTTP eksternal — seluruh data GitHub diambil melalui `gh` CLI yang sudah terautentikasi di mesin Anda.
- **Validasi tautan eksternal**: Seluruh tautan yang dibuka melalui `System.OpenExternal` diverifikasi dengan pola URL `https://github.com/...` sebelum dibuka.

## Batasan

- **Discard** di **Status** hanya berlaku untuk perubahan *unstaged* dan file *untracked* (file *staged* harus di-unstage dulu dan konflik tidak dibuang otomatis). Gunakan **Rollback** di **Status** untuk menghapus semua perubahan lokal (staged, unstaged, untracked, dan konflik) kembali ke `HEAD` dengan konfirmasi destruktif; file yang di-ignore tetap dipertahankan.
- Fitur **Actions** bersifat *read-only* (tidak mendukung *rerun*, *cancel*, atau log detail inline) dan dibatasi hingga 50 workflow run terbaru.
- Fitur **Releases** bersifat *read-only* dan dibatasi hingga 50 rilis terbaru.
- **Release** membutuhkan working tree bersih, remote yang tersedia, dan (untuk menerbitkan GitHub Release) remote GitHub serta `gh` yang sudah login; kenaikan SemVer dipilih dari pesan commit konvensional sejak tag terakhir dan proses berhenti jika tag tujuan sudah ada.
- Jika workspace yang dibuka adalah subdirektori di dalam repo atau *worktree* yang folder `.git`-nya berada di luar root workspace, watcher `.git` mungkin dilewati dengan aman dan tombol **`Refresh`** manual tetap berfungsi.
- Hasil **PR** dan **Issues** dibatasi hingga 1.000 item terbaru dari pencarian GitHub CLI, sedangkan **Git Log** dibatasi hingga 200 commit terbaru.

## Lisensi

Proyek ini dirilis di bawah lisensi [MIT](LICENSE).

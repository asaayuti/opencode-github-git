# AGENTS.md — opencode-github-git

## Aturan instalasi ke OpenCode Desktop

Setiap kali ada perubahan pada plugin ini (terutama file di `src/`), **langsung pasang perubahan tersebut ke OpenCode Desktop** tanpa menunggu diminta ulang:

1. Edit sumber di `src/` (jangan pernah edit `init.js` langsung; file itu hasil build).
2. Build bundle: `node scripts/build.mjs`, lalu verifikasi dengan `node scripts/build.mjs --check` dan `node --check` untuk file yang diubah.
3. Pastikan OpenCode memakai checkout lokal ini: `node scripts/dev-local.mjs status` harus menampilkan `LOCAL /home/sayuti/Documents/projects/opencode-github-git`. Jika masih `REMOTE`, jalankan `node scripts/dev-local.mjs local` (script membuat backup `opencode.json`).
4. Terapkan ke OpenCode Desktop: jalankan `opencode reload` (setara `/reload` di OpenCode Desktop). Verifikasi lewat log `/home/sayuti/.local/share/opencode/log/opencode.log` bahwa baris `loading plugin` untuk `opencode-github-git` sudah memakai path lokal, atau lewat `opencode plugin list`.

Jangan mengembalikan sumber plugin ke remote (`node scripts/dev-local.mjs remote`) kecuali user meminta rilis atau update dari GitHub.

Status saat ini (2026-12-26): `~/.config/opencode/opencode.json` sudah menunjuk ke checkout lokal `/home/sayuti/Documents/projects/opencode-github-git`; perubahan cukup di-build lalu `opencode reload`.

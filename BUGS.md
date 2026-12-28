# FinTrack — Catatan Bug (audit 2026-12-09)

Hasil audit kode di `main`. Yang udah diperbaiki dihapus dari daftar ini — perbaikannya udah
di-deploy (`CACHE_VERSION` `fintrack-v90`), ceritanya di `DECISIONS.md` "Audit 2026-12". Sisa
temuan di bawah; #4 udah jadi TASK-1 di `TASKS.md`.

Yang udah dicek dan aman: `calc.test.mjs` (201 lolos), `precache.test.mjs`, syntax semua file JS,
semua import/export antar-modul, semua target route, file live di GitHub Pages, dan provider
eksternal (Frankfurter, TradingView, CoinGecko, CDN Chart.js, Firebase SDK).

## Bug

### 4. Penulisan berantai ga aman offline

- **Lokasi**: `add()` / `patch()` / `remove()` — `js/db.js` baris 28–70, dan semua sheet yang
  nulis lebih dari satu dokumen (83 titik `await`).
- **Sebab**: `addDoc` / `updateDoc` / `deleteDoc` baru resolve setelah server ack. Pas offline,
  tulisan pertama masuk cache lokal tapi kode sesudah `await` nunggu sampai online, dan hilang
  kalau app ditutup duluan.
- **Akibat pas offline**:
  - Biaya tambahan ga kebuat, toast "Tersimpan ✓" ga muncul (`js/tx-sheet.js` baris 378).
  - Efek ke hutang (outstanding, sisa bulan) ga jalan.
  - Beli/jual asset: qty berubah tapi transaksi potong cash ga kebuat (`wealth.js` baris 1309).
  - "Catat Semua" recurring: cuma item pertama kecatat, `lastPostedMonth` ga ke-set → sesi
    berikutnya nawarin lagi → bisa dobel (`js/recurring-sheet.js` baris 193).
- **Fix**: di `db.js`, jangan nunggu ack server sebelum lanjut ke hook/langkah berikutnya. Ini
  ngubah perilaku inti, perlu diputusin pendekatannya dulu.

## Minor

Semua temuan minor udah diperbaiki (v90).

## Belum dicek

- Belum dijalanin di browser — semua dari baca kode, test, dan request ke endpoint. Perbaikan v90
  juga belum dites di device (daftar yang perlu dites: cicilan kartu end-to-end, saldo akun yang
  pernah nerima pencairan, nominal USD desimal, beli/jual asset USD, ngetik di Setting & Zona
  Bahaya, section "✅ Selesai").
- Belum dibaca baris per baris: `report-md.js`, sheet claim (`openNewReceivableSheet()`,
  `openReceivableDetailSheet()`, `openQtylessTradeSheet()`), tab Total + chart di `wealth.js`,
  dan sisa `integrity.js`.

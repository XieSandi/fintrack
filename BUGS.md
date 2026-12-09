# FinTrack — Catatan Bug (audit 2026-12-09)

Hasil audit kode di `main`. Yang udah diperbaiki dihapus dari daftar ini; perbaikannya ada di
working tree (belum di-commit, `CACHE_VERSION` `fintrack-v89`). Sisa temuan di bawah.

Yang udah dicek dan aman: `calc.test.mjs` (199 lolos), `precache.test.mjs`, syntax semua file JS,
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

Semua temuan minor udah diperbaiki 2026-12-09 (belum di-commit, `CACHE_VERSION` naik ke v89).

## Belum dicek

- Belum dijalanin di browser — semua dari baca kode, test, dan request ke endpoint.
- Belum dibaca baris per baris: `report-md.js`, sheet claim (`openNewReceivableSheet()`,
  `openReceivableDetailSheet()`, `openQtylessTradeSheet()`), tab Total + chart di `wealth.js`,
  dan sisa `integrity.js`.

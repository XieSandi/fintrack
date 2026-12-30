# FinTrack — Decisions & Incident History

Narasi "kenapa" di balik keputusan desain & insiden yang pernah kejadian selama development.
CLAUDE.md nyimpen aturan **"apa yang berlaku sekarang"** (ringkas, buat referensi cepat
sehari-hari) + pointer ke sini kalau butuh cerita lengkapnya. File ini nyimpen narasi historis
biar CLAUDE.md ga makin panjang tiap ada insiden baru.

**Kalau nambah insiden baru ke sini:** tetap bikin/update bullet ringkas di CLAUDE.md Known
Quirks yang isinya aturan operasional WAJIB (apa yang harus/jangan dilakuin sekarang), lalu
pointer dari situ ke section baru di file ini buat ceritanya. Jangan taruh aturan yang WAJIB
diikuti CUMA di sini — dev/AI yang kerja sehari-hari baca CLAUDE.md, bukan file ini.

---

## Provider harga saham IDX: iTick → FCS API → TradingView (2026-07)

**Konteks:** app butuh harga saham IDX (Bursa Efek Indonesia) otomatis, gratis, dan
CORS-friendly (bisa dipanggil langsung dari browser client-side — app ini zero-backend, zero
build step, jadi ga ada server buat proxy request).

**iTick** (provider awal, terverifikasi jalan waktu pertama diintegrasikan) — berhenti bisa
dipakai gratis pertengahan 2026 (tier personal/free-nya di-discontinue oleh provider-nya
sendiri, di luar kendali app ini).

**Dicoba FCS API sebagai pengganti pertama.** Marketing page & dokumentasi publik FCS API
eksplisit menyebut free tier mereka cover data stock/index. Begitu diintegrasikan dan dites
pakai API key ASLI (bukan cuma baca dokumentasi), ternyata SALAH — API-nya konsisten balikin
`{code:403, msg:"You are trying to access stock/index data without an active subscription. In
Free Plan you can't access this market."}` buat SEMUA request stock, regardless simbol yang
diminta. Cek pricing page-nya: paket termurah yang beneran include akses stock adalah "Stock
Starter" $20/bulan.

**Pelajaran dari insiden ini:** jangan pernah percaya klaim "gratis"/"free tier" provider data
finansial manapun cuma dari marketing page atau dokumentasi publik — WAJIB test request
sungguhan pakai API key ASLI (bukan demo key) sebelum diintegrasikan penuh ke kode. Dokumentasi
publik bisa nyebut sesuatu "included" di level kategori produk padahal sebenernya di-gate di
belakang paket berbayar.

**Akhirnya pindah ke TradingView public scanner** (`scanner.tradingview.com/global/scan`) —
endpoint backend publik yang sama dipakai buat nge-power widget ticker embed TradingView di
banyak situs pihak ketiga. Ga resmi didokumentasikan buat dipakai eksternal (bukan API produk
yang dijual TradingView), tapi CORS-nya kebukti terbuka (reflect Origin header apa pun yang
diminta) dan TANPA butuh API key/registrasi sama sekali — dites langsung dari origin production
app ini (`xiesandi.cyou`) dan beberapa symbol saham IDX (blue chip umum), semua balik
harga valid.

**Bug CORS preflight yang sempet kejadian saat integrasi TradingView:** verifikasi awal endpoint
ini dilakuin pakai `curl` dari terminal, dan kelihatan sukses (200 OK, data valid balik). Begitu
kode yang sama dipanggil dari browser beneran (di app production), request-nya gagal total tanpa
error message yang jelas — cuma toast generik "gagal", ga ada detail. Penyebabnya: kode awal set
header `Content-Type: application/json` secara eksplisit di opsi `fetch()`. Header ini BUKAN
termasuk CORS-safelisted headers (yang CORS-safelisted cuma `Accept`, `Accept-Language`,
`Content-Language`, dan `Content-Type` KHUSUS buat 3 value: `text/plain`,
`application/x-www-form-urlencoded`, `multipart/form-data`) — begitu ada header non-safelisted,
browser WAJIB ngirim preflight request `OPTIONS` duluan sebelum request asli. Preflight
TradingView cuma nge-`Access-Control-Allow-Headers: Referer,Accept` — ga include `content-type`
— jadi browser correctly BLOCK request aslinya karena preflight bilang header itu ga diizinkan.
`curl` ga pernah kena masalah ini sama sekali karena `curl` ga ngejalanin mekanisme preflight
CORS (itu murni behavior browser, bukan bagian dari HTTP request itu sendiri) — makanya
verifikasi via `curl` "kelihatan sukses" padahal beneran dipanggil dari browser gagal total.
**Fix:** hapus header `Content-Type: application/json` itu dari opsi `fetch()`. Default `fetch()`
buat body berupa string (`text/plain;charset=UTF-8`) itu CORS-safelisted — otomatis skip
preflight sama sekali — dan server TradingView tetap parse body request-nya sebagai JSON
regardless apa yang di-declare di `Content-Type`, jadi ga ada downside fungsional dari
ngilangin header itu.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet
`js/prices.js` / TradingView scanner di Known Quirks.

---

## Infinite-reload-loop dari kombinasi auto-update Service Worker

**Apa yang kejadian:** versi awal registrasi Service Worker (`sw.js`) pakai TIGA hal sekaligus:
(1) query-string cache-buster (`?v=${Date.now()}`) di URL registrasi SW, (2) pemanggilan
`self.skipWaiting()` otomatis di event `install` SW, dan (3) auto-`location.reload()` di event
`controllerchange` pada sisi client. Kombinasi ketiganya bikin app kejebak infinite-reload-loop
di HP user: SW versi baru langsung `skipWaiting()` (skip fase "waiting", langsung aktif) →
`clients.claim()` ambil alih kontrol tab yang lagi kebuka → itu men-trigger event
`controllerchange` di client → handler client auto-reload halaman → reload itu sendiri
me-register ulang SW dengan URL cache-buster yang NILAINYA BEDA tiap kali (karena `Date.now()`
selalu berubah) → browser nganggep ini SW "versi baru" LAGI (URL beda = registrasi beda) →
siklus di atas ulang dari awal, tanpa henti, bikin app ga bisa dipakai (reload terus-menerus).

**Fix saat itu (kondisi 2026-07 s/d 2026-08 — SUDAH DIREVISI, lihat "Update (2026-09)" di
bawah):** hapus ketiga elemen penyebabnya. Registrasi SW TANPA cache-buster (URL registrasi
stabil, ga pernah berubah antar reload), `install` handler TIDAK manggil `skipWaiting()` (SW baru
nunggu pasif di state "waiting", ga langsung ambil alih), dan TIDAK ada auto-reload apapun di
event `controllerchange`. Update SW waktu itu PENUH manual: user trigger sendiri lewat tombol
**Hard Refresh** di Setting (`hardRefresh()` di `utils.js`: unregister semua SW terdaftar +
`caches.delete()` semua cache + reload — satu kali, dipicu tindakan sadar user).

**Update (2026-09) — "pasif total" ternyata KEBABLASAN, sekarang ada banner + tap user.**
Gejalanya: fitur baru (mask asterisk panjang-tetap) jalan normal di browser desktop, tapi di PWA
HP **tetap perilaku lama** walau udah di-deploy berhari-hari. Penyebabnya bukan kodenya —
SW baru cuma nangkring di "waiting", dan SW LAMA yang masih pegang kendali nyajiin `fetch`
cache-first dari cache versi lama. SW waiting baru nyalip kalau SEMUA client ke-close; di
browser desktop tab beneran ditutup jadi keburu aktif, sedangkan **PWA mobile praktis ga pernah
nutup client-nya** — dibuka lagi dari app switcher itu RESUME, bukan reload. Jadi user bisa
stuck di versi lama SELAMANYA, dan satu-satunya jalan keluar (tombol Hard Refresh) cuma jalan
kalau user inget/tau harus ke situ.

Fix-nya BUKAN balik ke auto-update (loop-nya bakal balik), tapi bikin update-nya **kelihatan +
satu tap**: app deteksi `reg.waiting`/`updatefound`→`installed` → munculin banner "Versi baru
siap" (`#update-bar`, index.html) → pas user nge-tap, app `postMessage({type:"SKIP_WAITING"})`
ke worker itu (`sw.js` sekarang punya listener `message` — satu-satunya jalan `skipWaiting()`
kepanggil, TETAP ga ada di `install`) → `controllerchange` → reload.

Jadi kalimat "TIDAK ada auto-reload apapun di `controllerchange`" di atas SEKARANG SUDAH TIDAK
AKURAT: handler-nya ada lagi, TAPI dikunci flag `userAccepted` yang cuma `true` sepersekian
detik setelah tap dan langsung di-reset — reload MUSTAHIL kejadian tanpa tindakan sadar user.
Itu bedanya sama versi yang dulu bikin loop (dulu reload tiap `controllerchange`, tanpa syarat).
Cache-buster di URL registrasi TETAP HARAM (itu penyebab utama loop-nya bisa berulang), dan
`skipWaiting()` di `install` TETAP HARAM. Hard Refresh dipertahankan sebagai palu darurat — dan
itu tetap SATU-SATUNYA jalan keluar buat user yang terlanjur stuck di versi SEBELUM banner ini
ada (SW lama ga punya listener `SKIP_WAITING`, ga bisa disuruh nyalip).

**Kenapa banner ini AMAN padahal dulu polanya dilarang:** yang bikin loop itu BUKAN
`skipWaiting()`/reload-nya sendiri, tapi kombinasi tiga hal yang bikin siklusnya bisa
SELF-SUSTAINING tanpa manusia: SW aktif sendiri → ambil alih → client reload sendiri → registrasi
ulang dengan URL cache-buster yang selalu beda → dianggap SW baru lagi → ulang. Banner sekarang
motong siklus itu di dua titik: (1) `skipWaiting()` cuma jalan kalau ada `postMessage` dari klik
tombol — ga akan pernah kepanggil sendiri, dan (2) URL registrasi stabil, jadi reload ga pernah
"nyiptain" SW baru palsu. Reload maksimal sekali per tap, dan abis reload ga ada SW waiting lagi
→ banner ga muncul → ga ada tap berikutnya. Pola user-initiated ini justru jalan tengah yang dulu
ke-exclude gara-gara fix-nya kelewat keras (langsung buang auto-update SEKALIAN jalur semi-manual).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet GitHub
Pages/Service Worker di Known Quirks. Tiga hal ini TETAP TERLARANG, terlepas adanya banner:
1. `self.skipWaiting()` otomatis di event `install` — SW baru WAJIB nunggu di "waiting".
2. Auto-reload tanpa interaksi user di `controllerchange` — reload WAJIB di belakang guard
   `userAccepted` yang cuma nyala sesaat setelah tap tombol banner.
3. Cache-buster (`?v=${Date.now()}` dsb.) di URL registrasi SW — URL-nya WAJIB stabil.

---

## Bug timezone: `toISOString()` vs `toDateStr()` buat tanggal kalender

**Apa yang kejadian:** beberapa tempat di kode awal pakai pola
`new Date().toISOString().slice(0, 10)` buat dapetin representasi string "tanggal hari ini"
(format `YYYY-MM-DD`), termasuk buat default tanggal transaksi baru dan buat nentuin
`currentMonth()`. Pola ini SALAH kalau dipakai buat representasi tanggal KALENDER (bukan
timestamp momen), karena `toISOString()` SELALU dalam UTC — sementara app ini dipakai dari WIB
(UTC+7). Akibatnya, antara jam 00:00–07:00 WAKTU LOKAL (WIB), komponen UTC-nya MASIH tanggal
HARI SEBELUMNYA (belum lewat tengah malam UTC). Dampak nyata yang kejadian: transaksi baru yang
defaultnya "hari ini" malah kecatat tanggal KEMARIN kalau dicatat pagi-pagi sebelum jam 7 WIB;
`currentMonth()` (dipakai buat nentuin snapshot bulan berjalan & filter budget) bisa salah
nunjuk ke bulan LALU di jam-jam awal tanggal 1 tiap bulan (snapshot bulan baru berisiko nimpa
data bulan lalu); sheet konfirmasi "Awal Bulan" (cek recurring yang jatuh tempo) jadi ga
ke-trigger tepat waktu karena perbandingan tanggalnya salah.

**Fix:** konsolidasi SEMUA representasi tanggal KALENDER lewat dua fungsi di `utils.js`:
`toDateStr(d)` dan `todayStr()` — keduanya pakai komponen LOCAL time device
(`getFullYear()/getMonth()/getDate()`), BUKAN `toISOString()`. Sebelum konsolidasi ini, logic
pad-angka-manual + `getFullYear()` buat format tanggal lokal ini sempet ke-duplikasi terpisah di
3 file berbeda (`utils.js`, `home.js`, `recurring-sheet.js`) — masing-masing nulis versi
sendiri-sendiri, salah satu tempat lupa di-update pas bug ini ditemuin & fix awal cuma nge-patch
sebagian. `toISOString()` sendiri TETAP benar/valid dipakai buat timestamp MOMEN absolut
(`createdAt`, `lastBackupAt`, `exportedAt`) — itu emang representasi waktu UTC/absolut yang
presisi, bukan representasi tanggal kalender, jadi TIDAK perlu (dan TIDAK boleh) diganti ke
`toDateStr()`.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet tanggal
kalender di Known Quirks — ini salah satu aturan paling gampang kelewat kalau nulis kode baru
yang berurusan sama tanggal, cek dulu sebelum nulis `new Date()...` manual.

---

## Kenapa efek debt/asset dipusatkan sebagai hook di `db.js` (pencegahan double-count)

**Konteks:** transaksi yang bawa `debtId` (motong cicilan hutang) atau `assetId` (beli/jual
asset) punya efek SAMPING di luar dirinya sendiri sebagai satu dokumen — nulis/hapus transaksi
kayak gini juga harus nyesuain field di entity terkait (`debts.totalOutstanding`/
`debts.remainingMonths`, atau `assets.quantity`). Kalau logic penyesuaian ini ditulis manual,
terpisah, di TIAP sheet yang bisa nulis/hapus transaksi (tx-sheet.js buat expense biasa,
wealth.js buat beli/jual asset, recurring-sheet.js buat posting recurring, dst) — risikonya
besar: gampang lupa nulis efeknya di salah satu sheet baru yang ditambahin belakangan, atau
malah nulis efeknya DUA KALI di dua tempat beda kalau ga sadar udah ada logic serupa di tempat
lain. Dua-duanya bikin data `debts`/`assets` ga konsisten sama jejak transaksi aslinya.

**Keputusan desain:** pusatkan efek samping ini sebagai HOOK yang nempel di fungsi CRUD GENERIK
`add()`/`patch()`/`remove()` (db.js) — `applyDebtEffect()` (+ `handleDebtPatch()` buat kasus
edit) dan `applyAssetQtyEffect()` (reverse quantity, khusus di `remove()` karena create/edit
asset transaction sengaja cuma lewat sheet khusus yang udah nulis quantity-nya sendiri). Dengan
begini, sheet manapun yang nulis/hapus transaksi OTOMATIS kena efeknya lewat fungsi generik yang
udah pasti dipanggil — ga perlu tau soal mekanismenya sama sekali, apalagi reimplement manual.

**Risiko double-count yang harus tetap diwaspadai:** ada DUA jalur tulis transaksi yang SENGAJA
bypass fungsi generik `add()`/`patch()`/`remove()` sama sekali (nulis langsung ke Firestore via
`writeBatch`/`deleteDoc`) — `importAll()` (restore dari file backup JSON) dan `bulkDelete()`
(reset data massal, Zona Bahaya). Alasannya: `importAll()` restore nilai `debts.totalOutstanding`
/`assets.quantity` yang UDAH FINAL dari file backup — kalau hook di atas ikut ke-trigger buat
tiap transaksi ber-`debtId`/`assetId` yang lagi di-restore, efeknya bakal keitung/kepotong DUA
KALI (sekali dari angka final di file backup, sekali lagi dari hook yang jalan otomatis).
`bulkDelete()` alasannya beda: efeknya TETAP mau dijalanin (biar konsisten sama hapus 1
transaksi via `remove()` biasa), tapi diagregasi dulu manual per debt/asset lalu SATU `patch()`
per entity di akhir — bukan ratusan hook-triggered patch berturut-turut ke dokumen yang sama
(yang bakal lambat & rawan race condition kalau dieksekusi generik apa adanya).

**State operasional sekarang & aturan yang WAJIB dipatuhi (termasuk kalau nambah jalur tulis
transaksi massal baru ke depannya):** lihat CLAUDE.md bullet "Efek samping transaksi
ber-`debtId`/`assetId`" di Known Quirks.

---

## Fitur CAPEX: toggle default OFF, dua chart beda pola, dan garis "Nabung doang" yang dihapus lagi (2026-08)

**Konteks:** owner punya barang fisik yang nilainya susut predictable tiap bulan (laptop,
elektronik, kendaraan) — sebelum fitur ini, barang kayak gitu kepaksa dicatat sebagai asset tipe
`other`/`deposito`/dll dengan harga manual yang ga pernah di-update, jadi net worth jadi
overstate (barangnya tetep keitung di harga beli awal padahal nilai riilnya udah turun) ATAU
user harus rajin update manual tiap bulan (ga realistis). Solusinya: tipe asset baru `capex`
yang nilainya AUTO-DIHITUNG pakai declining balance (`harga beli × (1−pct)^bulan`), plus
keputusan konsep yang lebih besar: apakah barang kayak gitu HARUS dihitung sebagai "net worth"
sama sekali (beda filosofi personal finance ada yang bilang net worth cuma investable assets,
ada yang bilang semua yang dipunya).

**Kenapa toggle include/exclude, bukan salah satu dipaksa:** daripada app yang mutusin sepihak,
dikasih toggle (`settings.includeCapexInNetWorth`) biar owner sendiri yang milih. **Default-nya
sengaja FALSE (exclude)** — alasan utamanya BUKAN soal filosofi personal finance mana yang
"bener", tapi soal SAFETY: pas fitur ini pertama kali di-deploy, owner punya user existing
(dirinya sendiri) dengan net worth yang UDAH kehitung tanpa konsep CAPEX sama sekali. Kalau
default-nya TRUE (include) dan user langsung convert satu asset lama jadi tipe `capex`, angka
net worth di Home/Wealth bisa TIBA-TIBA berubah (turun, karena sekarang kena declining balance)
tanpa user sadar itu efek toggle, bukan transaksi/harga pasar beneran. Default FALSE bikin net
worth STABIL begitu fitur baru nongol — user harus SENGAJA nyalain toggle-nya buat ngerasain
efeknya, bukan efek samping yang ga disadari.

**Kenapa toggle-nya dipindah dari Setting ke Wealth (card breakdown Total tab):** awalnya
ditaruh di Setting (pola yang sama kayak setting lain — target milestone, kurs, dll). User
minta dipindah karena checkbox itu jauh dari angka yang dipengaruhinya — mesti pindah halaman
buat toggle terus balik lagi ke Wealth buat liat efeknya. Sekarang toggle-nya nempel LANGSUNG
di card breakdown Wealth → Total, deket baris "🏗️ CAPEX" & "NET WORTH" yang berubah pas
di-toggle — feedback loop-nya instan (checkbox → `updateSettings()` → Firestore round-trip →
`store.on()` re-render → angka di card yang SAMA berubah), ga perlu pindah halaman sama sekali.

**Kenapa chart 📈 Tren Net Worth (historis) SELALU nampilin DUA garis, tapi chart 🚀 Proyeksi
cuma SATU yang ngikut toggle:** dua chart ini punya tujuan beda. Tren Net Worth itu buat
BANDINGIN — "seberapa beda net worth gue kalau CAPEX dihitung vs ngga" — jadi dua garis
eksplisit itu justru POIN-nya, sengaja ga di-gate di belakang kondisi apapun (bukan cuma
muncul pas ada CAPEX) biar user selalu bisa liat perbandingannya kapan aja. Proyeksi itu chart
yang beda tujuan — udah ada 5 garis (Aktual, Proyeksi nabung, Proyeksi A%, Proyeksi B%,
Target), nambah 1-2 garis lagi (with/without CAPEX × forward projection) bakal bikin chart-nya
ga kebaca. Jadi Proyeksi cukup ngikutin SATU definisi yang konsisten sama toggle SEKARANG —
prioritasnya "chart ini kebaca & internally consistent", bukan "chart ini nunjukin semua
kombinasi yang mungkin".

**Kenapa report .md (`report-md.js`) juga nunjukin DUA angka eksplisit, bukan cuma satu +
catatan toggle:** awalnya section 1 cuma nunjukin SATU angka net worth (ngikut toggle) plus
kalimat catatan "CAPEX Rp X — ikut/ga ikut dihitung". User eksplisit minta laporan ini
"separate data with capex and without capex so the agent will be able to analyze the 2 datas"
— maksudnya: kalau laporan ini dipaste ke AI lain buat dianalisis, AI itu ga perlu balik nanya
"toggle-nya gimana?" atau nebak-nebak dari catatan teks — dua angka eksplisit (`Net worth (+
CAPEX)` dan `Net worth (tanpa CAPEX)`) langsung siap dibandingin. Baris ketiga ("Dipakai app
sekarang...") tetap ada buat nunjukin mana yang match tampilan live di Home/Wealth, tapi bukan
satu-satunya angka yang dikasih.

**Gap data historis & fitur backfill:** snapshot yang dibuat SEBELUM fitur CAPEX ada ga punya
field `totalCapex` sama sekali (field-nya baru ada mulai commit ini) — padahal barang yang
SEKARANG diklasifikasikan `capex` bisa aja udah ada di portfolio waktu itu juga (cuma dicatat
sebagai tipe lain). User nyadar ini ("previous data are already included assets data, so the
export data has gap") dan minta dibenerin. Daripada mengarang angka historis yang ga pernah
ada, dibikin fitur backfill BEST-EFFORT (`previewCapexBackfill()`/`backfillCapexToSnapshots()`,
db.js): cocokin symbol/name asset CAPEX SEKARANG ke breakdown snapshot lama, pakai `valueIDR`
yang UDAH KESIMPEN di situ (bukan diestimasi ulang) sebagai `totalCapex` bulan itu. User-facing
lewat card di Setting yang preview dulu sebelum eksekusi (pola sama `bulkDelete()`/
`previewBulkDelete()`) — dan otomatis ilang begitu ga ada lagi yang perlu di-backfill.

**Kenapa garis historis "Nabung doang" (terpisah dari "Proyeksi (nabung)") sempat ditambahin
LALU dihapus lagi:** dalam proses bikin chart Proyeksi konsisten sama toggle CAPEX, sempat
ditambahin parameter `includeCapex` ke `savingsOnlySeries()` (anchor-nya jadi toggle-aware,
bukan `snaps[0].netWorth` mentah lagi) — perbaikan yang genuinely benar buat masalah
konsistensi toggle. TAPI user kasih feedback lanjutan: garis "Nabung doang" (historis, dari
titik snapshot pertama) yang tampil berdampingan sama "Proyeksi (nabung)" (forward, dari net
worth SEKARANG) itu KELIHATAN kontradiktif — dua garis abu-abu mirip nama, beda anchor & beda
makna, ketemu di titik "bulan ini" dengan "lompatan" visual kecil (yang sebenernya bukan bug,
tapi tetep kelihatan aneh buat orang yang liat chart-nya). User simpelin: hapus aja garis
historisnya, pertahankan cuma versi forward-looking. Ini nunjukin toggle-consistency FIX yang
"secara teknis benar" tetep bisa jadi keputusan yang salah kalau hasilnya bikin UI lebih
membingungkan — `savingsOnlySeries()` akhirnya dihapus total dari `calc.js` (jadi dead code
begitu satu-satunya caller-nya ilang), bukan cuma di-nonaktifkan di UI.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `assets`
tipe `capex` (Data Model), "Chart 📈 Tren Net Worth", "Dashboard Proyeksi", dan "Backfill CAPEX
ke Snapshot Lama" di Known Quirks.

---

## Kartu kredit: dari cash path (v1) ke debt path (v2) (2026-08)

**v1 (spec awal owner):** kartu kredit dimodelkan sebagai akun biasa (`type: "credit"`), utang-
nya derived dari saldo negatif — TAPI keputusan eksplisit waktu itu adalah CC lewat **cash
path**: `totalCashIDR()` include saldo negatifnya apa adanya (net worth turun lewat cash
berkurang), `totalDebtIDR()` TETAP murni collection `debts`, CC ga pernah nyentuh angka itu sama
sekali. Alasannya waktu itu (dari spec asli): CC secara mekanis emang lebih mirip akun (transaksi
generic, saldo jurnal) daripada `debts` (cicilan tetap dengan `monthlyInstalment`/`dueDay`), jadi
kalkulasinya ngikutin "bentuk"-nya. Tab Debt (Wealth) sengaja TIDAK nampilin CC sama sekali di
v1 — breakdown Total tab Wealth (baris "🪪 Kartu Kredit" terpisah dari "💧 Liquid") dianggap udah
cukup buat visibility.

**v2 (owner minta diubah, task terpisah tak lama setelah v1 selesai):** owner eksplisit minta
CC "dipindahkan" ke debt — 3 poin: (1) kalkulasinya jadi debt, (2) dipisah dari akun liquid biar
ga tercampur, (3) TAPI tetap treat sebagai akun (bisa transaksi normal) — cuma presentasi/
kalkulasinya yang beda. Poin (3) ini penting: v2 BUKAN migrasi CC ke collection `debts` (itu
bakal jadi perubahan model data besar, breaking, dan ngilangin kemudahan "belanja pakai CC =
expense biasa" yang justru jadi keunggulan v1) — v2 cuma mindahin CC dari SISI KALKULASI
`totalCashIDR()`/`totalDebtIDR()`, model data (`accounts` doc, `type: "credit"`, transaksi lewat
`accountId`) TIDAK disentuh sama sekali.

**Kenapa owner minta ini diubah** (dari konteks task, bukan dijelasin eksplisit panjang lebar,
tapi bisa disimpulkan dari framing-nya): kemungkinan besar soal MENTAL MODEL — utang kartu
kredit, meskipun mekanismenya "akun", secara EKONOMI ya tetep utang (uang yang harus dibayar
balik, bukan uang yang "dimiliki" kayak saldo bank beneran). Nampilinnya di "Liquid" (bareng
saldo bank/e-wallet asli) — walaupun angkanya udah dikurangin dengan bener secara matematis —
bisa bikin salah baca cepat ("liquid gue segini") padahal sebagian dari pengurangan itu
sebenernya representasi UTANG, bukan cash yang beneran berkurang. Mindahin ke kategori "Debt"
bikin framing-nya lebih jujur: "berapa uang cash gue" (Liquid, sekarang bersih dari CC) vs
"berapa total utang gue" (Debt, sekarang termasuk CC) jadi dua pertanyaan yang jawabannya
langsung kebaca tanpa perlu mikir ulang soal darimana angka itu asalnya.

**Implementasi teknis:** formula `totalCashIDR()` & `totalDebtIDR()` (calc.js) yang diubah,
BUKAN `netWorthIDR()` — net worth VALUE-nya identik antara v1 dan v2 (cuma direkategorisasi),
karena CC's balance negatif SEBELUMNYA nyumbang ke `cash` (ngurangin net worth lewat situ),
SEKARANG nyumbang ke `debt` (ngurangin net worth lewat situ juga) — total pengurangannya sama.
Satu detail yang butuh perhatian ekstra: edge case saldo CC POSITIF (overpay, jarang tapi bisa
terjadi, `integrity.js` udah nge-flag ini sebagai kemungkinan salah reconcile). Kalau
`totalCashIDR()` FULL exclude semua akun credit (regardless of sign) dan `totalDebtIDR()` cuma
nambahin bagian negatif (`creditUsed`, by definition ga pernah negatif), maka saldo POSITIF itu
ga akan kehitung di MANAPUN — net worth diam-diam kehilangan value. Ini persis kelas bug yang
CLAUDE.md udah pernah warning soal ("Jangan lupa subtract debt lagi kalau ada yang refactor
bagian ini, pernah kelewat sebelumnya" — soal toggle Home Total Balance). Fix-nya:
`totalCashIDR()` cuma exclude bagian NEGATIF akun credit (nge-nolin `b` kalau `b < 0` DAN
`isCreditAccount`), bagian POSITIF (kalau ada) tetep keitung normal — jadi kombinasi
`totalCashIDR()` + `totalCreditDebtIDR()` (yang cuma ngitung bagian negatif) SELALU nutup semua
kemungkinan sign tanpa double-count ATAU kehilangan value, di-verifikasi eksplisit lewat test
case di `calc.test.mjs`.

**Yang ikut berubah di UI/report:** tab Liquid (Wealth) sekarang ga nampilin akun credit SAMA
SEKALI (v1 masih nampilin, dikelompokkan terpisah); tab Debt (Wealth) sekarang nampilin akun
credit di section sendiri (v1 sama sekali ga ada — itu keputusan eksplisit v1 yang sekarang
dibalik); breakdown Total tab Wealth misahin baris "💳 Debt (cicilan)" dari "🪪 Kartu Kredit"
(v1 baris "💳 Debt" itu murni cicilan aja secara implisit karena CC ga pernah nyumbang ke situ,
sekarang butuh subtraction eksplisit `debtsOnly = totalDebtIDR() − totalCreditDebtIDR()` biar
ga double-count kalau ditampilin sebagai baris terpisah); `report-md.js` section 1 & 7 diupdate
buat match (section 1: baris ringkasan CC sekarang bilang "sudah termasuk di Debt" bukan "sudah
termasuk di Cash"; section 7 nambah subsection kartu kredit).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `accounts`
tipe `credit` (Data Model) — itu udah di-update penuh buat v2, JANGAN rujuk versi lama manapun
dari dokumen/percakapan sebelumnya yang masih bilang CC lewat cash path.

---

## Status "Selesai 🎉" goal: ditambahin, dicoba dibenerin, akhirnya dihapus total (2026-08)

**Konteks:** dari awal (sebelum fitur goal↔asset linking ada), goal punya badge "Selesai 🎉"
kalau `saved <= 0` (pot topup abis) SETELAH pernah ada riwayat topup/pencairan — sinyal yang
valid waktu itu karena topup adalah SATU-SATUNYA sumber value sebuah goal, jadi "pot-nya kosong"
= "episode nabung ini beres" (dipakai buat, misal, dana darurat yang abis kepake, bukan berarti
goal-nya harus dihapus, tinggal di-topup lagi kalau perlu).

**Masalah muncul setelah fitur goal↔asset linking ditambahin** (progress goal sekarang bisa
juga dari nilai asset yang di-link, bukan cuma topup) — `saved <= 0` UDAH GA CUKUP jadi sinyal
"selesai": user bisa topup dikit, cairkan lagi (saved balik 0), sementara linkedValue-nya masih
gede dan goal itu jauh dari target — badge "Selesai" salah nongol.

**Percobaan fix pertama:** tambahin syarat `linkedValue <= 0` juga (`isDone = saved <= 0 &&
linkedValue <= 0 && hasHistory`) — secara matematis bener buat kasus yang udah diidentifikasi.
TAPI user report bug-nya MASIH kejadian juga setelah fix ini (root cause pasti kemungkinan
belum sepenuhnya ke-cover — misal `linkedValue` yang naik-turun ngikutin harga pasar bikin state
"selesai" itu sendiri jadi ga stabil/gampang salah lagi di kondisi lain yang belum kepikiran,
atau ada kombinasi kasus lain yang belum tercover).

**Keputusan akhir:** daripada terus nambal kasus edge yang berpotensi terus muncul (karena
`linkedValue` itu inherently DINAMIS — nilai pasar yang naik-turun setiap saat, beda dari
`saved` yang murni transaksional/statis sampai ada transaksi baru — bikin "goal ini selesai"
jadi klaim yang riskan buat terus dijaga akurat), badge "Selesai 🎉" DIHAPUS TOTAL dari kedua
tempat yang nampilinnya (`goals.js` list, `home.js` preview). Progress goal sekarang SELALU
ditampilin sebagai persentase polos (`pct`, dibulatkan) — ga ada klaim biner "selesai/belum"
yang bisa salah, cuma angka progress yang langsung bisa diverifikasi user sendiri dari
saved+linkedValue vs target. `hasHistory` (helper yang cuma dipakai buat `isDone`) ikut dihapus
karena jadi dead code.

**Pelajaran:** status "selesai"/badge biner itu kelihatan sepele tapi computed value-nya HARUS
stabil & ga trivial buat balik ke false lagi (mis. transaksional doang, bukan nilai pasar) —
begitu satu komponen kalkulasinya bisa NAIK TURUN kapan aja (harga asset), klaim "final
state" kayak "selesai" jadi rapuh dan gampang salah di kombinasi kasus yang ga kepikiran waktu
nulis kondisinya pertama kali. Kalau nanti mau nambahin balik konsep "goal tercapai", pikirin
ulang dari nol dengan expected state yang JELAS (misal murni `pct >= 100`, bukan campuran
`saved`+`linkedValue` dengan aneka syarat "jangan sampai <= 0"), dan pertimbangkan apakah displaynya
perlu badge biner sama sekali atau persentase polos udah cukup (kayak sekarang).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `goals`
(Data Model) — GA ADA status "Selesai" lagi, JANGAN tambahin balik tanpa mikir ulang soal
kerapuhan yang dijelasin di atas.

---

## TASK-1: "Perubahan komposisi" report ga sum ke Δ net worth — 2 bug independen (2026-08)

**Ketemu dari:** audit data pemakaian nyata (owner baca laporan .md Agustus 2026, section 10)
— bukan dari brainstorm/spec baru. Owner nemu Σ baris "Perubahan komposisi" ga match Δ net
worth section 10 yang beneran, selisihnya ≈ 13% dari Δ (angka riil: `tests/calc.test.mjs`).

**Kode lama (report-md.js, sebelum fix):**
```js
const addCompDelta = (key, label) => {
  const d = last[key] - prevSnapForComp[key];
  if (d !== 0) parts.push(`${label} ${signed(d)}`);
};
addCompDelta("totalCash", "Cash");
addCompDelta("totalAssets", "Assets");
addCompDelta("totalCapex", "CAPEX");
addCompDelta("totalGoalSavings", "Goal Savings");
addCompDelta("totalDebt", "Debt");
```
Nge-jumlah 5 raw field delta apa adanya, seolah `netWorth = cash + assets + capex + goalSavings
+ debt` (semua PLUS). Formula ASLINYA (`netWorthFromParts()`, calc.js): `base = cash + assets +
goalSavings - debt`, lalu `includeCapex ? base : base - capex` — `assets` di situ RAW, UDAH
TERMASUK CAPEX (bukan field terpisah yang ditambahkan).

**Bug #1 — CAPEX double count:** karena `totalAssets` snapshot itu RAW (udah termasuk CAPEX),
nambahin `totalCapex` sebagai baris TERPISAH ke sum berarti CAPEX kehitung DUA KALI. Ini persis
kelas bug yang sama kayak yang udah diantisipasi di tempat lain (`wealth.js` breakdown Total
motong CAPEX dari baris Assets biar ga double count, lihat CLAUDE.md bullet `assets` tipe
`capex`) — tapi component report-md.js ini kelewat pas ditulis, ga ngikutin pola yang sama.

**Bug #2 — Debt sign ga dinegasi:** `addCompDelta("totalDebt", "Debt")` nambahin raw
`Δdebt` (debt NAIK → angka POSITIF) ke sum, padahal formula net worth-nya `-debt` — debt naik
seharusnya KONTRIBUSI NEGATIF ke net worth. Efeknya: laporan Agustus nunjukin "Debt +d" yang
kebaca seolah debt naik itu NAMBAH net worth, dan ke-jumlah sebagai +d alih-alih -d.

**Verifikasi dua bug itu SEKALIGUS jelasin selisihnya** (angka riil diganti simbol — repo
public; fixture aslinya ada di `tests/calc.test.mjs` sebagai regression test): dari data laporan
(Cash −c, Assets(RAW) −a, CAPEX −k, Goal Savings −g, Debt(RAW) +d) — formula BENAR (exclude
baris CAPEX terpisah karena udah nempel di Assets, negasi Debt) ngasih `-c + -a + -g - (+d)`,
PERSIS match Δ net worth beneran. Kode lama nambahin `-k` (CAPEX, double count) DAN pakai `+d`
(bukan `-d`, sign kebalik). Dua bug itu ga saling menutupi, keduanya nyumbang ke selisih (k + 2d) yang
diketemuin owner (dua kesalahan sign/exclude nubruk kebetulan deket, TAPI keduanya harus
dibenerin terpisah — bukan satu fix nutupin dua-duanya).

**Root cause lebih dalam:** perhitungan ditulis LANGSUNG di string builder report-md.js (bukan
fungsi murni ter-test di calc.js), jadi ga ada test yang bisa nangkep dua bug sign/double-count
ini sebelum ke-ship. Pola ini (kalkulasi finansial nangkring di view/report layer, bukan
calc.js) udah berkali-kali jadi sumber bug kelas ini di app ini.

**Fix:** `netWorthComposition(prevParts, currParts, includeCapex)` (calc.js, PURE, di-test
eksplisit pakai angka ASLI dari laporan Agustus 2026 sebagai regression test) — return semua
field SEBAGAI KONTRIBUSI siap-jumlah (assets exclude CAPEX, debt udah dinegasi), `total` dihitung
LANGSUNG dari `netWorthFromParts()` (bukan re-sum manual) biar bug klasnya ga bisa kejadian lagi
walau caller lupa exclude/negasi sesuatu. report-md.js section 10 sekarang manggil fungsi ini,
plus dipaksa pakai PASANGAN BULAN YANG SAMA kayak Δ net worth section 1 (`partsNow`/`prevSnap`,
bukan 2 entri terakhir tabel trend 12-bulan section 10 sendiri, yang bisa beda pasangan bulan
kalau report digenerate buat bulan lampau) — efek sampingnya, angka Δ section 1 & "Total Δ" di
section 10 sekarang identik persis (dulu bisa beda ±Rp1 karena sumbernya beda jalur kalkulasi).

**Pelajaran:** (1) kalkulasi finansial apapun yang "kelihatan simpel" (jumlahin beberapa delta)
tetap WAJIB lewat calc.js + test, JANGAN ditulis manual di report/view layer — kelas bug ini
(double count, sign kebalik) gampang lolos review manual tapi gampang ketangkep test sekali
ditulis sebagai fungsi murni. (2) Kalau ada breakdown yang splitting satu total jadi beberapa
baris tampilan (assets vs CAPEX, dst), pola invariant "Σ baris === total" WAJIB dijamin
ALGEBRAIC (baris dihitung dari definisi yang sama-sama konsisten), bukan diasumsikan bakal cocok
karena "kelihatannya masuk akal". (3) Bug produksi paling berharga sering ketemu dari OWNER
BACA OUTPUT BENERAN (laporan .md dipakai buat analisis AI), bukan dari audit kode preventif —
worth dicatat sebagai pola buat roadmap ke depan (lihat catatan strategis di TASKS.md).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet
`report-md.js` (bagian "Export Laporan (.md)") — `netWorthComposition()` SATU-SATUNYA cara
generate baris "Perubahan komposisi", JANGAN hitung manual lagi di string builder manapun.

---

## TASK-3: Utang CC jauh lebih gede dari expense Agustus — diinvestigasi, BUKAN bug (2026-08)

_(Angka riil di entry ini SENGAJA diganti X/Y — repo public, lihat CLAUDE.md "Konteks Owner".
X = total utang dua kartu, Y = total expense Agustus, Y ≈ 17% dari X.)_

**Kecurigaan awal (dari audit data, export Agt 2026):** akun kartu kredit nunjukin utang total
X (dua kartu digabung), tapi total expense tercatat BULAN AGUSTUS (semua akun digabung,
section 2 report) cuma Y. Kecurigaannya: ada belanja
CC yang "lolos" — entah ke-catat lewat jalur yang bukan `expense` biasa, atau ada bug di mekanisme
saldo akun credit yang bikin angka gede muncul tanpa jejak transaksi.

**Investigasi (pakai `Export_Aug_2026.md` asli, bukan data karangan):**
1. **Argumen konservasi uang.** Total expense Agustus (SEMUA kategori, SEMUA akun — bukan cuma
   CC) cuma Y. Bahkan kalau 100% expense itu SEMUANYA ke CC (skenario paling ekstrem),
   itu cuma bisa jelasin maksimal Y dari X total utang CC. Sisanya, MINIMAL
   X − Y (≈82,5% dari total utang), SECARA MATEMATIS TIDAK MUNGKIN berasal dari transaksi
   Agustus — harus dari `initialBalance` kedua akun CC saat dibuat. Owner sendiri udah
   konfirmasi app efektif dipakai mulai 1 Agustus, jadi `initialBalance` negatif di kedua akun CC
   itu = utang CC RIIL yang emang udah ada sebelum mulai pakai app (diisi manual saat setup akun,
   sesuai pola yang didokumentasikan di CLAUDE.md bullet `accounts` — "Saldo awal 0 = belum ada
   tagihan berjalan... isi negatif kalau udah ada tagihan saat mulai pakai app").
2. **Audit kode — jalur yang bisa ubah saldo akun.** `accountBalances()` (calc.js) 100% derived
   dari jurnal: `bal[id] = initialBalance`, lalu di-+/− tiap transaksi (expense/income/transfer)
   — TIDAK ADA state saldo yang disimpan terpisah buat di-drift. Grep `patch("accounts", ...)` di
   SELURUH `js/` — CUMA SATU pemanggil, di `#ac-save` (form Edit Akun, `accounts.js`), user-
   initiated & eksplisit. Reconcile (`openReconcileSheet`) — sempat dicurigai sebagai kandidat
   "jalur diam-diam" — TERNYATA bikin TRANSAKSI biasa (`add("transactions", {type: diff<0
   ?"expense":"income", categoryId:"cat_adjust_out"/"cat_adjust_in", ...})`), BUKAN nge-patch
   saldo/initialBalance langsung. "💳 Bayar Tagihan" (`openPayCreditSheet`) juga transaksi
   `transfer` biasa. Ga ketemu jalur manapun yang bisa ngubah saldo CC TANPA bikin transaksi.
3. **Bukti pendukung dari data asli.** Section 3 report (Expense per Kategori Agt 2026) beneran
   nunjukin baris "⚖️ Penyesuaian Saldo" (nominal kecil) — bukti LANGSUNG bahwa mekanisme reconcile di
   app ini emang lewat transaksi normal (nongol di laporan expense), bukan patch tersembunyi.

**Kesimpulan: BUKAN bug.** Utang CC X legit — mayoritas (≥82,5%, kemungkinan besar
seluruhnya) berasal dari `initialBalance` yang diisi saat kedua akun CC dibuat,
merepresentasikan utang CC riil yang udah ada sebelum owner mulai pakai app 1 Agustus 2026. Ga
ada jalur kode yang bisa mengubah saldo akun (credit maupun tipe lain) tanpa membuat transaksi —
prinsip "saldo TIDAK PERNAH disimpan, selalu derived dari jurnal" (CLAUDE.md) TETAP terjaga
konsisten di semua jalur (reconcile, bayar tagihan, form edit akun). **Kode TIDAK diubah** — sesuai
instruksi TASK-3 kalau ternyata normal.

**Keterbatasan investigasi:** ga ada akses ke `initialBalance` PERSIS kedua akun CC ini atau
riwayat transaksi History mentah (di luar apa yang ke-summary di `Export_Aug_2026.md`) — jadi
argumen di atas itu BOUND matematis (≥82,5% pasti dari initialBalance), bukan rekonsiliasi 100%
sampai ke rupiah terakhir. Kalau owner mau verifikasi exact, tinggal cek `initialBalance` di
Setting → Akun → Edit akun CC-nya, atau share backup JSON lengkap.

**Pelajaran:** kecurigaan "angka gede tanpa jejak yang cukup" itu valid buat diinvestigasi, TAPI
jangan langsung asumsikan bug — cross-check dulu SATU angka (total expense bulan itu) terhadap
timeline pemakaian app (app baru dipakai N hari) sering udah cukup buat nge-bound seberapa
mungkin sumbernya dari transaksi tercatat vs data awal/setup. Kombinasi argumen matematis (bound
dari data agregat) + audit kode (pastikan ga ada jalur mutasi tersembunyi) bisa nutup investigasi
tanpa butuh akses ke setiap baris transaksi mentah.

---

## TASK-2: Goal savings — "Rp 0" vs "Terkumpul Rp X" kontradiktif (2026-08)

**Ketemu dari:** audit data pemakaian nyata (export .md Agustus 2026, sama kayak TASK-1/TASK-3)
— owner liat goal "Dana Pensiun" (di-fund via reksadana yang di-link, `linkedAssetIds`)
nunjukin dua cerita beda: section 1 bilang "Goal savings: Rp 0", section 8 bilang "Terkumpul
Rp X = topup Rp 0 + asset Rp X". Kelihatan kontradiktif walau dua-duanya SECARA
TEKNIS benar.

**Kenapa ini BUKAN bug kalkulasi (dari awal udah didesain gini, sengaja):** `totalGoalSavingsIDR()`
(dipakai `netWorthIDR()`) SENGAJA cuma topup tunai — nilai asset ter-link (`linkedValue`) udah
kehitung PENUH di `totalAssetsIDR()` lewat jalur normal, nambahin lagi ke goal savings bakal
DOUBLE-COUNT net worth (lihat CLAUDE.md bullet `goals`, fitur goal↔asset-linking). Jadi "Goal
savings: Rp 0" itu ANGKA YANG BENAR buat konteks net worth. Masalahnya murni **tampilan**: angka
itu ditampilin SENDIRIAN tanpa konteks di section 1, sementara section 8 nampilin angka gabungan
(`progress` = tunai + aset) yang jauh lebih besar TANPA breakdown eksplisit yang cukup jelas di
section 1 buat ngejelasin kenapa dua angka itu beda cerita.

**Root cause di UI:** progress bar/pct/angka utama goal (`goalDisplayStats().progress`, dipakai
`goals.js` list + `home.js` preview + `report-md.js` section 8) dari awal MEMANG udah gabungan
(tunai+aset, keputusan yang masuk akal buat goal yang di-fund via asset kayak Dana Pensiun) —
tapi beberapa tempat cuma nampilin angka gabungan itu doang tanpa breakdown yang cukup eksplisit,
dan section 1 report (baris "Goal savings", represents net worth) ga dikasih tau sama sekali
kalau ada goal ber-asset-link yang bikin angka tunainya "kelihatan kecil".

**Fix (murni tampilan, formula net worth TIDAK disentuh):**
- **Keputusan resmi (didokumentasikan, bukan cuma default implisit lagi):** progress
  bar/pct/`progress` TETAP (tunai + aset) — dipertahankan, bukan diubah ke tunai-doang, karena
  buat goal ber-asset-link itu representasi progress yang lebih masuk akal. TAPI sekarang WAJIB
  dibarengi breakdown eksplisit di SEMUA tempat: `goals.js` list (baris "💰 Ditabung (tunai): X ·
  📈 Dari N asset ter-link: Y" + catatan kaki likuiditas), `home.js` preview (baris kecil "tunai X
  + aset Y"), `report-md.js` section 1 (baris Goal savings nambah "(tunai) + Rp Y (dari asset
  ter-link, sudah termasuk di Assets)" kalau totalnya > 0), section 8 (header kolom eksplisit
  "Terkumpul (tunai+aset)" + breakdown "tunai X + aset Y" + catatan kaki).
- Net worth, `totalGoalSavingsIDR()`, `goalSavedIDR()`, `goalLinkedAssetsValueIDR()`,
  `goalProgressIDR()` — **TIDAK ada satupun yang diubah**. Verifikasi: task ini cuma nyentuh
  `js/views/goals.js`, `js/views/home.js`, `js/report-md.js` (string/HTML doang), `js/calc.js`
  SAMA SEKALI ga disentuh, jadi net worth dijamin identik sebelum/sesudah by construction (ga
  perlu re-test calc.js buat task ini).

**Pelajaran:** angka yang "secara teknis benar" bisa tetap MENYESATKAN kalau ditampilin tanpa
konteks di tempat yang beda definisi — kombinasi (tunai-only) vs (tunai+aset) yang keduanya valid
untuk PURPOSE beda (net worth vs progress tracking) itu WAJIB selalu tampil BERDAMPINGAN dengan
label eksplisit di mana pun kombinasi itu bisa kelihatan, bukan diasumsikan user bakal nyambungin
sendiri dari section yang beda. Pola serupa kayak TASK-1 (Σ komposisi vs Δ net worth) — audit
data pemakaian nyata lagi-lagi lebih efektif nemuin gap presentasi kayak gini dibanding review
kode preventif.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `goals`
(Data Model, paragraf "Progress bar/pct/`progress` SENGAJA...") — breakdown tunai vs aset WAJIB
ada di setiap tempat goal progress ditampilin, JANGAN balik ke satu angka gabungan polos.

---

## Blur mode bolong: sumtabs Wealth & jumlah unit asset ga ke-mask (2026-08)

**Konteks:** blur mode (toggle 👁️ di card Total Balance) dirancang biar SEMUA angka finansial
ke-mask jadi asterisk pas layar keliatan orang lain. Mekanismenya `blurNum()` (`utils.js`)
bikin `<span class="blur-num" data-mask="...">`, dan `fmtIDR()`/`fmtUSD()` udah otomatis lewat
situ — jadi kebanyakan tempat "otomatis aman" asal pakai formatter itu.

**Bug yang ketemu:** owner report angka masih keliatan pas blur mode nyala di beberapa tempat:
chip ringkasan "Total/Assets/Liquid/Debt" di atas halaman Wealth (`sumtabs`), dan jumlah unit
asset (qty lot/lembar/share) di list Assets. Root cause beda-beda tapi pola sama — dua tempat
ini SENGAJA (atau ga sadar) ga lewat `fmtIDR`/`fmtUSD`:
1. Sumtabs pakai `fmtShort()` (formatter angka ringkas "2.1jt", bukan `fmtIDR`) supaya muat di
   chip kecil — dan `fmtShort()` MEMANG sengaja ga auto-blur, karena dia juga dipakai di
   `milestonePaceLine()` yang outputnya ikut ke laporan .md (plain text, HTML span bakal
   ngerusak markdown-nya). Konsekuensinya: SETIAP pemakaian `fmtShort()` di DOM baru wajib
   inget bungkus manual, ga otomatis kayak fmtIDR — poin ini kelewat pas sumtabs awalnya ditulis.
2. Jumlah unit asset (`5 lot`, `10.5 sh`) itu bukan nilai Rp sama sekali, jadi ga pernah lewat
   `fmtIDR`/`fmtUSD` — dari awal emang ga ada mekanisme yang otomatis nge-mask-nya, harus
   `blurNum()` manual eksplisit tiap tempat qty itu dirender (mirip kasus "saldo awal akun" di
   `accounts.js` yang jadi contoh asli kenapa `blurNum()` manual itu perlu ada).

**Fix:** `js/views/wealth.js` — sumtabs (`fmtShort(n)` → `blurNum(fmtShort(n))`), qty di
`assetRow()` (list Assets), qty di detail transaksi beli/jual, dan hint live "Avg buy"/"Dimiliki
sekarang" di sheet Catat Pembelian/Penjualan (yang terakhir ini butuh ganti `textContent` →
`innerHTML` dulu, soalnya `blurNum()` ngehasilin HTML span, bukan plain text). Ga nyentuh
`calc.js` — murni bug tampilan, jumlah/nilai yang dihitung ga berubah.

**Sengaja BELUM dibenerin (di luar scope waktu itu):** baris pace Main Milestone ("Sisa 5
bulan · perlu ± RpXjt/bln · surplus rata-rata lo RpYjt/bln...", `milestonePaceLine()`,
muncul di Home & Wealth) MASIH bocor pas blur mode nyala — dia satu fungsi yang sama dipakai
buat teks DOM (harusnya blur) DAN isi laporan .md (harus tetap plain text, HTML span bakal
ngerusak markdown). Butuh mikirin ulang API-nya (misal return angka mentah + template terpisah
per konteks, bukan satu string jadi) sebelum dibenerin — bukan sekadar tempel `blurNum()`.

**Pelajaran:** formatter yang **kelihatan** kayak "formatter angka biasa" (`fmtShort`) tapi
dipakai LINTAS KONTEKS (DOM ber-blur DAN teks plain non-DOM) itu jebakan — gampang lupa yang
satu butuh treatment beda dari yang lain. Kalau nambah formatter baru yang bakal dipakai di DOM,
default-nya harus JELAS: auto-blur (kayak `fmtIDR`) atau eksplisit "caller wajib bungkus sendiri"
(kayak `fmtShort` sekarang, sekarang didokumentasikan eksplisit di CLAUDE.md) — jangan biarin
ambigu.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bagian blur mode
(section Home page) — `fmtShort()` butuh `blurNum()` manual tiap dipakai di DOM, qty asset juga
WAJIB `blurNum()` manual di tampilan read-only manapun.

---

## TASK-4: Bond/SBN Ritel — kenapa kupon TIDAK dihitung otomatis (2026-08)

**Konteks:** nambah tipe asset baru `bond` (Obligasi/SBN Ritel — ORI, SR, SBR, ST) buat nge-track
posisi investasi obligasi ritel Indonesia. Mekanismenya: beli senilai `principal`, dapet kupon
periodik yang cair ke rekening, pokok balik 100% saat jatuh tempo. Ini keputusan owner yang
EKSPLISIT ditulis di spec (TASKS.md), bukan hasil investigasi/debat — dicatat di sini biar
alasannya ga ilang kalau nanti ada yang kepikiran "kenapa ga diotomatisasi aja sekalian".

**Kenapa kupon ga dihitung/di-auto-post otomatis** (padahal secara teknis gampang: `principal ×
couponRatePA/12 × couponPeriodMonths` per bulan, mirip pola declining-balance CAPEX yang emang
auto):
1. **Pajak.** Kupon SBN kena PPh final 10% dipotong LANGSUNG oleh penerbit/kustodian sebelum
   duitnya nyampe ke RDN — nominal yang BENERAN cair ≠ hasil kali rate mentah. Auto-post bakal
   selalu salah (kelebihan) kecuali app ikut ngitung pajak, yang nambah kompleksitas & rawan
   meleset dari aturan pajak yang bisa berubah.
2. **Pembulatan & mekanisme kustodian.** Nominal kupon aktual dibulatkan/disesuaikan oleh sistem
   kustodian (BI-SSSS dkk), bukan hasil kali matematis bersih dari rate — auto-post bakal
   nunjukin angka yang KELIHATAN presisi tapi sebenarnya cuma estimasi, menyesatkan.
3. **Timing mutasi RDN ga presisi ke tanggal kalender.** Kupon dijadwalkan tanggal tertentu tapi
   mutasi RDN riil bisa maju/mundur beberapa hari kerja (weekend, hari libur, proses bank) — auto-
   post berbasis tanggal bakal nyatet transaksi di hari yang belum tentu match saldo RDN aktual,
   ngerusak reconcile.
   
   Beda dari CAPEX (yang MEMANG auto — depresiasi itu murni definisi matematis, ga ada pajak/
   timing pihak ketiga yang bikin angka riilnya beda dari hasil formula) — kupon SBN punya TIGA
   sumber ketidakpastian sekaligus yang cuma bisa diselesaikan dengan user konfirmasi manual tiap
   kali kupon beneran cair.

**Keputusan:** `bondNextCouponHint()` (calc.js) cuma kasih ESTIMASI (SEBELUM pajak, badge jelas
"perkiraan") buat bantu user inget & isi form lebih cepat — TIDAK PERNAH dipakai buat bikin
transaksi otomatis. User WAJIB buka "💰 Catat Kupon Masuk" dan isi/koreksi nominal aktual manual
tiap kupon cair.

**Keputusan arsitektur terkait: `assetDir` diperluas jadi 3 arah ("buy"/"sell"/"redeem").**
Pencairan pokok (`openBondRedeemSheet()`) SENGAJA dimodelkan lewat jalur `assetId`+`assetDir`
yang UDAH ADA (bukan bikin field baru) — arah `"redeem"` ditambahkan, TAPI beda pola dari buy/
sell: ga pakai `assetQty`/`assetPrice` (bond ga punya qty-tracking), efeknya `redeemed:true`/
`false` (bukan mutasi `quantity`). Ini butuh 3 tempat nge-tau soal arah baru ini: (1)
`db.js` `applyAssetQtyEffect()` — reversal hapus transaksi, (2) `integrity.js` — validasi
assetId+assetDir (kalau lupa, transaksi redeem ke-flag false-positive "invalid" karena
assetQty/assetPrice kosong — ini KETANGKEP & DIBENERIN pas nulis fitur ini, bukan lolos ke
production), (3) `home.js` `openTxDetail()`/`txRow()` — routing & label tampilan. Kupon TIDAK
lewat jalur `assetId` sama sekali (transaksi income biasa, tanpa referensi balik ke bond) —
SENGAJA beda dari redeem, karena kupon emang ga perlu dilacak balik (bukan trade/perubahan
kepemilikan asset), sementara redeem itu literally "penjualan"/penutupan posisi asset yang
butuh jejak balik.

**Pelajaran:** nambah "arah" baru ke pola `assetId`+`assetDir` yang udah establish (buy/sell)
itu GAMPANG kelupaan satu tempat, karena polanya ke-assumsi "semua assetDir sama" di beberapa
tempat (integrity.js validation yang kejadian di sini). Kalau nambah arah baru lagi ke depan,
audit SEMUA tempat yang baca `t.assetDir` (bukan cuma grep `"sell"`/`"buy"` literal, itu bisa
kelewat arah baru yang belum ada literal-nya).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `assets`
tipe `bond` — dua aksi terpisah (Catat Kupon Masuk = income biasa TANPA assetId; Cairkan Pokok =
transfer ber-assetId+assetDir:"redeem"), kupon TIDAK PERNAH auto-post.
---

## Mask blur mode: panjang asterisk yang ngikutin nominal = tetap bocor (2026-09)

**Konteks:** blur mode (toggle 👁️) awalnya nge-mask angka pakai `"*".repeat(text.length)` —
jumlah asterisk-nya persis sepanjang teks aslinya. Kelihatannya aman (angkanya ga kebaca), tapi
**panjangnya sendiri itu data**: `Rp 50.000` (9 bintang) vs `Rp 1.500.000` (12 bintang) langsung
ngasih tau ordo angkanya. Buat use case-nya (buka app pas ada orang di sebelah), "orang tau gue
punya belasan juta atau puluhan ribu" itu udah bocor — persis yang mau disembunyiin.

**Fix bagian pertama (yang obvious):** mask jadi PANJANG TETAP. Dan mask-nya di-hardcode di CSS
(`content:"******"` di `body.blur-mode .blur-num::after`), BUKAN di-generate JS lewat
`attr(data-mask)` kayak dulu — supaya mustahil ada satu span yang panjangnya beda gara-gara
caller baru yang lupa.

**Fix bagian kedua (yang gampang kelewat):** cuma nyamain jumlah asterisk TERNYATA BELUM CUKUP.
CSS lama nyembunyiin teks asli pakai `visibility:hidden` — itu SENGAJA dipilih dulu supaya box-nya
tetap ngambil ruang selebar teks asli — terus asterisk-nya ditempel di atasnya pakai
`position:absolute`. Efeknya: walau jumlah bintangnya udah sama, **lebar box-nya masih ngikutin
angka asli**, jadi ordo-nya tetap ketebak dari lebar/posisi — paling kelihatan di kolom rata-kanan
(`.tx-amt`, `.asset-right`) di mana bintangnya keliatan "kedorong" ke kiri kalau angkanya panjang.
Jadi teks aslinya sekarang dibungkus `<span class="bn-real">` (dibikin otomatis `blurNum()`) dan
pas blur di-`display:none` — lebar box ikut collapse ke lebar mask.

**Pelajaran:** buat fitur yang tujuannya NYEMBUNYIIN sesuatu, ngilangin kontennya doang ga cukup —
cek juga **channel sampingan yang ikut ke-derive dari konten itu**: panjang string, lebar
elemen, posisi/alignment, jumlah baris. Di sini dua-duanya (jumlah karakter DAN lebar box) harus
dimatiin bareng, dan yang kedua justru warisan dari keputusan lama yang dulu dianggap fitur
(`visibility:hidden` biar layout ga geser).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bagian blur mode
(section Home page) — mask dari CSS (bukan JS), `.bn-real` di-`display:none`, dan `BLUR_MASK` di
utils.js dipakai buat tick Chart.js (canvas ga kena CSS) biar panjangnya ga beda sendiri.

---

## Biaya tambahan (admin/parkir): transaksi expense terpisah, BUKAN field di transaksi induk (2026-09)

**Konteks:** butuh nyatet biaya tambahan yang nempel ke satu transaksi — biaya admin transfer
antarbank, parkir pas belanja, dll. Dua opsi model data:

**Opsi A — field `fee` di dokumen transaksi induk.** Kelihatan paling simpel (1 dokumen, 1 baris
di History). Ditolak, karena arus kas di app ini di-agregasi di BANYAK tempat yang semuanya
independen: `accountBalances()`, `monthSummary()`, `spentByCategory()`, budget, `report-md.js`,
`integrity.js`, snapshot. Nambah "uang keluar" yang kesimpen di field baru berarti SEMUA tempat
itu harus diajarin satu-satu soal field itu — dan yang kelewat bakal diem-diem salah hitung
(saldo bener tapi cashflow kurang, atau sebaliknya). Ini persis jebakan yang udah ditulis di
CLAUDE.md sebagai "Peringatan buat fitur masa depan" di bullet `transactions`.

**Opsi B — transaksi `expense` terpisah yang nunjuk induknya lewat `feeOfTxId`.** Dipilih.
Biayanya emang SECARA FAKTUAL expense beneran dari akun yang sama, jadi begitu dimodelkan sebagai
expense biasa, SEMUA kalkulasi di atas otomatis bener **tanpa satu baris pun perubahan di
calc.js/report-md.js/integrity.js**: saldo kepotong, masuk cashflow bulan itu, kehitung di budget
kategorinya, muncul di laporan per-kategori.

**Yang harus dibayar buat opsi B** (dan udah dikerjain): cascade delete — hapus induk harus ikut
ngehapus biayanya, dipusatkan sebagai hook di `remove()` generik (db.js, pola sama
`applyDebtEffect()`/`applyAssetQtyEffect()`), bukan ditulis manual di sheet. Nesting diblok
(transaksi yang dirinya biaya ga bisa punya biaya lagi) supaya cascade-nya dijamin cuma 1 level.

**Pelajaran:** kalau "hal baru" yang mau dicatat sebenarnya SATU JENIS sama entitas yang udah ada
(di sini: sama-sama uang keluar dari akun), modelin sebagai entitas itu — jangan bikin field
khusus yang bikin tiap agregator harus tau kasus spesialnya.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet
`transactions` → "Biaya tambahan (`feeOfTxId`)". **JANGAN refactor jadi field.**

---

## Jam transaksi: kenapa sort-nya CLIENT-SIDE, bukan nambah `orderBy("time")` (2026-08)

**Konteks:** transaksi cuma punya `date` (tanggal), jadi urutan beberapa transaksi di tanggal
yang sama ga predictable. Ditambahin field `time` ("HH:MM") + input jam di semua sheet.

**Jebakan yang ketemu sebelum sempat kejadian:** cara paling "natural" buat nge-sort-nya adalah
nambahin ke query Firestore yang udah ada jadi `orderBy("date","desc"), orderBy("time","desc")`.
Itu BAKAL BIKIN BENCANA: Firestore **nge-EXCLUDE dokumen yang ga punya field yang di-`orderBy`**
dari hasil query — bukan nganggepnya kosong/paling awal. Karena `time` field BARU, semua
transaksi LAMA belum punya field itu, jadi query-nya bakal bikin seluruh histori lama **HILANG**
dari `state.transactions` (dan otomatis dari semua saldo/laporan yang diturunkan dari situ).

**Keputusan:** query Firestore TETAP cuma `orderBy("date","desc")`; sort finalnya client-side di
`store.js` (parameter `mapFn` di `track()`) pakai `compareTxDateTime()` (calc.js, pure, ditest) —
`time || DEFAULT_TX_TIME` jadi tie-breaker. Transaksi tanpa `time` fallback ke **"00:01"**, BUKAN
"sekarang", biar entry lama/auto-post selalu keurut di BAWAH entry baru hari yang sama
(dianggap paling awal hari itu).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet
`transactions` → `time`. Pola client-side sort ini WAJIB dipakai lagi kalau nambah secondary sort
key baru yang ga dijamin ada di semua dokumen lama.

---

## Nomor rekening/kartu: disimpan di app, DILARANG masuk laporan .md (2026-09)

**Konteks:** field `accountNumber` ditambahin di `accounts` biar nomor rekening/kartu gampang
di-copy pas butuh. Permintaan owner eksplisit: **jangan sampai ikut ke-export ke laporan**.

**Kenapa ini butuh perhatian khusus:** laporan `.md` (`report-md.js`) itu SATU-SATUNYA output app
yang emang dibikin buat dikirim KELUAR — di-paste ke chat AI pihak ketiga. Jadi apapun yang masuk
ke situ otomatis keluar dari kendali owner. Section 5 (Akun) di laporan itu dapet datanya dari
DUA jalur tergantung bulan yang dipilih: `buildPosition()` live (report-md.js) ATAU
`breakdown.accounts` snapshot (db.js `upsertSnapshot()`) — jadi **dua-duanya** harus dijaga, bukan
cuma yang report-md.js. Dua-duanya kebetulan udah ambil field satu-satu (bukan spread `...a`),
jadi ga bocor by default; komentar guard ditambahin di dua tempat itu supaya ga ada yang iseng
ngubah jadi spread nanti.

**Yang SENGAJA tetap ikut:** backup JSON (`exportAll()`) nge-spread dokumen apa adanya, jadi
`accountNumber` IKUT ke-backup. Itu bener dan perlu — backup dipakai buat restore, kalau nomornya
dibuang restore bakal ngilangin data. Bedanya: backup itu file lokal punya owner, bukan output
yang dirancang buat dikirim ke pihak ketiga.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `accounts` →
`accountNumber`.

---

## Pass UI 2026-09: copy diminimalin, tema di-calm-in, layout dibikin adaptif desktop

**Copy UI diminimalin.** App ini satu user (owner) yang hafal semua fiturnya, tapi copy-nya
numpuk jadi paragraf tutorial di mana-mana ("nilai dihitung otomatis tiap bulan pakai...",
"pilih X di dropdown Y biar Z") — sisa kebiasaan nulis buat "user umum" yang ga pernah ada.
Semua teks penjelasan cara kerja fitur dihapus; yang DIPERTAHANKAN cuma teks yang isinya
KONDISI/INSIGHT data finansial (pace milestone, estimasi kupon, sisa limit, preview sebelum aksi
destruktif, hasil cek integritas, peringatan state kayak "⚠️ Belum jatuh tempo"). Aturannya
sekarang ada di CLAUDE.md Stack & Prinsip.

**Tema calm.** Palet lama saturasi tinggi di atas hitam nyaris pekat (`#0a0a0f` + hijau neon
`#4ade80`). Diganti base slate desaturated + aksen diredam. Yang perlu diinget: warna di inline
style JS bisa pakai `var(--x)`, tapi **Chart.js WAJIB literal hex** (canvas ga bisa resolve CSS
var) — jadi tiap ganti palet, dua-duanya harus diupdate bareng atau chart-nya beda sendiri.

**Layout adaptif desktop.** Mobile-first tetap jadi basis, ditambah SATU breakpoint
`@media (min-width: 860px)`: kolom melebar, bottom nav jadi pill mengambang (bukan bar
ke-stretch selebar monitor), bottom sheet jadi modal tengah, slider horizontal wrap jadi grid.
Hover state dikurung `@media (hover:hover) and (pointer:fine)` biar di HP ga ada state nyangkut
sehabis tap.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md Stack & Prinsip
(tiga bullet terakhir: copy minim, tema calm, layout breakpoint).

---

## Batch bugfix/fitur 2026-09: arsip asset, reconcile minus, transfer lintas kurs, piutang

Empat item dari feedback owner, dikerjain sekaligus. Yang punya keputusan desain (bukan sekadar
fix) dicatat di sini.

**1. Asset kosong ga bisa dihapus → hapus BOLEH, transaksinya tetap.** Asset yang udah dijual
habis tetap punya jejak transaksi ber-`assetId`, dan guard hapus nolak — posisi Rp0 nggantung
selamanya di list Assets. Percobaan pertama: `isArchived` kayak akun/goal (sembunyiin dari list,
bisa di-un-archive). DITOLAK owner — dia mau asset yang emang udah ga dipunya beneran ILANG, bukan
disembunyiin di balik filter; arsip cuma mindahin masalah. Yang dipilih: hapus dokumen asset-nya,
TAPI transaksinya TIDAK ikut dihapus (cascade = riwayat cashflow beli/jual lenyap & saldo akun
berubah diam-diam — itu yang bikin guard lama ada). Transaksi cuma ditandai `assetDeleted` +
`assetSnapshot` (nama/tipe/currency) biar History masih bisa nampilin "Beli: BBCA (asset
dihapus)" dan buka detail read-only-nya. Syaratnya nilai asset udah 0 — kalau masih ada nilai,
hapus = net worth berubah tanpa jurnal, tetap diblok (jual/nol-in dulu). Integrity ga nge-flag
transaksi ini sebagai orphan (ada penandanya), beda dari orphan hasil hapus manual di console.

**2. Reconcile ga bisa minus.** Akar masalahnya `attachThousands()` nge-strip SEMUA non-digit
termasuk tanda minus (bener buat input nominal transaksi, salah buat saldo aktual). Fix: opsi
`allowNegative` (default tetap strip — jangan diubah, nominal transaksi emang ga boleh negatif)
+ tombol ± karena keyboard numerik HP sering ga punya "-". Buat kartu kredit diputuskan input-nya
"tagihan terpakai" (positif = utang), BUKAN saldo signed: semua tampilan CC di app udah pakai
bahasa "Terpakai / Limit / Sisa" (lihat entry "Kartu kredit: dari cash path (v1) ke debt path
(v2)"), nyuruh user ngetik "-500000" di satu sheet doang bakal jadi satu-satunya tempat yang
mikirnya kebalik. Minus di sheet CC = kelebihan bayar (saldo plus), tetap dibolehin.

**3. Transfer lintas mata uang ngredit angka mentah.** `accountBalances()` dulu ngredit akun tujuan
`amount` apa adanya — IDR 1.5jt masuk ke akun USD jadi "$1.500.000". Fix: field `toAmount`
(nominal diterima, currency tujuan) + `fxRate`. Keputusan: `fxRate` SELALU "1 USD = X IDR"
apapun arah transfernya (bukan "rate dari currency asal ke tujuan") — konsisten sama satu-satunya
konsep kurs yang udah ada di app (`effectiveRate()`, kurs manual di Setting), jadi user ga perlu
mikir "ini 0,0000625 atau 16000". Field-nya additive & `null` buat transfer se-currency, jadi
data lama & transfer biasa TIDAK berubah perilaku. Bayar Tagihan CC SENGAJA ga dikasih field kurs
(dibatasin sumber se-currency) — sheet shortcut, kasus lintas currency-nya pakai Transfer biasa.

**4. Piutang.** Diminta "treat as assets yang mengendap" + toggle net worth. Dua opsi model:
(a) collection baru `receivables` (kayak `debts` tapi kebalik) — butuh CRUD, kalkulasi net worth,
snapshot, report, integrity, bulkDelete semua dari nol; (b) tipe asset baru `receivable` yang
REUSE mesin `qtyless` (DIPILIH). Alasannya: perilaku yang dibutuhin ("kasih pinjaman" = uang
keluar dari akun & sisa naik, "terima pembayaran" = uang masuk & sisa turun, reversal pas hapus,
bulk delete, integrity) itu PERSIS mekanisme buy/sell qtyless yang udah ada, ditest, dan
dipusatkan di db.js. Bedanya cuma label + dua field (`debtorName`, `dueDate`) + P&L dipaksa 0 +
toggle. Bikin collection baru = jalur tulis transaksi keempat yang pattern-nya beda (persis yang
dilarang di entry "efek debt/asset dipusatkan sebagai hook").

Toggle-nya **default INCLUDE** — beda dari CAPEX (default exclude). CAPEX default exclude karena
nambah fitur ke user existing ga boleh tiba-tiba ngubah net worth (barang lama yang baru
diklasifikasikan). Piutang beda: transaksi "Kasih Pinjaman" beneran nurunin cash; kalau piutang
ga dihitung, net worth jatuh persis sebesar pinjaman seolah itu expense — padahal cuma pindah
bentuk. Default include = net worth kekal pas minjemin (yang bener secara akuntansi), user yang
mau konservatif ("anggap ga bakal balik") tinggal matiin toggle-nya. Toggle ditaruh di Wealth →
Total bareng toggle CAPEX (bukan Home) — itu satu-satunya tempat definisi net worth diatur,
Home cuma nampilin hasilnya.

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `accounts`
(reconcile), `transactions` (transfer lintas mata uang), `assets` ("Hapus asset yang punya
transaksi", tipe `receivable`), `settings/main`, `snapshots`.

---

## Piutang v2: sumber dana wajib, riwayat cicilan, foto bukti via Firestore (2026-09)

**Tab sendiri.** Awalnya piutang nongol di tab Assets (tipe asset biasa). Owner minta tab
"Piutang" sendiri di samping Debt, dan baris terpisah di breakdown net worth — piutang itu
kebalikan hutang ("siapa utang ke gue"), bukan investasi; nyampur sama saham/emas bikin angka
Assets kebaca dobel. Tab Assets & sumtab Assets sekarang EXCLUDE piutang; `totalAssetsIDR()`
tetap termasuk (konsep net worth, baris "🤝 Piutang" dipisah di breakdown).

**Piutang baru = potong akun.** Form generik Tambah Asset bikin piutang TANPA transaksi (uang
"muncul" jadi piutang tanpa keluar dari akun manapun) — salah buat kasus normal. Sekarang tombol
Tambah Piutang punya sheet sendiri yang WAJIB pilih akun sumber dan sekaligus nulis transaksi
`assetDir:"buy"` — mekanismenya sama persis "Kasih Pinjaman" di piutang existing, cuma asset-nya
dibikin dulu. Form generik tetap bisa (posisi lama yang uangnya keluar sebelum pakai app).

**Cicilan = banyak transaksi, tipe tetap transfer.** Owner minta pembayaran bisa dicicil
"bentuknya income". Dicicil emang udah begitu (tiap Terima Pembayaran = satu transaksi `sell`).
Soal "income": DIPUTUSKAN tipe datanya TETAP `transfer`, cuma TAMPILAN di History yang dibikin
kayak income (+ hijau; pinjaman keluar − merah). Kalau dijadiin `income` beneran, uang balik dari
piutang masuk `monthSummary().income` → saving rate & surplus (pace milestone, proyeksi) naik
palsu, padahal pinjaman keluarnya ga pernah kehitung expense (transfer). Kalau mau simetris
(lend = expense, repay = income), itu ngubah budget/spentByCategory/cashflow semua — keputusan
lebih besar, ditunda sampai owner emang mau piutang masuk cashflow.

**Foto bukti: Firestore, bukan Storage.** Firebase Storage ga di-init di app ini, upload-nya ga
ikut offline persistence (app ini offline-first), dan butuh rules + bucket setup terpisah.
Dipilih: kompres di client (canvas → JPEG, resize ≤1280px, turun bertahap sampai ≤ ~450KB) →
data URL disimpan di collection `attachments` TERPISAH. Kenapa terpisah, bukan field di
transaksi: `state.transactions` di-listen SEMUA lewat onSnapshot — blob nempel di situ = tiap
foto ke-load ke memori tiap sesi & snapshot listener makin berat seiring waktu. Di collection
sendiri, foto cuma di-`getDoc` pas detail dibuka (offline cache Firestore tetap nyimpen yang
pernah dibuka). Batas ~450KB (awalnya 700KB, diturunin setelah review 2026-09): limit 1 MiB/doc
Firestore plus foto ikut cache offline Firestore (default 40 MB, LRU) yang bisa ngusir data
transaksi kalau fotonya gede-gede. Cuma dipasang di jalur
piutang (bukti transfer/nota) — bukan fitur umum semua transaksi, biar ga jadi undangan nimbun
blob di Firestore. Kalau nanti butuh foto di banyak transaksi, saat itu baru evaluasi Storage.

**Label UI "Claim".** Owner minta semua teks yang keliatan user (tab, sheet, toast, laporan .md)
pakai "Claim", bukan "Piutang". Nama field/fungsi/komentar di kode & dokumen tetap
`receivable`/piutang — rename identifier cuma nambah diff tanpa manfaat.

**Piutang ga bisa dihapus, cuma arsip (revisi owner).** Buat asset lain, "hapus asset kosong,
transaksi tetap" udah cukup. Buat piutang owner minta sebaliknya: JANGAN pernah bisa dihapus —
rekam jejak siapa pinjam berapa & udah bayar berapa harus tetap keliatan sebagai satu entitas
(bukan cuma transaksi yatam ber-badge "asset dihapus"). Arsip = ditutup: nilai 0 (lunas, atau
write-off kalau ga ketagih — ini bonus, ga perlu mekanisme write-off terpisah), disembunyiin ke
section Arsip. `isArchived` di sini KHUSUS piutang — jangan disamaratakan ke tipe asset lain
(itu persis fitur arsip yang udah dicabut di entry sebelumnya).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `assets`
tipe `receivable` dan `attachments`.

---

## Hutang v2: disamain sama piutang (2026-09)

Owner minta hutang non-CC (`debts`) diperlakukan sama kayak piutang: sumber/tujuan dana, riwayat
pembayaran per hutang, foto/link bukti, ga bisa dihapus cuma arsip. Yang beda dari piutang dan
kenapa:

**Pembayaran TETAP expense ber-`debtId`** (bukan transfer kayak pembayaran piutang). Cicilan
hutang emang udah dari awal dimodelkan sebagai expense (kategori Cicilan/Debt, masuk budget &
cashflow) — owner nge-budget-in cicilan tiap bulan. Ngubah jadi transfer bakal ngilangin cicilan
dari Expense/budget yang udah dipakai setahun. Jadi asimetri sama piutang (yang pakai transfer)
DITERIMA: hutang = "kewajiban yang dibayar dari cashflow", piutang = "asset yang uangnya balik".

**Dana pinjaman masuk = transfer `debtDir:"borrow"`, bukan income.** Uang pinjaman masuk rekening
bukan pendapatan; kalau income, saving rate & surplus (pace milestone, proyeksi) naik palsu. Arah
disimpan eksplisit di transaksi (`debtDir`), data lama tanpa field itu = pembayaran, jadi
perilaku lama ga berubah. Hook debt di db.js sekarang pakai `debtTxDelta()` (calc.js) sebagai
satu-satunya sumber sign — sebelumnya sign di-hardcode `-amount` di tiap hook, nambah arah baru
di tiga tempat + bulkDelete itu resep bug.

**`skipDebtEffect` di `add()`.** Hutang Baru bikin dokumen debt + transaksi borrow sekaligus.
Kalau outstanding dibikin 0 lalu ngandelin hook, hook bisa gagal nemu debt di `state` (snapshot
listener belum emit) → outstanding nyangkut 0. Dipilih: outstanding ditulis langsung = nominal,
transaksi borrow di-`add()` dengan bypass eksplisit — persis pola yang CLAUDE.md wajibkan buat
jalur tulis yang efeknya udah final ("flag semacam skipSideEffects"). Reversal pas hapus tetap
lewat hook `remove()` (bener: hapus borrow = outstanding turun).

**Checkbox "dana masuk ke akun" default ON, tapi bisa OFF.** BNPL/cicilan barang uangnya ga
pernah lewat rekening — hutang ada, tapi ga ada transaksi masuk. Beda dari
piutang yang sumber dananya WAJIB (uang selalu keluar dari akun).

**State operasional sekarang & aturan yang WAJIB dipatuhi:** lihat CLAUDE.md bullet `debts`.

---

## Catatan desain yang dipindah dari CLAUDE.md saat dipangkas (2026-09)

CLAUDE.md sempat ~100KB karena tiap fitur bawa narasi "dulu X, sekarang Y" + alasan panjang.
Dipangkas jadi aturan + pointer; rasional yang belum ada di entry lain dikumpulin di sini.

**Home: toggle "+ Assets" pernah lupa subtract debt.** Card Total Balance toggle-nya ganti dari
`totalCashIDR()` ke `netWorthIDR()` penuh. Versi awal cuma nambahin assets tanpa ngurangin debt,
angkanya nge-gembung. Aturan: toggle itu = net worth beneran, bukan cash + assets.

**Blur mode, detail mekanisme.** Mask asterisk panjang tetap di CSS (bukan JS) supaya mustahil
ada span yang panjangnya beda; teks asli di-`display:none` (bukan `visibility:hidden`) biar lebar
box ikut collapse — kalau ngga, ordo angka ketebak dari lebar/posisi asterisk di kolom rata-kanan.
`fmtShort()` sengaja ga auto-blur karena dipakai juga buat teks non-DOM (`milestonePaceLine()` →
laporan .md); caller DOM wajib bungkus `blurNum()` sendiri — sumtabs Wealth sempat kelewat. Jumlah
unit asset (lot/lembar) sama sensitifnya kayak nilai, ikut di-blur. Chart.js canvas ga kena CSS:
tick sumbu-Y dievaluasi pas gambar (butuh redraw lewat event `blurchange`), tooltip jalan pas
hover (ga butuh). Awalnya cuma sumbu-Y chart Proyeksi yang blur; dua chart lain + semua tooltip
bocor, sekarang ketiganya lewat helper yang sama.

**`time` transaksi: kenapa fallback "00:01", bukan "sekarang".** Entry lama tanpa `time` dan
posting recurring (jam asli ga diketahui) dianggap paling awal hari itu, supaya entry baru yang
beneran dicatat hari yang sama selalu di atasnya. Kenapa sort-nya client-side: lihat entry "Jam
transaksi".

**`qtyless` ("Jumlah N/A", TASK-6).** Toggle lintas-tipe (bukan tipe baru) buat posisi lump-sum
(1 rekening deposito, emas dilebur jadi 1 posisi, investasi bisnis). `quantity` dipaksa 1 selamanya
sehingga formula generik `qty × manualPrice` / `qty × avgBuyPrice` otomatis jadi nilai total /
modal total — ga ada cabang kalkulasi baru. Saham/US/crypto dikeluarin karena auto-refresh butuh
qty×harga/unit. Beli nambah nilai DAN modal (asumsi "abis nambah duit, nilai hari itu minimal
segitu"), jual ngurangin nilai doang (cost basis ga di-reverse, konvensi sama jual qty-based).
Toggle ON dari asset ber-qty > 1 auto-konversi harga per-unit jadi total (dikali qty lama) biar
angkanya ga diam-diam kesalahartikan; toggle OFF sengaja ga di-reverse (ga ada "1 unit" valid
buat dibagi balik). Pas nambah agregasi qtyless di `bulkDelete()`, sekalian ketemu gap lama:
transaksi `assetDir:"redeem"` yang kehapus lewat bulk delete ga ngebalikin flag `redeemed`.

**Arsip goal ≠ arsip akun.** `activeAccounts()` dipakai langsung di `totalCashIDR()` (akun
arsip = ditutup, saldo berhenti dihitung). Goal diarsipin bukan berarti uangnya ilang, jadi
`totalGoalSavingsIDR()`/net worth sengaja ga difilter; `activeGoals()` cuma filter tampilan.
Halaman `#/goals` tetap nampilin semua (flat + badge) karena itu halaman kelola. Topup
disembunyiin buat goal arsip (nudge, bukan hard block), Cairkan tetap ada kalau masih ada saldo.

**Recurring: bond sengaja ga diintegrasikan.** `dayOfMonth` recurring = "tiap bulan di tanggal
X", periode kupon bond bisa multi-bulan → butuh field interval baru + logic "udah due berdasar N
bulan sejak terakhir" yang recurring ga punya. Reminder cukup dari hitung mundur maturity di list
Assets. DCA asset beda: reuse `dayOfMonth` apa adanya, tapi TIDAK auto-post karena qty harus
diturunkan dari harga aktual bulan itu (auto-post = ngarang qty); `lastPostedMonth` baru di-patch
lewat callback `onSaved` setelah transaksi beneran tersimpan.

**Snapshot cuma ke-capture kalau app dibuka online bulan itu — konsekuensi desain, bukan bug.**
Ga ada scheduler server-side, jangan ditutupin pakai background sync SW dsb. Backfill manual
"Snapshot Historis" sengaja minimal (`{month, netWorth, manual:true}`, tanpa breakdown) —
`isSnapshotComplete()` tetap false, laporan bulan itu tetap fallback posisi terkini. (Roadmap
TASKS.md #11: cash/debt/goal sebenernya bisa direkonstruksi dari jurnal.)

**Backfill CAPEX ke snapshot lama.** Snapshot pra-fitur CAPEX ga punya `totalCapex`, bikin garis
"+ CAPEX"/"tanpa CAPEX" identik buat bulan lama. Backfill best-effort: cocokin `breakdown.assets[i].symbol`
vs asset yang sekarang bertipe capex, jumlahin `valueIDR` yang udah kesimpen (bukan dikarang).
Sengaja ga ngubah `breakdown.assets[i].type` (historis dibiarin) — section 6 report bulan lama
tetap ngelompokkin item itu ke tipe lamanya. Snapshot tanpa breakdown di-skip.

**Budget doughnut.** Ditaruh di `#/budget` (satu-satunya route ber-month-picker selain History),
bukan di Wealth yang chart-nya lintas-bulan. `cat_adjust_out` tetap tampil tapi warna abu-abu
(bareng bucket "Lainnya"); slot warna kategorikal cuma 7 karena warna ke-8 palet referensi merah,
reserved buat makna danger/over budget.

**Danger zone.** Preview dan eksekusi satu sumber scope (`bulkDeleteScope()`) biar preview ga
pernah bohong. Online dicek di view DAN di dalam `bulkDelete()` (defense-in-depth). Type-to-confirm
teksnya beda per mode. `lastPostedMonth` recurring di-reset kalau masuk periode yang dihapus, biar
sheet Awal Bulan nawarin lagi.

**Integrity: kenapa cuma asset ber-transaksi yang dicek qty-nya.** Asset tanpa transaksi = posisi
lama pra-fitur beli/jual, legit manual. Selisih bisa disengaja (posisi lama + transaksi baru
bercampur) → wording informatif, bukan tuduhan. `openBudgetSheet()` dibenerin sekalian: dulu nolak
buka kalau `categoryId` orphan dengan toast yang salah ("Semua kategori sudah punya budget").

---

## Git history di-rewrite buat nyabut data personal (2026-09-23)

Repo `XieSandi/fintrack` public (GitHub Pages plan gratis), dan versi lama `CLAUDE.md`,
`DECISIONS.md`, `TASKS.md`, plus file lama `TASKS2.md`/`TASKS3.md` nyimpen konteks personal owner
(gaji, tanggal gajian, nama bank & kartu, portfolio, nominal utang). Ngehapus dari HEAD doang ga
cukup — commit lama tetap kebuka lewat history.

**Yang dikerjain:** `git filter-repo --invert-paths` buat kelima file itu (seluruh history-nya
dicabut, 77 → 72 commit), tiga file yang masih dipakai dicommit ulang dari versi bersih, lalu
`git push --force origin main`. Sebelumnya `git log --all -- CLAUDE.local.md` dicek kosong (file
lokal ga pernah ke-commit). Verifikasi: grep seluruh `git log -p --all` buat gaji/gajian/nama
kartu/nominal utang/saldo goal/Δ net worth/symbol portfolio = nol, kecuali fixture angka di
`tests/calc.test.mjs` (delta bulanan tanpa konteks) dan placeholder teks di kode (`cth: KTA Bank /
Shopee BNPL`), yang bukan data personal.

**Yang TIDAK bisa dijamin dari sini:** GitHub masih bisa nyimpen commit lama sebagai dangling
object sampai garbage collection mereka jalan (bisa diminta hapus lewat GitHub Support), dan fork/
clone pihak lain (kalau ada) tetap punya history lama. Clone lokal lain harus di-clone ulang,
bukan pull. Bundle backup history lama SENGAJA ga disimpan (isinya persis yang mau dihapus).

**Aturan ke depan:** CLAUDE.md ATURAN WAJIB #12 + section Konteks Owner — data personal cuma di
`CLAUDE.local.md` (gitignore), angka riil di narasi insiden ditulis generik.

---

## Tipe asset JHT: saldo manual tanpa harga beli (2026-10)

Owner minta tipe asset buat Jaminan Hari Tua: lump-sum, saldonya naik tiap bulan dari iuran
potong gaji, diupdate manual, dan kenaikannya TIDAK boleh kebaca sebagai gain/revenue.

Opsi yang ditolak: (a) pakai `qtyless` biasa — modal (`avgBuyPrice`) bakal 0 atau harus diisi
tiap bulan, dan P&L-nya jadi "untung" sebesar seluruh saldo; (b) catat iuran bulanan sebagai
transaksi beli — iurannya ga pernah lewat akun manapun di app (dipotong sebelum gaji masuk), jadi
transaksi itu bakal ngedebit akun yang salah.

Dipilih: tipe `jht` dengan pola sama Claim buat P&L (cost = value → selalu 0) tapi TANPA mesin
trade sama sekali — nilai cuma dari field "Saldo JHT sekarang" di form Edit Asset. Konsekuensi:
Δ net worth dari JHT muncul sebagai "Assets naik" di komposisi bulanan (benar — saldonya emang
nambah), tapi ga pernah muncul sebagai income/P&L. Ikut net worth tanpa toggle (beda dari
CAPEX/Claim) karena ini beneran aset keuangan milik owner, cuma belum bisa dicairkan.

---

## Wealth dipisah Cash · Invest · FA · Debt&Claim, toggle CAPEX jadi toggle Fixed Assets (2026-10)

Owner mau asset yang bisa langsung ngaruh ke net worth dipisah dari yang ga bisa cepat dicairkan.
Tab lama (Assets · Liquid · Debt · Claim) rancu: "Liquid" artinya cash, padahal saham/reksadana
juga likuid; CAPEX nyampur sama saham; Claim punya tab sendiri padahal konsepnya kebalikan Debt.

**Klasifikasi:** Cash = akun; Invest = semua tipe asset selain FA & claim — bond/deposito/gold
MASUK invest (owner: "bentuk investasi lainnya"), walau ada lock period; FA (Fixed Assets) =
`capex` + `jht`; Claim tetap toggle sendiri, ditampilin satu tab sama Debt dengan DUA angka
(sengaja ga di-net — "debt − claim" bisa kebaca utang turun padahal cuma ada piutang).

**Toggle CAPEX → toggle FA.** Field `settings.includeCapexInNetWorth` TIDAK di-rename (nilai
user yang udah ke-set tetap kepakai), artinya aja yang jadi "sertakan Fixed Assets". Konsekuensi
yang diputuskan eksplisit (opsi 1 dari dua yang ditawarin): JHT ikut toggle, dan karena default
OFF, JHT yang baru ditambahin minggu sebelumnya langsung keluar dari net worth sampai toggle
dinyalain. Alasan owner: JHT ga cepat dicairkan, jadi ga bisa langsung dianggap net worth —
persis definisi FA. Opsi 2 (JHT selalu dihitung, toggle cuma CAPEX) ditolak karena bikin toggle
FA ga sepenuhnya FA.

**Data:** snapshot nambah `totalFixedAssets` (additive); `netWorthFromParts()` pakai
`fixedAssets ?? capex` jadi snapshot pra-JHT (cuma punya `totalCapex`) angkanya identik — JHT
belum ada waktu itu. `netWorthComposition()` balikin `fixedAssets` (+ alias `capex`). Backfill
CAPEX ke snapshot lama tetap jalan apa adanya (cuma ngisi `totalCapex`).

---

## Jual / Cairkan Fixed Assets reuse flag `redeemed` bond (2026-10)

Owner minta tombol jual (CAPEX) / cairkan (JHT) di sheet FA, nominal default nilai terakhir tapi
bisa diedit (harga jual barang bisa beda dari nilai buku). Daripada bikin flag baru (`sold`,
`cashedOut`) + reversal + agregasi bulkDelete + filter list masing-masing, dipilih REUSE
`redeemed` + `assetDir:"redeem"` yang udah ada buat bond — semantiknya sama ("posisi ini udah
ditutup, uangnya masuk akun, dokumen tetap ada buat riwayat"), jalur reversal/bulk delete/filter
otomatis jalan. Yang beda cuma label di UI (Pokok cair / Dijual / Dicairkan). JHT sebagian pakai
`assetDir:"sell"` tanpa qty (pola qtyless) karena JHT emang bisa diklaim sebagian; butuh satu
cabang reversal khusus jht di `applyAssetQtyEffect()` & `bulkDelete()` (saldo balik naik).
Selisih harga jual vs nilai buku CAPEX sengaja cuma insight di sheet, bukan realized P&L (roadmap
TASKS.md #1 masih berlaku).

---

## Tambah Asset: cuma daftarin, pembelian lewat Catat Pembelian (2026-10)

Bug yang ketemu owner: beli saham baru lewat Tambah Asset (isi lot + avg buy) → nilai asset
nambah tapi cash ga kepotong, karena form itu cuma bikin dokumen asset; transaksi beli cuma ada
di "Catat Pembelian" yang baru muncul SETELAH asset ada. Net worth naik palsu sebesar modalnya.

Opsi pertama yang dirancang: section "catat pembelian dari akun" di dalam form Tambah Asset
(nominal dihitung dari qty×avg). DITOLAK owner — dua jalur nulis pembelian (form asset + Catat
Pembelian) bikin form-nya ngaco dan dobel logika weighted avg. Dipilih: form Tambah Asset cuma
daftarin asset ke list (jumlah/harga boleh kosong, validasi dilepas), lalu sheet Catat Pembelian
langsung kebuka — SATU jalur tulis pembelian, yang udah punya akun sumber, qty, harga, dan
weighted avg. Data lama yang terlanjur masuk tanpa transaksi sengaja ga dimigrasi (owner: udah
kelewat).

---

## Cicilan kartu kredit: debt ber-`creditAccountId`, utang tetap di saldo CC (2026-10)

Owner beli barang satuan pakai kartu kredit lalu dicicil, mau dicatat pakai pencatatan cicilan
yang ada TAPI motong limit kartu. CLAUDE.md sebelumnya bilang "cicilan 0% CC = konsep terpisah
dari debtId, jangan dicampur" — direvisi dengan batasan jelas biar ga double count:

- **Utang CC tetap SATU sumber: saldo negatif akun credit.** Pembelian dicatat sebagai expense
  biasa di akun CC (limit kepotong, masuk cashflow bulan beli — sama kayak belanja CC lain).
- **Debt ber-`creditAccountId` = jadwal cicilan doang**, outstanding-nya TIDAK masuk
  `totalDebtIDR()`. Kalau masuk, utang yang sama kehitung dua kali (di saldo CC dan di debt).
- Transaksi pembelian pakai `debtDir:"purchase"` (jenis ketiga setelah borrow/payment) yang
  `debtTxDelta()`-nya 0 — link ke debt buat riwayat, tapi ga nyentuh outstanding/sisa bulan.
- Pembayaran cicilan = transfer cash → CC ber-`debtId` (pola Bayar Tagihan), BUKAN expense —
  expense-nya udah tercatat pas beli, kalau bayar dicatat expense lagi cashflow dobel.
- Konsekuensi: debt CC disembunyiin dari dropdown "Potong hutang?" (expense generik) — kalau
  dibayar lewat situ, outstanding turun tapi saldo kartu ga, jadi ga sinkron.

Alternatif yang ditolak: nambah field "installment" di akun CC sendiri (butuh model & UI baru,
padahal `debts` udah punya cicilan/bln, jatuh tempo, sisa bulan, riwayat, arsip).

**Tambahan (bayar tagihan = bayar cicilan sekalian).** Tagihan bulanan kartu udah termasuk porsi
cicilan, jadi owner ga mau catat dua kali. Sheet Bayar Tagihan dikasih checklist cicilan kartu
itu; total bayar dipecah jadi transfer per cicilan (ber-debtId, biar hook nurunin outstanding)
+ transfer sisa tagihan. Dipecah (bukan satu transfer dengan banyak debtId) karena model
transaksi cuma punya SATU `debtId` dan hook debt per transaksi — satu transfer per cicilan adalah
bentuk paling sederhana yang reversal-nya tetap benar pas salah satu dihapus.

## Audit 2026-12: batch bugfix dari baca ulang seluruh kode (2026-12)

Audit statis seluruh app (test, syntax, import/export, route, endpoint eksternal, baca kode) nemu
sepuluh bug + beberapa minor. Semua dicatat dulu di `BUGS.md`, lalu dicicil dari yang termudah.
Yang belum: tulis berantai offline (`BUGS.md` #4, jadi TASK-1 di `TASKS.md`). Catatan "kenapa"
per perbaikan:

**"Tambah Hutang / Cicilan" ga pernah nyimpen.** `openNewDebtSheet()` manggil `closeSheet()` lalu
masih baca `#nd-inst`/`#nd-due`/`#nd-months`/`#nd-cat`. `openSheet()` balikin elemen `#sheet` itu
sendiri dan `closeSheet()` ngosongin `innerHTML`-nya, jadi `querySelector` balik `null` →
`TypeError` sebelum `add("debts")` jalan — tanpa toast, karena error-nya di promise yang ga
ditangkep. Kena ketiga jenis hutang, dan udah begitu sebelum fitur cicilan kartu ditambah (jadi
cicilan kartu praktis belum pernah kepakai dengan data asli sebelum fix ini). Jadi ATURAN WAJIB
#13. Scan seluruh sheet: cuma satu tempat ini yang punya polanya.

**`assetDir:"redeem"` ngedebit akun.** `accountBalances()` cuma ngenalin `"sell"` sebagai dana
masuk; `"redeem"` (cairkan pokok bond, jual CAPEX, cairkan JHT penuh) jatuh ke cabang transfer
biasa. Ada sejak fitur bond, ga ketahuan karena `txRow()` nampilinnya sebagai dana masuk dan ga
ada test. Konsekuensi fix: saldo akun yang pernah nerima pencairan naik 2× nominal; kalau dulu
selisihnya ditutup lewat Reconcile, penyesuaian lama itu jadi dobel dan perlu reconcile ulang.
Data transaksi lama TIDAK dimigrasi — yang salah kalkulasinya, bukan datanya.

**Beli/jual asset dibatasi akun se-currency.** `amount` dihitung dalam currency asset lalu
didebit mentah ke akun mana pun. Dua opsi: konversi pakai `effectiveRate()` di sheet trade, atau
batasi dropdown. Owner milih batasi ("transfer dulu") — transfer lintas currency udah punya field
kurs + nominal diterima yang bisa dikoreksi manual, sedangkan konversi otomatis di sheet trade
bakal nyimpen kurs tebakan yang ga bisa dikoreksi. Berlaku juga buat asset qtyless & Claim.

**Nominal USD desimal: cuma di input yang akunnya bisa USD.** `attachThousands()` ngebuang semua
non-digit (benar buat Rupiah). Daripada ngubah helper itu (dipakai puluhan input yang emang
Rupiah: budget, target, limit, hutang), dibikin `attachMoneyInput()` yang ngikut currency akun
terpilih dan dipasang di sheet transaksi, topup/cairkan goal, dan Bayar Tagihan. Recurring &
Bayar Cicilan hutang SENGAJA belum (hutang selalu Rupiah; recurring USD belum ada kasusnya).

**Asset `redeemed` dapet section "✅ Selesai".** Sebelumnya difilter total dari list sementara
toast-nya nyuruh "hapus di Edit Asset" — ga ada jalan ke sana. Dipilih section di bawah list
(pola Arsip Debt/Claim) ketimbang tombol hapus di sheet detail pencairan, biar satu tempat aja
yang ngurus hapus asset (guard link goal & `deleteAssetKeepHistory()` udah di Edit Asset).

**Penunda re-render cuma buat Setting & Zona Bahaya.** Input teks di view (bukan sheet) kehapus /
kehilangan fokus tiap store emit, dan danger.js malah nge-render ulang per ketikan. Guard global
ditolak: view lain ngandelin render langsung (rate proyeksi Wealth nulis setting lalu nunggu chart
ke-render), dan `<select>` di desktop tetap fokus abis dipilih — view-nya bakal basi. Render
tertunda juga SENGAJA ga dijalanin di `focusout`: blur kejadian pas `mousedown` di tombol Simpan,
render di situ ngeganti tombolnya sebelum `click` nyampe (klik hilang + ketikan kehapus). Makanya
pemicunya klik tombol + jeda 250 ms, plus guard dilepas 4 detik (di iOS tap tombol ga nge-blur
input, dan emit hasil tulis bisa telat).

**Listener gagal ga bikin `ready`.** Opsi "tandain ready biar app kebuka" ditolak —
`upsertSnapshot()` bakal nulis snapshot dari data yang cuma kebaca sebagian. Cukup `loadError`
ditampilin.

**Lain-lain.** Edit transaksi di akun arsip: akun itu tetap masuk dropdown (dulu Simpan diam-diam
mindahin ke akun pertama). Import: Cancel di dialog pertama = MERGE, jadi ditambah konfirmasi
kedua sebagai jalan batal (dialog native cuma dua tombol; sheet tiga tombol dianggap berlebihan).
Chart.js: `<script>` tanpa `crossorigin` = respons opaque = SW ga pernah nge-cache, padahal
komentar di `sw.js` ngeklaim chart jalan offline. Kurs pindah ke `api.frankfurter.dev/v1` (domain
lama cuma redirect). Hapus kategori/akun ngecek referensi di luar transaksi. Icon kategori
di-escape. Target Milestone bisa dikosongin (dulu dipaksa balik ke default).

## Label asset & alokasi per kategori (2026-12)

**Label = field baru, bukan nempel di `symbol`/`name`.** Kebutuhannya: satu saham kepecah di dua
broker dengan avg & lot beda. Dua dokumen asset ber-symbol sama udah jalan dari dulu
(`refreshPrices()` nge-loop semua asset, symbol di-dedupe cuma buat request), yang kurang cuma
pembedanya. Opsi "tulis `ADRO-STOCKBIT` di symbol" ditolak (auto-refresh ga match TradingView);
opsi "pakai `name`" ditolak (name = nama emiten, dan report/snapshot nampilin symbol, bukan name).
Label ga dipakai buat matching apa pun — `capexSymbolSet()` & provider harga tetap baca `symbol`.

**Kategori otomatis dari scanner TradingView, satu level, bahasa Indonesia.** Kolom `sector` +
`industry` ikut di request harga yang sama (tanpa request tambahan). Dipetakan ke SATU kategori:
industri bank/batubara/properti diangkat jadi kategori sendiri ("Bank", bukan "Finance"), sisanya
terjemahan sektor. Dua level (sektor → industri) ditolak: "Major Banks" vs "Regional Banks" malah
mecah hal yang mau dilihat sebagai satu ("bank berapa persen"). Override manual menang selamanya
(`categorySource:"manual"`). Saham US/crypto/reksa dana: manual (provider harganya ga ngasih
sektor di endpoint yang dipakai).

**Alokasi cuma grup Invest.** FA (CAPEX/JHT) dan Claim ga ikut — sama dengan pemisahan tab
Wealth. Satu fungsi pure (`allocationFromItems`) buat kartu di tab Invest dan report, biar
angkanya ga bisa beda.

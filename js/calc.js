// Kalkulasi murni — SEMUA fungsi di sini cuma butuh `state` (+ parameter lain kayak `month`)
// sebagai input eksplisit, TIDAK ada import Firebase/DOM, TIDAK baca Date.now()/wall-clock
// langsung (bulan "sekarang" selalu masuk sebagai parameter dari caller) — ini jantung app
// (saldo akun, net worth, dll), diekstrak dari store.js biar bisa di-test lewat
// `node tests/calc.test.mjs` tanpa perlu Firebase SDK & tetap deterministik. store.js adalah
// wrapper tipis di atas modul ini yang manggil tiap fungsi dengan `state` global — perilaku
// runtime app TIDAK berubah, cuma lokasi kodenya yang pindah.
//
// Kalau nyentuh file ini, jalankan `node tests/calc.test.mjs` sebelum selesai (lihat CLAUDE.md
// ATURAN WAJIB). Boleh import dari `./utils.js` (murni, TIDAK ada Firebase juga) kalau butuh
// helper tanggal — JANGAN duplikasi ulang logic yang udah ada di sana.
import { addMonths, toDateStr } from "./utils.js";

export const activeAccounts = (state) => state.accounts.filter((a) => !a.isArchived);

// Urutan manual (drag di #/accounts & #/goals): field `sortOrder` (integer, additive). Dokumen
// tanpa sortOrder (lama / baru dibuat) ngumpul di BAWAH yang udah diurutin, urutan relatif mereka
// dipertahankan (sort stabil). Dipasang di store.js `track()` buat accounts & goals, jadi SEMUA
// consumer (Home, dropdown tx-sheet, recurring, report) otomatis ngikut tanpa sort ulang sendiri.
const orderOf = (x) => (Number.isFinite(x.sortOrder) ? x.sortOrder : Number.MAX_SAFE_INTEGER);
export const compareSortOrder = (a, b) => orderOf(a) - orderOf(b);
export const catById = (state, id) => state.categories.find((c) => c.id === id);
export const acctById = (state, id) => state.accounts.find((a) => a.id === id);

// Kurs efektif: manual override di settings > auto > fallback
export const effectiveRate = (state) =>
  Number(state.settings.usdIdrManual) || state.usdIdr?.rate || 16000;

// Saldo per akun dihitung dari jurnal (auditable). accountId perannya kondisional buat
// TIGA jenis transaksi transfer (lihat CLAUDE.md Data Model): topup goal / beli asset →
// accountId = SUMBER (didebit); pencairan goal / jual asset → accountId = TUJUAN (dikredit);
// transfer akun-ke-akun biasa → accountId = sumber DAN toAccountId (kalau ada) = tujuan.
export function accountBalances(state) {
  const bal = {};
  state.accounts.forEach((a) => (bal[a.id] = Number(a.initialBalance) || 0));
  for (const t of state.transactions) {
    const amt = Number(t.amount) || 0;
    if (t.type === "expense") bal[t.accountId] = (bal[t.accountId] || 0) - amt;
    else if (t.type === "income") bal[t.accountId] = (bal[t.accountId] || 0) + amt;
    else if (t.type === "transfer") {
      // Pinjaman MASUK dari hutang (`debtId` + `debtDir:"borrow"`, lihat blok Hutang di bawah):
      // akun dikredit, ga ada akun lain yang didebit — BUKAN income (uang pinjaman bukan pendapatan).
      if (t.debtId && t.debtDir === "borrow") {
        bal[t.accountId] = (bal[t.accountId] || 0) + amt;
      // "redeem" (cairkan pokok bond / jual CAPEX / cairkan JHT penuh) = dana MASUK, sama kayak sell.
      } else if (t.fromGoalId || (t.assetId && (t.assetDir === "sell" || t.assetDir === "redeem"))) {
        bal[t.accountId] = (bal[t.accountId] || 0) + amt;
      } else if (t.toGoalId || (t.assetId && t.assetDir === "buy")) {
        bal[t.accountId] = (bal[t.accountId] || 0) - amt;
      } else {
        bal[t.accountId] = (bal[t.accountId] || 0) - amt;
        // Transfer lintas mata uang (IDR→USD / USD→IDR): `toAmount` (opsional, additive) = nominal
        // yang DITERIMA akun tujuan dalam currency-nya sendiri. Kalau ga ada (transfer se-currency,
        // atau data lama pra-fitur), tujuan dikredit `amount` apa adanya kayak dulu.
        const credited = t.toAmount != null && t.toAmount !== "" ? (Number(t.toAmount) || 0) : amt;
        if (t.toAccountId) bal[t.toAccountId] = (bal[t.toAccountId] || 0) + credited;
      }
    }
  }
  return bal;
}

// ============== Akun tipe `credit` (kartu kredit) ==============
// Kartu kredit TETAP akun biasa (transaksi expense/transfer jalan generic lewat accountId-nya,
// accountBalances() TIDAK ada mekanisme khusus) — cuma KALKULASI/PRESENTASI-nya yang beda dari
// akun cash lain: utang CC (saldo negatif) dihitung lewat DEBT PATH (`totalDebtIDR()` di bawah),
// BUKAN cash path lagi (v1 dulu lewat cash path, dipindah — lihat DECISIONS.md kalau butuh
// alasan lengkap perubahannya). Definisi di sini sengaja diletakkan SEBELUM totalCashIDR()
// karena fungsi itu sekarang butuh `isCreditAccount()`.
export const isCreditAccount = (acct) => acct.type === "credit";

// `balances` = output accountBalances(state) — dioper biar caller ga perlu hitung ulang tiap
// panggil (dipakai bareng buat banyak akun di satu render).
export const creditUsed = (acct, balances) => {
  const b = balances[acct.id] || 0;
  return b < 0 ? -b : 0;
};

// null = ga ada limit (creditLimit 0/kosong) — BUKAN 0, biar UI bisa bedain "unlimited" dari
// "udah pas-pasan"/"over limit" (0 atau negatif).
export const creditRemaining = (acct, balances) => {
  const limit = Number(acct.creditLimit) || 0;
  if (limit <= 0) return null;
  return limit - creditUsed(acct, balances);
};

// Total utang CC semua akun credit, dalam IDR — dipakai LANGSUNG di formula `totalDebtIDR()`
// (CC lewat debt path sekarang) DAN buat breakdown tampilan (misah baris "🪪 Kartu Kredit" dari
// "💳 Debt" cicilan di Wealth/report, dua-duanya tetap sum ke `totalDebtIDR()` yang sama).
export function totalCreditDebtIDR(state) {
  const bal = accountBalances(state);
  const rate = effectiveRate(state);
  return activeAccounts(state)
    .filter(isCreditAccount)
    .reduce((sum, a) => sum + creditUsed(a, bal) * (a.currency === "USD" ? rate : 1), 0);
}

// Total cash dalam IDR (akun USD dikonversi). Akun tipe `credit` DIKECUALIKAN kalau balance-nya
// NEGATIF (utang — masuk `totalDebtIDR()` sekarang, bukan sini) — TAPI kalau kebetulan saldo CC
// POSITIF (overpay, edge case yang udah di-flag `integrity.js` sebagai kemungkinan salah), bagian
// positif itu TETAP keitung cash, biar nilainya ga "ilang" dari net worth (`totalCreditDebtIDR()`
// di atas cuma ngitung bagian NEGATIF/utang, jadi ga ada double-count maupun kehilangan value
// buat kombinasi sign manapun — lihat test "credit: saldo CC positif" di calc.test.mjs).
export function totalCashIDR(state) {
  const bal = accountBalances(state);
  const rate = effectiveRate(state);
  return activeAccounts(state).reduce((sum, a) => {
    let b = bal[a.id] || 0;
    if (isCreditAccount(a) && b < 0) b = 0;
    return sum + (a.currency === "USD" ? b * rate : b);
  }, 0);
}

// Nilai asset (harga manual). Saham IDX: qty dalam LOT → ×100 lembar. CAPEX (lihat blok di
// bawah) dispatch ke capexValueIDR — nilainya auto-dihitung dari penyusutan, bukan harga manual.
// Bond (lihat blok di bawah) dispatch ke bondValueIDR — nilai default par (`principal`), BUKAN
// qty×harga/unit kayak saham. `nowMonth` cuma dipakai buat CAPEX (tipe lain abaikan parameter
// ini) — WAJIB dikirim eksplisit oleh caller (store.js → currentMonth()), calc.js ga boleh baca
// wall-clock sendiri.
export function assetValueIDR(state, a, nowMonth) {
  if (a.type === "capex") return capexValueIDR(state, a, nowMonth);
  if (a.type === "bond") return bondValueIDR(state, a);
  if (a.type === "receivable") return receivableValueIDR(state, a);
  if (a.type === "jht") return jhtValueIDR(state, a);
  const rate = effectiveRate(state);
  const qty = Number(a.quantity) || 0;
  const price = Number(a.manualPrice) || 0;
  const shares = a.type === "stock_id" ? qty * 100 : qty;
  const val = shares * price;
  return a.currency === "USD" ? val * rate : val;
}

export function assetCostIDR(state, a) {
  if (a.type === "bond") return bondCostIDR(state, a);
  // Piutang ga punya konsep gain/loss — cost = value, P&L selalu 0 (lihat blok Piutang di bawah).
  if (a.type === "receivable") return receivableValueIDR(state, a);
  // JHT juga: ga ada harga beli, saldo bukan gain — cost = value (lihat blok JHT di bawah).
  if (a.type === "jht") return jhtValueIDR(state, a);
  const rate = effectiveRate(state);
  const qty = Number(a.quantity) || 0;
  const avg = Number(a.avgBuyPrice) || 0;
  const shares = a.type === "stock_id" ? qty * 100 : qty;
  const val = shares * avg;
  return a.currency === "USD" ? val * rate : val;
}

// ============== CAPEX: asset fisik yang auto-susut nilainya tiap bulan ==============
// Barang habis pakai/susut (laptop, kendaraan, elektronik, dll) — beda dari investasi (saham/
// reksadana/dll) yang nilainya naik-turun ngikutin harga pasar, CAPEX SELALU turun predictable
// tiap bulan pakai reducing-balance (declining balance, kayak metode akuntansi): value = harga
// beli × (1 − pct)^bulan-berjalan-sejak-tanggal-beli. `quantity` SELALU 1 (dipaksa di form asset,
// ga ada konsep qty buat barang fisik satuan). `avgBuyPrice` DIREUSE sebagai harga beli awal
// (bukan field baru) — biar assetCostIDR() otomatis jalan tanpa perubahan, jadi P&L existing di
// assetRow()/report-md.js otomatis kebaca sebagai "kerugian" dari penyusutan tanpa kode baru.
// `redeemed:true` = barangnya udah DIJUAL (`openFixedAssetSellSheet()` wealth.js, transfer
// `assetDir:"redeem"` — reuse flag & reversal yang sama kayak bond) → nilai 0, dokumen tetap ada.
export function capexLocalValue(state, a, nowMonth) {
  if (a.redeemed === true) return 0;
  const price = Number(a.avgBuyPrice) || 0;
  const pct = Number(a.depreciationPctMonth) || 0;
  const purchaseMonth = (a.purchaseDate || "").slice(0, 7);
  if (!purchaseMonth || !nowMonth) return price;
  const elapsed = Math.max(0, monthsBetween(purchaseMonth, nowMonth));
  return price * Math.pow(1 - pct, elapsed);
}

export function capexValueIDR(state, a, nowMonth) {
  const rate = effectiveRate(state);
  const val = capexLocalValue(state, a, nowMonth);
  return a.currency === "USD" ? val * rate : val;
}

// ============== Bond / SBN Ritel (ORI, SR, SBR, ST) — TASK-4 ==============
// Beli senilai `principal` (kelipatan Rp1jt), dapet kupon periodik yang cair ke rekening —
// KUPON TIDAK DIHITUNG OTOMATIS di sini (keputusan owner: pajak PPh final 10%, pembulatan, &
// timing mutasi RDN beda-beda tiap kali cair, bikin angka app gampang meleset dari realita kalau
// diotomatisasi — lihat DECISIONS.md), user input manual transaksi income pas kupon beneran cair
// (`openBondCouponSheet`, wealth.js). Pokok balik 100% saat `maturityDate` — PERISTIWA TERPISAH
// dari kupon, dicatat lewat `openBondRedeemSheet()` (transfer transaction ber-`assetId`+
// `assetDir:"redeem"`, db.js `applyAssetQtyEffect()` di-extend buat nge-handle arah ini).
//
// Nilai TIDAK fluktuatif kayak saham (`bondLocalValue`): default = par (`principal` apa adanya).
// `manualPrice` (opsional) = nilai pasar sekunder ABSOLUT dalam currency bond ini (BUKAN qty×
// harga/unit — bond ga punya qty yang berarti, `principal` udah representasi "nilai Rp" langsung,
// beda dari saham yang qty×harga/lembar). `quantity` DIPAKSA 1 di form (pola sama CAPEX) — ga ada
// konsep qty buat instrumen lump-sum kayak gini.
//
// `redeemed:true` (di-set `openBondRedeemSheet()` saat pokok dicairkan) -> value & cost 0 (posisi
// udah ditutup, duitnya balik ke cash, ga ada lagi yang "dipegang") TAPI dokumen assets-nya TETAP
// ADA (ga dihapus, jejak riwayat kepertahankan) — filter dari list ASSET AKTIF ada di UI
// (wealth.js `renderAssets()`), BUKAN di sini (di sini cuma soal nilai, bukan visibility).
export function bondLocalValue(a) {
  if (a.redeemed === true) return 0;
  const market = Number(a.manualPrice) || 0;
  return market > 0 ? market : (Number(a.principal) || 0);
}

export function bondValueIDR(state, a) {
  const rate = effectiveRate(state);
  const val = bondLocalValue(a);
  return a.currency === "USD" ? val * rate : val;
}

// Cost basis bond SELALU `principal` (BUKAN avgBuyPrice — field itu ga dipakai buat bond sama
// sekali, beda dari CAPEX yang REUSE avgBuyPrice) — P&L bond = value − principal, otomatis 0
// kalau `manualPrice` kosong (BENAR, bond par ga punya gain/loss sampai ada harga pasar eksplisit
// yang beda). Redeemed -> 0 juga, biar P&L ga nyisain klaim "rugi" palsu buat posisi yang udah
// ditutup (uangnya balik 100% ke cash, bukan hilang).
export function bondCostIDR(state, a) {
  if (a.redeemed === true) return 0;
  const rate = effectiveRate(state);
  const principal = Number(a.principal) || 0;
  return a.currency === "USD" ? principal * rate : principal;
}

// Helper INFORMATIF doang (TIDAK pernah dipakai buat bikin transaksi/kalkulasi net worth) —
// estimasi tanggal kupon berikutnya + nominal kasar (SEBELUM pajak), buat teks bantu di UI
// (assetRow/openBondCouponSheet, wealth.js). Return null kalau ga cukup data buat diestimasi
// (belum redeemed-check dulu, butuh couponRatePA>0 + principal>0 + issueDate/purchaseDate) ATAU
// kalau estimasi tanggalnya udah lewat `maturityDate` (ga ada kupon lagi setelah jatuh tempo).
// `todayStr` WAJIB dikirim eksplisit oleh caller (bukan baca wall-clock sendiri di sini, pola
// sama fungsi calc.js lain yang butuh "hari ini").
export function bondNextCouponHint(a, todayStr) {
  if (a.type !== "bond" || a.redeemed === true) return null;
  const rate = Number(a.couponRatePA) || 0; // desimal 0-1, pola sama projectionRateA/B
  const period = Math.max(1, Number(a.couponPeriodMonths) || 1);
  const principal = Number(a.principal) || 0;
  const anchor = a.issueDate || a.purchaseDate;
  if (rate <= 0 || principal <= 0 || !anchor || !todayStr) return null;
  const d = new Date(`${anchor}T00:00:00`);
  const t = new Date(`${todayStr}T00:00:00`);
  if (isNaN(d.getTime()) || isNaN(t.getTime())) return null;
  while (d.getTime() <= t.getTime()) d.setMonth(d.getMonth() + period);
  const nextDate = toDateStr(d);
  if (a.maturityDate && nextDate > a.maturityDate) return null; // ga ada kupon lagi setelah jatuh tempo
  const estAmount = Math.round(principal * (rate / 12) * period);
  return { nextDate, estAmount };
}

// ============== Piutang (receivable) — uang yang dipinjemin ke orang, "asset mengendap" ==============
// Tipe asset BARU (bukan collection baru), REUSE mesin `qtyless` (lump-sum, "Jumlah N/A"): `qtyless`
// DIPAKSA true di form, `quantity` selalu 1, `manualPrice` = SISA PIUTANG (outstanding, nilai
// asset ini), `avgBuyPrice` = TOTAL YANG PERNAH DIPINJAMKAN (informatif). Transaksinya lewat
// `openQtylessTradeSheet()` (wealth.js) yang di-relabel: "buy" = kasih pinjaman (akun didebit,
// sisa piutang & total dipinjamkan naik), "sell" = terima pembayaran (akun dikredit, sisa piutang
// turun, total dipinjamkan TETAP) — jadi reversal hapus transaksi (db.js applyAssetQtyEffect
// cabang qtyless), bulkDelete, dan integrity qtyless OTOMATIS jalan tanpa cabang baru.
// Yang BEDA dari qtyless biasa: (1) cost = value → P&L SELALU 0 (piutang bukan investasi, ga ada
// unrealized gain/loss — kalau beneran ga ketagih, itu di-handle user manual: kurangi sisa via
// Edit Asset atau catat expense), (2) field tambahan `debtorName` (siapa) + `dueDate` (kapan bisa
// ditagih, "YYYY-MM-DD", opsional), (3) ikut toggle `settings.includeReceivablesInNetWorth`
// (default TRUE/include — beda dari CAPEX yang default exclude: uang yang dipinjemin itu beneran
// keluar dari cash, kalau ga dihitung net worth bakal keliatan "jatuh" persis sebesar pinjaman
// padahal cuma pindah bentuk; user yang mau konservatif tinggal matiin toggle-nya di Wealth →
// Total). Sisa 0 = lunas (badge, pola sama `debts`), asset-nya boleh dihapus (transaksi tetap ada,
// lihat db.js deleteAssetKeepHistory()).
export const isReceivable = (a) => a.type === "receivable";

// `isArchived` (KHUSUS piutang — tipe asset lain ga punya arsip, dihapus aja) → nilai 0: piutang
// ditutup (lunas, atau di-write-off karena ga ketagih), berhenti dihitung net worth & disembunyiin
// dari list aktif. Piutang SENGAJA GA BISA DIHAPUS (keputusan owner) — riwayat pinjaman/pembayaran
// harus tetap ada, arsip satu-satunya jalan "beresin". Pola sama bond `redeemed`.
export function receivableLocalValue(a) {
  if (a.isArchived === true) return 0;
  return Math.max(0, Number(a.manualPrice) || 0);
}

export function receivableValueIDR(state, a) {
  const rate = effectiveRate(state);
  const val = receivableLocalValue(a);
  return a.currency === "USD" ? val * rate : val;
}

// Total sisa piutang, IDR — dipakai `netWorthIDR()` buat conditional include/exclude (toggle
// settings.includeReceivablesInNetWorth), pola PERSIS `totalCapexIDR()`: `totalAssetsIDR()` TETAP
// termasuk piutang apa adanya, exclude-nya cuma lewat `netWorthFromParts()`.
export const totalReceivablesIDR = (state) =>
  state.assets.filter(isReceivable).reduce((s, a) => s + receivableValueIDR(state, a), 0);

// ============== JHT (Jaminan Hari Tua) — saldo lump-sum yang diupdate manual ==============
// Saldo program hari tua (iuran potong gaji tiap bulan). Nilai = `manualPrice` apa adanya (saldo
// total, BUKAN qty×harga/unit — `quantity` dipaksa 1, diabaikan di sini), diupdate MANUAL lewat
// form Edit Asset tiap bulan. TIDAK ada harga beli (`avgBuyPrice` dipaksa 0 & di-hide) dan
// kenaikannya TIDAK dianggap gain/revenue: cost = value → P&L selalu 0, ga ada transaksi
// beli/jual (iuran dipotong dari gaji, ga lewat akun manapun di app). Ikut net worth & tab Assets
// kayak asset biasa; ga auto-refresh.
// `redeemed:true` = saldo udah dicairkan PENUH (`openFixedAssetSellSheet()`); pencairan SEBAGIAN
// = transaksi `assetDir:"sell"` yang ngurangin `manualPrice` (reversal: db.js applyAssetQtyEffect
// cabang jht nambahin balik).
export function jhtLocalValue(a) {
  if (a.redeemed === true) return 0;
  return Math.max(0, Number(a.manualPrice) || 0);
}

export function jhtValueIDR(state, a) {
  const rate = effectiveRate(state);
  const val = jhtLocalValue(a);
  return a.currency === "USD" ? val * rate : val;
}

export const totalAssetsIDR = (state, nowMonth) =>
  state.assets.reduce((s, a) => s + assetValueIDR(state, a, nowMonth), 0);

// Total nilai CAPEX doang — masih dipakai snapshot (`totalCapex`, backfill) & breakdown; buat net
// worth sekarang yang di-toggle adalah SELURUH Fixed Assets (lihat blok di bawah).
export const totalCapexIDR = (state, nowMonth) =>
  state.assets.filter((a) => a.type === "capex").reduce((s, a) => s + assetValueIDR(state, a, nowMonth), 0);

// ============== Klasifikasi likuiditas asset: Invest vs Fixed Assets (FA) ==============
// Tab Wealth: Cash (akun) · Invest (investasi yang bisa dicairkan) · FA (fixed assets: CAPEX &
// JHT — ga bisa cepat dicairkan) · Debt & Claim. Claim (`receivable`) bukan dua-duanya, punya
// toggle sendiri. Toggle `settings.includeCapexInNetWorth` (nama field dipertahankan buat kompat
// data lama) SEKARANG berarti "sertakan Fixed Assets" — ngatur CAPEX DAN JHT sekaligus, default
// OFF (keputusan owner: JHT ga cepat dicairkan, jangan langsung dianggap net worth).
// ================= Label & kategori asset =================
// `label` (free text, opsional) — pembeda asset yang symbol-nya SAMA (mis. ADRO di dua broker:
// dua dokumen asset, symbol dua-duanya "ADRO" biar auto-refresh harga tetap match TradingView,
// label "Stockbit" / "Pluang"). SENGAJA field terpisah dari `symbol` (kunci provider harga) dan
// `name` (nama panjang emiten) — label ga pernah dipakai buat matching apa pun, murni tampilan.
// `assetTitle()` SATU-SATUNYA formatter judul asset (list, sheet, History, goal-link, report);
// `preferName` = ikut kebiasaan lama tiap tempat (list pakai name dulu, sheet beli/jual pakai
// symbol dulu). Aman buat `assetSnapshot` (asset yang udah dihapus) — field kosong = tanpa suffix.
export function assetTitle(a, preferName = false) {
  if (!a) return "?";
  const base = (preferName ? (a.name || a.symbol) : (a.symbol || a.name)) || "?";
  const label = String(a.label || "").trim();
  return label ? `${base} · ${label}` : base;
}

// Kategori (sektor) otomatis dari TradingView scanner (kolom `sector` + `industry`, bahasa
// Inggris) → satu kategori bahasa Indonesia buat breakdown alokasi. Industri yang sering dipakai
// buat ngomongin porsi portofolio (bank, batubara, properti) diangkat jadi kategori sendiri,
// sisanya ikut sektor. Sektor yang ga dikenal dibalikin apa adanya (lebih baik teks Inggris
// daripada kosong). User bisa override manual di Edit Asset (`categorySource: "manual"`).
const TV_SECTOR_ID = {
  "Commercial Services": "Jasa Komersial", "Communications": "Telekomunikasi",
  "Consumer Durables": "Barang Konsumen Tahan Lama", "Consumer Non-Durables": "Barang Konsumen",
  "Consumer Services": "Jasa Konsumen", "Distribution Services": "Distribusi",
  "Electronic Technology": "Teknologi Elektronik", "Energy Minerals": "Energi",
  "Finance": "Keuangan", "Health Services": "Layanan Kesehatan", "Health Technology": "Farmasi & Alkes",
  "Industrial Services": "Jasa Industri", "Miscellaneous": "Lain-lain",
  "Non-Energy Minerals": "Tambang Non-Energi", "Process Industries": "Industri Proses",
  "Producer Manufacturing": "Manufaktur", "Retail Trade": "Ritel", "Technology Services": "Teknologi",
  "Transportation": "Transportasi", "Utilities": "Utilitas",
};
export function tvCategory(sector, industry) {
  const sec = String(sector || "").trim();
  const ind = String(industry || "").trim();
  if (/\bbanks?\b/i.test(ind)) return "Bank";
  if (/^coal$/i.test(ind)) return "Batubara";
  if (/real estate/i.test(ind)) return "Properti";
  return TV_SECTOR_ID[sec] || sec;
}

// Alokasi: porsi per tipe asset, lalu per kategori di dalam tiap tipe. PURE dari daftar item
// `{type, category, valueIDR}` — dipakai tab Invest (asset live) DAN report .md (posisi live /
// snapshot bulan lalu), biar angkanya ga pernah beda. Nilai ≤ 0 dibuang. Kategori disamain
// tanpa peduli huruf besar/kecil & spasi ("bank" = "Bank "), nama yang tampil = yang pertama
// ketemu; kategori kosong = `name: ""` (caller yang nentuin teks "Belum dikategorikan").
// `pct` tipe = dari total; `pct` kategori = dari tipenya, `pctOfTotal` = dari total.
export function allocationFromItems(items) {
  const rows = (items || []).map((x) => ({ type: x.type, category: String(x.category || "").trim(), valueIDR: Number(x.valueIDR) || 0, name: x.name || "" }))
    .filter((x) => x.valueIDR > 0);
  const total = rows.reduce((s, x) => s + x.valueIDR, 0);
  const byType = new Map();
  for (const x of rows) {
    if (!byType.has(x.type)) byType.set(x.type, { type: x.type, valueIDR: 0, cats: new Map() });
    const t = byType.get(x.type);
    t.valueIDR += x.valueIDR;
    const key = x.category.toLowerCase().replace(/\s+/g, " ");
    if (!t.cats.has(key)) t.cats.set(key, { name: x.category, valueIDR: 0, count: 0, members: [] });
    const c = t.cats.get(key);
    c.valueIDR += x.valueIDR;
    c.count += 1;
    // `members` = nama item (opsional, unik) buat keterangan "isinya apa aja" di kartu Klasifikasi.
    if (x.name && !c.members.includes(x.name)) c.members.push(x.name);
  }
  const types = [...byType.values()].map((t) => ({
    type: t.type, valueIDR: t.valueIDR, pct: total > 0 ? (t.valueIDR / total) * 100 : 0,
    categories: [...t.cats.values()].map((c) => ({
      ...c, pct: t.valueIDR > 0 ? (c.valueIDR / t.valueIDR) * 100 : 0, pctOfTotal: total > 0 ? (c.valueIDR / total) * 100 : 0,
    })).sort((a, b) => b.valueIDR - a.valueIDR),
  })).sort((a, b) => b.valueIDR - a.valueIDR);
  return { total, types };
}

export const FIXED_ASSET_TYPES = ["capex", "jht"];
export const isFixedAsset = (a) => FIXED_ASSET_TYPES.includes(a.type);
export const isInvestAsset = (a) => !isFixedAsset(a) && a.type !== "receivable";
// Alokasi grup Invest (tanpa Fixed Assets & Claim, tanpa asset yang udah dicairkan).
export const investAllocation = (state, nowMonth) => allocationFromItems(
  state.assets.filter((a) => a.redeemed !== true && isInvestAsset(a))
    .map((a) => ({ type: a.type, category: a.category, valueIDR: assetValueIDR(state, a, nowMonth), name: a.symbol || a.name })));

export const totalFixedAssetsIDR = (state, nowMonth) =>
  state.assets.filter(isFixedAsset).reduce((s, a) => s + assetValueIDR(state, a, nowMonth), 0);

export const totalInvestAssetsIDR = (state, nowMonth) =>
  state.assets.filter(isInvestAsset).reduce((s, a) => s + assetValueIDR(state, a, nowMonth), 0);

export const includeFixedAssetsSetting = (state) => state.settings.includeCapexInNetWorth === true;

// Utang cicilan (collection `debts`) + utang kartu kredit (`totalCreditDebtIDR()`, saldo negatif
// akun tipe `credit`) — CC lewat DEBT PATH sekarang (bukan cash path lagi, lihat bullet
// `isCreditAccount` di atas & DECISIONS.md). Dua sumber ini TETAP konsep terpisah (cicilan TETAP
// vs kartu revolving) — cuma DIJUMLAHKAN di sini biar netWorthIDR() otomatis bener; breakdown
// tampilan (Wealth/report) misahin lagi jadi 2 baris via `totalCreditDebtIDR()` + (totalDebtIDR −
// totalCreditDebtIDR) buat cicilan doang.
// ============== Hutang / cicilan (collection `debts`) — v2 (pola sama Piutang) ==============
// `isArchived` (hutang ditutup — lunas, atau dianggap selesai) → outstanding berhenti dihitung
// (`debtOutstanding()` = 0), disembunyiin ke section Arsip tab Debt. Hutang SENGAJA GA BISA
// DIHAPUS (keputusan owner, sama kayak piutang) — riwayat pinjaman/pembayaran harus tetap ada.
// Arah transaksi ber-`debtId`: `debtDir:"borrow"` (transfer, dana pinjaman MASUK ke akun,
// outstanding NAIK) vs pembayaran (expense biasa ber-debtId, outstanding TURUN — perilaku lama,
// `debtDir` kosong/undefined = pembayaran, jadi data lama ga berubah arti). Helper `debtTxDelta(t)`
// = kontribusi transaksi ke outstanding (signed), SATU sumber dipakai db.js hook & bulkDelete.
// Jenis transaksi ber-debtId: "borrow" (dana masuk, outstanding naik), "purchase" (pembelian
// barang pakai KARTU KREDIT buat cicilan ber-`creditAccountId` — expense di akun CC yang motong
// limit; outstanding TIDAK disentuh karena udah di-set pas debt dibuat, sisa bulan juga ga),
// "payment" (default/kosong: outstanding turun, sisa bulan −1).
export const debtTxKind = (t) => (!t.debtId ? null : t.debtDir === "borrow" ? "borrow" : t.debtDir === "purchase" ? "purchase" : "payment");
export const isDebtBorrow = (t) => debtTxKind(t) === "borrow";
export const isDebtPayment = (t) => debtTxKind(t) === "payment";
export const debtTxDelta = (t) => {
  const k = debtTxKind(t);
  if (k === "borrow") return Number(t.amount) || 0;
  if (k === "payment") return -(Number(t.amount) || 0);
  return 0;
};
export const debtOutstanding = (d) => (d.isArchived === true ? 0 : Math.max(0, Number(d.totalOutstanding) || 0));
export const activeDebts = (state) => state.debts.filter((d) => d.isArchived !== true);
// Cicilan kartu kredit: debt ber-`creditAccountId` (akun tipe credit). Utangnya UDAH ada di saldo
// negatif akun CC (`totalCreditDebtIDR()`), jadi outstanding-nya cuma JADWAL cicilan — JANGAN
// dijumlah lagi ke totalDebtIDR (double count).
export const isCreditDebt = (d) => !!d.creditAccountId;

export const totalDebtIDR = (state) =>
  state.debts.filter((d) => !isCreditDebt(d)).reduce((s, d) => s + debtOutstanding(d), 0) + totalCreditDebtIDR(state);

// Goal yang diarsipkan (`isArchived`, pola sama `activeAccounts()`) — TAPI beda konsekuensi:
// `activeAccounts()` dipakai LANGSUNG di totalCashIDR() (akun diarsip = ditutup, saldo-nya
// berhenti keitung). Goal diarsipin BUKAN berarti uangnya ilang — cuma "udah beres dilihat
// sehari-hari", uang yang udah ke-topup TETAP real net worth. Makanya `totalGoalSavingsIDR()`
// di bawah SENGAJA TETAP iterate `state.goals` mentah (TANPA filter activeGoals) — helper ini
// cuma buat filter TAMPILAN (Home preview, snapshot breakdown, laporan .md); halaman `#/goals`
// sendiri TETAP nampilin semua (aktif + arsip, badge doang buat bedain, pola sama accounts.js).
export const activeGoals = (state) => state.goals.filter((g) => !g.isArchived);

// Saldo goal = total topup (toGoalId) − total pencairan (fromGoalId).
// Dihitung IDR pakai currency akun lawan-nya, biar konsisten sama totalCashIDR().
export function goalSavedIDR(state, goalId) {
  const rate = effectiveRate(state);
  let sum = 0;
  for (const t of state.transactions) {
    if (t.type !== "transfer") continue;
    if (t.toGoalId !== goalId && t.fromGoalId !== goalId) continue;
    const acct = acctById(state, t.accountId);
    const amt = Number(t.amount) || 0;
    const amtIDR = acct?.currency === "USD" ? amt * rate : amt;
    sum += t.toGoalId === goalId ? amtIDR : -amtIDR;
  }
  return sum;
}
export const totalGoalSavingsIDR = (state) => state.goals.reduce((s, g) => s + goalSavedIDR(state, g.id), 0);

// ============== Goal ↔ Asset linking ==============
// Short Term Goal SEKARANG bisa di-link ke ≥1 asset (`goals.linkedAssetIds`, array of assetId,
// di-set dari sheet edit goal) — nilai asset yang di-link IKUT ditampilin sebagai bagian
// progress goal (`goalProgressIDR()` di bawah), TAPI SENGAJA TIDAK ikut `totalGoalSavingsIDR()`
// (dipakai `netWorthIDR()`) — asset yang di-link TETAP asset biasa, udah kehitung penuh di
// `totalAssetsIDR()`, nambahin lagi ke goalSavings bakal DOUBLE-COUNT net worth. `goalSavedIDR()`
// (topup/withdraw cash, di atas) TETAP satu-satunya sumber `totalGoalSavingsIDR()` — pemisahan
// ini SENGAJA, lihat CLAUDE.md bullet `goals` buat penjelasan lengkap.
export function goalLinkedAssetsValueIDR(state, goalId, nowMonth) {
  const goal = state.goals.find((g) => g.id === goalId);
  const linkedIds = goal?.linkedAssetIds || [];
  if (linkedIds.length === 0) return 0;
  return state.assets
    .filter((a) => linkedIds.includes(a.id))
    .reduce((sum, a) => sum + assetValueIDR(state, a, nowMonth), 0);
}

// Progress TAMPILAN satu goal = topup standalone (goalSavedIDR) + nilai asset ter-link
// (goalLinkedAssetsValueIDR) — dipakai buat progress bar/persentase di UI (goals.js/home.js),
// BUKAN buat net worth (lihat bullet di atas). `nowMonth` diteruskan ke assetValueIDR (CAPEX
// butuh ini, tipe lain abaikan).
export function goalProgressIDR(state, goalId, nowMonth) {
  return goalSavedIDR(state, goalId) + goalLinkedAssetsValueIDR(state, goalId, nowMonth);
}

// Formula net worth dari breakdown MENTAH ({cash, assets, capex, goalSavings, debt}) + flag
// includeCapex — TIDAK butuh `state` (murni angka yang udah di-breakdown, bukan live state) biar
// bisa dipakai ulang buat recompute net worth HISTORIS (per snapshot lama, wealth.js chart Tren
// Net Worth & Proyeksi) dan buat report-md.js (section 1, breakdown `position`) — SATU formula,
// jangan diduplikasi manual di tempat-tempat itu (drift formula = angka with/without CAPEX ga
// konsisten antar fitur). `assets` di sini SELALU raw (termasuk CAPEX apa adanya).
// `receivables` (piutang, lihat blok Piutang di atas) pola SAMA persis kayak `capex`: udah termasuk
// di `assets` raw, di-SUBTRACT kalau toggle `includeReceivables` false. Default TRUE (include) —
// beda dari CAPEX (caller WAJIB kirim eksplisit `includeCapex`, ga ada default) — biar SEMUA caller
// lama yang belum tau soal piutang (snapshot lama tanpa `totalReceivables` → 0, dsb.) otomatis
// dapet perilaku "piutang = asset" tanpa perubahan kode.
// `fixedAssets` (CAPEX + JHT) yang di-subtract kalau `includeFixedAssets` false; parts lama yang
// cuma punya `capex` (snapshot pra-JHT, test lama) fallback ke `capex` — JHT belum ada waktu itu,
// jadi angkanya emang identik.
export function netWorthFromParts({ cash, assets, capex, fixedAssets, receivables, goalSavings, debt }, includeFixedAssets, includeReceivables = true) {
  let nw = (cash || 0) + (assets || 0) + (goalSavings || 0) - (debt || 0);
  if (!includeFixedAssets) nw -= (fixedAssets ?? capex ?? 0);
  if (!includeReceivables) nw -= (receivables || 0);
  return nw;
}

// Net worth SATU dokumen snapshot, toggle-aware — SATU tempat dipakai ulang di mana pun perlu
// "net worth bulan X ini, ngikut definisi toggle YANG BERLAKU SEKARANG" (chart Tren Net Worth,
// garis Aktual & Nabung doang di Proyeksi (wealth.js), section 1 & 10 report-md.js) — jangan
// diduplikasi manual, drift antar tempat itu justru masalah yang lagi dibenerin di sini.
// Snapshot lama yang cuma punya `netWorth` (manual backfill / sebelum fitur CAPEX ada, ga punya
// `totalCash`/`totalAssets` top-level) fallback ke `netWorth` apa adanya buat includeCapex
// manapun — ga ada breakdown buat direkonstruksi, jangan ngarang.
// `includeReceivables` (piutang) default true — snapshot dari sebelum fitur piutang ga punya
// `totalReceivables` (undefined → 0), jadi flag-nya ga ngefek apa-apa buat data lama.
export function snapshotNetWorth(s, includeFixedAssets, includeReceivables = true) {
  const hasTotals = typeof s.totalCash === "number" && typeof s.totalAssets === "number";
  if (!hasTotals) return Number(s.netWorth) || 0;
  return netWorthFromParts(
    { cash: s.totalCash, assets: s.totalAssets, capex: s.totalCapex, fixedAssets: s.totalFixedAssets, receivables: s.totalReceivables, goalSavings: s.totalGoalSavings, debt: s.totalDebt },
    includeFixedAssets, includeReceivables
  );
}

// Dekomposisi Δ net worth antara 2 breakdown mentah (`prevParts`/`currParts`, SAMA shape kayak
// `netWorthFromParts()`: {cash, assets, capex, goalSavings, debt}) — dipakai report-md.js section
// 10 "Perubahan komposisi" (TASK-1, 2026-08 — riwayat lengkap bug-nya: lihat DECISIONS.md).
//
// BUG YANG DIBENERIN DI SINI: versi lama nge-jumlah Δassets RAW *dan* ΔCAPEX terpisah (double
// count — assets RAW UDAH TERMASUK CAPEX, lihat `netWorthFromParts()` di atas), PLUS nambahin
// Δdebt RAW ke sum tanpa negasi (padahal formula aslinya `-debt` — debt naik itu KONTRIBUSI
// NEGATIF ke net worth, bukan positif). Dua bug independen, sama-sama bikin Σ komponen ga match
// Δ net worth beneran.
//
// FIX: setiap field yang di-return SUDAH representasi KONTRIBUSI ke net worth (bukan raw delta
// apa adanya) — caller TINGGAL JUMLAH APA ADANYA (`cash + assets + (includeCapex ? capex : 0) +
// goalSavings + debt`), TANPA sign-flip/exclude tambahan lagi. Ini yang bikin bug kelas ini ga
// bisa kejadian lagi: `assets` di sini SELALU exclude CAPEX (pola sama `investAssets` di
// wealth.js `renderTotal()` — CAPEX baris terpisah, cuma ikut disum kalau `includeCapex` true),
// `debt` UDAH dinegasi. Dijamin ALGEBRAIC (bukan cuma "biasanya cocok"): `total` dihitung
// LANGSUNG dari `netWorthFromParts()` (sumber kebenaran yang sama dipakai section 1 report-md.js
// & chart Wealth), BUKAN dari nge-jumlah ulang field-field di bawah — jadi kalaupun caller lupa
// nge-exclude CAPEX pas nyusun UI, `total` tetap benar (di-test eksplisit di calc.test.mjs pakai
// angka asli dari laporan Agustus 2026 yang jadi bukti bug ini).
//
// TIDAK butuh `state` — murni angka breakdown yang udah dihitung caller (live totals ATAU field
// mentah snapshot Firestore, dua-duanya shape-nya sama).
// `receivables` (piutang) pola SAMA kayak `capex`: `assets` di sini exclude CAPEX DAN piutang
// (dua-duanya baris terpisah, cuma ikut disum caller kalau toggle masing-masing ON) — kalau
// nambah komponen "conditional" lagi ke depan, ikutin pola ini, jangan dijumlah ke `assets`.
// `fixedAssets` = Δ Fixed Assets (CAPEX + JHT; fallback `capex` buat parts lama). `capex` TETAP
// di-return sebagai alias nilai yang sama (kompat caller lama).
export function netWorthComposition(prevParts, currParts, includeFixedAssets, includeReceivables = true) {
  const num = (parts, key) => Number(parts[key]) || 0;
  const fa = (parts) => (parts.fixedAssets != null ? Number(parts.fixedAssets) || 0 : num(parts, "capex"));
  const cash = num(currParts, "cash") - num(prevParts, "cash");
  const fixedAssets = fa(currParts) - fa(prevParts);
  const receivables = num(currParts, "receivables") - num(prevParts, "receivables");
  const assets = (num(currParts, "assets") - fa(currParts) - num(currParts, "receivables"))
    - (num(prevParts, "assets") - fa(prevParts) - num(prevParts, "receivables"));
  const goalSavings = num(currParts, "goalSavings") - num(prevParts, "goalSavings");
  const debt = -(num(currParts, "debt") - num(prevParts, "debt"));
  const total = netWorthFromParts(currParts, includeFixedAssets, includeReceivables) - netWorthFromParts(prevParts, includeFixedAssets, includeReceivables);
  return { cash, assets, fixedAssets, capex: fixedAssets, receivables, goalSavings, debt, total, includeFixedAssets, includeCapex: includeFixedAssets, includeReceivables };
}

// Goal savings dihitung sebagai bagian net worth (uangnya ga hilang, cuma pindah "kantong").
// CAPEX (barang fisik susut, lihat blok di atas) di-exclude/include tergantung toggle
// `settings.includeCapexInNetWorth` — default FALSE (exclude) biar net worth existing user ga
// tiba-tiba berubah pas fitur ini nongol pertama kali; barang kayak laptop/kendaraan pribadi
// juga umumnya ga dianggap "investable net worth" di banyak filosofi personal finance.
// totalAssetsIDR() SENDIRI TETAP selalu termasuk CAPEX (dipakai tab Assets Wealth — itu emang
// "semua yang lo punya", bukan konsep net worth) — exclude-nya cuma di sini lewat SUBTRACT
// (bukan filter ulang assetValueIDR di tempat lain), `nowMonth` diteruskan biar CAPEX ke-hitung
// pakai bulan yang bener (lihat capexValueIDR).
// Piutang (`totalReceivablesIDR()`) ikut toggle `settings.includeReceivablesInNetWorth` — default
// TRUE (field kosong/undefined = include), cuma `=== false` yang exclude. Lihat blok Piutang.
export const includeReceivablesSetting = (state) => state.settings.includeReceivablesInNetWorth !== false;

export function netWorthIDR(state, nowMonth) {
  const includeFixedAssets = includeFixedAssetsSetting(state);
  const includeReceivables = includeReceivablesSetting(state);
  return netWorthFromParts({
    cash: totalCashIDR(state),
    assets: totalAssetsIDR(state, nowMonth),
    capex: totalCapexIDR(state, nowMonth),
    fixedAssets: totalFixedAssetsIDR(state, nowMonth),
    receivables: totalReceivablesIDR(state),
    goalSavings: totalGoalSavingsIDR(state),
    debt: totalDebtIDR(state),
  }, includeFixedAssets, includeReceivables);
}

// ============== Dashboard Proyeksi (TASK-1): Nabung vs Aktual vs Return ==============
// Primitif murni di bawah ini dipakai js/views/wealth.js buat nyusun chart proyeksi — orkestrasi
// (nentuin startValue/horizon/dari snapshot mana) sengaja TETAP di view layer (bukan di sini),
// karena itu soal "gimana nampilinnya", bukan kalkulasi finansial murni; pola yang sama kayak
// chart cashflow existing yang juga assemble data-nya di wealth.js.
// (Sempat ada `savingsOnlySeries()` di sini buat garis "Nabung doang" HISTORIS terpisah dari
// "Proyeksi (nabung)" forward-looking — dihapus lagi karena dua garis itu kelihatan
// kontradiktif/ganjil berdampingan di chart yang sama, cuma satu konsep "nabung doang" yang
// dipertahankan sekarang: forward projection dari `projectSeries` di bawah.)

// Proyeksi maju generik: compound bulanan (`annualRate` dikonversi ke rate bulanan biar compound
// 12x balik persis ke `annualRate` per tahun) + kontribusi tetap tiap bulan. `annualRate: 0` →
// otomatis linear (dipakai buat skenario "nabung doang" proyeksi ke depan, TANPA fungsi terpisah).
// TIDAK butuh `state` — murni matematika dari input eksplisit — tapi tetap di-wrap tipis di
// store.js (lihat di sana) biar view tetap satu sumber import buat semua derived data.
export function projectSeries({ startValue, startMonth, months, monthlyContribution, annualRate }) {
  const monthlyRate = Math.pow(1 + annualRate, 1 / 12) - 1;
  let month = startMonth;
  let value = startValue;
  const out = [{ month, value }];
  for (let i = 0; i < months; i++) {
    month = addMonths(month, 1);
    value = value * (1 + monthlyRate) + monthlyContribution;
    out.push({ month, value });
  }
  return out;
}

// Selisih bulan dari fromYM ke toYM ("YYYY-MM"), bisa negatif kalau toYM di masa lalu.
// Exported (TASK-1) — dipakai juga di luar milestoneProgress buat nentuin horizon proyeksi.
export function monthsBetween(fromYM, toYM) {
  const [fy, fm] = fromYM.split("-").map(Number);
  const [ty, tm] = toYM.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

// Rata-rata surplus N bulan TERAKHIR YANG ADA DATANYA (bukan N bulan kalender terakhir mentah)
// — bulan kosong (belum pakai app / belum ada transaksi) di-skip, ga ikut narik rata-rata ke 0.
// Mundur dari nowMonth (EXCLUSIVE — bulan berjalan masih parsial, ga representatif buat pace).
// Exported (TASK-1) — dipakai juga sebagai `monthlyContribution` default di dashboard proyeksi
// (js/views/wealth.js), bukan cuma internal milestoneProgress.
export function recentAvgSurplus(state, nowMonth, count = 3, lookback = 24) {
  const surpluses = [];
  let m = nowMonth;
  for (let i = 0; i < lookback && surpluses.length < count; i++) {
    m = addMonths(m, -1);
    const s = monthSummary(state, m);
    if (s.income > 0 || s.expense > 0) surpluses.push(s.surplus);
  }
  if (surpluses.length === 0) return null;
  return surpluses.reduce((a, b) => a + b, 0) / surpluses.length;
}

// Progress 🏆 Main Milestone — target 0/kosong → hidden:true (bukan div-by-zero). `nowMonth`
// ("YYYY-MM") WAJIB dikirim eksplisit oleh caller (store.js → currentMonth() dari utils.js) —
// calc.js sendiri ga boleh baca wall-clock langsung, biar tetap deterministik buat di-test.
//
// Field pace (monthsLeft/neededPerMonth/avgSurplus3m/onTrack) CUMA muncul kalau
// settings.targetDate keisi DAN belum achieved — kalau kosong atau udah tercapai, field-field
// itu sengaja ga ada sama sekali (bukan null/0) biar UI gampang cek `"neededPerMonth" in mp`
// buat mutusin nampilin baris pace atau ngga. target date yang udah lewat (monthsBetween <= 0)
// dapet flag `targetDatePassed` doang, TANPA neededPerMonth — hindari bagi 0/negatif.
export function milestoneProgress(state, nowMonth) {
  const target = Number(state.settings.targetNetWorth) || 0;
  if (target <= 0) return { target: 0, nw: 0, pct: 0, achieved: false, hidden: true };
  const nw = netWorthIDR(state, nowMonth);
  const pct = Math.max(0, Math.min(100, (nw / target) * 100));
  const achieved = nw >= target;
  const result = { target, nw, pct, achieved, hidden: false };

  const targetDate = state.settings.targetDate;
  if (targetDate && !achieved) {
    const diff = monthsBetween(nowMonth, targetDate);
    if (diff <= 0) {
      result.targetDatePassed = true;
      result.monthsLeft = 0;
    } else {
      result.monthsLeft = diff;
      result.neededPerMonth = (target - nw) / diff;
      const avgSurplus3m = recentAvgSurplus(state, nowMonth, 3);
      if (avgSurplus3m !== null) {
        result.avgSurplus3m = avgSurplus3m;
        result.onTrack = avgSurplus3m >= result.neededPerMonth;
      }
    }
  }

  return result;
}

// Fallback `time` transaksi yang belum punya field ini (data lama, atau jalur tulis yang ga
// punya time picker sendiri) — dianggap paling awal hari itu, BUKAN "sekarang". SAMA persis
// kayak `DEFAULT_TX_TIME` di utils.js — didup di sini biar calc.js TETAP TIDAK import dari
// utils.js (pure, ga butuh DOM/state di luar `state`/param eksplisit, ditest tanpa browser).
const DEFAULT_TX_TIME = "00:01";

// Comparator buat sort transaksi TERBARU DULU (desc): tanggal duluan, time jadi tie-breaker
// dalam tanggal yang sama (TASK-5). Transaksi tanpa `time` fallback ke `DEFAULT_TX_TIME` (00:01)
// — biar entry lama/tanpa time picker ga nyerobot ke atas entry baru hari yang sama.
export function compareTxDateTime(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const ta = a.time || DEFAULT_TX_TIME, tb = b.time || DEFAULT_TX_TIME;
  if (ta !== tb) return ta < tb ? 1 : -1;
  return 0;
}

// Ringkasan cashflow satu bulan (transfer tidak dihitung)
export function monthSummary(state, month) {
  let income = 0, expense = 0;
  for (const t of state.transactions) {
    if (t.month !== month) continue;
    const amt = Number(t.amount) || 0;
    if (t.type === "income") income += amt;
    else if (t.type === "expense") expense += amt;
  }
  return { income, expense, surplus: income - expense };
}

// Actual expense per kategori pada satu bulan
export function spentByCategory(state, month) {
  const map = {};
  for (const t of state.transactions) {
    if (t.month !== month || t.type !== "expense") continue;
    map[t.categoryId] = (map[t.categoryId] || 0) + (Number(t.amount) || 0);
  }
  return map;
}

export const budgetsOfMonth = (state, month) => state.budgets.filter((b) => b.month === month);

// Ringkasan cashflow untuk rentang tanggal bebas (dipakai filter periode di Home)
export function rangeSummary(state, fromDate, toDate) {
  let income = 0, expense = 0;
  for (const t of state.transactions) {
    if (t.date < fromDate || t.date > toDate) continue;
    const amt = Number(t.amount) || 0;
    if (t.type === "income") income += amt;
    else if (t.type === "expense") expense += amt;
  }
  return { income, expense, surplus: income - expense };
}

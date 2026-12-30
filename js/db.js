// Repository layer — semua tulis/baca Firestore lewat sini.
import {
  db, collection, doc, setDoc, addDoc, updateDoc, deleteDoc,
  getDoc, getDocs, serverTimestamp, writeBatch,
} from "./firebase.js";
import {
  state, netWorthIDR, totalCashIDR, totalAssetsIDR, totalCapexIDR, totalFixedAssetsIDR, totalReceivablesIDR, totalDebtIDR, totalGoalSavingsIDR,
  accountBalances, assetValueIDR, assetCostIDR, capexLocalValue, effectiveRate, goalSavedIDR,
  goalLinkedAssetsValueIDR, activeAccounts, activeGoals, activeDebts, isDebtPayment, debtTxDelta,
} from "./store.js";
import { currentMonth } from "./utils.js";

const col = (name) => collection(db, "users", state.uid, name);
const docRef = (name, id) => doc(db, "users", state.uid, name, id);

const stamp = (data, isNew) => ({
  ...data,
  updatedAt: serverTimestamp(),
  ...(isNew ? { createdAt: serverTimestamp() } : {}),
});

// Generic CRUD
// `opts.skipDebtEffect` — bypass EKSPLISIT hook debt (pola yang diwajibkan CLAUDE.md buat jalur
// tulis yang efeknya udah final di dokumen lain). Dipakai `openNewDebtSheet()` (wealth.js): debt
// dibuat dengan `totalOutstanding` = nominal pinjaman LANGSUNG, lalu transaksi borrow-nya ditulis
// tanpa hook — kalau hook jalan, outstanding ketambah dua kali (dan hook bisa gagal nemu debt di
// state kalau snapshot listener belum sempat emit). Reversal pas hapus (remove()) TETAP jalan.
export async function add(name, data, opts = {}) {
  const ref = await addDoc(col(name), stamp(data, true));
  if (name === "transactions" && data.debtId && !opts.skipDebtEffect) {
    // Pembayaran: outstanding turun + sisa bulan −1. Borrow (dana pinjaman masuk): outstanding
    // NAIK, sisa bulan ga disentuh (lihat calc.js debtTxDelta / isDebtBorrow).
    await applyDebtEffect(data.debtId, debtTxDelta(data), isDebtPayment(data), -1);
  }
  return ref;
}
export const put = (name, id, data) => setDoc(docRef(name, id), stamp(data, true), { merge: true });
export async function patch(name, id, data) {
  const before = name === "transactions" ? state.transactions.find((t) => t.id === id) : null;
  await updateDoc(docRef(name, id), stamp(data, false));
  if (name === "transactions" && (before?.debtId || data.debtId)) {
    await handleDebtPatch(before, data);
  }
}
export async function remove(name, id) {
  const before = name === "transactions" ? state.transactions.find((t) => t.id === id) : null;
  await deleteDoc(docRef(name, id));
  if (name === "transactions" && before?.debtId) {
    await applyDebtEffect(before.debtId, -debtTxDelta(before), isDebtPayment(before), 1);
  }
  if (name === "transactions" && before?.assetId) {
    await applyAssetQtyEffect(before);
  }
  // Foto lampiran (collection `attachments`, lihat blok Lampiran di bawah) ikut kehapus bareng
  // transaksinya — pola sama biaya tambahan di bawah, biar ga nyisain blob yatim.
  if (name === "transactions" && before?.attachmentId) {
    await deleteDoc(docRef("attachments", before.attachmentId)).catch((e) => console.warn("attachment:", e));
  }
  // Biaya tambahan (transaksi expense ber-`feeOfTxId`) ikut kehapus bareng induknya — biar ga
  // nyisain biaya yatim yang transaksi aslinya udah ga ada. DIPUSATKAN di sini (pola sama
  // applyDebtEffect/applyAssetQtyEffect) biar jalur hapus manapun otomatis konsisten.
  // Rekursi aman: transaksi biaya sendiri ga punya anak (nesting diblok di tx-sheet.js).
  // bulkDelete() SENGAJA ga butuh handling khusus — biaya selalu se-tanggal sama induknya, jadi
  // pasti masuk scope periode yang sama & ikut kehapus.
  if (name === "transactions" && !before?.feeOfTxId) {
    for (const fee of state.transactions.filter((t) => t.feeOfTxId === id)) {
      await remove("transactions", fee.id);
    }
  }
}

// ================= Efek cicilan ke debt (TASK-4) =================
// Transaksi expense bisa opsional bawa `debtId` (tx-sheet.js / recurring). Efeknya ke
// debts.totalOutstanding/remainingMonths DIPUSATKAN di sini, dipanggil otomatis dari
// add/patch/remove di atas — sheet manapun yang bikin/edit/hapus transaksi ga perlu tau
// soal ini sama sekali, cukup isi field `debtId` kayak field lain.
async function applyDebtEffect(debtId, outstandingDelta, touchMonths, monthsDelta = 0) {
  const debt = state.debts.find((d) => d.id === debtId);
  if (!debt) return; // debt-nya udah kehapus duluan — ga ada yang bisa disesuaikan
  const data = { totalOutstanding: Math.max(0, (Number(debt.totalOutstanding) || 0) + outstandingDelta) };
  if (touchMonths && debt.remainingMonths != null) {
    data.remainingMonths = Math.max(0, (Number(debt.remainingMonths) || 0) + monthsDelta);
  }
  await patch("debts", debtId, data);
}

// Bandingin transaksi lama vs data baru pas PATCH — nentuin apply/reverse/adjust yang mana.
// debtId sama (termasuk sama-sama kosong) → cuma sesuaikan selisih nominal, remainingMonths
// ga ikut kesentuh (itu hitungan JUMLAH pembayaran, bukan nominal). debtId beda/baru/dilepas
// → reverse penuh ke debt lama (kalau ada) + apply penuh ke debt baru (kalau ada).
// Arah (`debtDir`) ikut dibandingin lewat debtTxDelta() — kalau `data` ga bawa debtDir (patch
// parsial dari openTxSheet, yang emang cuma nulis pembayaran), pakai arah transaksi lama.
async function handleDebtPatch(before, data) {
  const oldDebtId = before?.debtId || null;
  const newDebtId = data.debtId || null;
  const oldTx = before || {};
  const newTx = { ...oldTx, ...data };
  const oldDelta = debtTxDelta(oldTx);
  const newDelta = debtTxDelta(newTx);

  if (oldDebtId === newDebtId) {
    if (newDebtId && oldDelta !== newDelta) {
      await applyDebtEffect(newDebtId, newDelta - oldDelta, false);
    }
    return;
  }
  if (oldDebtId) await applyDebtEffect(oldDebtId, -oldDelta, isDebtPayment(oldTx), 1);
  if (newDebtId) await applyDebtEffect(newDebtId, newDelta, isDebtPayment(newTx), -1);
}

// ================= Efek qty asset dari beli/jual =================
// DIPUSATKAN di sini (pola sama applyDebtEffect) — nge-hook ke remove() generik, biar semua
// jalur hapus transaksi ber-assetId otomatis konsisten. Sebelumnya reversal ini cuma hidup di
// handler tombol Hapus sheet detail (wealth.js) — dipindah ke sini supaya bulkDelete() (yang
// SENGAJA bypass remove() generik, raw batch write) juga bisa manggil logic yang sama secara
// eksplisit tanpa duplikasi. avgBuyPrice SENGAJA GA di-reverse (butuh replay history buat
// rekonstruksi avg sebelumnya) — cuma quantity yang exact-reversible.
//
// `dir === "redeem"` (TASK-4, bond/SBN — `openBondRedeemSheet()` wealth.js) BEDA POLA dari
// buy/sell: bond ga pakai qty-tracking sama sekali (`quantity` dipaksa 1, GA PERNAH berubah),
// efek "cairkan pokok" itu flag `redeemed`, BUKAN quantity — hapus transaksi redeem = un-redeem
// (bond aktif lagi, belum dicairkan), bukan nambah qty balik.
//
// Asset `qtyless === true` (lump-sum, "Jumlah N/A" — `openQtylessTradeSheet()` wealth.js) JUGA
// BEDA POLA: `quantity` SELALU 1, GA PERNAH disentuh sama sekali (bukan cuma "ga di-reverse" kayak
// avgBuyPrice tipe lain — beneran ga pernah berubah). Reversal-nya nyentuh NILAI: beli nambah
// `manualPrice` (nilai) DAN `avgBuyPrice` (modal) pas dicatat, jadi reverse-nya ngurangin dua-
// duanya balik sejumlah `amount` transaksi. Jual/tarik cuma ngurangin `manualPrice` pas dicatat
// (modal TETAP, pola sama sell tipe lain) → reverse-nya nambahin `manualPrice` balik doang.
// `amount` (bukan `assetQty`/`assetPrice`, yang SENGAJA ga diisi buat qtyless) yang jadi basis
// hitungnya — makanya function ini butuh transaksinya, bukan cuma qty mentah.
async function applyAssetQtyEffect(t) {
  const asset = state.assets.find((a) => a.id === t.assetId);
  if (!asset) return; // asset-nya udah kehapus duluan — ga ada yang bisa disesuaikan
  if (t.assetDir === "redeem") {
    // Bond (pokok), CAPEX (dijual), JHT (dicairkan penuh) — semua pakai flag yang sama.
    await patch("assets", t.assetId, { redeemed: false });
    return;
  }
  // JHT dicairkan SEBAGIAN (assetDir:"sell", tanpa qty) → balikin saldo-nya.
  if (asset.type === "jht" && t.assetDir === "sell") {
    await patch("assets", t.assetId, { manualPrice: (Number(asset.manualPrice) || 0) + (Number(t.amount) || 0) });
    return;
  }
  if (asset.qtyless === true) {
    const amt = Number(t.amount) || 0;
    const curValue = Number(asset.manualPrice) || 0;
    const curCost = Number(asset.avgBuyPrice) || 0;
    if (t.assetDir === "buy") {
      await patch("assets", t.assetId, {
        manualPrice: Math.max(0, curValue - amt),
        avgBuyPrice: Math.max(0, curCost - amt),
      });
    } else if (t.assetDir === "sell") {
      await patch("assets", t.assetId, { manualPrice: curValue + amt });
    }
    return;
  }
  const qty = Number(t.assetQty) || 0;
  const delta = t.assetDir === "buy" ? -qty : qty;
  const newQty = Math.max(0, (Number(asset.quantity) || 0) + delta);
  await patch("assets", t.assetId, { quantity: newQty });
}

// ================= Urutan manual (drag) =================
// Simpan urutan baru sekaligus (satu batch): `sortOrder` = index di array. Dipakai makeSortable()
// (utils.js) lewat callback onReorder di accounts.js & goals.js. Dokumen yang ga ada di `ids`
// (mis. yang lagi difilter) ga disentuh — tetap di bawah lewat compareSortOrder() calc.js.
export async function saveOrder(name, ids) {
  const batch = writeBatch(db);
  ids.forEach((id, i) => batch.update(docRef(name, id), { sortOrder: i, updatedAt: serverTimestamp() }));
  await batch.commit();
}

// ================= Lampiran foto (attachments) =================
// `users/{uid}/attachments/{id}` = {txId, mime, data (data URL JPEG hasil compressImage() utils.js),
// createdAt}. Transaksi nyimpen `attachmentId` (opsional/additive). SENGAJA collection TERPISAH
// (bukan field di dokumen transaksi): state.transactions di-listen SEMUA lewat onSnapshot — kalau
// blob-nya nempel di situ, tiap foto ikut ke-load ke memori di semua sesi & bikin snapshot listener
// berat; di collection terpisah cuma di-`getDoc` pas detailnya dibuka (tetap kena offline cache
// Firestore kalau pernah dibuka). Firebase Storage SENGAJA ga dipakai — lihat DECISIONS.md.
// Ikut backup (`COLLECTIONS`) biar restore ga ngilangin fotonya.
export async function addAttachment(txId, dataUrl) {
  const ref = await addDoc(col("attachments"), { txId, mime: "image/jpeg", data: dataUrl, createdAt: serverTimestamp() });
  await updateDoc(docRef("transactions", txId), { attachmentId: ref.id, updatedAt: serverTimestamp() });
  return ref.id;
}

export async function getAttachment(id) {
  const snap = await getDoc(docRef("attachments", id));
  return snap.exists() ? snap.data() : null;
}

export async function removeAttachment(txId, attachmentId) {
  await deleteDoc(docRef("attachments", attachmentId));
  await updateDoc(docRef("transactions", txId), { attachmentId: null, updatedAt: serverTimestamp() });
}

// ================= Hapus asset TANPA hapus transaksinya =================
// Asset yang udah kosong (dijual habis / piutang lunas / bond redeemed) boleh dihapus walau punya
// jejak transaksi ber-`assetId` — transaksinya SENGAJA TIDAK ikut dihapus (riwayat cashflow di
// History & saldo akun harus tetap utuh; kalau ikut kehapus, saldo akun berubah diam-diam).
// Sebagai gantinya tiap transaksi ditandai `assetDeleted:true` + `assetSnapshot` ({symbol, name,
// type, currency, qtyless} — data minimal buat txRow()/detail sheet read-only tetap bisa render
// tanpa dokumen asset-nya) — `assetId` TETAP dipertahankan apa adanya (bukti keterkaitan). Ini
// jalur tulis massal (writeBatch langsung, pola sama importAll()/bulkDelete()), TIDAK lewat patch()
// generik — ga ada efek samping debt/asset yang perlu di-trigger buat patch flag doang.
// `integrity.js` ga nge-flag "asset ga ketemu" buat transaksi ber-`assetDeleted` (itu disengaja,
// beda dari orphan karena hapus manual di Firestore console). Guard di UI (wealth.js): nilai
// asset harus udah 0 — jangan panggil ini buat asset yang masih ada nilainya.
export async function deleteAssetKeepHistory(assetId) {
  const asset = state.assets.find((a) => a.id === assetId);
  if (!asset) return;
  const snapshot = {
    symbol: asset.symbol || null, name: asset.name || null, type: asset.type || null,
    label: asset.label || null,
    currency: asset.currency || "IDR", qtyless: asset.qtyless === true,
    debtorName: asset.type === "receivable" ? (asset.debtorName || null) : null,
  };
  const txs = state.transactions.filter((t) => t.assetId === assetId);
  let batch = writeBatch(db), count = 0;
  for (const t of txs) {
    batch.update(docRef("transactions", t.id), { assetDeleted: true, assetSnapshot: snapshot, updatedAt: serverTimestamp() });
    if (++count === 450) { await batch.commit(); batch = writeBatch(db); count = 0; }
  }
  if (count) await batch.commit();
  await deleteDoc(docRef("assets", assetId));
}

// ================= Seeding (first run) =================
const PRESET_CATEGORIES = [
  { id: "cat_makan",     name: "Makanan & Minuman", icon: "🍜", type: "expense" },
  { id: "cat_transport", name: "Transport",          icon: "🚌", type: "expense" },
  { id: "cat_kost",      name: "Kost / Tempat Tinggal", icon: "🏠", type: "expense" },
  { id: "cat_tagihan",   name: "Tagihan & Utilitas", icon: "💡", type: "expense" },
  { id: "cat_belanja",   name: "Belanja & Kebutuhan", icon: "🛒", type: "expense" },
  { id: "cat_kesehatan", name: "Kesehatan",          icon: "🏥", type: "expense" },
  { id: "cat_hiburan",   name: "Hiburan",            icon: "🎮", type: "expense" },
  { id: "cat_keluarga",  name: "Keluarga",           icon: "👨‍👩‍👦", type: "expense" },
  { id: "cat_pendidikan",name: "Pendidikan",         icon: "📚", type: "expense" },
  { id: "cat_cicilan",   name: "Cicilan / Debt",     icon: "💳", type: "expense" },
  { id: "cat_lainnya",   name: "Lainnya",            icon: "📦", type: "expense" },
  { id: "cat_gaji",      name: "Gaji",               icon: "💼", type: "income" },
  { id: "cat_bonus",     name: "Bonus / THR",        icon: "🎁", type: "income" },
  { id: "cat_bunga",     name: "Bunga & Dividen",    icon: "📈", type: "income" },
  { id: "cat_in_lain",   name: "Lainnya",            icon: "📦", type: "income" },
];

export async function seedIfNeeded() {
  const setRef = docRef("settings", "main");
  const snap = await getDoc(setRef);
  if (snap.exists() && snap.data().seeded) return false;

  const batch = writeBatch(db);
  PRESET_CATEGORIES.forEach((c) => {
    batch.set(docRef("categories", c.id), {
      name: c.name, icon: c.icon, type: c.type, isPreset: true,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
  });
  batch.set(setRef, {
    seeded: true,
    targetNetWorth: 100_000_000,
    targetDate: "2028-12",
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  }, { merge: true });
  await batch.commit();
  return true;
}

// ================= Kategori preset tambahan (migrasi idempotent) =================
// Dipanggil tiap sesi (bukan cuma first-run kayak seedIfNeeded) — put() pakai id
// deterministik + merge, jadi aman dipanggil berkali-kali, ga bakal duplikat.
const EXTRA_PRESET_CATEGORIES = [
  { id: "cat_adjust_out", name: "Penyesuaian Saldo", icon: "⚖️", type: "expense", isPreset: true },
  { id: "cat_adjust_in",  name: "Penyesuaian Saldo", icon: "⚖️", type: "income",  isPreset: true },
  // Default kategori buat "biaya tambahan" (admin transfer, parkir, dll) — lihat bullet
  // `transactions` (feeOfTxId) di CLAUDE.md. Tetap kategori expense BIASA, user boleh milih
  // kategori lain pas nyatet.
  { id: "cat_fee",        name: "Biaya & Admin",     icon: "🧾", type: "expense", isPreset: true },
];

export async function ensurePresetCategories() {
  await Promise.all(EXTRA_PRESET_CATEGORIES.map(({ id, ...data }) => put("categories", id, data)));
}

// ================= Snapshot bulanan =================
// Dipanggil saat app load (setelah data ready): upsert snapshot bulan berjalan. `breakdown`
// nyimpen posisi PER ITEM (bukan cuma total) — dipakai report-md.js buat bikin laporan bulan
// lampau yang beneran historis, bukan "posisi terkini" kayak sebelumnya. Angka mentah (bukan
// string terformat) biar gampang dipakai ulang. Dokumennya tetap kecil (puluhan baris) karena
// data personal-finance-app satu user jumlahnya wajar, jauh di bawah limit 1 MiB Firestore.
// Snapshot manual backfill (Setting → "Snapshot Historis") TETAP minimal (ga ada breakdown sama
// sekali) — itu bukan error, cuma sinyal "data lama, ga ada posisi per-item buat direkonstruksi".
export async function upsertSnapshot() {
  if (!state.ready || !state.uid) return;
  const m = currentMonth();
  const bal = accountBalances();
  const rate = effectiveRate();

  const breakdown = {
    accounts: activeAccounts().map((a) => {
      const balance = bal[a.id] || 0;
      return {
        name: a.name, currency: a.currency, type: a.type,
        balance: Math.round(balance * 100) / 100,
        balanceIDR: Math.round(a.currency === "USD" ? balance * rate : balance),
        // Field additive/opsional (cuma relevan buat type "credit") -- snapshot lama fallback
        // aman (undefined), schemaVersion TIDAK naik.
        creditLimit: a.type === "credit" ? (Number(a.creditLimit) || 0) : null,
        // JANGAN tambahin `accountNumber` di sini. Snapshot ini jadi sumber section 5 laporan .md
        // (report-md.js `buildPosition()` cabang snapshot), dan laporan itu dibikin buat di-paste
        // ke chat AI — nomor rekening/kartu ga boleh ikut keluar. Field-nya sengaja cuma hidup di
        // dokumen `accounts` + tampilan #/accounts.
      };
    }),
    // Bond yang udah redeemed di-exclude dari breakdown (pola sama wealth.js renderAssets() &
    // report-md.js live branch) — "hilang dari asset aktif", nilainya udah 0 di net worth
    // (bondValueIDR), snapshot ga perlu nyimpen baris Rp0 yang ga informatif.
    // Piutang arsip (ditutup) juga di-exclude — nilainya udah 0 (receivableLocalValue), pola sama.
    assets: state.assets.filter((a) => a.redeemed !== true && !(a.type === "receivable" && a.isArchived === true)).map((a) => ({
      symbol: a.symbol || a.name, type: a.type, currency: a.currency,
      // Label (pembeda asset ber-symbol sama) & kategori (alokasi) — additive/opsional, `null`
      // kalau kosong. SENGAJA field terpisah, `symbol` di atas ga boleh ditempelin label
      // (dipakai buat matching, mis. capexSymbolSet() di bawah). schemaVersion TIDAK naik.
      label: a.label || null, category: a.category || null,
      quantity: Number(a.quantity) || 0,
      avgBuyPrice: Number(a.avgBuyPrice) || 0,
      // CAPEX ga punya "harga manual" — price-nya diturunkan dari penyusutan (lihat calc.js
      // capexLocalValue). priceDate diisi bulan snapshot ini (`m`) — bukan tanggal refresh manual
      // kayak tipe lain, tapi tetap ada timestamp-nya (ATURAN WAJIB #7), bukan "?" kosong.
      price: a.type === "capex" ? Math.round(capexLocalValue(a) * 100) / 100 : Number(a.manualPrice) || 0,
      priceDate: a.type === "capex" ? m : (a.manualPriceUpdatedAt || null),
      purchaseDate: a.type === "capex" ? (a.purchaseDate || null) : null,
      depreciationPctMonth: a.type === "capex" ? (Number(a.depreciationPctMonth) || 0) : null,
      // Field bond (TASK-4) — additive/opsional, `null` kecuali tipe "bond", pola SAMA persis
      // kayak purchaseDate/depreciationPctMonth di atas buat CAPEX. schemaVersion TIDAK naik.
      principal: a.type === "bond" ? (Number(a.principal) || 0) : null,
      maturityDate: a.type === "bond" ? (a.maturityDate || null) : null,
      couponRatePA: a.type === "bond" ? (Number(a.couponRatePA) || 0) : null,
      redeemed: a.type === "bond" ? (a.redeemed === true) : null,
      // qtyless ("Jumlah N/A") — additive/opsional, `false` buat asset non-qtyless (bukan
      // `null` kayak field khusus bond/capex, karena ini boolean flag lintas-tipe, bukan
      // sekumpulan field yang cuma relevan buat SATU tipe tertentu).
      qtyless: a.qtyless === true,
      // Piutang (receivable) — additive/opsional, `null` kecuali tipe "receivable" (pola sama bond/
      // capex). `price` di atas udah = sisa piutang (manualPrice), `avgBuyPrice` = total dipinjamkan.
      debtorName: a.type === "receivable" ? (a.debtorName || null) : null,
      dueDate: a.type === "receivable" ? (a.dueDate || null) : null,
      valueIDR: Math.round(assetValueIDR(a)),
      costIDR: Math.round(assetCostIDR(a)),
    })),
    // activeDebts() — hutang arsip (ditutup) ga ikut breakdown, outstanding-nya udah 0 di total.
    debts: activeDebts().map((d) => ({
      name: d.name,
      // Cicilan kartu kredit (additive): outstanding-nya udah ada di saldo CC, bukan debt terpisah.
      viaCredit: !!d.creditAccountId,
      outstanding: Math.round(Number(d.totalOutstanding) || 0),
      monthlyInstalment: Math.round(Number(d.monthlyInstalment) || 0),
      remainingMonths: d.remainingMonths ?? null,
      dueDay: d.dueDay ?? null,
    })),
    // activeGoals() — goal yang diarsipkan ga ikut ke-listing breakdown snapshot (pola sama
    // accounts pakai activeAccounts() di atas), TAPI `totalGoalSavings` (di bawah, top-level)
    // TETAP dari totalGoalSavingsIDR() yang ga difilter — saldo goal arsip tetap real net worth,
    // cuma listing per-item-nya yang "declutter". Snapshot bulan sebelum goal diarsipkan ga
    // kena efek ini (upsertSnapshot cuma nulis bulan berjalan, historis ga direwrite).
    goals: activeGoals().map((g) => ({
      name: g.name,
      targetAmount: Math.round(Number(g.targetAmount) || 0),
      saved: Math.round(goalSavedIDR(g.id)),
      // Field additive/opsional — nilai asset ter-link DIPISAH dari `saved` (bukan
      // di-pre-combine) biar report-md.js bisa nunjukin breakdown-nya, konsisten sama pola
      // total* mentah di snapshot lain (CAPEX, kartu kredit). Snapshot lama fallback ke 0.
      linkedValue: Math.round(goalLinkedAssetsValueIDR(g.id)),
      targetDate: g.targetDate || null,
    })),
    rate,
  };

  await setDoc(docRef("snapshots", m), {
    month: m,
    totalCash: Math.round(totalCashIDR()),
    totalAssets: Math.round(totalAssetsIDR()),
    totalCapex: Math.round(totalCapexIDR()),
    // Fixed Assets (CAPEX + JHT) — basis toggle net worth sekarang; snapshot lama tanpa field ini
    // fallback ke `totalCapex` di snapshotNetWorth() (JHT belum ada waktu itu). Additive.
    totalFixedAssets: Math.round(totalFixedAssetsIDR()),
    // Piutang — field top-level baru (pola sama totalCapex), snapshot lama ga punya → fallback 0
    // di snapshotNetWorth(). schemaVersion TIDAK naik.
    totalReceivables: Math.round(totalReceivablesIDR()),
    totalGoalSavings: Math.round(totalGoalSavingsIDR()),
    totalDebt: Math.round(totalDebtIDR()),
    netWorth: Math.round(netWorthIDR()),
    breakdown,
    updatedAt: serverTimestamp(),
  }, { merge: true });
}

// ================= Backfill CAPEX ke Snapshot Lama =================
// Snapshot yang dibuat SEBELUM fitur CAPEX ada ga punya field `totalCapex` (undefined) — bikin
// chart Tren Net Worth/Proyeksi & report-md.js section 1/10 nampilin garis/angka "+ CAPEX" dan
// "tanpa CAPEX" IDENTIK buat bulan-bulan lama, padahal asset yang SEKARANG bertipe capex bisa aja
// udah ada waktu itu (cuma belum diklasifikasikan sebagai capex, jadi ke-hitung sebagai "assets"
// biasa). Dua fungsi ini nge-backfill `totalCapex` ke snapshot lama secara BEST-EFFORT: cocokin
// `breakdown.assets[i].symbol` snapshot itu vs symbol/name asset yang SEKARANG bertipe capex,
// jumlahin `valueIDR`-nya (angka yang BENERAN kesimpen di snapshot itu waktu itu, BUKAN dikarang)
// jadi `totalCapex` bulan tersebut. SENGAJA TIDAK mengubah `breakdown.assets[i].type` (biarin
// historisnya apa adanya, cuma tambah field top-level `totalCapex` yang dipakai buat split
// with/without CAPEX) — jadi section 6 "Investasi" report utk bulan lama TETAP ngelompokkin
// item itu ke tipe LAMA-nya (bukan pindah ke grup CAPEX), quirk kecil yang diterima demi ga
// nulis ulang breakdown historis. Snapshot TANPA breakdown (manual backfill
// `{month, netWorth, manual:true}`) DI-SKIP — ga ada data buat direkonstruksi, JANGAN ngarang.
// `previewCapexBackfill()` dipakai Setting buat preview sebelum eksekusi (pola sama
// `previewBulkDelete()`/`bulkDelete()`) — preview & eksekusi jalan LOGIC MATCHING yang sama biar
// ga drift.
function capexSymbolSet() {
  return new Set(
    state.assets.filter((a) => a.type === "capex").map((a) => (a.symbol || a.name || "").toUpperCase()).filter(Boolean)
  );
}

export function previewCapexBackfill() {
  const symbols = capexSymbolSet();
  if (symbols.size === 0) return [];
  return state.snapshots
    .filter((s) => typeof s.totalCapex !== "number" && Array.isArray(s.breakdown?.assets))
    .map((s) => {
      const matched = s.breakdown.assets.filter((a) => symbols.has((a.symbol || "").toUpperCase()));
      const totalCapex = matched.reduce((sum, a) => sum + (Number(a.valueIDR) || 0), 0);
      return { month: s.month || s.id, matchedSymbols: matched.map((a) => a.symbol), totalCapex };
    })
    .filter((r) => r.matchedSymbols.length > 0)
    .sort((a, b) => a.month.localeCompare(b.month));
}

export async function backfillCapexToSnapshots() {
  const rows = previewCapexBackfill();
  for (const r of rows) {
    await patch("snapshots", r.month, { totalCapex: r.totalCapex });
  }
  return rows.length;
}

// ================= Backup / Restore =================
const COLLECTIONS = ["accounts", "categories", "transactions", "budgets", "assets", "debts", "goals", "recurring", "snapshots", "attachments"];

export async function exportAll() {
  const out = { app: "fintrack", schemaVersion: 2, exportedAt: new Date().toISOString(), data: {} };
  for (const name of COLLECTIONS) {
    const snap = await getDocs(col(name));
    out.data[name] = snap.docs.map((d) => {
      const raw = d.data();
      // Timestamp → ISO string biar JSON-safe
      for (const k of ["createdAt", "updatedAt"]) {
        if (raw[k]?.toDate) raw[k] = raw[k].toDate().toISOString();
      }
      return { id: d.id, ...raw };
    });
  }
  const setSnap = await getDoc(docRef("settings", "main"));
  if (setSnap.exists()) {
    const s = setSnap.data();
    for (const k of ["createdAt", "updatedAt"]) if (s[k]?.toDate) s[k] = s[k].toDate().toISOString();
    out.data.settings = [{ id: "main", ...s }];
  }
  return out;
}

export async function importAll(backup, mode /* "merge" | "replace" */) {
  if (backup?.app !== "fintrack" || !backup.data) throw new Error("File bukan backup FinTrack yang valid.");
  // Ga ada field schemaVersion di file (backup dari sebelum field ini ada) → anggap v1. v1 & v2
  // dua-duanya valid buat di-restore — field yang lebih baru (debtId/assetId/dll) di v1 memang
  // ga ada di row-nya, dan itu perilaku LAMA yang benar (bukan sesuatu yang perlu di-isi default).
  const schemaVersion = backup.schemaVersion || 1;
  if (schemaVersion > 2) {
    throw new Error("Backup dari versi app lebih baru. Update app dulu (Setting → Hard Refresh) baru import.");
  }

  if (mode === "replace") {
    for (const name of COLLECTIONS) {
      const snap = await getDocs(col(name));
      // batched delete (limit 500/batch)
      let batch = writeBatch(db), count = 0;
      for (const d of snap.docs) {
        batch.delete(d.ref);
        if (++count === 450) { await batch.commit(); batch = writeBatch(db); count = 0; }
      }
      if (count) await batch.commit();
    }
  }

  const all = { ...backup.data };
  const settingsRows = all.settings || [];
  delete all.settings;

  for (const [name, rows] of Object.entries(all)) {
    let batch = writeBatch(db), count = 0;
    for (const row of rows || []) {
      const { id, ...data } = row;
      data.updatedAt = serverTimestamp();
      batch.set(docRef(name, id), data, { merge: mode === "merge" });
      if (++count === 450) { await batch.commit(); batch = writeBatch(db); count = 0; }
    }
    if (count) await batch.commit();
  }
  for (const row of settingsRows) {
    const { id, ...data } = row;
    await setDoc(docRef("settings", id), { ...data, updatedAt: serverTimestamp() }, { merge: true });
  }
}

export const updateSettings = (data) => put("settings", "main", data);

// ================= Bulk Delete / Reset (TASK-9) =================
// Scope bareng buat preview DAN delete beneran — biar preview ga pernah kebohongan
// (drift dari logic delete yang sebenarnya jalan).
// `include` ({transactions, budgets, snapshots}, default semua true) — mode bulan/tahun bisa
// milih jenis data yang dihapus (mis. CUMA snapshot bulan yang ga konsisten, transaksinya tetap).
// Mode total SELALU semua (reset ga setengah-setengah).
const ALL_KINDS = { transactions: true, budgets: true, snapshots: true };
function bulkDeleteScope(mode, month, year, include = ALL_KINDS) {
  const pick = (kind, arr) => (include[kind] === false ? [] : arr);
  if (mode === "month") {
    return {
      transactions: pick("transactions", state.transactions.filter((t) => t.month === month)),
      budgets: pick("budgets", state.budgets.filter((b) => b.month === month)),
      snapshots: pick("snapshots", state.snapshots.filter((s) => (s.month || s.id) === month)),
    };
  }
  if (mode === "year") {
    const prefix = `${year}-`;
    return {
      transactions: pick("transactions", state.transactions.filter((t) => t.month?.startsWith(prefix))),
      budgets: pick("budgets", state.budgets.filter((b) => b.month?.startsWith(prefix))),
      snapshots: pick("snapshots", state.snapshots.filter((s) => (s.month || s.id)?.startsWith(prefix))),
    };
  }
  // "total" (C1/C2) — semua histori
  return {
    transactions: state.transactions.slice(),
    budgets: state.budgets.slice(),
    snapshots: state.snapshots.slice(),
  };
}

// Pure, ga nyentuh Firestore — dipakai UI buat preview sebelum eksekusi.
export function previewBulkDelete({ mode, month, year, include }) {
  const scope = bulkDeleteScope(mode, month, year, include);
  const totalExpense = scope.transactions.filter((t) => t.type === "expense").reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const totalIncome = scope.transactions.filter((t) => t.type === "income").reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const dates = scope.transactions.map((t) => t.date).sort();
  const assetTxs = scope.transactions.filter((t) => t.assetId);
  const affectedAssetNames = [...new Set(assetTxs.map((t) => {
    const a = state.assets.find((x) => x.id === t.assetId);
    return a ? (a.symbol || a.name) : "?";
  }))];
  return {
    transactions: scope.transactions.length,
    budgets: scope.budgets.length,
    snapshots: scope.snapshots.length,
    totalExpense, totalIncome,
    dateFrom: dates[0] || null,
    dateTo: dates[dates.length - 1] || null,
    assetTxCount: assetTxs.length,
    affectedAssetNames,
  };
}

// mode: "month" | "year" | "total". includeMaster (cuma relevan buat "total") = C2 Reset Total
// (hapus akun/kategori/asset/hutang/goal/recurring juga + reseed). keepApiKeys = pertahankan
// apiKeys pas C2. onProgress(done, total) opsional buat progress bar UI.
//
// SENGAJA nulis lewat writeBatch/deleteDoc LANGSUNG (bukan remove() generik) — pola sama kayak
// importAll() (lihat Known Quirks CLAUDE.md). Efek debtId TETAP dikembalikan (konsisten sama
// hapus 1 transaksi via remove()), TAPI diagregasi per debt dulu (bukan 1 patch per transaksi)
// — ratusan patch berturut ke dokumen debt yang sama itu lambat & rawan race kalau lewat hook.
export async function bulkDelete({ mode, month, year, include, includeMaster, keepApiKeys, onProgress }) {
  if (!navigator.onLine) throw new Error("Butuh koneksi internet buat bulk delete.");

  const scope = bulkDeleteScope(mode, month, year, include);
  const masterScope = includeMaster ? {
    accounts: state.accounts.slice(),
    categories: state.categories.slice(),
    assets: state.assets.slice(),
    debts: state.debts.slice(),
    goals: state.goals.slice(),
    recurring: state.recurring.slice(),
  } : null;

  const totalOps = scope.transactions.length + scope.budgets.length + scope.snapshots.length
    + (masterScope ? Object.values(masterScope).reduce((s, a) => s + a.length, 0) : 0);
  let done = 0;
  const report = () => onProgress?.(done, totalOps);
  report();

  const deleteChunked = async (name, docs) => {
    let batch = writeBatch(db), count = 0;
    for (const d of docs) {
      batch.delete(docRef(name, d.id));
      if (++count === 450) { await batch.commit(); done += count; report(); batch = writeBatch(db); count = 0; }
    }
    if (count) { await batch.commit(); done += count; report(); }
    return docs.length;
  };

  // Efek debt (skip total kalau includeMaster — debts-nya sendiri toh ikut kehapus)
  if (!includeMaster) {
    // amount = Σ reverse kontribusi (pembayaran → +amount balik ke outstanding, borrow → −amount),
    // count = jumlah PEMBAYARAN doang (borrow ga nyentuh remainingMonths).
    const debtAgg = {}; // debtId -> {amount, count}
    for (const t of scope.transactions) {
      if (!t.debtId) continue;
      if (!debtAgg[t.debtId]) debtAgg[t.debtId] = { amount: 0, count: 0 };
      debtAgg[t.debtId].amount += -debtTxDelta(t);
      if (isDebtPayment(t)) debtAgg[t.debtId].count += 1;
    }
    for (const [debtId, agg] of Object.entries(debtAgg)) {
      const debt = state.debts.find((d) => d.id === debtId);
      if (!debt) continue; // debt-nya udah kehapus duluan
      const data = { totalOutstanding: Math.max(0, (Number(debt.totalOutstanding) || 0) + agg.amount) };
      if (debt.remainingMonths != null) data.remainingMonths = Math.max(0, (Number(debt.remainingMonths) || 0) + agg.count);
      await patch("debts", debtId, data);
    }
  }

  // Efek asset dari transaksi beli/jual/redeem — pola sama debt: agregasi per asset dulu,
  // baru SATU patch() di akhir, bukan hook per transaksi. avgBuyPrice (tipe qty-based) SENGAJA
  // GA di-reverse (sama seperti hapus 1 transaksi via remove(), lihat applyAssetQtyEffect). Skip
  // total kalau includeMaster — assets-nya sendiri toh ikut kehapus.
  if (!includeMaster) {
    // assetId -> { netQty: Σbeli−Σjual (tipe qty-based), buyAmount: Σamount beli (tipe qtyless,
    // buat reverse modal), netValueAmount: Σbeli−Σjual amount (tipe qtyless, buat reverse nilai),
    // hasRedeem: ada transaksi assetDir:"redeem" di scope (bond) }
    const assetAgg = {};
    for (const t of scope.transactions) {
      if (!t.assetId) continue;
      if (!assetAgg[t.assetId]) assetAgg[t.assetId] = { netQty: 0, buyAmount: 0, netValueAmount: 0, hasRedeem: false };
      const agg = assetAgg[t.assetId];
      if (t.assetDir === "redeem") { agg.hasRedeem = true; continue; }
      const qty = Number(t.assetQty) || 0;
      const amt = Number(t.amount) || 0;
      agg.netQty += t.assetDir === "buy" ? qty : -qty;
      agg.netValueAmount += t.assetDir === "buy" ? amt : -amt;
      if (t.assetDir === "buy") agg.buyAmount += amt;
    }
    for (const [assetId, agg] of Object.entries(assetAgg)) {
      const asset = state.assets.find((a) => a.id === assetId);
      if (!asset) continue; // asset-nya udah kehapus duluan
      const data = {};
      // Bond ke-redeem di periode yang lagi dihapus -> un-redeem (transaksi bukti pencairannya
      // toh ikut lenyap). Pola sama applyAssetQtyEffect dir:"redeem", cuma diagregasi jadi flag
      // doang (redeem cuma bisa kejadian sekali per bond, ga ada "netRedeem" yang berarti).
      if (agg.hasRedeem) data.redeemed = false;
      if (asset.qtyless === true) {
        data.manualPrice = Math.max(0, (Number(asset.manualPrice) || 0) - agg.netValueAmount);
        data.avgBuyPrice = Math.max(0, (Number(asset.avgBuyPrice) || 0) - agg.buyAmount);
      } else if (asset.type === "jht") {
        // Pencairan sebagian (sell) di-reverse: saldo balik naik (netValueAmount = Σbuy − Σsell, negatif).
        data.manualPrice = Math.max(0, (Number(asset.manualPrice) || 0) - agg.netValueAmount);
      } else if (asset.type !== "capex" && asset.type !== "bond") {
        // Bond/capex: transaksi beli awal/jual tanpa qty, quantity selalu 1 — jangan disentuh.
        data.quantity = Math.max(0, (Number(asset.quantity) || 0) - agg.netQty);
      }
      await patch("assets", assetId, data);
    }
  }

  const deleted = {
    transactions: await deleteChunked("transactions", scope.transactions),
    budgets: await deleteChunked("budgets", scope.budgets),
    snapshots: await deleteChunked("snapshots", scope.snapshots),
    // Foto lampiran transaksi yang kehapus ikut dibersihin (id-nya dari `attachmentId` transaksi
    // di scope — collection attachments ga di-listen ke state).
    attachments: await deleteChunked("attachments", scope.transactions.filter((t) => t.attachmentId).map((t) => ({ id: t.attachmentId }))),
  };

  // Recurring yang lastPostedMonth-nya masuk periode yang baru dihapus → reset, biar sheet
  // Awal Bulan nawarin lagi (bukan nganggep udah pernah post buat bulan yang datanya lenyap).
  // Skip kalau includeMaster — koleksi recurring-nya sendiri toh ikut kehapus di bawah.
  if (!includeMaster) {
    const inScope = (m) => {
      if (!m) return false;
      if (mode === "month") return m === month;
      if (mode === "year") return m.startsWith(`${year}-`);
      return true; // total (C1)
    };
    for (const r of state.recurring) {
      if (r.lastPostedMonth && inScope(r.lastPostedMonth)) {
        await patch("recurring", r.id, { lastPostedMonth: null });
      }
    }
  }

  if (masterScope) {
    for (const [name, docs] of Object.entries(masterScope)) {
      await deleteChunked(name, docs);
    }
    const setSnap = await getDoc(docRef("settings", "main"));
    const oldApiKeys = keepApiKeys && setSnap.exists() ? setSnap.data().apiKeys : null;
    await deleteDoc(docRef("settings", "main"));
    await seedIfNeeded();
    await ensurePresetCategories();
    if (oldApiKeys) await updateSettings({ apiKeys: oldApiKeys });
  } else {
    // Bukan C2 → net worth berubah, refresh snapshot bulan berjalan biar ga basi.
    await upsertSnapshot();
  }

  return { deleted };
}

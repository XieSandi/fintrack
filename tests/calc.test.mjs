// Smoke test buat js/calc.js — fungsi kalkulasi murni (TIDAK butuh Firebase/browser).
// Jalankan manual: node tests/calc.test.mjs
// JANGAN masuk PRECACHE sw.js — file ini bukan dipakai runtime app, cuma dev tooling.
import * as calc from "../js/calc.js";

let passed = 0;
let failed = 0;

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    failed++;
    console.error(`✗ FAIL: ${msg}\n    expected: ${expected}\n    got:      ${actual}`);
  } else {
    passed++;
  }
}

// Buat kasus compound interest (projectSeries) — hasil floating point ga selalu match exact,
// beda dari assertEqual yang dipakai fungsi lain di file ini (butuh toleransi kecil, lihat
// TASK-1 di CLAUDE.md).
function assertClose(actual, expected, tolerance, msg) {
  if (Math.abs(actual - expected) > tolerance) {
    failed++;
    console.error(`✗ FAIL: ${msg}\n    expected: ~${expected}\n    got:      ${actual}`);
  } else {
    passed++;
  }
}

// Fixture dasar: 2 akun IDR + 1 akun USD, kurs manual 15000 biar hasil predictable
// (ga bergantung network/fallback 16000).
function makeState() {
  return {
    accounts: [
      { id: "acc_idr", currency: "IDR", initialBalance: 1_000_000, isArchived: false },
      { id: "acc_idr2", currency: "IDR", initialBalance: 500_000, isArchived: false },
      { id: "acc_usd", currency: "USD", initialBalance: 100, isArchived: false },
    ],
    categories: [],
    transactions: [],
    budgets: [],
    assets: [],
    debts: [],
    goals: [],
    recurring: [],
    snapshots: [],
    settings: { usdIdrManual: 15000 },
    usdIdr: null,
  };
}

// ================= 1. Expense/income/transfer biasa =================
{
  const s = makeState();
  s.transactions = [
    { type: "expense", amount: 50_000, accountId: "acc_idr", month: "2026-01", date: "2026-01-05" },
    { type: "income", amount: 200_000, accountId: "acc_idr", month: "2026-01", date: "2026-01-10" },
    { type: "transfer", amount: 100_000, accountId: "acc_idr", toAccountId: "acc_idr2", month: "2026-01", date: "2026-01-15" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.acc_idr, 1_000_000 - 50_000 + 200_000 - 100_000, "regular expense/income/transfer: acc_idr (sumber)");
  assertEqual(bal.acc_idr2, 500_000 + 100_000, "regular transfer: acc_idr2 (tujuan) dikredit");
}

// ============ 2. Topup goal (accountId = SUMBER, ga ada akun lain naik) ============
{
  const s = makeState();
  s.goals = [{ id: "g1", targetAmount: 1_000_000 }];
  s.transactions = [
    { type: "transfer", amount: 300_000, accountId: "acc_idr", toGoalId: "g1", month: "2026-01", date: "2026-01-05" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.acc_idr, 1_000_000 - 300_000, "topup goal: akun sumber didebit");
  assertEqual(bal.acc_idr2, 500_000, "topup goal: ga ada akun lain yang kekredit");
  assertEqual(calc.goalSavedIDR(s, "g1"), 300_000, "topup goal: goalSavedIDR naik");
}

// ======= 3. Pencairan (withdraw) goal (accountId = TUJUAN, naik) =======
{
  const s = makeState();
  s.goals = [{ id: "g1", targetAmount: 1_000_000 }];
  s.transactions = [
    { type: "transfer", amount: 300_000, accountId: "acc_idr", toGoalId: "g1", month: "2026-01", date: "2026-01-05" },
    { type: "transfer", amount: 100_000, accountId: "acc_idr2", fromGoalId: "g1", month: "2026-01", date: "2026-01-10" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.acc_idr, 1_000_000 - 300_000, "pencairan goal: akun topup asli ga kesentuh pencairan");
  assertEqual(bal.acc_idr2, 500_000 + 100_000, "pencairan goal: accountId di transaksi pencairan = akun TUJUAN, dikredit");
  assertEqual(calc.goalSavedIDR(s, "g1"), 300_000 - 100_000, "pencairan goal: goalSavedIDR turun");
}

// ==== 4. Beli asset (accountId = SUMBER, net worth TIDAK berubah) ====
{
  // qty asset di sini di-set manual di fixture "after" buat simulasi state SETELAH app nulis
  // quantity baru — calc.js sendiri ga tau soal "beli asset menaikkan assets.quantity", itu
  // logic terpisah di wealth.js (patch ke assets + add ke transactions, dua write beda).
  // Yang mau dibuktikan di sini murni efek transaksinya ke accountBalances()/netWorthIDR().
  const before = makeState();
  before.accounts.push({ id: "acc_big", currency: "IDR", initialBalance: 10_000_000, isArchived: false });
  before.assets = [{ id: "a1", type: "stock_id", quantity: 10, avgBuyPrice: 6000, manualPrice: 6000, currency: "IDR" }];
  const nwBefore = calc.netWorthIDR(before);

  const after = makeState();
  after.accounts.push({ id: "acc_big", currency: "IDR", initialBalance: 10_000_000, isArchived: false });
  after.assets = [{ id: "a1", type: "stock_id", quantity: 15, avgBuyPrice: 6000, manualPrice: 6000, currency: "IDR" }];
  after.transactions = [
    // Beli 5 lot @ 6.000/lembar = 5*100*6000 = 3.000.000
    { type: "transfer", amount: 5 * 100 * 6000, accountId: "acc_big", assetId: "a1", assetDir: "buy", assetQty: 5, assetPrice: 6000, month: "2026-01", date: "2026-01-05" },
  ];
  const bal = calc.accountBalances(after);
  assertEqual(bal.acc_big, 10_000_000 - 5 * 100 * 6000, "beli asset: akun sumber didebit (qty x100 buat stock_id)");
  assertEqual(bal.acc_idr, 1_000_000, "beli asset: ga ada akun lain yang kekredit");
  assertEqual(calc.netWorthIDR(after), nwBefore, "beli asset: net worth TIDAK berubah (cash turun, asset value naik senilai sama)");
}

// ============ 5. Jual asset (accountId = TUJUAN, naik) ============
{
  const s = makeState();
  s.accounts.push({ id: "acc_big", currency: "IDR", initialBalance: 10_000_000, isArchived: false });
  s.assets = [{ id: "a1", type: "stock_id", quantity: 5, avgBuyPrice: 6710, manualPrice: 6500, currency: "IDR" }];
  s.transactions = [
    // Jual 3 lot @ 6.500/lembar = 3*100*6500 = 1.950.000
    { type: "transfer", amount: 3 * 100 * 6500, accountId: "acc_big", assetId: "a1", assetDir: "sell", assetQty: 3, assetPrice: 6500, month: "2026-01", date: "2026-01-10" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.acc_big, 10_000_000 + 3 * 100 * 6500, "jual asset: accountId = akun TUJUAN, dikredit");
  assertEqual(bal.acc_idr, 1_000_000, "jual asset: ga ada akun lain yang ke-debit");
}

// ================= 6. Net worth = cash + assets + goals - debt =================
{
  const s = makeState();
  s.assets = [{ id: "a1", type: "stock_us", quantity: 10, avgBuyPrice: 100, manualPrice: 120, currency: "USD" }];
  s.debts = [{ id: "d1", totalOutstanding: 500_000 }];
  s.goals = [{ id: "g1", targetAmount: 1_000_000 }];
  s.transactions = [
    { type: "transfer", amount: 200_000, accountId: "acc_idr", toGoalId: "g1", month: "2026-01", date: "2026-01-05" },
  ];
  const cash = calc.totalCashIDR(s);
  const assets = calc.totalAssetsIDR(s);
  const goalSavings = calc.totalGoalSavingsIDR(s);
  const debt = calc.totalDebtIDR(s);
  const nw = calc.netWorthIDR(s);

  assertEqual(cash, (1_000_000 - 200_000) + 500_000 + 100 * 15000, "net worth: totalCashIDR (akun USD dikonversi)");
  assertEqual(assets, 10 * 120 * 15000, "net worth: totalAssetsIDR (stock_us, tanpa x100)");
  assertEqual(goalSavings, 200_000, "net worth: totalGoalSavingsIDR");
  assertEqual(debt, 500_000, "net worth: totalDebtIDR");
  assertEqual(nw, cash + assets + goalSavings - debt, "net worth: formula cash+assets+goals-debt");
  // cash 2.800.000 + assets 18.000.000 + goalSavings 200.000 - debt 500.000 = 20.500.000
  assertEqual(nw, 20_500_000, "net worth: angka absolut sesuai perhitungan manual");
}

// === 7. monthSummary exclude SEMUA jenis transfer (biasa, goal topup/pencairan, asset beli/jual) ===
{
  const s = makeState();
  s.goals = [{ id: "g1" }];
  s.assets = [{ id: "a1", type: "stock_id", quantity: 10, avgBuyPrice: 6000, manualPrice: 6000, currency: "IDR" }];
  s.transactions = [
    { type: "expense", amount: 10_000, accountId: "acc_idr", month: "2026-02", date: "2026-02-01" },
    { type: "income", amount: 50_000, accountId: "acc_idr", month: "2026-02", date: "2026-02-02" },
    { type: "transfer", amount: 999_999, accountId: "acc_idr", toAccountId: "acc_idr2", month: "2026-02", date: "2026-02-03" },
    { type: "transfer", amount: 888_888, accountId: "acc_idr", toGoalId: "g1", month: "2026-02", date: "2026-02-04" },
    { type: "transfer", amount: 777_777, accountId: "acc_idr2", fromGoalId: "g1", month: "2026-02", date: "2026-02-05" },
    { type: "transfer", amount: 5 * 100 * 6000, accountId: "acc_idr", assetId: "a1", assetDir: "buy", assetQty: 5, assetPrice: 6000, month: "2026-02", date: "2026-02-06" },
    { type: "transfer", amount: 2 * 100 * 6500, accountId: "acc_idr", assetId: "a1", assetDir: "sell", assetQty: 2, assetPrice: 6500, month: "2026-02", date: "2026-02-07" },
  ];
  const sum = calc.monthSummary(s, "2026-02");
  assertEqual(sum.income, 50_000, "monthSummary: income exclude SEMUA jenis transfer");
  assertEqual(sum.expense, 10_000, "monthSummary: expense exclude SEMUA jenis transfer");
  assertEqual(sum.surplus, 40_000, "monthSummary: surplus = income - expense");
}

// ================= 8. Saham IDX lot x100 =================
{
  const s = makeState();
  const asset = { type: "stock_id", quantity: 10, manualPrice: 6710, currency: "IDR" };
  assertEqual(calc.assetValueIDR(s, asset), 10 * 100 * 6710, "stock_id: value pakai qty(lot) x100 lembar");
}

// ================= 9. Konversi USD x rate =================
{
  const s = makeState();
  const asset = { type: "stock_us", quantity: 10, manualPrice: 120, currency: "USD" };
  assertEqual(calc.assetValueIDR(s, asset), 10 * 120 * 15000, "stock_us: value dikonversi kurs efektif");
}

// ================= Bonus: milestoneProgress (dasar) =================
{
  const s = makeState();
  s.settings.targetNetWorth = 0;
  assertEqual(calc.milestoneProgress(s, "2026-07").hidden, true, "milestoneProgress: target 0 -> hidden (bukan div-by-zero)");

  const s2 = makeState();
  s2.settings.targetNetWorth = 100; // target super rendah, net worth pasti udah lewat
  const mp = calc.milestoneProgress(s2, "2026-07");
  assertEqual(mp.hidden, false, "milestoneProgress: target > 0 -> ga hidden");
  assertEqual(mp.achieved, true, "milestoneProgress: nw >= target -> achieved");
  assertEqual(mp.pct, 100, "milestoneProgress: pct di-cap 100 walau nw jauh lewat target");
}

// ========= Bonus: milestoneProgress pace (targetDate, TASK-F) =========
// Base fixture (makeState, tanpa transaksi): totalCashIDR = 1.000.000 + 500.000 + 100*15000
// = 3.000.000, jadi nw = 3.000.000 (ga ada asset/goal/debt).
{
  // targetDate kosong -> field pace sama sekali ga ada, walau belum achieved
  const s = makeState();
  s.settings.targetNetWorth = 10_000_000;
  s.settings.targetDate = null;
  const mp = calc.milestoneProgress(s, "2026-07");
  assertEqual(mp.monthsLeft, undefined, "milestoneProgress pace: targetDate kosong -> ga ada monthsLeft");
  assertEqual(mp.neededPerMonth, undefined, "milestoneProgress pace: targetDate kosong -> ga ada neededPerMonth");
}
{
  // targetDate valid, BELUM ada data surplus -> neededPerMonth ada, avgSurplus3m/onTrack ga ada
  const s = makeState();
  s.settings.targetNetWorth = 9_000_000; // nw 3.000.000, needed = (9jt-3jt)/6 = 1.000.000
  s.settings.targetDate = "2027-01"; // 6 bulan dari 2026-07
  const mp = calc.milestoneProgress(s, "2026-07");
  assertEqual(mp.monthsLeft, 6, "milestoneProgress pace: monthsLeft dihitung bener dari nowMonth ke targetDate");
  assertEqual(mp.neededPerMonth, 1_000_000, "milestoneProgress pace: neededPerMonth = (target-nw)/monthsLeft");
  assertEqual(mp.avgSurplus3m, undefined, "milestoneProgress pace: belum ada data surplus -> avgSurplus3m ga ada");
  assertEqual(mp.onTrack, undefined, "milestoneProgress pace: belum ada data surplus -> onTrack ga ada (ga boleh ngarang klaim)");
}
{
  // targetDate valid, ADA data surplus 3 bulan, surplus rata2 (1.200.000) >= needed -> onTrack
  const s = makeState();
  s.settings.targetNetWorth = 9_000_000;
  s.settings.targetDate = "2027-01";
  s.transactions = [
    { type: "income", amount: 2_200_000, accountId: "acc_idr", month: "2026-04", date: "2026-04-05" },
    { type: "expense", amount: 1_000_000, accountId: "acc_idr", month: "2026-04", date: "2026-04-10" }, // surplus 1.200.000
    { type: "income", amount: 2_300_000, accountId: "acc_idr", month: "2026-05", date: "2026-05-05" },
    { type: "expense", amount: 1_000_000, accountId: "acc_idr", month: "2026-05", date: "2026-05-10" }, // surplus 1.300.000
    { type: "income", amount: 2_100_000, accountId: "acc_idr", month: "2026-06", date: "2026-06-05" },
    { type: "expense", amount: 1_000_000, accountId: "acc_idr", month: "2026-06", date: "2026-06-10" }, // surplus 1.100.000
  ];
  // transaksi di atas juga nambah cash 3.600.000 -> nw jadi 3.000.000+3.600.000=6.600.000
  // needed = (9.000.000-6.600.000)/6 = 400.000
  const mp = calc.milestoneProgress(s, "2026-07");
  assertEqual(mp.neededPerMonth, 400_000, "milestoneProgress pace: neededPerMonth ikut nw yang udah naik dari transaksi");
  assertEqual(mp.avgSurplus3m, 1_200_000, "milestoneProgress pace: avgSurplus3m rata-rata 3 bulan TERAKHIR YANG ADA DATA (exclude bulan berjalan)");
  assertEqual(mp.onTrack, true, "milestoneProgress pace: avgSurplus3m >= neededPerMonth -> onTrack");
}
{
  // Sama kayak di atas tapi target JAUH lebih tinggi -> neededPerMonth > avgSurplus3m -> NOT on track
  const s = makeState();
  s.settings.targetNetWorth = 50_000_000;
  s.settings.targetDate = "2027-01";
  s.transactions = [
    { type: "income", amount: 2_200_000, accountId: "acc_idr", month: "2026-04", date: "2026-04-05" },
    { type: "expense", amount: 1_000_000, accountId: "acc_idr", month: "2026-04", date: "2026-04-10" },
    { type: "income", amount: 2_300_000, accountId: "acc_idr", month: "2026-05", date: "2026-05-05" },
    { type: "expense", amount: 1_000_000, accountId: "acc_idr", month: "2026-05", date: "2026-05-10" },
    { type: "income", amount: 2_100_000, accountId: "acc_idr", month: "2026-06", date: "2026-06-05" },
    { type: "expense", amount: 1_000_000, accountId: "acc_idr", month: "2026-06", date: "2026-06-10" },
  ];
  const mp = calc.milestoneProgress(s, "2026-07");
  assertEqual(mp.avgSurplus3m, 1_200_000, "milestoneProgress pace: avgSurplus3m sama, target beda");
  assertEqual(mp.onTrack, false, "milestoneProgress pace: neededPerMonth > avgSurplus3m -> NOT on track");
}
{
  // targetDate udah lewat, belum achieved -> targetDatePassed, TANPA neededPerMonth (hindari bagi 0/negatif)
  const s = makeState();
  s.settings.targetNetWorth = 9_000_000;
  s.settings.targetDate = "2026-01"; // sebelum nowMonth 2026-07
  const mp = calc.milestoneProgress(s, "2026-07");
  assertEqual(mp.targetDatePassed, true, "milestoneProgress pace: targetDate di masa lalu -> targetDatePassed");
  assertEqual(mp.monthsLeft, 0, "milestoneProgress pace: monthsLeft di-floor 0 kalau targetDate lewat");
  assertEqual(mp.neededPerMonth, undefined, "milestoneProgress pace: targetDate lewat -> neededPerMonth GA dihitung");
}
{
  // Udah achieved (walau targetDate keisi) -> SEMUA field pace disembunyikan
  const s = makeState();
  s.settings.targetNetWorth = 100; // nw 3.000.000 >> target -> achieved
  s.settings.targetDate = "2027-01";
  const mp = calc.milestoneProgress(s, "2026-07");
  assertEqual(mp.achieved, true, "milestoneProgress pace: sanity check achieved");
  assertEqual(mp.monthsLeft, undefined, "milestoneProgress pace: udah tercapai -> pace disembunyikan walau targetDate keisi");
}

// ================= Bonus: effectiveRate fallback chain =================
{
  const s = makeState();
  assertEqual(calc.effectiveRate(s), 15000, "effectiveRate: manual override dipakai duluan");

  const s2 = makeState();
  s2.settings.usdIdrManual = null;
  s2.usdIdr = { rate: 15800, date: "2026-07-01" };
  assertEqual(calc.effectiveRate(s2), 15800, "effectiveRate: auto dipakai kalau manual kosong");

  const s3 = makeState();
  s3.settings.usdIdrManual = null;
  s3.usdIdr = null;
  assertEqual(calc.effectiveRate(s3), 16000, "effectiveRate: fallback 16000 kalau manual & auto kosong");
}

// ================= Bonus: spentByCategory & budgetsOfMonth =================
{
  const s = makeState();
  s.transactions = [
    { type: "expense", amount: 5_000, categoryId: "cat_a", month: "2026-03", date: "2026-03-01" },
    { type: "expense", amount: 3_000, categoryId: "cat_a", month: "2026-03", date: "2026-03-02" },
    { type: "expense", amount: 2_000, categoryId: "cat_b", month: "2026-03", date: "2026-03-03" },
    { type: "income", amount: 1_000, categoryId: "cat_a", month: "2026-03", date: "2026-03-04" },
  ];
  const spent = calc.spentByCategory(s, "2026-03");
  assertEqual(spent.cat_a, 8_000, "spentByCategory: sum per kategori, income ga ikut kehitung");
  assertEqual(spent.cat_b, 2_000, "spentByCategory: kategori lain independen");

  s.budgets = [
    { id: "b1", month: "2026-01", categoryId: "c1", amount: 100_000 },
    { id: "b2", month: "2026-02", categoryId: "c1", amount: 200_000 },
  ];
  assertEqual(calc.budgetsOfMonth(s, "2026-01").length, 1, "budgetsOfMonth: filter per bulan");
  assertEqual(calc.budgetsOfMonth(s, "2026-01")[0].amount, 100_000, "budgetsOfMonth: ambil budget yang benar");
}

// ================= Bonus: rangeSummary =================
{
  const s = makeState();
  s.transactions = [
    { type: "income", amount: 10_000, date: "2026-04-05" },
    { type: "expense", amount: 4_000, date: "2026-04-10" },
    { type: "income", amount: 999_999, date: "2026-04-20" }, // di luar range
  ];
  const sum = calc.rangeSummary(s, "2026-04-01", "2026-04-15");
  assertEqual(sum.income, 10_000, "rangeSummary: cuma hitung transaksi dalam rentang tanggal");
  assertEqual(sum.expense, 4_000, "rangeSummary: expense dalam rentang");
}

// ================= snapshotNetWorth =================
{
  // Snapshot lengkap (punya totalCash/totalAssets) -> recompute lewat netWorthFromParts, dua
  // variant BISA beda dari `netWorth` mentah yang tersimpan (angka itu cuma "sudah jadi" ngikut
  // toggle SAAT snapshot itu dibuat, bukan sumber kebenaran buat kedua variant).
  const s = { totalCash: 1_000_000, totalAssets: 5_000_000, totalCapex: 1_500_000, totalGoalSavings: 200_000, totalDebt: 100_000, netWorth: 999_999 };
  assertEqual(calc.snapshotNetWorth(s, true), 1_000_000 + 5_000_000 + 200_000 - 100_000, "snapshotNetWorth: includeCapex true -> assets penuh");
  assertEqual(calc.snapshotNetWorth(s, false), 1_000_000 + (5_000_000 - 1_500_000) + 200_000 - 100_000, "snapshotNetWorth: includeCapex false -> assets exclude capex");
}
{
  // Snapshot lama/manual backfill TANPA totalCash/totalAssets -> fallback ke netWorth mentah,
  // buat KEDUA variant (ga ada breakdown buat direkonstruksi, jangan ngarang).
  const s = { netWorth: 3_000_000, manual: true };
  assertEqual(calc.snapshotNetWorth(s, true), 3_000_000, "snapshotNetWorth: snapshot tanpa breakdown -> fallback netWorth mentah (includeCapex true)");
  assertEqual(calc.snapshotNetWorth(s, false), 3_000_000, "snapshotNetWorth: snapshot tanpa breakdown -> fallback netWorth mentah (includeCapex false)");
}

// ================= TASK-1: projectSeries =================
{
  // rate 0 -> linear, hasil = startValue + months x contribution (exact, ga ada floating drift)
  const series = calc.projectSeries({ startValue: 1_000_000, startMonth: "2026-01", months: 6, monthlyContribution: 100_000, annualRate: 0 });
  assertEqual(series.length, 7, "projectSeries: length = months+1 (titik awal + tiap bulan)");
  assertEqual(series[0].month, "2026-01", "projectSeries: titik pertama = startMonth");
  assertEqual(series[0].value, 1_000_000, "projectSeries: titik pertama = startValue");
  assertEqual(series[6].month, "2026-07", "projectSeries: titik terakhir = startMonth + months");
  assertEqual(series[6].value, 1_000_000 + 6 * 100_000, "projectSeries: rate 0 -> linear (garis nabung doang proyeksi, TANPA fungsi terpisah)");
}
{
  // rate 12%/tahun TANPA kontribusi, 12 bulan -> compound bulanan balik PERSIS ke rate tahunan
  const series = calc.projectSeries({ startValue: 1_000_000, startMonth: "2026-01", months: 12, monthlyContribution: 0, annualRate: 0.12 });
  assertClose(series[12].value, 1_000_000 * 1.12, 0.01, "projectSeries: rate 12% 1 tahun tanpa kontribusi -> value bulan ke-12 ~= startValue*1.12");
}
{
  // kontribusi + rate -> cocokkan hitung manual satu titik (bulan ke-2)
  const annualRate = 0.06;
  const monthlyRate = Math.pow(1 + annualRate, 1 / 12) - 1;
  const v1 = 1_000_000 * (1 + monthlyRate) + 50_000;
  const v2 = v1 * (1 + monthlyRate) + 50_000;
  const series = calc.projectSeries({ startValue: 1_000_000, startMonth: "2026-01", months: 2, monthlyContribution: 50_000, annualRate });
  assertClose(series[2].value, v2, 0.0001, "projectSeries: kontribusi + rate -> nilai bulan ke-2 cocok hitung manual titik itu");
}

// ================= CAPEX: auto-depresiasi + toggle net worth =================
{
  // Declining balance 10%/bulan x 3 bulan sejak tanggal beli
  const s = makeState();
  s.assets = [{ id: "cx1", type: "capex", quantity: 1, avgBuyPrice: 10_000_000, currency: "IDR", purchaseDate: "2026-01-15", depreciationPctMonth: 0.1 }];
  const val = calc.assetValueIDR(s, s.assets[0], "2026-04");
  assertClose(val, 10_000_000 * Math.pow(0.9, 3), 1, "capex: value auto-susut declining balance 10%/bulan x 3 bulan");
}
{
  // Bulan yang sama dengan purchaseMonth -> elapsed 0 -> value = harga beli persis, belum susut
  const s = makeState();
  s.assets = [{ id: "cx1", type: "capex", quantity: 1, avgBuyPrice: 5_000_000, currency: "IDR", purchaseDate: "2026-03-01", depreciationPctMonth: 0.05 }];
  assertEqual(calc.assetValueIDR(s, s.assets[0], "2026-03"), 5_000_000, "capex: bulan beli sendiri -> belum susut sama sekali");
}
{
  // Default toggle (includeCapexInNetWorth ga di-set) -> CAPEX EXCLUDE dari net worth, TAPI
  // TETAP masuk totalAssetsIDR (tab Assets = semua yang dipunya, bukan cuma yang dihitung NW).
  const s = makeState();
  s.assets = [{ id: "cx1", type: "capex", quantity: 1, avgBuyPrice: 10_000_000, currency: "IDR", purchaseDate: "2026-01-01", depreciationPctMonth: 0 }];
  const assetsTotal = calc.totalAssetsIDR(s, "2026-01");
  const nwExcluded = calc.netWorthIDR(s, "2026-01");
  assertEqual(assetsTotal, 10_000_000, "capex: totalAssetsIDR SELALU termasuk CAPEX (tab Assets = semua yang dipunya)");
  assertEqual(nwExcluded, calc.totalCashIDR(s), "capex: default toggle OFF -> netWorthIDR EXCLUDE nilai CAPEX");

  s.settings.includeCapexInNetWorth = true;
  const nwIncluded = calc.netWorthIDR(s, "2026-01");
  assertEqual(nwIncluded, calc.totalCashIDR(s) + 10_000_000, "capex: toggle ON -> netWorthIDR INCLUDE nilai CAPEX");
}
{
  // netWorthFromParts: formula generik dari breakdown mentah, dipakai ulang buat recompute
  // net worth historis (chart Tren Net Worth/Proyeksi, report-md.js) — TIDAK butuh `state`.
  const parts = { cash: 1_000_000, assets: 5_000_000, capex: 2_000_000, goalSavings: 300_000, debt: 200_000 };
  assertEqual(calc.netWorthFromParts(parts, true), 1_000_000 + 5_000_000 + 300_000 - 200_000, "netWorthFromParts: includeCapex true -> assets apa adanya (udah termasuk capex)");
  assertEqual(calc.netWorthFromParts(parts, false), 1_000_000 + (5_000_000 - 2_000_000) + 300_000 - 200_000, "netWorthFromParts: includeCapex false -> assets dikurangi capex");
}

// ================= Bond / SBN Ritel (TASK-4) =================
{
  // Default (tanpa manualPrice) -> value = principal (par), cost = principal juga -> P&L 0
  // (BENAR, bukan bug — bond par ga punya gain/loss sampai ada harga pasar sekunder eksplisit).
  const s = makeState();
  s.assets = [{ id: "b1", type: "bond", principal: 5_000_000, currency: "IDR", maturityDate: "2029-07-15", purchaseDate: "2026-01-01", couponRatePA: 0.069, couponPeriodMonths: 1 }];
  const val = calc.assetValueIDR(s, s.assets[0], "2026-01");
  const cost = calc.assetCostIDR(s, s.assets[0]);
  assertEqual(val, 5_000_000, "bond: value default = principal (par)");
  assertEqual(cost, 5_000_000, "bond: cost = principal");
  assertEqual(val - cost, 0, "bond: P&L 0 di par");
}
{
  // manualPrice (opsional, harga pasar sekunder ABSOLUT) -> value pakai itu, cost TETAP principal
  // (P&L bond = value - principal, BUKAN qty x harga/unit kayak saham).
  const s = makeState();
  s.assets = [{ id: "b1", type: "bond", principal: 5_000_000, manualPrice: 5_100_000, currency: "IDR", maturityDate: "2029-07-15" }];
  const val = calc.assetValueIDR(s, s.assets[0], "2026-01");
  const cost = calc.assetCostIDR(s, s.assets[0]);
  assertEqual(val, 5_100_000, "bond: manualPrice override -> value pakai harga pasar sekunder");
  assertEqual(cost, 5_000_000, "bond: cost TETAP principal walau manualPrice diisi");
}
{
  // redeemed:true -> value & cost 0 (posisi ditutup, uangnya balik ke cash — dokumen assets-nya
  // TETAP ADA/ga dihapus, cuma nilainya nol, filter dari list AKTIF itu urusan UI bukan calc).
  const s = makeState();
  s.assets = [{ id: "b1", type: "bond", principal: 5_000_000, currency: "IDR", maturityDate: "2029-07-15", redeemed: true }];
  assertEqual(calc.assetValueIDR(s, s.assets[0], "2026-01"), 0, "bond: redeemed -> value 0");
  assertEqual(calc.assetCostIDR(s, s.assets[0]), 0, "bond: redeemed -> cost 0 (P&L ga nyisain klaim rugi palsu)");
}
{
  // totalAssetsIDR: bond ikut kehitung normal (par) kayak tipe asset lain — bond adalah asset,
  // nambah net worth via Assets (bukan mekanisme terpisah).
  const s = makeState();
  s.assets = [{ id: "b1", type: "bond", principal: 5_000_000, currency: "IDR", maturityDate: "2029-07-15" }];
  assertEqual(calc.totalAssetsIDR(s, "2026-01"), 5_000_000, "bond: totalAssetsIDR ikut kehitung normal");
}
{
  // bondNextCouponHint: estimasi tanggal kupon berikutnya (loncat per couponPeriodMonths dari
  // issueDate sampe lewat "hari ini") + estimasi nominal SEBELUM pajak — informatif doang.
  const bond = { type: "bond", principal: 5_000_000, couponRatePA: 0.069, couponPeriodMonths: 1, issueDate: "2026-01-15", maturityDate: "2029-07-15" };
  const hint = calc.bondNextCouponHint(bond, "2026-03-10");
  // Anchor 2026-01-15, periode 1 bln: 2026-02-15 masih <= 2026-03-10, lompat lagi ke 2026-03-15
  // yang udah lewat "hari ini" -> berhenti di situ.
  assertEqual(hint?.nextDate, "2026-03-15", "bondNextCouponHint: tanggal kupon berikutnya loncat per periode dari anchor sampe lewat hari ini");
  assertEqual(hint?.estAmount, Math.round(5_000_000 * (0.069 / 12) * 1), "bondNextCouponHint: estimasi nominal = principal x (couponRatePA/12) x couponPeriodMonths");
}
{
  // Return null: redeemed, couponRatePA 0/kosong, ga ada issueDate/purchaseDate sama sekali,
  // ATAU estimasi kupon berikutnya udah lewat maturityDate (ga ada kupon lagi setelah jatuh tempo).
  const base = { type: "bond", principal: 5_000_000, couponRatePA: 0.069, couponPeriodMonths: 1, issueDate: "2026-01-15", maturityDate: "2026-02-01" };
  assertEqual(calc.bondNextCouponHint({ ...base, redeemed: true }, "2026-01-20"), null, "bondNextCouponHint: null kalau redeemed");
  assertEqual(calc.bondNextCouponHint({ ...base, couponRatePA: 0 }, "2026-01-20"), null, "bondNextCouponHint: null kalau couponRatePA 0/kosong");
  assertEqual(calc.bondNextCouponHint({ ...base, issueDate: null, purchaseDate: null }, "2026-01-20"), null, "bondNextCouponHint: null kalau ga ada issueDate/purchaseDate");
  assertEqual(calc.bondNextCouponHint(base, "2026-01-20"), null, "bondNextCouponHint: null kalau estimasi kupon berikutnya (2026-02-15) udah lewat maturityDate (2026-02-01)");
}

// ============== netWorthComposition (TASK-1: bug "Perubahan komposisi" report-md.js) ==============
// Bug lama (dua independen): (1) Δassets RAW (udah termasuk CAPEX) dijumlah BARENG ΔCAPEX
// terpisah -> double count; (2) Δdebt RAW dijumlah tanpa negasi (debt naik seharusnya KONTRIBUSI
// NEGATIF ke net worth, formula aslinya `-debt`). Test di bawah pakai ANGKA ASLI dari laporan
// Agustus 2026 yang jadi bukti bug ini (lihat TASKS.md/DECISIONS.md) sebagai regression test.
{
  // Angka mentah dari laporan (raw field deltas, BUKAN kontribusi): Cash -560.950,
  // Assets(RAW,incl.CAPEX) -61.021, CAPEX -150.686, Goal Savings -500.000, Debt(RAW) +1.008.
  // Δ net worth (+CAPEX) BENERAN = -1.122.979 (dihitung manual dari definisi netWorthFromParts,
  // BUKAN dari sum komposisi versi lama yang munculin -1.271.649 -- itu bukti bug-nya).
  const prevParts = { cash: 10_000_000, assets: 20_061_021, capex: 5_150_686, goalSavings: 1_500_000, debt: 2_000_000 };
  const currParts = {
    cash: 10_000_000 - 560_950,
    assets: 20_061_021 - 61_021, // raw assets turun 61.021 (INCLUDES CAPEX di dalamnya)
    capex: 5_150_686 - 150_686,
    goalSavings: 1_500_000 - 500_000,
    debt: 2_000_000 + 1_008, // debt NAIK 1.008
  };
  const comp = calc.netWorthComposition(prevParts, currParts, true);
  assertEqual(comp.total, -1_122_979, "netWorthComposition: total Δ net worth (+CAPEX) match angka asli laporan Agustus 2026");
  assertEqual(comp.cash, -560_950, "netWorthComposition: cash = raw delta apa adanya");
  assertEqual(comp.capex, -150_686, "netWorthComposition: capex = raw delta apa adanya (baris terpisah)");
  assertEqual(comp.assets, -61_021 - (-150_686), "netWorthComposition: assets EXCLUDE capex (raw assets delta dikurangi capex delta)");
  assertEqual(comp.debt, -1_008, "netWorthComposition: debt UDAH dinegasi (debt naik 1.008 -> kontribusi -1.008)");
  // Invarian inti bug ini: komponen (basis +CAPEX, capex line IKUT disum) HARUS persis == total,
  // tanpa exclude/sign-flip tambahan di caller.
  assertEqual(comp.cash + comp.assets + comp.capex + comp.goalSavings + comp.debt, comp.total, "netWorthComposition: Σ komponen (+CAPEX, capex ikut disum) === total, TANPA double count/sign error");

  // Basis tanpa CAPEX: capex line DIKELUARKAN dari sum (bukan cuma disembunyikan tampilan) —
  // invarian tetap harus pas.
  const compNoCapex = calc.netWorthComposition(prevParts, currParts, false);
  assertEqual(compNoCapex.total, calc.netWorthFromParts(currParts, false) - calc.netWorthFromParts(prevParts, false), "netWorthComposition: total basis tanpa CAPEX match netWorthFromParts");
  assertEqual(compNoCapex.cash + compNoCapex.assets + compNoCapex.goalSavings + compNoCapex.debt, compNoCapex.total, "netWorthComposition: Σ komponen (tanpa CAPEX, capex line DIKELUARKAN dari sum) === total");
}
{
  // Regression end-to-end: goal ber-linkedAssetIds TIDAK bikin netWorthComposition ke-double-count
  // (goalSavings di breakdown snapshot SELALU topup-only, linkedValue asset udah kehitung penuh
  // di totalAssetsIDR — lihat bullet `goals` CLAUDE.md). Bangun 2 `state` "bulan sebelum/sesudah"
  // pakai fungsi calc.js ASLI (bukan angka dikarang manual), assert Σ komponen === total DAN match
  // netWorthIDR() langsung.
  const mkState = (goalTopup, assetPrice) => ({
    accounts: [{ id: "acc_idr", currency: "IDR", initialBalance: 5_000_000, isArchived: false }],
    categories: [], budgets: [], debts: [], recurring: [], snapshots: [],
    settings: { usdIdrManual: 15000 },
    usdIdr: null,
    assets: [{ id: "a1", type: "gold", quantity: 2, manualPrice: assetPrice, currency: "IDR" }],
    goals: [{ id: "g1", targetAmount: 10_000_000, linkedAssetIds: ["a1"] }],
    transactions: goalTopup > 0
      ? [{ type: "transfer", amount: goalTopup, accountId: "acc_idr", toGoalId: "g1", month: "2026-01", date: "2026-01-05" }]
      : [],
  });
  const prevState = mkState(300_000, 1_000_000); // asset 2 x 1jt = 2jt
  const currState = mkState(500_000, 1_200_000); // topup nambah + harga asset naik -> 2 x 1.2jt = 2.4jt

  const partsOf = (s) => ({
    cash: calc.totalCashIDR(s), assets: calc.totalAssetsIDR(s, "2026-01"), capex: calc.totalCapexIDR(s, "2026-01"),
    goalSavings: calc.totalGoalSavingsIDR(s), debt: calc.totalDebtIDR(s),
  });
  const comp = calc.netWorthComposition(partsOf(prevState), partsOf(currState), true);
  assertEqual(comp.cash + comp.assets + comp.capex + comp.goalSavings + comp.debt, comp.total, "netWorthComposition: goal asset-linked -> Σ komponen tetap === total (no double count)");
  assertEqual(comp.total, calc.netWorthIDR(currState, "2026-01") - calc.netWorthIDR(prevState, "2026-01"), "netWorthComposition: goal asset-linked -> total match netWorthIDR() langsung");
}

// ================= Akun tipe credit (kartu kredit) — DEBT PATH =================
// v2 (2026-08): CC pindah dari cash path ke debt path (lihat DECISIONS.md) — totalCashIDR()
// SEKARANG exclude utang CC, totalDebtIDR() SEKARANG include-nya. Net worth VALUE-nya sendiri
// TIDAK berubah dari v1 (cuma direkategorisasi, bukan dihitung ulang beda) — makanya banyak test
// di bawah masih assert net worth SAMA kayak sebelum/sesudah suatu aksi, cuma totalCashIDR()/
// totalDebtIDR() individual yang beda sekarang.
{
  // Spec dasar: net worth dengan 1 akun BCA +2jt dan 1 CC -500rb = +1,5jt (fixture terisolasi) —
  // sama kayak v1, TAPI sekarang lewat totalDebtIDR() (500rb), bukan totalCashIDR() lagi.
  const s = {
    accounts: [
      { id: "bca", currency: "IDR", initialBalance: 2_000_000, isArchived: false, type: "bank" },
      { id: "cc", currency: "IDR", initialBalance: -500_000, isArchived: false, type: "credit", creditLimit: 3_000_000 },
    ],
    categories: [], transactions: [], budgets: [], assets: [], debts: [], goals: [], recurring: [], snapshots: [],
    settings: {}, usdIdr: null,
  };
  assertEqual(calc.netWorthIDR(s), 1_500_000, "credit: net worth BCA+2jt & CC-500rb = +1,5jt (sama kayak sebelumnya, cuma beda jalur)");
  assertEqual(calc.totalCashIDR(s), 2_000_000, "credit: totalCashIDR() EXCLUDE utang CC sekarang (cuma BCA)");
  assertEqual(calc.totalDebtIDR(s), 500_000, "credit: totalDebtIDR() INCLUDE utang CC sekarang (debt path, bukan cash path lagi)");
}
{
  // Belanja CC 50rb: balance CC -50rb, creditUsed=50rb, creditRemaining=limit-used, net worth
  // turun 50rb TETAP (lewat totalDebtIDR() sekarang, bukan totalCashIDR())
  const before = makeState();
  before.accounts.push({ id: "cc", currency: "IDR", initialBalance: 0, isArchived: false, type: "credit", creditLimit: 200_000 });
  const nwBefore = calc.netWorthIDR(before);

  const after = makeState();
  after.accounts.push({ id: "cc", currency: "IDR", initialBalance: 0, isArchived: false, type: "credit", creditLimit: 200_000 });
  after.transactions = [
    { type: "expense", amount: 50_000, accountId: "cc", month: "2026-01", date: "2026-01-05" },
  ];
  const bal = calc.accountBalances(after);
  const ccAcct = after.accounts.find((a) => a.id === "cc");
  assertEqual(bal.cc, -50_000, "credit: belanja 50rb pakai CC -> balance -50rb");
  assertEqual(calc.isCreditAccount(ccAcct), true, "credit: isCreditAccount true buat type credit");
  assertEqual(calc.creditUsed(ccAcct, bal), 50_000, "credit: creditUsed = -balance kalau negatif");
  assertEqual(calc.creditRemaining(ccAcct, bal), 200_000 - 50_000, "credit: creditRemaining = limit - used");
  assertEqual(calc.totalCashIDR(after), calc.totalCashIDR(before), "credit: belanja CC TIDAK ngubah totalCashIDR() -- utang-nya lewat debt path");
  assertEqual(calc.totalDebtIDR(after), calc.totalDebtIDR(before) + 50_000, "credit: belanja CC nambah totalDebtIDR() 50rb");
  assertEqual(calc.netWorthIDR(after), nwBefore - 50_000, "credit: net worth turun 50rb (lewat debt path sekarang)");
}
{
  // Bayar tagihan (transfer BCA->CC 50rb): balance CC balik 0, akun sumber turun 50rb, net worth
  // TIDAK berubah, totalDebtIDR() turun 50rb (utang lunas), totalCashIDR() turun 50rb (BCA keluar)
  const s = makeState();
  s.accounts.push({ id: "cc", currency: "IDR", initialBalance: -50_000, isArchived: false, type: "credit", creditLimit: 200_000 });
  const nwBefore = calc.netWorthIDR(s);
  const debtBefore = calc.totalDebtIDR(s);
  s.transactions = [
    { type: "transfer", amount: 50_000, accountId: "acc_idr", toAccountId: "cc", month: "2026-01", date: "2026-01-10" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.cc, 0, "credit: bayar tagihan penuh -> balance CC balik 0");
  assertEqual(bal.acc_idr, 1_000_000 - 50_000, "credit: bayar tagihan -> akun sumber turun 50rb");
  assertEqual(calc.totalDebtIDR(s), debtBefore - 50_000, "credit: bayar tagihan -> totalDebtIDR() turun 50rb (utang lunas)");
  assertEqual(calc.netWorthIDR(s), nwBefore, "credit: bayar tagihan CC = transfer biasa, net worth TIDAK berubah (bukan expense)");
}
{
  // totalCreditDebtIDR: agregat SEMUA akun credit (USD dikonversi kurs) — dipakai LANGSUNG di
  // totalDebtIDR() sekarang, plus buat breakdown tampilan (misah baris "Kartu Kredit" dari cicilan)
  const s = makeState();
  s.accounts.push({ id: "cc1", currency: "IDR", initialBalance: -300_000, isArchived: false, type: "credit", creditLimit: 1_000_000 });
  s.accounts.push({ id: "cc2", currency: "USD", initialBalance: -20, isArchived: false, type: "credit", creditLimit: 500 });
  const totalCC = 300_000 + 20 * 15000;
  assertEqual(calc.totalCreditDebtIDR(s), totalCC, "totalCreditDebtIDR: sum creditUsed semua akun credit, USD dikonversi kurs");
  assertEqual(calc.totalDebtIDR(s), totalCC, "totalDebtIDR: sama kayak totalCreditDebtIDR kalau ga ada collection debts sama sekali");
}
{
  // creditRemaining null kalau limit 0/kosong (unlimited) -- BUKAN 0, biar UI bisa bedain dari over-limit
  const cc = { id: "cc", currency: "IDR", type: "credit", creditLimit: 0 };
  assertEqual(calc.creditRemaining(cc, { cc: -100_000 }), null, "creditRemaining: limit 0 -> null (unlimited), bukan 0");
}
{
  // Edge case: saldo CC POSITIF (overpay/salah reconcile, integrity.js flag ini sebagai anomali)
  // -- TETAP keitung di totalCashIDR() (bukan ilang), totalCreditDebtIDR() 0 buat akun itu (bukan
  // negatif), jadi net worth ga kehilangan value walau CC balance-nya positif.
  const s = makeState();
  s.accounts.push({ id: "cc", currency: "IDR", initialBalance: 100_000, isArchived: false, type: "credit", creditLimit: 200_000 });
  const bal = calc.accountBalances(s);
  const ccAcct = s.accounts.find((a) => a.id === "cc");
  assertEqual(calc.creditUsed(ccAcct, bal), 0, "credit: saldo CC positif -> creditUsed 0 (bukan negatif)");
  assertEqual(calc.totalCreditDebtIDR(s), 0, "credit: saldo CC positif -> totalCreditDebtIDR 0 buat akun itu");
  assertEqual(calc.totalCashIDR(s), calc.totalCashIDR(makeState()) + 100_000, "credit: saldo CC positif TETAP keitung di totalCashIDR (ga ilang dari net worth)");
}

// ================= Goal ↔ Asset linking =================
{
  // goalLinkedAssetsValueIDR: sum nilai asset yang ID-nya ada di goals.linkedAssetIds, abaikan
  // asset lain yang ga di-link, abaikan dangling id (asset udah kehapus).
  const s = makeState();
  s.goals = [{ id: "g1", targetAmount: 10_000_000, linkedAssetIds: ["a1", "a2", "a-deleted"] }];
  s.assets = [
    { id: "a1", type: "stock_id", quantity: 10, manualPrice: 6000, currency: "IDR" }, // 10*100*6000=6.000.000
    { id: "a2", type: "gold", quantity: 5, manualPrice: 1_000_000, currency: "IDR" }, // 5.000.000
    { id: "a3", type: "gold", quantity: 1, manualPrice: 1_000_000, currency: "IDR" }, // NGA di-link, ga ikut
  ];
  assertEqual(calc.goalLinkedAssetsValueIDR(s, "g1", "2026-01"), 6_000_000 + 5_000_000, "goalLinkedAssetsValueIDR: sum asset yang di-link, abaikan yang ga di-link & dangling id");
}
{
  // goalProgressIDR = goalSavedIDR (topup standalone) + goalLinkedAssetsValueIDR
  const s = makeState();
  s.goals = [{ id: "g1", targetAmount: 10_000_000, linkedAssetIds: ["a1"] }];
  s.assets = [{ id: "a1", type: "gold", quantity: 2, manualPrice: 1_000_000, currency: "IDR" }]; // 2.000.000
  s.transactions = [
    { type: "transfer", amount: 500_000, accountId: "acc_idr", toGoalId: "g1", month: "2026-01", date: "2026-01-05" },
  ];
  assertEqual(calc.goalSavedIDR(s, "g1"), 500_000, "goalProgressIDR: goalSavedIDR sendiri tetap cuma topup standalone");
  assertEqual(calc.goalProgressIDR(s, "g1", "2026-01"), 500_000 + 2_000_000, "goalProgressIDR: topup + nilai asset ter-link");
}
{
  // KRITIS: asset yang di-link ke goal TIDAK boleh double-count net worth. totalGoalSavingsIDR()
  // & netWorthIDR() HARUS identik terlepas ada linkedAssetIds atau ngga (asset-nya udah kehitung
  // penuh di totalAssetsIDR(), goalProgressIDR cuma buat tampilan, ga nyentuh net worth).
  const withoutLink = makeState();
  withoutLink.goals = [{ id: "g1", targetAmount: 10_000_000 }];
  withoutLink.assets = [{ id: "a1", type: "gold", quantity: 2, manualPrice: 1_000_000, currency: "IDR" }];

  const withLink = makeState();
  withLink.goals = [{ id: "g1", targetAmount: 10_000_000, linkedAssetIds: ["a1"] }];
  withLink.assets = [{ id: "a1", type: "gold", quantity: 2, manualPrice: 1_000_000, currency: "IDR" }];

  assertEqual(calc.totalGoalSavingsIDR(withLink), calc.totalGoalSavingsIDR(withoutLink), "goal-asset link: totalGoalSavingsIDR() TIDAK berubah gara-gara linkedAssetIds (no double-count)");
  assertEqual(calc.netWorthIDR(withLink), calc.netWorthIDR(withoutLink), "goal-asset link: netWorthIDR() TIDAK berubah gara-gara linkedAssetIds (no double-count)");
}
{
  // Goal tanpa linkedAssetIds sama sekali (field ga ada) -> goalLinkedAssetsValueIDR 0, ga crash
  const s = makeState();
  s.goals = [{ id: "g1", targetAmount: 10_000_000 }];
  assertEqual(calc.goalLinkedAssetsValueIDR(s, "g1", "2026-01"), 0, "goalLinkedAssetsValueIDR: goal tanpa field linkedAssetIds -> 0, bukan crash");
  assertEqual(calc.goalProgressIDR(s, "g1", "2026-01"), calc.goalSavedIDR(s, "g1"), "goalProgressIDR: tanpa link -> sama persis kayak goalSavedIDR");
}

// ================= Arsip Goal =================
{
  // activeGoals(): filter isArchived, pola sama activeAccounts() tapi HELPER TAMPILAN doang —
  // BUKAN dipakai di totalGoalSavingsIDR()/netWorthIDR() (lihat test di bawah).
  const s = makeState();
  s.goals = [
    { id: "g1", targetAmount: 1_000_000 },
    { id: "g2", targetAmount: 2_000_000, isArchived: true },
    { id: "g3", targetAmount: 3_000_000, isArchived: false },
  ];
  const active = calc.activeGoals(s);
  assertEqual(active.length, 2, "activeGoals: exclude goal isArchived:true");
  assertEqual(active.map((g) => g.id).sort().join(","), "g1,g3", "activeGoals: sisain goal yang isArchived falsy/false");
}
{
  // KRITIS: goal diarsipkan TETAP nyumbang penuh ke totalGoalSavingsIDR()/netWorthIDR() — beda
  // dari akun (activeAccounts() dipakai LANGSUNG di totalCashIDR(), akun arsip berhenti keitung).
  // Uang yang udah ke-topup ga boleh "ilang" dari net worth cuma gara-gara goal-nya diarsipin.
  const archived = makeState();
  archived.goals = [{ id: "g1", targetAmount: 1_000_000, isArchived: true }];
  archived.transactions = [
    { type: "transfer", amount: 400_000, accountId: "acc_idr", toGoalId: "g1", month: "2026-01", date: "2026-01-05" },
  ];
  const notArchived = makeState();
  notArchived.goals = [{ id: "g1", targetAmount: 1_000_000, isArchived: false }];
  notArchived.transactions = archived.transactions;

  assertEqual(calc.totalGoalSavingsIDR(archived), 400_000, "goal arsip: totalGoalSavingsIDR() TETAP ngitung saldo goal arsip");
  assertEqual(calc.totalGoalSavingsIDR(archived), calc.totalGoalSavingsIDR(notArchived), "goal arsip: totalGoalSavingsIDR() sama persis terlepas isArchived");
  assertEqual(calc.netWorthIDR(archived, "2026-01"), calc.netWorthIDR(notArchived, "2026-01"), "goal arsip: netWorthIDR() sama persis terlepas isArchived");
}

// ================= compareTxDateTime (TASK-5: jam transaksi + sort) =================
{
  // Tanggal beda -> menang tanggal lebih baru (desc), terlepas time-nya.
  const a = { date: "2026-08-10", time: "08:00" };
  const b = { date: "2026-08-09", time: "23:59" };
  assertEqual(calc.compareTxDateTime(a, b) < 0, true, "compareTxDateTime: tanggal lebih baru menang walau time lebih pagi");
}
{
  // Tanggal sama -> tie-break by time, lebih malam (lebih baru) menang.
  const a = { date: "2026-08-10", time: "14:30" };
  const b = { date: "2026-08-10", time: "09:00" };
  assertEqual(calc.compareTxDateTime(a, b) < 0, true, "compareTxDateTime: tanggal sama, time lebih besar (lebih baru) menang");
  assertEqual(calc.compareTxDateTime(b, a) > 0, true, "compareTxDateTime: simetris (b vs a kebalikannya)");
}
{
  // Transaksi tanpa `time` (data lama) fallback ke 00:01 -> KALAH dari transaksi hari yang
  // sama yang punya time beneran (biar entry baru ga ketiban ke bawah data lama yang belum
  // di-migrasi).
  const noTime = { date: "2026-08-10" };
  const withTime = { date: "2026-08-10", time: "07:00" };
  assertEqual(calc.compareTxDateTime(withTime, noTime) < 0, true, "compareTxDateTime: entry ber-time (07:00) menang dari entry tanpa time (fallback 00:01)");
}
{
  // Sort array desc (terbaru dulu) end-to-end.
  const list = [
    { id: "old-no-time", date: "2026-08-09" },
    { id: "aug10-morning", date: "2026-08-10", time: "07:00" },
    { id: "aug10-evening", date: "2026-08-10", time: "20:15" },
    { id: "aug11", date: "2026-08-11", time: "00:01" },
  ];
  const sorted = list.slice().sort(calc.compareTxDateTime).map((t) => t.id);
  assertEqual(sorted.join(","), "aug11,aug10-evening,aug10-morning,old-no-time", "compareTxDateTime: sort desc end-to-end (tanggal dulu, time tie-break, no-time paling bawah)");
}

// ================= Transfer lintas mata uang (`toAmount`) =================
{
  // IDR -> USD: akun sumber didebit `amount` (IDR), akun tujuan dikredit `toAmount` (USD) — BUKAN
  // `amount` mentah (yang bikin akun USD dapet 1.500.000 "dollar" kayak bug lama).
  const s = makeState();
  s.transactions = [
    { type: "transfer", amount: 1_500_000, toAmount: 100, fxRate: 15000, accountId: "acc_idr", toAccountId: "acc_usd", month: "2026-01", date: "2026-01-05" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.acc_idr, 1_000_000 - 1_500_000, "fx transfer: sumber IDR didebit amount");
  assertEqual(bal.acc_usd, 100 + 100, "fx transfer: tujuan USD dikredit toAmount, bukan amount");
  // Net worth kekal (kurs 15000 = fxRate): -1.5jt IDR + 100 USD * 15000 = 0 perubahan.
  assertEqual(calc.totalCashIDR(s), 1_000_000 + 500_000 + 200 * 15000 - 1_500_000, "fx transfer: total cash IDR konsisten");
}
{
  // Tanpa toAmount (transfer se-currency / data lama) → perilaku lama: tujuan dikredit amount.
  const s = makeState();
  s.transactions = [
    { type: "transfer", amount: 100_000, accountId: "acc_idr", toAccountId: "acc_idr2", month: "2026-01", date: "2026-01-05" },
    { type: "transfer", amount: 50_000, toAmount: null, accountId: "acc_idr", toAccountId: "acc_idr2", month: "2026-01", date: "2026-01-06" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.acc_idr2, 500_000 + 150_000, "transfer tanpa toAmount (atau null): tujuan dikredit amount apa adanya");
}

// ================= Piutang (receivable) =================
{
  const s = makeState();
  s.assets = [
    { id: "r1", type: "receivable", name: "Pinjaman Budi", debtorName: "Budi", dueDate: "2026-03-01", qtyless: true, quantity: 1, manualPrice: 2_000_000, avgBuyPrice: 3_000_000, currency: "IDR" },
    { id: "r2", type: "receivable", name: "Pinjaman Ani", debtorName: "Ani", qtyless: true, quantity: 1, manualPrice: 50, avgBuyPrice: 50, currency: "USD" },
    { id: "g1", type: "gold", symbol: "EMAS", quantity: 1, avgBuyPrice: 1_000_000, manualPrice: 1_100_000, currency: "IDR" },
  ];
  assertEqual(calc.receivableLocalValue(s.assets[0]), 2_000_000, "receivable: nilai = sisa piutang (manualPrice)");
  assertEqual(calc.assetValueIDR(s, s.assets[0], "2026-01"), 2_000_000, "receivable: assetValueIDR = sisa piutang");
  assertEqual(calc.assetCostIDR(s, s.assets[0]), 2_000_000, "receivable: cost = value (P&L selalu 0, bukan value - total dipinjamkan)");
  assertEqual(calc.assetValueIDR(s, s.assets[1], "2026-01"), 50 * 15000, "receivable USD: dikonversi kurs");
  assertEqual(calc.totalReceivablesIDR(s), 2_000_000 + 750_000, "totalReceivablesIDR: cuma tipe receivable");
  assertEqual(calc.totalAssetsIDR(s, "2026-01"), 2_750_000 + 1_100_000, "totalAssetsIDR TETAP termasuk piutang (pola sama CAPEX)");
  const cash = calc.totalCashIDR(s);
  // Default (setting kosong) = include.
  assertEqual(calc.netWorthIDR(s, "2026-01"), cash + 2_750_000 + 1_100_000, "netWorthIDR: default include piutang");
  s.settings.includeReceivablesInNetWorth = false;
  assertEqual(calc.netWorthIDR(s, "2026-01"), cash + 1_100_000, "netWorthIDR: toggle false → piutang di-exclude, emas tetap");
  s.settings.includeReceivablesInNetWorth = true;
  assertEqual(calc.netWorthIDR(s, "2026-01"), cash + 2_750_000 + 1_100_000, "netWorthIDR: toggle true → include");
  // Sisa piutang negatif (data korup) di-clamp 0.
  assertEqual(calc.receivableLocalValue({ type: "receivable", manualPrice: -5 }), 0, "receivable: nilai negatif di-clamp 0");
  // Arsip (ditutup / write-off) → nilai 0, berhenti dihitung di total & net worth.
  s.assets[0].isArchived = true;
  assertEqual(calc.receivableLocalValue(s.assets[0]), 0, "receivable arsip: nilai 0");
  assertEqual(calc.totalReceivablesIDR(s), 750_000, "receivable arsip: ga ikut totalReceivablesIDR");
  assertEqual(calc.netWorthIDR(s, "2026-01"), cash + 750_000 + 1_100_000, "receivable arsip: ga ikut net worth");
}
{
  // netWorthFromParts: receivables pola sama capex, default include.
  const parts = { cash: 1000, assets: 800, capex: 200, receivables: 300, goalSavings: 100, debt: 50 };
  assertEqual(calc.netWorthFromParts(parts, true), 1000 + 800 + 100 - 50, "netWorthFromParts: includeReceivables default true");
  assertEqual(calc.netWorthFromParts(parts, true, false), 1000 + 800 + 100 - 50 - 300, "netWorthFromParts: exclude receivables");
  assertEqual(calc.netWorthFromParts(parts, false, false), 1000 + 800 + 100 - 50 - 200 - 300, "netWorthFromParts: exclude capex DAN receivables");
  assertEqual(calc.netWorthFromParts({ cash: 1000, assets: 800, capex: 200, goalSavings: 100, debt: 50 }, false, false), 1650, "netWorthFromParts: receivables undefined (snapshot lama) → 0");
}
{
  // snapshotNetWorth: snapshot baru punya totalReceivables; lama ga punya → ga ngefek.
  const snapNew = { totalCash: 1000, totalAssets: 800, totalCapex: 0, totalReceivables: 300, totalGoalSavings: 0, totalDebt: 0, netWorth: 1800 };
  assertEqual(calc.snapshotNetWorth(snapNew, false), 1800, "snapshotNetWorth: default include piutang");
  assertEqual(calc.snapshotNetWorth(snapNew, false, false), 1500, "snapshotNetWorth: exclude piutang");
  const snapOld = { totalCash: 1000, totalAssets: 800, totalGoalSavings: 0, totalDebt: 0, netWorth: 1800 };
  assertEqual(calc.snapshotNetWorth(snapOld, false, false), 1800, "snapshotNetWorth: snapshot lama tanpa totalReceivables → flag ga ngefek");
}
{
  // netWorthComposition: piutang baris terpisah, `assets` exclude capex + receivables, sum = total.
  const prev = { cash: 5_000_000, assets: 2_000_000, capex: 500_000, receivables: 0, goalSavings: 0, debt: 0 };
  const curr = { cash: 3_000_000, assets: 4_200_000, capex: 450_000, receivables: 2_000_000, goalSavings: 0, debt: 0 };
  const comp = calc.netWorthComposition(prev, curr, false, true);
  assertEqual(comp.receivables, 2_000_000, "composition: Δ piutang baris sendiri");
  assertEqual(comp.assets, (4_200_000 - 450_000 - 2_000_000) - (2_000_000 - 500_000), "composition: Δ assets exclude capex DAN piutang");
  assertEqual(comp.cash + comp.assets + comp.receivables + comp.goalSavings + comp.debt, comp.total, "composition: Σ (tanpa capex, dengan piutang) === total");
  const compEx = calc.netWorthComposition(prev, curr, false, false);
  assertEqual(compEx.cash + compEx.assets + compEx.goalSavings + compEx.debt, compEx.total, "composition: Σ (tanpa capex, tanpa piutang) === total");
  assertEqual(compEx.total, comp.total - 2_000_000, "composition: exclude piutang → total beda persis Δ piutang");
}

// ================= JHT: saldo manual, tanpa harga beli, P&L 0 =================
{
  const s = makeState();
  s.assets = [{ id: "j1", type: "jht", name: "JHT", quantity: 1, avgBuyPrice: 0, manualPrice: 12_500_000, currency: "IDR" }];
  assertEqual(calc.assetValueIDR(s, s.assets[0], "2026-10"), 12_500_000, "jht: nilai = manualPrice (saldo total)");
  assertEqual(calc.assetCostIDR(s, s.assets[0]), 12_500_000, "jht: cost = value → P&L 0 (saldo bukan gain)");
  assertEqual(calc.assetValueIDR(s, { ...s.assets[0], quantity: 7 }, "2026-10"), 12_500_000, "jht: quantity diabaikan");
  assertEqual(calc.totalAssetsIDR(s, "2026-10"), 12_500_000, "jht: ikut totalAssetsIDR");
  // JHT = Fixed Asset → ikut toggle includeCapexInNetWorth (default OFF → di luar net worth).
  assertEqual(calc.netWorthIDR(s, "2026-10"), calc.totalCashIDR(s), "jht: default (toggle FA off) DI LUAR net worth");
  s.settings.includeCapexInNetWorth = true;
  assertEqual(calc.netWorthIDR(s, "2026-10"), calc.totalCashIDR(s) + 12_500_000, "jht: toggle FA on → ikut net worth");
  assertEqual(calc.totalFixedAssetsIDR(s, "2026-10"), 12_500_000, "totalFixedAssetsIDR: jht termasuk");
  assertEqual(calc.totalInvestAssetsIDR(s, "2026-10"), 0, "totalInvestAssetsIDR: jht bukan invest");
  // Dicairkan penuh (redeemed) → nilai 0, dokumen tetap.
  assertEqual(calc.jhtLocalValue({ ...s.assets[0], redeemed: true }), 0, "jht: redeemed → nilai 0");
  assertEqual(calc.capexLocalValue(s, { type: "capex", avgBuyPrice: 5_000_000, depreciationPctMonth: 0.02, purchaseDate: "2026-01-01", redeemed: true }, "2026-10"), 0, "capex: dijual (redeemed) → nilai 0");
}
{
  // Klasifikasi Invest vs FA: capex+jht = FA, receivable bukan dua-duanya, sisanya invest.
  const s = makeState();
  s.assets = [
    { id: "c", type: "capex", avgBuyPrice: 1_000_000, depreciationPctMonth: 0, purchaseDate: "2026-01-01", quantity: 1, currency: "IDR" },
    { id: "j", type: "jht", manualPrice: 500_000, quantity: 1, currency: "IDR" },
    { id: "b", type: "bond", principal: 2_000_000, quantity: 1, currency: "IDR" },
    { id: "g", type: "gold", quantity: 1, manualPrice: 300_000, avgBuyPrice: 300_000, currency: "IDR" },
    { id: "r", type: "receivable", qtyless: true, quantity: 1, manualPrice: 100_000, avgBuyPrice: 100_000, currency: "IDR" },
  ];
  assertEqual(calc.totalFixedAssetsIDR(s, "2026-06"), 1_500_000, "FA = capex + jht");
  assertEqual(calc.totalInvestAssetsIDR(s, "2026-06"), 2_300_000, "Invest = bond + gold (bukan FA, bukan claim)");
  assertEqual(calc.totalFixedAssetsIDR(s, "2026-06") + calc.totalInvestAssetsIDR(s, "2026-06") + calc.totalReceivablesIDR(s), calc.totalAssetsIDR(s, "2026-06"), "FA + Invest + Claim = totalAssetsIDR");
  // Toggle FA off: net worth exclude capex DAN jht sekaligus.
  assertEqual(calc.netWorthIDR(s, "2026-06"), calc.totalCashIDR(s) + 2_300_000 + 100_000, "toggle FA off → capex & jht sama-sama di luar net worth");
  // netWorthFromParts: fixedAssets diutamakan, fallback capex kalau ga ada (snapshot lama).
  assertEqual(calc.netWorthFromParts({ cash: 100, assets: 50, capex: 10, fixedAssets: 20 }, false), 130, "netWorthFromParts: pakai fixedAssets kalau ada");
  assertEqual(calc.netWorthFromParts({ cash: 100, assets: 50, capex: 10 }, false), 140, "netWorthFromParts: fallback capex kalau fixedAssets ga ada");
  const comp = calc.netWorthComposition({ cash: 0, assets: 100, capex: 10, fixedAssets: 30 }, { cash: 0, assets: 150, capex: 10, fixedAssets: 60 }, true);
  assertEqual(comp.fixedAssets, 30, "composition: Δ fixedAssets");
  assertEqual(comp.assets, 20, "composition: Δ assets exclude FA (bukan cuma capex)");
  assertEqual(comp.cash + comp.assets + comp.fixedAssets + comp.goalSavings + comp.debt, comp.total, "composition: Σ === total (basis + FA)");
}

// ================= Hutang v2: borrow transaction, archive, debtTxDelta =================
{
  const s = makeState();
  s.debts = [
    { id: "d1", name: "KTA", totalOutstanding: 5_000_000 },
    { id: "d2", name: "Lama", totalOutstanding: 2_000_000, isArchived: true },
  ];
  s.transactions = [
    { type: "transfer", amount: 5_000_000, accountId: "acc_idr", debtId: "d1", debtDir: "borrow", month: "2026-01", date: "2026-01-05" },
    { type: "expense", amount: 500_000, accountId: "acc_idr", categoryId: "cat_cicilan", debtId: "d1", month: "2026-02", date: "2026-02-05" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.acc_idr, 1_000_000 + 5_000_000 - 500_000, "debt borrow: akun dikredit pinjaman, pembayaran (expense) didebit");
  assertEqual(calc.monthSummary(s, "2026-01").income, 0, "debt borrow: transfer, BUKAN income");
  assertEqual(calc.debtTxDelta(s.transactions[0]), 5_000_000, "debtTxDelta: borrow = +amount");
  assertEqual(calc.debtTxDelta(s.transactions[1]), -500_000, "debtTxDelta: pembayaran (debtDir kosong) = -amount");
  assertEqual(calc.isDebtBorrow({ debtId: "d1" }), false, "isDebtBorrow: data lama tanpa debtDir = pembayaran");
  assertEqual(calc.debtOutstanding(s.debts[1]), 0, "debtOutstanding: hutang arsip = 0");
  assertEqual(calc.activeDebts(s).length, 1, "activeDebts: arsip ga ikut");
  assertEqual(calc.totalDebtIDR(s), 5_000_000, "totalDebtIDR: hutang arsip ga ikut");
}
{
  // Cicilan kartu kredit: debt ber-creditAccountId — pembelian = expense di akun CC (motong
  // limit), outstanding ga dobel ke totalDebtIDR, transaksi "purchase" ga nyentuh outstanding.
  const s = makeState();
  s.accounts.push({ id: "cc", type: "credit", currency: "IDR", initialBalance: 0, creditLimit: 10_000_000, isArchived: false });
  s.debts = [{ id: "d1", name: "HP cicilan 12x", totalOutstanding: 6_000_000, monthlyInstalment: 500_000, remainingMonths: 12, creditAccountId: "cc" }];
  s.transactions = [
    { type: "expense", amount: 6_000_000, accountId: "cc", categoryId: "cat_belanja", debtId: "d1", debtDir: "purchase", month: "2026-10", date: "2026-10-05" },
    { type: "transfer", amount: 500_000, accountId: "acc_idr", toAccountId: "cc", debtId: "d1", month: "2026-11", date: "2026-11-05" },
  ];
  const bal = calc.accountBalances(s);
  assertEqual(bal.cc, -6_000_000 + 500_000, "cc installment: saldo CC = −pembelian + cicilan dibayar");
  assertEqual(calc.creditUsed(s.accounts[3], bal), 5_500_000, "cc installment: limit terpakai = sisa tagihan CC");
  assertEqual(calc.debtTxKind(s.transactions[0]), "purchase", "debtTxKind: purchase");
  assertEqual(calc.debtTxDelta(s.transactions[0]), 0, "debtTxDelta: purchase ga nyentuh outstanding");
  assertEqual(calc.isDebtPayment(s.transactions[1]), true, "transfer cash→CC ber-debtId = payment");
  assertEqual(calc.debtTxDelta(s.transactions[1]), -500_000, "debtTxDelta: payment = −amount");
  assertEqual(calc.isCreditDebt(s.debts[0]), true, "isCreditDebt");
  // totalDebtIDR = CC saja (5.5jt), outstanding cicilan 6jt TIDAK dijumlah lagi.
  assertEqual(calc.totalDebtIDR(s), 5_500_000, "totalDebtIDR: cicilan CC ga dobel (cuma lewat saldo CC)");
  assertEqual(calc.monthSummary(s, "2026-11").expense, 0, "bayar cicilan CC = transfer, bukan expense bulan itu");
  assertEqual(calc.monthSummary(s, "2026-10").expense, 6_000_000, "pembelian pakai CC = expense bulan pembelian");
}

// ================= compareSortOrder (urutan manual drag) =================
{
  const list = [
    { id: "no1" }, { id: "b", sortOrder: 1 }, { id: "no2" }, { id: "a", sortOrder: 0 }, { id: "c", sortOrder: 2 },
  ];
  const sorted = list.slice().sort(calc.compareSortOrder).map((x) => x.id);
  assertEqual(sorted.join(","), "a,b,c,no1,no2", "compareSortOrder: ber-sortOrder dulu (asc), tanpa sortOrder di bawah dengan urutan asli");
}

// ================= accountBalances: assetDir "redeem" = dana MASUK =================
// Cairkan pokok bond / jual CAPEX / cairkan JHT penuh: akun DIKREDIT (dulu jatuh ke cabang
// transfer biasa dan malah didebit).
{
  const s = makeState();
  s.accounts = [{ id: "acc", name: "Bank", currency: "IDR", type: "bank", initialBalance: 1000 }];
  s.assets = [{ id: "b1", type: "bond", principal: 500, currency: "IDR", redeemed: true }];
  s.transactions = [
    { type: "transfer", amount: 500, accountId: "acc", toAccountId: null, assetId: "b1", assetDir: "redeem", month: "2026-03", date: "2026-03-01" },
  ];
  assertEqual(calc.accountBalances(s).acc, 1500, "accountBalances: redeem ngredit akun (bukan debit)");
  assertEqual(calc.totalCashIDR(s), 1500, "totalCashIDR: ikut naik abis redeem");
}

// ================= Label asset (assetTitle) =================
{
  assertEqual(calc.assetTitle({ symbol: "ADRO", name: "" }), "ADRO", "assetTitle: tanpa label = symbol doang");
  assertEqual(calc.assetTitle({ symbol: "ADRO", label: " Stockbit " }), "ADRO · Stockbit", "assetTitle: label ditempel (di-trim)");
  assertEqual(calc.assetTitle({ symbol: "BBCA", name: "Bank Central Asia", label: "Pluang" }, true), "Bank Central Asia · Pluang", "assetTitle: preferName pakai nama dulu");
  assertEqual(calc.assetTitle({ symbol: "", name: "Laptop" }), "Laptop", "assetTitle: fallback ke name");
  assertEqual(calc.assetTitle(null), "?", "assetTitle: asset null ga meledak");
}

// ================= Kategori otomatis TradingView (tvCategory) =================
{
  assertEqual(calc.tvCategory("Finance", "Major Banks"), "Bank", "tvCategory: Major Banks = Bank");
  assertEqual(calc.tvCategory("Finance", "Regional Banks"), "Bank", "tvCategory: Regional Banks = Bank");
  assertEqual(calc.tvCategory("Energy Minerals", "Coal"), "Batubara", "tvCategory: Coal = Batubara");
  assertEqual(calc.tvCategory("Finance", "Real Estate Development"), "Properti", "tvCategory: real estate = Properti");
  assertEqual(calc.tvCategory("Communications", "Wireless Telecommunications"), "Telekomunikasi", "tvCategory: sektor diterjemahin");
  assertEqual(calc.tvCategory("Sektor Baru", "Apa Aja"), "Sektor Baru", "tvCategory: sektor ga dikenal dibalikin apa adanya");
  assertEqual(calc.tvCategory("", ""), "", "tvCategory: kosong = kosong");
}

// ================= Alokasi (allocationFromItems / investAllocation) =================
{
  const a = calc.allocationFromItems([
    { type: "stock_id", category: "Bank", valueIDR: 600 },
    { type: "stock_id", category: " bank ", valueIDR: 100 },   // beda huruf/spasi = kategori yang sama
    { type: "stock_id", category: "Batubara", valueIDR: 300 },
    { type: "mutual_fund", category: "", valueIDR: 1000 },
    { type: "crypto", category: "x", valueIDR: 0 },            // nilai 0 dibuang
  ]);
  assertEqual(a.total, 2000, "alokasi: total");
  assertEqual(a.types.length, 2, "alokasi: tipe bernilai 0 ga ikut");
  assertEqual(a.types.map((t) => `${t.type}:${t.pct}`).join(","), "stock_id:50,mutual_fund:50", "alokasi: % tipe dari total");
  const st = a.types.find((t) => t.type === "stock_id");
  assertEqual(st.categories.map((c) => `${c.name}:${c.valueIDR}:${c.pct}:${c.pctOfTotal}:${c.count}`).join(","), "Bank:700:70:35:2,Batubara:300:30:15:1", "alokasi: kategori digabung case-insensitive, % dari tipe & dari total");
  assertEqual(a.types.find((t) => t.type === "mutual_fund").categories[0].name, "", "alokasi: tanpa kategori = nama kosong");
  assertEqual(calc.allocationFromItems([]).total, 0, "alokasi: kosong aman");

  const s = makeState();
  s.assets = [
    { id: "a1", type: "stock_id", symbol: "ADRO", label: "Pluang", category: "Batubara", quantity: 10, manualPrice: 2000, avgBuyPrice: 2000, currency: "IDR" },
    { id: "a2", type: "stock_id", symbol: "ADRO", label: "Stockbit", category: "Batubara", quantity: 5, manualPrice: 2000, avgBuyPrice: 2000, currency: "IDR" },
    { id: "a3", type: "stock_id", symbol: "BBCA", category: "Bank", quantity: 1, manualPrice: 7000, avgBuyPrice: 7000, currency: "IDR" },
    { id: "a4", type: "jht", name: "JHT", quantity: 1, manualPrice: 9_000_000, currency: "IDR" },
    { id: "a5", type: "receivable", name: "Claim", quantity: 1, manualPrice: 500_000, avgBuyPrice: 500_000, currency: "IDR", qtyless: true },
  ];
  const inv = calc.investAllocation(s, "2026-12");
  assertEqual(inv.types.length, 1, "investAllocation: FA & claim ga ikut");
  assertEqual(inv.total, calc.totalInvestAssetsIDR(s, "2026-12"), "investAllocation: total = totalInvestAssetsIDR");
  assertEqual(inv.types[0].categories[0].name + ":" + inv.types[0].categories[0].count, "Batubara:2", "investAllocation: dua asset ber-symbol sama (beda label) digabung di kategorinya");
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

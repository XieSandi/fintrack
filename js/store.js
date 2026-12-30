// Central state + realtime Firestore listeners.
// Views subscribe via store.on(fn) dan di-rerender saat data berubah.
// Kalkulasi murni (accountBalances, netWorthIDR, dll) diekstrak ke js/calc.js (TASK-7) —
// file ini cuma wrapper tipis yang manggil calc.js dengan `state` global. calc.js sendiri
// TIDAK import Firebase, jadi bisa di-test lewat `node tests/calc.test.mjs` tanpa app.
import {
  db, collection, doc, onSnapshot, query, orderBy,
} from "./firebase.js";
import { currentMonth, todayStr } from "./utils.js";
import * as calc from "./calc.js";

export const state = {
  uid: null,
  ready: false,          // semua listener pertama sudah emit
  loadError: null,       // pesan error listener (permission/jaringan) — app.js nampilin, bukan nyangkut "Memuat data..."
  month: currentMonth(), // bulan aktif untuk view Transaksi & Budget
  accounts: [],
  categories: [],
  transactions: [],      // SEMUA transaksi (single user → aman; cached lokal)
  budgets: [],           // semua budget docs
  assets: [],
  debts: [],
  goals: [],
  recurring: [],
  snapshots: [],
  settings: {},
  usdIdr: null,          // { rate, date, source }
};

const listeners = new Set();
export const on = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((fn) => fn());

let unsubs = [];
const pending = new Set();

export function startListeners(uid) {
  stopListeners();
  state.uid = uid;
  state.ready = false;
  state.loadError = null;
  pending.clear();

  const col = (name) => collection(db, "users", uid, name);
  // Listener gagal (rules/permission, dll): `ready` SENGAJA tetap false — data yang kebaca cuma
  // sebagian, jangan sampai snapshot/kalkulasi jalan di atasnya. Cukup surface error-nya ke UI.
  const onListenerError = (key, err) => {
    console.error(`[listener:${key}]`, err);
    state.loadError = err?.code || err?.message || "unknown";
    emit();
  };
  const track = (key, q, mapFn) => {
    pending.add(key);
    const unsub = onSnapshot(q, (snap) => {
      state[key] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (mapFn) mapFn(snap);
      pending.delete(key);
      if (pending.size === 0) state.ready = true;
      emit();
    }, (err) => onListenerError(key, err));
    unsubs.push(unsub);
  };

  // Urutan manual (sortOrder) — lihat calc.js compareSortOrder; sort in-place abis snapshot ke-assign.
  track("accounts", query(col("accounts")), () => { state.accounts.sort(calc.compareSortOrder); });
  track("categories", query(col("categories")));
  // orderBy("date","desc") dari Firestore doang ga cukup buat urutan final (ga tau soal `time`,
  // dan sengaja ga di-orderBy dua field biar dokumen lama tanpa `time` ga ke-exclude query
  // Firestore — field yang di-orderBy tapi ga ada di dokumen bikin dokumen itu HILANG dari
  // hasil). Re-sort di client pakai compareTxDateTime() (calc.js, TASK-5) buat tie-break by time
  // dalam tanggal yang sama, fallback 00:01 buat yang belum punya `time`.
  track("transactions", query(col("transactions"), orderBy("date", "desc")), () => {
    state.transactions.sort(calc.compareTxDateTime);
  });
  track("budgets", query(col("budgets")));
  track("assets", query(col("assets")));
  track("debts", query(col("debts")));
  track("goals", query(col("goals")), () => { state.goals.sort(calc.compareSortOrder); });
  track("recurring", query(col("recurring")));
  track("snapshots", query(col("snapshots"), orderBy("__name__")));

  pending.add("settings");
  const unsubSet = onSnapshot(doc(db, "users", uid, "settings", "main"), (snap) => {
    state.settings = snap.exists() ? snap.data() : {};
    pending.delete("settings");
    if (pending.size === 0) state.ready = true;
    emit();
  }, (err) => onListenerError("settings", err));
  unsubs.push(unsubSet);
}

export function stopListeners() {
  unsubs.forEach((u) => u());
  unsubs = [];
}

export const setMonth = (m) => { state.month = m; emit(); };
export const setKurs = (k) => { state.usdIdr = k; emit(); };

// ================= Derived (wrapper tipis ke js/calc.js, lihat file itu) =================

export const activeAccounts = () => calc.activeAccounts(state);
export const catById = (id) => calc.catById(state, id);
export const acctById = (id) => calc.acctById(state, id);
export const effectiveRate = () => calc.effectiveRate(state);
export const accountBalances = () => calc.accountBalances(state);
export const totalCashIDR = () => calc.totalCashIDR(state);
export const isCreditAccount = (acct) => calc.isCreditAccount(acct);
export const creditUsed = (acct, balances) => calc.creditUsed(acct, balances);
export const creditRemaining = (acct, balances) => calc.creditRemaining(acct, balances);
export const totalCreditDebtIDR = () => calc.totalCreditDebtIDR(state);
export const assetValueIDR = (a) => calc.assetValueIDR(state, a, currentMonth());
export const assetCostIDR = (a) => calc.assetCostIDR(state, a);
export const capexLocalValue = (a) => calc.capexLocalValue(state, a, currentMonth());
export const bondLocalValue = (a) => calc.bondLocalValue(a);
export const bondNextCouponHint = (a) => calc.bondNextCouponHint(a, todayStr());
export const totalAssetsIDR = () => calc.totalAssetsIDR(state, currentMonth());
export const totalCapexIDR = () => calc.totalCapexIDR(state, currentMonth());
export const totalFixedAssetsIDR = () => calc.totalFixedAssetsIDR(state, currentMonth());
export const totalInvestAssetsIDR = () => calc.totalInvestAssetsIDR(state, currentMonth());
export const isFixedAsset = (a) => calc.isFixedAsset(a);
export const isInvestAsset = (a) => calc.isInvestAsset(a);
export const assetTitle = (a, preferName) => calc.assetTitle(a, preferName);
export const tvCategory = (sector, industry) => calc.tvCategory(sector, industry);
export const allocationFromItems = (items) => calc.allocationFromItems(items);
export const investAllocation = () => calc.investAllocation(state, currentMonth());
export const includeFixedAssetsSetting = () => calc.includeFixedAssetsSetting(state);
export const isReceivable = (a) => calc.isReceivable(a);
export const receivableLocalValue = (a) => calc.receivableLocalValue(a);
export const totalReceivablesIDR = () => calc.totalReceivablesIDR(state);
export const includeReceivablesSetting = () => calc.includeReceivablesSetting(state);
export const totalDebtIDR = () => calc.totalDebtIDR(state);
export const isDebtBorrow = (t) => calc.isDebtBorrow(t);
export const isDebtPayment = (t) => calc.isDebtPayment(t);
export const debtTxKind = (t) => calc.debtTxKind(t);
export const isCreditDebt = (d) => calc.isCreditDebt(d);
export const debtTxDelta = (t) => calc.debtTxDelta(t);
export const debtOutstanding = (d) => calc.debtOutstanding(d);
export const activeDebts = () => calc.activeDebts(state);
export const activeGoals = () => calc.activeGoals(state);
export const goalSavedIDR = (goalId) => calc.goalSavedIDR(state, goalId);
export const totalGoalSavingsIDR = () => calc.totalGoalSavingsIDR(state);
export const goalLinkedAssetsValueIDR = (goalId) => calc.goalLinkedAssetsValueIDR(state, goalId, currentMonth());
export const goalProgressIDR = (goalId) => calc.goalProgressIDR(state, goalId, currentMonth());
export const netWorthIDR = () => calc.netWorthIDR(state, currentMonth());
export const netWorthFromParts = (parts, includeCapex, includeReceivables) => calc.netWorthFromParts(parts, includeCapex, includeReceivables);
export const snapshotNetWorth = (s, includeCapex, includeReceivables) => calc.snapshotNetWorth(s, includeCapex, includeReceivables);
export const netWorthComposition = (prevParts, currParts, includeCapex, includeReceivables) => calc.netWorthComposition(prevParts, currParts, includeCapex, includeReceivables);
export const milestoneProgress = () => calc.milestoneProgress(state, currentMonth());
export const monthSummary = (month) => calc.monthSummary(state, month);
export const spentByCategory = (month) => calc.spentByCategory(state, month);
export const budgetsOfMonth = (month) => calc.budgetsOfMonth(state, month);
export const rangeSummary = (fromDate, toDate) => calc.rangeSummary(state, fromDate, toDate);
export const recentAvgSurplus = (nowMonth, count) => calc.recentAvgSurplus(state, nowMonth, count);
export const monthsBetween = (fromYM, toYM) => calc.monthsBetween(fromYM, toYM);
// projectSeries ga butuh `state` (murni matematika) tapi tetap di-wrap di sini — SEMUA view lain
// import derived data lewat store.js, bukan langsung ke calc.js (lihat import list di file-file
// views/); dipertahankan biar wealth.js ga perlu import dari dua sumber beda buat satu fitur.
export const projectSeries = (opts) => calc.projectSeries(opts);

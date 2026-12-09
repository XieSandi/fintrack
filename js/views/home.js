import {
  state, activeAccounts, activeGoals, accountBalances, totalCashIDR,
  netWorthIDR, rangeSummary, catById, acctById, effectiveRate, budgetsOfMonth,
  spentByCategory, milestoneProgress,
} from "../store.js";
import {
  fmtIDR, fmtMoney, escapeHtml, dateLabel, currentMonth, todayStr, toDateStr, monthLabel,
  isBlurred, setBlurred, openSheet, closeSheet, sheetHead, toast, milestonePaceLine,
} from "../utils.js";
import { openTxSheet } from "../tx-sheet.js";
import { openTopupSheet, openWithdrawSheet, goalDisplayStats } from "./goals.js";
import { openAssetBuySheet, openAssetSellSheet, openBondRedeemSheet, openDebtBorrowSheet, openFixedAssetSellSheet, openDebtCcTxSheet } from "./wealth.js";

// Filter periode Home — persist selama sesi (module-level, bukan di store global)
const period = { mode: "month", from: null, to: null };

// Toggle "include assets" di card Total Balance — persist per device
const INCLUDE_ASSETS_KEY = "fintrack_home_include_assets";
let includeAssets = localStorage.getItem(INCLUDE_ASSETS_KEY) === "1";

const PERIOD_LABELS = { day: "Hari", week: "Minggu", month: "Bulan", year: "Tahun" };

function shortDate(iso) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

function periodRange() {
  const today = new Date();
  if (period.mode === "day") { const s = toDateStr(today); return { from: s, to: s }; }
  if (period.mode === "week") {
    const day = today.getDay(); // 0=Min..6=Sab
    const diffToMon = day === 0 ? -6 : 1 - day;
    const mon = new Date(today); mon.setDate(today.getDate() + diffToMon);
    const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    return { from: toDateStr(mon), to: toDateStr(sun) };
  }
  if (period.mode === "year") {
    return { from: `${today.getFullYear()}-01-01`, to: `${today.getFullYear()}-12-31` };
  }
  if (period.mode === "custom") {
    return { from: period.from || toDateStr(today), to: period.to || toDateStr(today) };
  }
  // month (default)
  const first = new Date(today.getFullYear(), today.getMonth(), 1);
  const last = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  return { from: toDateStr(first), to: toDateStr(last) };
}

function periodRangeLabel(from, to) {
  if (period.mode === "day") return "Hari ini";
  if (period.mode === "month") return monthLabel(from.slice(0, 7));
  if (period.mode === "year") return from.slice(0, 4);
  return `${shortDate(from)} – ${shortDate(to)}`;
}

export function render(root) {
  const bal = accountBalances();
  const accounts = activeAccounts();
  // includeAssets ON = net worth beneran (cash + assets + goal savings − debt),
  // bukan cuma nambahin assets doang — kalau ga dikurangin debt, angkanya nge-gembung salah.
  const totalBalance = includeAssets ? netWorthIDR() : totalCashIDR();
  const { from, to } = periodRange();
  const sum = rangeSummary(from, to);
  const savingRate = sum.income > 0 ? ((sum.surplus / sum.income) * 100).toFixed(0) : null;
  const recent = state.transactions.slice(0, 3);
  // activeGoals() — goal yang diarsipkan (goals.js) ga nongol di preview Home, biar "declutter"
  // beneran kerasa (pola sama activeAccounts() dipakai di sini juga). Uangnya tetep kehitung
  // penuh di totalBalance di atas (netWorthIDR/totalCashIDR ga filter archived).
  // Urutan ngikut manual sort (sortOrder, store.js) — sama kayak #/goals, bukan by target lagi.
  const goals = activeGoals();
  const milestone = milestoneProgress();
  const paceLine = milestonePaceLine(milestone);

  root.innerHTML = `
    <div class="chart-tabs period-tabs">
      ${Object.entries(PERIOD_LABELS).map(([key, label]) => `
        <button data-period="${key}" class="${period.mode === key ? "active" : ""}">${label}</button>`).join("")}
      <button data-period="custom" class="${period.mode === "custom" ? "active" : ""}">📅 ${period.mode === "custom" ? periodRangeLabel(from, to) : "Custom"}</button>
    </div>

    <div class="networth-banner">
      <div class="nw-head">
        <div class="label">Total Balance</div>
        <div style="display:flex; gap:6px; align-items:center">
          <button class="asset-toggle ${includeAssets ? "active" : ""}" data-asset-toggle>+ Assets</button>
          <button class="blur-toggle" data-blur-toggle aria-label="${isBlurred() ? "Tampilkan" : "Sembunyikan"} saldo">${isBlurred() ? "🙈" : "👁️"}</button>
        </div>
      </div>
      <div class="big-amount" style="color:var(--blue)">${fmtIDR(totalBalance)}</div>
      <div class="sub" style="color:var(--muted2)">${periodRangeLabel(from, to)}</div>
      <div class="summary3" style="margin-top:14px">
        <div><div class="label">Income</div><div class="v" style="color:var(--green)">${fmtIDR(sum.income)}</div></div>
        <div><div class="label">Expense</div><div class="v" style="color:var(--red)">${fmtIDR(sum.expense)}</div></div>
        <div><div class="label">Surplus</div><div class="v" style="color:${sum.surplus >= 0 ? "var(--green)" : "var(--red)"}">${fmtIDR(sum.surplus)}</div>
        ${savingRate !== null ? `<div class="sub">saving rate ${savingRate}%</div>` : ""}</div>
      </div>
      ${milestone.hidden ? "" : `
      <div class="progress" style="margin-top:14px; height:6px">
        <div style="width:${milestone.achieved ? 100 : milestone.pct}%; background:${milestone.achieved ? "linear-gradient(90deg,#b08f57,#d9bc7f)" : "linear-gradient(90deg,#5f7fa3,#8bacd0)"}"></div>
      </div>
      <div class="sub" style="color:${milestone.achieved ? "#d9bc7f" : "var(--muted2)"}; margin-top:4px">${milestone.achieved
        ? `🏆 Tercapai! Net worth ${fmtIDR(milestone.nw)} ≥ target ${fmtIDR(milestone.target)}`
        : `🏆 Main Milestone: ${milestone.pct.toFixed(1)}% menuju ${fmtIDR(milestone.target)}`}</div>
      ${paceLine ? `<div class="sub" style="margin-top:2px">${escapeHtml(paceLine)}</div>` : ""}`}
    </div>

    <div class="card-title" style="margin:2px 2px 8px">Akun</div>
    <div class="acct-scroll">
      ${accounts.map((a) => `
        <div class="acct-card" style="border-top-color:${a.color || "#8bacd0"}">
          <div class="name">${escapeHtml(a.name)}</div>
          <div class="bal">${fmtMoney(bal[a.id] || 0, a.currency)}</div>
          <div class="cur">${a.currency}${a.currency === "USD" ? ` · ≈ ${fmtIDR((bal[a.id] || 0) * effectiveRate())}` : ""}</div>
        </div>`).join("")}
      ${accounts.length === 0 ? `<div class="empty" style="flex:1">Belum ada akun.</div>` : ""}
    </div>

    <div style="display:flex; justify-content:space-between; align-items:baseline; margin:2px 2px 8px">
      <span class="card-title" style="margin:0">🎯 Short Term Goals</span>
      <a href="#/goals" class="gear-link" style="font-size:11px">Kelola →</a>
    </div>
    <div class="budget-scroll" id="goal-slider"></div>

    <div style="display:flex; justify-content:space-between; align-items:baseline; margin:2px 2px 8px">
      <span class="card-title" style="margin:0">Budget bulan ini</span>
      <a href="#/budget" class="gear-link" style="font-size:11px">Kelola →</a>
    </div>
    <div class="budget-scroll" id="budget-slider"></div>

    <div style="display:flex; justify-content:space-between; align-items:baseline; margin:2px 2px 8px">
      <span class="card-title" style="margin:0">Transaksi Terakhir</span>
      ${recent.length > 0 ? `<a href="#/transactions" class="gear-link" style="font-size:11px">Lihat semua →</a>` : ""}
    </div>
    <div id="recent-list">
      ${recent.length === 0 ? `<div class="empty">Belum ada transaksi.</div>` : ""}
    </div>
  `;

  root.querySelector("[data-blur-toggle]").onclick = (e) => {
    const next = !isBlurred();
    setBlurred(next);
    e.currentTarget.textContent = next ? "🙈" : "👁️";
    e.currentTarget.setAttribute("aria-label", next ? "Tampilkan saldo" : "Sembunyikan saldo");
  };

  root.querySelector("[data-asset-toggle]").onclick = () => {
    includeAssets = !includeAssets;
    localStorage.setItem(INCLUDE_ASSETS_KEY, includeAssets ? "1" : "0");
    render(root);
  };

  root.querySelectorAll("[data-period]").forEach((btn) => {
    btn.onclick = () => {
      const key = btn.dataset.period;
      if (key === "custom") return openCustomRangeSheet(root);
      period.mode = key;
      render(root);
    };
  });

  const list = root.querySelector("#recent-list");
  recent.forEach((t) => list.appendChild(txRow(t)));

  // Goals slider
  const goalSlider = root.querySelector("#goal-slider");
  if (goals.length === 0) {
    // Beda pesan kalau semua goals-nya ada tapi diarsipkan (bukan "belum ada" sama sekali).
    const allArchived = state.goals.length > 0;
    goalSlider.innerHTML = `<div class="budget-mini" style="flex:1" onclick="location.hash='#/goals'">
      <div class="bm-name">${allArchived ? "Semua goals diarsipkan" : "Belum ada goals"}</div>
      <div class="bm-nums">${allArchived ? "Kelola di Goals →" : "Tap buat bikin target →"}</div>
    </div>`;
  } else {
    goals.forEach((g) => {
      // goalDisplayStats() (goals.js) SATU sumber stats goal — progress-nya udah termasuk nilai
      // asset ter-link. Ga ada status "Selesai" lagi (dihapus, lihat komentar di goals.js).
      // TASK-2 (2026-08): kalau ada linkedValue, kasih baris kecil "+ Rp Y aset" — biar preview
      // compact ini ga nampilin `progress` gabungan sendirian tanpa petunjuk kalau sebagian dari
      // situ bukan tunai (rincian lengkap tunai vs aset ada di #/goals, riwayat: DECISIONS.md).
      const { target, saved, linkedValue, progress, pct, cls } = goalDisplayStats(g);
      const div = document.createElement("div");
      div.className = "budget-mini";
      div.innerHTML = `
        <div class="bm-name">🎯 ${escapeHtml(g.name)}</div>
        <div class="progress"><div class="${cls}" style="width:${pct}%"></div></div>
        <div class="bm-nums">${fmtIDR(progress)} / ${fmtIDR(target)} <span style="color:${pct >= 100 ? "var(--green)" : "var(--muted)"}">· ${pct.toFixed(0)}%</span></div>
        ${linkedValue > 0 ? `<div class="bm-nums">tunai ${fmtIDR(saved)} + aset ${fmtIDR(linkedValue)}</div>` : ""}`;
      div.onclick = () => { location.hash = "#/goals"; };
      goalSlider.appendChild(div);
    });
  }

  // Budget slider
  const slider = root.querySelector("#budget-slider");
  const m = currentMonth();
  const budgets = budgetsOfMonth(m);
  const spent = spentByCategory(m);
  if (budgets.length === 0) {
    slider.innerHTML = `<div class="budget-mini" style="flex:1" onclick="location.hash='#/budget'">
      <div class="bm-name">Belum ada budget</div>
      <div class="bm-nums">Tap untuk set budget bulan ini →</div>
    </div>`;
  } else {
    budgets
      .slice()
      .sort((a, b) => (spent[b.categoryId] || 0) / (b.amount || 1) - (spent[a.categoryId] || 0) / (a.amount || 1))
      .forEach((b) => {
        const cat = catById(b.categoryId);
        const used = spent[b.categoryId] || 0;
        const pct = b.amount > 0 ? (used / b.amount) * 100 : 0;
        const cls = pct >= 100 ? "p-red" : pct >= 90 ? "p-yellow" : "p-green";
        const div = document.createElement("div");
        div.className = "budget-mini";
        div.innerHTML = `
          <div class="bm-name">${escapeHtml(cat?.icon || "📦")} ${escapeHtml(cat?.name || "?")}</div>
          <div class="progress"><div class="${cls}" style="width:${Math.min(pct, 100)}%"></div></div>
          <div class="bm-nums">${fmtIDR(used)} / ${fmtIDR(b.amount)}
            <span style="color:${pct >= 100 ? "var(--red)" : pct >= 90 ? "var(--yellow)" : "var(--muted)"}">· ${pct.toFixed(0)}%</span>
          </div>`;
        div.onclick = () => { location.hash = "#/budget"; };
        slider.appendChild(div);
      });
  }
}

function openCustomRangeSheet(root) {
  const today = todayStr();
  const el = openSheet(`
    ${sheetHead("Rentang Tanggal")}
    <label>Dari</label>
    <input id="p-from" type="date" value="${period.from || today}" max="${today}" />
    <label>Sampai</label>
    <input id="p-to" type="date" value="${period.to || today}" max="${today}" />
    <button id="p-apply" class="btn btn-primary btn-block" style="margin-top:18px">Terapkan</button>
  `);
  el.querySelector("[data-close]").onclick = closeSheet;
  el.querySelector("#p-apply").onclick = () => {
    const from = el.querySelector("#p-from").value;
    const to = el.querySelector("#p-to").value;
    if (!from || !to) return toast("Isi tanggal dari & sampai");
    if (from > to) return toast("Tanggal 'dari' harus sebelum 'sampai'");
    period.mode = "custom";
    period.from = from;
    period.to = to;
    closeSheet();
    render(root);
  };
}

// Guard entry point terpusat: transaksi ber-toGoalId/fromGoalId/assetId HARUS dibuka lewat
// sheet khususnya, jangan openTxSheet() generik (field-nya bakal ilang kalau ke-save ulang
// lewat situ). Dipakai txRow() DAN entry point lain yang bisa klik-buka transaksi (mis. sheet
// integritas data di Setting) — SATU tempat, jangan duplikasi guard ini lagi kalau nambah lagi.
// Kalau referensinya sendiri udah orphan (goal/asset udah kehapus duluan, lihat TASK-8), guard
// ini otomatis fallback ke openTxSheet() generik — itu udah benar: sheet khusus butuh objek
// goal/asset yang beneran ada buat dirender, jadi kalau udah ga ada, generik emang satu-satunya
// jalan buat user liat/benerin transaksinya manual.
// Transaksi ber-`assetId` yang asset-nya udah DIHAPUS lewat app (db.js deleteAssetKeepHistory())
// bawa `assetDeleted:true` + `assetSnapshot` — dipakai sebagai pseudo-asset biar sheet detail
// read-only (hapus doang, ga ada edit) tetap bisa dibuka & txRow tetap nampilin nama asset-nya.
function assetForTx(t) {
  const live = t.assetId ? state.assets.find((a) => a.id === t.assetId) : null;
  if (live) return live;
  if (t.assetDeleted && t.assetSnapshot) return { ...t.assetSnapshot, id: t.assetId, deleted: true };
  return null;
}

export function openTxDetail(t) {
  const goalId = t.toGoalId || t.fromGoalId;
  const goal = goalId ? state.goals.find((g) => g.id === goalId) : null;
  const asset = assetForTx(t);
  // Pinjaman masuk dari hutang (transfer ber-debtId + debtDir:"borrow") — sheet detail read-only
  // sendiri; openTxSheet() generik ga ngerti debtDir & cuma nulis debtId buat expense.
  const borrowDebt = t.debtId && t.debtDir === "borrow" ? state.debts.find((d) => d.id === t.debtId) : null;
  if (borrowDebt) return openDebtBorrowSheet(borrowDebt, t);
  // Cicilan kartu kredit: pembelian (expense di CC, debtDir "purchase") & pembayaran (transfer
  // cash→CC ber-debtId) → detail read-only; openTxSheet generik bakal ngilangin debtId/debtDir.
  const ccDebt = t.debtId && (t.debtDir === "purchase" || t.type === "transfer") ? state.debts.find((d) => d.id === t.debtId) : null;
  if (ccDebt) return openDebtCcTxSheet(ccDebt, t);
  // assetDir "redeem" (TASK-4, bond) — BEDA sheet dari beli/jual biasa (pencairan pokok, bukan
  // trade), lihat wealth.js openBondRedeemSheet().
  // Fixed asset (capex/jht): jual/cairkan (redeem = penuh, sell = JHT sebagian) → sheet sendiri.
  if (asset && (asset.type === "capex" || asset.type === "jht")) openFixedAssetSellSheet(asset, t);
  else if (asset && t.assetDir === "redeem") openBondRedeemSheet(asset, t);
  else if (asset) { t.assetDir === "sell" ? openAssetSellSheet(asset, t) : openAssetBuySheet(asset, t); }
  else if (goal && t.fromGoalId) openWithdrawSheet(goal, t);
  else if (goal) openTopupSheet(goal, t);
  else openTxSheet(t);
}

export function txRow(t) {
  const isWithdraw = !!t.fromGoalId;
  const goalId = t.toGoalId || t.fromGoalId;
  const goal = goalId ? state.goals.find((g) => g.id === goalId) : null;
  const asset = assetForTx(t);
  const isSell = t.assetDir === "sell";
  // "redeem" (TASK-4, bond) — pencairan pokok, BUKAN jual biasa (beda label/icon), tapi arah
  // arus kasnya SAMA kayak sell (asset -> akun, bukan akun -> asset kayak "buy").
  const isRedeem = t.assetDir === "redeem";
  const assetInflow = isSell || isRedeem;
  // Piutang (asset tipe `receivable`, lewat mesin qtyless): "buy" = kasih pinjaman, "sell" =
  // terima pembayaran — arah arus kas SAMA kayak beli/jual, cuma label/icon-nya beda.
  const isRecv = asset?.type === "receivable";
  const recvWho = asset?.debtorName || asset?.name || "?";
  // Pinjaman masuk dari hutang (borrow) — tampil kayak income (+ hijau), tipe data tetap transfer.
  const isBorrow = t.type === "transfer" && !!t.debtId && t.debtDir === "borrow";
  const borrowDebt = isBorrow ? state.debts.find((d) => d.id === t.debtId) : null;
  // Cicilan kartu kredit: pembayaran = transfer cash→CC ber-debtId (label "Bayar cicilan"),
  // pembelian = expense biasa di CC + badge "cicilan".
  const isCcPay = t.type === "transfer" && !!t.debtId && !isBorrow;
  const ccDebt = (isCcPay || t.debtDir === "purchase") ? state.debts.find((d) => d.id === t.debtId) : null;
  const cat = t.type === "transfer" ? null : catById(t.categoryId);
  const acct = acctById(t.accountId);
  const toAcct = t.toAccountId ? acctById(t.toAccountId) : null;
  const div = document.createElement("div");
  div.className = "tx-item";
  // Piutang: pembayaran masuk ditampilin kayak income (+, hijau), pinjaman keluar kayak expense
  // (−, merah) — TAMPILAN doang; tipe datanya tetap transfer (ga masuk Income/Expense cashflow,
  // lihat CLAUDE.md bullet `receivable`).
  const amtClass = isRecv ? (isSell ? "income" : "expense") : isBorrow ? "income" : t.type;
  const sign = amtClass === "expense" ? "−" : amtClass === "income" ? "+" : "⇄";
  div.innerHTML = `
    <div class="tx-ic">${asset ? (isRedeem ? "🏁" : isRecv ? "🤝" : "📈") : goal ? "🎯" : isBorrow ? "🏦" : t.type === "transfer" ? "🔁" : escapeHtml(cat?.icon || "📦")}</div>
    <div class="tx-main">
      <div class="tx-cat">${isBorrow
        ? `Pinjaman masuk: ${escapeHtml(borrowDebt?.name || "?")}`
        : isCcPay
        ? `Bayar cicilan: ${escapeHtml(ccDebt?.name || "?")}`
        : asset
        ? isRecv
          ? `${isSell ? "Pembayaran claim" : "Pinjamkan"}: ${escapeHtml(recvWho)}`
          : `${isRedeem ? (asset.type === "bond" ? "Cairkan Pokok" : asset.type === "capex" ? "Jual" : "Cairkan") : isSell ? (asset.type === "jht" ? "Cairkan sebagian" : "Jual") : "Beli"}: ${escapeHtml(asset.symbol || asset.name)}`
        : goal
        ? `${isWithdraw ? "Pencairan" : "Topup"}: ${escapeHtml(goal.name)}`
        : t.type === "transfer" ? `Transfer` : escapeHtml(cat?.name || "—")}${
        asset?.deleted ? ` <span class="badge badge-yellow">asset dihapus</span>` : ""}${t.debtDir === "purchase" ? ` <span class="badge badge-blue">cicilan</span>` : ""}${t.attachmentId ? " 📎" : ""}${t.linkUrl ? " 🔗" : ""}${
        // Transaksi biaya tambahan (ber-feeOfTxId) dikasih badge biar kelihatan dia nempel ke
        // transaksi lain, bukan expense berdiri sendiri — induknya persis di sebelahnya di list
        // (tanggal & jam-nya sama). Sengaja badge doang, ga lookup induknya per baris (O(n) per
        // row = O(n²) buat list panjang).
        t.feeOfTxId ? ` <span class="badge badge-yellow">biaya</span>` : ""}</div>
      <div class="tx-note">${escapeHtml(t.note || dateLabel(t.date))}${t.time ? ` · ${escapeHtml(t.time)}` : ""}</div>
    </div>
    <div>
      <div class="tx-amt ${amtClass}">${sign} ${fmtMoney(t.amount, acct?.currency)}</div>
      <div class="tx-acct">${isBorrow
        ? `🏦 ${escapeHtml(borrowDebt?.name || "?")} → ${escapeHtml(acct?.name || "?")}`
        : asset
        ? isRecv
          ? (assetInflow ? `🤝 ${escapeHtml(recvWho)} → ${escapeHtml(acct?.name || "?")}` : `${escapeHtml(acct?.name || "?")} → 🤝 ${escapeHtml(recvWho)}`)
          : (assetInflow ? `📈 ${escapeHtml(asset.symbol || asset.name)} → ${escapeHtml(acct?.name || "?")}` : `${escapeHtml(acct?.name || "?")} → 📈 ${escapeHtml(asset.symbol || asset.name)}`)
        : isWithdraw
        ? `🎯 ${escapeHtml(goal?.name || "?")} → ${escapeHtml(acct?.name || "?")}`
        : `${escapeHtml(acct?.name || "?")}${toAcct ? ` → ${escapeHtml(toAcct.name)}${
          // Transfer lintas mata uang: nominal yang diterima tujuan (currency tujuan) beda dari
          // `amount` (currency sumber) — tampilin biar ga kebaca "USD dapet 1.5jt".
          t.toAmount != null && t.toAmount !== "" && toAcct.currency !== acct?.currency ? ` (+${fmtMoney(Number(t.toAmount) || 0, toAcct.currency)})` : ""}` : ""}${goal ? ` → 🎯 ${escapeHtml(goal.name)}` : ""}`}</div>
    </div>`;
  div.onclick = () => openTxDetail(t);
  return div;
}

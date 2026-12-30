import {
  state, activeAccounts, accountBalances, netWorthIDR, totalCashIDR,
  totalAssetsIDR, totalCapexIDR, totalFixedAssetsIDR, totalInvestAssetsIDR, isFixedAsset, isInvestAsset,
  includeFixedAssetsSetting, totalDebtIDR, totalGoalSavingsIDR, assetValueIDR, assetCostIDR,
  capexLocalValue, bondLocalValue, bondNextCouponHint, effectiveRate, monthSummary, milestoneProgress, recentAvgSurplus,
  monthsBetween, projectSeries, snapshotNetWorth,
  isCreditAccount, creditUsed, creditRemaining, totalCreditDebtIDR,
  isReceivable, receivableLocalValue, totalReceivablesIDR, includeReceivablesSetting,
  activeDebts, isDebtBorrow, isDebtPayment, debtTxKind, isCreditDebt, debtOutstanding,
  assetTitle, investAllocation,
} from "../store.js";
import { add, patch, remove, updateSettings, deleteAssetKeepHistory, addAttachment, getAttachment } from "../db.js";

// Link bukti (URL, opsional — pola sama foto, cuma jalur piutang). Disimpan di transaksi sebagai
// `linkUrl` (additive). Normalisasi: tanpa skema → https://, cuma http(s) yang diterima.
const linkFieldHtml = (prefix, value = "") => `
    <label style="margin-top:12px">🔗 Link bukti (opsional)</label>
    <input id="${prefix}-link" type="url" inputmode="url" autocomplete="off" placeholder="https://..." value="${escapeHtml(value)}" />`;
function normalizeLink(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return u.href;
  } catch { return false; }
}
const linkAnchorHtml = (url) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="color:var(--blue); word-break:break-all">🔗 ${escapeHtml(url.replace(/^https?:\/\//, ""))}</a>`;
import {
  fmtIDR, fmtMoney, fmtNum, fmtIDRPlain, fmtMoneyPlain, escapeHtml, toast, openSheet, closeSheet, sheetHead,
  parseAmount, attachThousands, lastNMonths, monthLabel, todayStr, confirmDialog, monthOf,
  fmtShort, milestonePaceLine, currentMonth, addMonths, isBlurred, blurNum, BLUR_MASK,
  nowTimeStr, DEFAULT_TX_TIME, compressImage,
} from "../utils.js";
import { refreshPrices, refreshableAssets } from "../prices.js";
import { openAcctSheet } from "./accounts.js";
import { openTxSheet } from "../tx-sheet.js";

let groupTab = "total";   // total | cash | invest | fa | debtclaim
let chartTab = "nw";      // nw | cashflow | projection
let assetFilter = "";     // "" = semua tipe
let charts = [];

export const ASSET_TYPES = {
  stock_id: "Saham IDX",
  stock_us: "Saham/ETF US",
  mutual_fund: "Reksa Dana",
  deposito: "Deposito",
  gold: "Emas",
  crypto: "Crypto",
  bond: "Obligasi / SBN",
  jht: "JHT (Jaminan Hari Tua)",
  receivable: "Claim",
  capex: "CAPEX (Barang Susut)",
  other: "Lainnya",
};

// Tipe yang boleh diaktifin toggle "Jumlah N/A" (qtyless, lump-sum posisi tunggal) — cuma tipe
// manual yang belum punya model single-unit sendiri (CAPEX/Bond udah, qty selalu 1 dipaksa tanpa
// toggle). Saham/US/crypto DIKELUARIN — auto-refresh perlu qty×harga/unit.
const QTYLESS_TYPES = ["mutual_fund", "deposito", "gold", "other"];

const destroyCharts = () => { charts.forEach((c) => c.destroy()); charts = []; };

// ---- Blur mode buat Chart.js ----
// Chart digambar di <canvas> — CSS `.blur-num` SAMA SEKALI ga ngaruh ke situ, jadi blur mode
// WAJIB di-handle manual per-chart lewat callback. Dua helper ini dipakai SEMUA chart di file
// ini; kalau nambah chart baru, pasang DUA-DUANYA (sumbu Y *dan* tooltip) — kelewat salah satunya
// = angkanya tetep kebaca pas blur nyala (persis yang kejadian: sumbu-Y chart Tren Net Worth &
// Income vs Expense kelewat, dan tooltip kelewat di KETIGA chart termasuk Proyeksi).
const blurTick = (fmt) => (v) => (isBlurred() ? BLUR_MASK : fmt(v));
const blurMoneyTooltip = {
  callbacks: {
    label: (ctx) => {
      const name = ctx.dataset?.label ? `${ctx.dataset.label}: ` : "";
      return name + (isBlurred() ? BLUR_MASK : fmtIDRPlain(ctx.parsed?.y ?? ctx.parsed));
    },
  },
};

// Toggle blur SENGAJA ga nge-re-render view (mask-nya murni CSS, lihat CLAUDE.md) — tapi canvas
// ga kena CSS, jadi chart yang LAGI kebuka harus di-redraw manual pas toggle ditekan. Listener
// didaftarin SEKALI di module scope (bukan tiap render) biar ga numpuk tiap pindah tab.
// Tooltip sebenernya ga butuh ini (callback-nya jalan pas hover, jadi selalu baca state terbaru),
// yang butuh itu tick sumbu-Y — dia dievaluasi pas GAMBAR, jadi basi sampai chart di-update.
window.addEventListener("blurchange", () => charts.forEach((c) => c.update("none")));

export function render(root) {
  destroyCharts();

  const nw = netWorthIDR();
  const cash = totalCashIDR();
  const receivables = totalReceivablesIDR();
  // Piutang punya tab sendiri (samping Debt) — angka "Assets" di sini EXCLUDE piutang biar
  // ga dobel kebaca; `totalAssetsIDR()` sendiri tetap termasuk piutang (konsep net worth).
  // Tab: Cash (akun) · Invest (investasi cair) · FA (fixed assets: CAPEX+JHT) · Debt & Claim (dua
  // angka, sengaja ga di-net biar ga kebaca "utang turun" padahal cuma ada claim).
  const invest = totalInvestAssetsIDR();
  const fixed = totalFixedAssetsIDR();
  const debt = totalDebtIDR();

  root.innerHTML = `
    <div class="sumtabs">
      ${sumBtn("total", "Total", blurNum(fmtShort(nw)), nw >= 0 ? "var(--blue)" : "var(--red)")}
      ${sumBtn("cash", "Cash", blurNum(fmtShort(cash)), "var(--blue)")}
      ${sumBtn("invest", "Invest", blurNum(fmtShort(invest)), "var(--green)")}
      ${sumBtn("fa", "FA", blurNum(fmtShort(fixed)), "#d9bc7f")}
      ${sumBtn("debtclaim", "Debt·Claim", `<span style="color:var(--red)">${blurNum(fmtShort(debt))}</span><br/><span style="color:#7fbfba">${blurNum(fmtShort(receivables))}</span>`, "inherit")}
    </div>
    <div id="group-content"></div>
  `;

  root.querySelectorAll(".sumtabs button").forEach((b) => {
    b.onclick = () => { groupTab = b.dataset.group; render(root); };
  });

  const content = root.querySelector("#group-content");
  if (groupTab === "total") renderTotal(content);
  else if (groupTab === "invest") renderAssets(content, "invest");
  else if (groupTab === "fa") renderAssets(content, "fa");
  else if (groupTab === "cash") renderCash(content);
  else renderDebtClaim(content);
}

// Debt & Claim satu tab: dua section (renderDebts + renderReceivables) di wrapper masing-masing —
// dua function itu nulis `innerHTML` root-nya sendiri, jadi ga boleh share satu elemen.
function renderDebtClaim(root) {
  root.innerHTML = `<div id="dc-debt"></div><div id="dc-claim" style="margin-top:14px"></div>`;
  renderDebts(root.querySelector("#dc-debt"));
  renderReceivables(root.querySelector("#dc-claim"));
}

const sumBtn = (key, label, val, color) => `
  <button data-group="${key}" class="${groupTab === key ? "active" : ""}">
    <span class="st-label">${label}</span>
    <span class="st-val" style="color:${color}">${val}</span>
  </button>`;

// ================= TOTAL =================
function renderTotal(root) {
  const nw = netWorthIDR();
  const cash = totalCashIDR();
  // Breakdown: Cash · Invest · Fixed Assets (CAPEX+JHT, cuma ikut disum kalau toggle ON) · Claim
  // (toggle sendiri) · Goals · Debt — rows SELALU sum persis ke NET WORTH apapun toggle-nya.
  const investAssets = totalInvestAssetsIDR();
  const fixed = totalFixedAssetsIDR();
  const includeFixed = includeFixedAssetsSetting();
  // Piutang (receivable) pola SAMA persis kayak CAPEX: udah termasuk di assetsRaw, dipisah jadi
  // baris sendiri (cuma ikut disum kalau toggle ON) biar breakdown tetap sum persis ke NET WORTH.
  const receivables = totalReceivablesIDR();
  const includeReceivables = includeReceivablesSetting();
  const hasReceivables = state.assets.some(isReceivable);
  const goalSavings = totalGoalSavingsIDR();
  const debt = totalDebtIDR();
  const milestone = milestoneProgress();
  const paceLine = milestonePaceLine(milestone);
  const rate = effectiveRate();
  const hasFixedAssets = state.assets.some(isFixedAsset);
  // CC lewat DEBT PATH sekarang (`totalCashIDR()` udah EXCLUDE utang kartu, `totalDebtIDR()` udah
  // INCLUDE-nya — lihat calc.js & DECISIONS.md) — jadi `cash` di atas udah "bersih" (ga perlu
  // dikoreksi lagi kayak dulu), tinggal misahin `debt` jadi 2 baris tampilan (cicilan vs kartu)
  // pola SAMA kayak CAPEX misahin investAssets dari capex: debtsOnly + totalCreditDebt = debt,
  // invariant sum tetap kejaga ke NET WORTH.
  const hasCreditAccounts = state.accounts.some((a) => isCreditAccount(a) && !a.isArchived);
  const totalCreditDebt = totalCreditDebtIDR();
  const debtsOnly = debt - totalCreditDebt;

  root.innerHTML = `
    <div class="networth-banner">
      <div class="label">Net Worth</div>
      <div class="big-amount" style="color:var(--blue)">${fmtIDR(nw)}</div>
      ${milestone.hidden ? "" : `
      <div class="progress" style="margin-top:12px; height:8px;">
        <div style="width:${milestone.achieved ? 100 : milestone.pct}%; background:${milestone.achieved ? "linear-gradient(90deg,#b08f57,#d9bc7f)" : "linear-gradient(90deg,#5f7fa3,#8bacd0)"}"></div>
      </div>
      <div class="sub" style="color:${milestone.achieved ? "#d9bc7f" : "var(--muted2)"}">${milestone.achieved
        ? `🏆 Tercapai! Net worth ${fmtIDR(milestone.nw)} ≥ target ${fmtIDR(milestone.target)}`
        : `🏆 Main Milestone: ${milestone.pct.toFixed(1)}% menuju ${fmtIDR(milestone.target)}`}</div>
      ${paceLine ? `<div class="sub" style="margin-top:2px">${escapeHtml(paceLine)}</div>` : ""}`}
      <div class="sub" style="color:var(--muted)">Kurs USD ${fmtNum(rate)}${state.settings.usdIdrManual ? " (manual)" : state.usdIdr ? ` · auto per ${state.usdIdr.date}` : ""}</div>
    </div>

    <div class="card">
      <div class="table-like">
        ${totalRow("💧 Cash", cash, "var(--blue)")}
        ${totalRow("📈 Invest", investAssets, "var(--green)")}
        ${fixed > 0 && includeFixed ? totalRow("🏗️ Fixed Assets", fixed, "#d9bc7f") : ""}
        ${receivables > 0 && includeReceivables ? totalRow("🤝 Claim", receivables, "#7fbfba") : ""}
        ${goalSavings > 0 ? totalRow("🎯 Goals", goalSavings, "#b09ac9") : ""}
        ${hasCreditAccounts ? totalRow("🪪 Kartu Kredit", -totalCreditDebt, "var(--red)") : ""}
        ${totalRow(hasCreditAccounts ? "💳 Cicilan" : "💳 Debt", -debtsOnly, "var(--red)")}
        <div style="border-top:1px solid var(--border); margin-top:8px; padding-top:10px; display:flex; justify-content:space-between">
          <span style="font-weight:800; font-size:13px">NET WORTH</span>
          <span style="font-weight:800; font-size:13px; color:var(--blue)">${fmtIDR(nw)}</span>
        </div>
      </div>
      ${hasFixedAssets ? `
      <label style="display:flex; align-items:center; gap:8px; margin-top:12px; font-size:12px; text-transform:none; letter-spacing:0; color:var(--muted2)">
        <input type="checkbox" id="capex-toggle" style="width:auto" ${includeFixed ? "checked" : ""}/>
        🏗️ Sertakan FA (${fmtIDR(fixed)}) di Net Worth
      </label>` : ""}
      ${hasReceivables ? `
      <label style="display:flex; align-items:center; gap:8px; margin-top:${hasFixedAssets ? 6 : 12}px; font-size:12px; text-transform:none; letter-spacing:0; color:var(--muted2)">
        <input type="checkbox" id="recv-toggle" style="width:auto" ${includeReceivables ? "checked" : ""}/>
        🤝 Sertakan Claim (${fmtIDR(receivables)}) di Net Worth
      </label>` : ""}
    </div>

    <div class="card">
      <div class="chart-tabs">
        <button data-chart="nw" class="${chartTab === "nw" ? "active" : ""}">📈 Tren Net Worth</button>
        <button data-chart="cashflow" class="${chartTab === "cashflow" ? "active" : ""}">💸 Income vs Expense</button>
        <button data-chart="projection" class="${chartTab === "projection" ? "active" : ""}">🚀 Proyeksi</button>
      </div>
      <div id="chart-wrap"><canvas id="chart-main" height="170"></canvas></div>
      <div id="chart-extra"></div>
    </div>
  `;

  root.querySelectorAll("[data-chart]").forEach((b) => {
    b.onclick = () => { chartTab = b.dataset.chart; render(root.parentElement); };
  });

  const capexToggle = root.querySelector("#capex-toggle");
  if (capexToggle) {
    capexToggle.onchange = async (e) => {
      await updateSettings({ includeCapexInNetWorth: e.target.checked });
      // re-render otomatis via store.on() setelah settings berubah — ga perlu manual di sini,
      // tapi toast biar user dapet konfirmasi instan (settings/main patch-nya async).
      toast(e.target.checked ? "Fixed Assets ikut dihitung di Net Worth ✓" : "Fixed Assets di luar Net Worth ✓");
    };
  }

  const recvToggle = root.querySelector("#recv-toggle");
  if (recvToggle) {
    recvToggle.onchange = async (e) => {
      await updateSettings({ includeReceivablesInNetWorth: e.target.checked });
      toast(e.target.checked ? "Claim ikut dihitung di Net Worth ✓" : "Claim di luar Net Worth ✓");
    };
  }

  renderChart(root, milestone);
}

const totalRow = (label, val, color) => `
  <div style="display:flex; justify-content:space-between; padding:7px 0; font-size:13px">
    <span style="color:var(--muted2)">${label}</span>
    <span style="font-weight:700; color:${color}">${val < 0 ? "−" : ""}${fmtIDR(Math.abs(val))}</span>
  </div>`;

function renderChart(root, milestone) {
  const target = milestone.target;
  root.querySelector("#chart-extra").innerHTML = ""; // cuma dipake chartTab === "projection"
  if (!window.Chart) {
    root.querySelector("#chart-wrap").innerHTML = `<div class="empty">Chart library belum ke-load (butuh online sekali).</div>`;
    return;
  }
  const gridColor = "#272e3a";
  Chart.defaults.color = "#78828f";
  Chart.defaults.font.size = 10;
  const canvas = root.querySelector("#chart-main");

  if (chartTab === "projection") {
    renderProjectionChart(root, canvas, gridColor, milestone);
  } else if (chartTab === "nw") {
    const snaps = state.snapshots.slice(-12);
    // Piutang ngikut toggle SEKARANG buat DUA garis (bukan nambah garis lagi — chart-nya udah
    // 3 garis); yang dibandingin di chart ini tetap cuma soal CAPEX.
    const includeReceivablesNow = includeReceivablesSetting();
    if (snaps.length === 0) {
      root.querySelector("#chart-wrap").innerHTML = `<div class="empty">Belum ada snapshot.</div>`;
      return;
    }
    // Snapshot nyimpen total* MENTAH (totalCash/totalAssets/totalCapex/totalGoalSavings/
    // totalDebt) TERPISAH dari `netWorth` yang udah "jadi" (netWorth dihitung pakai toggle
    // settings.includeCapexInNetWorth SAAT snapshot itu dibuat — kalau user gonta-ganti toggle,
    // satu garis "Net Worth" doang bakal keliatan "lompat" padahal cuma definisi yang beda, bukan
    // net worth beneran berubah). Dua garis di bawah SELALU ditampilin (bukan cuma pas ada CAPEX)
    // biar user gampang bandingin, dihitung ULANG dari total* mentah lewat `snapshotNetWorth()`
    // (helper modul ini) jadi KONSISTEN pakai definisi yang SAMA di semua titik.
    charts.push(new Chart(canvas, {
      type: "line",
      data: {
        labels: snaps.map((s) => monthLabel(s.month || s.id)),
        datasets: [
          { label: "Net Worth (+ FA)", data: snaps.map((s) => snapshotNetWorth(s, true, includeReceivablesNow)), borderColor: "#8bacd0",
            backgroundColor: "rgba(139,172,208,.12)", fill: true, tension: .3, pointRadius: 3 },
          { label: "Net Worth (tanpa FA)", data: snaps.map((s) => snapshotNetWorth(s, false, includeReceivablesNow)), borderColor: "#d9bc7f",
            fill: false, tension: .3, pointRadius: 2 },
          { label: "Target", data: snaps.map(() => target), borderColor: "#8fbe9f",
            borderDash: [6, 5], pointRadius: 0, fill: false },
        ],
      },
      options: {
        plugins: { legend: { labels: { boxWidth: 10, font: { size: 9 } } }, tooltip: blurMoneyTooltip },
        scales: {
          y: { grid: { color: gridColor }, ticks: { callback: blurTick((v) => (v / 1e6).toFixed(0) + "JT") } },
          x: { grid: { display: false } },
        },
      },
    }));
  } else {
    const months = lastNMonths(6);
    const sums = months.map((m) => monthSummary(m));
    charts.push(new Chart(canvas, {
      type: "bar",
      data: {
        labels: months.map(monthLabel),
        datasets: [
          { label: "Income", data: sums.map((s) => s.income), backgroundColor: "#8fbe9f", borderRadius: 4 },
          { label: "Expense", data: sums.map((s) => s.expense), backgroundColor: "#d99494", borderRadius: 4 },
        ],
      },
      options: {
        plugins: { legend: { labels: { boxWidth: 10 } }, tooltip: blurMoneyTooltip },
        scales: {
          y: { grid: { color: gridColor }, ticks: { callback: blurTick((v) => (v / 1e6).toFixed(1) + "JT") } },
          x: { grid: { display: false } },
        },
      },
    }));
  }
}

// ================= PROYEKSI (TASK-1) =================
// Nabung vs Aktual vs Return terkonfigurasi. Zona historis (solid, "Aktual") pakai data snapshot
// asli; zona proyeksi (dashed) SEMUANYA mulai dari titik net worth AKTUAL bulan ini — "Proyeksi
// (nabung)" = skenario "kalau MULAI SEKARANG stop dapet return, cuma nabung surplus doang".
// TIDAK ada garis historis "Nabung doang" terpisah (sempat ada, dihapus lagi) — dua garis
// "kumulatif nabung dari awal" vs "Proyeksi (nabung)" ke depan kelihatan kontradiktif/ganjil
// berdampingan (mirip nama, beda anchor & makna), jadi cuma satu konsep "nabung doang" yang
// ditampilin: yang forward-looking dari sekarang.
function renderProjectionChart(root, canvas, gridColor, milestone) {
  const wrap = root.querySelector("#chart-wrap");
  if (state.snapshots.length < 2) {
    wrap.innerHTML = `<div class="empty">Butuh min. 2 bulan data.<br/><a href="#/settings" style="color:var(--blue)">Isi Snapshot Historis →</a></div>`;
    return;
  }

  const nowMonth = currentMonth();
  const rateA = Number(state.settings.projectionRateA ?? 0.05);
  const rateB = Number(state.settings.projectionRateB ?? 0.07);
  const targetDate = state.settings.targetDate;
  const horizonMonths = targetDate ? Math.max(1, monthsBetween(nowMonth, targetDate)) : 60;

  // Garis "Aktual" historis dihitung ULANG pakai toggle CAPEX yang berlaku SEKARANG (bukan
  // `s.netWorth` mentah, yang bisa reflect toggle lama kalau user pernah gonta-ganti) — biar
  // konsisten sama `nw` (titik awal semua garis proyeksi di bawah, dari `netWorthIDR()` yang
  // juga toggle-aware). Beda dari chart Tren Net Worth yang sengaja nampilin DUA garis; di sini
  // cuma SATU (ngikut toggle) biar chart 5-garis ini ga makin padat.
  const includeCapexNow = includeFixedAssetsSetting(); // toggle FA (nama field lama dipertahankan)
  const includeReceivablesNow = includeReceivablesSetting();
  const firstSnapMonth = state.snapshots[0].month || state.snapshots[0].id;
  const actualHist = state.snapshots.map((s) => ({ month: s.month || s.id, value: snapshotNetWorth(s, includeCapexNow, includeReceivablesNow) }));

  const nw = netWorthIDR();
  const avgSurplus = recentAvgSurplus(nowMonth, 3) ?? 0;
  const projSavings = projectSeries({ startValue: nw, startMonth: nowMonth, months: horizonMonths, monthlyContribution: avgSurplus, annualRate: 0 });
  const projA = projectSeries({ startValue: nw, startMonth: nowMonth, months: horizonMonths, monthlyContribution: avgSurplus, annualRate: rateA });
  const projB = projectSeries({ startValue: nw, startMonth: nowMonth, months: horizonMonths, monthlyContribution: avgSurplus, annualRate: rateB });

  // Satu axis bulan gabungan (historis + proyeksi) — tiap dataset diisi `null` di luar rentangnya
  // sendiri, Chart.js otomatis bikin gap (bukan garis nyambung ke titik yang ga relevan).
  const lastMonth = addMonths(nowMonth, horizonMonths);
  const allMonths = [];
  for (let m = firstSnapMonth; m <= lastMonth; m = addMonths(m, 1)) allMonths.push(m);
  const mapOf = (series) => Object.fromEntries(series.map((p) => [p.month, p.value]));
  const dataFor = (map) => allMonths.map((m) => (m in map ? map[m] : null));

  const actualMap = mapOf(actualHist);
  const projSavingsMap = mapOf(projSavings);
  const projAMap = mapOf(projA);
  const projBMap = mapOf(projB);

  charts.push(new Chart(canvas, {
    type: "line",
    data: {
      labels: allMonths.map(monthLabel),
      datasets: [
        { label: "Aktual", data: dataFor(actualMap), borderColor: "#8bacd0",
          backgroundColor: "rgba(139,172,208,.12)", fill: true, tension: .3, pointRadius: 2, spanGaps: false },
        { label: "Proyeksi (nabung)", data: dataFor(projSavingsMap), borderColor: "#78828f",
          borderDash: [5, 4], pointRadius: 0, fill: false, spanGaps: false },
        { label: `Proyeksi ${(rateA * 100).toFixed(0)}%/th`, data: dataFor(projAMap), borderColor: "#a9d4b8",
          borderDash: [5, 4], pointRadius: 0, fill: false, spanGaps: false },
        { label: `Proyeksi ${(rateB * 100).toFixed(0)}%/th`, data: dataFor(projBMap), borderColor: "#5f9678",
          borderDash: [5, 4], pointRadius: 0, fill: false, spanGaps: false },
        ...(milestone.hidden ? [] : [{ label: "Target", data: allMonths.map(() => milestone.target),
          borderColor: "#d9bc7f", borderDash: [2, 4], pointRadius: 0, fill: false }]),
      ],
    },
    options: {
      plugins: { legend: { labels: { boxWidth: 10, font: { size: 9 } } }, tooltip: blurMoneyTooltip },
      scales: {
        y: { grid: { color: gridColor }, ticks: { callback: blurTick(fmtShort) } },
        x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } },
      },
    },
  }));

  // Ringkasan teks: bulan pertama tiap skenario proyeksi nyentuh target (null = di luar horizon).
  const extra = root.querySelector("#chart-extra");
  const summaryLine = milestone.hidden
    ? `Set 🏆 Main Milestone di Setting buat liat estimasi kapan tiap skenario capai target.`
    : (() => {
        const hitMonth = (series) => series.find((p) => p.value >= milestone.target)?.month || null;
        const fmtHit = (m) => m ? monthLabel(m) : "di luar horizon";
        return `Dengan surplus rata-rata ${fmtIDRPlain(avgSurplus)}/bln: nabung doang capai target ${fmtHit(hitMonth(projSavings))}; dengan ${(rateA * 100).toFixed(0)}% → ${fmtHit(hitMonth(projA))}; dengan ${(rateB * 100).toFixed(0)}% → ${fmtHit(hitMonth(projB))}.`;
      })();
  extra.innerHTML = `
    <div class="sub" style="margin-top:10px">${summaryLine}</div>
    <div class="row" style="margin-top:10px; gap:8px">
      <div><label style="font-size:11px">Rate A (%/th)</label><input id="proj-rate-a" type="number" inputmode="decimal" step="0.5" min="0" max="100" value="${(rateA * 100).toFixed(1)}" /></div>
      <div><label style="font-size:11px">Rate B (%/th)</label><input id="proj-rate-b" type="number" inputmode="decimal" step="0.5" min="0" max="100" value="${(rateB * 100).toFixed(1)}" /></div>
    </div>`;
  extra.querySelector("#proj-rate-a").onchange = async (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v < 0) return toast("Rate ga valid");
    await updateSettings({ projectionRateA: v / 100 });
  };
  extra.querySelector("#proj-rate-b").onchange = async (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v < 0) return toast("Rate ga valid");
    await updateSettings({ projectionRateB: v / 100 });
  };
}

// ================= ASSETS =================
// `group` = "invest" (tipe investasi cair) | "fa" (fixed assets: capex/jht) — lihat calc.js
// FIXED_ASSET_TYPES. Claim ga pernah masuk sini (tab Debt & Claim).
function renderAssets(root, group = "invest") {
  const inGroup = group === "fa" ? isFixedAsset : isInvestAsset;
  // Bond yang udah redeemed (TASK-4) "hilang dari asset aktif" (pola diminta) — TETAP ada di
  // Firestore (jejak riwayat, lihat calc.js bullet Bond), cuma difilter dari list/filter-dropdown/
  // summary tab ini. Nilai net worth-nya sendiri udah 0 otomatis (bondValueIDR), jadi filter di
  // sini murni declutter tampilan, BUKAN yang bikin net worth benar.
  // Piutang (receivable) ga masuk tab ini — punya tab sendiri (renderReceivables).
  // `redeemed` = bond udah cair / capex udah dijual / jht udah dicairkan penuh → keluar dari list aktif.
  const all = state.assets.filter((a) => a.redeemed !== true && inGroup(a));
  // Yang udah dicairkan/dijual (nilai 0) tetap bisa dibuka lewat section "✅ Selesai" di bawah —
  // satu-satunya jalan ke Edit Asset buat ngehapusnya (pola sama Arsip di tab Debt & Claim).
  const done = state.assets.filter((a) => a.redeemed === true && inGroup(a));
  const typesPresent = [...new Set(all.map((a) => a.type))];
  // Filter tipe yang ga ada di grup ini (sisa dari tab lain) dianggap "semua".
  const groupFilter = typesPresent.includes(assetFilter) ? assetFilter : "";
  const rows = groupFilter ? all.filter((a) => a.type === groupFilter) : all;
  const filteredTotal = rows.reduce((s, a) => s + assetValueIDR(a), 0);
  const filteredCost = rows.reduce((s, a) => s + assetCostIDR(a), 0);
  const filteredPnl = filteredTotal - filteredCost;
  const filteredPnlPct = filteredCost > 0 ? (filteredPnl / filteredCost) * 100 : 0;
  const nRefreshable = refreshableAssets().length;

  root.innerHTML = `
    <div class="filterbar">
      <select id="asset-filter">
        <option value="">Semua tipe (${all.length})</option>
        ${typesPresent.map((t) => `<option value="${t}" ${t === groupFilter ? "selected" : ""}>${ASSET_TYPES[t] || t} (${all.filter((a) => a.type === t).length})</option>`).join("")}
      </select>
      <button id="btn-refresh-prices" class="btn" style="flex:0 0 auto" ${nRefreshable === 0 ? "disabled" : ""}>🔄 Harga</button>
    </div>
    <div class="card">
      ${rows.length > 0 ? `
      <div class="summary3" style="margin-bottom:12px">
        <div><div class="label">Nilai</div><div class="v" style="color:var(--green)">${fmtIDR(filteredTotal)}</div></div>
        <div><div class="label">Invested</div><div class="v">${fmtIDR(filteredCost)}</div></div>
        <div><div class="label">Unrealized P/L</div><div class="v" style="color:${filteredPnl >= 0 ? "var(--green)" : "var(--red)"}">${filteredPnl >= 0 ? "+" : ""}${fmtIDR(filteredPnl)}</div>
        <div class="sub">${filteredPnlPct >= 0 ? "+" : ""}${filteredPnlPct.toFixed(1)}%</div></div>
      </div>` : ""}
      <div id="asset-list">
        ${all.length === 0 ? `<div class="empty">${group === "fa" ? "Belum ada fixed asset (CAPEX / JHT)." : "Belum ada investasi."}</div>` : ""}
        ${all.length > 0 && rows.length === 0 ? `<div class="empty">Ga ada asset di tipe ini.</div>` : ""}
      </div>
      ${done.length > 0 ? `<div class="group-head" style="margin-top:14px"><span>✅ Selesai (${done.length})</span></div><div id="asset-done"></div>` : ""}
    </div>
    ${group === "invest" ? allocationCards() : ""}
    <button id="btn-add-asset" class="btn btn-primary btn-block">＋ Tambah Asset</button>
  `;

  if (group === "invest") mountAllocationCharts(root);

  root.querySelector("#asset-filter").onchange = (e) => {
    assetFilter = e.target.value;
    render(root.parentElement);
  };

  const refreshBtn = root.querySelector("#btn-refresh-prices");
  refreshBtn.onclick = async () => {
    if (!navigator.onLine) return toast("Lagi offline — harga ga bisa di-refresh");
    refreshBtn.disabled = true;
    refreshBtn.textContent = "⏳...";
    try {
      const r = await refreshPrices();
      let msg = r.updated > 0 ? `${r.updated} harga terupdate ✓` : "Ga ada harga yang terupdate";
      if (r.noKey.length) msg += ` · butuh API key: ${r.noKey.join(", ")} (Setting)`;
      if (r.failed.length) msg += ` · gagal: ${r.failed.join(", ")}`;
      // Error mentah (network/CORS/dll) ditampilin eksplisit — PWA mobile susah buka DevTools,
      // jadi ini satu-satunya cara user liat kenapa provider gagal tanpa laptop.
      if (r.errors?.idx) msg += ` · IDX: ${r.errors.idx}`;
      if (r.errors?.us) msg += ` · US: ${r.errors.us}`;
      if (r.errors?.crypto) msg += ` · Crypto: ${r.errors.crypto}`;
      toast(msg, 6000);
    } catch (e) { console.error(e); toast("Refresh gagal"); }
    // re-render otomatis via store emit setelah patch
  };

  const list = root.querySelector("#asset-list");

  // Grouping per tipe (urut sesuai ASSET_TYPES), dalam group sort by nilai
  const order = Object.keys(ASSET_TYPES);
  const groups = order
    .filter((t) => rows.some((a) => a.type === t))
    .map((t) => ({ type: t, items: rows.filter((a) => a.type === t).sort((x, y) => assetValueIDR(y) - assetValueIDR(x)) }));

  groups.forEach((g) => {
    const subtotal = g.items.reduce((s, a) => s + assetValueIDR(a), 0);
    if (!groupFilter) {
      const head = document.createElement("div");
      head.className = "group-head";
      head.innerHTML = `<span>${ASSET_TYPES[g.type]}</span><span class="gh-total">${fmtIDR(subtotal)}</span>`;
      list.appendChild(head);
    }
    g.items.forEach((a) => list.appendChild(assetRow(a)));
  });

  const doneList = root.querySelector("#asset-done");
  done.forEach((a) => {
    const div = document.createElement("div");
    div.className = "asset-item";
    div.innerHTML = `
      <div>
        <div class="asset-sym" style="font-size:13px; color:var(--muted2)">${escapeHtml(assetTitle(a, true))}</div>
        <div class="asset-meta">${a.type === "bond" ? "pokok udah dicairkan" : a.type === "capex" ? "udah dijual" : "udah dicairkan"}</div>
      </div>
      <div class="asset-right"><span class="sub">›</span></div>`;
    div.onclick = () => openAssetSheet(a, root);
    doneList.appendChild(div);
  });

  // Default tipe di form ngikut grup tab (FA → capex) kalau filter ga nunjuk tipe spesifik.
  root.querySelector("#btn-add-asset").onclick = () => openAssetSheet(null, root, groupFilter || (group === "fa" ? "capex" : ""));
}

// ================= Alokasi (tab Invest) =================
// DUA kartu terpisah, masing-masing satu donut + daftar angka di sampingnya:
//   1. "Alokasi per Tipe"   — porsi tiap tipe asset dari total Invest.
//   2. "Klasifikasi <tipe>" — porsi tiap kategori DI DALAM satu tipe (default: tipe terbesar yang
//      punya kategori, biasanya Saham IDX); kalau lebih dari satu tipe punya kategori, ada tombol
//      pilih tipe. Tipe tanpa kategori sama sekali ga ditawarin.
// Angkanya dari calc.js investAllocation() — fungsi yang sama dipakai report .md. SENGAJA ga ikut
// filter tipe di atas (alokasi = gambaran semua). Donut itu pelengkap: semua angka juga ada di
// daftar (HTML) di sampingnya, jadi tetap kebaca kalau Chart.js belum ke-load / pas blur mode.
//
// Warna: 8 slot kategorikal mode gelap, udah lolos validator (CVD, kontras ≥3:1) di atas warna
// kartu (#181d26). Warna NGIKUT ENTITAS, bukan urutan nilai: tipe pakai urutan ASSET_TYPES,
// kategori pakai urutan abjad — jadi warna ga loncat-loncat pas nilainya saling salip.
// "Belum dikategorikan" & "Lainnya" selalu abu-abu. Lebih dari 7 bagian → sisanya dilipat ke
// "Lainnya" (JANGAN nambah warna ke-9).
const ALLOC_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
const ALLOC_NEUTRAL = "#5f6978";
const ALLOC_MAX_PARTS = 7;
let allocType = ""; // tipe yang lagi dibuka di kartu Klasifikasi ("" = otomatis)
let allocDonuts = []; // [{ canvasId, parts }] — diisi allocationCards(), dipasang mountAllocationCharts()

function foldParts(parts) {
  if (parts.length <= ALLOC_MAX_PARTS) return parts;
  const head = parts.slice(0, ALLOC_MAX_PARTS - 1);
  const tail = parts.slice(ALLOC_MAX_PARTS - 1);
  return [...head, {
    label: `Lainnya (${tail.length})`, color: ALLOC_NEUTRAL, muted: true,
    valueIDR: tail.reduce((s, x) => s + x.valueIDR, 0), pct: tail.reduce((s, x) => s + x.pct, 0),
    sub: tail.map((x) => x.label).join(", "),
  }];
}

function donutBlock(canvasId, parts, centerLabel, centerValue) {
  allocDonuts.push({ canvasId, parts });
  return `
    <div class="alloc">
      <div class="alloc-donut">
        <canvas id="${canvasId}" role="img" aria-label="${escapeHtml(parts.map((x) => `${x.label} ${x.pct.toFixed(1)}%`).join(", "))}"></canvas>
        <div class="alloc-center"><div class="label">${escapeHtml(centerLabel)}</div><div class="v">${blurNum(fmtShort(centerValue))}</div></div>
      </div>
      <div class="alloc-legend">
        ${parts.map((x) => `
        <div class="alloc-row">
          <span class="alloc-swatch" style="background:${x.color}"></span>
          <div class="alloc-name"><div style="color:${x.muted ? "var(--muted2)" : "var(--text)"}">${escapeHtml(x.label)}</div>${x.sub ? `<div class="sub">${escapeHtml(x.sub)}</div>` : ""}</div>
          <div class="alloc-num"><b>${x.pct.toFixed(1)}%</b><div class="sub">${fmtIDR(x.valueIDR)}</div></div>
        </div>`).join("")}
      </div>
    </div>`;
}

function allocationCards() {
  allocDonuts = [];
  const alloc = investAllocation();
  if (alloc.total <= 0) return "";
  const typeOrder = Object.keys(ASSET_TYPES);
  const colorOfType = (t) => ALLOC_COLORS[Math.max(0, typeOrder.indexOf(t)) % ALLOC_COLORS.length];
  const typeParts = foldParts(alloc.types.map((t) => ({
    label: ASSET_TYPES[t.type] || t.type, color: colorOfType(t.type), valueIDR: t.valueIDR, pct: t.pct,
  })));

  // Kartu 2: cuma tipe yang punya minimal satu asset berkategori.
  const classifiable = alloc.types.filter((t) => t.categories.some((c) => c.name));
  const sel = classifiable.find((t) => t.type === allocType) || classifiable[0];
  let classCard = "";
  if (sel) {
    const names = sel.categories.map((c) => c.name).filter(Boolean).sort((x, y) => x.localeCompare(y));
    const catParts = foldParts(sel.categories.map((c) => ({
      label: c.name || "Belum dikategorikan",
      color: c.name ? ALLOC_COLORS[names.indexOf(c.name) % ALLOC_COLORS.length] : ALLOC_NEUTRAL,
      muted: !c.name, valueIDR: c.valueIDR, pct: c.pct, sub: c.members.join(", "),
    })));
    const selName = ASSET_TYPES[sel.type] || sel.type;
    classCard = `
    <div class="card">
      <div class="card-title">Klasifikasi ${escapeHtml(selName)}</div>
      ${classifiable.length > 1 ? `<div class="chart-tabs">${classifiable.map((t) => `<button data-alloc-type="${t.type}" class="${t.type === sel.type ? "active" : ""}">${escapeHtml(ASSET_TYPES[t.type] || t.type)}</button>`).join("")}</div>` : ""}
      ${donutBlock("alloc-chart-class", catParts, selName, sel.valueIDR)}
      <div class="sub" style="margin-top:10px">% dihitung dari total ${escapeHtml(selName)} (${sel.pct.toFixed(1)}% dari Invest). Kategori diatur di Edit Asset.</div>
    </div>`;
  }
  return `
    <div class="card">
      <div class="card-title">Alokasi per Tipe</div>
      ${donutBlock("alloc-chart-type", typeParts, "Invest", alloc.total)}
    </div>
    ${classCard}`;
}

// Dipanggil SETELAH innerHTML kepasang (canvas-nya harus udah ada di DOM). Chart masuk ke
// `charts` biar ikut destroyCharts() tiap render & ke-redraw pas blur di-toggle.
function mountAllocationCharts(root) {
  root.querySelectorAll("[data-alloc-type]").forEach((b) => {
    b.onclick = () => { allocType = b.dataset.allocType; render(root.parentElement); };
  });
  allocDonuts.forEach(({ canvasId, parts }) => {
    const canvas = root.querySelector(`#${canvasId}`);
    if (!canvas) return;
    if (!window.Chart) { canvas.closest(".alloc-donut").classList.add("hidden"); return; }
    charts.push(new Chart(canvas, {
      type: "doughnut",
      data: {
        labels: parts.map((x) => x.label),
        datasets: [{
          data: parts.map((x) => x.valueIDR), backgroundColor: parts.map((x) => x.color),
          // Pemisah antar-segmen = CELAH 2px (spacing), bukan garis tepi.
          borderWidth: 0, spacing: 2, borderRadius: 3, hoverOffset: 4,
        }],
      },
      options: {
        cutout: "68%", responsive: true, maintainAspectRatio: true, aspectRatio: 1,
        layout: { padding: 4 },
        plugins: {
          legend: { display: false }, // legenda = daftar HTML di samping (ikut blur mode)
          tooltip: { callbacks: { label: (ctx) => {
            const x = parts[ctx.dataIndex];
            return ` ${x.pct.toFixed(1)}% · ${isBlurred() ? BLUR_MASK : fmtIDRPlain(x.valueIDR)}`;
          } } },
        },
      },
    }));
  });
}

function assetRow(a) {
  const val = assetValueIDR(a);
  const cost = assetCostIDR(a);
  const pnl = val - cost;
  const pnlPct = cost > 0 ? (pnl / cost) * 100 : 0;
  const isCapex = a.type === "capex";
  const isBond = a.type === "bond";
  const isRecv = isReceivable(a);
  const isJht = a.type === "jht";
  const isQtyless = a.qtyless === true;
  // Jumlah unit ikut blur mode juga (bukan cuma nilai Rp) — "berapa lot/lembar yang gue punya"
  // sama sensitifnya buat disembunyiin pas layar keliatan orang lain. blurNum() manual di sini
  // karena ini bukan lewat fmtIDR/fmtUSD (lihat CLAUDE.md bullet blur mode).
  const qtyNum = a.type === "stock_id" ? fmtNum(a.quantity) : String(a.quantity);
  const qtySuffix = a.type === "stock_id" ? " lot" : a.type === "stock_us" ? " sh" : "";
  const qtyLabel = `${blurNum(qtyNum)}${qtySuffix}`;
  const srcLabel = a.manualOnly === true ? "🔒 manual"
    : a.priceSource ? `⚡ ${a.priceSource}` : "manual";
  let metaLine, staleLine;
  if (isCapex) {
    metaLine = `Beli ${fmtMoney(a.avgBuyPrice, a.currency)} · susut ${(Number(a.depreciationPctMonth || 0) * 100).toFixed(1)}%/bln`;
    staleLine = `nilai sekarang ${fmtMoney(capexLocalValue(a), a.currency)} per ${todayStr()} · beli ${a.purchaseDate || "?"}`;
  } else if (isBond) {
    // Bond (TASK-4): meta = pokok + kupon% (info doang, ga dihitung otomatis). Stale line = hitung
    // mundur ke maturity — badge ⚠️ kalau udah lewat tapi belum di-redeem (redeemed bond sendiri
    // udah difilter dari list ini, lihat renderAssets()).
    const ratePct = (Number(a.couponRatePA) || 0) * 100;
    const period = Math.max(1, Number(a.couponPeriodMonths) || 1);
    metaLine = `Pokok ${fmtMoney(a.principal, a.currency)}${ratePct > 0 ? ` · kupon ${ratePct.toFixed(1)}%/th tiap ${period} bln` : ""}`;
    const isPastMaturity = a.maturityDate && a.maturityDate <= todayStr();
    const monthsLeft = a.maturityDate ? monthsBetween(currentMonth(), a.maturityDate.slice(0, 7)) : null;
    staleLine = isPastMaturity
      ? `⚠️ Jatuh tempo ${a.maturityDate} — cairkan pokok`
      : `jatuh tempo ${a.maturityDate || "?"}${monthsLeft !== null ? ` · ${monthsLeft} bln lagi` : ""}`;
  } else if (isJht) {
    // JHT: saldo lump-sum diupdate manual, tanpa harga beli & tanpa P&L (lihat calc.js blok JHT).
    metaLine = `Saldo program hari tua · tanpa harga beli`;
    staleLine = `saldo ${fmtMoney(a.manualPrice, a.currency)} per ${a.manualPriceUpdatedAt || "?"} · update manual`;
  } else if (isRecv) {
    // Piutang: nilai = sisa piutang, meta = siapa + total dipinjamkan, stale line = status tagih
    // (lunas / udah bisa ditagih / tanggal tagih). P&L ga relevan (selalu 0, lihat calc.js).
    const sisa = receivableLocalValue(a);
    const isPaid = sisa <= 0;
    const isDue = !!a.dueDate && a.dueDate <= todayStr();
    metaLine = `🤝 ${escapeHtml(a.debtorName || "?")} · dipinjamkan ${fmtMoney(a.avgBuyPrice, a.currency)}`;
    staleLine = isPaid
      ? `✅ Lunas — arsipkan lewat Edit`
      : isDue
      ? `⚠️ Udah bisa ditagih sejak ${a.dueDate}`
      : `bisa ditagih ${a.dueDate || "?"} · sisa per ${a.manualPriceUpdatedAt || "?"}`;
  } else if (isQtyless) {
    // Qtyless (lump-sum, "Jumlah N/A") — quantity SELALU 1 di data, tapi ga ada artinya buat
    // ditampilin ke user (bukan "punya 1 unit", ini posisi tunggal yang dilacak via nilai
    // langsung) — makanya "N/A" polos, bukan angka 1 yang bisa disalahartikan sebagai qty asli.
    metaLine = `Jumlah: N/A · Modal ${fmtMoney(a.avgBuyPrice, a.currency)}`;
    staleLine = `nilai sekarang ${fmtMoney(a.manualPrice, a.currency)} per ${a.manualPriceUpdatedAt || "?"} · ${srcLabel}`;
  } else {
    metaLine = `${qtyLabel} · avg ${fmtMoney(a.avgBuyPrice, a.currency)}`;
    staleLine = `harga ${fmtMoney(a.manualPrice, a.currency)} per ${a.manualPriceUpdatedAt || "?"} · ${srcLabel}`;
  }
  const div = document.createElement("div");
  div.className = "asset-item";
  div.innerHTML = `
    <div>
      <div class="asset-sym">${escapeHtml(assetTitle(a, true))}</div>
      <div class="asset-meta">${metaLine}</div>
      <div class="stale-note">${staleLine}</div>
    </div>
    <div class="asset-right">
      <div class="asset-val">${fmtIDR(val)}</div>
      ${isRecv
        ? `<div class="stale-note">${val > 0 ? "sisa claim" : "lunas"}</div>`
        : isJht
        ? `<div class="stale-note">saldo</div>`
        : `<div class="${pnl >= 0 ? "pnl-pos" : "pnl-neg"}">${pnl >= 0 ? "+" : ""}${fmtIDR(pnl)} (${pnlPct.toFixed(1)}%)</div>`}
    </div>`;
  div.onclick = () => openAssetSheet(a, div.closest("#group-content"));
  return div;
}

export function openAssetSheet(existing, contentRoot, presetType = "") {
  const a = existing || {
    type: presetType || "stock_id", symbol: "", name: "", quantity: "", avgBuyPrice: "",
    currency: "IDR", manualPrice: "", purchaseDate: todayStr(), depreciationPctMonth: "",
    principal: "", couponRatePA: "", couponPeriodMonths: 1, maturityDate: "",
    couponAccountId: "", maturityAccountId: "", debtorName: "", dueDate: "",
  };
  const accountsForBond = activeAccounts();

  const el = openSheet(`
    ${sheetHead(existing ? "Edit Asset" : "Tambah Asset")}
    <label>Tipe</label>
    <select id="a-type">
      ${Object.entries(ASSET_TYPES).map(([k, v]) => `<option value="${k}" ${k === a.type ? "selected" : ""}>${v}</option>`).join("")}
    </select>
    <div class="row">
      <div id="a-symbol-wrap"><label id="a-symbol-label">Symbol / Kode</label><input id="a-symbol" placeholder="BBCA / VOO" value="${escapeHtml(a.symbol || "")}" /></div>
      <div><label id="a-name-label">Nama (opsional)</label><input id="a-name" placeholder="Bank Central Asia" value="${escapeHtml(a.name || "")}" /></div>
    </div>
    <div class="row" id="a-tag-row">
      <div><label>Label (opsional)</label><input id="a-label" maxlength="30" placeholder="cth: Stockbit" value="${escapeHtml(a.label || "")}" /></div>
      <div id="a-category-wrap"><label>Kategori (opsional)</label><input id="a-category" maxlength="40" list="a-category-list" placeholder="cth: Bank" value="${escapeHtml(a.category || "")}" />
        <datalist id="a-category-list">${[...new Set(state.assets.map((x) => String(x.category || "").trim()).filter(Boolean))].sort().map((c) => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>
      </div>
    </div>
    <div class="sub" id="a-tag-hint" style="margin:-4px 0 12px"></div>
    <div class="row" id="a-qty-row">
      <div id="a-qty-wrap"><label id="a-qty-label">Jumlah</label><input id="a-qty" inputmode="decimal" placeholder="10" value="${a.quantity ?? ""}" /></div>
      <div><label>Currency</label>
        <select id="a-currency">
          <option value="IDR" ${a.currency === "IDR" ? "selected" : ""}>IDR</option>
          <option value="USD" ${a.currency === "USD" ? "selected" : ""}>USD</option>
        </select>
      </div>
    </div>
    <label id="a-qtyless-wrap" class="hidden" style="margin-top:-6px; margin-bottom:12px; font-size:12px; text-transform:none; letter-spacing:0; color:var(--muted2)">
      <input type="checkbox" id="a-qtyless" style="width:auto" ${a.qtyless === true ? "checked" : ""}/>
      🔢 Jumlah N/A (lump-sum)
    </label>
    <div class="row">
      <div id="a-avg-wrap"><label id="a-avg-label">Avg Buy / unit</label><input id="a-avg" inputmode="decimal" placeholder="6710" value="${a.avgBuyPrice ?? ""}" /></div>
      <div id="a-price-wrap"><label id="a-price-label">Harga sekarang / unit</label><input id="a-price" inputmode="decimal" placeholder="6175" value="${a.manualPrice ?? ""}" /></div>
    </div>
    <div class="row hidden" id="a-capex-row">
      <div><label>Tanggal Beli</label><input id="a-purchase-date" type="date" value="${a.purchaseDate || todayStr()}" /></div>
      <div><label>Susut / bulan (%)</label><input id="a-deprec-pct" type="number" inputmode="decimal" step="0.1" min="0" max="100" placeholder="2" value="${a.depreciationPctMonth ? (Number(a.depreciationPctMonth) * 100) : ""}" /></div>
    </div>
    <div class="row hidden" id="a-bond-row1">
      <div><label>Pokok (Rp)</label><input id="a-bond-principal" inputmode="numeric" placeholder="5.000.000" value="${a.principal ? fmtNum(a.principal) : ""}" /></div>
      <div><label>Jatuh Tempo</label><input id="a-bond-maturity" type="date" value="${a.maturityDate || ""}" /></div>
    </div>
    <div class="row hidden" id="a-bond-row2">
      <div><label>Kupon %/tahun</label><input id="a-bond-rate" type="number" inputmode="decimal" step="0.1" min="0" max="100" placeholder="6.9" value="${a.couponRatePA ? (Number(a.couponRatePA) * 100) : ""}" /></div>
      <div><label>Periode (bln)</label><input id="a-bond-period" type="number" inputmode="numeric" min="1" placeholder="1" value="${a.couponPeriodMonths || 1}" /></div>
    </div>
    <div class="row hidden" id="a-bond-row3">
      <div><label>Tgl Beli</label><input id="a-bond-issue" type="date" value="${a.purchaseDate || todayStr()}" /></div>
      <div><label>Akun Kupon</label>
        <select id="a-bond-coupon-acct">${accountsForBond.map((acc) => `<option value="${acc.id}" ${acc.id === a.couponAccountId ? "selected" : ""}>${escapeHtml(acc.name)}</option>`).join("")}</select>
      </div>
    </div>
    <div class="hidden" id="a-bond-row4" style="margin-top:12px">
      <label>Akun Jatuh Tempo</label>
      <select id="a-bond-maturity-acct">${accountsForBond.map((acc) => `<option value="${acc.id}" ${acc.id === a.maturityAccountId ? "selected" : ""}>${escapeHtml(acc.name)}</option>`).join("")}</select>
    </div>
    <div class="row hidden" id="a-recv-row">
      <div><label>Siapa (peminjam)</label><input id="a-recv-debtor" placeholder="cth: Budi" value="${escapeHtml(a.debtorName || "")}" /></div>
      <div><label>Bisa ditagih (tgl)</label><input id="a-recv-due" type="date" value="${a.dueDate || ""}" /></div>
    </div>
    ${existing && existing.type === "receivable" ? `
    <label style="margin-top:12px; font-size:12px; text-transform:none; letter-spacing:0; color:var(--muted2)">
      <input type="checkbox" id="a-recv-arch" style="width:auto" ${a.isArchived ? "checked" : ""}/> 📦 Arsipkan claim (ditutup — sisa berhenti dihitung)
    </label>` : ""}
    <label id="a-manual-wrap" style="margin-top:12px; font-size:12px; text-transform:none; letter-spacing:0; color:var(--muted2)">
      <input type="checkbox" id="a-manual-only" style="width:auto" ${a.manualOnly === true ? "checked" : ""}/>
      🔒 Harga manual (skip auto-refresh)
    </label>
    <div class="sub" id="a-auto-hint"></div>
    <div id="a-trade-buttons" style="margin-top:14px; display:${existing ? "flex" : "none"}; gap:8px;">
      <button id="a-buy" class="btn" style="flex:1">💰 Catat Pembelian</button>
      <button id="a-sell" class="btn" style="flex:1">💸 Catat Penjualan</button>
    </div>
    <div id="a-fa-buttons" style="margin-top:14px; display:none; gap:8px;">
      <button id="a-fa-sell" class="btn" style="flex:1">💸 Jual / Cairkan</button>
    </div>
    <div id="a-bond-buttons" style="margin-top:14px; display:none; gap:8px;">
      <button id="a-bond-coupon" class="btn" style="flex:1">💰 Catat Kupon Masuk</button>
      <button id="a-bond-redeem" class="btn" style="flex:1">🏁 Cairkan Pokok</button>
    </div>
    ${existing && existing.redeemed === true ? `<div class="sub" style="margin-top:10px">✅ ${existing.type === "bond" ? "Pokok udah dicairkan" : existing.type === "capex" ? "Udah dijual" : "Udah dicairkan"}</div>` : ""}
    <div style="margin-top:18px; display:flex; gap:8px;">
      ${existing && existing.type !== "receivable" ? `<button id="a-delete" class="btn btn-danger">Hapus</button>` : ""}
      <button id="a-save" class="btn btn-primary" style="flex:1">Simpan</button>
    </div>
  `);

  const AUTO_HINTS = {
    stock_id: "⚡ Auto: TradingView",
    stock_us: "⚡ Auto: Finnhub (butuh API key)",
    crypto: "⚡ Auto: CoinGecko",
  };

  attachThousands(el.querySelector("#a-bond-principal"));

  const typeSel = el.querySelector("#a-type");
  const curSel = el.querySelector("#a-currency");
  const qtyLabel = el.querySelector("#a-qty-label");
  const qtylessCheckbox = el.querySelector("#a-qtyless");
  const syncType = () => {
    const t = typeSel.value;
    const isCapexType = t === "capex";
    const isBondType = t === "bond";
    // Piutang REUSE mesin qtyless (qty dipaksa 1, nilai = manualPrice, modal = avgBuyPrice) tanpa
    // checkbox — lihat calc.js blok Piutang. Field-nya di-relabel di bawah.
    const isRecvType = t === "receivable";
    // JHT: lump-sum tanpa harga beli — qty dipaksa 1, avg di-hide, nilai = saldo total (manual).
    const isJhtType = t === "jht";
    // Toggle "Jumlah N/A" cuma masuk akal buat tipe manual yang ga punya model single-unit
    // sendiri kayak CAPEX/Bond — posisi lump-sum (1 rekening deposito, 1 batangan emas dilebur
    // jadi 1 posisi, 1 investasi bisnis) yang biasa ditambah/ditarik nominal langsung, bukan
    // qty×harga/unit. Saham/US/crypto DIKELUARIN karena auto-refresh butuh qty×harga/unit buat
    // ngitung nilai — kombinasi qtyless+auto-refresh ga make sense.
    const qtylessEligible = QTYLESS_TYPES.includes(t);
    const isQtyless = (qtylessEligible && qtylessCheckbox.checked) || isRecvType || isJhtType;
    qtyLabel.textContent = t === "stock_id" ? "Jumlah (lot)" : "Jumlah";
    if (t === "stock_id") curSel.value = "IDR";
    if (t === "stock_us") curSel.value = "USD";
    if (isBondType) curSel.value = "IDR"; // SBN Ritel selalu IDR
    const isAuto = !!AUTO_HINTS[t];
    el.querySelector("#a-auto-hint").textContent = AUTO_HINTS[t] || "";
    el.querySelector("#a-manual-wrap").classList.toggle("hidden", !isAuto);
    el.querySelector("#a-recv-row").classList.toggle("hidden", !isRecvType);
    // Label = pembeda asset ber-symbol sama (mis. satu saham di dua broker); kategori = dasar
    // kartu Alokasi (cuma grup Invest, jadi di-hide buat CAPEX/JHT). Claim ga pakai dua-duanya.
    el.querySelector("#a-tag-row").classList.toggle("hidden", isRecvType);
    el.querySelector("#a-category-wrap").classList.toggle("hidden", isCapexType || isJhtType);
    const autoCat = existing?.categorySource === "auto" && existing?.category;
    el.querySelector("#a-tag-hint").classList.toggle("hidden", isRecvType || isCapexType || isJhtType);
    el.querySelector("#a-tag-hint").textContent = autoCat
      ? `Kategori otomatis dari TradingView${existing.categoryHint ? ` (${existing.categoryHint})` : ""}. Ubah teksnya kalau mau pakai kategori sendiri.`
      : t === "stock_id"
      ? "Label muncul di samping nama (ADRO · Stockbit). Kategori kosong = diisi otomatis pas refresh harga."
      : "Label muncul di samping nama. Kategori dipakai buat kartu Alokasi.";

    // Symbol field DIREUSE jadi "Series Name" buat bond (mis. "ORI030T3") — bukan field baru,
    // biar `a.symbol || a.name` yang udah dipakai di mana-mana (assetRow, goal-link list,
    // snapshot) otomatis jalan tanpa kode baru.
    el.querySelector("#a-symbol-wrap").classList.toggle("hidden", isCapexType || isRecvType);
    el.querySelector("#a-symbol-label").textContent = isBondType ? "Series Name" : "Symbol / Kode";
    el.querySelector("#a-symbol").placeholder = isBondType ? "ORI030T3" : "BBCA / VOO";
    el.querySelector("#a-name-label").textContent = isCapexType ? "Nama Barang" : isRecvType ? "Nama Claim" : isJhtType ? "Nama (cth: BPJS TK)" : "Nama (opsional)";
    el.querySelector("#a-qtyless-wrap").classList.toggle("hidden", !qtylessEligible);
    // Capex/Bond hide SELURUH row (qty+currency, currency-nya di-force lewat curSel.value di
    // atas) — qtyless CUMA nyembunyiin input qty-nya doang (`a-qty-wrap`), currency TETAP bisa
    // dipilih manual (beda dari bond yang forced IDR, qtyless ga punya currency default yang pasti).
    el.querySelector("#a-qty-row").classList.toggle("hidden", isCapexType || isBondType);
    el.querySelector("#a-qty-wrap").classList.toggle("hidden", isQtyless);
    el.querySelector("#a-avg-wrap").classList.toggle("hidden", isBondType || isJhtType);
    el.querySelector("#a-price-wrap").classList.toggle("hidden", isCapexType);
    el.querySelector("#a-price-label").textContent = isBondType ? "Harga pasar (opsional)" : isRecvType ? "Sisa Claim" : isJhtType ? "Saldo JHT sekarang" : isQtyless ? "Nilai Sekarang" : "Harga sekarang / unit";
    el.querySelector("#a-capex-row").classList.toggle("hidden", !isCapexType);
    ["a-bond-row1", "a-bond-row2", "a-bond-row3", "a-bond-row4"].forEach((id) =>
      el.querySelector(`#${id}`).classList.toggle("hidden", !isBondType));
    el.querySelector("#a-avg-label").textContent = isCapexType ? "Harga Beli" : isRecvType ? "Total Dipinjamkan" : isQtyless ? "Modal" : "Avg Buy / unit";
    el.querySelector("#a-trade-buttons").style.display = (existing && !isCapexType && !isBondType && !isJhtType) ? "flex" : "none";
    el.querySelector("#a-buy").textContent = isRecvType ? "🤝 Kasih Pinjaman" : "💰 Catat Pembelian";
    el.querySelector("#a-sell").textContent = isRecvType ? "💵 Terima Pembayaran" : "💸 Catat Penjualan";
    el.querySelector("#a-bond-buttons").style.display = (existing && isBondType && existing.redeemed !== true) ? "flex" : "none";
    el.querySelector("#a-fa-buttons").style.display = (existing && (isCapexType || isJhtType) && existing.redeemed !== true) ? "flex" : "none";
  };
  typeSel.onchange = syncType;
  qtylessCheckbox.onchange = () => {
    // Toggle ON dari posisi yang sebelumnya beneran punya qty > 1 (mis. reksadana 500 unit @
    // Rp1.500) — konversi avg/harga per-unit jadi TOTAL otomatis (500 × 1.500 = Rp750.000),
    // biar ga kesalahartikan diam-diam jadi "modal Rp1.500 doang" pas field-nya di-reinterpretasi
    // sebagai total. Toggle OFF sengaja GA di-reverse (user emang harus isi ulang qty+harga per
    // unit manual kalau balik ke mode biasa, ga ada "1 unit" yang valid buat dibagi balik).
    if (qtylessCheckbox.checked) {
      const qtyVal = parseFloat(String(el.querySelector("#a-qty").value).replace(",", ".")) || 0;
      if (qtyVal > 1) {
        const avgEl = el.querySelector("#a-avg");
        const priceEl = el.querySelector("#a-price");
        const avgVal = parseFloat(String(avgEl.value).replace(",", ".")) || 0;
        const priceVal = parseFloat(String(priceEl.value).replace(",", ".")) || 0;
        if (avgVal) avgEl.value = String(Math.round(avgVal * qtyVal * 100) / 100);
        if (priceVal) priceEl.value = String(Math.round(priceVal * qtyVal * 100) / 100);
      }
    }
    syncType();
  };
  syncType();
  if (existing) curSel.value = a.currency;

  el.querySelector("[data-close]").onclick = closeSheet;

  el.querySelector("#a-save").onclick = async () => {
    const parseDec = (v) => parseFloat(String(v).replace(",", ".")) || 0;
    const isCapexNow = typeSel.value === "capex";
    const isBondNow = typeSel.value === "bond";
    const isRecvNow = typeSel.value === "receivable";
    const isJhtNow = typeSel.value === "jht";
    const isQtylessNow = (QTYLESS_TYPES.includes(typeSel.value) && qtylessCheckbox.checked) || isRecvNow;
    const data = {
      type: typeSel.value,
      // Symbol DIPAKAI juga buat "Series Name" bond (relabeled di syncType) — cuma capex yang
      // ga punya symbol sama sekali.
      symbol: isCapexNow ? "" : el.querySelector("#a-symbol").value.trim().toUpperCase(),
      name: el.querySelector("#a-name").value.trim(),
      label: isRecvNow ? "" : el.querySelector("#a-label").value.trim(),
      quantity: (isCapexNow || isBondNow || isQtylessNow || isJhtNow) ? 1 : parseDec(el.querySelector("#a-qty").value),
      // JHT ga punya harga beli (dipaksa 0, field di-hide) — kenaikan saldo bukan gain.
      avgBuyPrice: (isBondNow || isJhtNow) ? 0 : parseDec(el.querySelector("#a-avg").value),
      currency: curSel.value,
      // JHT BUKAN qtyless (ga lewat trade sheet sama sekali) — qty-nya dipaksa 1 di atas doang.
      qtyless: isQtylessNow,
      // Field piutang — `null` kecuali tipe receivable (pola sama bond/capex).
      debtorName: isRecvNow ? el.querySelector("#a-recv-debtor").value.trim() : null,
      dueDate: isRecvNow ? (el.querySelector("#a-recv-due").value || null) : null,
    };
    // Kategori: cuma ditulis kalau teksnya BERUBAH — diubah user = "manual" (auto-refresh ga
    // bakal nimpa lagi), dikosongin = balik ke otomatis (diisi lagi pas refresh harga berikutnya).
    // Ga disentuh = sumbernya ("auto"/"manual") tetap apa adanya.
    if (!isRecvNow && !isCapexNow && !isJhtNow) {
      const cat = el.querySelector("#a-category").value.trim();
      if (cat !== String(existing?.category || "").trim()) {
        data.category = cat;
        data.categorySource = cat ? "manual" : null;
        if (!cat) data.categoryHint = null;
      }
    }
    // Arsip KHUSUS piutang (ga bisa dihapus, cuma ditutup) — tipe lain ga punya field ini.
    if (isRecvNow) data.isArchived = !!el.querySelector("#a-recv-arch")?.checked;
    if (isCapexNow) {
      data.purchaseDate = el.querySelector("#a-purchase-date").value || todayStr();
      const pct = parseDec(el.querySelector("#a-deprec-pct").value);
      data.depreciationPctMonth = Math.max(0, Math.min(100, pct)) / 100;
    } else if (isBondNow) {
      data.principal = parseAmount(el.querySelector("#a-bond-principal").value);
      data.maturityDate = el.querySelector("#a-bond-maturity").value || "";
      data.couponRatePA = Math.max(0, Math.min(100, parseDec(el.querySelector("#a-bond-rate").value))) / 100;
      data.couponPeriodMonths = Math.max(1, parseInt(el.querySelector("#a-bond-period").value) || 1);
      data.purchaseDate = el.querySelector("#a-bond-issue").value || todayStr();
      data.couponAccountId = el.querySelector("#a-bond-coupon-acct").value || null;
      data.maturityAccountId = el.querySelector("#a-bond-maturity-acct").value || null;
      data.manualPrice = parseDec(el.querySelector("#a-price").value); // opsional, harga pasar sekunder
      // `redeemed` SENGAJA GA disentuh di sini — cuma openBondRedeemSheet() (set true) & reversal
      // hapus transaksi redeem (db.js applyAssetQtyEffect, set false) yang boleh ubah field ini.
    } else {
      data.manualPrice = parseDec(el.querySelector("#a-price").value);
      data.manualOnly = el.querySelector("#a-manual-only").checked;
      if (String(data.manualPrice) !== String(existing?.manualPrice ?? "")) {
        data.manualPriceUpdatedAt = todayStr();
      } else {
        data.manualPriceUpdatedAt = existing?.manualPriceUpdatedAt || todayStr();
      }
    }
    if (!data.symbol && !data.name) return toast(isRecvNow ? "Isi nama claim" : "Isi symbol atau nama");
    if (isRecvNow && !data.debtorName) return toast("Isi siapa peminjamnya");
    // Piutang dibuat langsung dari form (posisi lama, tanpa transaksi "Kasih Pinjaman") dengan cuma
    // sisa yang diisi → total dipinjamkan default = sisa, biar ga ke-flag integrity "sisa > total".
    if (isRecvNow && !data.avgBuyPrice) data.avgBuyPrice = data.manualPrice;
    // Asset BARU boleh tanpa jumlah/harga (diisi lewat Catat Pembelian); existing qty-based tetap
    // wajib qty biar nilai ga ngaco diam-diam.
    if (existing && !isBondNow && !isCapexNow && !isJhtNow && !isQtylessNow && !data.quantity) return toast("Isi jumlah");
    if (isCapexNow && !data.avgBuyPrice) return toast("Isi harga beli");
    if (isBondNow && !data.principal) return toast("Isi nilai pokok/principal");
    if (isBondNow && !data.maturityDate) return toast("Isi tanggal jatuh tempo");
    closeSheet();
    if (existing) {
      await patch("assets", existing.id, data);
      toast("Asset disimpan ✓");
      return;
    }
    // Asset BARU: cuma masuk list (jumlah/harga boleh kosong) — pembelian dicatat lewat "Catat
    // Pembelian" (transaksi beli dari akun, weighted avg otomatis, cash kepotong). Sheet-nya
    // langsung dibuka buat tipe yang punya jalur beli; tutup aja kalau cuma daftarin posisi lama.
    const ref = await add("assets", data);
    const hasBuyFlow = !isBondNow && !isCapexNow && !isJhtNow && !isRecvNow;
    if (hasBuyFlow) {
      toast("Asset ditambah ✓ — catat pembeliannya");
      openAssetBuySheet({ id: ref.id, ...data });
    } else {
      toast("Asset disimpan ✓");
    }
  };

  if (existing) {
    el.querySelector("#a-buy").onclick = () => openAssetBuySheet(existing);
    el.querySelector("#a-sell").onclick = () => openAssetSellSheet(existing);
    el.querySelector("#a-fa-sell").onclick = () => openFixedAssetSellSheet(existing);
    el.querySelector("#a-bond-coupon").onclick = () => openBondCouponSheet(existing);
    el.querySelector("#a-bond-redeem").onclick = () => openBondRedeemSheet(existing);
    // Hapus asset yang PUNYA transaksi BOLEH, asal nilainya udah 0 (posisi habis dijual / piutang
    // lunas / bond redeemed) — transaksinya TIDAK ikut dihapus (riwayat cashflow & saldo akun
    // tetap utuh), cuma ditandai `assetDeleted` + `assetSnapshot` biar History masih bisa nampilin
    // & buka detail read-only-nya (lihat db.js deleteAssetKeepHistory()). Nilai > 0 diblok —
    // ngilangin asset yang masih ada nilainya = net worth berubah tanpa jurnal.
    // Piutang GA PUNYA tombol Hapus (cuma arsip) — `?.` biar handler-nya ga meledak.
    el.querySelector("#a-delete")?.addEventListener("click", async () => {
      const txCount = state.transactions.filter((t) => t.assetId === existing.id).length;
      const linkedGoals = state.goals.filter((g) => (g.linkedAssetIds || []).includes(existing.id));
      if (linkedGoals.length > 0) return toast(`Masih di-link ke goal "${linkedGoals[0].name}" — lepas dulu`);
      if (txCount > 0 && assetValueIDR(existing) > 0.5) {
        return toast(`Nilai masih ${fmtIDRPlain(assetValueIDR(existing))} — jual/nol-in dulu, baru bisa dihapus`, 3500);
      }
      const msg = txCount > 0
        ? `Hapus asset ini? ${txCount} transaksi beli/jual-nya TETAP ada di History (read-only, ditandai "asset dihapus").`
        : "Hapus asset ini?";
      if (!confirmDialog(msg)) return;
      closeSheet();
      if (txCount > 0) await deleteAssetKeepHistory(existing.id);
      else await remove("assets", existing.id);
      toast("Dihapus");
    });
  }
}

// ================= Bond / SBN Ritel — Kupon & Pencairan Pokok (TASK-4) =================
// Dua aksi TERPISAH (dua peristiwa finansial beda, lihat calc.js bullet Bond):
// 1. "Catat Kupon Masuk" — transaksi income BIASA, TANPA assetId (beda dari beli/jual/redeem
//    yang emang perlu dilacak balik ke asset-nya — kupon TIDAK, "Ini transaksi income BIASA...
//    bukan mekanisme baru" per spec) — kupon TIDAK dihitung otomatis (keputusan owner, lihat
//    DECISIONS.md kenapa: pajak PPh final 10%, pembulatan, timing mutasi RDN beda-beda). Sheet
//    ini cuma PRE-FILL akun/kategori/tanggal + estimasi informatif (`bondNextCouponHint`), user
//    tetap input/koreksi manual nominal aktualnya.
// 2. "Cairkan Pokok" — transfer ber-`assetId`+`assetDir:"redeem"` (arah BARU, beda dari "sell":
//    ga nge-adjust `quantity`/qty-tracking — bond ga pakai itu — efeknya flag `redeemed`, di-set
//    manual DI SINI pas create (pola sama openAssetTradeSheet nulis quantity-nya sendiri, BUKAN
//    via hook), reversal-nya (hapus transaksi) lewat db.js `applyAssetQtyEffect()` yang di-extend
//    khusus buat arah "redeem" ini — balikin `redeemed:false`, bukan qty).
function openBondCouponSheet(asset) {
  const accounts = activeAccounts();
  if (accounts.length === 0) {
    toast("Buat akun dulu di Settings ⚙️");
    location.hash = "#/settings";
    return;
  }
  const defaultAcctId = asset.couponAccountId && accounts.some((a) => a.id === asset.couponAccountId)
    ? asset.couponAccountId : accounts[0].id;
  const hint = bondNextCouponHint(asset);

  const el = openSheet(`
    ${sheetHead(`Catat Kupon: ${escapeHtml(assetTitle(asset))}`)}
    ${hint ? `<div class="sub" style="margin-bottom:10px">💡 Kupon berikutnya ${hint.nextDate}: ≈ ${fmtIDR(hint.estAmount)} (sebelum pajak)</div>` : ""}
    <input id="bc-amount" class="amount-input" inputmode="numeric" placeholder="0" autocomplete="off" />
    <label>Ke Akun</label>
    <select id="bc-account">
      ${accounts.map((a) => `<option value="${a.id}" ${a.id === defaultAcctId ? "selected" : ""}>${escapeHtml(a.name)} (${a.currency})</option>`).join("")}
    </select>
    <div class="row">
      <div><label>Tanggal</label><input id="bc-date" type="date" value="${todayStr()}" /></div>
      <div><label>Jam</label><input id="bc-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="bc-note" type="text" value="Kupon ${escapeHtml(assetTitle(asset))}" />
    <button id="bc-save" class="btn btn-primary btn-block" style="margin-top:18px">Simpan</button>
  `);
  const amountInput = el.querySelector("#bc-amount");
  attachThousands(amountInput);
  setTimeout(() => amountInput.focus(), 250);
  el.querySelector("[data-close]").onclick = closeSheet;

  el.querySelector("#bc-save").onclick = async () => {
    const amount = parseAmount(amountInput.value);
    const accountId = el.querySelector("#bc-account").value;
    const date = el.querySelector("#bc-date").value;
    const time = el.querySelector("#bc-time").value || DEFAULT_TX_TIME;
    const note = el.querySelector("#bc-note").value.trim();
    if (!amount || amount <= 0) return toast("Isi nominal kupon");
    if (!date) return toast("Tanggal belum diisi");
    closeSheet();
    // categoryId "cat_bunga" ("Bunga & Dividen") — preset category, udah ada dari seedIfNeeded()
    // sejak awal, ga perlu ensurePresetCategories() baru.
    await add("transactions", {
      type: "income", amount, date, time, month: monthOf(date),
      accountId, categoryId: "cat_bunga",
      note: note || `Kupon ${assetTitle(asset)}`,
    });
    toast("Kupon tercatat ✓");
  };
}

// Export — dipakai home.js `openTxDetail()` buat routing transaksi ber-`assetDir:"redeem"`.
export function openBondRedeemSheet(asset, existingTx = null) {
  if (existingTx) {
    const acct = state.accounts.find((a) => a.id === existingTx.accountId);
    const el = openSheet(`
      ${sheetHead("Detail Pencairan Pokok")}
      <div class="sub" style="margin-bottom:10px">Ga bisa diedit — hapus &amp; catat ulang.</div>
      <div class="table-like">
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Bond</span><span>${escapeHtml(assetTitle(asset))}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Pokok Cair</span><span>${fmtMoney(existingTx.amount, acct?.currency)}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Ke Akun</span><span>${escapeHtml(acct?.name || "?")}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Tanggal</span><span>${existingTx.date}</span></div>
      </div>
      <button id="br-delete" class="btn btn-danger btn-block" style="margin-top:18px">Hapus &amp; Batalkan Pencairan</button>
    `);
    el.querySelector("[data-close]").onclick = closeSheet;
    el.querySelector("#br-delete").onclick = async () => {
      if (!confirmDialog("Batalkan pencairan pokok ini? Bond bakal aktif lagi (status belum dicairkan).")) return;
      closeSheet();
      // Reversal flag `redeemed` DIPUSATKAN di db.js remove() (hook applyAssetQtyEffect, pola
      // sama reversal quantity buy/sell) — bukan manual di sini.
      await remove("transactions", existingTx.id);
      toast("Pencairan dibatalkan, bond aktif lagi");
    };
    return;
  }

  const accounts = activeAccounts();
  if (accounts.length === 0) {
    toast("Buat akun dulu di Settings ⚙️");
    location.hash = "#/settings";
    return;
  }
  const principal = Number(asset.principal) || 0;
  const defaultAcctId = asset.maturityAccountId && accounts.some((a) => a.id === asset.maturityAccountId)
    ? asset.maturityAccountId : accounts[0].id;
  const isPastMaturity = asset.maturityDate && asset.maturityDate <= todayStr();

  const el = openSheet(`
    ${sheetHead(`Cairkan Pokok: ${escapeHtml(assetTitle(asset))}`)}
    ${!isPastMaturity ? `<div class="sub" style="margin-bottom:10px">⚠️ Belum jatuh tempo (${asset.maturityDate || "?"})</div>` : ""}
    <label>Nominal Pokok</label>
    <input id="br-amount" class="amount-input" inputmode="numeric" value="${fmtNum(principal)}" autocomplete="off" />
    <label>Ke Akun</label>
    <select id="br-account">
      ${accounts.map((a) => `<option value="${a.id}" ${a.id === defaultAcctId ? "selected" : ""}>${escapeHtml(a.name)} (${a.currency})</option>`).join("")}
    </select>
    <div class="row">
      <div><label>Tanggal</label><input id="br-date" type="date" value="${isPastMaturity ? todayStr() : (asset.maturityDate || todayStr())}" /></div>
      <div><label>Jam</label><input id="br-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="br-note" type="text" placeholder="cth: jatuh tempo" />
    <button id="br-save" class="btn btn-primary btn-block" style="margin-top:18px">Konfirmasi Cairkan Pokok</button>
  `);
  const amountInput = el.querySelector("#br-amount");
  attachThousands(amountInput);
  el.querySelector("[data-close]").onclick = closeSheet;

  el.querySelector("#br-save").onclick = async () => {
    const amount = parseAmount(amountInput.value);
    const accountId = el.querySelector("#br-account").value;
    const date = el.querySelector("#br-date").value;
    const time = el.querySelector("#br-time").value || DEFAULT_TX_TIME;
    const note = el.querySelector("#br-note").value.trim();
    if (!amount || amount <= 0) return toast("Isi nominal pokok");
    if (!date) return toast("Tanggal belum diisi");
    if (!confirmDialog(`Cairkan pokok Rp ${fmtNum(amount)}? Bond ditandai selesai (redeemed).`)) return;
    closeSheet();
    await patch("assets", asset.id, { redeemed: true });
    await add("transactions", {
      type: "transfer", amount, date, time, month: monthOf(date),
      accountId, toAccountId: null, categoryId: null,
      assetId: asset.id, assetDir: "redeem",
      note: note || `Cairkan pokok ${assetTitle(asset)}`,
    });
    toast("Pokok obligasi dicairkan ✓");
  };
}

// ================= Fixed Assets: Jual (CAPEX) / Cairkan (JHT) =================
// Nominal default = nilai terakhir (capex: nilai buku susut; jht: saldo), BISA diedit — harga jual
// barang bisa di atas/bawah nilai buku. CAPEX selalu dijual PENUH → `redeemed:true` + transfer
// `assetDir:"redeem"` (akun dikredit; flag & reversal reuse jalur bond). JHT: nominal < saldo =
// pencairan SEBAGIAN (`manualPrice` dikurangi, transfer `assetDir:"sell"` tanpa qty, reversal
// db.js cabang jht); nominal ≥ saldo = penuh (`redeemed`). Selisih vs nilai buku CAPEX cuma
// ditampilin sebagai insight, ga dilacak sebagai realized P&L (v1). Export — dipakai home.js
// openTxDetail() buat SEMUA transaksi ber-assetId milik capex/jht.
export function openFixedAssetSellSheet(asset, existingTx = null) {
  const isCapex = asset.type === "capex";
  const verb = isCapex ? "Jual" : "Cairkan";
  if (existingTx) {
    const acct = state.accounts.find((a) => a.id === existingTx.accountId);
    const partial = existingTx.assetDir === "sell";
    const isBuy = existingTx.assetDir === "buy"; // pembelian awal dari Tambah Asset (capex)
    const el = openSheet(`
      ${sheetHead(`Detail ${isBuy ? "Pembelian" : verb}: ${escapeHtml(assetTitle(asset, true))}`)}
      <div class="sub" style="margin-bottom:10px">Ga bisa diedit — hapus &amp; catat ulang.</div>
      <div class="table-like">
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Jenis</span><span>${isBuy ? "Pembelian" : partial ? "Pencairan sebagian" : isCapex ? "Dijual (penuh)" : "Pencairan penuh"}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Nominal</span><span>${fmtMoney(existingTx.amount, acct?.currency)}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">${isBuy ? "Dari" : "Ke"} Akun</span><span>${escapeHtml(acct?.name || "?")}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Tanggal</span><span>${existingTx.date}${existingTx.time ? ` ${existingTx.time}` : ""}</span></div>
        ${existingTx.note ? `<div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Catatan</span><span>${escapeHtml(existingTx.note)}</span></div>` : ""}
      </div>
      <button id="fs-delete" class="btn btn-danger btn-block" style="margin-top:18px">Hapus Transaksi</button>
    `);
    el.querySelector("[data-close]").onclick = closeSheet;
    el.querySelector("#fs-delete").onclick = async () => {
      if (!confirmDialog(isBuy ? "Hapus transaksi pembelian ini? Saldo akun balik, asset-nya tetap ada." : partial ? "Hapus pencairan ini? Saldo JHT dibalikin." : `Hapus transaksi ini? Asset bakal aktif lagi (belum ${isCapex ? "dijual" : "dicairkan"}).`)) return;
      closeSheet();
      await remove("transactions", existingTx.id); // reversal lewat hook db.js
      toast("Dihapus, asset disesuaikan");
    };
    return;
  }

  const accounts = activeAccounts().filter((a) => !isCreditAccount(a));
  if (accounts.length === 0) {
    toast("Buat akun dulu di Settings ⚙️");
    location.hash = "#/settings";
    return;
  }
  const bookValue = isCapex ? capexLocalValue(asset) : Number(asset.manualPrice) || 0;
  const el = openSheet(`
    ${sheetHead(`${verb}: ${escapeHtml(assetTitle(asset, true))}`)}
    <label>${isCapex ? "Harga jual" : "Nominal dicairkan"} (${asset.currency})</label>
    <input id="fs-amount" class="amount-input" inputmode="numeric" value="${fmtNum(Math.round(bookValue))}" autocomplete="off" />
    <div id="fs-hint" class="sub" style="margin-top:4px"></div>
    <label>Ke Akun</label>
    <select id="fs-account">${accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${a.currency})</option>`).join("")}</select>
    <div class="row">
      <div><label>Tanggal</label><input id="fs-date" type="date" value="${todayStr()}" /></div>
      <div><label>Jam</label><input id="fs-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="fs-note" type="text" placeholder="${isCapex ? "cth: dijual ke teman" : "cth: klaim JHT"}" />
    <button id="fs-save" class="btn btn-primary btn-block" style="margin-top:18px">${isCapex ? "Catat Penjualan" : "Catat Pencairan"}</button>
  `);
  const amountInput = el.querySelector("#fs-amount");
  const hint = el.querySelector("#fs-hint");
  attachThousands(amountInput);
  el.querySelector("[data-close]").onclick = closeSheet;
  const updateHint = () => {
    const amt = parseAmount(amountInput.value);
    if (isCapex) {
      const diff = amt - bookValue;
      hint.innerHTML = `Nilai buku ${blurNum(fmtMoneyPlain(bookValue, asset.currency))} → selisih ${diff >= 0 ? "+" : "−"}${blurNum(fmtMoneyPlain(Math.abs(diff), asset.currency))}`;
    } else {
      const full = amt >= bookValue - 0.5;
      hint.innerHTML = full
        ? `Saldo ${blurNum(fmtMoneyPlain(bookValue, asset.currency))} dicairkan PENUH`
        : `Sebagian — sisa saldo ${blurNum(fmtMoneyPlain(bookValue - amt, asset.currency))}`;
    }
  };
  amountInput.addEventListener("input", updateHint);
  updateHint();

  el.querySelector("#fs-save").onclick = async () => {
    const amount = parseAmount(amountInput.value);
    const accountId = el.querySelector("#fs-account").value;
    const date = el.querySelector("#fs-date").value;
    const time = el.querySelector("#fs-time").value || DEFAULT_TX_TIME;
    const note = el.querySelector("#fs-note").value.trim();
    if (!amount || amount <= 0) return toast("Isi nominalnya dulu");
    if (!date) return toast("Tanggal belum diisi");
    const full = isCapex || amount >= bookValue - 0.5;
    if (!confirmDialog(full
      ? `${verb} ${assetTitle(asset, true)} ${fmtMoneyPlain(amount, asset.currency)}? Asset ditandai ${isCapex ? "terjual" : "dicairkan"}.`
      : `Cairkan ${fmtMoneyPlain(amount, asset.currency)}? Sisa saldo ${fmtMoneyPlain(bookValue - amount, asset.currency)}.`)) return;
    closeSheet();
    if (full) await patch("assets", asset.id, { redeemed: true });
    else await patch("assets", asset.id, { manualPrice: bookValue - amount, manualPriceUpdatedAt: date });
    await add("transactions", {
      type: "transfer", amount, date, time, month: monthOf(date),
      accountId, toAccountId: null, categoryId: null,
      assetId: asset.id, assetDir: full ? "redeem" : "sell",
      note: note || `${verb} ${assetTitle(asset, true)}`,
    });
    toast(full ? `${isCapex ? "Penjualan" : "Pencairan"} tercatat ✓ — asset kosong, bisa dihapus di Edit Asset` : "Pencairan sebagian tercatat ✓", 3500);
  };
}

// ================= Catat Pembelian / Penjualan (TASK-3) =================
// Beli = transfer keluar dari akun ke "asset" (pola persis topup goal toGoalId): accountId =
// SUMBER (didebit), ga ada akun yang kekredit. Jual = kebalikannya, accountId jadi akun TUJUAN
// (dikredit) — pola sama withdraw goal (lihat store.js accountBalances()). Field id-nya SATU
// (`assetId`, sama buat keduanya) + field arah eksplisit `assetDir` ("buy"|"sell") — beda dari
// goal yang pakai DUA field id (toGoalId/fromGoalId) buat encode arah; di sini eksplisit field
// arah dipilih karena paling sedikit ambiguitas (satu identitas asset, satu penanda arah jelas).
//
// Weighted average buy price otomatis (avgBaru = (qtyLama×avgLama + qtyBaru×hargaBaru) /
// (qtyLama+qtyBaru)) — TASK-4 digabung ke sini karena tanpa itu fitur "Catat Pembelian" bakal
// langsung ngerusak avgBuyPrice di pemakaian pertama (setengah-jadi). Jual: qty berkurang,
// avgBuyPrice TIDAK berubah (konvensi standar) — realized P&L ga dilacak di v1, cukup di note.
//
// Edit SENGAJA TIDAK didukung (beda dari topup/withdraw goal yang full CRUD) — weighted average
// ga bisa di-reverse dengan aman kalau transaksi lama diedit ulang (butuh replay history buat
// rekonstruksi avg sebelumnya). Klik dari History cuma buka detail read-only + Hapus (hapus
// me-reverse QUANTITY doang secara exact, avgBuyPrice ga ikut di-reverse — dikasih tau eksplisit
// ke user, arahkan ke Edit Asset kalau perlu koreksi manual). Salah catat → hapus + catat ulang.
// `opts` (dipakai recurring-sheet.js buat reminder DCA, lihat bullet `recurring` di CLAUDE.md):
// {prefillAmount, prefillAccountId, prefillDate, onSaved}. Cuma relevan buat transaksi BARU
// (existingTx null) — nominal DCA di-render sebagai field terpisah yang bantu ngitung qty dari
// harga yang diisi manual (harga tetap ga di-prefill, beda tiap bulan), bukan meng-auto-post.
// `onSaved` dipanggil SETELAH transaksi beneran tersimpan, biar caller (recurring-sheet.js) bisa
// nge-set `lastPostedMonth` hanya kalau user benar-benar nyimpen, bukan pas tombol diklik.
// Asset qtyless (lump-sum, "Jumlah N/A") dispatch ke sheet KHUSUS (openQtylessTradeSheet, di
// bawah) — bukan openAssetTradeSheet biasa, field-nya beda total (nominal langsung, ga ada
// qty×harga/unit).
// Bond ikut jalur qtyless buat DETAIL transaksi (pembelian awal dari Tambah Asset = lump-sum tanpa
// qty) — tombol trade bond sendiri di-hide, jadi path "new" ga pernah kepanggil buat bond.
export function openAssetBuySheet(asset, existingTx = null, opts = {}) {
  if (asset.qtyless === true || asset.type === "bond") return openQtylessTradeSheet(asset, "buy", existingTx, opts);
  openAssetTradeSheet(asset, "buy", existingTx, opts);
}
export function openAssetSellSheet(asset, existingTx = null, opts = {}) {
  if (asset.qtyless === true || asset.type === "bond") return openQtylessTradeSheet(asset, "sell", existingTx, opts);
  openAssetTradeSheet(asset, "sell", existingTx, opts);
}

// Akun buat beli/jual asset DIBATASI yang se-currency sama asset-nya: `amount` transaksi dihitung
// dalam currency asset dan didebit/dikredit mentah ke akun (ga ada field kurs di sheet trade), jadi
// akun beda currency bakal kepotong angka yang salah (saham USD dari akun IDR = "Rp 500", bukan
// $500). Butuh lintas currency → Transfer dulu (FAB, ada field kurs) ke akun yang se-currency.
// Return null (+ toast) kalau ga ada akun yang cocok.
function tradeAccountsFor(asset) {
  const cur = asset.currency || "IDR";
  const accounts = activeAccounts().filter((a) => (a.currency || "IDR") === cur);
  if (accounts.length > 0) return accounts;
  if (activeAccounts().length === 0) {
    toast("Buat akun dulu di Settings ⚙️");
    location.hash = "#/settings";
  } else {
    toast(`Belum ada akun ${cur} — bikin akun ${cur} & transfer dulu ke sana`, 3500);
  }
  return null;
}

function openAssetTradeSheet(asset, dir, existingTx, opts = {}) {
  const isBuy = dir === "buy";

  if (existingTx) {
    const acct = state.accounts.find((a) => a.id === existingTx.accountId);
    const el = openSheet(`
      ${sheetHead(isBuy ? "Detail Pembelian" : "Detail Penjualan")}
      <div class="sub" style="margin-bottom:10px">Ga bisa diedit — hapus &amp; catat ulang.</div>
      <div class="table-like">
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Asset</span><span>${escapeHtml(assetTitle(asset))}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Jumlah</span><span>${blurNum(asset.type === "stock_id" ? `${fmtNum(existingTx.assetQty)} lot` : String(existingTx.assetQty))}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Harga/unit</span><span>${fmtMoney(existingTx.assetPrice, asset.currency)}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">${isBuy ? "Dari" : "Ke"} Akun</span><span>${escapeHtml(acct?.name || "?")}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Tanggal</span><span>${existingTx.date}</span></div>
      </div>
      <button id="at-delete" class="btn btn-danger btn-block" style="margin-top:18px">Hapus Transaksi</button>
    `);
    el.querySelector("[data-close]").onclick = closeSheet;
    el.querySelector("#at-delete").onclick = async () => {
      if (!confirmDialog(`Hapus transaksi ini? Qty disesuaikan, avg buy price TIDAK di-reverse.`)) return;
      closeSheet();
      // Reversal quantity DIPUSATKAN di db.js remove() (hook, pola sama debt) — bukan manual
      // di sini, biar jalur hapus lain (mis. bulkDelete) bisa manggil logic yang sama.
      await remove("transactions", existingTx.id);
      toast("Transaksi dihapus, qty asset disesuaikan");
    };
    return;
  }

  const accounts = tradeAccountsFor(asset);
  if (!accounts) return;
  const curQty = Number(asset.quantity) || 0;
  const curAvg = Number(asset.avgBuyPrice) || 0;
  const qtyLabel = asset.type === "stock_id" ? "Jumlah (lot)" : "Jumlah";

  const el = openSheet(`
    ${sheetHead(isBuy ? `Catat Pembelian: ${escapeHtml(assetTitle(asset))}` : `Catat Penjualan: ${escapeHtml(assetTitle(asset))}`)}
    ${opts.prefillAmount ? `
    <div class="sub" style="margin-bottom:10px">📅 DCA rutin</div>
    <label>Nominal (Rp)</label>
    <input id="at-nominal" class="amount-input" inputmode="numeric" autocomplete="off" />
    <div class="sub" style="margin-top:2px">Jumlah keitung otomatis dari nominal ÷ harga.</div>` : ""}
    <label>${qtyLabel}</label>
    <input id="at-qty" inputmode="decimal" placeholder="0" autocomplete="off" />
    <label>Harga / unit (${asset.currency})</label>
    <input id="at-price" inputmode="decimal" placeholder="${curAvg || 0}" autocomplete="off" />
    <div id="at-hint" class="sub" style="margin-top:4px"></div>
    <label>${isBuy ? "Dari Akun" : "Ke Akun"}</label>
    <select id="at-account">
      ${accounts.map((a) => `<option value="${a.id}" ${a.id === (opts.prefillAccountId || accounts[0].id) ? "selected" : ""}>${escapeHtml(a.name)} (${a.currency})</option>`).join("")}
    </select>
    <div class="row">
      <div><label>Tanggal</label><input id="at-date" type="date" value="${opts.prefillDate || todayStr()}" /></div>
      <div><label>Jam</label><input id="at-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="at-note" type="text" placeholder="${isBuy ? "cth: nambah posisi" : "cth: profit taking"}" />
    <button id="at-save" class="btn btn-primary btn-block" style="margin-top:18px">Simpan</button>
  `);

  const qtyInput = el.querySelector("#at-qty");
  const priceInput = el.querySelector("#at-price");
  const nominalInput = el.querySelector("#at-nominal");
  const hint = el.querySelector("#at-hint");
  setTimeout(() => (nominalInput ? priceInput : qtyInput).focus(), 250);
  el.querySelector("[data-close]").onclick = closeSheet;

  const parseDec = (v) => parseFloat(String(v).replace(",", ".")) || 0;

  const updateHint = () => {
    const qty = parseDec(qtyInput.value);
    const price = parseDec(priceInput.value);
    // innerHTML + blurNum() di sini (bukan textContent kayak sebelumnya) — hint ini nampilin avg
    // buy price & qty dimiliki, read-only info yang sama sensitifnya kayak yang lain, harus ikut
    // blur mode juga.
    if (isBuy) {
      if (qty > 0 && price > 0) {
        const newAvg = (curQty * curAvg + qty * price) / (curQty + qty);
        hint.innerHTML = `Avg buy: ${blurNum(fmtNum(curAvg))} → ${blurNum(fmtNum(Math.round(newAvg * 100) / 100))}`;
      } else {
        hint.innerHTML = curQty > 0 ? `Avg buy sekarang: ${blurNum(fmtNum(curAvg))}` : "";
      }
    } else {
      hint.innerHTML = `Dimiliki sekarang: ${blurNum(asset.type === "stock_id" ? `${fmtNum(curQty)} lot` : String(curQty))}`;
    }
  };
  qtyInput.addEventListener("input", updateHint);
  priceInput.addEventListener("input", updateHint);
  updateHint();

  if (nominalInput) {
    attachThousands(nominalInput);
    nominalInput.value = fmtNum(opts.prefillAmount);
    // Nominal DCA / harga = qty — dibulatkan ke lot penuh buat stock_id (ga bisa beli
    // pecahan lot), dibiarin desimal buat tipe lain. Tetep bisa diedit manual abis ke-isi.
    const recomputeQtyFromNominal = () => {
      const nominal = parseAmount(nominalInput.value);
      const price = parseDec(priceInput.value);
      if (nominal > 0 && price > 0) {
        const rawQty = nominal / (price * (asset.type === "stock_id" ? 100 : 1));
        const qty = asset.type === "stock_id" ? Math.floor(rawQty) : Math.round(rawQty * 10000) / 10000;
        qtyInput.value = qty > 0 ? String(qty) : "";
        updateHint();
      }
    };
    nominalInput.addEventListener("input", recomputeQtyFromNominal);
    priceInput.addEventListener("input", recomputeQtyFromNominal);
  }

  el.querySelector("#at-save").onclick = async () => {
    const qty = parseDec(qtyInput.value);
    const price = parseDec(priceInput.value);
    const accountId = el.querySelector("#at-account").value;
    const date = el.querySelector("#at-date").value;
    const time = el.querySelector("#at-time").value || DEFAULT_TX_TIME;
    const note = el.querySelector("#at-note").value.trim();

    if (!qty || qty <= 0) return toast("Isi jumlah unit");
    if (!price || price <= 0) return toast("Isi harga per unit");
    if (!date) return toast("Tanggal belum diisi");
    if (!isBuy && qty > curQty) {
      return toast(`Ga bisa jual lebih dari yang dimiliki (${asset.type === "stock_id" ? fmtNum(curQty) + " lot" : curQty})`);
    }

    const shares = asset.type === "stock_id" ? qty * 100 : qty;
    const amount = shares * price;
    const newQty = isBuy ? curQty + qty : curQty - qty;
    const newAvg = isBuy && curQty + qty > 0 ? (curQty * curAvg + qty * price) / (curQty + qty) : curAvg;

    closeSheet();
    await patch("assets", asset.id, {
      quantity: newQty,
      avgBuyPrice: isBuy ? Math.round(newAvg * 100) / 100 : curAvg,
    });
    await add("transactions", {
      type: "transfer", amount, date, time, month: monthOf(date),
      accountId, toAccountId: null, categoryId: null,
      assetId: asset.id, assetDir: dir, assetQty: qty, assetPrice: price,
      note: note || `${isBuy ? "Beli" : "Jual"} ${assetTitle(asset)}`,
    });
    opts.onSaved?.();
    // Jual habis → posisi kosong, asset-nya boleh dihapus (transaksi tetap ada, lihat openAssetSheet).
    toast(isBuy ? "Pembelian tercatat ✓" : newQty <= 0 ? "Penjualan tercatat ✓ — posisi kosong, bisa dihapus di Edit Asset" : "Penjualan tercatat ✓", newQty <= 0 && !isBuy ? 4000 : 2200);
  };
}

// ================= Qtyless / "Jumlah N/A" trades (lump-sum posisi tunggal) =================
// Beda TOTAL dari openAssetTradeSheet di atas — ga ada qty×harga/unit sama sekali, cuma SATU
// nominal langsung. Beli: nominal nambah `manualPrice` (nilai sekarang) DAN `avgBuyPrice` (total
// modal/cost) — asumsi wajar abis nambah duit, nilai hari itu minimal segitu (user tetap bisa
// koreksi manual lewat form Edit Asset kalau nilai pasarnya beda). Jual/tarik: nominal ngurangin
// `manualPrice` doang, `avgBuyPrice` TETAP — pola SAMA kayak konvensi jual asset biasa (cost basis
// ga ikut di-reverse pas jual, lihat openAssetTradeSheet). `quantity` SELALU 1, ga pernah
// disentuh oleh sheet ini sama sekali (baik buy maupun sell).
// Piutang (tipe `receivable`, lihat calc.js) LEWAT SHEET INI JUGA (qtyless dipaksa true) — cuma
// label-nya yang beda: "buy" = kasih pinjaman (akun didebit, sisa piutang & total dipinjamkan
// naik), "sell" = terima pembayaran (akun dikredit, sisa piutang turun). Mekanisme, guard, reversal
// (db.js), dan bulkDelete SAMA PERSIS — jangan bikin sheet terpisah buat piutang.
function openQtylessTradeSheet(asset, dir, existingTx, opts = {}) {
  const isBuy = dir === "buy";
  const isRecv = isReceivable(asset);
  const who = asset.debtorName || assetTitle(asset, true);
  const L = isRecv ? {
    detailTitle: isBuy ? "Detail Pinjaman Keluar" : "Detail Pembayaran Claim",
    title: isBuy ? `Kasih Pinjaman: ${escapeHtml(who)}` : `Terima Pembayaran: ${escapeHtml(who)}`,
    amountLabel: isBuy ? "Nominal Pinjaman" : "Nominal Pembayaran",
    valueWord: "Sisa claim", costWord: "Total dipinjamkan",
    notePh: isBuy ? "cth: pinjam buat modal" : "cth: cicilan pertama",
    defaultNote: isBuy ? `Pinjamkan ke ${who}` : `Pembayaran claim ${who}`,
    overMsg: "Ga bisa terima lebih dari sisa claim",
    okToast: isBuy ? "Pinjaman tercatat ✓" : "Pembayaran tercatat ✓",
    deleteConfirm: `Hapus transaksi ${isBuy ? "pinjaman" : "pembayaran"} ini? Sisa claim bakal disesuaikan lagi.`,
  } : {
    detailTitle: isBuy ? "Detail Pembelian" : "Detail Penjualan/Penarikan",
    title: isBuy ? `Catat Pembelian: ${escapeHtml(assetTitle(asset))}` : `Catat Penjualan/Penarikan: ${escapeHtml(assetTitle(asset))}`,
    amountLabel: isBuy ? "Nominal Pembelian" : "Nominal Penjualan/Penarikan",
    valueWord: "Nilai", costWord: "Modal",
    notePh: isBuy ? "cth: nambah setoran" : "cth: tarik sebagian",
    defaultNote: `${isBuy ? "Setor" : "Tarik"} ${assetTitle(asset)}`,
    overMsg: null,
    okToast: isBuy ? "Pembelian tercatat ✓" : "Penjualan/penarikan tercatat ✓",
    deleteConfirm: `Hapus transaksi ${isBuy ? "pembelian" : "penjualan/penarikan"} ini? Nilai${isBuy ? " & modal" : ""} asset bakal disesuaikan lagi.`,
  };

  if (existingTx) {
    const acct = state.accounts.find((a) => a.id === existingTx.accountId);
    const el = openSheet(`
      ${sheetHead(L.detailTitle)}
      <div class="sub" style="margin-bottom:10px">Ga bisa diedit — hapus &amp; catat ulang.</div>
      <div class="table-like">
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Asset</span><span>${escapeHtml(assetTitle(asset))}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Nominal</span><span>${fmtMoney(existingTx.amount, asset.currency)}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">${isBuy ? "Dari" : "Ke"} Akun</span><span>${escapeHtml(acct?.name || "?")}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Tanggal</span><span>${existingTx.date}</span></div>
      </div>
      ${isRecv ? `<div id="qt-link-wrap" style="margin-top:10px"></div><div id="qt-photo-wrap" style="margin-top:10px"></div>` : ""}
      <button id="qt-delete" class="btn btn-danger btn-block" style="margin-top:18px">Hapus Transaksi</button>
    `);
    el.querySelector("[data-close]").onclick = closeSheet;
    if (isRecv) {
      renderTxPhoto(el.querySelector("#qt-photo-wrap"), existingTx);
      renderTxLink(el.querySelector("#qt-link-wrap"), existingTx);
    }
    el.querySelector("#qt-delete").onclick = async () => {
      if (!confirmDialog(L.deleteConfirm)) return;
      closeSheet();
      // Reversal DIPUSATKAN di db.js remove() (hook applyAssetQtyEffect, cabang qtyless) — bukan
      // manual di sini, pola sama trade biasa/redeem.
      await remove("transactions", existingTx.id);
      toast("Transaksi dihapus, nilai asset disesuaikan");
    };
    return;
  }

  const accounts = tradeAccountsFor(asset);
  if (!accounts) return;
  const curValue = Number(asset.manualPrice) || 0;
  const curCost = Number(asset.avgBuyPrice) || 0;

  const el = openSheet(`
    ${sheetHead(L.title)}
    <label>${L.amountLabel} (${asset.currency})</label>
    <input id="qt-amount" class="amount-input" inputmode="numeric" placeholder="0" autocomplete="off" />
    <div id="qt-hint" class="sub" style="margin-top:4px"></div>
    <label>${isBuy ? "Dari Akun" : "Ke Akun"}</label>
    <select id="qt-account">
      ${accounts.map((a) => `<option value="${a.id}" ${a.id === (opts.prefillAccountId || accounts[0].id) ? "selected" : ""}>${escapeHtml(a.name)} (${a.currency})</option>`).join("")}
    </select>
    <div class="row">
      <div><label>Tanggal</label><input id="qt-date" type="date" value="${opts.prefillDate || todayStr()}" /></div>
      <div><label>Jam</label><input id="qt-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="qt-note" type="text" placeholder="${L.notePh}" />
    ${isRecv ? photoFieldHtml("qt") + linkFieldHtml("qt") : ""}
    <button id="qt-save" class="btn btn-primary btn-block" style="margin-top:18px">Simpan</button>
  `);

  const amountInput = el.querySelector("#qt-amount");
  const hint = el.querySelector("#qt-hint");
  attachThousands(amountInput);
  setTimeout(() => amountInput.focus(), 250);
  el.querySelector("[data-close]").onclick = closeSheet;
  const photo = isRecv ? attachPhotoInput(el, "qt") : null;

  const updateHint = () => {
    const amt = parseAmount(amountInput.value);
    if (!amt) {
      hint.innerHTML = `${L.valueWord} sekarang: ${blurNum(fmtMoneyPlain(curValue, asset.currency))} · ${L.costWord}: ${blurNum(fmtMoneyPlain(curCost, asset.currency))}`;
      return;
    }
    if (isBuy) {
      hint.innerHTML = `${L.valueWord}: ${blurNum(fmtMoneyPlain(curValue, asset.currency))} → ${blurNum(fmtMoneyPlain(curValue + amt, asset.currency))} · ${L.costWord}: ${blurNum(fmtMoneyPlain(curCost, asset.currency))} → ${blurNum(fmtMoneyPlain(curCost + amt, asset.currency))}`;
    } else {
      hint.innerHTML = `${L.valueWord}: ${blurNum(fmtMoneyPlain(curValue, asset.currency))} → ${blurNum(fmtMoneyPlain(Math.max(0, curValue - amt), asset.currency))}${isRecv ? (curValue - amt <= 0.5 ? " · lunas ✓" : "") : ` (modal tetep ${blurNum(fmtMoneyPlain(curCost, asset.currency))})`}`;
    }
  };
  amountInput.addEventListener("input", updateHint);
  updateHint();

  el.querySelector("#qt-save").onclick = async () => {
    const amount = parseAmount(amountInput.value);
    const accountId = el.querySelector("#qt-account").value;
    const date = el.querySelector("#qt-date").value;
    const time = el.querySelector("#qt-time").value || DEFAULT_TX_TIME;
    const note = el.querySelector("#qt-note").value.trim();

    if (!amount || amount <= 0) return toast("Isi nominalnya dulu");
    if (!date) return toast("Tanggal belum diisi");
    const linkUrl = isRecv ? normalizeLink(el.querySelector("#qt-link").value) : null;
    if (linkUrl === false) return toast("Link ga valid (harus http/https)");
    if (!isBuy && amount > curValue + 0.5) {
      return toast(L.overMsg ? `${L.overMsg} (${fmtMoneyPlain(curValue, asset.currency)})` : `Ga bisa tarik lebih dari nilai sekarang (${fmtMoneyPlain(curValue, asset.currency)})`);
    }

    const newValue = isBuy ? curValue + amount : Math.max(0, curValue - amount);
    const newCost = isBuy ? curCost + amount : curCost; // jual/tarik TIDAK nyentuh modal (pola sama tipe lain)

    closeSheet();
    await patch("assets", asset.id, {
      manualPrice: newValue,
      avgBuyPrice: newCost,
      manualPriceUpdatedAt: todayStr(),
    });
    const txRef = await add("transactions", {
      type: "transfer", amount, date, time, month: monthOf(date),
      accountId, toAccountId: null, categoryId: null,
      assetId: asset.id, assetDir: dir, linkUrl,
      note: note || L.defaultNote,
    });
    if (photo) await savePhoto(photo.get(), txRef.id);
    opts.onSaved?.();
    const emptied = !isBuy && newValue <= 0;
    toast(emptied ? `${L.okToast} — ${isRecv ? "lunas, arsipkan lewat Edit" : "posisi kosong, bisa dihapus di Edit Asset"}` : L.okToast, emptied ? 4000 : 2200);
  };
}

// ================= PIUTANG =================
// Tab sendiri (samping Debt) — piutang itu asset (tipe `receivable`, lihat calc.js) tapi SENGAJA
// dipisah dari tab Assets: bukan investasi, ga punya P&L, dan owner mau liat "siapa utang ke gue"
// sebagai daftar sendiri (kebalikan tab Debt). Data & sheet-nya TETAP yang sama (openAssetSheet /
// openQtylessTradeSheet), cuma tampilannya di sini. Urutan: yang udah bisa ditagih dulu, lalu
// tanggal tagih terdekat, yang lunas paling bawah.
// Piutang arsip (ditutup — lunas atau write-off) ditaruh di section "📦 Arsip" paling bawah,
// nilainya udah 0 (calc.js receivableLocalValue), un-archive lewat Edit. GA ADA hapus buat piutang.
function renderReceivables(root) {
  const today = todayStr();
  const allRecv = state.assets.filter(isReceivable);
  const archived = allRecv.filter((a) => a.isArchived === true);
  const rows = allRecv.filter((a) => a.isArchived !== true).sort((a, b) => {
    const pa = receivableLocalValue(a) <= 0 ? 2 : (a.dueDate && a.dueDate <= today ? 0 : 1);
    const pb = receivableLocalValue(b) <= 0 ? 2 : (b.dueDate && b.dueDate <= today ? 0 : 1);
    if (pa !== pb) return pa - pb;
    return (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
  });
  const total = totalReceivablesIDR();
  const includeReceivables = includeReceivablesSetting();
  const nOverdue = rows.filter((a) => receivableLocalValue(a) > 0 && a.dueDate && a.dueDate <= today).length;

  root.innerHTML = `
    <div class="card">
      ${rows.length > 0 ? `<div class="sub" style="margin-bottom:4px">Total claim: <b style="color:#7fbfba">${fmtIDR(total)}</b>${includeReceivables ? "" : " · di luar Net Worth"}</div>` : ""}
      ${nOverdue > 0 ? `<div class="sub" style="margin-bottom:10px; color:var(--yellow)">⚠️ ${nOverdue} claim udah bisa ditagih</div>` : ""}
      <div id="recv-list">
        ${rows.length === 0 ? `<div class="empty">Ga ada claim aktif. 🎉</div>` : ""}
      </div>
      ${archived.length > 0 ? `<div class="group-head" style="margin-top:14px"><span>📦 Arsip (${archived.length})</span></div><div id="recv-archived"></div>` : ""}
    </div>
    <button id="btn-add-recv" class="btn btn-primary btn-block">＋ Tambah Claim</button>
  `;

  const list = root.querySelector("#recv-list");
  rows.forEach((a) => {
    const sisa = receivableLocalValue(a);
    const isPaid = sisa <= 0;
    const isDue = !isPaid && !!a.dueDate && a.dueDate <= today;
    const div = document.createElement("div");
    div.className = "budget-item";
    div.style.cursor = "pointer";
    div.innerHTML = `
      <div class="budget-top">
        <span class="budget-name">🤝 ${escapeHtml(a.debtorName || "?")} ${isPaid ? '<span class="badge badge-green">Lunas 🎉</span>' : isDue ? '<span class="badge badge-yellow">TAGIH</span>' : ""}</span>
        <span class="budget-nums" style="color:${isPaid ? "var(--green)" : "#7fbfba"}">${fmtMoney(sisa, a.currency)}</span>
      </div>
      <div class="sub">${escapeHtml(a.name || "")}${a.name ? " · " : ""}dipinjamkan ${fmtMoney(a.avgBuyPrice, a.currency)}${a.currency === "USD" ? ` · ≈ ${fmtIDR(assetValueIDR(a))}` : ""}</div>
      <div class="stale-note">${isPaid ? "lunas — arsipkan lewat Edit" : isDue ? `⚠️ udah bisa ditagih sejak ${a.dueDate}` : `bisa ditagih ${a.dueDate || "?"} · sisa per ${a.manualPriceUpdatedAt || "?"}`}</div>
      <div style="margin-top:8px; display:flex; gap:8px;">
        ${isPaid ? "" : `<button class="btn btn-sm" data-pay style="flex:1">💵 Terima Pembayaran</button>`}
        <button class="btn btn-sm" data-lend style="flex:1">🤝 Kasih Pinjaman</button>
        <button class="btn btn-sm" data-edit>✎</button>
      </div>`;
    div.onclick = () => openReceivableDetailSheet(a);
    div.querySelector("[data-pay]")?.addEventListener("click", (e) => { e.stopPropagation(); openAssetSellSheet(a); });
    div.querySelector("[data-lend]").onclick = (e) => { e.stopPropagation(); openAssetBuySheet(a); };
    div.querySelector("[data-edit]").onclick = (e) => { e.stopPropagation(); openAssetSheet(a, root); };
    list.appendChild(div);
  });

  const archList = root.querySelector("#recv-archived");
  archived.forEach((a) => {
    const div = document.createElement("div");
    div.className = "asset-item";
    div.innerHTML = `
      <div>
        <div class="asset-sym" style="font-size:13px; color:var(--muted2)">🤝 ${escapeHtml(a.debtorName || "?")} <span class="badge badge-yellow">arsip</span></div>
        <div class="asset-meta">${escapeHtml(a.name || "")}${a.name ? " · " : ""}dipinjamkan ${fmtMoney(a.avgBuyPrice, a.currency)}${(Number(a.manualPrice) || 0) > 0 ? ` · sisa ${fmtMoney(a.manualPrice, a.currency)} (write-off)` : " · lunas"}</div>
      </div>
      <div class="asset-right"><span class="sub">›</span></div>`;
    div.onclick = () => openReceivableDetailSheet(a);
    archList.appendChild(div);
  });

  root.querySelector("#btn-add-recv").onclick = () => openNewReceivableSheet();
}

// ---- Lampiran foto (cuma jalur piutang: bukti transfer / nota pembayaran) ----
// Input file → dikompres LANGSUNG pas dipilih (compressImage, utils.js) & disimpan di closure;
// baru di-upload (`addAttachment`, db.js) SETELAH transaksinya beneran tersimpan, jadi kalau user
// batal ga ada blob yatim. Gagal kompres/upload = transaksi TETAP tersimpan (foto opsional).
const photoFieldHtml = (prefix) => `
    <label style="margin-top:12px">📎 Foto bukti (opsional)</label>
    <input id="${prefix}-photo" type="file" accept="image/*" />
    <div id="${prefix}-photo-hint" class="sub"></div>`;

// `onReady(dataUrl)` opsional — dipanggil tiap foto selesai dikompres (dipakai jalur "tambah foto
// belakangan" di renderTxPhoto, yang langsung upload tanpa nunggu tombol Simpan).
function attachPhotoInput(el, prefix, onReady) {
  const input = el.querySelector(`#${prefix}-photo`);
  const hint = el.querySelector(`#${prefix}-photo-hint`);
  let dataUrl = null;
  input.onchange = async () => {
    const file = input.files?.[0];
    dataUrl = null;
    if (!file) { hint.textContent = ""; return; }
    hint.textContent = "⏳ kompres foto...";
    try {
      dataUrl = await compressImage(file);
      hint.textContent = `📎 siap (${Math.round(dataUrl.length / 1024)} KB)`;
      if (onReady) await onReady(dataUrl);
    } catch (e) {
      console.warn("photo:", e);
      input.value = "";
      hint.textContent = "⚠️ foto gagal diproses — disimpan tanpa foto";
    }
  };
  return { get: () => dataUrl };
}

async function savePhoto(dataUrl, txId) {
  if (!dataUrl) return null;
  try { return await addAttachment(txId, dataUrl); }
  catch (e) { console.warn("attachment:", e); toast("Transaksi tersimpan, tapi foto gagal diupload", 3500); return null; }
}

// Render foto lampiran transaksi ke dalam `wrap` (fetch on demand dari collection attachments).
// Kalau belum ada foto, kasih input buat nambahin belakangan (bukti nyusul).
async function renderTxPhoto(wrap, tx) {
  if (tx.attachmentId) {
    wrap.innerHTML = `<div class="sub">⏳ memuat foto...</div>`;
    try {
      const att = await getAttachment(tx.attachmentId);
      wrap.innerHTML = att?.data
        ? `<img src="${att.data}" alt="bukti" style="display:block; width:100%; border-radius:10px; margin-top:8px" />`
        : `<div class="sub">⚠️ foto ga ketemu</div>`;
    } catch (e) {
      console.warn("attachment:", e);
      wrap.innerHTML = `<div class="sub">⚠️ foto gagal dimuat (offline & belum pernah dibuka?)</div>`;
    }
    return;
  }
  wrap.innerHTML = photoFieldHtml("late");
  attachPhotoInput(wrap, "late", async (dataUrl) => {
    const id = await savePhoto(dataUrl, tx.id);
    if (id) { toast("Foto tersimpan ✓"); renderTxPhoto(wrap, { ...tx, attachmentId: id }); }
  });
}

// Link bukti di detail transaksi: tampilin kalau ada, kalau belum ada bisa nyusul (patch `linkUrl`).
function renderTxLink(wrap, tx) {
  if (tx.linkUrl) { wrap.innerHTML = linkAnchorHtml(tx.linkUrl); return; }
  wrap.innerHTML = `${linkFieldHtml("late")}<button id="late-link-save" class="btn btn-sm" style="margin-top:6px">Simpan link</button>`;
  wrap.querySelector("#late-link-save").onclick = async () => {
    const url = normalizeLink(wrap.querySelector("#late-link").value);
    if (!url) return toast(url === false ? "Link ga valid (harus http/https)" : "Isi link-nya dulu");
    await patch("transactions", tx.id, { linkUrl: url });
    toast("Link tersimpan ✓");
    renderTxLink(wrap, { ...tx, linkUrl: url });
  };
}

// ================= Piutang baru: potong akun → jadi piutang =================
// Bikin piutang = SATU aksi: dokumen asset `receivable` + transaksi transfer `assetDir:"buy"`
// (akun sumber didebit sebesar pinjaman) — sama persis kayak "Kasih Pinjaman" di piutang yang
// udah ada, cuma asset-nya dibikin dulu. Sumber dana WAJIB dipilih (uang beneran keluar dari akun).
// Piutang yang dibuat lewat form generik Tambah Asset (tipe Piutang, tanpa transaksi) tetap bisa —
// itu buat posisi lama yang uangnya udah keluar sebelum pakai app.
function openNewReceivableSheet() {
  const accounts = activeAccounts().filter((a) => !isCreditAccount(a));
  if (accounts.length === 0) {
    toast("Buat akun dulu di Settings ⚙️");
    location.hash = "#/settings";
    return;
  }
  const el = openSheet(`
    ${sheetHead("🤝 Claim Baru")}
    <input id="nr-amount" class="amount-input" inputmode="numeric" placeholder="0" autocomplete="off" />
    <label>Siapa (peminjam)</label>
    <input id="nr-debtor" placeholder="cth: Budi" />
    <label>Keterangan (opsional)</label>
    <input id="nr-name" placeholder="cth: modal usaha" />
    <label>Dari Akun (sumber dana)</label>
    <select id="nr-account">
      ${accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${a.currency})</option>`).join("")}
    </select>
    <div class="row">
      <div><label>Tanggal</label><input id="nr-date" type="date" value="${todayStr()}" /></div>
      <div><label>Jam</label><input id="nr-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Bisa ditagih (tgl, opsional)</label>
    <input id="nr-due" type="date" />
    <label>Catatan (opsional)</label>
    <input id="nr-note" type="text" placeholder="cth: transfer via BCA" />
    ${photoFieldHtml("nr")}
    ${linkFieldHtml("nr")}
    <button id="nr-save" class="btn btn-primary btn-block" style="margin-top:18px">Simpan</button>
  `);
  const amountInput = el.querySelector("#nr-amount");
  attachThousands(amountInput);
  setTimeout(() => amountInput.focus(), 250);
  el.querySelector("[data-close]").onclick = closeSheet;
  const photo = attachPhotoInput(el, "nr");

  el.querySelector("#nr-save").onclick = async () => {
    const amount = parseAmount(amountInput.value);
    const debtorName = el.querySelector("#nr-debtor").value.trim();
    const name = el.querySelector("#nr-name").value.trim();
    const accountId = el.querySelector("#nr-account").value;
    const acct = accounts.find((a) => a.id === accountId);
    const date = el.querySelector("#nr-date").value;
    const time = el.querySelector("#nr-time").value || DEFAULT_TX_TIME;
    const dueDate = el.querySelector("#nr-due").value || null;
    const note = el.querySelector("#nr-note").value.trim();
    if (!amount || amount <= 0) return toast("Isi nominal pinjamannya");
    if (!debtorName) return toast("Isi siapa peminjamnya");
    if (!date) return toast("Tanggal belum diisi");
    if (dueDate && dueDate < date) return toast("Tanggal tagih sebelum tanggal pinjam");
    const linkUrl = normalizeLink(el.querySelector("#nr-link").value);
    if (linkUrl === false) return toast("Link ga valid (harus http/https)");
    closeSheet();
    const assetRef = await add("assets", {
      type: "receivable", symbol: "", name, debtorName, dueDate,
      quantity: 1, qtyless: true, currency: acct?.currency || "IDR",
      manualPrice: amount, avgBuyPrice: amount, manualPriceUpdatedAt: date, manualOnly: false,
    });
    const txRef = await add("transactions", {
      type: "transfer", amount, date, time, month: monthOf(date),
      accountId, toAccountId: null, categoryId: null,
      assetId: assetRef.id, assetDir: "buy", linkUrl,
      note: note || `Pinjamkan ke ${debtorName}`,
    });
    await savePhoto(photo.get(), txRef.id);
    toast(`Claim ${debtorName} dicatat ✓ — ${acct?.name || "akun"} kepotong ${fmtMoneyPlain(amount, acct?.currency)}`, 3500);
  };
}

// ================= Detail satu piutang: progress + riwayat =================
// Klik item di tab Piutang. Riwayat = semua transaksi ber-assetId piutang ini (pinjaman keluar /
// pembayaran masuk, bisa dicicil berkali-kali — tiap cicilan satu transaksi), klik baris → detail
// transaksi read-only (openAssetBuy/SellSheet path existingTx) yang bisa nampilin foto & hapus.
function openReceivableDetailSheet(a) {
  const sisa = receivableLocalValue(a);
  const lent = Number(a.avgBuyPrice) || 0;
  const paid = Math.max(0, lent - sisa);
  const pct = lent > 0 ? Math.min(100, (paid / lent) * 100) : 0;
  const isPaid = sisa <= 0;
  const today = todayStr();
  const isDue = !isPaid && !!a.dueDate && a.dueDate <= today;
  const txs = state.transactions.filter((t) => t.assetId === a.id);
  const row = (label, val) => `<div style="display:flex; justify-content:space-between; padding:5px 0"><span class="sub">${label}</span><span>${val}</span></div>`;

  const el = openSheet(`
    ${sheetHead(`🤝 ${escapeHtml(a.debtorName || "?")}${a.isArchived ? ' <span class="badge badge-yellow">arsip</span>' : ""}`)}
    ${a.name ? `<div class="sub" style="margin-bottom:8px">${escapeHtml(a.name)}</div>` : ""}
    <div class="progress"><div class="${isPaid ? "p-green" : pct >= 50 ? "p-yellow" : "p-red"}" style="width:${pct}%"></div></div>
    <div class="sub" style="margin-top:4px">Dibayar ${fmtMoney(paid, a.currency)} dari ${fmtMoney(lent, a.currency)} · ${pct.toFixed(0)}%</div>
    <div class="table-like" style="margin-top:10px">
      ${row("Sisa claim", `<b style="color:${isPaid ? "var(--green)" : "#7fbfba"}">${fmtMoney(sisa, a.currency)}</b>`)}
      ${row("Total dipinjamkan", fmtMoney(lent, a.currency))}
      ${row("Bisa ditagih", isPaid ? "✅ Lunas" : isDue ? `<span style="color:var(--yellow)">⚠️ ${a.dueDate} (udah lewat)</span>` : (a.dueDate || "—"))}
    </div>
    <div class="card-title" style="margin-top:14px">Riwayat (${txs.length})</div>
    <div id="rd-list">${txs.length === 0 ? `<div class="empty">Belum ada transaksi.</div>` : ""}</div>
    <div style="margin-top:14px; display:flex; gap:8px;">
      ${isPaid || a.isArchived ? "" : `<button id="rd-pay" class="btn btn-primary" style="flex:1">💵 Terima Pembayaran</button>`}
      ${a.isArchived ? "" : `<button id="rd-lend" class="btn" style="flex:1">🤝 Kasih Pinjaman</button>`}
      <button id="rd-edit" class="btn">✎</button>
    </div>
  `);
  el.querySelector("[data-close]").onclick = closeSheet;
  const list = el.querySelector("#rd-list");
  txs.forEach((t) => {
    const isPay = t.assetDir === "sell";
    const acct = state.accounts.find((x) => x.id === t.accountId);
    const div = document.createElement("div");
    div.className = "tx-item";
    div.innerHTML = `
      <div class="tx-ic">${isPay ? "💵" : "🤝"}</div>
      <div class="tx-main">
        <div class="tx-cat">${isPay ? "Pembayaran" : "Pinjaman keluar"}${t.attachmentId ? " 📎" : ""}${t.linkUrl ? " 🔗" : ""}</div>
        <div class="tx-note">${escapeHtml(t.date)}${t.time ? ` · ${escapeHtml(t.time)}` : ""} · ${escapeHtml(acct?.name || "?")}${t.note ? ` · ${escapeHtml(t.note)}` : ""}</div>
      </div>
      <div class="tx-amt ${isPay ? "income" : "expense"}">${isPay ? "+" : "−"} ${fmtMoney(t.amount, acct?.currency)}</div>`;
    div.onclick = () => (isPay ? openAssetSellSheet(a, t) : openAssetBuySheet(a, t));
    list.appendChild(div);
  });
  el.querySelector("#rd-pay")?.addEventListener("click", () => openAssetSellSheet(a));
  el.querySelector("#rd-lend")?.addEventListener("click", () => openAssetBuySheet(a));
  el.querySelector("#rd-edit").onclick = () => openAssetSheet(a);
}

// ================= LIQUID =================
// Akun kartu kredit TIDAK muncul di tab ini sama sekali (bukan cuma dikelompokkan terpisah) —
// CC sekarang lewat DEBT PATH (lihat calc.js `totalCashIDR()`/`totalDebtIDR()` & DECISIONS.md),
// jadi "Liquid" murni cash beneran, pindahannya (pemakaian kartu) muncul di tab Debt.
function renderCash(root) {
  const accounts = activeAccounts().filter((a) => !isCreditAccount(a));
  const bal = accountBalances();
  const rate = effectiveRate();
  const total = totalCashIDR();

  root.innerHTML = `
    <div class="card">
      <div class="sub" style="margin-bottom:6px">Total cash: <b style="color:var(--blue)">${fmtIDR(total)}</b></div>
      <div id="liq-list">
        ${accounts.length === 0 ? `<div class="empty">Belum ada akun cash.</div>` : ""}
      </div>
      <div class="sub" style="margin-top:10px"><a href="#/accounts" style="color:var(--blue)">Kelola akun →</a></div>
    </div>
  `;

  const list = root.querySelector("#liq-list");
  accounts
    .slice()
    .sort((a, b) => {
      const bv = (x) => (x.currency === "USD" ? (bal[x.id] || 0) * rate : bal[x.id] || 0);
      return bv(b) - bv(a);
    })
    .forEach((a) => {
      const b = bal[a.id] || 0;
      const idr = a.currency === "USD" ? b * rate : b;
      const div = document.createElement("div");
      div.className = "asset-item";
      div.style.cursor = "default";
      div.innerHTML = `
        <span style="width:10px;height:10px;border-radius:50%;background:${a.color || "#8bacd0"};flex-shrink:0"></span>
        <div>
          <div class="asset-sym" style="font-size:13px">${escapeHtml(a.name)}</div>
          <div class="asset-meta">${a.currency}</div>
        </div>
        <div class="asset-right">
          <div class="asset-val">${fmtMoney(b, a.currency)}</div>
          ${a.currency === "USD" ? `<div class="stale-note">≈ ${fmtIDR(idr)}</div>` : ""}
        </div>`;
      list.appendChild(div);
    });
}

// ================= DEBT =================
// Kartu kredit muncul di tab ini SEKARANG (lewat debt path, lihat calc.js & DECISIONS.md) —
// tapi TETAP dipisah jadi section-nya sendiri (bukan dicampur ke list `debts` collection), karena
// konsepnya beda: CC revolving (derived dari saldo akun, klik → openAcctSheet) vs cicilan TETAP
// (monthlyInstalment/dueDay/remainingMonths, klik → openDebtDetailSheet). "Total debt" di atas
// SELALU `totalDebtIDR()` (cicilan + kartu) biar match badge "Debt" di sumtabs atas halaman.
// v2 (pola SAMA persis Piutang): hutang GA BISA DIHAPUS, cuma diarsipkan (section "📦 Arsip" di
// bawah); klik item → detail (progress + riwayat semua transaksi ber-debtId); "Hutang Baru" bisa
// sekalian nyatet dana pinjaman masuk ke akun (transfer `debtDir:"borrow"`); "Bayar Cicilan"
// sheet sendiri (expense ber-debtId + foto/link bukti) — cicilan = banyak transaksi.
function renderDebts(root) {
  const rows = activeDebts().slice().sort((a, b) => (a.dueDay || 99) - (b.dueDay || 99));
  const archived = state.debts.filter((d) => d.isArchived === true);
  const totalInstalment = rows.reduce((s, d) => s + (Number(d.monthlyInstalment) || 0), 0);
  const creditAccounts = state.accounts.filter((a) => isCreditAccount(a) && !a.isArchived);
  const bal = accountBalances();
  const totalCreditDebt = totalCreditDebtIDR();
  const totalDebt = totalDebtIDR();

  root.innerHTML = `
    <div class="card">
      ${(rows.length > 0 || creditAccounts.length > 0) ? `<div class="sub" style="margin-bottom:4px">Total debt: <b style="color:var(--red)">${fmtIDR(totalDebt)}</b>${creditAccounts.length > 0 ? ` (cicilan ${fmtIDR(totalDebt - totalCreditDebt)} + kartu ${fmtIDR(totalCreditDebt)})` : ""}</div>` : ""}
      ${rows.length > 0 ? `<div class="sub" style="margin-bottom:10px">Total cicilan / bulan: <b style="color:var(--red)">${fmtIDR(totalInstalment)}</b></div>` : ""}
      <div id="debt-list">
        ${rows.length === 0 && creditAccounts.length === 0 && archived.length === 0 ? `<div class="empty">Ga ada hutang aktif. 🎉</div>` : ""}
        ${rows.length === 0 && (creditAccounts.length > 0 || archived.length > 0) ? `<div class="empty">Ga ada cicilan aktif. 🎉</div>` : ""}
      </div>
      ${creditAccounts.length > 0 ? `<div class="group-head" style="margin-top:14px"><span>🪪 Kartu Kredit</span></div><div id="debt-credit-list"></div>` : ""}
      ${archived.length > 0 ? `<div class="group-head" style="margin-top:14px"><span>📦 Arsip (${archived.length})</span></div><div id="debt-archived"></div>` : ""}
    </div>
    <button id="btn-add-debt" class="btn btn-primary btn-block">＋ Tambah Hutang / Cicilan</button>
  `;

  const list = root.querySelector("#debt-list");
  const today = new Date().getDate();
  rows.forEach((d) => {
    const div = document.createElement("div");
    div.className = "asset-item";
    const isPaidOff = debtOutstanding(d) <= 0;
    const dueSoon = !isPaidOff && d.dueDay && d.dueDay - today >= 0 && d.dueDay - today <= 3;
    div.innerHTML = `
      <div>
        <div class="asset-sym" style="font-size:13px">${escapeHtml(d.name)} ${isPaidOff ? '<span class="badge badge-green">Lunas 🎉</span>' : ""}${isCreditDebt(d) ? ` <span class="badge badge-blue">💳 ${escapeHtml(state.accounts.find((a) => a.id === d.creditAccountId)?.name || "kartu")}</span>` : ""}</div>
        <div class="asset-meta">cicilan ${fmtIDR(d.monthlyInstalment)}/bln · sisa ${d.remainingMonths ?? "?"} bln${isCreditDebt(d) ? " · udah termasuk utang kartu" : ""}</div>
        ${d.dueDay && !isPaidOff ? `<div class="stale-note">jatuh tempo tgl ${d.dueDay} ${dueSoon ? '<span class="badge badge-yellow">SEGERA</span>' : ""}</div>` : ""}
        ${isPaidOff ? `<div class="stale-note">lunas — arsipkan lewat Edit</div>` : ""}
      </div>
      <div class="asset-right">
        <div class="asset-val" style="color:${isPaidOff ? "var(--green)" : "var(--red)"}">${fmtIDR(d.totalOutstanding)}</div>
        <div class="stale-note">outstanding</div>
      </div>`;
    div.onclick = () => openDebtDetailSheet(d);
    list.appendChild(div);
  });

  if (creditAccounts.length > 0) {
    const creditList = root.querySelector("#debt-credit-list");
    creditAccounts.forEach((a) => {
      const used = creditUsed(a, bal);
      const limit = Number(a.creditLimit) || 0;
      const remaining = creditRemaining(a, bal);
      const div = document.createElement("div");
      div.className = "asset-item";
      div.innerHTML = `
        <div>
          <div class="asset-sym" style="font-size:13px">${escapeHtml(a.name)}</div>
          <div class="asset-meta">${limit > 0 ? `limit ${fmtMoney(limit, a.currency)}` : "tanpa limit"}</div>
        </div>
        <div class="asset-right">
          <div class="asset-val" style="color:var(--red)">${fmtMoney(used, a.currency)}</div>
          <div class="stale-note">${limit > 0 ? `sisa ${fmtMoney(Math.max(0, remaining), a.currency)}` : "terpakai"}</div>
        </div>`;
      div.onclick = () => openAcctSheet(a);
      creditList.appendChild(div);
    });
  }

  const archList = root.querySelector("#debt-archived");
  archived.forEach((d) => {
    const div = document.createElement("div");
    div.className = "asset-item";
    div.innerHTML = `
      <div>
        <div class="asset-sym" style="font-size:13px; color:var(--muted2)">${escapeHtml(d.name)} <span class="badge badge-yellow">arsip</span></div>
        <div class="asset-meta">${(Number(d.totalOutstanding) || 0) > 0 ? `sisa ${fmtIDR(d.totalOutstanding)} (dianggap selesai)` : "lunas"}</div>
      </div>
      <div class="asset-right"><span class="sub">›</span></div>`;
    div.onclick = () => openDebtDetailSheet(d);
    archList.appendChild(div);
  });

  root.querySelector("#btn-add-debt").onclick = () => openNewDebtSheet();
}

// Edit hutang (existing doang — hutang baru lewat openNewDebtSheet). GA ADA tombol Hapus:
// hutang cuma bisa diarsipkan (checkbox), riwayat transaksinya tetap ada.
function openDebtSheet(existing) {
  const d = existing;
  const el = openSheet(`
    ${sheetHead("Edit Hutang")}
    <label>Nama</label>
    <input id="d-name" placeholder="cth: KTA Bank" value="${escapeHtml(d.name)}" />
    <div class="row">
      <div><label>Outstanding (Rp)</label><input id="d-out" inputmode="numeric" value="${d.totalOutstanding ? fmtNum(d.totalOutstanding) : ""}" /></div>
      <div><label>Cicilan / bulan (Rp)</label><input id="d-inst" inputmode="numeric" value="${d.monthlyInstalment ? fmtNum(d.monthlyInstalment) : ""}" /></div>
    </div>
    <div class="row">
      <div><label>Jatuh tempo (tgl)</label><input id="d-due" inputmode="numeric" placeholder="15" value="${d.dueDay ?? ""}" /></div>
      <div><label>Sisa bulan</label><input id="d-months" inputmode="numeric" placeholder="8" value="${d.remainingMonths ?? ""}" /></div>
    </div>
    <label style="margin-top:12px; font-size:12px; text-transform:none; letter-spacing:0; color:var(--muted2)">
      <input type="checkbox" id="d-arch" style="width:auto" ${d.isArchived ? "checked" : ""}/> 📦 Arsipkan hutang (ditutup — outstanding berhenti dihitung)
    </label>
    <div style="margin-top:18px; display:flex; gap:8px;">
      <button id="d-save" class="btn btn-primary" style="flex:1">Simpan</button>
    </div>
  `);
  attachThousands(el.querySelector("#d-out"));
  attachThousands(el.querySelector("#d-inst"));
  el.querySelector("[data-close]").onclick = closeSheet;

  el.querySelector("#d-save").onclick = async () => {
    const data = {
      name: el.querySelector("#d-name").value.trim(),
      totalOutstanding: parseAmount(el.querySelector("#d-out").value),
      monthlyInstalment: parseAmount(el.querySelector("#d-inst").value),
      dueDay: parseInt(el.querySelector("#d-due").value) || null,
      remainingMonths: parseInt(el.querySelector("#d-months").value) || null,
      isArchived: el.querySelector("#d-arch").checked,
    };
    if (!data.name) return toast("Isi nama hutang");
    closeSheet();
    await patch("debts", existing.id, data);
    toast("Disimpan ✓");
  };
}

// ---- Hutang baru: opsional sekalian catat dana pinjaman masuk ke akun ----
// Cash loan (KTA, pinjol, pinjam temen) → dana beneran masuk rekening → checkbox "dana masuk ke
// akun" ON: debt dibuat dengan outstanding = nominal, PLUS transaksi transfer `debtDir:"borrow"`
// (akun dikredit; ditulis dengan `skipDebtEffect` biar outstanding ga dobel — lihat db.js add()).
// Non-cash (BNPL/cicilan barang: uangnya langsung jadi barang) → checkbox OFF, cuma dokumen debt.
// Tiga jenis: 💵 pinjaman tunai (dana masuk akun, transfer borrow), 💳 cicilan KARTU KREDIT
// (barang dibeli pakai CC: expense di akun CC motong limit, debt ber-`creditAccountId` cuma jadwal
// cicilan — outstanding-nya ga dobel ke totalDebtIDR, pembayaran = transfer cash→CC), 📦 tanpa
// transaksi (BNPL/cicilan barang yang uangnya ga lewat akun manapun).
function openNewDebtSheet() {
  const accounts = activeAccounts().filter((a) => !isCreditAccount(a));
  const creditAccounts = activeAccounts().filter(isCreditAccount);
  const cats = state.categories.filter((c) => c.type === "expense");
  const defaultCat = cats.find((c) => c.id === "cat_belanja")?.id || cats[0]?.id || "";
  let kind = accounts.length > 0 ? "cash" : "none"; // cash | credit | none
  const el = openSheet(`
    ${sheetHead("💳 Hutang Baru")}
    <input id="nd-amount" class="amount-input" inputmode="numeric" placeholder="0" autocomplete="off" />
    <div class="sub" style="margin-top:2px; margin-bottom:8px">nominal pinjaman / harga barang / outstanding awal</div>
    <div class="type-toggle" id="nd-kind">
      ${accounts.length > 0 ? `<button type="button" data-kind="cash">💵 Pinjaman tunai</button>` : ""}
      ${creditAccounts.length > 0 ? `<button type="button" data-kind="credit">💳 Cicilan kartu</button>` : ""}
      <button type="button" data-kind="none">📦 Tanpa transaksi</button>
    </div>
    <label>Nama</label>
    <input id="nd-name" placeholder="cth: KTA Bank / HP cicilan 12x" />
    <div class="row">
      <div><label>Cicilan / bulan (Rp)</label><input id="nd-inst" inputmode="numeric" placeholder="0" /></div>
      <div><label>Sisa bulan</label><input id="nd-months" inputmode="numeric" placeholder="12" /></div>
    </div>
    <label>Jatuh tempo (tgl tiap bulan)</label>
    <input id="nd-due" inputmode="numeric" placeholder="15" />
    <div id="nd-cash-fields" class="${kind === "none" ? "hidden" : ""}">
      <div id="nd-acct-cash" class="${kind === "cash" ? "" : "hidden"}">
        <label>Ke Akun (dana masuk)</label>
        <select id="nd-account">${accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${a.currency})</option>`).join("")}</select>
      </div>
      <div id="nd-acct-credit" class="${kind === "credit" ? "" : "hidden"}">
        <label>Kartu Kredit (dibebankan ke)</label>
        <select id="nd-credit-account">${creditAccounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${a.currency})</option>`).join("")}</select>
        <label>Kategori pembelian</label>
        <select id="nd-cat">${cats.map((c) => `<option value="${c.id}" ${c.id === defaultCat ? "selected" : ""}>${escapeHtml(c.icon || "📦")} ${escapeHtml(c.name)}</option>`).join("")}</select>
      </div>
      <div class="row">
        <div><label>Tanggal</label><input id="nd-date" type="date" value="${todayStr()}" /></div>
        <div><label>Jam</label><input id="nd-time" type="time" value="${nowTimeStr()}" /></div>
      </div>
      <label>Catatan (opsional)</label>
      <input id="nd-note" type="text" placeholder="cth: pencairan KTA" />
      ${photoFieldHtml("nd")}
      ${linkFieldHtml("nd")}
    </div>
    <button id="nd-save" class="btn btn-primary btn-block" style="margin-top:18px">Simpan</button>
  `);
  const amountInput = el.querySelector("#nd-amount");
  attachThousands(amountInput);
  attachThousands(el.querySelector("#nd-inst"));
  setTimeout(() => amountInput.focus(), 250);
  el.querySelector("[data-close]").onclick = closeSheet;
  const syncKind = () => {
    el.querySelectorAll("#nd-kind button").forEach((b) => b.classList.toggle("active", b.dataset.kind === kind));
    el.querySelector("#nd-cash-fields").classList.toggle("hidden", kind === "none");
    el.querySelector("#nd-acct-cash").classList.toggle("hidden", kind !== "cash");
    el.querySelector("#nd-acct-credit").classList.toggle("hidden", kind !== "credit");
  };
  el.querySelectorAll("#nd-kind button").forEach((b) => { b.onclick = () => { kind = b.dataset.kind; syncKind(); }; });
  syncKind();
  const photo = attachPhotoInput(el, "nd");

  el.querySelector("#nd-save").onclick = async () => {
    const amount = parseAmount(amountInput.value);
    const name = el.querySelector("#nd-name").value.trim();
    if (!name) return toast("Isi nama hutang");
    if (!amount || amount <= 0) return toast("Isi nominal pinjamannya");
    const withTx = kind !== "none";
    const accountId = kind === "cash" ? el.querySelector("#nd-account").value : kind === "credit" ? el.querySelector("#nd-credit-account").value : null;
    const acct = accountId ? state.accounts.find((a) => a.id === accountId) : null;
    const date = withTx ? el.querySelector("#nd-date").value : null;
    const time = withTx ? (el.querySelector("#nd-time").value || DEFAULT_TX_TIME) : null;
    const note = withTx ? el.querySelector("#nd-note").value.trim() : "";
    const linkUrl = withTx ? normalizeLink(el.querySelector("#nd-link").value) : null;
    if (withTx && !date) return toast("Tanggal belum diisi");
    if (linkUrl === false) return toast("Link ga valid (harus http/https)");
    // Semua nilai form WAJIB dibaca SEBELUM closeSheet() — closeSheet() ngosongin innerHTML sheet,
    // abis itu el.querySelector() balik null.
    const monthlyInstalment = parseAmount(el.querySelector("#nd-inst").value);
    const dueDay = parseInt(el.querySelector("#nd-due").value) || null;
    const remainingMonths = parseInt(el.querySelector("#nd-months").value) || null;
    const purchaseCategoryId = el.querySelector("#nd-cat")?.value || null;
    closeSheet();
    const debtRef = await add("debts", {
      name, totalOutstanding: amount,
      monthlyInstalment, dueDay, remainingMonths,
      isArchived: false,
      // Cicilan kartu kredit: link ke akun CC (additive, null buat jenis lain).
      creditAccountId: kind === "credit" ? accountId : null,
    });
    if (kind === "cash") {
      const txRef = await add("transactions", {
        type: "transfer", amount, date, time, month: monthOf(date),
        accountId, toAccountId: null, categoryId: null,
        debtId: debtRef.id, debtDir: "borrow", linkUrl,
        note: note || `Pinjaman masuk: ${name}`,
      }, { skipDebtEffect: true });
      await savePhoto(photo.get(), txRef.id);
      toast(`Hutang ${name} dicatat ✓ — ${acct?.name || "akun"} +${fmtMoneyPlain(amount, acct?.currency)}`, 3500);
    } else if (kind === "credit") {
      // Pembelian = expense BIASA di akun CC (motong limit, masuk cashflow bulan ini) ber-debtId
      // + debtDir:"purchase" → hook debt ga nyentuh outstanding/sisa bulan (debtTxDelta = 0).
      const bal = accountBalances();
      const limit = Number(acct?.creditLimit) || 0;
      const usedAfter = Math.max(0, -((bal[accountId] || 0) - amount));
      const txRef = await add("transactions", {
        type: "expense", amount, date, time, month: monthOf(date),
        accountId, toAccountId: null, categoryId: purchaseCategoryId,
        debtId: debtRef.id, debtDir: "purchase", linkUrl,
        note: note || name,
      });
      await savePhoto(photo.get(), txRef.id);
      toast(limit > 0 && usedAfter > limit
        ? `Cicilan ${name} dicatat ✓ ⚠️ melewati limit ${acct?.name} (terpakai ${fmtMoneyPlain(usedAfter, acct?.currency)})`
        : `Cicilan ${name} dicatat ✓ — limit ${acct?.name || "kartu"} terpakai ${fmtMoneyPlain(usedAfter, acct?.currency)}`, 4000);
    } else {
      toast(`Hutang ${name} dicatat ✓`);
    }
  };
}

// ---- Detail satu hutang: progress + riwayat (pola sama openReceivableDetailSheet) ----
// Export — dipakai settings.js (tombol "Buka" finding integrity level debt).
export function openDebtDetailSheet(d) {
  const outstanding = Math.max(0, Number(d.totalOutstanding) || 0);
  const txs = state.transactions.filter((t) => t.debtId === d.id);
  const totalPaid = txs.filter(isDebtPayment).reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const viaCredit = isCreditDebt(d);
  const ccAcct = viaCredit ? state.accounts.find((a) => a.id === d.creditAccountId) : null;
  const principal = outstanding + totalPaid; // basis progress: yang udah dibayar + yang masih sisa
  const pct = principal > 0 ? Math.min(100, (totalPaid / principal) * 100) : 0;
  const isPaidOff = outstanding <= 0;
  const row = (label, val) => `<div style="display:flex; justify-content:space-between; padding:5px 0"><span class="sub">${label}</span><span>${val}</span></div>`;

  const el = openSheet(`
    ${sheetHead(`💳 ${escapeHtml(d.name)}${d.isArchived ? ' <span class="badge badge-yellow">arsip</span>' : isPaidOff ? ' <span class="badge badge-green">Lunas 🎉</span>' : ""}`)}
    <div class="progress"><div class="${isPaidOff ? "p-green" : pct >= 50 ? "p-yellow" : "p-red"}" style="width:${pct}%"></div></div>
    <div class="sub" style="margin-top:4px">Dibayar ${fmtIDR(totalPaid)} dari ${fmtIDR(principal)} · ${pct.toFixed(0)}%</div>
    <div class="table-like" style="margin-top:10px">
      ${row("Outstanding", `<b style="color:${isPaidOff ? "var(--green)" : "var(--red)"}">${fmtIDR(outstanding)}</b>`)}
      ${viaCredit ? row("Via kartu", `💳 ${escapeHtml(ccAcct?.name || "?")} <span class="sub">(udah termasuk utang kartu)</span>`) : ""}
      ${row("Cicilan / bulan", fmtIDR(d.monthlyInstalment))}
      ${row("Jatuh tempo", d.dueDay ? `tgl ${d.dueDay}` : "—")}
      ${row("Sisa bulan", d.remainingMonths ?? "—")}
    </div>
    <div class="card-title" style="margin-top:14px">Riwayat (${txs.length})</div>
    <div id="dd-list">${txs.length === 0 ? `<div class="empty">Belum ada transaksi.</div>` : ""}</div>
    <div style="margin-top:14px; display:flex; gap:8px;">
      ${isPaidOff || d.isArchived ? "" : `<button id="dd-pay" class="btn btn-primary" style="flex:1">💵 Bayar Cicilan</button>`}
      ${d.isArchived || viaCredit ? "" : `<button id="dd-borrow" class="btn" style="flex:1">➕ Tambah Pinjaman</button>`}
      <button id="dd-edit" class="btn">✎</button>
    </div>
  `);
  el.querySelector("[data-close]").onclick = closeSheet;
  const list = el.querySelector("#dd-list");
  txs.forEach((t) => {
    const kind = debtTxKind(t); // borrow | purchase | payment
    const isBorrow = kind === "borrow";
    const acct = state.accounts.find((x) => x.id === t.accountId);
    const div = document.createElement("div");
    div.className = "tx-item";
    div.innerHTML = `
      <div class="tx-ic">${isBorrow ? "🏦" : kind === "purchase" ? "🛒" : "💵"}</div>
      <div class="tx-main">
        <div class="tx-cat">${isBorrow ? "Pinjaman masuk" : kind === "purchase" ? "Pembelian (kartu kredit)" : "Pembayaran"}${t.attachmentId ? " 📎" : ""}${t.linkUrl ? " 🔗" : ""}</div>
        <div class="tx-note">${escapeHtml(t.date)}${t.time ? ` · ${escapeHtml(t.time)}` : ""} · ${escapeHtml(acct?.name || "?")}${t.note ? ` · ${escapeHtml(t.note)}` : ""}</div>
      </div>
      <div class="tx-amt ${isBorrow ? "income" : "expense"}">${isBorrow ? "+" : "−"} ${fmtMoney(t.amount, acct?.currency)}</div>`;
    // Transaksi cicilan CC (purchase / transfer payment) → detail read-only (openTxSheet generik
    // bakal ngilangin debtId/debtDir pas save); expense payment biasa tetap editable.
    div.onclick = () => (isBorrow ? openDebtBorrowSheet(d, t) : (kind === "purchase" || t.type === "transfer") ? openDebtCcTxSheet(d, t) : openTxSheet(t));
    list.appendChild(div);
  });
  el.querySelector("#dd-pay")?.addEventListener("click", () => openDebtPaySheet(d));
  el.querySelector("#dd-borrow")?.addEventListener("click", () => openDebtBorrowSheet(d));
  el.querySelector("#dd-edit").onclick = () => openDebtSheet(d);
}

// ---- Bayar cicilan: expense BIASA ber-debtId (jalur lama tetap: openTxSheet "Potong hutang?")
// — sheet ini cuma pre-fill + foto/link bukti. Efek ke outstanding lewat hook db.js add().
// Cicilan kartu kredit (`creditAccountId`): pembayaran = TRANSFER cash → akun CC ber-debtId
// (pola sama "Bayar Tagihan", tapi nurunin outstanding cicilan lewat hook) — BUKAN expense, karena
// expense-nya udah dicatat pas pembelian (jangan dobel di cashflow).
function openDebtPaySheet(d) {
  const viaCredit = isCreditDebt(d);
  const ccAcct = viaCredit ? state.accounts.find((a) => a.id === d.creditAccountId) : null;
  const accounts = viaCredit ? activeAccounts().filter((a) => !isCreditAccount(a)) : activeAccounts();
  if (accounts.length === 0) {
    toast("Buat akun dulu di Settings ⚙️");
    location.hash = "#/settings";
    return;
  }
  const cats = state.categories.filter((c) => c.type === "expense");
  const defaultCat = cats.find((c) => c.id === "cat_cicilan")?.id || cats[0]?.id || "";
  const last = JSON.parse(localStorage.getItem("fintrack_last_input") || "{}");
  const el = openSheet(`
    ${sheetHead(`Bayar Cicilan: ${escapeHtml(d.name)}`)}
    <input id="dp-amount" class="amount-input" inputmode="numeric" placeholder="0" value="${d.monthlyInstalment ? fmtNum(d.monthlyInstalment) : ""}" autocomplete="off" />
    <div class="sub" style="margin-top:2px">outstanding sekarang ${fmtIDR(d.totalOutstanding)}</div>
    ${viaCredit ? `<div class="sub" style="margin-bottom:6px">💳 Bayar ke kartu ${escapeHtml(ccAcct?.name || "?")} (transfer, bukan expense)</div>` : ""}
    <label>Dari Akun</label>
    <select id="dp-account">${accounts.map((a) => `<option value="${a.id}" ${a.id === last.accountId ? "selected" : ""}>${escapeHtml(a.name)} (${a.currency})</option>`).join("")}</select>
    ${viaCredit ? "" : `<label>Kategori</label>
    <select id="dp-cat">${cats.map((c) => `<option value="${c.id}" ${c.id === defaultCat ? "selected" : ""}>${escapeHtml(c.icon || "📦")} ${escapeHtml(c.name)}</option>`).join("")}</select>`}
    <div class="row">
      <div><label>Tanggal</label><input id="dp-date" type="date" value="${todayStr()}" /></div>
      <div><label>Jam</label><input id="dp-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="dp-note" type="text" placeholder="cth: cicilan ke-3" />
    ${photoFieldHtml("dp")}
    ${linkFieldHtml("dp")}
    <button id="dp-save" class="btn btn-primary btn-block" style="margin-top:18px">Simpan</button>
  `);
  const amountInput = el.querySelector("#dp-amount");
  attachThousands(amountInput);
  el.querySelector("[data-close]").onclick = closeSheet;
  const photo = attachPhotoInput(el, "dp");

  el.querySelector("#dp-save").onclick = async () => {
    const amount = parseAmount(amountInput.value);
    const accountId = el.querySelector("#dp-account").value;
    const categoryId = viaCredit ? null : el.querySelector("#dp-cat").value;
    const date = el.querySelector("#dp-date").value;
    const time = el.querySelector("#dp-time").value || DEFAULT_TX_TIME;
    const note = el.querySelector("#dp-note").value.trim();
    const linkUrl = normalizeLink(el.querySelector("#dp-link").value);
    if (!amount || amount <= 0) return toast("Isi nominal cicilannya");
    if (!viaCredit && !categoryId) return toast("Pilih kategori");
    if (viaCredit && !ccAcct) return toast("Akun kartu kreditnya ga ketemu");
    if (!date) return toast("Tanggal belum diisi");
    if (linkUrl === false) return toast("Link ga valid (harus http/https)");
    const over = amount > (Number(d.totalOutstanding) || 0) + 0.5;
    closeSheet();
    const txRef = await add("transactions", viaCredit
      ? { type: "transfer", amount, date, time, month: monthOf(date), accountId, toAccountId: d.creditAccountId, categoryId: null, debtId: d.id, linkUrl, note: note || `Cicilan ${d.name}` }
      : { type: "expense", amount, date, time, month: monthOf(date), accountId, categoryId, toAccountId: null, debtId: d.id, linkUrl, note: note || `Cicilan ${d.name}` });
    await savePhoto(photo.get(), txRef.id);
    toast(over ? "Cicilan tercatat ✓ — lebih dari outstanding, sisa jadi 0" : "Cicilan tercatat ✓", over ? 3500 : 2200);
  };
}

// ---- Detail read-only transaksi cicilan kartu kredit: pembelian (expense di CC, debtDir
// "purchase") atau pembayaran (transfer cash→CC ber-debtId). Export — dipakai home.js
// openTxDetail(). Cuma Hapus (hook db.js: purchase ga nyentuh outstanding, payment dibalikin).
export function openDebtCcTxSheet(debt, tx) {
  const isPurchase = debtTxKind(tx) === "purchase";
  const acct = state.accounts.find((a) => a.id === tx.accountId);
  const toAcct = tx.toAccountId ? state.accounts.find((a) => a.id === tx.toAccountId) : null;
  const cat = isPurchase ? state.categories.find((c) => c.id === tx.categoryId) : null;
  const el = openSheet(`
    ${sheetHead(isPurchase ? `Pembelian: ${escapeHtml(debt.name)}` : `Cicilan: ${escapeHtml(debt.name)}`)}
    <div class="sub" style="margin-bottom:10px">Ga bisa diedit — hapus &amp; catat ulang.</div>
    <div class="table-like">
      <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Jenis</span><span>${isPurchase ? "Pembelian pakai kartu kredit" : "Pembayaran cicilan (transfer ke kartu)"}</span></div>
      <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Nominal</span><span>${fmtMoney(tx.amount, acct?.currency)}</span></div>
      <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">${isPurchase ? "Kartu" : "Dari Akun"}</span><span>${escapeHtml(acct?.name || "?")}</span></div>
      ${toAcct ? `<div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Ke Kartu</span><span>${escapeHtml(toAcct.name)}</span></div>` : ""}
      ${cat ? `<div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Kategori</span><span>${escapeHtml(cat.icon || "")} ${escapeHtml(cat.name)}</span></div>` : ""}
      <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Tanggal</span><span>${tx.date}${tx.time ? ` ${tx.time}` : ""}</span></div>
      ${tx.note ? `<div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Catatan</span><span>${escapeHtml(tx.note)}</span></div>` : ""}
    </div>
    <div id="dc-link-wrap" style="margin-top:10px"></div><div id="dc-photo-wrap" style="margin-top:10px"></div>
    <button id="dc-delete" class="btn btn-danger btn-block" style="margin-top:18px">Hapus Transaksi</button>
  `);
  el.querySelector("[data-close]").onclick = closeSheet;
  renderTxPhoto(el.querySelector("#dc-photo-wrap"), tx);
  renderTxLink(el.querySelector("#dc-link-wrap"), tx);
  el.querySelector("#dc-delete").onclick = async () => {
    if (!confirmDialog(isPurchase
      ? "Hapus pembelian ini? Limit kartu balik, outstanding cicilan TIDAK berubah (hapus/arsipkan hutangnya terpisah kalau perlu)."
      : "Hapus pembayaran ini? Outstanding cicilan & saldo kartu dibalikin.")) return;
    closeSheet();
    await remove("transactions", tx.id);
    toast("Dihapus");
  };
}

// ---- Pinjaman masuk (borrow): transfer ber-debtId+debtDir:"borrow", akun dikredit, outstanding
// naik lewat hook. Export — dipakai home.js openTxDetail() buat routing detail read-only.
export function openDebtBorrowSheet(debt, existingTx = null) {
  if (existingTx) {
    const acct = state.accounts.find((a) => a.id === existingTx.accountId);
    const el = openSheet(`
      ${sheetHead("Detail Pinjaman Masuk")}
      <div class="sub" style="margin-bottom:10px">Ga bisa diedit — hapus &amp; catat ulang.</div>
      <div class="table-like">
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Hutang</span><span>${escapeHtml(debt.name)}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Nominal</span><span>${fmtMoney(existingTx.amount, acct?.currency)}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Ke Akun</span><span>${escapeHtml(acct?.name || "?")}</span></div>
        <div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Tanggal</span><span>${existingTx.date}${existingTx.time ? ` ${existingTx.time}` : ""}</span></div>
        ${existingTx.note ? `<div style="display:flex; justify-content:space-between; padding:6px 0"><span class="sub">Catatan</span><span>${escapeHtml(existingTx.note)}</span></div>` : ""}
      </div>
      <div id="db-link-wrap" style="margin-top:10px"></div><div id="db-photo-wrap" style="margin-top:10px"></div>
      <button id="db-delete" class="btn btn-danger btn-block" style="margin-top:18px">Hapus Transaksi</button>
    `);
    el.querySelector("[data-close]").onclick = closeSheet;
    renderTxPhoto(el.querySelector("#db-photo-wrap"), existingTx);
    renderTxLink(el.querySelector("#db-link-wrap"), existingTx);
    el.querySelector("#db-delete").onclick = async () => {
      if (!confirmDialog("Hapus pinjaman masuk ini? Outstanding hutang dikurangi sebesar nominalnya.")) return;
      closeSheet();
      await remove("transactions", existingTx.id); // reversal outstanding lewat hook db.js
      toast("Dihapus, outstanding disesuaikan");
    };
    return;
  }

  const accounts = activeAccounts().filter((a) => !isCreditAccount(a));
  if (accounts.length === 0) {
    toast("Buat akun dulu di Settings ⚙️");
    location.hash = "#/settings";
    return;
  }
  const el = openSheet(`
    ${sheetHead(`Tambah Pinjaman: ${escapeHtml(debt.name)}`)}
    <input id="db-amount" class="amount-input" inputmode="numeric" placeholder="0" autocomplete="off" />
    <div class="sub" style="margin-top:2px">outstanding sekarang ${fmtIDR(debt.totalOutstanding)}</div>
    <label>Ke Akun</label>
    <select id="db-account">${accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${a.currency})</option>`).join("")}</select>
    <div class="row">
      <div><label>Tanggal</label><input id="db-date" type="date" value="${todayStr()}" /></div>
      <div><label>Jam</label><input id="db-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="db-note" type="text" placeholder="cth: top-up pinjaman" />
    ${photoFieldHtml("db")}
    ${linkFieldHtml("db")}
    <button id="db-save" class="btn btn-primary btn-block" style="margin-top:18px">Simpan</button>
  `);
  const amountInput = el.querySelector("#db-amount");
  attachThousands(amountInput);
  setTimeout(() => amountInput.focus(), 250);
  el.querySelector("[data-close]").onclick = closeSheet;
  const photo = attachPhotoInput(el, "db");

  el.querySelector("#db-save").onclick = async () => {
    const amount = parseAmount(amountInput.value);
    const accountId = el.querySelector("#db-account").value;
    const date = el.querySelector("#db-date").value;
    const time = el.querySelector("#db-time").value || DEFAULT_TX_TIME;
    const note = el.querySelector("#db-note").value.trim();
    const linkUrl = normalizeLink(el.querySelector("#db-link").value);
    if (!amount || amount <= 0) return toast("Isi nominal pinjamannya");
    if (!date) return toast("Tanggal belum diisi");
    if (linkUrl === false) return toast("Link ga valid (harus http/https)");
    closeSheet();
    const txRef = await add("transactions", {
      type: "transfer", amount, date, time, month: monthOf(date),
      accountId, toAccountId: null, categoryId: null,
      debtId: debt.id, debtDir: "borrow", linkUrl,
      note: note || `Pinjaman masuk: ${debt.name}`,
    });
    await savePhoto(photo.get(), txRef.id);
    toast("Pinjaman masuk tercatat ✓");
  };
}
